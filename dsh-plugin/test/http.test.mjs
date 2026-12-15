import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShengjiService } from '../lib/service.js';
import { createHttpHandler } from '../lib/http.js';
import { readSettings, DEFAULT_SETTINGS } from '../lib/settings.js';
import {
  makeVaultTree, seedTextRecord, seedAudioRecord, fakeSpeechService,
} from './helpers/fixtures.mjs';

const FIXED_NOW = new Date('2026-12-15T10:00:00.000Z');

function makeRequest(method, params = {}, body) {
  const url = new URL('http://localhost/api/shengji');
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  return new Request(url, init);
}

function makeService(t, options = {}) {
  const service = new ShengjiService({ watch: false, ...options });
  t.after(async () => { await service.stop(); });
  return service;
}

test('http rejects unknown actions and wrong methods with structured JSON errors', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault });
  const handler = createHttpHandler(service);

  let response = await handler(makeRequest('GET', { action: 'bogus' }));
  assert.equal(response.status, 400);
  assert.match(response.headers.get('content-type') ?? '', /application.json/);
  let body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'unknown_action');
  assert.equal(typeof body.error.message, 'string');

  response = await handler(makeRequest('GET', {}));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'unknown_action');

  response = await handler(makeRequest('POST', { action: 'status' }, {}));
  assert.equal(response.status, 405);
  body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(typeof body.error.code, 'string');

  response = await handler(makeRequest('GET', { action: 'createTextNote' }));
  assert.equal(response.status, 405);
  assert.equal((await response.json()).ok, false);

  response = await handler(makeRequest('DELETE', { action: 'list' }));
  assert.equal(response.status, 405);
  assert.equal((await response.json()).ok, false);

  // malformed JSON body is a 400, not an internal error
  response = await handler(new Request('http://localhost/api/shengji?action=updateSettings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{ nope',
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).ok, false);
});

test('detail and audioChunk return 404 not_found for missing data', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault });
  const handler = createHttpHandler(service);
  const missingId = 'r-1797325512000-ffffffff';

  let response = await handler(makeRequest('GET', { action: 'detail', id: missingId }));
  assert.equal(response.status, 404);
  let body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'not_found');

  response = await handler(makeRequest('GET', { action: 'detail' }));
  assert.equal(response.status, 404);

  const text = await seedTextRecord(vault, { manifest: { id: 'r-1797325512000-0000aaaa' } });
  response = await handler(makeRequest('GET', { action: 'audioChunk', id: text.id, index: 1 }));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 'not_found');
});

test('createTextNote makes the note visible, searchable and detailed', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  let response = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '今天讨论定价策略和报价' }));
  assert.equal(response.status, 200);
  let body = await response.json();
  assert.equal(body.ok, true);
  assert.match(body.id, /^r-[0-9]{13}-[0-9a-f]{8}$/);
  const id = body.id;

  response = await handler(makeRequest('GET', { action: 'list' }));
  assert.equal(response.status, 200);
  body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  assert.equal(body.items[0].id, id);
  assert.equal(body.items[0].inputType, 'text');
  assert.ok(body.items[0].title.includes('文字便签'));

  response = await handler(makeRequest('GET', { action: 'list', q: '定价策略' }));
  body = await response.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].id, id);
  assert.ok(body.items[0].snippet.text.includes('定价策略'));

  response = await handler(makeRequest('GET', { action: 'detail', id }));
  body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.detail.library.id, id);
  assert.equal(body.detail.manifest.inputType, 'text');
  assert.equal(body.detail.transcript, null);
  assert.equal(body.detail.analysis, null);
  assert.deepEqual(body.detail.revisions, { transcript: [], analysis: [] });

  response = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '   ' }));
  assert.equal(response.status, 400);
  body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(typeof body.error.code, 'string');
});

test('updateMeta validates fields, trims title, dedupes tags and reindexes', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);
  let response = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '更新备注前的原文' }));
  const { id } = await response.json();

  response = await handler(makeRequest('POST', { action: 'updateMeta' }, {
    id, title: '  新标题  ', tags: [' 预算 ', '预算', '定价'], userText: '给这条录音补一段新的备注甲乙丙',
  }));
  assert.equal(response.status, 200);
  let body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.detail.library.title, '新标题');
  assert.equal(body.detail.library.titleEdited, true);
  assert.deepEqual(body.detail.library.tags, ['预算', '定价']);
  assert.equal(body.detail.library.userText, '给这条录音补一段新的备注甲乙丙');

  // the SQLite index sees the edited note immediately
  assert.equal(service.index.query({ query: '甲乙丙' }).total, 1);
  response = await handler(makeRequest('GET', { action: 'list', q: '甲乙丙' }));
  body = await response.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].id, id);
  response = await handler(makeRequest('GET', { action: 'list', tag: '预算' }));
  assert.equal((await response.json()).total, 1);

  // updateMeta does not re-transcribe and does not start analysis
  const after = await service.store.read(id);
  assert.equal(after.current.analysis, null);
  assert.equal(after.processing.state, 'transcribed');

  const badPatches = [
    { id, kind: 'idea' },
    { id, title: '   ' },
    { id, title: 'x'.repeat(121) },
    { id, tags: 'not-an-array' },
    { id, tags: [''] },
    { id, tags: Array.from({ length: 21 }, (_, i) => 't' + i) },
    { id, userText: 123 },
    { id, userText: 'x'.repeat(100001) },
  ];
  for (const patch of badPatches) {
    response = await handler(makeRequest('POST', { action: 'updateMeta' }, patch));
    assert.equal(response.status, 400, JSON.stringify(patch).slice(0, 120));
    assert.equal((await response.json()).ok, false);
  }
  response = await handler(makeRequest('POST', { action: 'updateMeta' }, { id: 'r-1797325512000-ffffffff', title: 'x' }));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 'not_found');
  const untouched = await service.store.read(id);
  assert.equal(untouched.title, '新标题');
});

test('updateSettings requires explicit consent for autoAnalyze and persists settings', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  let response = await handler(makeRequest('POST', { action: 'updateSettings' }, { autoAnalyze: true }));
  assert.equal(response.status, 409);
  let body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'consent_required');
  assert.deepEqual(await readSettings(vault), { ...DEFAULT_SETTINGS });
  assert.deepEqual(await service.readSettings(), { ...DEFAULT_SETTINGS });

  response = await handler(makeRequest('POST', { action: 'updateSettings' }, { speechProvider: 'cloud' }));
  assert.equal(response.status, 200);
  body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.settings.speechProvider, 'cloud');
  assert.equal(body.settings.autoAnalyze, false);
  assert.equal(body.settings.analysisConsentAt, null);

  response = await handler(makeRequest('POST', { action: 'updateSettings' }, { autoAnalyze: true, analysisConsent: true }));
  assert.equal(response.status, 200);
  body = await response.json();
  assert.equal(body.settings.autoAnalyze, true);
  assert.equal(body.settings.analysisConsentAt, FIXED_NOW.toISOString());
  assert.equal((await readSettings(vault)).speechProvider, 'cloud');
  assert.equal(Object.prototype.hasOwnProperty.call(body.settings, 'analysisConsent'), false);

  // already consented: enabling again needs no new consent flag
  response = await handler(makeRequest('POST', { action: 'updateSettings' }, { autoAnalyze: true }));
  assert.equal(response.status, 200);

  for (const patch of [
    { speechProvider: 'other' },
    { autoAnalyze: 'yes' },
    { analysisConsent: 'true' },
    { theme: 'dark' },
  ]) {
    response = await handler(makeRequest('POST', { action: 'updateSettings' }, patch));
    assert.equal(response.status, 400, JSON.stringify(patch));
    assert.equal((await response.json()).ok, false);
  }
  assert.equal((await readSettings(vault)).autoAnalyze, true);
});

test('delete requires confirm:true, hides the record from detail/list and moves it to .trash', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);
  const ids = [];
  for (const text of ['要删除的文字便签', '保留的文字便签']) {
    const response = await handler(makeRequest('POST', { action: 'createTextNote' }, { text }));
    ids.push((await response.json()).id);
  }
  assert.equal((await (await handler(makeRequest('GET', { action: 'list' }))).json()).total, 2);

  let response = await handler(makeRequest('POST', { action: 'delete' }, { id: ids[0] }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).ok, false);
  assert.equal((await (await handler(makeRequest('GET', { action: 'list' }))).json()).total, 2);

  response = await handler(makeRequest('POST', { action: 'delete' }, { id: ids[0], confirm: false }));
  assert.equal(response.status, 400);

  response = await handler(makeRequest('POST', { action: 'delete' }, { id: ids[0], confirm: true }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });

  response = await handler(makeRequest('GET', { action: 'detail', id: ids[0] }));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 'not_found');

  const listBody = await (await handler(makeRequest('GET', { action: 'list' }))).json();
  assert.equal(listBody.total, 1);
  assert.deepEqual(listBody.items.map((item) => item.id), [ids[1]]);
  assert.equal(existsSync(join(vault, 'library', ids[0])), false);
  assert.equal(existsSync(join(vault, '.trash', ids[0])), true);
});

test('audioChunk returns the manifest-listed WAV with a 44-byte RIFF header and no-store caching', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedAudioRecord(vault, {
    durationMs: 30000,
    library: {
      processing: { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'Speech recognition service is unavailable.' } },
    },
  });
  const service = makeService(t, { vaultPath: vault });
  const handler = createHttpHandler(service);

  let response = await handler(makeRequest('GET', { action: 'audioChunk', id: seeded.id, index: 1 }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const buffer = Buffer.from(await response.arrayBuffer());
  assert.equal(buffer.length, seeded.manifest.audio.chunks[0].bytes);
  assert.equal(buffer.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buffer.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'fmt ');
  assert.equal(buffer.subarray(36, 40).toString('ascii'), 'data');

  for (const index of [2, 99, '../../etc/passwd', '']) {
    response = await handler(makeRequest('GET', { action: 'audioChunk', id: seeded.id, index }));
    assert.equal(response.status, 404, 'index ' + String(index));
    assert.equal((await response.json()).error.code, 'not_found');
  }
  response = await handler(makeRequest('GET', { action: 'audioChunk', id: 'r-1797325512000-ffffffff', index: 1 }));
  assert.equal(response.status, 404);
});

test('status reports vault, speech, model, counts and capped issues', async (t) => {
  const vault = await makeVaultTree(t);
  const badDir = join(vault, 'inbox', 'r-1797325512000-0000bad0');
  await mkdir(badDir, { recursive: true });
  await writeFile(join(badDir, 'manifest.json'), '{ not json');

  const speech = fakeSpeechService();
  const service = makeService(t, {
    vaultPath: vault,
    speechToText: () => speech,
    agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }) }),
  });
  const handler = createHttpHandler(service);

  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '状态测试便签' }));
  assert.equal(created.status, 200);

  let response = await handler(makeRequest('GET', { action: 'status' }));
  assert.equal(response.status, 200);
  let body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.vault.path, vault);
  assert.equal(body.vault.exists, true);
  assert.equal(body.vault.writable, true);
  assert.ok(body.vault.bytes > 0);
  assert.ok(body.vault.fileCount > 0);
  assert.equal(body.settings.speechProvider, 'local');
  assert.equal(body.speech.selected, 'local');
  assert.equal(body.speech.ready, true);
  assert.equal(body.speech.provider.id, 'sensevoice-local');
  assert.deepEqual(body.speech.providers, [{ id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', phase: 'ready' }]);
  assert.deepEqual(body.model, { provider: 'deepseek-official', model: 'deepseek-chat' });
  assert.equal(body.counts.total, 1);
  assert.equal(body.counts.todo, 1);
  assert.equal(body.counts.working, 0);
  assert.equal(body.counts.ready, 0);
  assert.equal(body.counts.attention, 0);
  assert.ok(body.issues.some((issue) => issue.code === 'MANIFEST_INVALID_JSON'));
  assert.ok(body.issues.length <= 20);

  service.report = { ...service.report, issues: Array.from({ length: 30 }, (_, i) => ({ code: 'i' + i, message: 'm', path: 'p' })) };
  body = await (await handler(makeRequest('GET', { action: 'status' }))).json();
  assert.equal(body.issues.length, 20);
});

test('status answers 200 with exists:false for a missing vault and never creates it', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'shengji-missing-http-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const vault = join(parent, 'Vault');
  const service = makeService(t, { vaultPath: vault });
  const handler = createHttpHandler(service);

  const response = await handler(makeRequest('GET', { action: 'status' }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.vault.exists, false);
  assert.equal(body.vault.writable, false);
  assert.equal(body.vault.bytes, 0);
  assert.equal(body.vault.fileCount, 0);
  assert.deepEqual(body.counts, { total: 0, todo: 0, working: 0, ready: 0, attention: 0 });
  assert.equal(body.speech.selected, 'local');
  assert.equal(body.speech.ready, false);
  assert.equal(body.speech.provider, null);
  assert.equal(body.model, null);
  assert.ok(body.issues.some((issue) => issue.code === 'vault_missing'));
  assert.equal(existsSync(vault), false);
});

test('list from/to accept ISO and YYYY-MM-DD with inclusive local-day boundaries', async (t) => {
  const vault = await makeVaultTree(t);
  const local = (day, h = 0, m = 0, s = 0, ms = 0) => new Date(2026, 11, day, h, m, s, ms).toISOString();
  const rows = [
    { id: 'r-1797325512000-00000001', createdAt: local(14, 23, 59, 59, 999) },
    { id: 'r-1797325512000-00000002', createdAt: local(15, 0, 0, 0, 0) },
    { id: 'r-1797325512000-00000003', createdAt: local(15, 23, 59, 59, 999) },
    { id: 'r-1797325512000-00000004', createdAt: local(16, 0, 0, 0, 0) },
  ];
  for (let i = 0; i < rows.length; i += 1) {
    await seedTextRecord(vault, {
      manifest: { id: rows[i].id, createdAt: rows[i].createdAt },
      library: {
        title: '日期 ' + i, createdAt: rows[i].createdAt, updatedAt: rows[i].createdAt,
        processing: { state: 'transcribed', error: null },
      },
    });
  }
  const service = makeService(t, { vaultPath: vault });
  await service.start();
  const handler = createHttpHandler(service);

  let body = await (await handler(makeRequest('GET', { action: 'list', from: '2026-12-15', to: '2026-12-15' }))).json();
  assert.equal(body.total, 2);
  assert.deepEqual(body.items.map((i) => i.id).sort(), [rows[1].id, rows[2].id]);

  body = await (await handler(makeRequest('GET', { action: 'list', from: rows[1].createdAt, to: rows[2].createdAt }))).json();
  assert.equal(body.total, 2);

  body = await (await handler(makeRequest('GET', { action: 'list', to: '2026-12-14' }))).json();
  assert.equal(body.total, 1);

  const bad = await handler(makeRequest('GET', { action: 'list', from: 'not-a-date' }));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).ok, false);
});

test('internal errors return a generic 500 message without leaking content', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault });
  const handler = createHttpHandler(service);
  service.status = async () => { throw new Error('超级秘密逐字稿不应该出现在响应里'); };
  const response = await handler(makeRequest('GET', { action: 'status' }));
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'internal_error');
  assert.equal(body.error.message.includes('超级秘密'), false);
  assert.ok(body.error.message.length > 0);
});

test('analyze enforces transcript_missing, consent_required and writes consent when given', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  const audio = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-00a0a0a0' },
    library: { processing: { state: 'transcribed', error: null }, current: { transcript: null, analysis: null } },
  });
  let response = await handler(makeRequest('POST', { action: 'analyze' }, { id: audio.id, consent: true }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'transcript_missing');
  assert.equal((await service.readSettings()).analysisConsentAt, null);

  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '可以整理的纯文字便签' }));
  const { id } = await created.json();
  const calls = [];
  service.queue.requestAnalyze = async (target) => { calls.push(target); };

  response = await handler(makeRequest('POST', { action: 'analyze' }, { id }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'consent_required');
  assert.equal(calls.length, 0);
  assert.equal((await service.readSettings()).analysisConsentAt, null);

  response = await handler(makeRequest('POST', { action: 'analyze' }, { id, consent: true }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.queued, true);
  assert.deepEqual(calls, [id]);
  assert.equal((await service.readSettings()).analysisConsentAt, FIXED_NOW.toISOString());
});

test('setKind changes the kind, requires consent with content and skips analysis without content', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '用来切换模板的便签' }));
  const { id } = await created.json();
  const calls = [];
  service.queue.requestAnalyze = async (target) => { calls.push(target); };

  let response = await handler(makeRequest('POST', { action: 'setKind' }, { id, kind: 'meeting' }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'consent_required');
  assert.equal((await service.detail(id)).library.kind, 'idea');

  response = await handler(makeRequest('POST', { action: 'setKind' }, { id, kind: 'meeting', consent: true }));
  assert.equal(response.status, 200);
  let body = await response.json();
  assert.equal(body.queued, true);
  assert.deepEqual(calls, [id]);
  assert.equal((await service.detail(id)).library.kind, 'meeting');
  assert.equal((await service.readSettings()).analysisConsentAt, FIXED_NOW.toISOString());

  response = await handler(makeRequest('POST', { action: 'setKind' }, { id, kind: 'meeting' }));
  body = await response.json();
  assert.equal(body.queued, false);
  assert.equal(calls.length, 1);

  response = await handler(makeRequest('POST', { action: 'setKind' }, { id, kind: 'other' }));
  assert.equal(response.status, 400);

  const audio = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-00b0b0b0' },
    library: { processing: { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'no speech' } } },
  });
  response = await handler(makeRequest('POST', { action: 'setKind' }, { id: audio.id, kind: 'idea' }));
  assert.equal(response.status, 200);
  body = await response.json();
  assert.equal(body.queued, false);
  assert.equal((await service.detail(audio.id)).library.kind, 'idea');
});

test('retranscribe queues transcription without changing the speech provider setting', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  await handler(makeRequest('POST', { action: 'updateSettings' }, { speechProvider: 'cloud' }));
  const audio = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-00c0c0c0' },
    library: { processing: { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'no speech' } } },
  });
  const calls = [];
  service.queue.requestTranscribe = async (target) => { calls.push(target); };

  const response = await handler(makeRequest('POST', { action: 'retranscribe' }, { id: audio.id }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.queued, true);
  assert.deepEqual(calls, [audio.id]);
  assert.equal((await service.readSettings()).speechProvider, 'cloud');

  const text = await seedTextRecord(vault, { manifest: { id: 'r-1797325512000-00d0d0d0' } });
  const textResponse = await handler(makeRequest('POST', { action: 'retranscribe' }, { id: text.id }));
  assert.equal(textResponse.status, 400);
});

test('POST rebuildIndex returns the rebuilt record count', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);
  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '重建索引便签' }));
  assert.equal(created.status, 200);
  const response = await handler(makeRequest('POST', { action: 'rebuildIndex' }, {}));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.count, 1);
});

test('queue submission rejections are not reported as queued success', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '提交失败回归便签' }));
  const { id } = await created.json();
  const failure = new Error('queue submission rejected');
  service.queue.requestAnalyze = () => Promise.reject(failure);

  await assert.rejects(() => service.requestAnalyze(id, { consent: true }), /queue submission rejected/);
  let response = await handler(makeRequest('POST', { action: 'analyze' }, { id }));
  assert.equal(response.status, 500);
  let body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'internal_error');

  await assert.rejects(() => service.setKind(id, 'meeting', { consent: true }), /queue submission rejected/);
  response = await handler(makeRequest('POST', { action: 'setKind' }, { id, kind: 'idea', consent: true }));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).ok, false);

  const audio = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-00e0e0e0' },
    library: { processing: { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'no speech' } } },
  });
  service.queue.requestTranscribe = () => Promise.reject(failure);
  await assert.rejects(() => service.requestRetranscribe(audio.id), /queue submission rejected/);
  response = await handler(makeRequest('POST', { action: 'retranscribe' }, { id: audio.id }));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).ok, false);
});

test('busy queue still propagates a delayed submission rejection and never returns queued success', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const handler = createHttpHandler(service);

  const created = await handler(makeRequest('POST', { action: 'createTextNote' }, { text: '忙碌队列延迟拒绝便签' }));
  const { id } = await created.json();

  // queue.idle() stays pending forever, as if another job were still running.
  service.queue.idle = () => new Promise(() => {});
  service.queue.requestAnalyze = () => new Promise((_, reject) => {
    setTimeout(() => reject(new Error('delayed analyze submission rejected')), 15);
  });

  await assert.rejects(
    () => service.requestAnalyze(id, { consent: true }),
    /delayed analyze submission rejected/,
  );
  let response = await handler(makeRequest('POST', { action: 'analyze' }, { id }));
  assert.equal(response.status, 500);
  let body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'internal_error');

  await assert.rejects(
    () => service.setKind(id, 'meeting', { consent: true }),
    /delayed analyze submission rejected/,
  );

  const audio = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-00f0f0f0' },
    library: { processing: { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'no speech' } } },
  });
  service.queue.requestTranscribe = () => new Promise((_, reject) => {
    setTimeout(() => reject(new Error('delayed transcribe submission rejected')), 15);
  });
  await assert.rejects(
    () => service.requestRetranscribe(audio.id),
    /delayed transcribe submission rejected/,
  );
  response = await handler(makeRequest('POST', { action: 'retranscribe' }, { id: audio.id }));
  assert.equal(response.status, 500);
  body = await response.json();
  assert.equal(body.ok, false);
});

test('service action returns as soon as the queue accepts, without waiting for the job promise', async (t) => {
  const vault = await makeVaultTree(t);
  const service = makeService(t, { vaultPath: vault, now: () => FIXED_NOW });
  const created = await service.createTextNote('队列接受信号便签');

  let acceptedCalls = 0;
  service.queue.requestAnalyze = (target, options = {}) => {
    acceptedCalls += 1;
    options.onAccepted();
    return new Promise(() => {});
  };
  const outcome = await Promise.race([
    service.requestAnalyze(created.id, { consent: true }),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 300)),
  ]);
  assert.notEqual(outcome, 'timeout');
  assert.equal(outcome.queued, true);
  assert.equal(acceptedCalls, 1);
});
