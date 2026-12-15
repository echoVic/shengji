import { constants as fsConstants } from 'node:fs';
import { access, chmod, lstat, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ShengjiError } from './errors.js';
import { RECORD_ID_RE } from './contracts.js';

export const DSH_LAYOUT_DIRS = Object.freeze(['library', 'index', '.state', '.tmp', '.trash', 'inbox']);

export function defaultVaultPath(home = os.homedir()) {
  return resolve(home, 'Library', 'Application Support', 'Shengji', 'Vault');
}

function vaultMissing(path) {
  return new ShengjiError('VAULT_MISSING', `Vault not found: ${path}`, 503);
}

export async function inspectVault(vaultPath) {
  const path = resolve(vaultPath);
  try {
    const info = await stat(path);
    if (!info.isDirectory()) return { path, exists: false, writable: false };
    let writable = false;
    try {
      await access(path, fsConstants.W_OK | fsConstants.X_OK);
      writable = true;
    } catch {}
    return { path, exists: true, writable };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { path, exists: false, writable: false };
    throw error;
  }
}

export async function ensureDshLayout(vaultPath) {
  const root = resolve(vaultPath);
  let info;
  try {
    info = await stat(root);
  } catch (error) {
    if (error && error.code === 'ENOENT') throw vaultMissing(root);
    throw error;
  }
  if (!info.isDirectory()) throw vaultMissing(root);
  await chmod(root, 0o700);
  for (const name of DSH_LAYOUT_DIRS) {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
}

export async function writeJsonAtomic(file, value) {
  const target = resolve(file);
  const dir = dirname(target);
  const text = JSON.stringify(value, null, 2);
  if (typeof text !== 'string') throw new TypeError('writeJsonAtomic: value is not JSON serializable');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let handle = null;
  try {
    handle = await open(tmp, 'wx', 0o600);
    await handle.chmod(0o600);
    await handle.writeFile(text + '\n', 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(tmp, 0o600);
    await rename(tmp, target);
    try {
      const dirHandle = await open(dir, 'r');
      try { await dirHandle.sync(); } finally { await dirHandle.close(); }
    } catch {}
  } catch (error) {
    if (handle) { try { await handle.close(); } catch {} }
    try { await unlink(tmp); } catch {}
    throw error;
  }
}

export async function readJsonFile(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  return JSON.parse(text);
}

export function recordPaths(vaultPath, id) {
  if (typeof id !== 'string' || !RECORD_ID_RE.test(id)) {
    throw new ShengjiError('INVALID_RECORD_ID', `invalid record id: ${String(id)}`, 400);
  }
  const dir = join(resolve(vaultPath), 'library', id);
  const sourceDir = join(dir, 'source');
  return {
    dir,
    sourceDir,
    manifestPath: join(sourceDir, 'manifest.json'),
    libraryPath: join(dir, 'library.json'),
    derivedDir: join(dir, 'derived'),
  };
}

export async function listRecordIds(vaultPath) {
  const dir = join(resolve(vaultPath), 'library');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && RECORD_ID_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export async function diskUsageBytes(root) {
  const out = { bytes: 0, files: 0, dirs: 0 };
  const start = resolve(root);
  let info;
  try {
    info = await stat(start);
  } catch (error) {
    if (error && error.code === 'ENOENT') return out;
    throw error;
  }
  if (!info.isDirectory()) {
    out.bytes = info.size;
    out.files = 1;
    return out;
  }
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.dirs += 1;
        await walk(path);
      } else if (entry.isSymbolicLink()) {
        const link = await lstat(path);
        out.files += 1;
        out.bytes += link.size;
      } else if (entry.isFile()) {
        const fileInfo = await lstat(path);
        out.files += 1;
        out.bytes += fileInfo.size;
      }
    }
  }
  await walk(start);
  return out;
}
