import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { RecordStore } from '../lib/store.js';
import { ProcessingQueue } from '../lib/queue.js';
import { writeSettings, DEFAULT_SETTINGS } from '../lib/settings.js';
import { SetupRequiredError } from '../lib/errors.js';
import {
  makeVaultTree, seedAudioRecord, seedTextRecord, meetingResult, ideaResult,
  waitUntil, deferred,
} from './helpers/fixtures.mjs';
import { fakeTextLlm } from './helpers/fake-llm.mjs';

const NOW = '2026-12-15T09:20:00.000Z';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function localSnapshot() {
  return { providers: [{ id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', preparation: { phase: 'ready' } }] };
}

function makeSpeech({ text = '先算成本再定价。', snapshot, fail = null, delay = 0 } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  return {
    calls,
    get maxActive() { return maxActive; },
    snapshot() { return structuredClone(snapshot ?? localSnapshot()); },
    resolve(request) { return { providerId: request.providerId, language: request.language, audio: request.audio }; },
    async transcribe(spec, signal) {
      calls.push({ spec, signal });
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (fail) {
          const error = fail(calls.length, spec, signal);
          if (error) throw error;
        }
        if (delay > 0) await sleep(delay);
        return { text: typeof text === 'function' ? text(calls.length) : text };
      } finally {
        active -= 1;
      }
    },
  };
}

function hangingLlm(gate) {
  const requests = [];
  return {
    requests,
    stream(request) {
      requests.push(request);
      return (async function* () {
        await gate;
        yield { type: 'text-delta', text: JSON.stringify(meetingResult()) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
}

async function queueHarness(t, options = {}) {
  const vault = await makeVaultTree(t);
  const seed = await seedAudioRecord(vault, {
    durationMs: options.durationMs ?? 30000,
    manifest: options.manifest,
    library: options.library,
  });
  const state = {
    speech: options.speech !== undefined ? options.speech : makeSpeech(),
    llm: options.llm !== undefined ? options.llm : fakeTextLlm(JSON.stringify(options.result ?? meetingResult())),
    changed: [],
    logs: [],
  };
  const store = new RecordStore(vault, { now: () => new Date(NOW) });
  const queue = new ProcessingQueue({
    store,
    vaultPath: vault,
    speechToText: () => state.speech,
    llm: () => state.llm,
    agentDefaultModel: options.agentDefaultModel !== undefined
      ? options.agentDefaultModel
      : () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) }),
    now: () => new Date(NOW),
    readSettings: options.readSettings,
    onChanged: async (id) => {
      state.changed.push(id);
      if (options.onChanged) await options.onChanged(id);
    },
    logger: options.logger !== undefined ? options.logger : { warn: (...args) => state.logs.push(args) },
    retryDelayMs: 0,
    sleep: async () => {},
  });
  if (options.autoAnalyze !== undefined || options.consentAt !== undefined) {
    await writeSettings(vault, {
      ...DEFAULT_SETTINGS,
      autoAnalyze: options.autoAnalyze ?? false,
      analysisConsentAt: options.consentAt ?? null,
    });
  }
  return { vault, id: seed.id, manifest: seed.manifest, store, queue, state, seed };
}

async function waitState(store, id, state, timeout = 2000) {
  await waitUntil(async () => {
    const lib = await store.read(id);
    return lib !== null && lib.processing.state === state;
  }, timeout);
}

test('audio: transcribe revision 1; auto analysis only with consent and autoAnalyze', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();

  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.transcript, 1);
  assert.equal(lib.current.analysis, null);
  const transcript = await h.store.readTranscript(h.id);
  assert.equal(transcript.revision, 1);
  assert.equal(transcript.durationMs, 30000);
  assert.deepEqual(transcript.provider, { id: 'sensevoice-local', location: 'host-local' });
  assert.equal(transcript.segments.length, 1);
  assert.equal(transcript.segments[0].text, '先算成本再定价。');
  assert.ok(h.state.changed.includes(h.id));

  // autoAnalyze alone (no consent) must not start analysis
  await writeSettings(h.vault, { ...DEFAULT_SETTINGS, autoAnalyze: true, analysisConsentAt: null });
  await h.queue.kick();
  await h.queue.idle();
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.analysis, null);

  await writeSettings(h.vault, {
    ...DEFAULT_SETTINGS, autoAnalyze: true, analysisConsentAt: '2026-12-15T09:10:00.000Z',
  });
  await h.queue.kick();
  await h.queue.idle();
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'ready');
  assert.equal(lib.current.analysis, 1);
  assert.equal(lib.title, '定价会');
  assert.deepEqual(lib.tags, ['定价']);
  const analysis = await h.store.readAnalysis(h.id);
  assert.equal(analysis.revision, 1);
  assert.equal(analysis.template, 'meeting');
  assert.equal(analysis.provider, 'deepseek-official');
  assert.equal(analysis.model, 'deepseek-chat');
  assert.deepEqual(analysis.result, meetingResult());
});

test('reanalysis preserves manual title and manual tags', async (t) => {
  const h = await queueHarness(t, { autoAnalyze: true, consentAt: '2026-12-15T09:10:00.000Z' });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).title, '定价会');
  assert.deepEqual((await h.store.read(h.id)).tags, ['定价']);

  // Untouched automatic tags follow the newest suggestion.
  h.state.llm = fakeTextLlm(JSON.stringify(meetingResult({ titleSuggestion: '第二次', tags: ['新定价'] })));
  await h.queue.requestAnalyze(h.id);
  let lib = await h.store.read(h.id);
  assert.equal(lib.current.analysis, 2);
  assert.equal(lib.title, '第二次');
  assert.deepEqual(lib.tags, ['新定价']);

  // The user manually edited title and tags: reanalysis must keep both.
  await h.store.update(h.id, (d) => {
    d.title = '手改标题';
    d.titleEdited = true;
    d.tags = ['手改标签'];
    return d;
  });
  h.state.llm = fakeTextLlm(JSON.stringify(meetingResult({ titleSuggestion: '又建议', tags: ['又一新'] })));
  await h.queue.requestAnalyze(h.id);
  lib = await h.store.read(h.id);
  assert.equal(lib.current.analysis, 3);
  assert.equal(lib.title, '手改标题');
  assert.deepEqual(lib.tags, ['手改标签']);
  assert.equal(lib.processing.state, 'ready');

  // Library tags that are not the previous automatic tags are also kept.
  h.state.llm = fakeTextLlm(JSON.stringify(meetingResult({ titleSuggestion: '第三次', tags: ['新建议'] })));
  await h.queue.requestAnalyze(h.id);
  lib = await h.store.read(h.id);
  assert.equal(lib.current.analysis, 4);
  assert.deepEqual(lib.tags, ['手改标签']);
});

test('first analysis leaves non-empty pre-existing tags and titleEdited alone', async (t) => {
  const h = await queueHarness(t, {
    autoAnalyze: true,
    consentAt: '2026-12-15T09:10:00.000Z',
    library: { tags: ['已有标签'], title: '已有标题', titleEdited: true },
  });
  await h.queue.kick();
  await h.queue.idle();
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'ready');
  assert.equal(lib.current.analysis, 1);
  assert.deepEqual(lib.tags, ['已有标签']);
  assert.equal(lib.title, '已有标题');
});

test('delete during analysis leaves no resurrection', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');
  h.state.changed.length = 0;

  const pending = deferred();
  h.state.llm = hangingLlm(pending.promise);
  const run = h.queue.requestAnalyze(h.id);
  await waitState(h.store, h.id, 'analyzing');
  await h.queue.cancel(h.id);
  await h.store.delete(h.id);
  pending.resolve(meetingResult());
  await run;
  await sleep(20);

  await assert.rejects(access(join(h.vault, 'library', h.id)));
  assert.equal(await h.store.read(h.id), null);
  assert.equal(existsSync(join(h.vault, 'library', h.id, 'derived')), false);
  assert.equal(h.state.changed.includes(h.id), false);
});

test('start recovers interrupted transcribing->queued and analyzing->transcribed', async (t) => {
  const vault = await makeVaultTree(t);
  const first = await seedAudioRecord(vault, {
    durationMs: 30000,
    library: { processing: { state: 'transcribing', error: null } },
  });
  const second = await seedAudioRecord(vault, {
    durationMs: 30000,
    manifest: { id: 'r-1797325512000-b2b2c3d4' },
    library: { processing: { state: 'analyzing', error: null } },
  });
  const store = new RecordStore(vault, { now: () => new Date(NOW) });
  const speech = makeSpeech();
  const queue = new ProcessingQueue({
    store, vaultPath: vault, speechToText: () => speech, now: () => new Date(NOW),
    retryDelayMs: 0, sleep: async () => {},
  });
  await queue.start();
  await queue.idle();

  const firstLib = await store.read(first.id);
  assert.equal(firstLib.processing.state, 'transcribed');
  assert.equal(firstLib.processing.error, null);
  assert.equal(firstLib.current.transcript, 1);
  const secondLib = await store.read(second.id);
  assert.equal(secondLib.processing.state, 'transcribed');
  assert.equal(secondLib.processing.error, null);
  assert.equal(secondLib.current.transcript, null);
});

test('transcribe setup errors become needs_setup; other failures become failed', async (t) => {
  const unavailable = await queueHarness(t, { speech: null });
  await unavailable.queue.kick();
  await unavailable.queue.idle();
  let lib = await unavailable.store.read(unavailable.id);
  assert.equal(lib.processing.state, 'needs_setup');
  assert.equal(lib.processing.error.step, 'transcribe');
  assert.equal(lib.processing.error.code, 'speech_unavailable');
  assert.equal(typeof lib.processing.error.message, 'string');
  assert.ok(lib.processing.error.message.length > 0);

  const notReady = await queueHarness(t, {
    speech: makeSpeech({
      snapshot: { providers: [{ id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', preparation: { phase: 'unprepared' } }] },
    }),
  });
  await notReady.queue.kick();
  await notReady.queue.idle();
  lib = await notReady.store.read(notReady.id);
  assert.equal(lib.processing.state, 'needs_setup');
  assert.equal(lib.processing.error.step, 'transcribe');
  assert.equal(lib.processing.error.code, 'speech_not_ready');

  const failed = await queueHarness(t, {
    speech: makeSpeech({ fail: () => Object.assign(new Error('boom'), { code: 'speech_crash' }) }),
  });
  await failed.queue.kick();
  await failed.queue.idle();
  lib = await failed.store.read(failed.id);
  assert.equal(lib.processing.state, 'failed');
  assert.deepEqual(lib.processing.error, { step: 'transcribe', code: 'speech_crash', message: 'boom' });
  assert.equal(lib.current.transcript, null);
  assert.ok(failed.state.changed.includes(failed.id));

  const uncoded = await queueHarness(t, { speech: makeSpeech({ fail: () => new Error('plain') }) });
  await uncoded.queue.kick();
  await uncoded.queue.idle();
  lib = await uncoded.store.read(uncoded.id);
  assert.equal(lib.processing.state, 'failed');
  assert.equal(lib.processing.error.code, 'speech_failed');
});

test('analysis setup errors, invalid results and LLM failures keep the old current', async (t) => {
  const h = await queueHarness(t, { autoAnalyze: true, consentAt: '2026-12-15T09:10:00.000Z' });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).current.analysis, 1);

  h.state.llm = fakeTextLlm('{"titleSuggestion":"x"}');
  await h.queue.requestAnalyze(h.id);
  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'failed');
  assert.equal(lib.processing.error.step, 'analyze');
  assert.equal(lib.processing.error.code, 'analysis_invalid');
  assert.equal(lib.current.analysis, 1);

  h.state.llm = { stream() { return (async function* () { throw new Error('network'); })(); } };
  await h.queue.requestAnalyze(h.id);
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'failed');
  assert.equal(lib.processing.error.step, 'analyze');
  assert.equal(lib.processing.error.code, 'analysis_failed');
  assert.equal(lib.current.analysis, 1);

  const noModel = await queueHarness(t, {
    autoAnalyze: true, consentAt: '2026-12-15T09:10:00.000Z', agentDefaultModel: () => undefined,
  });
  await noModel.queue.kick();
  await noModel.queue.idle();
  lib = await noModel.store.read(noModel.id);
  assert.equal(lib.processing.state, 'needs_setup');
  assert.equal(lib.processing.error.step, 'analyze');
  assert.equal(lib.processing.error.code, 'model_unavailable');
  assert.equal(lib.current.transcript, 1);
  assert.equal(lib.current.analysis, null);
});

test('index callback failure marks index_failed while keeping current analysis', async (t) => {
  let failNotify = false;
  const h = await queueHarness(t, {
    autoAnalyze: true,
    consentAt: '2026-12-15T09:10:00.000Z',
    onChanged: async () => { if (failNotify) throw new Error('index down'); },
  });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'ready');
  failNotify = true;
  await h.queue.requestAnalyze(h.id);
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'failed');
  assert.deepEqual(lib.processing.error, { step: 'index', code: 'index_failed', message: 'index down' });
  assert.equal(lib.current.analysis, 2);
  assert.equal((await h.store.readAnalysis(h.id)).revision, 2);
});

test('text notes skip transcription and auto-analyze with the idea template', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedTextRecord(vault);
  const state = {
    llm: fakeTextLlm(JSON.stringify(ideaResult({ quotes: [{ text: '先开会只讨论分歧', startMs: null }] }))),
  };
  const store = new RecordStore(vault, { now: () => new Date(NOW) });
  const queue = new ProcessingQueue({
    store,
    vaultPath: vault,
    speechToText: () => { throw new Error('text notes must not be transcribed'); },
    llm: () => state.llm,
    agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) }),
    now: () => new Date(NOW),
    onChanged: async () => {},
    retryDelayMs: 0,
    sleep: async () => {},
  });
  await queue.kick();
  await queue.idle();
  let lib = await store.read(seeded.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.transcript, null);
  assert.equal(lib.current.analysis, null);
  assert.equal(await store.readTranscript(seeded.id), null);

  await writeSettings(vault, {
    ...DEFAULT_SETTINGS, autoAnalyze: true, analysisConsentAt: '2026-12-15T09:10:00.000Z',
  });
  await queue.kick();
  await queue.idle();
  lib = await store.read(seeded.id);
  assert.equal(lib.processing.state, 'ready');
  assert.equal(lib.current.analysis, 1);
  assert.equal(lib.current.transcript, null);
  assert.equal(lib.title, '异步评审');
  const analysis = await store.readAnalysis(seeded.id);
  assert.equal(analysis.template, 'idea');
  assert.deepEqual(analysis.result, ideaResult({ quotes: [{ text: '先开会只讨论分歧', startMs: null }] }));
});

test('single worker: FIFO with concurrency 1 across records', async (t) => {
  const vault = await makeVaultTree(t);
  const early = await seedAudioRecord(vault, { durationMs: 1000 });
  const late = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-b2b2c3d4', createdAt: '2026-12-15T09:06:12.000Z' },
  });
  const speech = makeSpeech({ delay: 15, text: (n) => (n === 1 ? 'first' : 'second') });
  const store = new RecordStore(vault, { now: () => new Date(NOW) });
  const queue = new ProcessingQueue({
    store, vaultPath: vault, speechToText: () => speech, now: () => new Date(NOW),
    retryDelayMs: 0, sleep: async () => {},
  });
  await queue.kick();
  await queue.idle();
  assert.equal(speech.calls.length, 2);
  assert.equal(speech.maxActive, 1);
  const lateDetail = await store.detail(late.id);
  const earlyDetail = await store.detail(early.id);
  assert.equal(lateDetail.library.processing.state, 'transcribed');
  assert.equal(earlyDetail.library.processing.state, 'transcribed');
  // list() orders createdAt desc, so the later-created record is processed first.
  assert.equal(lateDetail.transcript.segments[0].text, 'first');
  assert.equal(earlyDetail.transcript.segments[0].text, 'second');
});

test('kick and requestAnalyze dedupe same id/type jobs', async (t) => {
  const h = await queueHarness(t);
  await Promise.all([h.queue.kick(), h.queue.kick()]);
  await h.queue.idle();
  assert.equal(h.state.speech.calls.length, 1);
  assert.equal((await h.store.read(h.id)).current.transcript, 1);

  const llm = fakeTextLlm(JSON.stringify(meetingResult()));
  h.state.llm = llm;
  const p1 = h.queue.requestAnalyze(h.id);
  const p2 = h.queue.requestAnalyze(h.id);
  await Promise.all([p1, p2]);
  assert.equal(llm.requests.length, 1);
  assert.equal((await h.store.read(h.id)).current.analysis, 1);

  // After completion a new request is a new job (new revision).
  await h.queue.requestAnalyze(h.id);
  assert.equal(llm.requests.length, 2);
  assert.equal((await h.store.read(h.id)).current.analysis, 2);
});

test('requestTranscribe sets queued and writes a new transcript revision', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).current.transcript, 1);

  h.state.speech = makeSpeech({ text: '第二次转写。' });
  await h.queue.requestTranscribe(h.id);
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.transcript, 2);
  assert.equal(lib.current.analysis, null);
  assert.equal(await h.store.nextRevision(h.id, 'transcript'), 3);
  assert.ok(existsSync(join(h.vault, 'library', h.id, 'derived', 'transcript-1.json')));
  assert.equal((await h.store.readTranscript(h.id)).segments[0].text, '第二次转写。');
});

test('reanalysis from ready keeps the old current until the new revision succeeds', async (t) => {
  const h = await queueHarness(t, { autoAnalyze: true, consentAt: '2026-12-15T09:10:00.000Z' });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).current.analysis, 1);

  const gate = deferred();
  h.state.llm = hangingLlm(gate.promise);
  const run = h.queue.requestAnalyze(h.id);
  await waitState(h.store, h.id, 'analyzing');
  const during = await h.store.read(h.id);
  assert.equal(during.processing.state, 'analyzing');
  assert.equal(during.current.analysis, 1);
  assert.equal((await h.store.readAnalysis(h.id)).revision, 1);

  gate.resolve(meetingResult());
  await run;
  const after = await h.store.read(h.id);
  assert.equal(after.processing.state, 'ready');
  assert.equal(after.current.analysis, 2);
  assert.equal((await h.store.readAnalysis(h.id)).revision, 2);
});

test('cancel aborts an in-flight transcription without failed or terminal writes', async (t) => {
  const h = await queueHarness(t);
  const gate = deferred();
  h.state.speech = {
    snapshot: () => localSnapshot(),
    resolve: (request) => ({ providerId: request.providerId, language: request.language, audio: request.audio }),
    async transcribe() {
      await gate.promise;
      return { text: 'late transcript' };
    },
  };
  const kicked = h.queue.kick();
  await waitUntil(async () => (await h.store.read(h.id))?.processing.state === 'transcribing');
  await h.queue.cancel(h.id);
  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribing');
  assert.equal(lib.processing.error, null);
  assert.equal(lib.current.transcript, null);
  gate.resolve();
  await sleep(20);
  lib = await h.store.read(h.id);
  assert.notEqual(lib.processing.state, 'failed');
  assert.equal(lib.current.transcript, null);
  assert.equal(await h.store.readTranscript(h.id), null);
  await kicked;
});

test('queue.stop aborts the active job and settles', async (t) => {
  const h = await queueHarness(t);
  const gate = deferred();
  h.state.speech = {
    snapshot: () => localSnapshot(),
    resolve: (request) => ({ providerId: request.providerId, language: request.language, audio: request.audio }),
    async transcribe() { await gate.promise; return { text: 'late' }; },
  };
  const kicked = h.queue.kick();
  await waitUntil(async () => (await h.store.read(h.id))?.processing.state === 'transcribing');
  await h.queue.stop();
  const lib = await h.store.read(h.id);
  assert.notEqual(lib.processing.state, 'failed');
  assert.equal(lib.current.transcript, null);
  gate.resolve();
  await sleep(20);
  await kicked;
  assert.equal((await h.store.read(h.id)).current.transcript, null);
});

test('transcription pins the provider from settings.speechProvider', async (t) => {
  const snapshot = {
    providers: [
      { id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', preparation: { phase: 'ready' } },
      { id: 'deepseek-asr', name: 'DeepSeek', location: 'cloud', preparation: { phase: 'ready' } },
    ],
  };
  const h = await queueHarness(t, { speech: makeSpeech({ snapshot }) });
  await writeSettings(h.vault, { ...DEFAULT_SETTINGS, speechProvider: 'cloud' });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal(h.state.speech.calls.length, 1);
  assert.equal(h.state.speech.calls[0].spec.providerId, 'deepseek-asr');
  const transcript = await h.store.readTranscript(h.id);
  assert.deepEqual(transcript.provider, { id: 'deepseek-asr', location: 'cloud' });
});

test('cancel during the final transcribed update writes no terminal state or onChanged', async (t) => {
  const h = await queueHarness(t);
  const speechGate = deferred();
  h.state.speech = {
    snapshot: () => localSnapshot(),
    resolve: (request) => ({ providerId: request.providerId, language: request.language, audio: request.audio }),
    async transcribe() { await speechGate.promise; return { text: '迟到的转写' }; },
  };
  const originalUpdate = h.store.update.bind(h.store);
  const gate = deferred();
  let intercepted = false;
  h.store.update = async (id, mutate, opts) => {
    if (!intercepted) {
      const snapshot = await h.store.read(id);
      const preview = await mutate(structuredClone(snapshot));
      if (preview && preview.processing && preview.processing.state === 'transcribed') {
        intercepted = true;
        await gate.promise;
      }
    }
    return originalUpdate(id, mutate, opts);
  };

  const kicked = h.queue.kick();
  await waitUntil(async () => (await h.store.read(h.id)).processing.state === 'transcribing');
  speechGate.resolve();
  await waitUntil(() => intercepted, 2000);

  await h.queue.cancel(h.id);
  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribing');
  assert.equal(lib.current.transcript, null);
  assert.equal(h.state.changed.includes(h.id), false);

  gate.resolve();
  await sleep(30);
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribing');
  assert.equal(lib.current.transcript, null);
  assert.equal(h.state.changed.includes(h.id), false);
  await kicked;
});

test('cancel during the final analysis update writes no terminal state or onChanged', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  h.state.changed.length = 0;
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');

  const llmGate = deferred();
  h.state.llm = {
    stream() {
      return (async function* () {
        await llmGate.promise;
        yield { type: 'text-delta', text: JSON.stringify(meetingResult()) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };

  const originalUpdate = h.store.update.bind(h.store);
  const gate = deferred();
  let intercepted = false;
  h.store.update = async (id, mutate, opts) => {
    if (!intercepted) {
      const snapshot = await h.store.read(id);
      const preview = await mutate(structuredClone(snapshot));
      if (preview && preview.processing && preview.processing.state === 'ready') {
        intercepted = true;
        await gate.promise;
      }
    }
    return originalUpdate(id, mutate, opts);
  };

  const run = h.queue.requestAnalyze(h.id);
  await waitUntil(async () => (await h.store.read(h.id)).processing.state === 'analyzing');
  llmGate.resolve();
  await waitUntil(() => intercepted, 2000);

  await h.queue.cancel(h.id);
  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'analyzing');
  assert.equal(lib.current.analysis, null);
  assert.equal(h.state.changed.includes(h.id), false);

  gate.resolve();
  await sleep(30);
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'analyzing');
  assert.equal(lib.current.analysis, null);
  assert.equal(h.state.changed.includes(h.id), false);
  await run;
});

test('abort arriving right after the final update suppresses onChanged and kick', async (t) => {
  const h = await queueHarness(t);
  const originalUpdate = h.store.update.bind(h.store);
  let cancelled = false;
  h.store.update = async (id, mutate, opts) => {
    const result = await originalUpdate(id, mutate, opts);
    if (!cancelled && result && result.processing && result.processing.state === 'transcribed') {
      cancelled = true;
      void h.queue.cancel(id);
    }
    return result;
  };
  await h.queue.kick();
  await sleep(50);
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribed');
  assert.equal(lib.current.transcript, 1);
  assert.equal(h.state.changed.includes(h.id), false);
});

test('stop during an in-flight kick prevents enqueue and starting work', async (t) => {
  const h = await queueHarness(t);
  const gate = deferred();
  h.queue.readSettings = async () => {
    await gate.promise;
    return { ...DEFAULT_SETTINGS };
  };
  const kicked = h.queue.kick();
  await sleep(10);
  const stopping = h.queue.stop();
  gate.resolve();
  await stopping;
  await kicked;
  await sleep(100);
  assert.equal(h.state.speech.calls.length, 0);
  assert.equal(h.state.changed.length, 0);
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'queued');
  assert.equal(lib.current.transcript, null);
});

test('kick after stop is a no-op until start() is called again', async (t) => {
  const h = await queueHarness(t);
  await h.queue.stop();
  await h.queue.kick();
  await h.queue.idle();
  await sleep(20);
  assert.equal(h.state.speech.calls.length, 0);
  assert.equal((await h.store.read(h.id)).processing.state, 'queued');
  await h.queue.start();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');
});

test('requestAnalyze marks a fresh job queued before accepting so an immediate detail read is not stale', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');

  const seen = [];
  const originalUpdate = h.store.update.bind(h.store);
  h.store.update = async (...args) => {
    const out = await originalUpdate(...args);
    if (out !== null && out !== undefined) seen.push(out.processing.state);
    return out;
  };

  const gate = deferred();
  h.state.llm = hangingLlm(gate.promise);
  let accepted = null;
  const run = h.queue.requestAnalyze(h.id, {
    onAccepted: () => { accepted = h.store.read(h.id); },
  });
  await waitUntil(() => accepted !== null);
  const atAccept = await accepted;
  assert.ok(['queued', 'analyzing'].includes(atAccept.processing.state), 'acceptance must not read back the old terminal state: ' + atAccept.processing.state);
  assert.equal(seen[0], 'queued', 'the record is marked queued before the job starts');
  await waitUntil(() => seen.includes('analyzing'));
  assert.ok(seen.includes('analyzing'), 'the job still writes analyzing when it starts');

  gate.resolve(meetingResult());
  await run;
  assert.equal((await h.store.read(h.id)).processing.state, 'ready');
});

test('an analyze-queued record behind a busy worker is not reset to transcribed by kick and still reaches ready', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');

  const second = await seedAudioRecord(h.vault, {
    durationMs: 30000,
    manifest: { id: 'r-1797325512000-b2b2c3d4' },
  });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(second.id)).processing.state, 'transcribed');

  const gate = deferred();
  h.state.llm = hangingLlm(gate.promise);
  const runA = h.queue.requestAnalyze(h.id);
  await waitState(h.store, h.id, 'analyzing');

  let acceptedB = false;
  const runB = h.queue.requestAnalyze(second.id, { onAccepted: () => { acceptedB = true; } });
  await waitUntil(() => acceptedB);
  assert.equal((await h.store.read(second.id)).processing.state, 'queued');
  await h.queue.kick();
  const queuedB = await h.store.read(second.id);
  assert.equal(queuedB.processing.state, 'queued', 'kick must not convert an analyze-queued record to transcribed');

  gate.resolve();
  await Promise.all([runA, runB]);
  await h.queue.idle();
  const finalB = await h.store.read(second.id);
  assert.equal(finalB.processing.state, 'ready');
  assert.equal(finalB.current.analysis, 1);
});

function restartQueue(vault, { llm, speech }) {
  const store = new RecordStore(vault, { now: () => new Date(NOW) });
  const queue = new ProcessingQueue({
    store, vaultPath: vault, speechToText: () => speech, llm: () => llm,
    agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) }),
    now: () => new Date(NOW), retryDelayMs: 0, sleep: async () => {},
  });
  return { store, queue };
}

test('restart preserves a queued analyze intent so the record still reaches ready', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();

  const second = await seedAudioRecord(h.vault, {
    durationMs: 30000,
    manifest: { id: 'r-1797325512000-b2b2c3d4' },
  });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(second.id)).processing.state, 'transcribed');

  const gate = deferred();
  h.state.llm = hangingLlm(gate.promise);
  const runA = h.queue.requestAnalyze(h.id);
  await waitState(h.store, h.id, 'analyzing');
  const runB = h.queue.requestAnalyze(second.id);
  await waitUntil(async () => (await h.store.read(second.id)).processing.state === 'queued');
  assert.ok(existsSync(join(h.vault, '.state', 'queue.json')), 'pending intent must live in DSH state, not library.json');
  await h.queue.stop();
  gate.resolve();
  await Promise.all([runA, runB]);
  await sleep(20);
  assert.equal((await h.store.read(second.id)).processing.state, 'queued');

  const restarted = restartQueue(h.vault, {
    speech: makeSpeech(),
    llm: fakeTextLlm(JSON.stringify(meetingResult())),
  });
  try {
    await restarted.queue.start();
    await restarted.queue.idle();
    for (const id of [h.id, second.id]) {
      const lib = await restarted.store.read(id);
      assert.equal(lib.processing.state, 'ready');
      assert.equal(lib.current.analysis, 1);
      assert.equal((await restarted.store.readAnalysis(id)).template, 'meeting');
    }
  } finally {
    await restarted.queue.stop();
  }
});

test('restart resumes queued and interrupted retranscription even when an old transcript exists', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();

  const second = await seedAudioRecord(h.vault, {
    durationMs: 30000,
    manifest: { id: 'r-1797325512000-b2b2c3d4' },
  });
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).current.transcript, 1);
  assert.equal((await h.store.read(second.id)).current.transcript, 1);

  const gate = deferred();
  h.state.speech = {
    snapshot: () => localSnapshot(),
    resolve: (request) => ({ providerId: request.providerId, language: request.language, audio: request.audio }),
    async transcribe() {
      await gate.promise;
      return { text: '迟到的转写' };
    },
  };
  const runA = h.queue.requestTranscribe(h.id);
  await waitState(h.store, h.id, 'transcribing');
  const runB = h.queue.requestTranscribe(second.id);
  await waitUntil(async () => (await h.store.read(second.id)).processing.state === 'queued');
  await h.queue.stop();
  gate.resolve();
  await Promise.all([runA, runB]);
  await sleep(20);
  assert.equal((await h.store.read(second.id)).current.transcript, 1, 'old transcript is still current after the stop');
  assert.equal((await h.store.read(second.id)).processing.state, 'queued');

  const speech = makeSpeech({ text: '重启后的转写' });
  const restarted = restartQueue(h.vault, { speech, llm: fakeTextLlm(JSON.stringify(meetingResult())) });
  try {
    await restarted.queue.start();
    await restarted.queue.idle();
    for (const id of [h.id, second.id]) {
      const lib = await restarted.store.read(id);
      assert.equal(lib.processing.state, 'transcribed');
      assert.equal(lib.current.transcript, 2);
      assert.equal((await restarted.store.readTranscript(id)).segments[0].text, '重启后的转写');
    }
    assert.equal(speech.calls.length, 2);
  } finally {
    await restarted.queue.stop();
  }
});

test('requestAnalyze while an analysis is running queues a follow-up run instead of coalescing it away', async (t) => {
  const h = await queueHarness(t);
  await h.queue.kick();
  await h.queue.idle();
  assert.equal((await h.store.read(h.id)).processing.state, 'transcribed');

  const gate = deferred();
  const firstLlm = hangingLlm(gate.promise);
  h.state.llm = firstLlm;
  const first = h.queue.requestAnalyze(h.id);
  await waitUntil(() => firstLlm.requests.length === 1);
  await waitState(h.store, h.id, 'analyzing');

  const secondLlm = fakeTextLlm(JSON.stringify(meetingResult({ titleSuggestion: '第二次整理' })));
  h.state.llm = secondLlm;
  let accepted = false;
  const second = h.queue.requestAnalyze(h.id, { onAccepted: () => { accepted = true; } });
  await waitUntil(() => accepted);
  assert.equal(secondLlm.requests.length, 0, 'the follow-up waits behind the active job');
  gate.resolve();
  await Promise.all([first, second]);
  await h.queue.idle();
  assert.equal(firstLlm.requests.length, 1);
  assert.equal(secondLlm.requests.length, 1);
  const lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'ready');
  assert.equal(lib.current.analysis, 2);
});
