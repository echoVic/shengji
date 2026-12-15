import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShengjiService } from '../lib/service.js';
import { RecordStore } from '../lib/store.js';
import { ProcessingQueue } from '../lib/queue.js';
import { createTextNote } from '../lib/intake.js';
import { writeSettings, readSettings, DEFAULT_SETTINGS } from '../lib/settings.js';
import { makeVaultTree, seedInboxAudio, seedAudioRecord, seedTextRecord, fakeSpeechService, ideaResult, meetingResult, deferred, waitUntil } from './helpers/fixtures.mjs';
import { fakeTextLlm } from './helpers/fake-llm.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('start reconciles existing inbox and watcher accepts a later inbox atomically', async (t) => {
  const vault = await makeVaultTree(t);
  const first = await seedInboxAudio(vault, { durationMs: 1000 });
  const speech = fakeSpeechService({ text: '第一条转写' });
  const s = new ShengjiService({ vaultPath: vault, watch: true, debounceMs: 20, speechToText: () => speech });
  await s.start();
  assert.ok(s.store instanceof RecordStore);
  assert.ok(s.queue instanceof ProcessingQueue);
  assert.ok(await s.store.read(first.id));

  const note = await createTextNote(vault, '后来的一条文字便签', { now: () => new Date('2026-12-15T10:30:00.000Z') });
  await waitUntil(async () => (await s.store.list()).length === 2, 4000);
  assert.ok(await s.store.read(note.id));
  await waitUntil(async () => (await s.store.read(first.id)).processing.state === 'transcribed', 4000);
  await s.stop();

  // after stop the watcher no longer ingests anything
  const later = await createTextNote(vault, '停止后不应被接收', { now: () => new Date('2026-12-15T10:31:00.000Z') });
  await sleep(100);
  assert.equal(await s.store.read(later.id), null);
});

test('start on a missing vault records vault_missing without creating it, then recovers on retry', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'shengji-missing-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const missing = join(parent, 'Vault');
  const s = new ShengjiService({ vaultPath: missing, watch: true });
  await s.start();
  assert.equal(s.vaultIssue, 'vault_missing');
  assert.equal(existsSync(missing), false);
  await s.stop();
  assert.equal(existsSync(missing), false);

  await mkdir(missing);
  await s.start();
  assert.equal(s.vaultIssue, null);
  assert.deepEqual(await s.store.list(), []);
  assert.ok(existsSync(join(missing, 'inbox')));
  assert.ok(existsSync(join(missing, 'library')));
  await s.stop();
});

test('reconcileNow is single-flight, ingests the inbox and kicks processing', async (t) => {
  const vault = await makeVaultTree(t);
  const changed = [];
  const s = new ShengjiService({
    vaultPath: vault,
    watch: false,
    speechToText: () => fakeSpeechService({ text: '单飞' }),
    onChanged: async (id) => { changed.push(id); },
  });
  await s.start();
  assert.deepEqual(await s.store.list(), []);

  const incoming = await seedInboxAudio(vault, { durationMs: 1000 });
  const p1 = s.reconcileNow();
  const p2 = s.reconcileNow();
  assert.equal(p1, p2);
  const report = await p1;
  assert.ok(report.ingested.includes(incoming.id));
  assert.deepEqual(s.report, report);
  await s.queue.idle();
  const lib = await s.store.read(incoming.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.transcript, 1);
  assert.ok(changed.includes(incoming.id));
  await s.stop();
});

test('reconcile interval picks up new inbox entries and stop clears timers', async (t) => {
  const vault = await makeVaultTree(t);
  const s = new ShengjiService({
    vaultPath: vault, watch: false, reconcileIntervalMs: 25,
    speechToText: () => fakeSpeechService(),
  });
  await s.start();
  const incoming = await seedInboxAudio(vault, { durationMs: 1000 });
  await waitUntil(async () => (await s.store.read(incoming.id)) !== null, 1000);
  await s.stop();

  const post = await createTextNote(vault, '停止后不扫描', { now: () => new Date('2026-12-15T11:00:00.000Z') });
  await sleep(100);
  assert.equal(await s.store.read(post.id), null);
});

test('settings are read freshly on every check (no cached copy)', async (t) => {
  const vault = await makeVaultTree(t);
  const s = new ShengjiService({ vaultPath: vault, watch: false });
  await s.start();
  let settings = await s.readSettings();
  assert.equal(settings.autoAnalyze, false);
  await writeSettings(vault, { ...DEFAULT_SETTINGS, autoAnalyze: true });
  settings = await s.readSettings();
  assert.equal(settings.autoAnalyze, true);
  assert.deepEqual(await readSettings(vault), settings);
  await s.stop();
});

test('watch: false does not install a watcher', async (t) => {
  const vault = await makeVaultTree(t);
  const s = new ShengjiService({ vaultPath: vault, watch: false, debounceMs: 20 });
  await s.start();
  assert.equal(s.watcher, null);
  const note = await createTextNote(vault, '没有 watcher', { now: () => new Date('2026-12-15T12:00:00.000Z') });
  await sleep(80);
  assert.equal(await s.store.read(note.id), null);
  await s.stop();
});

test('a corrupt or newer-schema library record does not brick start/list/status/detail', async (t) => {
  const vault = await makeVaultTree(t);
  const good = await seedTextRecord(vault, { manifest: { id: 'r-1797325812000-aaa00001' } });
  const corrupt = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-bbb00002' },
  });
  await writeFile(join(vault, 'library', corrupt.id, 'library.json'), '{ not json');
  const future = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-ccc00003' },
  });
  await writeFile(
    join(vault, 'library', future.id, 'library.json'),
    JSON.stringify({ ...future.library, schemaVersion: 2 }),
  );

  const s = new ShengjiService({ vaultPath: vault, watch: false, speechToText: () => fakeSpeechService() });
  await s.start(); // must resolve despite the unreadable records
  const listed = await s.list({});
  assert.deepEqual(listed.items.map((item) => item.id), [good.id]);
  const status = await s.status();
  assert.ok(status.issues.some((issue) => issue.id === corrupt.id && issue.step === 'library'));
  assert.ok(status.issues.some((issue) => issue.id === future.id && issue.code === 'UNSUPPORTED_SCHEMA'));
  assert.equal((await s.detail(good.id)).library.id, good.id);
  assert.ok((s.report?.issues ?? []).some((issue) => issue.id === corrupt.id));
  await s.stop();
});

test('setKind during an in-flight analysis forces an idea-template re-analysis and a new revision', async (t) => {
  const textMeetingResult = () => {
    const base = meetingResult();
    return {
      ...base,
      chapters: [],
      decisions: base.decisions.map((item) => ({ ...item, atMs: null })),
      actionItems: base.actionItems.map((item) => ({ ...item, atMs: null })),
      openQuestions: base.openQuestions.map((item) => ({ ...item, atMs: null })),
      risks: base.risks.map((item) => ({ ...item, atMs: null })),
      highlights: base.highlights.map((item) => ({ ...item, atMs: null })),
    };
  };
  const textIdeaResult = () => {
    const base = ideaResult();
    return { ...base, quotes: base.quotes.map((item) => ({ ...item, startMs: null })) };
  };
  const vault = await makeVaultTree(t);
  const seeded = await seedTextRecord(vault, { library: { kind: 'meeting' } });
  const id = seeded.id;
  let llm = fakeTextLlm(JSON.stringify(textMeetingResult()));
  const s = new ShengjiService({
    vaultPath: vault, watch: false, llm: () => llm,
    agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) }),
  });
  await s.start();
  await s.queue.idle();
  assert.equal((await s.store.read(id)).processing.state, 'transcribed');

  await s.requestAnalyze(id, { consent: true });
  await waitUntil(async () => (await s.store.read(id)).processing.state === 'ready');
  assert.equal((await s.store.read(id)).current.analysis, 1);
  assert.equal((await s.store.readAnalysis(id)).template, 'meeting');

  const gate = deferred();
  const firstLlm = {
    requests: [],
    stream(request) {
      this.requests.push(request);
      return (async function* () {
        await gate.promise;
        yield { type: 'text-delta', text: JSON.stringify(textMeetingResult()) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  llm = firstLlm;
  await s.requestAnalyze(id, { consent: true });
  await waitUntil(() => firstLlm.requests.length === 1);

  llm = fakeTextLlm(JSON.stringify(textIdeaResult()));
  const outcome = await s.setKind(id, 'idea', { consent: true });
  assert.deepEqual(outcome, { queued: true });
  gate.resolve();
  await waitUntil(async () => {
    const lib = await s.store.read(id);
    return lib.processing.state === 'ready' && lib.current.analysis === 3;
  });
  const final = await s.store.read(id);
  assert.equal(final.kind, 'idea');
  assert.equal((await s.store.readAnalysis(id)).template, 'idea');
  assert.equal((await s.store.readAnalysis(id, 2)).template, 'meeting');
  await s.stop();
});
