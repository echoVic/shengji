/**
 * Meeting / idea analysis templates.
 *
 * Pure helpers: strict result validation (no auto-correction), prompt
 * construction and the injected DSH LLM stream call. Nothing here writes
 * files or logs transcript/result bodies.
 */
import { ShengjiError, SetupRequiredError } from './errors.js';

export const ANALYSIS_TEMPLATES = Object.freeze(['meeting', 'idea']);

const MAX_RESULT_JSON_LENGTH = 20000;
const MAX_TITLE_LENGTH = 120;
const MAX_TAG_COUNT = 20;
const MAX_TAG_LENGTH = 40;

const MEETING_RESULT_KEYS = Object.freeze([
  'titleSuggestion',
  'summary',
  'chapters',
  'decisions',
  'actionItems',
  'openQuestions',
  'risks',
  'highlights',
  'tags',
]);

const IDEA_RESULT_KEYS = Object.freeze([
  'titleSuggestion',
  'gist',
  'keyPoints',
  'nextSteps',
  'openQuestions',
  'quotes',
  'tags',
]);

// Human-readable field lists embedded in the prompt's user JSON.
const MEETING_FIELDS = Object.freeze({
  titleSuggestion: 'string; 1-120 characters after trimming',
  summary: 'string; non-empty',
  chapters: 'array of {title: string, startMs: integer|null}',
  decisions: 'array of {text: string, atMs: integer|null}',
  actionItems: 'array of {task: string, owner: string|null, due: string|null, atMs: integer|null}',
  openQuestions: 'array of {text: string, atMs: integer|null}',
  risks: 'array of {text: string, atMs: integer|null}',
  highlights: 'array of {text: string, atMs: integer|null}',
  tags: 'array of strings; at most 20 distinct, each 1-40 characters',
});

const IDEA_FIELDS = Object.freeze({
  titleSuggestion: 'string; 1-120 characters after trimming',
  gist: 'string; non-empty',
  keyPoints: 'array of non-empty strings',
  nextSteps: 'array of non-empty strings',
  openQuestions: 'array of non-empty strings',
  quotes: 'array of {text: string, startMs: integer|null}',
  tags: 'array of strings; at most 20 distinct, each 1-40 characters',
});

const TEMPLATE_FIELDS = Object.freeze({ meeting: MEETING_FIELDS, idea: IDEA_FIELDS });

const SYSTEM_PROMPT = [
  '你是声记录音库的文字整理助手。',
  '只依据给定逐字稿/原文；不得补全未说过的姓名、决定、负责人、日期或事实；不确定处留空/null；只输出一个符合字段清单的 JSON 对象，不要 Markdown。',
  '不要输出解释、前言或代码围栏。字段名和结构必须与字段清单完全一致，不能增加或删除字段。',
].join('\n');

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function fieldPath(prefix, key) {
  return prefix ? prefix + '.' + key : key;
}

function invalidResult(issues) {
  return new ShengjiError('analysis_invalid', 'Analysis result failed validation (' + issues.length + ' issue(s)).', 422, { issues });
}

function checkExactKeys(value, keys, path, issues) {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) issues.push(fieldPath(path, key) + ' is not allowed for this template');
  }
  for (const key of keys) {
    if (!hasOwn(value, key)) issues.push(fieldPath(path, key) + ' is required');
  }
}

function checkNonEmptyString(value, path, issues) {
  if (typeof value !== 'string') {
    issues.push(path + ' must be a string');
    return false;
  }
  if (value.trim().length === 0) {
    issues.push(path + ' must not be empty');
    return false;
  }
  return true;
}

function checkTitle(value, path, issues) {
  if (!checkNonEmptyString(value, path, issues)) return;
  if (value.trim().length > MAX_TITLE_LENGTH) {
    issues.push(path + ' must be at most 120 characters after trimming');
  }
}

function checkNullableString(value, path, issues) {
  if (value === null) return;
  if (typeof value !== 'string') {
    issues.push(path + ' must be a string or null');
    return;
  }
  if (value.trim().length === 0) issues.push(path + ' must not be empty (use null when unknown)');
}

function checkStringArray(value, path, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array of strings');
    return;
  }
  for (let i = 0; i < value.length; i += 1) {
    checkNonEmptyString(value[i], path + '[' + i + ']', issues);
  }
}

function checkTags(value, path, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array of strings');
    return;
  }
  const distinct = new Set();
  for (let i = 0; i < value.length; i += 1) {
    const tag = value[i];
    const tagPath = path + '[' + i + ']';
    if (typeof tag !== 'string') {
      issues.push(tagPath + ' must be a string');
      continue;
    }
    const trimmed = tag.trim();
    if (trimmed.length === 0) issues.push(tagPath + ' must not be empty');
    else if (trimmed.length > MAX_TAG_LENGTH) issues.push(tagPath + ' must be at most 40 characters');
    distinct.add(tag);
  }
  if (distinct.size > MAX_TAG_COUNT) {
    issues.push(path + ' must contain at most 20 distinct tags');
  }
}

// limit === null means a text-only result: every numeric time is invalid.
function checkTimePoint(value, path, limit, issues) {
  if (value === null) return;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    issues.push(path + ' must be null or an integer');
    return;
  }
  if (limit === null) {
    issues.push(path + ' must be null when durationMs is null (text-only input)');
    return;
  }
  if (value < 0 || value > limit) {
    issues.push(path + ' must be between 0 and ' + limit);
  }
}

function checkChapters(value, path, limit, textOnly, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array');
    return;
  }
  if (textOnly && value.length > 0) {
    issues.push(path + ' must be [] when durationMs is null (text-only input)');
  }
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = path + '[' + i + ']';
    if (!isRecord(item)) {
      issues.push(itemPath + ' must be an object');
      continue;
    }
    checkExactKeys(item, ['title', 'startMs'], itemPath, issues);
    if (hasOwn(item, 'title')) checkNonEmptyString(item.title, itemPath + '.title', issues);
    if (hasOwn(item, 'startMs')) checkTimePoint(item.startMs, itemPath + '.startMs', limit, issues);
  }
}

function checkTextAtArray(value, path, limit, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array');
    return;
  }
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = path + '[' + i + ']';
    if (!isRecord(item)) {
      issues.push(itemPath + ' must be an object');
      continue;
    }
    checkExactKeys(item, ['text', 'atMs'], itemPath, issues);
    if (hasOwn(item, 'text')) checkNonEmptyString(item.text, itemPath + '.text', issues);
    if (hasOwn(item, 'atMs')) checkTimePoint(item.atMs, itemPath + '.atMs', limit, issues);
  }
}

function checkQuotes(value, path, limit, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array');
    return;
  }
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = path + '[' + i + ']';
    if (!isRecord(item)) {
      issues.push(itemPath + ' must be an object');
      continue;
    }
    checkExactKeys(item, ['text', 'startMs'], itemPath, issues);
    if (hasOwn(item, 'text')) checkNonEmptyString(item.text, itemPath + '.text', issues);
    if (hasOwn(item, 'startMs')) checkTimePoint(item.startMs, itemPath + '.startMs', limit, issues);
  }
}

function checkActionItems(value, path, limit, issues) {
  if (!Array.isArray(value)) {
    issues.push(path + ' must be an array');
    return;
  }
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = path + '[' + i + ']';
    if (!isRecord(item)) {
      issues.push(itemPath + ' must be an object');
      continue;
    }
    checkExactKeys(item, ['task', 'owner', 'due', 'atMs'], itemPath, issues);
    if (hasOwn(item, 'task')) checkNonEmptyString(item.task, itemPath + '.task', issues);
    if (hasOwn(item, 'owner')) checkNullableString(item.owner, itemPath + '.owner', issues);
    if (hasOwn(item, 'due')) checkNullableString(item.due, itemPath + '.due', issues);
    if (hasOwn(item, 'atMs')) checkTimePoint(item.atMs, itemPath + '.atMs', limit, issues);
  }
}

function validateMeetingResult(value, limit, textOnly, issues) {
  checkExactKeys(value, MEETING_RESULT_KEYS, '', issues);
  if (hasOwn(value, 'titleSuggestion')) checkTitle(value.titleSuggestion, 'titleSuggestion', issues);
  if (hasOwn(value, 'summary')) checkNonEmptyString(value.summary, 'summary', issues);
  if (hasOwn(value, 'chapters')) checkChapters(value.chapters, 'chapters', limit, textOnly, issues);
  if (hasOwn(value, 'decisions')) checkTextAtArray(value.decisions, 'decisions', limit, issues);
  if (hasOwn(value, 'actionItems')) checkActionItems(value.actionItems, 'actionItems', limit, issues);
  if (hasOwn(value, 'openQuestions')) checkTextAtArray(value.openQuestions, 'openQuestions', limit, issues);
  if (hasOwn(value, 'risks')) checkTextAtArray(value.risks, 'risks', limit, issues);
  if (hasOwn(value, 'highlights')) checkTextAtArray(value.highlights, 'highlights', limit, issues);
  if (hasOwn(value, 'tags')) checkTags(value.tags, 'tags', issues);
}

function validateIdeaResult(value, limit, issues) {
  checkExactKeys(value, IDEA_RESULT_KEYS, '', issues);
  if (hasOwn(value, 'titleSuggestion')) checkTitle(value.titleSuggestion, 'titleSuggestion', issues);
  if (hasOwn(value, 'gist')) checkNonEmptyString(value.gist, 'gist', issues);
  if (hasOwn(value, 'keyPoints')) checkStringArray(value.keyPoints, 'keyPoints', issues);
  if (hasOwn(value, 'nextSteps')) checkStringArray(value.nextSteps, 'nextSteps', issues);
  if (hasOwn(value, 'openQuestions')) checkStringArray(value.openQuestions, 'openQuestions', issues);
  if (hasOwn(value, 'quotes')) checkQuotes(value.quotes, 'quotes', limit, issues);
  if (hasOwn(value, 'tags')) checkTags(value.tags, 'tags', issues);
}

/**
 * Strictly validate a model result against the given template. Extra or
 * missing keys (at any level), empty strings, bad timestamps, oversized tag
 * lists and oversized JSON are all reported in .issues. The value is returned
 * untouched: nothing is trimmed, deduped or otherwise auto-corrected.
 */
export function validateAnalysisResult(template, value, durationMs = null) {
  const issues = [];
  const recognized = ANALYSIS_TEMPLATES.includes(template);
  if (!recognized) issues.push('template must be one of: ' + ANALYSIS_TEMPLATES.join(', '));

  const textOnly = durationMs === null;
  let limit = durationMs;
  if (!textOnly && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)) {
    issues.push('durationMs must be a non-negative finite number or null');
    limit = null;
  }
  const textTimes = textOnly || limit === null;

  if (!isRecord(value)) {
    issues.push('result must be a JSON object');
  } else if (recognized) {
    if (template === 'meeting') validateMeetingResult(value, textTimes ? null : limit, textTimes, issues);
    else validateIdeaResult(value, textTimes ? null : limit, issues);
  }

  if (isRecord(value) || Array.isArray(value)) {
    try {
      const json = JSON.stringify(value);
      if (typeof json === 'string' && json.length > MAX_RESULT_JSON_LENGTH) {
        issues.push('result JSON must be at most 20000 characters (got ' + json.length + ')');
      }
    } catch {
      issues.push('result must be JSON-serializable');
    }
  }

  if (issues.length > 0) throw invalidResult(issues);
  return value;
}

function durationMsFor(manifest, transcript) {
  if (transcript && typeof transcript.durationMs === 'number' && Number.isFinite(transcript.durationMs)) {
    return transcript.durationMs;
  }
  const audio = manifest && manifest.audio;
  if (audio && typeof audio.totalDurationMs === 'number' && Number.isFinite(audio.totalDurationMs)) {
    return audio.totalDurationMs;
  }
  return null;
}

function buildRules(kind, inputType, durationMs) {
  const rules = [
    '只依据给定逐字稿/原文、userText 与 markers；不得补全未说过的姓名、决定、负责人、日期或事实。',
    '不确定处留空或填写 null。',
    '只输出一个符合 fields 字段清单的 JSON 对象，不要 Markdown，不要代码围栏，不要解释。',
    '只能包含 fields 中列出的字段，不能增加或删除字段；所有字符串必须非空。',
    'titleSuggestion 去掉首尾空白后必须为 1–120 字。',
    'tags 去重后最多 20 个，每个 1–40 字。',
    '整个 JSON 对象不超过 20000 个字符。',
  ];
  if (inputType === 'text') {
    rules.push('输入是纯文字，没有音频时间线：所有 atMs/startMs 必须为 null。');
    if (kind === 'meeting') rules.push('纯文字输入的 chapters 必须为 []。');
  } else if (durationMs !== null) {
    rules.push('所有 atMs/startMs 必须为 0 到 ' + durationMs + ' 之间的整数毫秒，或 null。');
  } else {
    rules.push('所有 atMs/startMs 必须为整数毫秒或 null。');
  }
  if (kind === 'meeting') {
    rules.push('待办项 owner 和 due 只有在原话明确提及时才填字符串，否则为 null；没有待办时 actionItems 用 []。');
    rules.push('markers 是用户标记的带时间点重点，highlights 应尽量对应这些时间点。');
  } else {
    rules.push('没有依据的下一步、未决问题和原话摘录不要编造，相应字段可以是空数组。');
  }
  return rules;
}

/**
 * Build the fixed system instruction and a JSON user message carrying the
 * record context plus the chosen template's field list only.
 */
export function buildAnalysisPrompt({ kind, library, manifest, transcript }) {
  if (!hasOwn(TEMPLATE_FIELDS, kind)) {
    throw invalidResult(['template must be one of: ' + ANALYSIS_TEMPLATES.join(', ')]);
  }
  const inputType = manifest && manifest.inputType === 'text' ? 'text' : 'audio';
  const durationMs = inputType === 'text' ? null : durationMsFor(manifest, transcript);
  const payload = {
    kind,
    title: library && typeof library.title === 'string' ? library.title : '',
    userText: library && typeof library.userText === 'string' ? library.userText : '',
    markers: manifest && Array.isArray(manifest.markers) ? manifest.markers : [],
    durationMs,
  };
  if (inputType === 'audio') {
    payload.segments = transcript && Array.isArray(transcript.segments) ? transcript.segments : [];
  } else {
    payload.text = manifest && typeof manifest.text === 'string' ? manifest.text : '';
  }
  payload.fields = TEMPLATE_FIELDS[kind];
  payload.rules = buildRules(kind, inputType, durationMs);
  return { system: SYSTEM_PROMPT, user: JSON.stringify(payload) };
}

/**
 * Safely read the user's current DSH model selection. Missing services,
 * throwing services and incomplete provider/model pairs all return null.
 */
export function readModelSelection(agentDefaultModel) {
  try {
    if (!agentDefaultModel || typeof agentDefaultModel.currentSelection !== 'function') return null;
    const current = agentDefaultModel.currentSelection();
    if (!isRecord(current)) return null;
    if (typeof current.provider !== 'string' || current.provider.trim().length === 0) return null;
    if (typeof current.model !== 'string' || current.model.trim().length === 0) return null;
    const selection = { provider: current.provider, model: current.model };
    if (typeof current.reasoningEffort === 'string' && current.reasoningEffort.length > 0) {
      selection.reasoningEffort = current.reasoningEffort;
    }
    return selection;
  } catch {
    return null;
  }
}

function analysisFailed(message, cause) {
  const error = new ShengjiError('analysis_failed', message, 502);
  if (cause !== undefined) error.cause = cause;
  return error;
}

function finishFailureMessage(kind, failure) {
  if (failure && typeof failure.code === 'string' && failure.code.length > 0) {
    return 'LLM analysis failed: ' + kind + ' (' + failure.code + ').';
  }
  return 'LLM analysis failed: ' + kind + '.';
}

// Strip one outer Markdown JSON fence (optionally a language label) and trim.
function stripOuterJsonFence(raw) {
  let text = raw.trim();
  const fence = String.fromCharCode(96, 96, 96);
  if (text.length >= 6 && text.startsWith(fence) && text.endsWith(fence)) {
    let body = text.slice(3, -3);
    const newline = body.search(/\r?\n/);
    if (newline !== -1) {
      const firstLine = body.slice(0, newline).trim();
      if (firstLine === '' || /^[A-Za-z0-9_+-]+$/.test(firstLine)) {
        body = body.slice(newline).replace(/^\r?\n/, '');
      }
    } else {
      body = body.replace(/^json\b[ \t]*/i, '');
    }
    text = body.trim();
  }
  return text;
}

/**
 * Call the injected DSH llm.stream, concatenate text-delta chunks only, and
 * parse the answer as JSON after stripping an outer JSON code fence.
 * Error paths never include the model's output text.
 */
export async function callLlmJson({ llm, selection, prompt, signal }) {
  if (signal && typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  let stream;
  try {
    const request = {
      provider: selection.provider,
      model: selection.model,
    };
    if (selection.reasoningEffort !== undefined) request.reasoningEffort = selection.reasoningEffort;
    request.system = prompt.system;
    request.messages = [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }];
    request.signal = signal;
    stream = llm.stream(request);
    if (stream && typeof stream.then === 'function') stream = await stream;
  } catch (error) {
    if (error instanceof ShengjiError) throw error;
    throw analysisFailed('LLM analysis stream could not start.', error);
  }

  let output = '';
  let finished = false;
  try {
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text === 'string') output += chunk.text;
        continue;
      }
      if (chunk.type === 'finish') {
        finished = true;
        const reason = chunk.reason;
        const kind = reason && reason.kind;
        if (kind === 'error' || kind === 'aborted') {
          throw analysisFailed(finishFailureMessage(kind, reason && reason.failure));
        }
        break;
      }
    }
  } catch (error) {
    if (error instanceof ShengjiError && error.code === 'analysis_failed') throw error;
    throw analysisFailed('LLM analysis stream failed.', error);
  }

  if (!finished) throw analysisFailed('LLM analysis stream ended without a finish chunk.');
  if (output.trim().length === 0) throw analysisFailed('LLM analysis stream returned no text.');
  const jsonText = stripOuterJsonFence(output);
  if (jsonText.length === 0) throw analysisFailed('LLM analysis stream returned no text.');
  try {
    return JSON.parse(jsonText);
  } catch {
    throw new ShengjiError('analysis_invalid', 'Analysis response is not a valid JSON document.', 422, {
      issues: ['response is not valid JSON'],
    });
  }
}

function hasModelSelection(selection) {
  return isRecord(selection)
    && typeof selection.provider === 'string' && selection.provider.trim().length > 0
    && typeof selection.model === 'string' && selection.model.trim().length > 0;
}

/**
 * Pure end-to-end analysis: prompt -> injected LLM -> strict validation.
 * Does not write files or log; returns the route ids alongside the result.
 */
export async function analyzeRecord({ llm, selection, kind, library, manifest, transcript, signal }) {
  if (signal && typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  if (!llm || typeof llm.stream !== 'function' || !hasModelSelection(selection)) {
    throw new SetupRequiredError('analyze', 'model_unavailable', 'No DSH model is selected for analysis.');
  }
  const audio = Boolean(manifest) && manifest.inputType === 'audio';
  if (audio && !transcript) {
    throw new ShengjiError('transcript_missing', 'Audio record has no transcript to analyze.', 409);
  }
  const prompt = buildAnalysisPrompt({ kind, library, manifest, transcript });
  const draft = await callLlmJson({ llm, selection, prompt, signal });
  const durationMs = audio ? durationMsFor(manifest, transcript) : null;
  const result = validateAnalysisResult(kind, draft, durationMs);
  return { template: kind, provider: selection.provider, model: selection.model, result };
}
