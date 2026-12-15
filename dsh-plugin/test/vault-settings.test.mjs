import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, stat, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultVaultPath, ensureDshLayout, writeJsonAtomic, inspectVault, readJsonFile, recordPaths, listRecordIds, diskUsageBytes } from '../lib/vault.js';
import { DEFAULT_SETTINGS, readSettings, writeSettings } from '../lib/settings.js';

test('defaultVaultPath is fixed and missing vault is never created', async () => {
  assert.equal(defaultVaultPath('/Users/example'), '/Users/example/Library/Application Support/Shengji/Vault');
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  const missing = join(root, 'Vault');
  assert.equal((await inspectVault(missing)).exists, false);
  await assert.rejects(ensureDshLayout(missing), (e) => e.code === 'VAULT_MISSING');
  await assert.rejects(stat(missing));
  await ensureDshLayout(root);
  assert.equal((await stat(root)).mode & 0o777, 0o700);
});
test('writeJsonAtomic writes 0600, leaves no temp file, and reads back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  const file = join(root, '.state', 'x.json');
  await writeJsonAtomic(file, { a: 1 });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(root, '.state')), ['x.json']);
  assert.deepEqual(await readJsonFile(file), { a: 1 });
  assert.equal(await readJsonFile(join(root, 'no.json')), null);
});
test('settings default and round-trip', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  assert.deepEqual(await readSettings(root), DEFAULT_SETTINGS);
  await writeSettings(root, { ...DEFAULT_SETTINGS, speechProvider: 'cloud' });
  assert.equal((await readSettings(root)).speechProvider, 'cloud');
  await assert.rejects(writeSettings(root, { ...DEFAULT_SETTINGS, speechProvider: 'auto' }));
  assert.throws(() => recordPaths(root, '../../etc/passwd'));
});

test('layout creates exactly the six DSH directories with 0700 modes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  const names = ['.state', '.tmp', '.trash', 'index', 'inbox', 'library'];
  assert.deepEqual((await readdir(root)).sort(), [...names].sort());
  for (const name of names) {
    assert.equal((await stat(join(root, name))).mode & 0o777, 0o700);
  }
});

test('inspectVault reports exists and writable after layout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  const info = await inspectVault(root);
  assert.equal(info.path, resolve(root));
  assert.equal(info.exists, true);
  assert.equal(info.writable, true);
});

test('recordPaths builds fixed paths and rejects unsafe ids synchronously', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  const id = 'r-1797325512000-a1b2c3d4';
  const paths = recordPaths(root, id);
  const dir = join(root, 'library', id);
  assert.equal(paths.dir, dir);
  assert.equal(paths.sourceDir, join(dir, 'source'));
  assert.equal(paths.manifestPath, join(dir, 'source', 'manifest.json'));
  assert.equal(paths.libraryPath, join(dir, 'library.json'));
  assert.equal(paths.derivedDir, join(dir, 'derived'));
  for (const bad of ['../../etc/passwd', 'r-1797325512000-A1B2C3D4', '', 'r-1-a1b2c3d4']) {
    assert.throws(() => recordPaths(root, bad));
  }
});

test('listRecordIds returns sorted valid library directories only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  await mkdir(join(root, 'library', 'r-1797325512000-bbbbbbbb'));
  await mkdir(join(root, 'library', 'r-1797325512000-aaaaaaaa'));
  await mkdir(join(root, 'library', 'not-a-record'));
  await writeFile(join(root, 'library', 'r-1797325512000-cccccccc'), 'not a dir');
  assert.deepEqual(await listRecordIds(root), ['r-1797325512000-aaaaaaaa', 'r-1797325512000-bbbbbbbb']);
  assert.deepEqual(await listRecordIds(join(root, 'inbox')), []);
});

test('diskUsageBytes totals files and directories below the root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  await writeFile(join(root, 'library', 'a.bin'), '12345');
  await mkdir(join(root, 'library', 'sub'));
  await writeFile(join(root, 'library', 'sub', 'b.bin'), 'abc');
  const usage = await diskUsageBytes(root);
  assert.deepEqual(usage, { bytes: 8, files: 2, dirs: 7 });
});

test('settings reads are fresh copies, defaults are frozen, and a write never creates a missing vault', async () => {
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  const first = await readSettings(root);
  first.speechProvider = 'cloud';
  assert.equal((await readSettings(root)).speechProvider, 'local');
  assert.equal(DEFAULT_SETTINGS.speechProvider, 'local');
  const missing = join(root, 'Vault');
  await assert.rejects(writeSettings(missing, DEFAULT_SETTINGS), (e) => e.code === 'VAULT_MISSING');
  await assert.rejects(stat(missing));
});
