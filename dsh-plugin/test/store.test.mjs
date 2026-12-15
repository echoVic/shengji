import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RecordStore } from '../lib/store.js';
import {
  makeVaultTree, seedAudioRecord, seedTextRecord, meetingResult,
} from './helpers/fixtures.mjs';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function transcriptDoc(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    createdAt: '2026-12-15T09:20:00.000Z',
    provider: { id: 'sensevoice-local', location: 'host-local' },
    durationMs: 1000,
    segments: [{ index: 0, startMs: 0, endMs: 1000, text: '先算成本', speakerId: null }],
    ...overrides,
  };
}

function analysisDoc(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    template: 'meeting',
    createdAt: '2026-12-15T09:20:00.000Z',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    result: meetingResult(),
    ...overrides,
  };
}

test('listIds/list/read: only valid ids with library.json, newest first, epoch starts at 0', async (t) => {
  const vault = await makeVaultTree(t);
  const audio = await seedAudioRecord(vault, { durationMs: 1000 });
  const text = await seedTextRecord(vault);
  // an id-shaped directory without library.json is not a valid record
  await mkdir(join(vault, 'library', 'r-1797325512000-deadbeef', 'source'), { recursive: true });
  await mkdir(join(vault, 'library', 'not-an-id'), { recursive: true });

  const store = new RecordStore(vault);
  assert.deepEqual(await store.listIds(), [audio.id, text.id]);
  const list = await store.list();
  assert.deepEqual(list.map((doc) => doc.id), [text.id, audio.id]);
  assert.deepEqual(await store.read(audio.id), audio.library);
  assert.deepEqual(await store.read(text.id), text.library);
  assert.equal(await store.read('r-1797325512000-00000000'), null);
  assert.equal(store.epoch(audio.id), 0);
  assert.equal(store.epoch('r-1797325512000-00000000'), 0);
});

test('updates on one id serialize; epoch guards late writes; delete moves to .trash', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedAudioRecord(vault, { durationMs: 1000 });
  const id = seeded.id;
  const store = new RecordStore(vault, { now: () => new Date('2026-12-15T09:20:00.000Z') });

  await Promise.all([
    store.update(id, async (d) => { await tick(); d.tags.push('A'); return d; }),
    store.update(id, (d) => { d.tags.push('B'); return d; }),
  ]);
  assert.deepEqual((await store.read(id)).tags, ['A', 'B']);
  assert.equal((await store.read(id)).updatedAt, '2026-12-15T09:20:00.000Z');

  const e = store.epoch(id);
  assert.equal(e, 0);
  assert.equal(await store.delete(id), true);
  assert.equal(store.epoch(id), e + 1);
  assert.equal(await store.update(id, (d) => d, { epoch: e }), null);
  assert.equal(existsSync(join(vault, 'library', id)), false);
  assert.equal(existsSync(join(vault, '.trash', id)), true);
  assert.equal(await store.read(id), null);
  assert.equal(await store.delete(id), false);
});

test('update: mutate false cancels, invalid docs reject without writing, ids cannot change', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedAudioRecord(vault, { durationMs: 1000 });
  const id = seeded.id;
  const store = new RecordStore(vault, { now: () => new Date('2026-12-15T09:20:00.000Z') });

  assert.equal(await store.update(id, () => false), null);
  assert.deepEqual((await store.read(id)).tags, []);
  assert.equal((await store.read(id)).updatedAt, seeded.library.updatedAt);

  const doc = await store.update(id, (d) => { d.tags.push('x'); return d; });
  assert.deepEqual(doc.tags, ['x']);
  assert.equal(doc.updatedAt, '2026-12-15T09:20:00.000Z');

  await assert.rejects(store.update(id, (d) => { d.processing.state = 'made_up'; return d; }));
  assert.equal((await store.read(id)).processing.state, 'queued');

  await assert.rejects(store.update(id, (d) => { d.id = 'r-1797325512000-00000000'; return d; }));
  assert.equal((await store.read(id)).id, id);

  // a missing record is never created by update
  assert.equal(await store.update('r-1797325512000-00000000', (d) => d), null);
  assert.equal(existsSync(join(vault, 'library', 'r-1797325512000-00000000')), false);
});

test('revisions and derived docs: scanning, validation, no overwrite, detail/allDetails', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedAudioRecord(vault, { durationMs: 1000 });
  const text = await seedTextRecord(vault);
  const store = new RecordStore(vault, { now: () => new Date('2026-12-15T09:20:00.000Z') });
  const id = seeded.id;

  assert.equal(await store.nextRevision(id, 'transcript'), 1);
  assert.equal(await store.nextRevision(id, 'analysis'), 1);
  const transcript1 = transcriptDoc(id);
  await store.writeDerived(id, 'transcript', transcript1);
  assert.equal(await store.nextRevision(id, 'transcript'), 2);
  await assert.rejects(store.writeDerived(id, 'transcript', transcript1));
  await assert.rejects(store.writeDerived(id, 'transcript', transcriptDoc(id, { revision: 2, segments: 'bad' })));
  await assert.rejects(store.writeDerived(id, 'transcript', transcriptDoc(id, { revision: 2, durationMs: 0 })));
  await assert.rejects(store.writeDerived(id, 'bogus', transcript1));
  await assert.rejects(store.nextRevision(id, 'bogus'));

  assert.equal(await store.readTranscript(id), null);
  assert.deepEqual(await store.readTranscript(id, 1), transcript1);

  await store.update(id, (d) => {
    d.current.transcript = 1;
    d.processing = { state: 'transcribed', error: null };
    return d;
  });
  let detail = await store.detail(id);
  assert.deepEqual(detail.library.current, { transcript: 1, analysis: null });
  assert.deepEqual(detail.manifest, seeded.manifest);
  assert.deepEqual(detail.transcript, transcript1);
  assert.equal(detail.analysis, null);
  assert.deepEqual(detail.revisions, { transcript: [1], analysis: [] });

  const analysis1 = analysisDoc(id);
  await store.writeDerived(id, 'analysis', analysis1);
  await store.update(id, (d) => {
    d.current.analysis = 1;
    d.processing = { state: 'ready', error: null };
    return d;
  });
  detail = await store.detail(id);
  assert.deepEqual(detail.transcript, transcript1);
  assert.deepEqual(detail.analysis, analysis1);
  assert.deepEqual(detail.revisions, { transcript: [1], analysis: [1] });

  const textDetail = await store.detail(text.id);
  assert.equal(textDetail.transcript, null);
  assert.deepEqual(textDetail.manifest, text.manifest);
  assert.equal(textDetail.analysis, null);
  assert.deepEqual(textDetail.revisions, { transcript: [], analysis: [] });

  assert.equal((await store.allDetails()).length, 2);
  assert.equal(await store.detail('r-1797325512000-00000000'), null);
});

test('one unreadable record is skipped and reported instead of failing the whole scan', async (t) => {
  const vault = await makeVaultTree(t);
  const good = await seedTextRecord(vault, { manifest: { id: 'r-1797325812000-aaa00001' } });
  const corrupt = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-bbb00002' },
  });
  await writeFile(join(vault, 'library', corrupt.id, 'library.json'), '{ not json');
  const future = await seedAudioRecord(vault, {
    durationMs: 1000,
    manifest: { id: 'r-1797325512000-ccc00003' },
  });
  await writeFile(
    join(vault, 'library', future.id, 'library.json'),
    JSON.stringify({ ...future.library, schemaVersion: 2 }),
  );

  const store = new RecordStore(vault);
  const list = await store.list();
  assert.deepEqual(list.map((doc) => doc.id), [good.id]);
  assert.ok(store.issues.some((issue) => issue.id === corrupt.id && issue.step === 'library'));
  assert.ok(store.issues.some((issue) => issue.id === future.id && issue.code === 'UNSUPPORTED_SCHEMA'));
  assert.equal((await store.detail(good.id)).library.id, good.id);
  assert.deepEqual((await store.allDetails()).map((detail) => detail.library.id), [good.id]);
  assert.ok(store.issues.some((issue) => issue.id === corrupt.id));
  const ids = await store.listIds();
  assert.ok(ids.includes(good.id));
});

test('delete on name collision uses a -<ms> suffix in .trash', async (t) => {
  const vault = await makeVaultTree(t);
  const seeded = await seedAudioRecord(vault, { durationMs: 1000 });
  const id = seeded.id;
  await mkdir(join(vault, '.trash', id), { recursive: true });
  const store = new RecordStore(vault, { now: () => new Date('2026-12-15T10:00:00.000Z') });

  assert.equal(await store.delete(id), true);
  assert.equal(existsSync(join(vault, 'library', id)), false);
  const names = await readdir(join(vault, '.trash'));
  assert.ok(names.includes(id));
  assert.ok(names.some((name) => new RegExp('^' + id + '-\\d+$').test(name)));
  assert.equal(await store.delete(id), false);
});
