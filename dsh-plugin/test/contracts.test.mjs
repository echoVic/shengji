import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertManifest, assertLibrary, assertTranscript, assertAnalysis, assertSettings,
  newRecordId, RECORD_ID_RE,
} from '../lib/contracts.js';
import { ShengjiError, SetupRequiredError } from '../lib/errors.js';
import { audioManifest, textManifest, libraryDoc, analysisDoc, transcriptDoc } from './helpers/fixtures.mjs';

test('v1 fixtures pass; higher schema is UNSUPPORTED_SCHEMA', () => {
  assert.doesNotThrow(() => assertManifest(audioManifest()));
  const v2 = audioManifest(); v2.schemaVersion = 2;
  assert.throws(() => assertManifest(v2), (e) => e.code === 'UNSUPPORTED_SCHEMA');
});
test('manifest chunks are contiguous from 0 and markers are inside duration', () => {
  const m = audioManifest(); m.audio.chunks[1].startMs = 29999;
  assert.throws(() => assertManifest(m), (e) => e.code === 'INVALID_CONTRACT');
  const n = audioManifest(); n.markers[0].atMs = 999999;
  assert.throws(() => assertManifest(n), (e) => e.code === 'INVALID_CONTRACT');
});
test('record id has 13 ms digits and 8 lowercase hex; bad current pointers rejected', () => {
  assert.match(newRecordId(1797325512000), /^r-1797325512000-[0-9a-f]{8}$/);
  const l = libraryDoc(); l.current.analysis = 0;
  assert.throws(() => assertLibrary(l));
  assert.equal(assertAnalysis(analysisDoc()).schemaVersion, 1);
});

test('all validators reject schemaVersion > 1 as UNSUPPORTED_SCHEMA', () => {
  const cases = [
    [assertManifest, audioManifest],
    [assertLibrary, libraryDoc],
    [assertTranscript, transcriptDoc],
    [assertAnalysis, analysisDoc],
    [assertSettings, () => ({ schemaVersion: 1, speechProvider: 'local', autoAnalyze: false, analysisConsentAt: null })],
  ];
  for (const [check, make] of cases) {
    const doc = make();
    doc.schemaVersion = 2;
    assert.throws(() => check(doc), (e) => e instanceof ShengjiError && e.code === 'UNSUPPORTED_SCHEMA');
  }
  assert.throws(() => assertManifest(null), (e) => e.code === 'INVALID_CONTRACT');
});

test('text manifest contract and audio manifest field checks', () => {
  assert.doesNotThrow(() => assertManifest(textManifest()));
  const blank = textManifest(); blank.text = '   ';
  assert.throws(() => assertManifest(blank), (e) => e.code === 'INVALID_CONTRACT');
  const withAudio = textManifest(); withAudio.audio = audioManifest().audio;
  assert.throws(() => assertManifest(withAudio), (e) => e.code === 'INVALID_CONTRACT');
  const badFile = audioManifest(); badFile.audio.chunks[0].file = 'audio/1.wav';
  assert.throws(() => assertManifest(badFile), (e) => e.code === 'INVALID_CONTRACT');
  const tooSmall = audioManifest(); tooSmall.audio.chunks[0].bytes = 44;
  assert.throws(() => assertManifest(tooSmall), (e) => e.code === 'INVALID_CONTRACT');
  const sum = audioManifest(); sum.audio.totalDurationMs = 42346;
  assert.throws(() => assertManifest(sum), (e) => e.code === 'INVALID_CONTRACT');
  const boundary = audioManifest(); boundary.markers[0].atMs = boundary.audio.totalDurationMs;
  assert.doesNotThrow(() => assertManifest(boundary));
  const pastBoundary = audioManifest(); pastBoundary.markers[0].atMs = pastBoundary.audio.totalDurationMs + 1;
  assert.throws(() => assertManifest(pastBoundary), (e) => e.code === 'INVALID_CONTRACT');
  const codec = audioManifest(); codec.audio.codec = 'opus';
  assert.throws(() => assertManifest(codec), (e) => e.code === 'INVALID_CONTRACT');
  const bool = audioManifest(); bool.recovered = 'false';
  assert.throws(() => assertManifest(bool), (e) => e.code === 'INVALID_CONTRACT');
});

test('library state, error and current checks', () => {
  assert.doesNotThrow(() => assertLibrary(libraryDoc()));
  const badState = libraryDoc(); badState.processing.state = 'done';
  assert.throws(() => assertLibrary(badState), (e) => e.code === 'INVALID_CONTRACT');
  const errOnReady = libraryDoc(); errOnReady.processing.error = { step: 'index', code: 'index_failed', message: 'x' };
  assert.throws(() => assertLibrary(errOnReady), (e) => e.code === 'INVALID_CONTRACT');
  const setup = libraryDoc(); setup.processing = { state: 'needs_setup', error: { step: 'transcribe', code: 'speech_unavailable', message: 'no provider' } };
  assert.doesNotThrow(() => assertLibrary(setup));
  const badStep = libraryDoc(); badStep.processing = { state: 'failed', error: { step: 'other', code: 'x', message: 'x' } };
  assert.throws(() => assertLibrary(badStep), (e) => e.code === 'INVALID_CONTRACT');
  const zeroTranscript = libraryDoc(); zeroTranscript.current.transcript = 0;
  assert.throws(() => assertLibrary(zeroTranscript), (e) => e.code === 'INVALID_CONTRACT');
  const missing = libraryDoc(); delete missing.current.analysis;
  assert.throws(() => assertLibrary(missing), (e) => e.code === 'INVALID_CONTRACT');
});

test('transcript and analysis contracts validate revision pointers and provider shapes', () => {
  assert.doesNotThrow(() => assertTranscript(transcriptDoc()));
  const gap = transcriptDoc(); gap.segments[1].index = 2;
  assert.throws(() => assertTranscript(gap), (e) => e.code === 'INVALID_CONTRACT');
  const overrun = transcriptDoc(); overrun.segments[1].endMs = overrun.durationMs + 1;
  assert.throws(() => assertTranscript(overrun), (e) => e.code === 'INVALID_CONTRACT');
  const location = transcriptDoc(); location.provider.location = 'elsewhere';
  assert.throws(() => assertTranscript(location), (e) => e.code === 'INVALID_CONTRACT');
  const rev = transcriptDoc(); rev.revision = 0;
  assert.throws(() => assertTranscript(rev), (e) => e.code === 'INVALID_CONTRACT');
  const template = analysisDoc(); template.template = 'notes';
  assert.throws(() => assertAnalysis(template), (e) => e.code === 'INVALID_CONTRACT');
  const noResult = analysisDoc(); delete noResult.result;
  assert.throws(() => assertAnalysis(noResult), (e) => e.code === 'INVALID_CONTRACT');
});

test('settings contract only accepts the frozen keys and valid values', () => {
  const good = { schemaVersion: 1, speechProvider: 'local', autoAnalyze: false, analysisConsentAt: null };
  assert.equal(assertSettings(good), good);
  assert.throws(() => assertSettings({ ...good, speechProvider: 'auto' }), (e) => e.code === 'INVALID_CONTRACT');
  assert.throws(() => assertSettings({ ...good, extra: true }), (e) => e.code === 'INVALID_CONTRACT');
  assert.throws(() => assertSettings({ ...good, autoAnalyze: 'no' }), (e) => e.code === 'INVALID_CONTRACT');
  assert.throws(() => assertSettings({ ...good, analysisConsentAt: 'not-a-date' }), (e) => e.code === 'INVALID_CONTRACT');
  assert.doesNotThrow(() => assertSettings({ ...good, analysisConsentAt: '2026-12-15T09:00:00.000Z' }));
  const missing = { ...good }; delete missing.autoAnalyze;
  assert.throws(() => assertSettings(missing), (e) => e.code === 'INVALID_CONTRACT');
});

test('error primitives carry code, status and setup step', () => {
  const e = new ShengjiError('invalid_text', 'bad text', 400);
  assert.ok(e instanceof Error);
  assert.equal(e.code, 'invalid_text');
  assert.equal(e.status, 400);
  assert.equal(e.message, 'bad text');
  const s = new SetupRequiredError('transcribe', 'speech_unavailable', 'no provider');
  assert.ok(s instanceof ShengjiError);
  assert.equal(s.step, 'transcribe');
  assert.equal(s.code, 'speech_unavailable');
  const id = newRecordId(1797325512000, () => Buffer.from([0xde, 0xad, 0xbe, 0xef]));
  assert.equal(id, 'r-1797325512000-deadbeef');
  assert.ok(RECORD_ID_RE.test(id));
  assert.equal(RECORD_ID_RE.test('r-1797325512000-DEADBEEF'), false);
});
