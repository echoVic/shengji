#!/usr/bin/env node
/**
 * Task 9 manual verification fixture.
 *
 *   node dsh-plugin/scripts/seed-manual-fixture.mjs --vault <Vault path> --create --id-only
 *
 * A missing vault is created only when --create is passed (with the six DSH
 * layout directories). An existing vault refuses --create and only receives
 * one new inbox record: no existing record is read, moved, or overwritten.
 * The fixture is a ~60s, two-chunk 16 kHz mono PCM16 meeting recording built
 * with the test PCM helper; markers at 17s and 31s exercise click-to-seek.
 */
import { mkdir, stat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertManifest, newRecordId } from '../lib/contracts.js';
import { DSH_LAYOUT_DIRS, ensureDshLayout, writeJsonAtomic } from '../lib/vault.js';
import { makePcm, manifestFor, writeChunkedAudio } from '../test/helpers/pcm.mjs';

const DURATION_MS = 60000;
const CHUNK_MS = 30000;

function fail(message, code = 1) {
  process.stderr.write('seed-manual-fixture: ' + message + '\n');
  process.exit(code);
}

function usage() {
  process.stdout.write([
    'Usage: node dsh-plugin/scripts/seed-manual-fixture.mjs --vault <dir> [--create] [--id-only]',
    '',
    '  --vault <dir>  Vault directory (“~/Library/Application Support/Shengji/Vault” on macOS)',
    '  --create       Create the vault when missing; refused when it already exists',
    '  --id-only      Print only the new inbox record id',
    '',
  ].join('\n'));
}

function parseArgs(argv) {
  const options = { vault: null, create: false, idOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--vault') {
      const next = argv[i + 1];
      if (next === undefined || next.length === 0 || next.startsWith('--')) fail('--vault needs a directory path');
      options.vault = next;
      i += 1;
    } else if (arg === '--create') {
      options.create = true;
    } else if (arg === '--id-only') {
      options.idOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      fail('unknown argument: ' + arg);
    }
  }
  return options;
}

async function pathState(path) {
  try {
    const info = await stat(path);
    return { exists: true, isDirectory: info.isDirectory() };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { exists: false, isDirectory: false };
    throw error;
  }
}

async function addMissingLayoutDirs(vault) {
  for (const name of DSH_LAYOUT_DIRS) {
    await mkdir(join(vault, name), { recursive: true, mode: 0o700 });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { usage(); return; }
  if (options.vault === null) { usage(); fail('--vault is required'); }
  const vault = resolve(options.vault);
  const state = await pathState(vault);

  if (state.exists && !state.isDirectory) fail('vault path exists but is not a directory: ' + vault);
  if (!state.exists) {
    if (!options.create) fail('vault does not exist: ' + vault + ' (pass --create to create it)');
    await mkdir(vault, { recursive: true, mode: 0o700 });
    await ensureDshLayout(vault);
  } else {
    if (options.create) fail('vault already exists, refusing --create: ' + vault);
    // Existing vault: create only missing layout directories, never touch records.
    await addMissingLayoutDirs(vault);
  }

  const nowMs = Date.now();
  const id = newRecordId(nowMs);
  const inboxDir = join(vault, 'inbox', id);
  if ((await pathState(inboxDir)).exists) fail('inbox record already exists, refusing to overwrite: ' + inboxDir);

  const pcm = makePcm(DURATION_MS);
  const manifest = Object.assign({}, manifestFor(DURATION_MS, { chunkMs: CHUNK_MS }), {
    id,
    kindIntent: 'meeting',
    createdAt: new Date(nowMs).toISOString(),
    endedAt: new Date(nowMs + DURATION_MS).toISOString(),
    capture: { deviceName: 'manual verification fixture' },
    markers: [
      { atMs: 17000, text: '先算成本（手动验证）' },
      { atMs: 31000, text: '跨块位置' },
    ],
  });
  assertManifest(manifest);

  await mkdir(inboxDir, { recursive: true, mode: 0o700 });
  await writeJsonAtomic(join(inboxDir, 'manifest.json'), manifest);
  await writeChunkedAudio(inboxDir, manifest, pcm);

  // Confirm what we just wrote is the only thing this run added.
  const entries = await readdir(inboxDir);
  if (options.idOnly) {
    process.stdout.write(id + '\n');
    return;
  }
  process.stdout.write([
    'id: ' + id,
    'vault: ' + vault,
    'vaultCreated: ' + String(!state.exists),
    'inboxDir: ' + inboxDir,
    'durationMs: ' + DURATION_MS,
    'chunks: ' + manifest.audio.chunks.map((chunk) => chunk.index + ':' + chunk.durationMs + 'ms').join(', '),
    'entries: ' + entries.sort().join(', '),
    '',
  ].join('\n'));
}

main().catch((error) => {
  fail(error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error));
});
