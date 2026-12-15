/**
 * Read-only agent tools for the Shengji library: voice_notes_search and
 * voice_notes_read. Both are thin, bounded views over ShengjiService and share
 * the HTTP route's date-range semantics.
 */
import { ShengjiError } from './errors.js';
import { resolveDateRange } from './http.js';

const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 25;
const SNIPPET_MAX = 200;
const TRANSCRIPT_DEFAULT_LIMIT = 12;
const TRANSCRIPT_MAX_LIMIT = 30;
const TRANSCRIPT_CHAR_BUDGET = 6000;
const TRANSCRIPT_JSON_BUDGET = 16000;
const TEXT_DEFAULT_LIMIT = 4000;
const TEXT_MAX_LIMIT = 4000;

function optional(ctx, name) {
  try {
    return ctx !== null && ctx !== undefined && typeof ctx.get === 'function' ? ctx.get(name) : undefined;
  } catch {
    return undefined;
  }
}

function invalid(message) {
  return new ShengjiError('invalid_arguments', message, 400);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function checkArgs(rawArgs) {
  if (rawArgs === undefined || rawArgs === null) return {};
  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) throw invalid('arguments must be an object.');
  return rawArgs;
}

function attachMeta(value, id, title, part) {
  Object.defineProperty(value, 'id', { value: id, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(value, 'title', { value: title, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(value, 'part', { value: part, enumerable: false, configurable: true, writable: true });
  return value;
}

/** Clock in mm:ss (minutes may exceed 59 for long recordings). */
export function formatClock(ms) {
  const totalSeconds = Math.floor((Number.isFinite(ms) ? Math.max(0, ms) : 0) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
}

function validateSearchArgs(rawArgs) {
  const args = checkArgs(rawArgs);
  for (const key of Object.keys(args)) {
    if (key !== 'query' && key !== 'kind' && key !== 'tag' && key !== 'from' && key !== 'to' && key !== 'limit') {
      throw invalid('Unknown argument: ' + key);
    }
  }
  let query = '';
  if (hasOwn(args, 'query')) {
    if (typeof args.query !== 'string') throw invalid('query must be a string.');
    if (args.query.length > 200) throw invalid('query must be at most 200 characters.');
    query = args.query.trim();
  }
  let kind;
  if (hasOwn(args, 'kind')) {
    if (args.kind !== 'meeting' && args.kind !== 'idea') throw invalid('kind must be "meeting" or "idea".');
    kind = args.kind;
  }
  let tag;
  if (hasOwn(args, 'tag')) {
    if (typeof args.tag !== 'string') throw invalid('tag must be a string.');
    tag = args.tag;
  }
  let limit = SEARCH_DEFAULT_LIMIT;
  if (hasOwn(args, 'limit')) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > SEARCH_MAX_LIMIT) {
      throw invalid('limit must be an integer between 1 and 25.');
    }
    limit = args.limit;
  }
  const { fromMs, toMs } = resolveDateRange(
    hasOwn(args, 'from') ? args.from : null,
    hasOwn(args, 'to') ? args.to : null,
  );
  return { query, kind, tag, fromMs, toMs, limit };
}

function toSearchResult(item) {
  let snippet = { text: '', startMs: null, endMs: null };
  if (item && item.snippet && typeof item.snippet === 'object') {
    snippet = {
      text: typeof item.snippet.text === 'string' ? item.snippet.text.slice(0, SNIPPET_MAX) : '',
      startMs: Number.isFinite(item.snippet.startMs) ? item.snippet.startMs : null,
      endMs: Number.isFinite(item.snippet.endMs) ? item.snippet.endMs : null,
    };
  }
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    inputType: item.inputType,
    createdAt: item.createdAt,
    durationMs: item.durationMs === undefined ? null : item.durationMs,
    state: item.state,
    tags: Array.isArray(item.tags) ? item.tags : [],
    snippet,
  };
}

function renderSearch(args, value) {
  const v = value && typeof value === 'object' ? value : {};
  const results = Array.isArray(v.results) ? v.results : [];
  const query = typeof v.query === 'string' ? v.query : '';
  const lines = [];
  if (results.length === 0) {
    lines.push('No results' + (query ? ' for query "' + query + '".' : ': no voice notes found.'));
    return [{ type: 'text', text: lines.join('\n') }];
  }
  lines.push(
    'Voice notes search: ' + results.length + ' returned'
    + (Number.isFinite(v.total) ? ' of ' + v.total : '')
    + (query ? ' for query "' + query + '"' : '')
    + (Number.isFinite(v.omitted) && v.omitted > 0 ? ' (' + v.omitted + ' omitted)' : '') + '.',
  );
  for (const result of results) {
    if (!result || typeof result !== 'object') continue;
    lines.push(
      '- ' + String(result.id) + ' | ' + String(result.title ?? '') + ' | ' + String(result.createdAt ?? '')
      + ' | ' + String(result.state ?? '')
      + (result.kind ? ' | ' + result.kind : '')
      + (result.inputType ? ' | ' + result.inputType : ''),
    );
    const snippet = result.snippet;
    if (snippet && typeof snippet.text === 'string' && snippet.text.length > 0) {
      const range = Number.isFinite(snippet.startMs) && Number.isFinite(snippet.endMs)
        ? '[' + formatClock(snippet.startMs) + '–' + formatClock(snippet.endMs) + '] '
        : '';
      lines.push('  ' + range + snippet.text);
    }
  }
  return [{ type: 'text', text: lines.join('\n') }];
}

function validateReadArgs(rawArgs) {
  const args = checkArgs(rawArgs);
  for (const key of Object.keys(args)) {
    if (key !== 'id' && key !== 'part' && key !== 'offset' && key !== 'limit') {
      throw invalid('Unknown argument: ' + key);
    }
  }
  if (!hasOwn(args, 'id') || typeof args.id !== 'string' || args.id.trim().length === 0) {
    throw invalid('id is required and must be a record id string.');
  }
  const id = args.id.trim();
  let part = 'overview';
  if (hasOwn(args, 'part')) {
    if (args.part !== 'overview' && args.part !== 'analysis' && args.part !== 'transcript' && args.part !== 'text') {
      throw invalid('part must be one of overview, analysis, transcript, text.');
    }
    part = args.part;
  }
  let offset = 0;
  if (hasOwn(args, 'offset')) {
    if (!Number.isInteger(args.offset) || args.offset < 0) {
      throw invalid('offset must be an integer >= 0.');
    }
    offset = args.offset;
  }
  let limit = null;
  if (hasOwn(args, 'limit')) {
    if (!Number.isInteger(args.limit) || args.limit < 1) {
      throw invalid('limit must be a positive integer.');
    }
    limit = args.limit;
  }
  return { id, part, offset, limit };
}

function buildOverview(detail) {
  const library = detail.library;
  const manifest = detail.manifest;
  const transcript = detail.transcript;
  const analysis = detail.analysis;
  const markers = Array.isArray(manifest.markers)
    ? manifest.markers.slice(0, 50).map((marker) => ({ atMs: marker.atMs, text: marker.text }))
    : [];
  return {
    id: library.id,
    title: library.title,
    kind: library.kind,
    inputType: manifest.inputType,
    createdAt: library.createdAt,
    updatedAt: library.updatedAt,
    durationMs: manifest.audio && Number.isFinite(manifest.audio.totalDurationMs)
      ? manifest.audio.totalDurationMs : null,
    state: library.processing.state,
    error: library.processing.error === undefined ? null : library.processing.error,
    tags: Array.isArray(library.tags) ? library.tags : [],
    markers,
    hasTranscript: transcript !== null && transcript !== undefined,
    hasAnalysis: analysis !== null && analysis !== undefined,
    totalSegments: transcript && Array.isArray(transcript.segments) ? transcript.segments.length : 0,
  };
}

function buildAnalysis(detail, id, title) {
  const analysis = detail.analysis;
  if (analysis === null || analysis === undefined) {
    throw new ShengjiError('no_analysis', 'no_analysis: this record has no analysis yet.', 404);
  }
  const value = {
    template: analysis.template,
    revision: analysis.revision,
    createdAt: analysis.createdAt,
    provider: analysis.provider,
    model: analysis.model,
    result: analysis.result,
  };
  return attachMeta(value, id, title, 'analysis');
}

function transcriptPageValue(segments, offset, totalSegments, truncated) {
  const value = {
    segments,
    offset,
    totalSegments,
    nextOffset: offset + segments.length >= totalSegments ? null : offset + segments.length,
    range: segments.length > 0
      ? { startMs: segments[0].startMs, endMs: segments[segments.length - 1].endMs }
      : null,
  };
  if (truncated) value.truncated = true;
  return value;
}

function buildTranscript(detail, args, id, title) {
  const transcript = detail.transcript;
  if (transcript === null || transcript === undefined) {
    throw new ShengjiError('no_transcript', 'no_transcript: this record has no transcript.', 404);
  }
  const limit = args.limit === null ? TRANSCRIPT_DEFAULT_LIMIT : args.limit;
  if (limit > TRANSCRIPT_MAX_LIMIT) throw invalid('limit must be at most 30 for part "transcript".');
  const all = Array.isArray(transcript.segments) ? transcript.segments : [];
  const totalSegments = all.length;
  const offset = args.offset;
  if (offset > 0 && offset >= totalSegments) {
    throw invalid('offset is out of range for this transcript.');
  }
  const selected = [];
  let used = 0;
  let truncated = false;
  for (let i = offset; i < totalSegments && selected.length < limit; i += 1) {
    const segment = all[i];
    let text = typeof segment.text === 'string' ? segment.text : '';
    let partial = false;
    if (used + text.length > TRANSCRIPT_CHAR_BUDGET) {
      if (selected.length > 0) break;
      text = text.slice(0, TRANSCRIPT_CHAR_BUDGET);
      partial = true;
    }
    let candidate = { index: segment.index, startMs: segment.startMs, endMs: segment.endMs, text };
    let candidateValue = transcriptPageValue(
      [...selected, candidate], offset, totalSegments, truncated || partial,
    );
    if (JSON.stringify(candidateValue).length > TRANSCRIPT_JSON_BUDGET) {
      if (selected.length > 0) break;
      // JSON escaping can expand a 6000-char segment beyond the output budget
      // on its own. Shrink only this first segment enough to fit; this is the
      // same single-segment partial-return fallback as the 6000-char cap, and
      // nextOffset still advances past exactly the returned segment count.
      let low = 0;
      let high = text.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const probe = { ...candidate, text: text.slice(0, mid) };
        const probeValue = transcriptPageValue([probe], offset, totalSegments, true);
        if (JSON.stringify(probeValue).length <= TRANSCRIPT_JSON_BUDGET) low = mid;
        else high = mid - 1;
      }
      text = text.slice(0, low);
      candidate = { ...candidate, text };
      partial = true;
    }
    if (partial) truncated = true;
    used += candidate.text.length;
    selected.push(candidate);
    if (partial) break;
  }
  const value = transcriptPageValue(selected, offset, totalSegments, truncated);
  return attachMeta(value, id, title, 'transcript');
}

function buildText(detail, args, id, title) {
  const library = detail.library;
  const full = typeof library.userText === 'string' ? library.userText : '';
  const limit = args.limit === null ? TEXT_DEFAULT_LIMIT : args.limit;
  if (limit > TEXT_MAX_LIMIT) throw invalid('limit must be at most 4000 for part "text".');
  const offset = args.offset;
  const text = full.slice(offset, offset + limit);
  const end = offset + text.length;
  const value = {
    text,
    offset,
    nextOffset: end >= full.length ? null : end,
  };
  return attachMeta(value, id, title, 'text');
}

function renderRead(args, value, titles) {
  const v = value && typeof value === 'object' ? value : {};
  const id = typeof v.id === 'string' ? v.id : (args && typeof args.id === 'string' ? args.id : '');
  let title = typeof v.title === 'string' ? v.title : '';
  if (!title && titles && id) title = titles.get(id) || '';
  let part = args && typeof args.part === 'string'
    ? args.part
    : (typeof v.part === 'string' ? v.part : (Array.isArray(v.segments) ? 'transcript' : 'overview'));
  const header = 'Voice note ' + id + (title ? ' — ' + title : '');
  const lines = [];
  if (part === 'transcript' && Array.isArray(v.segments)) {
    lines.push(header + ' — transcript (segments ' + String(v.offset ?? 0) + '–'
      + String((v.offset ?? 0) + v.segments.length) + ' of ' + String(v.totalSegments ?? v.segments.length) + ')');
    for (const segment of v.segments) {
      lines.push('[' + formatClock(segment.startMs) + '–' + formatClock(segment.endMs) + '] ' + segment.text);
    }
    if (v.segments.length === 0) lines.push('No transcript segments in this range.');
    if (v.truncated === true) lines.push('Note: some segment text was truncated to fit the output budget.');
    if (v.nextOffset !== null && v.nextOffset !== undefined) lines.push('Next offset: ' + v.nextOffset);
    return [{ type: 'text', text: lines.join('\n') }];
  }
  if (part === 'analysis') {
    lines.push(header + ' — analysis (' + String(v.template ?? '') + ', revision ' + String(v.revision ?? '') + ')');
    lines.push('Created: ' + String(v.createdAt ?? '') + ' | provider: ' + String(v.provider ?? '') + ' | model: ' + String(v.model ?? ''));
    lines.push(JSON.stringify(v.result ?? {}, null, 2));
    return [{ type: 'text', text: lines.join('\n') }];
  }
  if (part === 'text') {
    lines.push(header + ' — text (offset ' + String(v.offset ?? 0) + ')');
    lines.push(typeof v.text === 'string' && v.text.length > 0 ? v.text : '(empty)');
    if (v.nextOffset !== null && v.nextOffset !== undefined) lines.push('Next offset: ' + v.nextOffset);
    return [{ type: 'text', text: lines.join('\n') }];
  }
  lines.push(header);
  lines.push(
    'Kind: ' + String(v.kind ?? '') + ' | input: ' + String(v.inputType ?? '') + ' | state: ' + String(v.state ?? ''),
  );
  lines.push(
    'Created: ' + String(v.createdAt ?? '') + ' | updated: ' + String(v.updatedAt ?? '')
    + ' | durationMs: ' + String(v.durationMs ?? 'null'),
  );
  if (Array.isArray(v.tags) && v.tags.length > 0) lines.push('Tags: ' + v.tags.join(', '));
  if (v.error) lines.push('Error: ' + String(v.error.step ?? '') + ' / ' + String(v.error.code ?? '') + ' — ' + String(v.error.message ?? ''));
  if (Array.isArray(v.markers)) {
    for (const marker of v.markers) lines.push('Marker [' + formatClock(marker.atMs) + '] ' + marker.text);
  }
  lines.push('hasTranscript: ' + String(v.hasTranscript === true) + ' | hasAnalysis: ' + String(v.hasAnalysis === true)
    + ' | totalSegments: ' + String(v.totalSegments ?? 0));
  return [{ type: 'text', text: lines.join('\n') }];
}

/**
 * Build the two read-only tool definitions backed by one service.
 */
export function createVoiceTools(service) {
  const titles = new Map();

  return {
    voice_notes_search: {
      name: 'voice_notes_search',
      description: 'Search the local Shengji voice-note library (meetings, ideas and text notes) by keyword, kind, tag or date range. Read-only. Returns bounded result rows with record ID, title, time, state and a snippet with an optional transcript time range. Use voice_notes_read to read a record in detail.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal keyword query (substring AND across terms), at most 200 characters.' },
          kind: { type: 'string', enum: ['meeting', 'idea'], description: 'Filter by record kind.' },
          tag: { type: 'string', description: 'Filter by exact tag.' },
          from: { type: 'string', description: 'ISO timestamp or YYYY-MM-DD (local day start, inclusive).' },
          to: { type: 'string', description: 'ISO timestamp or YYYY-MM-DD (local day end, inclusive).' },
          limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum results to return (1-25, default 10).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value) => renderSearch(args, value),
      },
      async execute(rawArgs) {
        const parsed = validateSearchArgs(rawArgs);
        const params = { q: parsed.query, limit: parsed.limit, offset: 0 };
        if (parsed.kind !== undefined) params.kind = parsed.kind;
        if (parsed.tag !== undefined) params.tag = parsed.tag;
        if (parsed.fromMs !== null) params.fromMs = parsed.fromMs;
        if (parsed.toMs !== null) params.toMs = parsed.toMs;
        const page = await service.list(params);
        const total = Number.isFinite(page.total) ? page.total : (Array.isArray(page.items) ? page.items.length : 0);
        const results = (Array.isArray(page.items) ? page.items : []).slice(0, SEARCH_MAX_LIMIT).map(toSearchResult);
        return {
          query: parsed.query,
          total,
          returned: results.length,
          results,
          omitted: Math.max(0, total - results.length),
        };
      },
    },

    voice_notes_read: {
      name: 'voice_notes_read',
      description: 'Read one Shengji voice note by record ID: an overview (default), the current analysis result, a bounded page of transcript segments, or a page of the text note / user notes. Read-only. Transcript pages include global time ranges and a nextOffset for the next page.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Record ID (r-...), as returned by voice_notes_search.' },
          part: { type: 'string', enum: ['overview', 'analysis', 'transcript', 'text'], description: 'Which part to read; defaults to overview.' },
          offset: { type: 'integer', minimum: 0, description: 'Segment index for transcript, or character offset for text.' },
          limit: { type: 'integer', minimum: 1, description: 'Page size: transcript default 12 (max 30), text default and max 4000.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value) => renderRead(args, value, titles),
      },
      async execute(rawArgs) {
        const args = validateReadArgs(rawArgs);
        const detail = await service.detail(args.id);
        const title = detail.library && typeof detail.library.title === 'string' ? detail.library.title : '';
        titles.set(args.id, title);
        if (args.part === 'overview') return buildOverview(detail);
        if (args.part === 'analysis') return buildAnalysis(detail, args.id, title);
        if (args.part === 'transcript') return buildTranscript(detail, args, args.id, title);
        return buildText(detail, args, args.id, title);
      },
    },
  };
}

/**
 * Register both read-only tools on the optional Host tools service.
 * Each registration is owned by one ctx.effect.
 */
export function registerVoiceTools(ctx, service) {
  const tools = optional(ctx, 'tools');
  if (tools === undefined || tools === null || typeof tools.register !== 'function') return;
  const definitions = createVoiceTools(service);
  for (const definition of Object.values(definitions)) {
    ctx.effect(() => tools.register(definition), 'shengji: ' + definition.name + ' tool');
  }
}
