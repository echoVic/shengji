/**
 * Host HTTP route for the Shengji library.
 *
 * One handler answers GET query-string actions (status/list/detail/audioChunk)
 * and POST JSON actions. JSON responses are always {ok:true,...} or
 * {ok:false,error:{code,message}} with an HTTP status. Internal error messages
 * are replaced with a generic message so record content cannot leak.
 */
import { ShengjiError } from './errors.js';

export const ROUTE = '/api/shengji';

const GET_ACTIONS = new Set(['status', 'list', 'detail', 'audioChunk']);
const POST_ACTIONS = new Set([
  'createTextNote', 'updateMeta', 'setKind', 'analyze', 'retranscribe',
  'delete', 'updateSettings', 'rebuildIndex',
]);

function jsonResponse(body, status = 200) {
  return Response.json(body, { status });
}

function dateOnlyParts(text) {
  if (text.length !== 10) return null;
  if (text[4] !== '-' || text[7] !== '-') return null;
  for (let i = 0; i < 10; i += 1) {
    if (i === 4 || i === 7) continue;
    if (text[i] < '0' || text[i] > '9') return null;
  }
  return { y: Number(text.slice(0, 4)), m: Number(text.slice(5, 7)), d: Number(text.slice(8, 10)) };
}

/**
 * Parse one from/to filter bound. Date-only values use Host-local day
 * boundaries: from -> 00:00:00.000, to -> 23:59:59.999. Anything else must
 * be a parseable ISO timestamp. Empty / absent values return null.
 */
export function parseDateBound(value, name = 'date', endOfDay = false) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ShengjiError('invalid_date', name + ' must be an ISO timestamp or YYYY-MM-DD.', 400);
  }
  const text = value.trim();
  if (text.length === 0) return null;
  const parts = dateOnlyParts(text);
  if (parts !== null) {
    const date = new Date(2000, 0, 1, 0, 0, 0, 0);
    date.setFullYear(parts.y, parts.m - 1, parts.d);
    if (date.getFullYear() !== parts.y || date.getMonth() !== parts.m - 1 || date.getDate() !== parts.d) {
      throw new ShengjiError('invalid_date', name + ' is not a valid calendar date.', 400);
    }
    if (endOfDay) date.setHours(23, 59, 59, 999);
    else date.setHours(0, 0, 0, 0);
    return date.getTime();
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) {
    throw new ShengjiError('invalid_date', name + ' must be an ISO timestamp or YYYY-MM-DD.', 400);
  }
  return ms;
}

/** Resolve the HTTP/tools from/to pair into inclusive fromMs/toMs bounds. */
export function resolveDateRange(from, to) {
  return {
    fromMs: parseDateBound(from, 'from', false),
    toMs: parseDateBound(to, 'to', true),
  };
}

function errorResponse(error, service, action) {
  if (error instanceof ShengjiError) {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      ? error.status : 500;
    return jsonResponse({
      ok: false,
      error: { code: typeof error.code === 'string' && error.code.length > 0 ? error.code : 'internal_error', message: String(error.message || 'Request failed.') },
    }, status);
  }
  try {
    const logger = service && service.logger;
    if (logger && typeof logger.warn === 'function') {
      logger.warn('shengji: http internal error', { action, code: 'internal_error' });
    }
  } catch {}
  return jsonResponse({ ok: false, error: { code: 'internal_error', message: 'Internal server error.' } }, 500);
}

async function readJsonBody(request) {
  let text;
  try {
    text = await request.text();
  } catch {
    throw new ShengjiError('invalid_body', 'Unable to read the request body.', 400);
  }
  if (typeof text !== 'string' || text.trim().length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ShengjiError('invalid_json', 'Request body must be valid JSON.', 400);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ShengjiError('invalid_body', 'Request body must be a JSON object.', 400);
  }
  return parsed;
}

async function handleGet(service, action, url) {
  const sp = url.searchParams;
  if (action === 'status') {
    const status = await service.status();
    return jsonResponse({ ok: true, ...status });
  }
  if (action === 'list') {
    const { fromMs, toMs } = resolveDateRange(sp.get('from'), sp.get('to'));
    const result = await service.list({
      q: sp.get('q') === null ? undefined : sp.get('q'),
      kind: sp.get('kind') === null ? undefined : sp.get('kind'),
      type: sp.get('type') === null ? undefined : sp.get('type'),
      status: sp.get('status') === null ? undefined : sp.get('status'),
      tag: sp.get('tag') === null ? undefined : sp.get('tag'),
      fromMs,
      toMs,
      limit: sp.get('limit') === null ? undefined : sp.get('limit'),
      offset: sp.get('offset') === null ? undefined : sp.get('offset'),
    });
    return jsonResponse({ ok: true, total: result.total, items: result.items });
  }
  if (action === 'detail') {
    return jsonResponse({ ok: true, detail: await service.detail(sp.get('id')) });
  }
  if (action === 'audioChunk') {
    const buffer = await service.audioChunk(sp.get('id'), sp.get('index'));
    return new Response(buffer, {
      status: 200,
      headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' },
    });
  }
  throw new ShengjiError('unknown_action', 'Unknown action: ' + String(action), 400);
}

async function handlePost(service, action, body) {
  if (action === 'createTextNote') {
    const created = await service.createTextNote(body.text);
    return jsonResponse({ ok: true, id: created.id });
  }
  if (action === 'updateMeta') {
    const { id, ...patch } = body;
    const detail = await service.updateMeta(id, patch);
    return jsonResponse({ ok: true, detail });
  }
  if (action === 'setKind') {
    const result = await service.setKind(body.id, body.kind, { consent: body.consent });
    return jsonResponse({ ok: true, queued: result.queued === true });
  }
  if (action === 'analyze') {
    const result = await service.requestAnalyze(body.id, { consent: body.consent });
    return jsonResponse({ ok: true, queued: result.queued === true });
  }
  if (action === 'retranscribe') {
    const result = await service.requestRetranscribe(body.id);
    return jsonResponse({ ok: true, queued: result.queued === true });
  }
  if (action === 'delete') {
    await service.deleteRecord(body.id, { confirm: body.confirm });
    return jsonResponse({ ok: true });
  }
  if (action === 'updateSettings') {
    const settings = await service.updateSettings(body);
    return jsonResponse({ ok: true, settings });
  }
  if (action === 'rebuildIndex') {
    const result = await service.rebuildIndex();
    return jsonResponse({ ok: true, count: result.count });
  }
  throw new ShengjiError('unknown_action', 'Unknown action: ' + String(action), 400);
}

/**
 * Build the Request -> Response handler for /api/shengji for one service.
 * Every service method awaits the service start promise, so requests that
 * arrive before startup are safe.
 */
export function createHttpHandler(service) {
  return async function handleShengjiRequest(request) {
    let action = '';
    try {
      const url = new URL(request.url, 'http://localhost');
      action = url.searchParams.get('action') ?? '';
      const method = String(request.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'POST') {
        return errorResponse(new ShengjiError('method_not_allowed', 'Only GET and POST are supported.', 405), service, action);
      }
      if (!GET_ACTIONS.has(action) && !POST_ACTIONS.has(action)) {
        return errorResponse(new ShengjiError('unknown_action', 'Unknown action: ' + (action || '(missing)'), 400), service, action);
      }
      if (method === 'GET' && !GET_ACTIONS.has(action)) {
        return errorResponse(new ShengjiError('method_not_allowed', 'Use POST for this action.', 405), service, action);
      }
      if (method === 'POST' && !POST_ACTIONS.has(action)) {
        return errorResponse(new ShengjiError('method_not_allowed', 'Use GET for this action.', 405), service, action);
      }
      if (method === 'GET') return await handleGet(service, action, url);
      const body = await readJsonBody(request);
      return await handlePost(service, action, body);
    } catch (error) {
      return errorResponse(error, service, action);
    }
  };
}
