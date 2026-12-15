import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANALYSIS_TEMPLATES,
  validateAnalysisResult,
  buildAnalysisPrompt,
  readModelSelection,
  callLlmJson,
  analyzeRecord,
} from '../lib/analysis.js';
import { ShengjiError, SetupRequiredError } from '../lib/errors.js';
import {
  audioManifest,
  textManifest,
  libraryDoc,
  transcriptDoc,
  meetingResult as fixtureMeetingResult,
  ideaResult,
} from './helpers/fixtures.mjs';
import { fakeLlm, fakeTextLlm } from './helpers/fake-llm.mjs';

function signal() {
  return new AbortController().signal;
}

// Local meeting result whose atMs default to null, so the brief's text-only
// assertion (chapters: [] with durationMs null) holds exactly. Numeric atMs
// variants are built explicitly in the timestamp tests below.
function meetingResult(overrides = {}) {
  return fixtureMeetingResult({
    chapters: [{ title: '开场', startMs: 0 }],
    decisions: [{ text: '先做本地优先版本', atMs: null }],
    actionItems: [{ task: '整理报价单', owner: null, due: null, atMs: null }],
    openQuestions: [{ text: '是否需要年付折扣？', atMs: null }],
    risks: [{ text: '成本估算尚未验证', atMs: null }],
    highlights: [{ text: '先算成本', atMs: null }],
    ...overrides,
  });
}

test('ANALYSIS_TEMPLATES exposes the two supported templates', () => {
  assert.deepEqual([...ANALYSIS_TEMPLATES], ['meeting', 'idea']);
});

test('meeting and idea results validate strictly by template', () => {
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult(), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('idea', ideaResult(), 299000));
  const bad = meetingResult(); bad.actionItems[0].atMs = 300001;
  assert.throws(() => validateAnalysisResult('meeting', bad, 299000), (e) => e.code === 'analysis_invalid');
  const x = meetingResult(); delete x.summary;
  assert.throws(() => validateAnalysisResult('meeting', x, 299000));
  assert.throws(() => validateAnalysisResult('meeting', meetingResult(), null));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', { ...meetingResult(), chapters: [] }, null));
  assert.throws(() => validateAnalysisResult('idea', meetingResult(), 299000));
});

test('validation returns the original value without trimming or deduping', () => {
  const value = meetingResult({ titleSuggestion: '  定价会  ', tags: ['定价', '定价', '定价'] });
  const out = validateAnalysisResult('meeting', value, 299000);
  assert.equal(out, value);
  assert.equal(out.titleSuggestion, '  定价会  ');
  assert.deepEqual(out.tags, ['定价', '定价', '定价']);
});

test('invalid results throw ShengjiError analysis_invalid with string issues', () => {
  const bad = meetingResult();
  bad.extra = true;
  let error = null;
  try {
    validateAnalysisResult('meeting', bad, 299000);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof ShengjiError);
  assert.equal(error.code, 'analysis_invalid');
  assert.ok(Array.isArray(error.issues));
  assert.ok(error.issues.length > 0);
  assert.ok(error.issues.every((issue) => typeof issue === 'string'));
  assert.ok(error.issues.some((issue) => issue.includes('extra')));
});

test('results must match the chosen template exactly (extra or missing keys fail)', () => {
  const extraTop = meetingResult();
  extraTop.extra = 'nope';
  assert.throws(() => validateAnalysisResult('meeting', extraTop, 299000), (e) => e.code === 'analysis_invalid');

  const missingSummary = meetingResult();
  delete missingSummary.summary;
  assert.throws(() => validateAnalysisResult('meeting', missingSummary, 299000), (e) => e.code === 'analysis_invalid' && Array.isArray(e.issues));

  const extraChapterKey = meetingResult();
  extraChapterKey.chapters[0].speaker = 'x';
  assert.throws(() => validateAnalysisResult('meeting', extraChapterKey, 299000), (e) => e.code === 'analysis_invalid');

  const missingChapterKey = meetingResult();
  delete missingChapterKey.chapters[0].title;
  assert.throws(() => validateAnalysisResult('meeting', missingChapterKey, 299000), (e) => e.code === 'analysis_invalid');

  const extraActionKey = meetingResult();
  extraActionKey.actionItems[0].priority = 1;
  assert.throws(() => validateAnalysisResult('meeting', extraActionKey, 299000), (e) => e.code === 'analysis_invalid');

  const extraIdeaKey = ideaResult();
  extraIdeaKey.quotes[0].speaker = 'x';
  assert.throws(() => validateAnalysisResult('idea', extraIdeaKey, 299000), (e) => e.code === 'analysis_invalid');

  assert.throws(() => validateAnalysisResult('meeting', ideaResult(), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('idea', meetingResult(), 299000), (e) => e.code === 'analysis_invalid');
});

test('titleSuggestion, tags and strings follow the length and non-empty rules', () => {
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult({ titleSuggestion: 'x'.repeat(120) }), 299000));
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ titleSuggestion: 'x'.repeat(121) }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ titleSuggestion: '   ' }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ titleSuggestion: 7 }), 299000), (e) => e.code === 'analysis_invalid');

  const twenty = Array.from({ length: 20 }, (_, i) => 'tag' + i);
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult({ tags: twenty }), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult({ tags: [...twenty, 'tag0'] }), 299000));
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ tags: [...twenty, 'tag-extra'] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult({ tags: ['x'.repeat(40)] }), 299000));
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ tags: ['x'.repeat(41)] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ tags: [''] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ tags: ['  '] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ tags: [3] }), 299000), (e) => e.code === 'analysis_invalid');

  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ summary: '   ' }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('idea', ideaResult({ keyPoints: ['ok', ''] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ decisions: [{ text: '', atMs: null }] }), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', meetingResult({ chapters: [{ title: ' ', startMs: null }] }), 299000), (e) => e.code === 'analysis_invalid');
});

test('actionItems owner and due are non-empty strings or null only', () => {
  const withOwner = (owner, due = null) => meetingResult({ actionItems: [{ task: '整理报价单', owner, due, atMs: null }] });
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withOwner('小王', '周五'), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withOwner(null, null), 299000));
  for (const [owner, due] of [[1, null], [null, 2], ['', null], [null, '  '], [true, null]]) {
    assert.throws(() => validateAnalysisResult('meeting', withOwner(owner, due), 299000), (e) => e.code === 'analysis_invalid');
  }
});

test('timestamps must be integers inside 0..durationMs when a duration is given', () => {
  const withAt = (atMs) => meetingResult({ actionItems: [{ task: '整理报价单', owner: null, due: null, atMs }] });
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withAt(0), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withAt(299000), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withAt(null), 299000));
  for (const atMs of [-1, 299001, 1.5, '100', true]) {
    assert.throws(() => validateAnalysisResult('meeting', withAt(atMs), 299000), (e) => e.code === 'analysis_invalid');
  }
  const chapterAt = (startMs) => meetingResult({ chapters: [{ title: '开场', startMs }] });
  assert.doesNotThrow(() => validateAnalysisResult('meeting', chapterAt(299000), 299000));
  assert.throws(() => validateAnalysisResult('meeting', chapterAt(299001), 299000), (e) => e.code === 'analysis_invalid');
  assert.throws(() => validateAnalysisResult('meeting', chapterAt(-1), 299000), (e) => e.code === 'analysis_invalid');
  const quoteAt = (startMs) => ideaResult({ quotes: [{ text: '原话', startMs }] });
  assert.doesNotThrow(() => validateAnalysisResult('idea', quoteAt(299000), 299000));
  assert.throws(() => validateAnalysisResult('idea', quoteAt(299001), 299000), (e) => e.code === 'analysis_invalid');
  assert.doesNotThrow(() => validateAnalysisResult('meeting', withAt(0), 0));
  assert.throws(() => validateAnalysisResult('meeting', withAt(1), 0), (e) => e.code === 'analysis_invalid');
});

test('text-only results forbid every numeric time and require meeting chapters to be []', () => {
  assert.throws(() => validateAnalysisResult('meeting', meetingResult(), null), (e) => e.code === 'analysis_invalid');
  assert.doesNotThrow(() => validateAnalysisResult('meeting', { ...meetingResult(), chapters: [] }, null));
  const numericAt = meetingResult({ decisions: [{ text: '决定', atMs: 1000 }], chapters: [] });
  assert.throws(() => validateAnalysisResult('meeting', numericAt, null), (e) => e.code === 'analysis_invalid');
  // The shared fixture's numeric atMs stay illegal for text even with chapters [].
  assert.throws(() => validateAnalysisResult('meeting', { ...fixtureMeetingResult(), chapters: [] }, null), (e) => e.code === 'analysis_invalid');
  const textChapters = meetingResult({ chapters: [{ title: '开场', startMs: null }] });
  assert.throws(() => validateAnalysisResult('meeting', textChapters, null), (e) => e.code === 'analysis_invalid');

  assert.doesNotThrow(() => validateAnalysisResult('idea', ideaResult({ quotes: [{ text: '先算成本', startMs: null }] }), null));
  assert.throws(() => validateAnalysisResult('idea', ideaResult({ quotes: [{ text: '先算成本', startMs: 30000 }] }), null), (e) => e.code === 'analysis_invalid');
});

test('the complete result JSON must stay within 20000 characters', () => {
  const result = meetingResult();
  const emptyLen = JSON.stringify({ ...result, summary: '' }).length;
  result.summary = 'x'.repeat(20000 - emptyLen);
  assert.equal(JSON.stringify(result).length, 20000);
  assert.doesNotThrow(() => validateAnalysisResult('meeting', result, 299000));
  result.summary += 'x';
  assert.equal(JSON.stringify(result).length, 20001);
  assert.throws(() => validateAnalysisResult('meeting', result, 299000), (e) => e.code === 'analysis_invalid');
});

test('unknown templates and non-object results are analysis_invalid with issues arrays', () => {
  const cases = [
    ['other', meetingResult()],
    ['meeting', null],
    ['meeting', []],
    ['idea', 'x'],
  ];
  for (const [template, value] of cases) {
    assert.throws(
      () => validateAnalysisResult(template, value, null),
      (e) => e.code === 'analysis_invalid'
        && Array.isArray(e.issues)
        && e.issues.length > 0
        && e.issues.every((issue) => typeof issue === 'string'),
    );
  }
});

test('validation errors never echo model-supplied text', () => {
  const secret = 'PRIVATE 逐字稿正文 12345';
  const bad = meetingResult({ titleSuggestion: secret + 'x'.repeat(200) });
  let error = null;
  try {
    validateAnalysisResult('meeting', bad, 299000);
  } catch (caught) {
    error = caught;
  }
  assert.equal(error.code, 'analysis_invalid');
  assert.equal(error.message.includes(secret), false);
  assert.equal(error.issues.join(' ').includes(secret), false);
});

test('prompt carries markers/user text, chosen-template fields only; missing selection is needs_setup', async () => {
  const library = libraryDoc({ kind: 'idea', userText: '补充：先算成本再定价' });
  const manifest = audioManifest();
  const transcript = transcriptDoc();
  const prompt = buildAnalysisPrompt({ kind: 'idea', library, manifest, transcript });
  assert.match(prompt.user, /先算成本/);
  assert.match(prompt.user, /quotes/);
  assert.doesNotMatch(prompt.user, /actionItems/);
  await assert.rejects(
    analyzeRecord({ llm: null, selection: null, kind: 'idea', library, manifest, transcript, signal: signal() }),
    (e) => e.code === 'model_unavailable',
  );
});

test('system prompt fixes the evidence-only rules and JSON-only output', () => {
  const library = libraryDoc();
  const manifest = audioManifest();
  const transcript = transcriptDoc();
  const meeting = buildAnalysisPrompt({ kind: 'meeting', library, manifest, transcript });
  const idea = buildAnalysisPrompt({ kind: 'idea', library, manifest, transcript });
  for (const sentence of [
    '只依据给定逐字稿/原文',
    '不得补全未说过的姓名、决定、负责人、日期或事实',
    '不确定处留空/null',
    '只输出一个符合字段清单的 JSON 对象，不要 Markdown',
  ]) {
    assert.ok(meeting.system.includes(sentence), sentence);
  }
  assert.equal(meeting.system, idea.system);
  assert.doesNotMatch(idea.system, /actionItems/);
});

test('audio prompt payload carries metadata, markers, segments and the nine meeting fields', () => {
  const library = libraryDoc({ title: '定价讨论', userText: '我的补充备注' });
  const manifest = audioManifest();
  const transcript = transcriptDoc();
  const prompt = buildAnalysisPrompt({ kind: 'meeting', library, manifest, transcript });
  const payload = JSON.parse(prompt.user);
  assert.equal(payload.kind, 'meeting');
  assert.equal(payload.title, '定价讨论');
  assert.equal(payload.userText, '我的补充备注');
  assert.deepEqual(payload.markers, manifest.markers);
  assert.equal(payload.durationMs, transcript.durationMs);
  assert.deepEqual(payload.segments, transcript.segments);
  assert.equal('text' in payload, false);
  assert.deepEqual(
    Object.keys(payload.fields).sort(),
    ['titleSuggestion', 'summary', 'chapters', 'decisions', 'actionItems', 'openQuestions', 'risks', 'highlights', 'tags'].sort(),
  );
  for (const key of Object.keys(payload.fields)) assert.ok(prompt.user.includes(key), key);
  assert.equal('gist' in payload.fields, false);
  assert.ok(prompt.user.includes('先算成本'));
});

test('text prompt payload uses text (not segments), null duration and only idea fields', () => {
  const manifest = textManifest();
  const library = libraryDoc({ id: manifest.id, kind: 'idea', title: '文字便签 · 12月15日 17:10', userText: manifest.text });
  const without = buildAnalysisPrompt({ kind: 'idea', library, manifest, transcript: null });
  const withIgnored = buildAnalysisPrompt({ kind: 'idea', library, manifest, transcript: transcriptDoc() });
  assert.equal(without.user, withIgnored.user);
  const payload = JSON.parse(without.user);
  assert.equal(payload.kind, 'idea');
  assert.equal(payload.text, manifest.text);
  assert.equal('segments' in payload, false);
  assert.equal(payload.durationMs, null);
  assert.deepEqual(
    Object.keys(payload.fields).sort(),
    ['titleSuggestion', 'gist', 'keyPoints', 'nextSteps', 'openQuestions', 'quotes', 'tags'].sort(),
  );
  assert.doesNotMatch(without.user, /actionItems/);
  assert.ok(payload.rules.some((rule) => rule.includes('atMs/startMs') && rule.includes('null')));
});

test('readModelSelection safely reads currentSelection and rejects incomplete services', () => {
  assert.deepEqual(
    readModelSelection({ currentSelection() { return { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }; } }),
    { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' },
  );
  assert.deepEqual(readModelSelection({ currentSelection() { return { provider: 'p', model: 'm' }; } }), { provider: 'p', model: 'm' });
  assert.equal(readModelSelection(null), null);
  assert.equal(readModelSelection(undefined), null);
  assert.equal(readModelSelection({}), null);
  assert.equal(readModelSelection({ currentSelection: 5 }), null);
  assert.equal(readModelSelection({ currentSelection() { throw new Error('boom'); } }), null);
  assert.equal(readModelSelection({ currentSelection() { return null; } }), null);
  assert.equal(readModelSelection({ currentSelection() { return { provider: 'p' }; } }), null);
  assert.equal(readModelSelection({ currentSelection() { return { provider: '', model: 'm' }; } }), null);
  assert.equal(readModelSelection({ currentSelection() { return { provider: 'p', model: 42 }; } }), null);
  assert.deepEqual(
    readModelSelection({ currentSelection() { return { provider: 'p', model: 'm', extra: true }; } }),
    { provider: 'p', model: 'm' },
  );
  assert.deepEqual(
    readModelSelection({ currentSelection() { return { provider: 'p', model: 'm', reasoningEffort: 0 }; } }),
    { provider: 'p', model: 'm' },
  );
});

test('fake llm stream: text-delta only; finish error -> analysis_failed; fenced JSON allowed', async () => {
  const abortSignal = new AbortController().signal;
  const ok = fakeLlm([{ type: 'text-delta', text: '{"a":' }, { type: 'reasoning-delta', text: 'x' },
    { type: 'text-delta', text: '1}' }, { type: 'finish', reason: { kind: 'stop' } }]);
  assert.deepEqual(await callLlmJson({ llm: ok, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: abortSignal }), { a: 1 });
  assert.equal(ok.requests[0].messages[0].content[0].type, 'text');
  assert.equal(ok.requests[0].provider, 'p');
  assert.equal(ok.requests[0].model, 'm');
  assert.equal(ok.requests[0].system, 's');
  assert.deepEqual(ok.requests[0].messages, [{ role: 'user', content: [{ type: 'text', text: 'u' }] }]);
  assert.equal(ok.requests[0].signal, abortSignal);
  assert.deepEqual(Object.keys(ok.requests[0]).sort(), ['messages', 'model', 'provider', 'signal', 'system']);
  const failed = fakeLlm([{ type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'quota' } } }]);
  await assert.rejects(callLlmJson({ llm: failed, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: abortSignal }), (e) => e.code === 'analysis_failed');

  const fence = String.fromCharCode(96, 96, 96);
  const fenced = fakeLlm([{ type: 'text-delta', text: fence + 'json\n{"a":1}\n' + fence }, { type: 'finish', reason: { kind: 'stop' } }]);
  assert.deepEqual(await callLlmJson({ llm: fenced, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: abortSignal }), { a: 1 });
  const plainFence = fakeLlm([{ type: 'text-delta', text: fence + '\n{"ok":true}\n' + fence }, { type: 'finish', reason: { kind: 'stop' } }]);
  assert.deepEqual(await callLlmJson({ llm: plainFence, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: abortSignal }), { ok: true });
});

test('callLlmJson forwards reasoningEffort only when the selection includes it', async () => {
  const a = fakeLlm([{ type: 'text-delta', text: '{"a":1}' }, { type: 'finish', reason: { kind: 'stop' } }]);
  await callLlmJson({ llm: a, selection: { provider: 'p', model: 'm', reasoningEffort: 'high' }, prompt: { system: 's', user: 'u' }, signal: signal() });
  assert.equal(a.requests[0].reasoningEffort, 'high');
  assert.equal(a.requests[0].provider, 'p');

  const b = fakeLlm([{ type: 'text-delta', text: '{"a":1}' }, { type: 'finish', reason: { kind: 'stop' } }]);
  await callLlmJson({ llm: b, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() });
  assert.equal('reasoningEffort' in b.requests[0], false);
});

test('callLlmJson rejects error and aborted finishes, missing finish, and empty output as analysis_failed', async () => {
  const base = { selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() };
  for (const reason of [{ kind: 'error', failure: { code: 'QUOTA' } }, { kind: 'aborted', failure: { code: 'ABORTED' } }]) {
    await assert.rejects(
      callLlmJson({ ...base, llm: fakeLlm([{ type: 'finish', reason }]) }),
      (e) => e instanceof ShengjiError && e.code === 'analysis_failed',
    );
  }
  await assert.rejects(callLlmJson({ ...base, llm: fakeLlm([{ type: 'text-delta', text: '{"a":1}' }]) }), (e) => e.code === 'analysis_failed');
  await assert.rejects(callLlmJson({ ...base, llm: fakeLlm([{ type: 'finish', reason: { kind: 'stop' } }]) }), (e) => e.code === 'analysis_failed');
  await assert.rejects(
    callLlmJson({ ...base, llm: fakeLlm([{ type: 'reasoning-delta', text: '{"a":1}' }, { type: 'finish', reason: { kind: 'stop' } }]) }),
    (e) => e.code === 'analysis_failed',
  );
  await assert.rejects(
    callLlmJson({ ...base, llm: fakeLlm([{ type: 'text-delta', text: '   ' }, { type: 'finish', reason: { kind: 'stop' } }]) }),
    (e) => e.code === 'analysis_failed',
  );
});

test('callLlmJson wraps a throwing stream as analysis_failed and never logs bodies', async () => {
  const secret = 'TOP-SECRET-逐字稿';
  const broken = fakeLlm([], { error: new Error('socket failed for ' + secret) });
  await assert.rejects(
    callLlmJson({ llm: broken, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() }),
    (e) => e.code === 'analysis_failed' && !e.message.includes(secret),
  );
  const syncThrow = { stream() { throw new Error('sync ' + secret); } };
  await assert.rejects(
    callLlmJson({ llm: syncThrow, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() }),
    (e) => e.code === 'analysis_failed' && !e.message.includes(secret),
  );
});

test('callLlmJson maps malformed JSON to analysis_invalid without echoing the output', async () => {
  const secret = 'SECRET-原文-不要回显';
  const llm = fakeLlm([{ type: 'text-delta', text: '{"a": "' + secret }, { type: 'finish', reason: { kind: 'stop' } }]);
  let error = null;
  try {
    await callLlmJson({ llm, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error);
  assert.equal(error.code, 'analysis_invalid');
  assert.ok(error instanceof ShengjiError);
  assert.equal(error.message.includes(secret), false);
  assert.equal((error.issues || []).join(' ').includes(secret), false);
});

test('analyzeRecord reports model_unavailable for missing llm or selection', async () => {
  const library = libraryDoc();
  const manifest = audioManifest();
  const transcript = transcriptDoc();
  const common = { kind: 'meeting', library, manifest, transcript, signal: signal() };
  const cases = [
    { llm: null, selection: { provider: 'p', model: 'm' } },
    { llm: fakeLlm([]), selection: null },
    { llm: {}, selection: { provider: 'p', model: 'm' } },
    { llm: fakeLlm([]), selection: { provider: 'p' } },
    { llm: fakeLlm([]), selection: { model: 'm' } },
  ];
  for (const c of cases) {
    await assert.rejects(
      analyzeRecord({ ...common, ...c }),
      (e) => e instanceof SetupRequiredError && e.step === 'analyze' && e.code === 'model_unavailable',
    );
  }
});

test('audio without a transcript fails transcript_missing and never calls the model', async () => {
  const llm = fakeLlm([]);
  await assert.rejects(
    analyzeRecord({ llm, selection: { provider: 'p', model: 'm' }, kind: 'meeting', library: libraryDoc(), manifest: audioManifest(), transcript: null, signal: signal() }),
    (e) => e instanceof ShengjiError && e.code === 'transcript_missing',
  );
  assert.equal(llm.requests.length, 0);
});

test('text analysis ignores any transcript and validates with null duration', async () => {
  const manifest = textManifest();
  const library = libraryDoc({ id: manifest.id, kind: 'idea', title: '文字便签 · 12月15日 17:10', userText: manifest.text });
  const result = ideaResult({ quotes: [{ text: '先在文档里评论 48 小时', startMs: null }] });
  const llm = fakeTextLlm(JSON.stringify(result));
  const out = await analyzeRecord({
    llm,
    selection: { provider: 'deepseek-official', model: 'deepseek-chat' },
    kind: 'idea',
    library,
    manifest,
    transcript: transcriptDoc(),
    signal: signal(),
  });
  assert.deepEqual(out, { template: 'idea', provider: 'deepseek-official', model: 'deepseek-chat', result });
  const promptText = llm.requests[0].messages[0].content[0].text;
  const payload = JSON.parse(promptText);
  assert.equal(payload.durationMs, null);
  assert.equal(payload.text, manifest.text);
  assert.equal('segments' in payload, false);
  assert.doesNotMatch(promptText, /actionItems/);
});

test('audio analysis builds the meeting prompt, validates with transcript duration and returns the route ids', async () => {
  const library = libraryDoc({ userText: '补充：关注年付' });
  const manifest = audioManifest();
  const transcript = transcriptDoc();
  const result = fixtureMeetingResult();
  const llm = fakeTextLlm(JSON.stringify(result), { chunkSize: 5 });
  const selection = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' };
  const out = await analyzeRecord({ llm, selection, kind: 'meeting', library, manifest, transcript, signal: signal() });
  assert.deepEqual(out, { template: 'meeting', provider: 'deepseek-official', model: 'deepseek-chat', result });
  assert.equal(typeof out.provider, 'string');
  assert.equal(llm.requests.length, 1);
  assert.equal(llm.requests[0].reasoningEffort, 'high');
  const payload = JSON.parse(llm.requests[0].messages[0].content[0].text);
  assert.equal(payload.kind, 'meeting');
  assert.equal(payload.durationMs, transcript.durationMs);
  assert.deepEqual(payload.segments, transcript.segments);
  assert.equal(payload.userText, '补充：关注年付');
});

test('analyzeRecord surfaces invalid model results as analysis_invalid with issues', async () => {
  const bad = meetingResult();
  bad.highlights = [{ text: '先算成本', atMs: 50000 }];
  const llm = fakeTextLlm(JSON.stringify(bad));
  await assert.rejects(
    analyzeRecord({ llm, selection: { provider: 'p', model: 'm' }, kind: 'meeting', library: libraryDoc(), manifest: audioManifest(), transcript: transcriptDoc(), signal: signal() }),
    (e) => e.code === 'analysis_invalid' && Array.isArray(e.issues) && e.issues.some((issue) => issue.includes('highlights[0].atMs')),
  );
  const extra = { ...meetingResult(), extra: 1 };
  const llm2 = fakeTextLlm(JSON.stringify(extra));
  await assert.rejects(
    analyzeRecord({ llm: llm2, selection: { provider: 'p', model: 'm' }, kind: 'meeting', library: libraryDoc(), manifest: audioManifest(), transcript: transcriptDoc(), signal: signal() }),
    (e) => e.code === 'analysis_invalid',
  );
});

test('analysis.js does not log, import fs, or import @deepseek-ai', () => {
  const source = readFileSync(new URL('../lib/analysis.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@deepseek-ai\//);
  assert.doesNotMatch(source, /\bconsole\s*\./);
  assert.doesNotMatch(source, /node:fs|from ['"]fs['"]/);
  assert.doesNotMatch(source, /writeFile|appendFile|createWriteStream/);
});

test('analysis flow does not write to console', async () => {
  const seen = [];
  const names = ['log', 'info', 'warn', 'error', 'debug'];
  const saved = {};
  for (const name of names) {
    saved[name] = console[name];
    console[name] = (...args) => { seen.push(name); };
  }
  try {
    const llm = fakeTextLlm(JSON.stringify(meetingResult()));
    await callLlmJson({ llm, selection: { provider: 'p', model: 'm' }, prompt: { system: 's', user: 'u' }, signal: signal() });
    const llm2 = fakeTextLlm(JSON.stringify(meetingResult()));
    await analyzeRecord({ llm: llm2, selection: { provider: 'p', model: 'm' }, kind: 'meeting', library: libraryDoc(), manifest: audioManifest(), transcript: transcriptDoc(), signal: signal() });
  } finally {
    for (const name of names) console[name] = saved[name];
  }
  assert.deepEqual(seen, []);
});
