import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reconcileVault, createTextNote, initialTitle, makeInitialLibrary } from '../lib/intake.js';
import { assertLibrary, assertManifest } from '../lib/contracts.js';
import { ShengjiError } from '../lib/errors.js';
import {
  audioManifest, textManifest, libraryDoc, localMeetingManifest,
  makeVaultTree, seedEmptyVault, seedInboxMeeting, seedHalfMovedMeeting, seedInboxWithSchema,
} from './helpers/fixtures.mjs';

test('reconcile ingests inbox once and is idempotent', async (t) => {
  const v = await seedInboxMeeting(t);
  const now = () => new Date('2026-12-15T09:10:01.000Z');
  const sourceBefore = await readFile(v.inboxManifestPath, 'utf8');
  const first = await reconcileVault(v.vault, { now });
  assert.deepEqual(first.ingested, [v.id]);
  assert.deepEqual(first.repaired, []);
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(first.issues, []);
  await assert.rejects(access(v.inbox + '/' + v.id));
  const lib = JSON.parse(await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8'));
  assert.equal(lib.processing.state, 'queued'); assert.equal(lib.titleEdited, false);
  assert.equal(lib.title, '会议录音 · 12月15日 16:05');
  assert.equal(lib.updatedAt, '2026-12-15T09:10:01.000Z');
  assert.deepEqual(lib, makeInitialLibrary(v.manifest, '2026-12-15T09:10:01.000Z'));
  assert.doesNotThrow(() => assertLibrary(lib));
  assert.equal(await readFile(v.sourceManifestPath, 'utf8'), sourceBefore);
  assert.doesNotThrow(() => assertManifest(JSON.parse(sourceBefore)));
  const before = await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8');
  const second = await reconcileVault(v.vault);
  assert.equal(second.ingested.length, 0);
  assert.deepEqual(second.repaired, []);
  assert.equal(await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8'), before);
});

test('reconcile repairs source-without-library and removes empty staging dirs', async (t) => {
  const v = await seedHalfMovedMeeting(t);
  const sourceBefore = await readFile(v.sourceManifestPath, 'utf8');
  const r = await reconcileVault(v.vault, { now: () => new Date('2026-12-15T09:10:01.000Z') });
  assert.deepEqual(r.repaired, [v.id]);
  assert.deepEqual(r.ingested, []);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.issues, []);
  const libText = await readFile(v.libraryPath, 'utf8');
  const lib = JSON.parse(libText);
  assert.equal(lib.processing.state, 'queued');
  assert.equal(lib.title, '会议录音 · 12月15日 16:05');
  assert.equal(lib.titleEdited, false);
  assert.equal(await readFile(v.sourceManifestPath, 'utf8'), sourceBefore);
  await assert.rejects(access(join(v.vault, 'inbox', v.id)));
  const again = await reconcileVault(v.vault);
  assert.deepEqual(again.repaired, []);
  assert.deepEqual(again.ingested, []);
  assert.equal(await readFile(v.libraryPath, 'utf8'), libText);

  // An empty library/<id> staging dir (even with a waiting inbox record) is
  // removed before the normal ingest; stray empty record dirs are cleaned too.
  const vault = await makeVaultTree(t);
  const manifest = localMeetingManifest();
  const stray = ['r-1797325512000-00000001', 'r-1797325512000-00000002'];
  for (const id of stray) await mkdir(join(vault, 'library', id), { recursive: true });
  await mkdir(join(vault, 'library', manifest.id), { recursive: true });
  await mkdir(join(vault, 'inbox', manifest.id), { recursive: true });
  await writeFile(join(vault, 'inbox', manifest.id, 'manifest.json'), JSON.stringify(manifest));
  const empty = await reconcileVault(vault);
  assert.deepEqual(empty.ingested, [manifest.id]);
  assert.deepEqual(empty.repaired, []);
  for (const id of stray) await assert.rejects(access(join(vault, 'library', id)));
  assert.deepEqual((await readdir(join(vault, 'library', manifest.id))).sort(), ['library.json', 'source']);
  await assert.rejects(access(join(vault, 'inbox', manifest.id)));
});

test('unknown schema stays in inbox and is reported', async (t) => {
  const v = await seedInboxWithSchema(t, 2);
  const r = await reconcileVault(v.vault);
  assert.equal(r.ingested.length, 0);
  assert.ok(r.issues.some((x) => x.code === 'UNSUPPORTED_SCHEMA'));
  assert.ok(r.skipped.some((x) => x.code === 'UNSUPPORTED_SCHEMA' && x.path.includes(v.id)));
  await access(v.inbox + '/' + v.id + '/manifest.json');
  await assert.rejects(access(v.libraryDir));
  const again = await reconcileVault(v.vault);
  assert.equal(again.ingested.length, 0);
  assert.equal(again.issues.filter((x) => x.code === 'UNSUPPORTED_SCHEMA').length, 1);
});

test('createTextNote writes an inbox manifest atomically and preserves raw text', async (t) => {
  const v = await seedEmptyVault(t);
  const { id } = await createTextNote(v.vault, '  第一行\n第二行  ');
  const m = JSON.parse(await readFile(v.vault + '/inbox/' + id + '/manifest.json', 'utf8'));
  assert.equal(m.inputType, 'text'); assert.equal(m.kindIntent, 'idea');
  assert.equal(m.text, '  第一行\n第二行  '); assert.equal(m.audio, null); assert.equal(m.endedAt, null);
  assert.deepEqual(await readdir(v.vault + '/.tmp'), []);
  await assert.rejects(createTextNote(v.vault, '   '));
  const local = new Date(2026, 11, 15, 16, 5);
  assert.equal(initialTitle(audioManifest({ createdAt: local.toISOString() })), '会议录音 · 12月15日 16:05');
  await assert.rejects(access(v.vault + '/library/' + id));
});

test('createTextNote builds the exact v1 text manifest with injected clock and randomness', async (t) => {
  const v = await seedEmptyVault(t);
  const fixedMs = 1797325812000;
  const fixed = new Date(fixedMs);
  const result = await createTextNote(v.vault, '  第一行\n第二行  ', {
    now: () => fixed,
    randomBytes: () => Buffer.from('a1b2c3d4', 'hex'),
  });
  assert.equal(result.id, 'r-1797325812000-a1b2c3d4');
  assert.deepEqual(result.manifest, {
    schemaVersion: 1,
    id: 'r-1797325812000-a1b2c3d4',
    kindIntent: 'idea',
    inputType: 'text',
    createdAt: fixed.toISOString(),
    endedAt: null,
    text: '  第一行\n第二行  ',
    recovered: false,
    audio: null,
    markers: [],
    capture: null,
  });
  const disk = JSON.parse(await readFile(join(v.vault, 'inbox', result.id, 'manifest.json'), 'utf8'));
  assert.deepEqual(disk, result.manifest);
  assert.doesNotThrow(() => assertManifest(disk));
  assert.deepEqual(await readdir(join(v.vault, 'library')), []);
  assert.deepEqual(await readdir(join(v.vault, '.tmp')), []);
});

test('createTextNote rejects blank or oversized input with invalid_text and writes nothing', async (t) => {
  const v = await seedEmptyVault(t);
  for (const bad of ['', '   \n\t', 'x'.repeat(100001), 42, null, undefined]) {
    await assert.rejects(createTextNote(v.vault, bad), (e) =>
      e instanceof ShengjiError && e.code === 'invalid_text' && e.status === 400);
  }
  assert.deepEqual(await readdir(v.vault + '/inbox'), []);
  assert.deepEqual(await readdir(v.vault + '/.tmp'), []);
  const limit = await createTextNote(v.vault, 'x'.repeat(100000));
  assert.equal(limit.manifest.text.length, 100000);
  await access(v.vault + '/inbox/' + limit.id + '/manifest.json');
});

test('createTextNote never creates a missing vault', async (t) => {
  const vault = join(await makeVaultTree(t), 'missing', 'Vault');
  await assert.rejects(createTextNote(vault, 'text'), (e) =>
    e instanceof ShengjiError && e.code === 'VAULT_MISSING');
  await assert.rejects(access(vault));
});

test('initialTitle and makeInitialLibrary follow the frozen local-time format', () => {
  const morning = new Date(2026, 0, 2, 9, 4).toISOString();
  assert.equal(initialTitle(audioManifest({ createdAt: morning })), '会议录音 · 1月2日 09:04');
  assert.equal(initialTitle(audioManifest({ createdAt: morning, kindIntent: 'idea' })), '灵感 · 1月2日 09:04');
  assert.equal(initialTitle(textManifest({ createdAt: morning })), '文字便签 · 1月2日 09:04');
  assert.equal(initialTitle(textManifest({ createdAt: morning, kindIntent: 'meeting' })), '文字便签 · 1月2日 09:04');
  const local = new Date(2026, 11, 15, 16, 5);
  const manifest = audioManifest({ createdAt: local.toISOString() });
  assert.equal(initialTitle(manifest), '会议录音 · 12月15日 16:05');
  const lib = makeInitialLibrary(manifest, '2026-12-15T09:10:01.000Z');
  assert.deepEqual(lib, {
    schemaVersion: 1, id: manifest.id, title: '会议录音 · 12月15日 16:05',
    titleEdited: false, kind: 'meeting', tags: [], userText: '',
    createdAt: manifest.createdAt, updatedAt: '2026-12-15T09:10:01.000Z',
    processing: { state: 'queued', error: null },
    current: { transcript: null, analysis: null },
  });
  assert.doesNotThrow(() => assertLibrary(lib));
  const text = textManifest();
  const textLib = makeInitialLibrary(text, '2026-12-15T09:10:01.000Z');
  assert.equal(textLib.kind, 'idea');
  assert.equal(textLib.userText, text.text);
  assert.equal(textLib.title, initialTitle(text));
  assert.deepEqual(textLib.tags, []);
});

test('bad inbox manifests are reported per record without stopping other ids', async (t) => {
  const vault = await makeVaultTree(t);
  const ids = {
    missing: 'r-1797325512000-00000001',
    badJson: 'r-1797325512000-00000002',
    schema: 'r-1797325512000-00000003',
    mismatch: 'r-1797325512000-00000004',
    good: 'r-1797325512000-00000006',
  };
  const inbox = join(vault, 'inbox');
  await mkdir(join(inbox, ids.missing), { recursive: true });
  await mkdir(join(inbox, ids.badJson), { recursive: true });
  await writeFile(join(inbox, ids.badJson, 'manifest.json'), '{ not json');
  await mkdir(join(inbox, ids.schema), { recursive: true });
  await writeFile(join(inbox, ids.schema, 'manifest.json'),
    JSON.stringify(audioManifest({ id: ids.schema, schemaVersion: 2 })));
  await mkdir(join(inbox, ids.mismatch), { recursive: true });
  await writeFile(join(inbox, ids.mismatch, 'manifest.json'), JSON.stringify(audioManifest({ id: ids.good })));
  await mkdir(join(inbox, ids.good), { recursive: true });
  await writeFile(join(inbox, ids.good, 'manifest.json'), JSON.stringify(audioManifest({
    id: ids.good, createdAt: new Date(2026, 11, 15, 16, 5).toISOString(),
  })));
  const r = await reconcileVault(vault);
  assert.deepEqual(r.ingested, [ids.good]);
  assert.deepEqual(r.repaired, []);
  assert.deepEqual(r.issues.map((x) => x.code),
    ['MANIFEST_MISSING', 'MANIFEST_INVALID_JSON', 'UNSUPPORTED_SCHEMA', 'INVALID_CONTRACT']);
  assert.deepEqual(r.skipped.map((x) => x.code),
    ['MANIFEST_MISSING', 'MANIFEST_INVALID_JSON', 'UNSUPPORTED_SCHEMA', 'INVALID_CONTRACT']);
  for (const id of [ids.missing, ids.badJson, ids.schema, ids.mismatch]) {
    await assert.rejects(access(join(vault, 'library', id)));
    await access(join(inbox, id));
  }
  await access(join(vault, 'library', ids.good, 'library.json'));
  await writeFile(join(inbox, ids.missing, 'manifest.json'), JSON.stringify(audioManifest({ id: ids.missing })));
  const r2 = await reconcileVault(vault);
  assert.deepEqual(r2.ingested, [ids.missing]);
  assert.deepEqual(r2.issues.map((x) => x.code),
    ['MANIFEST_INVALID_JSON', 'UNSUPPORTED_SCHEMA', 'INVALID_CONTRACT']);
});

test('duplicate inbox is skipped without touching library or inbox', async (t) => {
  const v = await seedInboxMeeting(t);
  await mkdir(v.libraryDir, { recursive: true });
  await mkdir(v.sourceDir, { recursive: true });
  await writeFile(v.sourceManifestPath, await readFile(v.inboxManifestPath));
  await writeFile(v.libraryPath, JSON.stringify(libraryDoc({ id: v.id })));
  const libraryBefore = await readFile(v.libraryPath, 'utf8');
  const inboxBefore = await readFile(v.inboxManifestPath, 'utf8');
  const r = await reconcileVault(v.vault);
  assert.deepEqual(r.ingested, []);
  assert.deepEqual(r.repaired, []);
  assert.ok(r.skipped.some((x) => x.code === 'duplicate-inbox' && x.path === v.inboxDir));
  assert.equal(await readFile(v.libraryPath, 'utf8'), libraryBefore);
  assert.equal(await readFile(v.inboxManifestPath, 'utf8'), inboxBefore);
  assert.deepEqual(r.issues, []);
});

test('repair does not consume a duplicate inbox copy', async (t) => {
  const v = await seedHalfMovedMeeting(t);
  await mkdir(join(v.vault, 'inbox', v.id), { recursive: true });
  await writeFile(join(v.vault, 'inbox', v.id, 'manifest.json'), JSON.stringify(v.manifest));
  const r = await reconcileVault(v.vault);
  assert.deepEqual(r.repaired, [v.id]);
  assert.deepEqual(r.ingested, []);
  assert.ok(r.skipped.some((x) => x.code === 'duplicate-inbox' && x.path.includes(v.id)));
  await access(join(v.vault, 'inbox', v.id, 'manifest.json'));
});

test('a non-empty library directory without source is never overwritten', async (t) => {
  const vault = await makeVaultTree(t);
  const manifest = localMeetingManifest();
  const id = manifest.id;
  await mkdir(join(vault, 'library', id), { recursive: true });
  await writeFile(join(vault, 'library', id, 'legacy.bin'), 'old-version');
  await mkdir(join(vault, 'inbox', id), { recursive: true });
  await writeFile(join(vault, 'inbox', id, 'manifest.json'), JSON.stringify(manifest));
  const r = await reconcileVault(vault);
  assert.deepEqual(r.ingested, []);
  assert.deepEqual(r.repaired, []);
  assert.equal(await readFile(join(vault, 'library', id, 'legacy.bin'), 'utf8'), 'old-version');
  await access(join(vault, 'inbox', id, 'manifest.json'));
  await assert.rejects(access(join(vault, 'library', id, 'source')));
  await assert.rejects(access(join(vault, 'library', id, 'library.json')));
  assert.ok(r.skipped.some((x) => x.code === 'duplicate-inbox'));
  assert.ok(r.issues.some((x) => x.code === 'LIBRARY_INCOMPLETE' && x.path === join(vault, 'library', id)));
});

test('non-record directories are ignored and reports follow ascending id order', async (t) => {
  const vault = await makeVaultTree(t);
  await mkdir(join(vault, 'inbox', 'not-a-record'), { recursive: true });
  await writeFile(join(vault, 'inbox', 'not-a-record', 'manifest.json'), '{}');
  await mkdir(join(vault, 'library', 'README'), { recursive: true });
  const createdAt = new Date(2026, 11, 15, 16, 5).toISOString();
  const a = 'r-1797325512000-aaaaaaaa';
  const b = 'r-1797325512000-bbbbbbbb';
  for (const id of [b, a]) {
    await mkdir(join(vault, 'inbox', id), { recursive: true });
    await writeFile(join(vault, 'inbox', id, 'manifest.json'),
      JSON.stringify(audioManifest({ id, createdAt })));
  }
  const r = await reconcileVault(vault);
  assert.deepEqual(r.ingested, [a, b]);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.skipped, []);
  await access(join(vault, 'inbox', 'not-a-record', 'manifest.json'));
  await access(join(vault, 'library', 'README'));
});

test('reconcile turns a text note into a queued library record with the written text', async (t) => {
  const v = await seedEmptyVault(t);
  const local = new Date(2026, 11, 15, 16, 5);
  const { id } = await createTextNote(v.vault, '  便签原文  ', {
    now: () => local,
    randomBytes: () => Buffer.from('feedbeef', 'hex'),
  });
  const r = await reconcileVault(v.vault, { now: () => new Date('2026-12-15T09:10:01.000Z') });
  assert.deepEqual(r.ingested, [id]);
  const lib = JSON.parse(await readFile(v.vault + '/library/' + id + '/library.json', 'utf8'));
  assert.equal(lib.title, '文字便签 · 12月15日 16:05');
  assert.equal(lib.kind, 'idea');
  assert.equal(lib.userText, '  便签原文  ');
  assert.equal(lib.titleEdited, false);
  assert.deepEqual(lib.processing, { state: 'queued', error: null });
  assert.deepEqual(lib.current, { transcript: null, analysis: null });
  const source = JSON.parse(await readFile(v.vault + '/library/' + id + '/source/manifest.json', 'utf8'));
  assert.equal(source.inputType, 'text');
  assert.equal(source.text, '  便签原文  ');
});
