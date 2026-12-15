/**
 * Intake reconcile: move validated inbox records into the DSH library exactly
 * once, repair the crash window between the source rename and the initial
 * library.json write, and create text notes through the same inbox boundary.
 */
import { lstat, mkdir, readFile, readdir, rename, rmdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertLibrary, assertManifest, newRecordId, RECORD_ID_RE } from './contracts.js';
import { ShengjiError } from './errors.js';
import { ensureDshLayout, recordPaths, writeJsonAtomic } from './vault.js';

const TEXT_MAX_LENGTH = 100000;

/**
 * Build the default local-time title for a record.
 * meeting audio -> 会议录音 · M月D日 HH:mm
 * idea audio    -> 灵感 · M月D日 HH:mm
 * text input    -> 文字便签 · M月D日 HH:mm
 */
export function initialTitle(manifest) {
  const created = new Date(manifest.createdAt);
  if (Number.isNaN(created.getTime())) {
    throw new ShengjiError('INVALID_CONTRACT', 'manifest.createdAt must be a parseable timestamp', 400);
  }
  let prefix;
  if (manifest.inputType === 'text') prefix = '文字便签';
  else if (manifest.kindIntent === 'meeting') prefix = '会议录音';
  else if (manifest.kindIntent === 'idea') prefix = '灵感';
  else throw new ShengjiError('INVALID_CONTRACT', 'manifest.kindIntent must be meeting or idea', 400);
  const hours = String(created.getHours()).padStart(2, '0');
  const minutes = String(created.getMinutes()).padStart(2, '0');
  return `${prefix} · ${created.getMonth() + 1}月${created.getDate()}日 ${hours}:${minutes}`;
}

/** Build the frozen v1 library.json skeleton for a freshly ingested record. */
export function makeInitialLibrary(manifest, nowIso) {
  return {
    schemaVersion: 1,
    id: manifest.id,
    title: initialTitle(manifest),
    titleEdited: false,
    kind: manifest.kindIntent,
    tags: [],
    userText: manifest.text,
    createdAt: manifest.createdAt,
    updatedAt: nowIso,
    processing: { state: 'queued', error: null },
    current: { transcript: null, analysis: null },
  };
}

function describeError(error) {
  const code = error && typeof error.code === 'string' ? error.code : 'INTAKE_FAILED';
  const message = error && typeof error.message === 'string' ? error.message : String(error);
  return { code, message };
}

function isoFromNow(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ShengjiError('INTAKE_FAILED', 'now() did not return a valid time', 500);
  }
  return date.toISOString();
}

async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

async function listRecordDirNames(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && RECORD_ID_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

async function readManifestForId(manifestPath, id) {
  let text;
  try {
    text = await readFile(manifestPath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new ShengjiError('MANIFEST_MISSING', `manifest.json is missing: ${manifestPath}`, 422);
    }
    throw error;
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new ShengjiError('MANIFEST_INVALID_JSON', `manifest.json is not valid JSON: ${error.message}`, 422);
  }
  assertManifest(manifest);
  if (manifest.id !== id) {
    throw new ShengjiError('INVALID_CONTRACT',
      `manifest.id ${JSON.stringify(manifest.id)} does not match record directory ${id}`, 400);
  }
  return manifest;
}

/**
 * Reconcile the existing vault's inbox and library exactly once.
 * @returns {Promise<{ingested: string[], repaired: string[], skipped: {path: string, code: string}[], issues: {code: string, message: string, path: string}[]}>}
 */
export async function reconcileVault(vaultPath, { now = () => new Date() } = {}) {
  const root = resolve(vaultPath);
  const report = { ingested: [], repaired: [], skipped: [], issues: [] };
  const libraryRoot = join(root, 'library');
  const inboxRoot = join(root, 'inbox');
  const ids = [...new Set([
    ...(await listRecordDirNames(libraryRoot)),
    ...(await listRecordDirNames(inboxRoot)),
  ])].sort();

  for (const id of ids) {
    const paths = recordPaths(root, id);
    const inboxDir = join(inboxRoot, id);
    const inboxManifestPath = join(inboxDir, 'manifest.json');
    try {
      let libraryPresent = await pathExists(paths.dir);
      if (libraryPresent) {
        if (!(await isDirectory(paths.dir))) {
          report.issues.push({ code: 'LIBRARY_INCOMPLETE', message: `library/${id} is not a directory; left untouched`, path: paths.dir });
        } else {
          const entries = await readdir(paths.dir);
          if (entries.length === 0) {
            await rmdir(paths.dir);
            libraryPresent = false;
          }
        }
      }

      if (libraryPresent) {
        if (await pathExists(paths.libraryPath)) {
          // Already initialized: never rewrite library.json (or updatedAt).
        } else if (await isDirectory(paths.sourceDir)) {
          try {
            const manifest = await readManifestForId(paths.manifestPath, id);
            const library = assertLibrary(makeInitialLibrary(manifest, isoFromNow(now)));
            await writeJsonAtomic(paths.libraryPath, library);
            report.repaired.push(id);
          } catch (error) {
            const { code, message } = describeError(error);
            report.issues.push({ code, message, path: paths.manifestPath });
            report.skipped.push({ path: paths.manifestPath, code });
          }
        } else {
          report.issues.push({
            code: 'LIBRARY_INCOMPLETE',
            message: `library/${id} has neither library.json nor source/; left untouched`,
            path: paths.dir,
          });
        }
      }

      if (await isDirectory(inboxDir)) {
        if (await pathExists(paths.dir)) {
          report.skipped.push({ path: inboxDir, code: 'duplicate-inbox' });
          continue;
        }
        let manifest;
        try {
          manifest = await readManifestForId(inboxManifestPath, id);
        } catch (error) {
          const { code, message } = describeError(error);
          report.issues.push({ code, message, path: inboxManifestPath });
          report.skipped.push({ path: inboxManifestPath, code });
          continue;
        }
        const library = assertLibrary(makeInitialLibrary(manifest, isoFromNow(now)));
        await mkdir(paths.dir, { recursive: true, mode: 0o700 });
        await rename(inboxDir, paths.sourceDir);
        await writeJsonAtomic(paths.libraryPath, library);
        report.ingested.push(id);
      }
    } catch (error) {
      const { code, message } = describeError(error);
      report.issues.push({ code, message, path: paths.dir });
    }
  }

  return report;
}

/**
 * Create a text note in .tmp and atomically hand it over to the inbox. Does
 * not write to library/; a later reconcile performs that handoff.
 */
export async function createTextNote(vaultPath, text, { now = () => new Date(), randomBytes } = {}) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new ShengjiError('invalid_text', 'text must be a non-empty string', 400);
  }
  if (text.length > TEXT_MAX_LENGTH) {
    throw new ShengjiError('invalid_text', `text must be at most ${TEXT_MAX_LENGTH} characters`, 400);
  }
  const value = now();
  const created = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(created.getTime())) {
    throw new ShengjiError('invalid_text', 'now() did not return a valid time', 400);
  }
  const id = newRecordId(created.getTime(), randomBytes);
  const manifest = {
    schemaVersion: 1,
    id,
    kindIntent: 'idea',
    inputType: 'text',
    createdAt: created.toISOString(),
    endedAt: null,
    text,
    recovered: false,
    audio: null,
    markers: [],
    capture: null,
  };
  assertManifest(manifest);
  const root = resolve(vaultPath);
  await ensureDshLayout(root);
  const tmpDir = join(root, '.tmp', id);
  await writeJsonAtomic(join(tmpDir, 'manifest.json'), manifest);
  await rename(tmpDir, join(root, 'inbox', id));
  return { id, manifest };
}
