/**
 * ShengjiService: minimal Host service wiring vault inspection, inbox
 * reconciliation, the record store, the processing queue and the rebuildable
 * SQLite search index. Later tasks add HTTP/tools methods on top of this.
 */
import { watch as fsWatch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { RecordStore } from './store.js';
import { ProcessingQueue } from './queue.js';
import { reconcileVault, createTextNote as createTextNoteFile } from './intake.js';
import { readSettings as readSettingsFromDisk, writeSettings } from './settings.js';
import { SearchIndex, STATUS_GROUPS } from './search.js';
import { defaultVaultPath, ensureDshLayout, inspectVault, diskUsageBytes, recordPaths } from './vault.js';
import { pickSpeechProvider } from './speech.js';
import { readModelSelection } from './analysis.js';
import { ShengjiError } from './errors.js';

function messageOf(error, fallback) {
  if (error && typeof error.message === 'string' && error.message.trim().length > 0) return error.message;
  return fallback;
}

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function clampLimit(value, fallback = 50, min = 1, max = 200) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function clampOffset(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

/** State to restore when a record failed only because the index failed. */
function recoveredState(library, manifest) {
  const current = library.current || {};
  if (current.analysis !== null && current.analysis !== undefined) return 'ready';
  if (current.transcript !== null && current.transcript !== undefined) return 'transcribed';
  if (manifest && manifest.inputType === 'text') return 'transcribed';
  return 'queued';
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function notFound(id) {
  return new ShengjiError('not_found', 'Record not found: ' + String(id), 404);
}

export class ShengjiService {
  #startPromise = null;
  #flight = null;

  constructor({
    vaultPath = defaultVaultPath(),
    now = () => new Date(),
    speechToText = () => undefined,
    llm = () => undefined,
    agentDefaultModel = () => undefined,
    logger,
    watch = true,
    debounceMs = 200,
    reconcileIntervalMs = 30000,
    onChanged = async () => {},
  } = {}) {
    this.vaultPath = vaultPath;
    this.now = now;
    this.logger = logger;
    this.speechToText = speechToText;
    this.llm = llm;
    this.agentDefaultModel = agentDefaultModel;
    this.watch = watch;
    this.debounceMs = debounceMs;
    this.reconcileIntervalMs = reconcileIntervalMs;
    this.onChanged = onChanged;
    this.vaultIssue = null;
    this.report = null;
    this.watcher = null;
    this.interval = null;
    this.debounceTimer = null;
    this.indexIssue = null;

    this.store = new RecordStore(vaultPath, { now });
    this.index = new SearchIndex(vaultPath);
    this.queue = new ProcessingQueue({
      store: this.store,
      vaultPath,
      speechToText,
      llm,
      agentDefaultModel,
      now,
      readSettings: () => readSettingsFromDisk(vaultPath),
      onChanged: async (id) => {
        await this.refreshIndex(id);
        await this.onChanged(id);
      },
      logger,
    });
  }

  /** Always read settings from disk (never cached). */
  readSettings() {
    return readSettingsFromDisk(this.vaultPath);
  }

  #nowIso() {
    const value = this.now();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new ShengjiError('INVALID_CONTRACT', 'now() did not return a valid time', 500);
    }
    return date.toISOString();
  }

  /** Resolve one record detail or throw not_found (also for malformed ids). */
  async #requireDetail(id) {
    let detail = null;
    try {
      detail = await this.store.detail(id);
    } catch (error) {
      if (error && error.code === 'INVALID_RECORD_ID') throw notFound(id);
      throw error;
    }
    if (detail === null) throw notFound(id);
    return detail;
  }

  /** Build the acceptance signal passed to queue.requestAnalyze / requestTranscribe. */
  #queueAcceptance() {
    let resolveAccepted = null;
    const accepted = new Promise((resolve) => { resolveAccepted = resolve; });
    return { accepted, onAccepted: () => { if (resolveAccepted) resolveAccepted(); } };
  }

  /**
   * Wait until the queue actually accepted the submission. The real queue
   * fires options.onAccepted once the job is enqueued, so a busy queue no
   * longer ends this wait early. Without an acceptance signal (test doubles)
   * we wait for the submission promise to settle. Either path propagates a
   * rejection; a failed submission is never converted into success.
   */
  async #waitForQueueAccept(pending, accepted) {
    if (!pending || typeof pending.then !== 'function') return;
    if (!accepted || typeof accepted.then !== 'function') {
      await pending;
      return;
    }
    const settled = pending.then(() => 'settled');
    settled.catch(() => {}); // accepted may win first; keep a late failure handled
    await Promise.race([accepted.then(() => 'accepted'), settled]);
  }

  /**
   * Re-read one record and update its index rows. Index failures are
   * recorded as a failed/index_failed processing error (current revisions are
   * left untouched) and surfaced through this.indexIssue.
   */
  async refreshIndex(id) {
    try {
      const detail = await this.store.detail(id);
      if (detail === null) {
        this.index.remove(id);
        return true;
      }
      this.index.upsert(detail);
      return true;
    } catch (error) {
      const message = messageOf(error, 'Search index update failed.');
      this.indexIssue = { step: 'index', code: 'index_failed', message, id };
      this.#logIssue({ id, step: 'index', code: 'index_failed' });
      try {
        await this.store.update(id, (draft) => {
          draft.processing = {
            state: 'failed',
            error: { step: 'index', code: 'index_failed', message },
          };
          return draft;
        });
      } catch (writeError) {
        this.#logIssue({ id, step: 'index', code: 'index_failed_write' });
      }
      return false;
    }
  }

  /**
   * Collect details for the index. store.allDetails() is the normal path; if
   * one unreadable record makes it throw, skip only that record and report
   * an issue instead of losing the whole index.
   */
  async #collectDetailsForIndex() {
    try {
      return { details: await this.store.allDetails(), issues: [] };
    } catch {
      const ids = await this.store.listIds();
      const details = [];
      const issues = [];
      for (const id of ids) {
        try {
          const detail = await this.store.detail(id);
          if (detail !== null) details.push(detail);
        } catch (error) {
          issues.push({
            step: 'index',
            code: 'record_unreadable',
            id,
            message: messageOf(error, 'Record could not be read for indexing.'),
          });
        }
      }
      return { details, issues };
    }
  }

  /**
   * Drop details whose record no longer exists. The store snapshot is taken
   * across awaits, so a delete that landed meanwhile must not be written
   * back into the index by this rebuild.
   */
  async #liveDetails(details) {
    try {
      const liveIds = new Set(await this.store.listIds());
      return details.filter((detail) => liveIds.has(detail.library.id));
    } catch {
      return details;
    }
  }

  async #reloadIndex({ restore = false } = {}) {
    try {
      const { details: snapshot, issues } = await this.#collectDetailsForIndex();
      let details = await this.#liveDetails(snapshot);
      const count = this.index.rebuild(details);
      let restoredAny = false;
      if (restore) {
        for (const detail of details) {
          const error = detail.library.processing && detail.library.processing.error;
          if (!error || error.step !== 'index') continue;
          const id = detail.library.id;
          const updated = await this.store.update(id, (draft) => {
            const currentError = draft.processing && draft.processing.error;
            if (!currentError || currentError.step !== 'index') return false;
            draft.processing = { state: recoveredState(draft, detail.manifest), error: null };
            return draft;
          });
          if (updated !== null) {
            detail.library = updated;
            restoredAny = true;
          }
        }
        if (restoredAny) {
          details = await this.#liveDetails(details);
          this.index.rebuild(details);
        }
      }
      this.indexIssue = issues.length > 0 ? issues[0] : null;
      return count;
    } catch (error) {
      this.indexIssue = {
        step: 'index',
        code: 'index_failed',
        message: messageOf(error, 'Search index rebuild failed.'),
      };
      this.#logIssue({ step: 'index', code: 'index_failed' });
      throw error;
    }
  }

  /**
   * List/search via the SQLite index. Accepts HTTP/UI parameter names:
   * q, kind, type, status, tag, fromMs, toMs, limit (1..200, default 50),
   * offset (>= 0). Returns {total, items}.
   */
  async list(params = {}) {
    await this.start();
    if (this.vaultIssue === 'vault_missing') return { total: 0, items: [] };
    const p = params && typeof params === 'object' ? params : {};
    const q = typeof p.q === 'string' ? p.q : p.q === undefined || p.q === null ? '' : String(p.q);
    const kind = typeof p.kind === 'string' && p.kind.length > 0 ? p.kind : null;
    const inputType = p.type === 'audio' || p.type === 'text' ? p.type : null;
    let states = null;
    if (typeof p.status === 'string' && p.status !== 'all'
      && Object.prototype.hasOwnProperty.call(STATUS_GROUPS, p.status)) {
      states = [...STATUS_GROUPS[p.status]];
    }
    const tag = typeof p.tag === 'string' && p.tag.length > 0 ? p.tag : null;
    const fromMs = toNumberOrNull(p.fromMs);
    const toMs = toNumberOrNull(p.toMs);
    const limit = clampLimit(p.limit, 50, 1, 200);
    const offset = clampOffset(p.offset, 0);
    return this.index.query({
      query: q,
      kind,
      inputType,
      states,
      tag,
      fromMs,
      toMs,
      limit,
      offset,
    });
  }

  /**
   * Rebuild the index from library/ + derived/, restore records whose only
   * failure was an index failure, and kick the queue. Returns {count}.
   */
  async rebuildIndex() {
    await this.start();
    if (this.vaultIssue === 'vault_missing') return { count: 0 };
    const count = await this.#reloadIndex({ restore: true });
    await this.queue.kick();
    return { count };
  }

  /** Full status payload for GET action=status. */
  async status() {
    await this.start();
    const info = await inspectVault(this.vaultPath);
    let usage = { bytes: 0, files: 0 };
    if (info.exists) {
      try { usage = await diskUsageBytes(this.vaultPath); } catch { usage = { bytes: 0, files: 0 }; }
    }
    const settings = await this.readSettings();
    let snapshot = null;
    try {
      const speech = this.speechToText();
      if (speech && typeof speech.snapshot === 'function') snapshot = await speech.snapshot();
    } catch { snapshot = null; }
    const providers = [];
    if (snapshot && Array.isArray(snapshot.providers)) {
      for (const provider of snapshot.providers) {
        if (!isPlainObject(provider) || typeof provider.id !== 'string') continue;
        const phase = provider.preparation && typeof provider.preparation.phase === 'string'
          ? provider.preparation.phase : 'ready';
        providers.push({
          id: provider.id,
          name: typeof provider.name === 'string' ? provider.name : provider.id,
          location: provider.location,
          phase,
        });
      }
    }
    const picked = pickSpeechProvider(
      snapshot && Array.isArray(snapshot.providers) ? snapshot : { providers: [] },
      settings.speechProvider,
    );
    const speechView = {
      selected: settings.speechProvider,
      ready: picked.ok === true,
      provider: picked.ok ? picked.provider : null,
      providers,
    };
    let selection = null;
    try { selection = readModelSelection(this.agentDefaultModel()); } catch { selection = null; }
    const model = selection && typeof selection.provider === 'string' && typeof selection.model === 'string'
      ? { provider: selection.provider, model: selection.model }
      : null;
    const counts = { total: 0, todo: 0, working: 0, ready: 0, attention: 0 };
    try {
      const libs = await this.store.list();
      counts.total = libs.length;
      for (const lib of libs) {
        const state = lib.processing && lib.processing.state;
        for (const group of ['todo', 'working', 'ready', 'attention']) {
          if (STATUS_GROUPS[group].includes(state)) counts[group] += 1;
        }
      }
    } catch { /* counts stay at zero when the library cannot be read */ }
    const issues = [];
    if (this.report && Array.isArray(this.report.issues)) {
      for (const issue of this.report.issues) {
        // Library scan issues are read fresh below (store.list() just ran).
        if (issue && issue.step === 'library') continue;
        issues.push(issue);
      }
    }
    for (const issue of this.store.issues ?? []) issues.push(issue);
    if (this.vaultIssue) issues.push({ code: String(this.vaultIssue), message: 'Vault not found: ' + this.vaultPath });
    if (this.indexIssue) issues.push(this.indexIssue);
    return {
      vault: {
        path: info.path,
        exists: info.exists === true,
        writable: info.writable === true,
        bytes: Number.isFinite(usage.bytes) ? usage.bytes : 0,
        fileCount: Number.isFinite(usage.files) ? usage.files : 0,
      },
      settings,
      speech: speechView,
      model,
      counts,
      issues: issues.slice(0, 20),
    };
  }

  /** Full detail for one record or not_found. */
  async detail(id) {
    await this.start();
    return this.#requireDetail(id);
  }

  /** Create a text note through the inbox, reconcile and kick; visible on return. */
  async createTextNote(text) {
    await this.start();
    const created = await createTextNoteFile(this.vaultPath, text, { now: this.now });
    await this.reconcileNow();
    await this.queue.kick();
    return { id: created.id };
  }

  /** Update only user-editable metadata (title/tags/userText) and reindex. */
  async updateMeta(id, patch) {
    await this.start();
    if (!isPlainObject(patch)) {
      throw new ShengjiError('invalid_meta', 'updateMeta expects an object patch.', 400);
    }
    for (const key of Object.keys(patch)) {
      if (key !== 'title' && key !== 'tags' && key !== 'userText') {
        throw new ShengjiError('invalid_meta', 'Field is not editable: ' + key, 400);
      }
    }
    let title;
    if (hasOwn(patch, 'title')) {
      if (typeof patch.title !== 'string') throw new ShengjiError('invalid_meta', 'title must be a string.', 400);
      const trimmed = patch.title.trim();
      if (trimmed.length < 1 || trimmed.length > 120) {
        throw new ShengjiError('invalid_meta', 'title must be 1-120 characters after trimming.', 400);
      }
      title = trimmed;
    }
    let tags;
    if (hasOwn(patch, 'tags')) {
      if (!Array.isArray(patch.tags)) throw new ShengjiError('invalid_meta', 'tags must be an array of strings.', 400);
      const cleaned = [];
      const seen = new Set();
      for (const raw of patch.tags) {
        if (typeof raw !== 'string') throw new ShengjiError('invalid_meta', 'tags must be an array of strings.', 400);
        const tag = raw.trim();
        if (tag.length < 1 || tag.length > 40) {
          throw new ShengjiError('invalid_meta', 'each tag must be 1-40 characters after trimming.', 400);
        }
        if (seen.has(tag)) continue;
        seen.add(tag);
        cleaned.push(tag);
      }
      if (cleaned.length > 20) throw new ShengjiError('invalid_meta', 'tags must contain at most 20 unique entries.', 400);
      tags = cleaned;
    }
    let userText;
    if (hasOwn(patch, 'userText')) {
      if (typeof patch.userText !== 'string' || patch.userText.length > 100000) {
        throw new ShengjiError('invalid_meta', 'userText must be a string of at most 100000 characters.', 400);
      }
      userText = patch.userText;
    }
    const updated = await this.store.update(id, (draft) => {
      if (title !== undefined) { draft.title = title; draft.titleEdited = true; }
      if (tags !== undefined) draft.tags = tags;
      if (userText !== undefined) draft.userText = userText;
      return draft;
    });
    if (updated === null) throw notFound(id);
    await this.refreshIndex(id);
    return this.#requireDetail(id);
  }

  /** Change the template kind and, when content exists, queue a new analysis. */
  async setKind(id, kind, { consent } = {}) {
    await this.start();
    if (kind !== 'meeting' && kind !== 'idea') {
      throw new ShengjiError('invalid_kind', 'kind must be meeting or idea.', 400);
    }
    const detail = await this.#requireDetail(id);
    if (detail.library.kind === kind) return { queued: false };
    const hasContent = detail.manifest.inputType === 'text' || detail.transcript !== null;
    if (hasContent) {
      const settings = await this.readSettings();
      if (settings.analysisConsentAt === null) {
        if (consent !== true) {
          throw new ShengjiError('consent_required', 'Explicit consent is required before analysis.', 409);
        }
        await writeSettings(this.vaultPath, { ...settings, analysisConsentAt: this.#nowIso() });
      }
    }
    const updated = await this.store.update(id, (draft) => { draft.kind = kind; return draft; });
    if (updated === null) throw notFound(id);
    await this.refreshIndex(id);
    if (hasContent) {
      const acceptance = this.#queueAcceptance();
      const pending = this.queue.requestAnalyze(id, { onAccepted: acceptance.onAccepted });
      await this.#waitForQueueAccept(pending, acceptance.accepted);
      return { queued: true };
    }
    return { queued: false };
  }

  /** Request analysis (with consent) after checking that content exists. */
  async requestAnalyze(id, { consent } = {}) {
    await this.start();
    const detail = await this.#requireDetail(id);
    if (detail.manifest.inputType === 'audio' && detail.transcript === null) {
      throw new ShengjiError('transcript_missing', 'This audio record has no transcript to analyze yet.', 409);
    }
    const settings = await this.readSettings();
    if (settings.analysisConsentAt === null) {
      if (consent !== true) {
        throw new ShengjiError('consent_required', 'Explicit consent is required before analysis.', 409);
      }
      await writeSettings(this.vaultPath, { ...settings, analysisConsentAt: this.#nowIso() });
    }
    const acceptance = this.#queueAcceptance();
    const pending = this.queue.requestAnalyze(id, { onAccepted: acceptance.onAccepted });
    await this.#waitForQueueAccept(pending, acceptance.accepted);
    return { queued: true };
  }

  /** Request re-transcription without changing the speech provider setting. */
  async requestRetranscribe(id) {
    await this.start();
    const detail = await this.#requireDetail(id);
    if (detail.manifest.inputType !== 'audio') {
      throw new ShengjiError('not_audio', 'Only audio records can be re-transcribed.', 400);
    }
    const acceptance = this.#queueAcceptance();
    const pending = this.queue.requestTranscribe(id, { onAccepted: acceptance.onAccepted });
    await this.#waitForQueueAccept(pending, acceptance.accepted);
    return { queued: true };
  }

  /** Cancel queue work, delete the record (epoch bump, move to .trash) then drop the index row. */
  async deleteRecord(id, { confirm } = {}) {
    await this.start();
    if (confirm !== true) {
      throw new ShengjiError('confirmation_required', 'Deletion requires confirm:true.', 400);
    }
    try { recordPaths(this.vaultPath, id); } catch (error) {
      if (error && error.code === 'INVALID_RECORD_ID') throw notFound(id);
      throw error;
    }
    await this.queue.cancel(id);
    const deleted = await this.store.delete(id);
    if (!deleted) throw notFound(id);
    this.index.remove(id);
    return { deleted: true };
  }

  /** Patch settings; enabling autoAnalyze without prior consent requires analysisConsent:true. */
  async updateSettings(patch) {
    await this.start();
    if (!isPlainObject(patch)) {
      throw new ShengjiError('invalid_settings', 'updateSettings expects an object patch.', 400);
    }
    for (const key of Object.keys(patch)) {
      if (key !== 'speechProvider' && key !== 'autoAnalyze' && key !== 'analysisConsent') {
        throw new ShengjiError('invalid_settings', 'Unknown setting: ' + key, 400);
      }
    }
    const next = { ...(await this.readSettings()) };
    if (hasOwn(patch, 'speechProvider')) {
      if (patch.speechProvider !== 'local' && patch.speechProvider !== 'cloud') {
        throw new ShengjiError('invalid_settings', 'speechProvider must be local or cloud.', 400);
      }
      next.speechProvider = patch.speechProvider;
    }
    if (hasOwn(patch, 'autoAnalyze')) {
      if (typeof patch.autoAnalyze !== 'boolean') {
        throw new ShengjiError('invalid_settings', 'autoAnalyze must be a boolean.', 400);
      }
      next.autoAnalyze = patch.autoAnalyze;
    }
    if (hasOwn(patch, 'analysisConsent')) {
      if (typeof patch.analysisConsent !== 'boolean') {
        throw new ShengjiError('invalid_settings', 'analysisConsent must be a boolean.', 400);
      }
      if (patch.analysisConsent === true && next.analysisConsentAt === null) {
        next.analysisConsentAt = this.#nowIso();
      }
    }
    if (next.autoAnalyze === true && next.analysisConsentAt === null) {
      throw new ShengjiError('consent_required', 'Enabling autoAnalyze requires explicit analysis consent.', 409);
    }
    const settings = await writeSettings(this.vaultPath, next);
    await this.queue.kick();
    return settings;
  }

  /** Read one manifest-listed WAV chunk (never a caller-supplied path). */
  async audioChunk(id, index) {
    await this.start();
    const detail = await this.#requireDetail(id);
    const manifest = detail.manifest;
    if (manifest.inputType !== 'audio' || !manifest.audio || !Array.isArray(manifest.audio.chunks)) {
      throw new ShengjiError('not_found', 'No audio is available for this record.', 404);
    }
    const numeric = typeof index === 'number'
      ? index
      : (typeof index === 'string' && index.trim() !== '' ? Number(index) : NaN);
    if (!Number.isInteger(numeric)) throw new ShengjiError('not_found', 'Audio chunk not found.', 404);
    const chunk = manifest.audio.chunks.find((candidate) => candidate.index === numeric);
    if (!chunk) throw new ShengjiError('not_found', 'Audio chunk not found.', 404);
    const paths = recordPaths(this.vaultPath, id);
    const root = resolve(paths.sourceDir);
    const file = resolve(root, chunk.file);
    if (file !== root && !file.startsWith(root + sep)) {
      throw new ShengjiError('not_found', 'Audio chunk not found.', 404);
    }
    try {
      return await readFile(file);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        throw new ShengjiError('not_found', 'Audio chunk not found.', 404);
      }
      throw error;
    }
  }

  /**
   * Inspect the vault and begin processing. A missing vault is reported as
   * this.vaultIssue = 'vault_missing' and never created; the promise resolves.
   */
  start() {
    if (this.#startPromise) return this.#startPromise;
    const run = this.#doStart().then(
      (value) => {
        if (this.vaultIssue === 'vault_missing') this.#startPromise = null;
        return value;
      },
      (error) => {
        this.#startPromise = null;
        throw error;
      },
    );
    this.#startPromise = run;
    return run;
  }

  async #doStart() {
    const info = await inspectVault(this.vaultPath);
    if (!info.exists) {
      this.vaultIssue = 'vault_missing';
      return;
    }
    this.vaultIssue = null;
    await ensureDshLayout(this.vaultPath);
    this.report = await this.#reconcileCore();
    await this.queue.start();
    try {
      await this.#reloadIndex({ restore: true });
    } catch {
      // #reloadIndex recorded this.indexIssue; a broken index never blocks start.
    }
    await this.queue.kick();
    if (this.watch) this.#installWatcher();
    await this.reconcileNow();
    if (this.reconcileIntervalMs > 0 && this.interval === null) {
      this.interval = setInterval(() => {
        this.reconcileNow().catch(() => {});
      }, this.reconcileIntervalMs);
      if (typeof this.interval.unref === 'function') this.interval.unref();
    }
  }

  #installWatcher() {
    if (this.watcher) return;
    try {
      const watcher = fsWatch(join(this.vaultPath, 'inbox'), { persistent: false }, () => {
        this.#scheduleReconcile();
      });
      watcher.on('error', () => {
        this.#logIssue({ step: 'watcher', code: 'watch_error' });
      });
      this.watcher = watcher;
    } catch {
      this.#logIssue({ step: 'watcher', code: 'watch_error' });
    }
  }

  #scheduleReconcile() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.reconcileNow().catch(() => {});
    }, this.debounceMs);
    if (typeof this.debounceTimer.unref === 'function') this.debounceTimer.unref();
  }

  async #reconcileCore() {
    const report = await reconcileVault(this.vaultPath, { now: this.now });
    this.report = this.#reportWithLibraryIssues(report);
    return this.report;
  }

  /** Reconcile report with the latest per-record library read issues. */
  #reportWithLibraryIssues(report) {
    const base = report && typeof report === 'object' ? report : {};
    const existing = Array.isArray(base.issues) ? base.issues : [];
    const issues = existing.filter((issue) => !issue || issue.step !== 'library');
    for (const issue of this.store.issues ?? []) issues.push(issue);
    return { ...base, issues };
  }

  /** Single-flight reconcile of the inbox/library; also refreshes the index and kicks the queue. */
  reconcileNow() {
    if (this.#flight) return this.#flight;
    const flight = (async () => {
      try {
        const report = await this.#reconcileCore();
        try {
          await this.#reloadIndex();
        } catch {
          // #reloadIndex already recorded the index issue; reconcile still succeeds.
        }
        await this.queue.kick();
        this.report = this.#reportWithLibraryIssues(report);
        return this.report;
      } finally {
        this.#flight = null;
      }
    })();
    this.#flight = flight;
    flight.catch(() => {});
    return flight;
  }

  #logIssue(meta) {
    const logger = this.logger;
    if (!logger) return;
    try {
      if (typeof logger.warn === 'function') logger.warn('shengji: service issue', meta);
      else if (typeof logger.info === 'function') logger.info('shengji: service issue', meta);
    } catch {}
  }

  /** Clear timers, close the watcher and index, and stop the queue (abort active work). */
  async stop() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.watcher) {
      try { this.watcher.close(); } catch {}
      this.watcher = null;
    }
    if (this.#flight) {
      try { await this.#flight; } catch {}
    }
    await this.queue.stop();
    try { this.index.close(); } catch {}
    this.#startPromise = null;
  }
}
