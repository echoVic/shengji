/**
 * DSH speechToText adapter for voice-note transcription. The speech service is
 * injected (no DSH package imports); provider choice follows the plugin's own
 * local/cloud setting and ignores the global dictation selection.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { SetupRequiredError, ShengjiError } from './errors.js';
import { buildWindowWav, planWindows } from './wav.js';

export const RECORDABLE_PHASES = new Set(['ready', 'standby', 'waking']);

const MODE_LOCATIONS = Object.freeze({ local: 'host-local', cloud: 'cloud' });
const PREFERRED_PROVIDER_IDS = Object.freeze({ local: 'sensevoice-local', cloud: 'deepseek-asr' });

/**
 * Choose a speech provider from snapshot.providers only (snapshot.selection is
 * deliberately ignored). Same-location candidates prefer the documented id
 * and otherwise sort by id. Readiness is checked on that chosen candidate; an
 * unready provider never falls through to another provider or to the cloud.
 * @returns {{ok:true, provider:{id:string,name:string,location:string,phase:string}} | {ok:false, code:'speech_unavailable'|'speech_not_ready', message:string}}
 */
export function pickSpeechProvider(snapshot, mode) {
  const location = Object.prototype.hasOwnProperty.call(MODE_LOCATIONS, mode) ? MODE_LOCATIONS[mode] : null;
  if (!location) {
    return { ok: false, code: 'speech_unavailable', message: `Unknown speech provider mode: ${String(mode)}` };
  }
  const providers = snapshot && Array.isArray(snapshot.providers) ? snapshot.providers : [];
  const candidates = providers.filter((provider) => provider && provider.location === location && typeof provider.id === 'string');
  if (candidates.length === 0) {
    return {
      ok: false,
      code: 'speech_unavailable',
      message: mode === 'local'
        ? 'No local speech recognition provider is available.'
        : 'No cloud speech recognition provider is available.',
    };
  }
  const preferredId = PREFERRED_PROVIDER_IDS[mode];
  const preferred = candidates.find((provider) => provider.id === preferredId);
  const chosen = preferred ?? [...candidates].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  const phase = chosen.preparation?.phase ?? 'ready';
  if (!RECORDABLE_PHASES.has(phase)) {
    return {
      ok: false,
      code: 'speech_not_ready',
      message: `Speech provider ${chosen.name ?? chosen.id} is not ready (phase: ${String(phase)}).`,
    };
  }
  return {
    ok: true,
    provider: { id: chosen.id, name: chosen.name, location: chosen.location, phase },
  };
}

function speechFailure(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string' && error.code.length > 0) return error;
  const message = error && typeof error.message === 'string' && error.message.length > 0
    ? error.message
    : typeof error === 'string' && error.length > 0
      ? error
      : 'speech transcription failed';
  const wrapped = new ShengjiError('speech_failed', message, 502);
  wrapped.cause = error;
  return wrapped;
}

/**
 * Transcribe a manifest window by window using an injected speechToText
 * service (snapshot/resolve/transcribe). Each window is resolved once with the
 * picked providerId and language 'auto', then transcribed up to twice total; a
 * retry stays on the same provider. Aborts are rethrown directly and never
 * become ordinary failures. Empty text windows produce no segment.
 * @returns {Promise<{provider:{id:string,location:string}, durationMs:number, segments:object[]}>}
 */
export async function transcribeManifest({
  vaultPath,
  manifest,
  speechToText,
  mode,
  signal,
  retryDelayMs = 1000,
  sleep = delay,
  onWindow,
}) {
  const abortSignal = signal ?? new AbortController().signal;
  abortSignal.throwIfAborted();
  if (!speechToText || typeof speechToText.snapshot !== 'function') {
    throw new SetupRequiredError('transcribe', 'speech_unavailable', 'Speech recognition service is unavailable.');
  }
  const snapshot = await speechToText.snapshot();
  const picked = pickSpeechProvider(snapshot, mode);
  if (!picked.ok) throw new SetupRequiredError('transcribe', picked.code, picked.message);
  const pickedProvider = picked.provider;
  const windows = await planWindows(vaultPath, manifest);
  const segments = [];
  for (const window of windows) {
    abortSignal.throwIfAborted();
    const wav = await buildWindowWav(vaultPath, manifest, window);
    abortSignal.throwIfAborted();
    const spec = await speechToText.resolve({
      audio: wav,
      providerId: pickedProvider.id,
      language: 'auto',
    });
    let result;
    let failure = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      abortSignal.throwIfAborted();
      try {
        result = await speechToText.transcribe(spec, abortSignal);
        abortSignal.throwIfAborted();
        failure = null;
        break;
      } catch (error) {
        abortSignal.throwIfAborted();
        failure = error;
        if (attempt === 0) {
          await sleep(retryDelayMs);
          abortSignal.throwIfAborted();
        }
      }
    }
    if (failure) throw speechFailure(failure);
    const raw = result && typeof result === 'object' ? result.text : result;
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length > 0) {
      segments.push({
        index: segments.length,
        startMs: window.startMs,
        endMs: window.endMs,
        text,
        speakerId: null,
      });
    }
    if (onWindow) {
      await onWindow({ index: window.index, startMs: window.startMs, endMs: window.endMs });
    }
  }
  return {
    provider: { id: pickedProvider.id, location: pickedProvider.location },
    durationMs: manifest.audio.totalDurationMs,
    segments,
  };
}
