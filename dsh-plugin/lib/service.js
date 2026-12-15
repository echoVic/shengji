/**
 * ShengjiService: minimal Host service wiring vault inspection, inbox
 * reconciliation, the record store and the processing queue. Later tasks add
 * the search index and HTTP/tools methods on top of this.
 */
import { watch as fsWatch } from 'node:fs';
import { join } from 'node:path';
import { RecordStore } from './store.js';
import { ProcessingQueue } from './queue.js';
import { reconcileVault } from './intake.js';
import { readSettings as readSettingsFromDisk } from './settings.js';
import { defaultVaultPath, ensureDshLayout, inspectVault } from './vault.js';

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

    this.store = new RecordStore(vaultPath, { now });
    this.queue = new ProcessingQueue({
      store: this.store,
      vaultPath,
      speechToText,
      llm,
      agentDefaultModel,
      now,
      readSettings: () => readSettingsFromDisk(vaultPath),
      onChanged: async (id) => this.onChanged(id),
      logger,
    });
  }

  /** Always read settings from disk (never cached). */
  readSettings() {
    return readSettingsFromDisk(this.vaultPath);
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

  /** Single-flight reconcile of the inbox/library; also kicks the queue. */
  reconcileNow() {
    if (this.#flight) return this.#flight;
    const flight = (async () => {
      try {
        const report = await this.#reconcileCore();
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

  /** Clear timers, close the watcher and stop the queue (abort active work). */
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
    this.#startPromise = null;
  }
}
