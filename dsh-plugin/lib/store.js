/**
 * RecordStore: the single writer for library/<id>/library.json.
 *
 * Per-id promise chains serialize every read-modify-write on one record.
 * Deletion bumps an in-process epoch, so a stale update (or a late queue task
 * that captured the old epoch) can never write back after a delete. Derived
 * documents are immutable revision files under derived/.
 */
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { assertAnalysis, assertLibrary, assertManifest, assertTranscript } from './contracts.js';
import { ShengjiError } from './errors.js';
import { listRecordIds, readJsonFile, recordPaths, writeJsonAtomic } from './vault.js';

const DERIVED_KINDS = new Set(['transcript', 'analysis']);
const DERIVED_PATTERNS = Object.freeze({
  transcript: /^transcript-(\d+)\.json$/,
  analysis: /^analysis-(\d+)\.json$/,
});

function checkKind(kind) {
  if (!DERIVED_KINDS.has(kind)) {
    throw new ShengjiError('INVALID_DERIVED_KIND', `unknown derived kind: ${String(kind)}`, 400);
  }
}

function isoFrom(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ShengjiError('INVALID_CONTRACT', 'now() did not return a valid time', 500);
  }
  return date.toISOString();
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

export class RecordStore {
  constructor(vaultPath, { now = () => new Date() } = {}) {
    this.vaultPath = vaultPath;
    this.now = now;
    /** @type {Map<string, number>} */
    this.epochs = new Map();
    /** @type {Map<string, Promise<void>>} promise chain per record id */
    this.locks = new Map();
    /** Per-record read issues from the most recent library scan. */
    this.issues = [];
  }

  #recordIssue(id, error) {
    const code = error && typeof error.code === 'string' && error.code.length > 0
      ? error.code
      : error instanceof SyntaxError ? 'LIBRARY_INVALID_JSON' : 'record_unreadable';
    const message = error && typeof error.message === 'string' && error.message.length > 0
      ? error.message
      : 'Record could not be read.';
    return { id, step: 'library', code, message };
  }

  /** Process-local epoch for a record. Starts at 0 and increments on delete. */
  epoch(id) {
    return this.epochs.get(id) ?? 0;
  }

  /** Valid record ids that currently have a library.json, ascending. */
  async listIds() {
    const ids = await listRecordIds(this.vaultPath);
    const out = [];
    const issues = [];
    for (const id of ids) {
      try {
        const paths = recordPaths(this.vaultPath, id);
        if (await exists(paths.libraryPath)) out.push(id);
      } catch (error) {
        issues.push(this.#recordIssue(id, error));
      }
    }
    this.issues = issues;
    return out;
  }

  /** Read one library.json, or null when it does not exist. */
  async read(id) {
    const paths = recordPaths(this.vaultPath, id);
    const doc = await readJsonFile(paths.libraryPath);
    if (doc === null) return null;
    return assertLibrary(doc);
  }

  /** All libraries, createdAt descending (id descending as tie-breaker). */
  async list() {
    const ids = await listRecordIds(this.vaultPath);
    const docs = [];
    const issues = [];
    for (const id of ids) {
      try {
        const doc = await this.read(id);
        if (doc !== null) docs.push(doc);
      } catch (error) {
        issues.push(this.#recordIssue(id, error));
      }
    }
    this.issues = issues;
    docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return docs;
  }

  /** Serialize fn behind the previous operation for this id. */
  #enqueue(id, fn) {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const result = previous.then(() => fn());
    const tail = result.then(() => {}, () => {});
    this.locks.set(id, tail);
    void tail.then(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return result;
  }

  /**
   * Read-modify-write one library.json under the per-id lock.
   * Returns null when the record is gone, the epoch no longer matches, or
   * mutate returns false. Never creates a library directory.
   */
  async update(id, mutate, { epoch } = {}) {
    recordPaths(this.vaultPath, id);
    if (typeof mutate !== 'function') throw new TypeError('update(id, mutate) requires a function');
    return this.#enqueue(id, async () => {
      if (epoch !== undefined && this.epoch(id) !== epoch) return null;
      const current = await this.read(id);
      if (current === null) return null;
      const draft = structuredClone(current);
      const result = await mutate(draft);
      if (result === false) return null;
      if (epoch !== undefined && this.epoch(id) !== epoch) return null;
      const next = result === undefined ? draft : result;
      if (next === null || typeof next !== 'object') {
        throw new ShengjiError('INVALID_CONTRACT', 'update mutate must return the next library object', 400);
      }
      if (next.id !== id) {
        throw new ShengjiError('INVALID_CONTRACT', 'update must not change library.id', 400);
      }
      assertLibrary(next);
      next.updatedAt = isoFrom(this.now());
      await writeJsonAtomic(recordPaths(this.vaultPath, id).libraryPath, next);
      return next;
    });
  }

  async #listRevisions(id, kind) {
    const paths = recordPaths(this.vaultPath, id);
    let entries;
    try {
      entries = await readdir(paths.derivedDir);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
      throw error;
    }
    const pattern = DERIVED_PATTERNS[kind];
    const revisions = new Set();
    for (const name of entries) {
      const match = pattern.exec(name);
      if (match) revisions.add(Number(match[1]));
    }
    return [...revisions].sort((a, b) => a - b);
  }

  /** Next revision number for a derived kind: max existing n + 1, else 1. */
  async nextRevision(id, kind) {
    checkKind(kind);
    const revisions = await this.#listRevisions(id, kind);
    return revisions.length === 0 ? 1 : revisions[revisions.length - 1] + 1;
  }

  /**
   * Validate and atomically write a new derived revision file. Existing
   * revision files are never overwritten. Returns doc.
   *
   * Runs under the per-id lock (the same lock delete uses), so a delete can
   * never race this write into recreating a deleted library/<id> directory.
   */
  async writeDerived(id, kind, doc) {
    checkKind(kind);
    if (kind === 'transcript') assertTranscript(doc);
    else assertAnalysis(doc);
    if (doc.id !== id) {
      throw new ShengjiError('INVALID_CONTRACT', 'derived doc id does not match the record id', 400);
    }
    recordPaths(this.vaultPath, id);
    return this.#enqueue(id, async () => {
      const paths = recordPaths(this.vaultPath, id);
      if (!(await exists(paths.dir))) {
        throw new ShengjiError('NOT_FOUND', `record not found: ${id}`, 404);
      }
      const file = join(paths.derivedDir, `${kind}-${doc.revision}.json`);
      if (await exists(file)) {
        throw new ShengjiError('DERIVED_EXISTS', `${kind} revision ${doc.revision} already exists`, 409);
      }
      await writeJsonAtomic(file, doc);
      return doc;
    });
  }

  async #readDerived(id, kind, revision) {
    checkKind(kind);
    let rev = revision;
    if (rev === undefined) {
      const library = await this.read(id);
      if (library === null) return null;
      rev = library.current[kind];
    }
    if (rev === null || rev === undefined) return null;
    if (!Number.isInteger(rev) || rev < 1) return null;
    const paths = recordPaths(this.vaultPath, id);
    const doc = await readJsonFile(join(paths.derivedDir, `${kind}-${rev}.json`));
    if (doc === null) return null;
    if (kind === 'transcript') assertTranscript(doc);
    else assertAnalysis(doc);
    return doc;
  }

  /** Current transcript (or an explicit revision) or null. */
  async readTranscript(id, revision) {
    return this.#readDerived(id, 'transcript', revision);
  }

  /** Current analysis (or an explicit revision) or null. */
  async readAnalysis(id, revision) {
    return this.#readDerived(id, 'analysis', revision);
  }

  /**
   * Record detail. Text inputs never report a transcript.
   * Returns null when the library.json does not exist.
   */
  async detail(id) {
    const paths = recordPaths(this.vaultPath, id);
    const library = await this.read(id);
    if (library === null) return null;
    const manifest = await readJsonFile(paths.manifestPath);
    if (manifest === null) {
      throw new ShengjiError('MANIFEST_MISSING', `manifest.json is missing: ${paths.manifestPath}`, 422);
    }
    assertManifest(manifest);
    const [transcriptRevisions, analysisRevisions] = await Promise.all([
      this.#listRevisions(id, 'transcript'),
      this.#listRevisions(id, 'analysis'),
    ]);
    const transcript = manifest.inputType === 'text' || library.current.transcript === null
      ? null
      : await this.readTranscript(id, library.current.transcript);
    const analysis = library.current.analysis === null
      ? null
      : await this.readAnalysis(id, library.current.analysis);
    return {
      library,
      manifest,
      transcript,
      analysis,
      revisions: { transcript: transcriptRevisions, analysis: analysisRevisions },
    };
  }

  /** Every detail in listIds() order. */
  async allDetails() {
    const ids = await this.listIds();
    const out = [];
    const issues = [...this.issues];
    for (const id of ids) {
      try {
        const value = await this.detail(id);
        if (value !== null) out.push(value);
      } catch (error) {
        issues.push(this.#recordIssue(id, error));
      }
    }
    this.issues = issues;
    return out;
  }

  /**
   * Delete a record: bump its epoch inside the id lock, then move the whole
   * library/<id> directory into .trash (with a -<ms> suffix on collision).
   * Returns false when the record directory does not exist.
   */
  async delete(id) {
    recordPaths(this.vaultPath, id);
    return this.#enqueue(id, async () => {
      this.epochs.set(id, this.epoch(id) + 1);
      const paths = recordPaths(this.vaultPath, id);
      if (!(await exists(paths.dir))) return false;
      const trashRoot = join(this.vaultPath, '.trash');
      await mkdir(trashRoot, { recursive: true, mode: 0o700 });
      let target = join(trashRoot, id);
      if (await exists(target)) {
        const ms = Date.now();
        target = join(trashRoot, `${id}-${ms}`);
        let suffix = 1;
        while (await exists(target)) {
          target = join(trashRoot, `${id}-${ms}-${suffix}`);
          suffix += 1;
        }
      }
      await rename(paths.dir, target);
      return true;
    });
  }
}
