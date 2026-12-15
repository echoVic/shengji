import test from 'node:test';
import assert from 'node:assert/strict';
import { SetupRequiredError } from '../lib/errors.js';
import { RECORDABLE_PHASES, pickSpeechProvider, transcribeManifest } from '../lib/speech.js';
import { parseWavBytes, planWindows } from '../lib/wav.js';
import { makeVaultTree } from './helpers/fixtures.mjs';
import { makePcm, manifestForPcm, writeChunkedAudio } from './helpers/pcm.mjs';

function providerView(id, location = 'host-local', phase = 'ready', name = id) {
  const view = { id, name, location };
  if (phase !== undefined) view.preparation = { phase };
  return view;
}

function snapshotWith(providers, selection = { providerId: 'deepseek-asr' }) {
  return { selection, providers };
}

const LOCAL_READY = providerView('sensevoice-local', 'host-local', 'ready', 'SenseVoice');
const CLOUD_READY = providerView('deepseek-asr', 'cloud', 'ready', 'DeepSeek');

function fakeSpeech({
  snapshot = snapshotWith([LOCAL_READY, CLOUD_READY]),
  fail = null,
  text = '文本',
} = {}) {
  const calls = [];
  const resolveCalls = [];
  let windowIndex = 0;
  let callNo = 0;
  return {
    calls,
    resolveCalls,
    snapshot() { return structuredClone(snapshot); },
    resolve(request) {
      resolveCalls.push(request);
      return { providerId: request.providerId, language: request.language, audio: request.audio, provider: { id: request.providerId } };
    },
    async transcribe(spec, signal) {
      callNo += 1;
      calls.push({
        callNo, windowIndex, providerId: spec.providerId, language: spec.language,
        audio: spec.audio, signal, spec,
      });
      if (fail) {
        const error = fail(callNo, windowIndex, spec, signal);
        if (error) throw error;
      }
      const current = windowIndex;
      windowIndex += 1;
      let value = text;
      if (typeof text === 'function') value = text(current, callNo);
      else if (Array.isArray(text)) value = text[Math.min(current, text.length - 1)];
      return { text: value, audioSeconds: 0, inferenceSeconds: 0 };
    },
  };
}

async function audioFixture(t, durationMs = 185000, spans = [{ from: 86000, to: 86500, kind: 'silence' }]) {
  const vault = await makeVaultTree(t);
  const pcm = makePcm(durationMs, spans);
  const manifest = manifestForPcm(pcm);
  await writeChunkedAudio(vault, manifest, pcm);
  const windows = await planWindows(vault, manifest);
  return { vault, pcm, manifest, windows };
}

test('pickSpeechProvider uses location, ignores selection, never falls back to cloud', () => {
  const snap = { selection: { providerId: 'deepseek-asr' }, providers: [
    { id: 'deepseek-asr', location: 'cloud', name: 'DeepSeek', preparation: { phase: 'ready' } },
    { id: 'sensevoice-local', location: 'host-local', name: 'SenseVoice', preparation: { phase: 'unprepared' } }] };
  const local = pickSpeechProvider(snap, 'local');
  assert.equal(local.ok, false);
  assert.equal(local.code, 'speech_not_ready');
  assert.equal(pickSpeechProvider(snap, 'cloud').provider.id, 'deepseek-asr');
  assert.equal(pickSpeechProvider({ providers: [] }, 'local').code, 'speech_unavailable');
  assert.equal(pickSpeechProvider({ selection: { providerId: 'sensevoice-local' }, providers: [
    { id: 'deepseek-asr', location: 'cloud', name: 'DeepSeek', preparation: { phase: 'ready' } }] }, 'local').code, 'speech_unavailable');
});

test('pickSpeechProvider prefers documented ids, otherwise sorts by id, and checks recordable phases', () => {
  assert.ok(RECORDABLE_PHASES instanceof Set);
  assert.deepEqual([...RECORDABLE_PHASES].sort(), ['ready', 'standby', 'waking']);
  assert.equal(pickSpeechProvider({ providers: [providerView('zeta'), providerView('alpha')] }, 'local').provider.id, 'alpha');
  assert.equal(pickSpeechProvider({ providers: [providerView('zeta'), providerView('sensevoice-local')] }, 'local').provider.id, 'sensevoice-local');
  assert.equal(pickSpeechProvider({ providers: [
    providerView('zzz', 'cloud'), providerView('deepseek-asr', 'cloud'), providerView('aaa', 'cloud')] }, 'cloud').provider.id, 'deepseek-asr');
  for (const phase of ['ready', 'standby', 'waking']) {
    const r = pickSpeechProvider({ providers: [providerView('sensevoice-local', 'host-local', phase, 'SenseVoice')] }, 'local');
    assert.equal(r.ok, true);
    assert.deepEqual(r.provider, { id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', phase });
  }
  for (const phase of ['unprepared', 'cancelled', 'downloading', 'checking', 'loading', 'cancelling', 'failed', 'unavailable']) {
    const r = pickSpeechProvider({ providers: [providerView('sensevoice-local', 'host-local', phase, 'SenseVoice')] }, 'local');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'speech_not_ready');
    assert.equal(typeof r.message, 'string');
    assert.ok(r.message.length > 0);
  }
  const noPreparation = { id: 'deepseek-asr', name: 'DeepSeek', location: 'cloud' };
  const defaultReady = pickSpeechProvider({ providers: [noPreparation] }, 'cloud');
  assert.equal(defaultReady.ok, true);
  assert.equal(defaultReady.provider.phase, 'ready');
  const preferredUnready = pickSpeechProvider({ providers: [
    providerView('sensevoice-local', 'host-local', 'unprepared'), providerView('another-local')] }, 'local');
  assert.equal(preferredUnready.ok, false);
  assert.equal(preferredUnready.code, 'speech_not_ready');
  assert.equal(pickSpeechProvider({ providers: [] }, 'cloud').code, 'speech_unavailable');
  assert.equal(pickSpeechProvider({}, 'local').code, 'speech_unavailable');
});

test('transcribeManifest maps windows and retries only the failed window once', async (t) => {
  const { vault, manifest, windows } = await audioFixture(t);
  assert.ok(windows.length > 1);
  const fake = fakeSpeech({
    fail: (callNo) => (callNo === 2 ? Object.assign(new Error('temporarily busy'), { code: 'rate-limited' }) : null),
    text: (windowIndex) => (windowIndex === 0 ? '  文本  ' : '文本'),
  });
  const controller = new AbortController();
  const sleepCalls = [];
  const onWindowCalls = [];
  const out = await transcribeManifest({
    vaultPath: vault, manifest, speechToText: fake, mode: 'local', signal: controller.signal,
    retryDelayMs: 0, sleep: async (ms) => { sleepCalls.push(ms); },
    onWindow: (w) => onWindowCalls.push(w),
  });
  assert.deepEqual(out.segments.map((s) => [s.startMs, s.endMs]), windows.map((w) => [w.startMs, w.endMs]));
  assert.equal(fake.calls.filter((c) => c.windowIndex === 1).length, 2);
  assert.equal(fake.calls[0].providerId, 'sensevoice-local');
  assert.equal(fake.resolveCalls[0].language, 'auto');
  assert.equal(out.segments[0].speakerId, null);
  assert.equal(out.provider.location, 'host-local');
  assert.deepEqual(out.provider, { id: 'sensevoice-local', location: 'host-local' });
  assert.equal(out.durationMs, manifest.audio.totalDurationMs);
  assert.deepEqual(out.segments.map((s) => s.index), out.segments.map((_, i) => i));
  assert.equal(out.segments[0].text, '文本');
  assert.equal(fake.calls.length, windows.length + 1);
  assert.deepEqual(fake.calls.map((c) => c.windowIndex), [0, 1, 1, 2]);
  assert.equal(fake.resolveCalls.length, windows.length);
  assert.ok(fake.resolveCalls.every((r) => r.providerId === 'sensevoice-local' && r.language === 'auto'));
  assert.ok(fake.calls.every((c) => c.providerId === 'sensevoice-local' && c.language === 'auto'));
  assert.ok(fake.calls.every((c) => c.signal === controller.signal));
  assert.deepEqual(sleepCalls, [0]);
  assert.deepEqual(onWindowCalls, windows.map(({ index, startMs, endMs }) => ({ index, startMs, endMs })));
  for (let i = 0; i < windows.length; i += 1) {
    assert.equal(parseWavBytes(fake.resolveCalls[i].audio).durationMs, windows[i].endMs - windows[i].startMs);
  }
});

test('transcribeManifest selects cloud only when mode is cloud and pins the provider', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  const localFake = fakeSpeech();
  const local = await transcribeManifest({
    vaultPath: vault, manifest, speechToText: localFake, mode: 'local',
    signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
  });
  assert.deepEqual(local.provider, { id: 'sensevoice-local', location: 'host-local' });
  assert.ok(localFake.resolveCalls.every((r) => r.providerId === 'sensevoice-local'));
  assert.ok(localFake.calls.every((c) => c.providerId === 'sensevoice-local'));

  const cloudFake = fakeSpeech();
  const cloud = await transcribeManifest({
    vaultPath: vault, manifest, speechToText: cloudFake, mode: 'cloud',
    signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
  });
  assert.deepEqual(cloud.provider, { id: 'deepseek-asr', location: 'cloud' });
  assert.ok(cloudFake.resolveCalls.every((r) => r.providerId === 'deepseek-asr'));
  assert.ok(cloudFake.calls.every((c) => c.providerId === 'deepseek-asr'));
});

test('transcribeManifest setup failures are SetupRequiredError and make no provider call', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  const notReadySnapshot = snapshotWith([
    providerView('sensevoice-local', 'host-local', 'unprepared', 'SenseVoice'), CLOUD_READY]);
  const notReadyFake = fakeSpeech({ snapshot: notReadySnapshot });
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: notReadyFake, mode: 'local',
      signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
    }),
    (e) => e instanceof SetupRequiredError && e.code === 'speech_not_ready' && e.step === 'transcribe',
  );
  assert.equal(notReadyFake.calls.length, 0);
  assert.equal(notReadyFake.resolveCalls.length, 0);

  const unavailableSnapshot = snapshotWith([CLOUD_READY]);
  const unavailableFake = fakeSpeech({ snapshot: unavailableSnapshot });
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: unavailableFake, mode: 'local',
      signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
    }),
    (e) => e instanceof SetupRequiredError && e.code === 'speech_unavailable' && e.step === 'transcribe',
  );
  assert.equal(unavailableFake.calls.length, 0);
  assert.equal(unavailableFake.resolveCalls.length, 0);
});

test('transcribeManifest treats a missing speechToText service as setup required', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: undefined, mode: 'local',
      signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
    }),
    (e) => e instanceof SetupRequiredError && e.code === 'speech_unavailable' && e.step === 'transcribe',
  );
});

test('transcribeManifest retries each window at most twice and preserves the failure code', async (t) => {
  const { vault, manifest } = await audioFixture(t);
  const fatal = Object.assign(new Error('quota exceeded'), { code: 'quota-exceeded' });
  const fake = fakeSpeech({ fail: () => fatal });
  const sleepCalls = [];
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: fake, mode: 'local',
      signal: new AbortController().signal, retryDelayMs: 7,
      sleep: async (ms) => { sleepCalls.push(ms); },
    }),
    (e) => e === fatal && e.code === 'quota-exceeded',
  );
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(fake.calls.map((c) => c.windowIndex), [0, 0]);
  assert.equal(fake.resolveCalls.length, 1);
  assert.deepEqual(sleepCalls, [7]);

  const plain = new Error('engine exploded');
  const plainFake = fakeSpeech({ fail: () => plain });
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: plainFake, mode: 'local',
      signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
    }),
    (e) => e.code === 'speech_failed' && e.message === 'engine exploded',
  );
  assert.equal(plainFake.calls.length, 2);
  assert.equal(plainFake.resolveCalls.length, 1);
});

test('transcribeManifest trims text, skips empty windows, and keeps indices contiguous', async (t) => {
  const { vault, manifest, windows } = await audioFixture(t);
  assert.equal(windows.length, 3);
  const fake = fakeSpeech({
    text: (windowIndex) => (windowIndex === 0 ? '   \n\t ' : windowIndex === 1 ? '  你好  ' : ''),
  });
  const onWindowCalls = [];
  const out = await transcribeManifest({
    vaultPath: vault, manifest, speechToText: fake, mode: 'local',
    signal: new AbortController().signal, retryDelayMs: 0, sleep: async () => {},
    onWindow: (w) => onWindowCalls.push(w),
  });
  assert.equal(out.segments.length, 1);
  assert.deepEqual(out.segments[0], {
    index: 0, startMs: windows[1].startMs, endMs: windows[1].endMs, text: '你好', speakerId: null,
  });
  assert.equal(onWindowCalls.length, windows.length);
});

test('transcribeManifest throws the abort reason before starting and does not retry', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  const reason = new Error('cancelled before start');
  const controller = new AbortController();
  controller.abort(reason);
  const fake = fakeSpeech();
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: fake, mode: 'local',
      signal: controller.signal, retryDelayMs: 0, sleep: async () => {},
    }),
    (e) => e === reason,
  );
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.resolveCalls.length, 0);
});

test('transcribeManifest propagates abort during transcribe without retry or wrapping', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  const controller = new AbortController();
  const reason = new Error('cancelled during transcribe');
  const fake = fakeSpeech({
    fail: (callNo) => {
      if (callNo === 1) { controller.abort(reason); return new Error('aborted by fake'); }
      return null;
    },
  });
  const sleepCalls = [];
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: fake, mode: 'local',
      signal: controller.signal, retryDelayMs: 5, sleep: async (ms) => { sleepCalls.push(ms); },
    }),
    (e) => e === reason,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(sleepCalls.length, 0);
});

test('transcribeManifest propagates abort during retry sleep without another attempt', async (t) => {
  const { vault, manifest } = await audioFixture(t, 40000, []);
  const controller = new AbortController();
  const reason = new Error('cancelled during backoff');
  const fake = fakeSpeech({
    fail: (callNo) => (callNo === 1 ? Object.assign(new Error('once'), { code: 'rate-limited' }) : null),
  });
  const sleepCalls = [];
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: fake, mode: 'local',
      signal: controller.signal, retryDelayMs: 5,
      sleep: async (ms) => { sleepCalls.push(ms); controller.abort(reason); },
    }),
    (e) => e === reason,
  );
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(sleepCalls, [5]);
});

test('transcribeManifest stops between windows when onWindow aborts', async (t) => {
  const { vault, manifest, windows } = await audioFixture(t);
  const controller = new AbortController();
  const reason = new Error('cancelled after first window');
  const fake = fakeSpeech();
  const events = [];
  await assert.rejects(
    transcribeManifest({
      vaultPath: vault, manifest, speechToText: fake, mode: 'local',
      signal: controller.signal, retryDelayMs: 0, sleep: async () => {},
      onWindow: (w) => { events.push(w); controller.abort(reason); },
    }),
    (e) => e === reason,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { index: 0, startMs: 0, endMs: windows[0].endMs });
});
