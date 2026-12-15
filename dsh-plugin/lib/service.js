/**
 * ShengjiService: minimal Host service wiring vault inspection, inbox
 * reconciliation, the record store, the processing queue and the rebuildable
 * SQLite search index. Later tasks add HTTP/tools methods on top of this.
 */
import { watch as fsWatch } from 'node:fs';
import { join } from 'node:path';
import { RecordStore } from './store.js';
import { ProcessingQueue } from './queue.js';
import { reconcileVault } from './intake.js';
import { readSettings as readSettingsFromDisk } from './settings.js';
import { SearchIndex, STATUS_GROUPS } from './search.js';
import { defaultVaultPath, ensureDshLayout, inspectVault } from './vault.js';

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
    if (this.vaultIssue === 'vault_missing') return { count: 0 };
    const count = await this.#reloadIndex({ restore: true });
    await this.queue.kick();
    return { count };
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
      await this.rebuildIndex();
    } catch {
      // rebuildIndex recorded this.indexIssue; a broken index never blocks start.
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
    this.report = report;
    return report;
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
        return report;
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
