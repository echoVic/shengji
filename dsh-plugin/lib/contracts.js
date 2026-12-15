import crypto from 'node:crypto';
import { ShengjiError } from './errors.js';

export const RECORD_ID_RE = /^r-\d{13}-[0-9a-f]{8}$/;
export const LIBRARY_STATES = Object.freeze(['queued', 'transcribing', 'transcribed', 'analyzing', 'ready', 'needs_setup', 'failed']);
export const ERROR_STEPS = Object.freeze(['transcribe', 'analyze', 'index']);

const INVALID = 'INVALID_CONTRACT';
const UNSUPPORTED = 'UNSUPPORTED_SCHEMA';

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message) {
  throw new ShengjiError(INVALID, message, 400);
}

function begin(value, name) {
  if (!isObject(value)) invalid(`${name} must be an object`);
  const version = value.schemaVersion;
  if (typeof version === 'number' && Number.isFinite(version) && version > 1) {
    throw new ShengjiError(UNSUPPORTED, `${name}.schemaVersion ${version} is newer than supported schemaVersion 1`, 422, { schemaVersion: version });
  }
  if (version !== 1) invalid(`${name}.schemaVersion must be 1`);
}

function checkId(value, path) {
  if (typeof value !== 'string' || !RECORD_ID_RE.test(value)) {
    invalid(`${path} must match r-<13 digits>-<8 lowercase hex>`);
  }
}

function checkString(value, path, { nonEmpty = true } = {}) {
  if (typeof value !== 'string') invalid(`${path} must be a string`);
  if (nonEmpty && value.trim().length === 0) invalid(`${path} must not be empty`);
}

function checkBoolean(value, path) {
  if (typeof value !== 'boolean') invalid(`${path} must be a boolean`);
}

function checkDate(value, path) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) invalid(`${path} must be a parseable timestamp`);
}

function checkInteger(value, path, { min = null, max = null } = {}) {
  if (!Number.isInteger(value)) invalid(`${path} must be an integer`);
  if (min !== null && value < min) invalid(`${path} must be >= ${min}`);
  if (max !== null && value > max) invalid(`${path} must be <= ${max}`);
}

export function assertManifest(value) {
  begin(value, 'manifest');
  checkId(value.id, 'manifest.id');
  if (value.kindIntent !== 'meeting' && value.kindIntent !== 'idea') invalid('manifest.kindIntent must be meeting or idea');
  if (value.inputType !== 'audio' && value.inputType !== 'text') invalid('manifest.inputType must be audio or text');
  checkDate(value.createdAt, 'manifest.createdAt');
  checkBoolean(value.recovered, 'manifest.recovered');
  if (typeof value.text !== 'string') invalid('manifest.text must be a string');
  if (!Array.isArray(value.markers)) invalid('manifest.markers must be an array');

  if (value.inputType === 'text') {
    if (value.audio !== null) invalid('manifest.audio must be null for text input');
    if (value.endedAt !== null) invalid('manifest.endedAt must be null for text input');
    if (value.capture !== null) invalid('manifest.capture must be null for text input');
    if (value.markers.length !== 0) invalid('manifest.markers must be empty for text input');
    if (value.text.trim().length === 0) invalid('manifest.text must be non-empty for text input');
    return value;
  }

  if (typeof value.endedAt !== 'string') invalid('manifest.endedAt must be set for audio input');
  checkDate(value.endedAt, 'manifest.endedAt');
  if (!isObject(value.capture) || typeof value.capture.deviceName !== 'string') {
    invalid('manifest.capture.deviceName must be a string for audio input');
  }
  if (!isObject(value.audio)) invalid('manifest.audio must be an object for audio input');
  const audio = value.audio;
  if (audio.codec !== 'pcm_s16le') invalid('manifest.audio.codec must be pcm_s16le');
  if (audio.sampleRateHz !== 16000) invalid('manifest.audio.sampleRateHz must be 16000');
  if (audio.channels !== 1) invalid('manifest.audio.channels must be 1');
  checkInteger(audio.totalDurationMs, 'manifest.audio.totalDurationMs', { min: 1 });
  if (!Array.isArray(audio.chunks) || audio.chunks.length === 0) invalid('manifest.audio.chunks must be a non-empty array');
  let elapsed = 0;
  for (let i = 0; i < audio.chunks.length; i += 1) {
    const chunk = audio.chunks[i];
    const path = `manifest.audio.chunks[${i}]`;
    if (!isObject(chunk)) invalid(`${path} must be an object`);
    if (chunk.index !== i + 1) invalid(`${path}.index must be ${i + 1}`);
    const expectedFile = `audio/${String(i + 1).padStart(6, '0')}.wav`;
    if (chunk.file !== expectedFile) invalid(`${path}.file must be ${expectedFile}`);
    if (chunk.startMs !== elapsed) invalid(`${path}.startMs must be ${elapsed}`);
    checkInteger(chunk.durationMs, `${path}.durationMs`, { min: 1 });
    checkInteger(chunk.bytes, `${path}.bytes`, { min: 45 });
    elapsed += chunk.durationMs;
  }
  if (elapsed !== audio.totalDurationMs) invalid('manifest.audio.totalDurationMs must equal the chunk duration sum');
  for (let i = 0; i < value.markers.length; i += 1) {
    const marker = value.markers[i];
    const path = `manifest.markers[${i}]`;
    if (!isObject(marker)) invalid(`${path} must be an object`);
    checkInteger(marker.atMs, `${path}.atMs`, { min: 0 });
    if (marker.atMs > audio.totalDurationMs) invalid(`${path}.atMs must be within 0..${audio.totalDurationMs}`);
    if (typeof marker.text !== 'string') invalid(`${path}.text must be a string`);
  }
  return value;
}

export function assertLibrary(value) {
  begin(value, 'library');
  checkId(value.id, 'library.id');
  checkString(value.title, 'library.title');
  checkBoolean(value.titleEdited, 'library.titleEdited');
  if (value.kind !== 'meeting' && value.kind !== 'idea') invalid('library.kind must be meeting or idea');
  if (!Array.isArray(value.tags) || value.tags.some((tag) => typeof tag !== 'string')) invalid('library.tags must be an array of strings');
  if (typeof value.userText !== 'string') invalid('library.userText must be a string');
  checkDate(value.createdAt, 'library.createdAt');
  checkDate(value.updatedAt, 'library.updatedAt');
  if (!isObject(value.processing)) invalid('library.processing must be an object');
  if (!LIBRARY_STATES.includes(value.processing.state)) invalid('library.processing.state is not a known state');
  const error = value.processing.error;
  if (error !== null) {
    if (value.processing.state !== 'needs_setup' && value.processing.state !== 'failed') {
      invalid('library.processing.error must be null unless state is needs_setup or failed');
    }
    if (!isObject(error)) invalid('library.processing.error must be null or an object');
    if (!ERROR_STEPS.includes(error.step)) invalid('library.processing.error.step must be transcribe, analyze or index');
    checkString(error.code, 'library.processing.error.code');
    checkString(error.message, 'library.processing.error.message');
  }
  if (!isObject(value.current)) invalid('library.current must be an object');
  for (const key of ['transcript', 'analysis']) {
    const revision = value.current[key];
    if (revision !== null && !(Number.isInteger(revision) && revision > 0)) {
      invalid(`library.current.${key} must be null or a positive integer`);
    }
  }
  return value;
}

export function assertTranscript(value) {
  begin(value, 'transcript');
  checkId(value.id, 'transcript.id');
  checkInteger(value.revision, 'transcript.revision', { min: 1 });
  checkDate(value.createdAt, 'transcript.createdAt');
  if (!isObject(value.provider)) invalid('transcript.provider must be an object');
  checkString(value.provider.id, 'transcript.provider.id');
  if (value.provider.location !== 'host-local' && value.provider.location !== 'cloud') {
    invalid('transcript.provider.location must be host-local or cloud');
  }
  checkInteger(value.durationMs, 'transcript.durationMs', { min: 1 });
  if (!Array.isArray(value.segments)) invalid('transcript.segments must be an array');
  for (let i = 0; i < value.segments.length; i += 1) {
    const segment = value.segments[i];
    const path = `transcript.segments[${i}]`;
    if (!isObject(segment)) invalid(`${path} must be an object`);
    if (segment.index !== i) invalid(`${path}.index must be ${i}`);
    checkInteger(segment.startMs, `${path}.startMs`, { min: 0 });
    checkInteger(segment.endMs, `${path}.endMs`, { min: 1 });
    if (segment.endMs <= segment.startMs) invalid(`${path}.endMs must be after startMs`);
    if (segment.endMs > value.durationMs) invalid(`${path}.endMs must be within durationMs`);
    checkString(segment.text, `${path}.text`);
    if (segment.speakerId !== null && typeof segment.speakerId !== 'string') invalid(`${path}.speakerId must be null or a string`);
  }
  return value;
}

export function assertAnalysis(value) {
  begin(value, 'analysis');
  checkId(value.id, 'analysis.id');
  checkInteger(value.revision, 'analysis.revision', { min: 1 });
  if (value.template !== 'meeting' && value.template !== 'idea') invalid('analysis.template must be meeting or idea');
  checkDate(value.createdAt, 'analysis.createdAt');
  checkString(value.provider, 'analysis.provider');
  checkString(value.model, 'analysis.model');
  if (!isObject(value.result)) invalid('analysis.result must be an object');
  return value;
}

const SETTINGS_KEYS = new Set(['schemaVersion', 'speechProvider', 'autoAnalyze', 'analysisConsentAt']);

export function assertSettings(value) {
  begin(value, 'settings');
  for (const key of Object.keys(value)) {
    if (!SETTINGS_KEYS.has(key)) invalid(`settings.${key} is not allowed`);
  }
  if (value.speechProvider !== 'local' && value.speechProvider !== 'cloud') invalid('settings.speechProvider must be local or cloud');
  checkBoolean(value.autoAnalyze, 'settings.autoAnalyze');
  if (value.analysisConsentAt !== null) checkDate(value.analysisConsentAt, 'settings.analysisConsentAt');
  return value;
}

export function newRecordId(nowMs = Date.now(), randomBytes = crypto.randomBytes) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || String(nowMs).length > 13) {
    throw new ShengjiError(INVALID, 'nowMs must be a non-negative millisecond timestamp', 400);
  }
  const ms = String(nowMs).padStart(13, '0');
  const bytes = randomBytes(4);
  if (!bytes || bytes.length !== 4) throw new ShengjiError(INVALID, 'randomBytes(4) must return four bytes', 400);
  const hex = Buffer.from(bytes).toString('hex');
  if (!/^[0-9a-f]{8}$/.test(hex)) throw new ShengjiError(INVALID, 'randomBytes must produce eight lowercase hex digits', 400);
  return `r-${ms}-${hex}`;
}
