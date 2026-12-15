/**
 * ProcessingQueue: process-local single worker state machine (concurrency 1).
 *
 * Jobs are keyed by id + type and deduplicated while queued/active; a request
 * arriving during an active analysis creates a follow-up job with its own key.
 * Pending intent (analyze vs transcribe, including re-transcription) is kept in
 * the DSH-owned .state/queue.json so a restart re-enqueues the right work.
 * Every job captures the RecordStore epoch when it starts and passes it to
 * every store.update; a stale epoch (delete) or an aborted signal stops
 * further writes. A cancelled job never writes failed/terminal state.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { SetupRequiredError } from './errors.js';
import { transcribeManifest } from './speech.js';
import { analyzeRecord, readModelSelection } from './analysis.js';
import { readSettings as readSettingsFromDisk } from './settings.js';
import { readJsonFile, writeJsonAtomic } from './vault.js';

const QUEUE_INTENTS_VERSION = 1;

/** DSH-owned queue intent file; library.json stays exactly the frozen v1 contract. */
export function queueIntentFilePath(vaultPath) {
  return join(vaultPath, '.state', 'queue.json');
}

async function readQueueIntents(vaultPath) {
  const intents = new Map();
  let doc;
  try {
    doc = await readJsonFile(queueIntentFilePath(vaultPath));
  } catch {
    return intents;
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return intents;
  const pending = doc.pending;
  if (pending === null || typeof pending !== 'object' || Array.isArray(pending)) return intents;
  for (const [id, intent] of Object.entries(pending)) {
    if (intent === 'analyze' || intent === 'transcribe') intents.set(id, intent);
  }
  return intents;
}

function messageOf(error, fallback) {
  if (error && typeof error.message === 'string' && error.message.trim().length > 0) return error.message;
  return fallback;
}

function codeOf(error, fallback) {
  if (error && typeof error.code === 'string' && error.code.length > 0) return error.code;
  return fallback;
}

function sameTags(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export class ProcessingQueue {
  #queue = [];
  #jobs = new Map();
  #active = null;
  #idleWaiters = [];
  #kickTail = Promise.resolve();
  #kickPending = 0;
  #stopped = false;
  #jobSeq = 0;
  #intents = new Map();
  #intentWrite = Promise.resolve();

  constructor({
    store,
    vaultPath,
    speechToText = () => undefined,
    llm = () => undefined,
    agentDefaultModel = () => undefined,
    now = () => new Date(),
    readSettings,
    onChanged = async () => {},
    logger,
    retryDelayMs = 0,
    sleep,
  } = {}) {
    if (!store) throw new TypeError('ProcessingQueue requires a store');
    this.store = store;
    this.vaultPath = vaultPath;
    this.speechToText = speechToText;
    this.llm = llm;
    this.agentDefaultModel = agentDefaultModel;
    this.now = now;
    this.readSettings = readSettings ?? (() => readSettingsFromDisk(vaultPath));
    this.onChanged = onChanged;
    this.logger = logger;
    this.retryDelayMs = retryDelayMs;
    this.sleep = sleep ?? ((ms) => delay(ms));
  }

  #nowIso() {
    const value = this.now();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('now() did not return a valid time');
    return date.toISOString();
  }

  #logFailure(meta) {
    const logger = this.logger;
    if (!logger) return;
    try {
      if (typeof logger.warn === 'function') logger.warn('shengji: processing issue', meta);
      else if (typeof logger.error === 'function') logger.error('shengji: processing issue', meta);
      else if (typeof logger.info === 'function') logger.info('shengji: processing issue', meta);
      else if (typeof logger === 'function') logger(meta);
    } catch {}
  }

  #persistIntents() {
    const pending = {};
    for (const [id, intent] of this.#intents) pending[id] = intent;
    const doc = { schemaVersion: QUEUE_INTENTS_VERSION, pending };
    const write = this.#intentWrite.then(() => writeJsonAtomic(queueIntentFilePath(this.vaultPath), doc));
    this.#intentWrite = write.catch(() => {});
    return write.catch((error) => {
      this.#logFailure({ step: 'queue', code: codeOf(error, 'intent_write_failed') });
    });
  }

  async #setIntent(id, intent) {
    if (this.#intents.get(id) === intent) return;
    this.#intents.set(id, intent);
    await this.#persistIntents();
  }

  async #clearIntent(id, type) {
    const current = this.#intents.get(id);
    if (current === undefined) return;
    if (type !== undefined && current !== type) return;
    this.#intents.delete(id);
    await this.#persistIntents();
  }

  /**
   * Recover interrupted states, then kick the queue to resume work.
   *
   * Pending work intent is persisted in the DSH-owned .state/queue.json file
   * (never in the frozen library.json contract): a queued analyze survives a
   * restart, and a re-transcription resumes even though an older transcript
   * still exists. Legacy records without intent keep the old recovery shape.
   */
  async start() {
    this.#stopped = false;
    let libs = [];
    try {
      libs = await this.store.list();
    } catch (error) {
      this.#logFailure({ step: 'queue', code: codeOf(error, 'list_failed') });
    }
    this.#intents = await readQueueIntents(this.vaultPath);
    const states = new Map();
    for (const lib of libs) {
      let state = lib.processing.state;
      try {
        if (state === 'transcribing') {
          const updated = await this.store.update(lib.id, (d) => {
            if (d.processing.state !== 'transcribing') return false;
            d.processing = { state: 'queued', error: null };
            return d;
          });
          if (updated !== null) state = 'queued';
          this.#intents.set(lib.id, 'transcribe');
        } else if (state === 'analyzing') {
          const nextState = this.#intents.get(lib.id) === 'analyze' ? 'queued' : 'transcribed';
          const updated = await this.store.update(lib.id, (d) => {
            if (d.processing.state !== 'analyzing') return false;
            d.processing = { state: nextState, error: null };
            return d;
          });
          if (updated !== null) state = nextState;
        }
      } catch (error) {
        this.#logFailure({ id: lib.id, step: 'queue', code: codeOf(error, 'recover_failed') });
      }
      states.set(lib.id, state);
    }
    for (const [id, intent] of [...this.#intents]) {
      const state = states.get(id);
      const valid = intent === 'analyze'
        ? state === 'queued' || state === 'transcribed' || state === 'analyzing'
        : state === 'queued' || state === 'transcribing';
      if (!valid) this.#intents.delete(id);
    }
    await this.#persistIntents();
    await this.kick();
  }

  /**
   * Stop accepting work: abort the active job, drop pending jobs, wait for the
   * abort to settle and for any in-flight kick scan to finish. While stopped,
   * kick() is a no-op and #enqueue/#pump refuse to start work; start() clears
   * the flag again.
   */
  async stop() {
    this.#stopped = true;
    const pending = this.#queue.splice(0);
    for (const job of pending) {
      if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
      job.resolve();
      job.doneResolve();
    }
    const active = this.#active;
    if (active) {
      active.controller?.abort();
      await active.done;
    }
    await this.#kickTail;
    await this.#intentWrite;
    this.#checkIdle();
  }

  /**
   * Scan libraries and settings: enqueue eligible work. Kicks are serialized
   * so concurrent callers cannot double-scan the same state.
   */
  kick() {
    if (this.#stopped) return Promise.resolve();
    this.#kickPending += 1;
    const run = this.#kickTail.then(() => this.#kickOnce()).catch((error) => {
      this.#logFailure({ step: 'queue', code: codeOf(error, 'kick_failed') });
    }).finally(() => {
      this.#kickPending -= 1;
      this.#checkIdle();
    });
    this.#kickTail = run;
    return run;
  }

  async #kickOnce() {
    if (this.#stopped) return;
    let settings;
    try {
      settings = await this.readSettings();
    } catch (error) {
      this.#logFailure({ step: 'settings', code: codeOf(error, 'settings_unavailable') });
      return;
    }
    if (this.#stopped) return;
    let libs;
    try {
      libs = await this.store.list();
    } catch (error) {
      this.#logFailure({ step: 'queue', code: codeOf(error, 'list_failed') });
      return;
    }
    if (this.#stopped) return;
    for (const lib of libs) {
      if (this.#stopped) return;
      try {
        await this.#kickOne(lib, settings);
      } catch (error) {
        this.#logFailure({ id: lib.id, step: 'queue', code: codeOf(error, 'kick_failed') });
      }
    }
  }

  #jobsFor(id, type) {
    const out = [];
    for (const job of this.#jobs.values()) {
      if (job.id === id && job.type === type) out.push(job);
    }
    return out;
  }

  #hasJob(id, type) {
    return this.#jobsFor(id, type).length > 0;
  }

  #hasOtherJob(job) {
    for (const other of this.#jobs.values()) {
      if (other !== job && other.id === job.id && other.type === job.type) return true;
    }
    return false;
  }

  async #kickOne(lib, settings) {
    if (this.#stopped) return;
    const id = lib.id;
    let state = lib.processing.state;
    const intent = this.#intents.get(id);

    // A persisted pending analyze resumes regardless of autoAnalyze settings:
    // it was explicitly requested (and consented) before the restart.
    if (intent === 'analyze' && (state === 'queued' || state === 'transcribed' || state === 'analyzing')) {
      if (!this.#hasJob(id, 'analyze')) this.#enqueue(id, 'analyze');
      return;
    }
    if (intent === 'transcribe' && (state === 'queued' || state === 'transcribing')) {
      // Re-transcription keeps the old transcript as current until the new
      // revision succeeds, so the transcript alone cannot tell us the intent.
      if (!this.#hasJob(id, 'transcribe')) this.#enqueue(id, 'transcribe');
      return;
    }

    if (state === 'queued') {
      if (this.#hasJob(id, 'transcribe')) return;
      // A record queued for an already-enqueued analysis is not waiting for
      // transcription: leave its queued state alone so a concurrent kick does
      // not reset it to transcribed and hide the running analyze from polling.
      if (this.#hasJob(id, 'analyze')) return;
      const detail = await this.store.detail(id);
      if (detail === null || this.#stopped) return;
      const isText = detail.manifest.inputType === 'text';
      if (isText || lib.current.transcript !== null) {
        const updated = await this.store.update(id, (d) => {
          if (this.#stopped || d.processing.state !== 'queued') return false;
          d.processing = { state: 'transcribed', error: null };
          return d;
        });
        if (updated === null) return;
        state = 'transcribed';
        const notified = await this.#notifyChanged(id, undefined);
        if (!notified || this.#stopped) return;
      } else {
        // A first transcription needs no intent: queued + no transcript is
        // already unambiguous. Retranscription stores its intent in
        // requestTranscribe, so a restart still knows to overwrite the old one.
        this.#enqueue(id, 'transcribe');
        return;
      }
    }

    if (this.#stopped) return;
    if (state === 'transcribed' && settings.autoAnalyze === true && settings.analysisConsentAt !== null) {
      if (!this.#hasJob(id, 'analyze')) {
        await this.#setIntent(id, 'analyze');
        this.#enqueue(id, 'analyze');
      }
    }
  }

  #enqueue(id, type, { followUp = false } = {}) {
    if (this.#stopped) return Promise.resolve();
    const same = this.#jobsFor(id, type);
    if (!followUp) {
      if (same.length > 0) return same[0].promise;
    } else {
      // Coalesce with an already pending follow-up, but never with the job
      // that is currently running: a request while analyzing means a rerun.
      const pending = same.find((job) => job !== this.#active);
      if (pending) return pending.promise;
    }
    const key = same.length === 0 ? `${id}|${type}` : `${id}|${type}#${++this.#jobSeq}`;
    let resolve;
    let doneResolve;
    const promise = new Promise((res) => { resolve = res; });
    const done = new Promise((res) => { doneResolve = res; });
    const job = { id, type, key, promise, done, resolve, doneResolve, controller: null };
    this.#jobs.set(key, job);
    this.#queue.push(job);
    this.#pump();
    return job.promise;
  }

  #pump() {
    if (this.#stopped || this.#active) return;
    const job = this.#queue.shift();
    if (!job) {
      this.#checkIdle();
      return;
    }
    this.#active = job;
    job.controller = new AbortController();
    void this.#runJob(job);
  }

  async #runJob(job) {
    const signal = job.controller.signal;
    let resolveAbort;
    const aborted = new Promise((resolve) => { resolveAbort = resolve; });
    if (signal.aborted) resolveAbort();
    else signal.addEventListener('abort', resolveAbort, { once: true });

    let work;
    try {
      work = job.type === 'transcribe'
        ? this.#runTranscribe(job, signal)
        : this.#runAnalyze(job, signal);
    } catch {
      work = Promise.resolve();
    }
    Promise.resolve(work).catch(() => {});
    try {
      // An abort settles the job even when the injected provider ignores the
      // signal; the still-pending handler re-checks signal/epoch before writing.
      await Promise.race([work, aborted]);
    } catch {}
    signal.removeEventListener('abort', resolveAbort);
    this.#finishJob(job);
  }

  #finishJob(job) {
    if (this.#active === job) this.#active = null;
    if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
    job.resolve();
    job.doneResolve();
    this.#pump();
    this.#checkIdle();
  }

  #checkIdle() {
    if (this.#active !== null || this.#queue.length > 0 || this.#kickPending > 0) return;
    const waiters = this.#idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  /** Resolves when there is no pending or active job (and no kick scanning). */
  idle() {
    if (this.#active === null && this.#queue.length === 0 && this.#kickPending === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  /**
   * Drop pending jobs for id, abort the active one and wait for the abort to
   * settle. Never writes failed/terminal state.
   */
  async cancel(id) {
    const keep = [];
    for (const job of this.#queue) {
      if (job.id === id) {
        if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
        job.resolve();
        job.doneResolve();
      } else {
        keep.push(job);
      }
    }
    this.#queue = keep;
    const active = this.#active;
    if (active && active.id === id) {
      active.controller?.abort();
      await active.done;
    }
    await this.#clearIntent(id);
    this.#checkIdle();
  }

  /**
   * Set queued (clearing error) and enqueue a transcription. Resolves when
   * the job ends. options.onAccepted fires once the job is actually queued
   * (so a caller can distinguish acceptance from a delayed preflight failure).
   */
  async requestTranscribe(id, options = {}) {
    const onAccepted = options && typeof options.onAccepted === 'function' ? options.onAccepted : null;
    if (this.#stopped) return;
    await this.cancel(id);
    const updated = await this.store.update(id, (d) => {
      d.processing = { state: 'queued', error: null };
      return d;
    });
    if (updated === null) return Promise.resolve();
    await this.#setIntent(id, 'transcribe');
    const pending = this.#enqueue(id, 'transcribe');
    if (onAccepted) onAccepted();
    return pending;
  }

  /**
   * Enqueue an analysis. A fresh job marks the record queued before it is
   * accepted (like requestTranscribe), so an immediate detail read never
   * sees the previous terminal state; state becomes analyzing only when the
   * job actually starts. options.onAccepted fires once the job is queued.
   */
  async requestAnalyze(id, options = {}) {
    const onAccepted = options && typeof options.onAccepted === 'function' ? options.onAccepted : null;
    if (this.#stopped) return;
    // Snapshot at call time: a concurrent first request that has not enqueued
    // yet still dedupes, while a request arriving during a running analysis
    // schedules a follow-up run instead of being silently coalesced away.
    const followUp = this.#jobsFor(id, 'analyze').length > 0;
    const library = await this.store.read(id);
    if (library === null) return Promise.resolve();
    if (this.#jobsFor(id, 'analyze').length === 0) {
      const updated = await this.store.update(id, (d) => {
        d.processing = { state: 'queued', error: null };
        return d;
      });
      if (updated === null) return Promise.resolve();
    }
    await this.#setIntent(id, 'analyze');
    const pending = this.#enqueue(id, 'analyze', { followUp });
    if (onAccepted) onAccepted();
    return pending;
  }

  async #notifyChangedQuietly(id, signal) {
    if (signal && signal.aborted) return;
    try {
      await this.onChanged(id);
    } catch {
      if (signal && signal.aborted) return;
      this.#logFailure({ id, step: 'index', code: 'index_failed' });
    }
  }

  async #notifyChanged(id, epoch, signal) {
    try {
      await this.onChanged(id);
      return true;
    } catch (error) {
      if (signal && signal.aborted) return false;
      const message = messageOf(error, 'Index update failed.');
      this.#logFailure({ id, step: 'index', code: 'index_failed' });
      try {
        await this.store.update(id, (d) => {
          if (signal && signal.aborted) return false;
          d.processing = { state: 'failed', error: { step: 'index', code: 'index_failed', message } };
          return d;
        }, { epoch });
      } catch (writeError) {
        this.#logFailure({ id, step: 'index', code: codeOf(writeError, 'failed_write') });
      }
      return false;
    }
  }

  async #failTranscribe(id, epoch, error, signal) {
    const setup = error instanceof SetupRequiredError;
    const code = codeOf(error, setup ? 'setup_required' : 'speech_failed');
    const message = messageOf(error, setup ? 'Speech recognition setup required.' : 'Speech transcription failed.');
    this.#logFailure({ id, step: 'transcribe', code });
    try {
      const updated = await this.store.update(id, (d) => {
        if (signal && signal.aborted) return false;
        d.processing = {
          state: setup ? 'needs_setup' : 'failed',
          error: { step: 'transcribe', code, message },
        };
        return d;
      }, { epoch });
      if (updated !== null) await this.#notifyChangedQuietly(id, signal);
    } catch (writeError) {
      this.#logFailure({ id, step: 'transcribe', code: codeOf(writeError, 'failed_write') });
    }
  }

  async #failAnalyze(id, epoch, error, signal) {
    const setup = error instanceof SetupRequiredError;
    let code = 'analysis_failed';
    if (setup) code = codeOf(error, 'model_unavailable');
    else if (error && error.code === 'analysis_invalid') code = 'analysis_invalid';
    const message = messageOf(error, setup ? 'Analysis setup required.' : 'Analysis failed.');
    this.#logFailure({ id, step: 'analyze', code });
    try {
      const updated = await this.store.update(id, (d) => {
        if (signal && signal.aborted) return false;
        d.processing = {
          state: setup ? 'needs_setup' : 'failed',
          error: { step: 'analyze', code, message },
        };
        return d;
      }, { epoch });
      if (updated !== null) await this.#notifyChangedQuietly(id, signal);
    } catch (writeError) {
      this.#logFailure({ id, step: 'analyze', code: codeOf(writeError, 'failed_write') });
    }
  }

  async #runTranscribe(job, signal) {
    const id = job.id;
    const epoch = this.store.epoch(id);
    try {
      const started = await this.store.update(id, (d) => {
        if (signal.aborted) return false;
        d.processing = { state: 'transcribing', error: null };
        return d;
      }, { epoch });
      if (started === null || signal.aborted) return;

      const detail = await this.store.detail(id);
      if (detail === null || signal.aborted || this.store.epoch(id) !== epoch) return;
      const settings = await this.readSettings();
      if (signal.aborted || this.store.epoch(id) !== epoch) return;

      const result = await transcribeManifest({
        vaultPath: this.vaultPath,
        manifest: detail.manifest,
        speechToText: this.speechToText(),
        mode: settings.speechProvider,
        signal,
        retryDelayMs: this.retryDelayMs,
        sleep: this.sleep,
      });
      if (signal.aborted || this.store.epoch(id) !== epoch) return;

      const revision = await this.store.nextRevision(id, 'transcript');
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      const doc = {
        schemaVersion: 1,
        id,
        revision,
        createdAt: this.#nowIso(),
        provider: result.provider,
        durationMs: detail.manifest.audio.totalDurationMs,
        segments: result.segments,
      };
      await this.store.writeDerived(id, 'transcript', doc);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;

      const completed = await this.store.update(id, (d) => {
        if (signal.aborted) return false;
        d.current.transcript = revision;
        d.processing = { state: 'transcribed', error: null };
        return d;
      }, { epoch });
      if (completed === null) return;
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      if (!this.#hasOtherJob(job)) await this.#clearIntent(id, 'transcribe');

      await this.#notifyChanged(id, epoch, signal);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      await this.kick();
    } catch (error) {
      if (signal.aborted) return;
      await this.#failTranscribe(id, epoch, error, signal);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      if (!this.#hasOtherJob(job)) await this.#clearIntent(id, 'transcribe');
      await this.kick();
    }
  }

  async #runAnalyze(job, signal) {
    const id = job.id;
    const epoch = this.store.epoch(id);
    try {
      const started = await this.store.update(id, (d) => {
        if (signal.aborted) return false;
        d.processing = { state: 'analyzing', error: null };
        return d;
      }, { epoch });
      if (started === null || signal.aborted) return;

      const detail = await this.store.detail(id);
      if (detail === null || signal.aborted || this.store.epoch(id) !== epoch) return;

      const outcome = await analyzeRecord({
        llm: this.llm(),
        selection: readModelSelection(this.agentDefaultModel()),
        kind: detail.library.kind,
        library: detail.library,
        manifest: detail.manifest,
        transcript: detail.transcript,
        signal,
      });
      if (signal.aborted || this.store.epoch(id) !== epoch) return;

      const previewTags = detail.analysis && detail.analysis.result && Array.isArray(detail.analysis.result.tags)
        ? detail.analysis.result.tags
        : null;
      const kind = detail.library.kind;
      const revision = await this.store.nextRevision(id, 'analysis');
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      const doc = {
        schemaVersion: 1,
        id,
        revision,
        template: kind,
        createdAt: this.#nowIso(),
        provider: outcome.provider,
        model: outcome.model,
        result: outcome.result,
      };
      await this.store.writeDerived(id, 'analysis', doc);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;

      const suggestion = typeof outcome.result.titleSuggestion === 'string'
        ? outcome.result.titleSuggestion.trim()
        : '';
      const newTags = Array.isArray(outcome.result.tags) ? [...outcome.result.tags] : [];
      const updated = await this.store.update(id, (d) => {
        if (signal.aborted) return false;
        if (d.titleEdited === false && suggestion.length > 0) d.title = suggestion;
        if (previewTags === null) {
          if (d.tags.length === 0) d.tags = [...newTags];
        } else if (sameTags(d.tags, previewTags)) {
          d.tags = [...newTags];
        }
        d.current.analysis = revision;
        // A queued follow-up (kind change or explicit re-analyze) means this
        // record is still waiting for its next run, including across a stop.
        d.processing = this.#hasOtherJob(job)
          ? { state: 'queued', error: null }
          : { state: 'ready', error: null };
        return d;
      }, { epoch });
      if (updated === null) return;
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      if (!this.#hasOtherJob(job)) await this.#clearIntent(id, 'analyze');

      await this.#notifyChanged(id, epoch, signal);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      await this.kick();
    } catch (error) {
      if (signal.aborted) return;
      await this.#failAnalyze(id, epoch, error, signal);
      if (signal.aborted || this.store.epoch(id) !== epoch) return;
      if (!this.#hasOtherJob(job)) await this.#clearIntent(id, 'analyze');
      await this.kick();
    }
  }
}
