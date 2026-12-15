import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShengjiService } from '../lib/service.js';
import { createTextNote } from '../lib/intake.js';
import {
  makeVaultTree, seedAudioRecord, seedTextRecord, transcriptDoc, analysisDoc,
  meetingResult, ideaResult, fakeSpeechService, waitUntil, deferred,
} from './helpers/fixtures.mjs';

const localIso = (h, m = 0, s = 0, ms = 0) => new Date(2026, 11, 15, h, m, s, ms).toISOString();

const ID_A = 'r-1797325512000-a1b2c3d4';
const ID_B = 'r-1797325812000-c3d4e5f6';
const ID_C = 'r-1797325912000-0badf00d';
const ID_D = 'r-1797325913000-0badf00e';
const ID_R1 = 'r-1797325914000-0badf00f';
const ID_R2 = 'r-1797325915000-0badf010';
const ID_R3 = 'r-1797325916000-0badf011';
const ID_R4 = 'r-1797325917000-0badf012';

const SEGMENTS = [
  { index: 0, startMs: 0, endMs: 10000, text: '开场寒暄', speakerId: null },
  { index: 1, startMs: 10000, endMs: 20000, text: '我们讨论 a+b 和 pricing 方案', speakerId: null },
  { index: 2, startMs: 20000, endMs: 30000, text: '定价要考虑预算', speakerId: null },
];

/** Seed a library/<id> record with valid source + optional derived JSON files. */
async function seedIndexable(vault, {
  id, audio = true, kind = audio ? 'meeting' : 'idea', createdAt, title,
  tags = [], userText = '', state = 'ready', error = null,
  segments = null, analysisResult = null,
}) {
  const current = {
    transcript: audio && segments ? 1 : null,
    analysis: analysisResult ? 1 : null,
  };
  const library = {
    title, tags, kind, userText, createdAt, updatedAt: createdAt,
    processing: { state, error }, current,
  };
  const seeded = audio
    ? await seedAudioRecord(vault, {
      durationMs: 30000,
      manifest: { id, createdAt, kindIntent: kind },
      library,
    })
    : await seedTextRecord(vault, {
      manifest: { id, createdAt, kindIntent: kind, text: userText || '文字正文' },
      library,
    });
  const derivedDir = join(seeded.dir, 'derived');
  if (current.transcript === 1) {
    await mkdir(derivedDir, { recursive: true });
    const transcript = transcriptDoc({ id, createdAt, durationMs: 30000, segments });
    await writeFile(join(derivedDir, 'transcript-1.json'), JSON.stringify(transcript, null, 2));
  }
  if (current.analysis === 1) {
    await mkdir(derivedDir, { recursive: true });
    const analysis = analysisDoc({ id, template: kind, result: analysisResult });
    await writeFile(join(derivedDir, 'analysis-1.json'), JSON.stringify(analysis, null, 2));
  }
  return { id, ...seeded };
}

async function seedLibraryFixture(vault) {
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价', '产品'],
    segments: SEGMENTS, analysisResult: meetingResult({ summary: '团队讨论了定价方案与下一步。' }),
  });
  await seedIndexable(vault, {
    id: ID_B, audio: false, createdAt: localIso(9), title: '预算便签', tags: ['预算'],
    userText: '预算是今年的重点，先做预算表。', analysisResult: ideaResult(),
  });
  await seedIndexable(vault, {
    id: ID_C, createdAt: localIso(10), title: '等待整理',
    state: 'transcribed',
    segments: [{ index: 0, startMs: 0, endMs: 5000, text: '等待整理的逐字稿', speakerId: null }],
  });
  await seedIndexable(vault, {
    id: ID_D, kind: 'idea', createdAt: localIso(8), title: '缺少模型',
    state: 'needs_setup',
    error: { step: 'analyze', code: 'model_unavailable', message: 'no model configured' },
  });
}

test('service.list maps q/kind/type/status/tag/date and clamps limit/offset', async (t) => {
  const vault = await makeVaultTree(t);
  await seedLibraryFixture(vault);
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  t.after(() => service.stop());

  assert.ok(existsSync(join(vault, 'index', 'shengji.sqlite')));
  assert.equal(service.indexIssue, null);

  const all = await service.list();
  assert.equal(all.total, 4);
  assert.deepEqual(all.items.map((i) => i.id), [ID_A, ID_C, ID_B, ID_D]);

  const hit = await service.list({ q: '定价' });
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].id, ID_A);
  assert.ok(hit.items[0].snippet.text.includes('定价'));
  assert.equal(hit.items[0].snippet.startMs, 20000);
  assert.equal((await service.list({ q: 'PRICING' })).total, 1);
  const plus = (await service.list({ q: 'a+b' })).items[0];
  assert.equal(plus.id, ID_A);
  assert.equal(plus.snippet.startMs, 10000);
  assert.equal(plus.snippet.endMs, 20000);
  assert.equal((await service.list({ q: '价 不存在的词' })).total, 0);

  assert.deepEqual((await service.list({ type: 'text' })).items.map((i) => i.id), [ID_B]);
  assert.deepEqual((await service.list({ kind: 'idea' })).items.map((i) => i.id), [ID_B, ID_D]);
  assert.deepEqual((await service.list({ status: 'todo' })).items.map((i) => i.id), [ID_C]);
  assert.deepEqual((await service.list({ status: 'ready' })).items.map((i) => i.id), [ID_A, ID_B]);
  assert.deepEqual((await service.list({ status: 'attention' })).items.map((i) => i.id), [ID_D]);
  assert.equal((await service.list({ status: 'working' })).total, 0);
  assert.equal((await service.list({ status: 'all' })).total, 4);
  assert.deepEqual((await service.list({ tag: '预算' })).items.map((i) => i.id), [ID_B]);

  const attention = (await service.list({ status: 'attention' })).items[0];
  assert.equal(attention.state, 'needs_setup');
  assert.deepEqual(attention.error, { step: 'analyze', code: 'model_unavailable', message: 'no model configured' });
  assert.equal(attention.durationMs, 30000);
  assert.equal(attention.snippet, null);
  assert.deepEqual(attention.tags, []);

  const from = new Date(2026, 11, 15, 9, 30, 0, 0).getTime();
  const to = new Date(2026, 11, 15, 12, 30, 0, 0).getTime();
  assert.deepEqual((await service.list({ fromMs: from, toMs: to })).items.map((i) => i.id), [ID_A, ID_C]);
  assert.equal((await service.list({ fromMs: Date.parse(localIso(10)) })).total, 2);
  assert.equal((await service.list({ toMs: Date.parse(localIso(10)) })).total, 3);
  assert.equal((await service.list({ fromMs: to + 1 })).total, 0);

  const page = await service.list({ limit: 1, offset: 1 });
  assert.equal(page.total, 4);
  assert.deepEqual(page.items.map((i) => i.id), [ID_C]);
  assert.equal((await service.list({ limit: 0 })).items.length, 1); // clamped to 1
  assert.equal((await service.list({ limit: -4 })).items.length, 1);
  assert.equal((await service.list({ offset: -9 })).items.length, 4);

  const emptyAll = await service.list({ q: '' });
  const a = emptyAll.items.find((i) => i.id === ID_A);
  assert.deepEqual(a.snippet, { text: '团队讨论了定价方案与下一步。', startMs: null, endMs: null });

  // Spy on the index call to pin the HTTP-facing parameter mapping and clamps.
  const calls = [];
  const originalQuery = service.index.query.bind(service.index);
  service.index.query = (params) => { calls.push(params); return originalQuery(params); };
  await service.list({
    q: '定价', kind: 'meeting', type: 'audio', status: 'todo', tag: '产品',
    fromMs: 1, toMs: 2, limit: 9999, offset: -7,
  });
  assert.equal(calls[0].query, '定价');
  assert.equal(calls[0].kind, 'meeting');
  assert.equal(calls[0].inputType, 'audio');
  assert.deepEqual(calls[0].states, ['queued', 'transcribed']);
  assert.equal(calls[0].tag, '产品');
  assert.equal(calls[0].fromMs, 1);
  assert.equal(calls[0].toMs, 2);
  assert.equal(calls[0].limit, 200);
  assert.equal(calls[0].offset, 0);
  await service.list({});
  assert.equal(calls[1].query, '');
  assert.equal(calls[1].kind, null);
  assert.equal(calls[1].inputType, null);
  assert.equal(calls[1].states, null);
  assert.equal(calls[1].tag, null);
  assert.equal(calls[1].limit, 50);
  assert.equal(calls[1].offset, 0);
  await service.list({ status: 'all', type: 'text', limit: '12', offset: '2' });
  assert.equal(calls[2].states, null);
  assert.equal(calls[2].inputType, 'text');
  assert.equal(calls[2].limit, 12);
  assert.equal(calls[2].offset, 2);
  service.index.query = originalQuery;
});

test('reconcile/queue refresh the index, deletion drops it, rebuildIndex recreates a deleted db', async (t) => {
  const vault = await makeVaultTree(t);
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价'],
    segments: SEGMENTS, analysisResult: meetingResult(),
  });
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  t.after(() => service.stop());
  assert.equal((await service.list({ q: '定价' })).total, 1);

  const note = await createTextNote(vault, '新的文字便签，聊定价与预算。', {
    now: () => new Date('2026-12-15T15:00:00.000Z'),
  });
  await service.reconcileNow();
  await service.queue.idle();
  await waitUntil(async () => (await service.store.read(note.id))?.processing.state === 'transcribed', 4000);
  const afterIngest = await service.list({ q: '聊定价' });
  assert.equal(afterIngest.total, 1);
  assert.equal(afterIngest.items[0].id, note.id);
  assert.equal(afterIngest.items[0].state, 'transcribed');
  assert.equal(afterIngest.items[0].snippet.startMs, null);

  assert.equal((await service.store.delete(ID_A)) !== null, true);
  await service.reconcileNow();
  assert.equal((await service.list({ q: 'PRICING' })).total, 0);
  assert.equal((await service.list({})).total, 1);
  assert.equal(service.index.query({ query: 'PRICING' }).total, 0);

  const dbPath = join(vault, 'index', 'shengji.sqlite');
  await rm(dbPath);
  assert.equal(existsSync(dbPath), false);
  const rebuilt = await service.rebuildIndex();
  assert.deepEqual(rebuilt, { count: 1 });
  assert.ok(existsSync(dbPath));
  const afterRebuild = await service.list({ q: '聊定价' });
  assert.equal(afterRebuild.total, 1);
  assert.equal(afterRebuild.items[0].id, note.id);

  // a fresh service starts by rebuilding from library/ + derived/ alone
  await service.stop();
  await rm(dbPath);
  const second = new ShengjiService({ vaultPath: vault, watch: false });
  await second.start();
  t.after(() => second.stop());
  assert.equal((await second.list({ q: '聊定价' })).total, 1);
  assert.equal(second.indexIssue, null);
});

test('index failure keeps current results and rebuild restores state', async (t) => {
  const vault = await makeVaultTree(t);
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价'],
    segments: SEGMENTS, analysisResult: meetingResult(),
  });
  const service = new ShengjiService({
    vaultPath: vault, watch: false,
    speechToText: () => fakeSpeechService({ text: '新的转写 pricing 方案' }),
  });
  await service.start();
  t.after(() => service.stop());
  const before = await service.store.read(ID_A);
  assert.equal(before.current.transcript, 1);
  assert.equal(before.current.analysis, 1);

  service.index.upsert = () => { throw new Error('index down'); };
  await service.queue.requestTranscribe(ID_A);

  const failed = await service.store.read(ID_A);
  assert.equal(failed.processing.state, 'failed');
  assert.deepEqual(failed.processing.error, { step: 'index', code: 'index_failed', message: 'index down' });
  assert.equal(failed.current.analysis, 1);
  assert.equal(failed.current.transcript, 2);
  assert.ok(service.indexIssue);
  assert.equal(service.indexIssue.step, 'index');
  assert.equal(service.indexIssue.code, 'index_failed');
  assert.equal(service.indexIssue.message, 'index down');
  // the last good index rows are still there
  assert.equal(service.index.query({ query: '定价' }).total, 1);

  const rebuilt = await service.rebuildIndex();
  assert.deepEqual(rebuilt, { count: 1 });
  const restored = await service.store.read(ID_A);
  assert.equal(restored.processing.state, 'ready');
  assert.equal(restored.processing.error, null);
  assert.equal(restored.current.analysis, 1);
  assert.equal(service.indexIssue, null);
  const ready = await service.list({ status: 'ready' });
  assert.equal(ready.total, 1);
  assert.equal(ready.items[0].id, ID_A);
  assert.equal((await service.list({ q: '新的转写' })).total, 1);
});

test('rebuildIndex restores index-error states from current revisions', async (t) => {
  const vault = await makeVaultTree(t);
  const indexError = { step: 'index', code: 'index_failed', message: 'index down' };
  await seedIndexable(vault, {
    id: ID_R1, createdAt: localIso(12), title: 'R1', state: 'failed', error: indexError,
    segments: SEGMENTS, analysisResult: meetingResult(),
  });
  await seedIndexable(vault, {
    id: ID_R2, createdAt: localIso(11), title: 'R2', state: 'failed', error: indexError,
    segments: SEGMENTS.slice(0, 1),
  });
  await seedIndexable(vault, {
    id: ID_R3, audio: false, createdAt: localIso(10), title: 'R3', state: 'failed', error: indexError,
    userText: '纯文字便签',
  });
  await seedIndexable(vault, {
    id: ID_R4, createdAt: localIso(9), title: 'R4', state: 'failed', error: indexError,
  });
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  // Keep queue.kick from starting a transcription for the restored queued R4.
  service.queue.kick = async () => {};
  await service.start();
  t.after(() => service.stop());

  const out = await service.rebuildIndex();
  assert.equal(out.count, 4);
  const stateOf = async (id) => (await service.store.read(id)).processing;
  assert.deepEqual(await stateOf(ID_R1), { state: 'ready', error: null });
  assert.deepEqual(await stateOf(ID_R2), { state: 'transcribed', error: null });
  assert.deepEqual(await stateOf(ID_R3), { state: 'transcribed', error: null });
  assert.deepEqual(await stateOf(ID_R4), { state: 'queued', error: null });
  assert.equal(service.index.query({ query: '定价' }).items[0].state, 'ready');
});

test('start records indexIssue and resolves when the index cannot be built', async (t) => {
  const vault = await makeVaultTree(t);
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  service.index = {
    open() { throw new Error('index unavailable'); },
    rebuild() { throw new Error('index unavailable'); },
    close() {},
    upsert() {},
    remove() {},
    query() { return { total: 0, items: [] }; },
  };
  await service.start(); // must not throw
  assert.ok(service.indexIssue);
  assert.equal(service.indexIssue.step, 'index');
  assert.equal(service.indexIssue.code, 'index_failed');
  assert.ok(service.indexIssue.message.includes('index unavailable'));
  assert.deepEqual(await service.list(), { total: 0, items: [] });
});

test('start rebuilds and recovers when the sqlite file is corrupt', async (t) => {
  const vault = await makeVaultTree(t);
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价'],
    segments: SEGMENTS, analysisResult: meetingResult(),
  });
  await writeFile(join(vault, 'index', 'shengji.sqlite'), 'this is not sqlite');
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  t.after(() => service.stop());
  assert.equal(service.indexIssue, null);
  assert.equal((await service.list({ q: '定价' })).total, 1);
});
test('missing vault: list/rebuildIndex short-circuit and create no directories', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'shengji-missing-index-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const vault = join(parent, 'Vault');
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  assert.equal(service.vaultIssue, 'vault_missing');
  assert.deepEqual(await service.list(), { total: 0, items: [] });
  assert.deepEqual(await service.list({ q: '定价' }), { total: 0, items: [] });
  assert.deepEqual(await service.rebuildIndex(), { count: 0 });
  assert.equal(existsSync(vault), false);
  assert.equal(existsSync(join(vault, 'index')), false);
  assert.equal(existsSync(join(vault, 'index', 'shengji.sqlite')), false);
  await service.stop();
  assert.equal(existsSync(vault), false);
});

test('in-flight reconcile does not resurrect a record deleted after its snapshot', async (t) => {
  const vault = await makeVaultTree(t);
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价'],
    segments: SEGMENTS, analysisResult: meetingResult(),
  });
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  t.after(() => service.stop());
  assert.equal((await service.list({})).total, 1);

  const originalAllDetails = service.store.allDetails.bind(service.store);
  const snapshotReady = deferred();
  const gate = deferred();
  service.store.allDetails = async () => {
    const details = await originalAllDetails();
    snapshotReady.resolve();
    await gate.promise;
    return details;
  };

  const pending = service.reconcileNow();
  await snapshotReady.promise;
  assert.equal(await service.store.delete(ID_A), true);
  service.index.remove(ID_A);
  assert.equal(service.index.query({}).total, 0);
  gate.resolve();
  await pending;
  assert.equal(service.index.query({}).total, 0);
  assert.equal((await service.list({})).total, 0);
});
