import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ShengjiService } from '../lib/service.js';
import { createVoiceTools, registerVoiceTools } from '../lib/tools.js';
import {
  makeVaultTree, seedAudioRecord, seedTextRecord, transcriptDoc, analysisDoc,
  meetingResult, ideaResult,
} from './helpers/fixtures.mjs';

const ID_A = 'r-1797325512000-a1b2c3d4';
const ID_B = 'r-1797325812000-c3d4e5f6';
const ID_C = 'r-1797325912000-0badf00d';
const ID_D = 'r-1797325913000-0badf00e';
const ID_E = 'r-1797325914000-0badf00f';
const ID_F = 'r-1797325915000-0badf010';
const localIso = (h, m = 0, s = 0, ms = 0) => new Date(2026, 11, 15, h, m, s, ms).toISOString();

async function seedIndexable(vault, {
  id, audio = true, kind = audio ? 'meeting' : 'idea', createdAt, title,
  tags = [], userText = '', state = 'ready', error = null,
  segments = null, analysisResult = null, durationMs = 30000, markers = [],
}) {
  const current = { transcript: audio && segments ? 1 : null, analysis: analysisResult ? 1 : null };
  const library = {
    title, tags, kind, userText, createdAt, updatedAt: createdAt,
    processing: { state, error }, current,
  };
  const seeded = audio
    ? await seedAudioRecord(vault, { durationMs, manifest: { id, createdAt, kindIntent: kind, markers }, library })
    : await seedTextRecord(vault, { manifest: { id, createdAt, kindIntent: kind, text: userText || '文字正文' }, library });
  const derivedDir = join(seeded.dir, 'derived');
  if (current.transcript === 1) {
    await mkdir(derivedDir, { recursive: true });
    await writeFile(join(derivedDir, 'transcript-1.json'), JSON.stringify(transcriptDoc({ id, createdAt, durationMs, segments }), null, 2));
  }
  if (current.analysis === 1) {
    await mkdir(derivedDir, { recursive: true });
    await writeFile(join(derivedDir, 'analysis-1.json'), JSON.stringify(analysisDoc({ id, template: kind, result: analysisResult }), null, 2));
  }
  return { id, ...seeded };
}

async function startService(t, vault) {
  const service = new ShengjiService({ vaultPath: vault, watch: false });
  await service.start();
  t.after(() => service.stop());
  return service;
}

test('voice_notes_search defaults to 10 results, caps at 25 and rejects invalid arguments', async (t) => {
  const vault = await makeVaultTree(t);
  for (let i = 0; i < 30; i += 1) {
    const id = 'r-1797325512000-' + String(i + 1).padStart(8, '0');
    const createdAt = localIso(9, i, 0);
    await seedTextRecord(vault, {
      manifest: { id, createdAt, text: '第 ' + i + ' 条文字便签' },
      library: { title: '便签 ' + i, createdAt, updatedAt: createdAt, processing: { state: 'transcribed', error: null } },
    });
  }
  const service = await startService(t, vault);
  const { voice_notes_search: search } = createVoiceTools(service);

  let value = await search.execute({});
  assert.equal(value.query, '');
  assert.equal(value.total, 30);
  assert.equal(value.returned, 10);
  assert.equal(value.omitted, 20);
  assert.equal(value.results.length, 10);
  for (const result of value.results) {
    assert.equal(typeof result.id, 'string');
    assert.equal(typeof result.title, 'string');
    assert.ok(result.snippet && typeof result.snippet === 'object');
    assert.equal(typeof result.snippet.text, 'string');
    assert.ok(result.snippet.text.length <= 200);
    assert.equal('startMs' in result.snippet, true);
    assert.equal('endMs' in result.snippet, true);
  }

  value = await search.execute({ limit: 25 });
  assert.equal(value.returned, 25);
  assert.equal(value.omitted, 5);

  for (const limit of [0, 26, 1.5, -1, '10']) {
    await assert.rejects(() => search.execute({ limit }), /limit/);
  }
  await assert.rejects(() => search.execute({ nope: true }), /unknown/i);
  await assert.rejects(() => search.execute({ query: 'x'.repeat(201) }), /query/);
  await assert.rejects(() => search.execute({ kind: 'other' }), /kind/);
  await assert.rejects(() => search.execute({ from: 'not-a-date' }), /from/i);
});

test('voice_notes_search returns transcript snippets with time ranges and renders hits', async (t) => {
  const vault = await makeVaultTree(t);
  const segments = [
    { index: 0, startMs: 0, endMs: 10000, text: '开场寒暄', speakerId: null },
    { index: 1, startMs: 10000, endMs: 20000, text: '我们讨论 a+b 和 pricing 方案', speakerId: null },
    { index: 2, startMs: 20000, endMs: 30000, text: '定价要考虑预算', speakerId: null },
  ];
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '定价会', tags: ['定价', '产品'],
    segments, analysisResult: meetingResult(),
  });
  await seedIndexable(vault, {
    id: ID_B, audio: false, createdAt: localIso(9), title: '预算便签', tags: ['预算'],
    userText: '预算是今年的重点，先做预算表。', analysisResult: ideaResult(),
  });
  const service = await startService(t, vault);
  const { voice_notes_search: search } = createVoiceTools(service);

  let value = await search.execute({ query: '定价' });
  assert.equal(value.query, '定价');
  assert.equal(value.total, 1);
  assert.equal(value.returned, 1);
  assert.equal(value.omitted, 0);
  const hit = value.results[0];
  assert.equal(hit.id, ID_A);
  assert.equal(hit.title, '定价会');
  assert.equal(hit.kind, 'meeting');
  assert.equal(hit.inputType, 'audio');
  assert.equal(hit.createdAt, localIso(12));
  assert.equal(hit.durationMs, 30000);
  assert.equal(hit.state, 'ready');
  assert.deepEqual(hit.tags, ['定价', '产品']);
  assert.equal(hit.snippet.startMs, 20000);
  assert.equal(hit.snippet.endMs, 30000);
  assert.ok(hit.snippet.text.includes('定价'));

  const rendered = search.output.render({ query: '定价' }, value);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].type, 'text');
  assert.ok(rendered[0].text.includes(ID_A));
  assert.ok(rendered[0].text.includes('定价会'));
  assert.ok(rendered[0].text.includes('ready'));
  assert.ok(rendered[0].text.includes(localIso(12)));
  assert.ok(rendered[0].text.includes('[00:20–00:30]'));

  value = await search.execute({ kind: 'idea' });
  assert.deepEqual(value.results.map((result) => result.id), [ID_B]);
  value = await search.execute({ tag: '预算' });
  assert.deepEqual(value.results.map((result) => result.id), [ID_B]);
  value = await search.execute({ from: '2026-12-15', to: '2026-12-15' });
  assert.equal(value.total, 2);
  value = await search.execute({ to: '2026-12-14' });
  assert.equal(value.total, 0);

  const empty = await search.execute({ query: '完全不存在词' });
  assert.equal(empty.total, 0);
  assert.equal(empty.returned, 0);
  assert.deepEqual(empty.results, []);
  assert.equal(empty.omitted, 0);
  const emptyText = search.output.render({ query: '完全不存在词' }, empty)[0].text;
  assert.match(emptyText, /no results/i);

  value = await search.execute({ query: '今年的重点' });
  assert.equal(value.total, 1);
  assert.equal(value.results[0].id, ID_B);
  assert.equal(value.results[0].snippet.startMs, null);
  assert.equal(value.results[0].snippet.endMs, null);
});

test('voice_notes_read overview summarizes the record and caps markers at 50', async (t) => {
  const vault = await makeVaultTree(t);
  const markers = Array.from({ length: 60 }, (_, i) => ({ atMs: i * 100, text: '标记 ' + i }));
  const segments = [
    { index: 0, startMs: 0, endMs: 10000, text: '第一段', speakerId: null },
    { index: 1, startMs: 10000, endMs: 20000, text: '第二段', speakerId: null },
  ];
  await seedIndexable(vault, { id: ID_A, createdAt: localIso(12), title: '概览会议', tags: ['标签A'], segments, analysisResult: meetingResult(), markers });
  await seedIndexable(vault, { id: ID_B, audio: false, createdAt: localIso(9), title: '概览便签', tags: [], userText: '便签正文' });
  const service = await startService(t, vault);
  const { voice_notes_read: read } = createVoiceTools(service);

  let value = await read.execute({ id: ID_A });
  assert.equal(value.id, ID_A);
  assert.equal(value.title, '概览会议');
  assert.equal(value.kind, 'meeting');
  assert.equal(value.inputType, 'audio');
  assert.equal(value.createdAt, localIso(12));
  assert.equal(typeof value.updatedAt, 'string');
  assert.equal(value.durationMs, 30000);
  assert.equal(value.state, 'ready');
  assert.equal(value.error, null);
  assert.deepEqual(value.tags, ['标签A']);
  assert.equal(value.markers.length, 50);
  assert.deepEqual(value.markers[0], { atMs: 0, text: '标记 0' });
  assert.equal(value.hasTranscript, true);
  assert.equal(value.hasAnalysis, true);
  assert.equal(value.totalSegments, 2);

  value = await read.execute({ id: ID_B, part: 'overview' });
  assert.equal(value.inputType, 'text');
  assert.equal(value.durationMs, null);
  assert.equal(value.hasTranscript, false);
  assert.equal(value.hasAnalysis, false);
  assert.equal(value.totalSegments, 0);
  assert.deepEqual(value.markers, []);
});

test('voice_notes_read analysis returns the current analysis or rejects with no_analysis', async (t) => {
  const vault = await makeVaultTree(t);
  const segments = [{ index: 0, startMs: 0, endMs: 10000, text: '分析段落', speakerId: null }];
  await seedIndexable(vault, { id: ID_A, createdAt: localIso(12), title: '分析会议', segments, analysisResult: meetingResult() });
  await seedIndexable(vault, { id: ID_B, createdAt: localIso(9), title: '只有逐字稿', state: 'transcribed', segments });
  const service = await startService(t, vault);
  const { voice_notes_read: read } = createVoiceTools(service);

  const analysis = await read.execute({ id: ID_A, part: 'analysis' });
  assert.equal(analysis.template, 'meeting');
  assert.equal(analysis.revision, 1);
  assert.equal(analysis.createdAt, '2026-12-15T09:12:00.000Z');
  assert.equal(analysis.provider, 'deepseek-official');
  assert.equal(analysis.model, 'deepseek-chat');
  assert.deepEqual(analysis.result, meetingResult());

  await assert.rejects(() => read.execute({ id: ID_B, part: 'analysis' }), (error) => error.code === 'no_analysis');
  const rendered = read.output.render({ id: ID_A, part: 'analysis' }, analysis);
  assert.ok(rendered[0].text.includes(ID_A));
  assert.ok(rendered[0].text.includes('分析会议'));
});

test('voice_notes_read transcript paginates by limit and 6000-char budget with no gaps or repeats', async (t) => {
  const vault = await makeVaultTree(t);
  const segments = Array.from({ length: 18 }, (_, i) => ({
    index: i, startMs: i * 2000, endMs: i * 2000 + 1500,
    text: '段' + String(i).padStart(2, '0') + ' ' + '字'.repeat(596), speakerId: null,
  }));
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '长逐字稿', segments, durationMs: 40000,
  });
  const service = await startService(t, vault);
  const { voice_notes_read: read } = createVoiceTools(service);

  const first = await read.execute({ id: ID_A, part: 'transcript' });
  assert.equal(first.offset, 0);
  assert.equal(first.totalSegments, 18);
  assert.equal(first.segments.length, 10);
  assert.equal(first.nextOffset, 10);
  assert.equal(first.range.startMs, 0);
  assert.equal(first.range.endMs, segments[9].endMs);
  assert.ok(JSON.stringify(first).length <= 16000);

  const second = await read.execute({ id: ID_A, part: 'transcript', offset: first.nextOffset });
  assert.equal(second.offset, 10);
  assert.equal(second.segments.length, 8);
  assert.equal(second.nextOffset, null);
  assert.equal(second.range.startMs, segments[10].startMs);
  assert.equal(second.range.endMs, segments[17].endMs);
  assert.ok(JSON.stringify(second).length <= 16000);

  const combined = [...first.segments, ...second.segments];
  assert.equal(combined.length, 18);
  assert.deepEqual(combined.map((segment) => segment.index), segments.map((segment) => segment.index));
  assert.equal(combined.map((segment) => segment.text).join(''), segments.map((segment) => segment.text).join(''));
  for (const segment of combined) {
    assert.deepEqual(Object.keys(segment).sort(), ['endMs', 'index', 'startMs', 'text']);
  }

  const small = Array.from({ length: 40 }, (_, i) => ({
    index: i, startMs: i * 1000, endMs: i * 1000 + 900, text: '小段 ' + i, speakerId: null,
  }));
  await seedIndexable(vault, { id: ID_C, createdAt: localIso(10), title: '多段', segments: small, durationMs: 40000 });
  await service.rebuildIndex();
  let value = await read.execute({ id: ID_C, part: 'transcript' });
  assert.equal(value.segments.length, 12);
  assert.equal(value.nextOffset, 12);
  value = await read.execute({ id: ID_C, part: 'transcript', offset: 30, limit: 30 });
  assert.equal(value.segments.length, 10);
  assert.equal(value.nextOffset, null);
  await assert.rejects(() => read.execute({ id: ID_C, part: 'transcript', limit: 31 }), /limit/);
  await assert.rejects(() => read.execute({ id: ID_C, part: 'transcript', offset: 999 }), /offset/);
  await assert.rejects(() => read.execute({ id: ID_C, part: 'transcript', offset: -1 }), /offset/);

  const huge = [{ index: 0, startMs: 0, endMs: 1000, text: '超'.repeat(7000), speakerId: null }];
  await seedIndexable(vault, { id: ID_D, createdAt: localIso(8), title: '超长段', segments: huge, durationMs: 2000 });
  await service.rebuildIndex();
  value = await read.execute({ id: ID_D, part: 'transcript' });
  assert.equal(value.truncated, true);
  assert.equal(value.segments.length, 1);
  assert.equal(value.segments[0].text.length, 6000);
  assert.equal(value.nextOffset, null);
  assert.ok(JSON.stringify(value).length <= 16000);

  await seedIndexable(vault, { id: ID_E, createdAt: localIso(7), title: '待转写', state: 'transcribed' });
  await seedIndexable(vault, { id: ID_F, audio: false, createdAt: localIso(6), title: '纯文字', userText: '只有文字' });
  await service.rebuildIndex();
  await assert.rejects(() => read.execute({ id: ID_E, part: 'transcript' }), (error) => error.code === 'no_transcript');
  await assert.rejects(() => read.execute({ id: ID_F, part: 'transcript' }), (error) => error.code === 'no_transcript');
  await assert.rejects(() => read.execute({ id: 'r-1797325512000-ffffffff', part: 'transcript' }), (error) => error.code === 'not_found');
  await assert.rejects(() => read.execute({ id: ID_A, part: 'bogus' }), /part/);
  await assert.rejects(() => read.execute({ id: ID_A, extra: 1 }), /unknown/i);

  const rendered = read.output.render({ id: ID_A, part: 'transcript' }, first);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].type, 'text');
  const text = rendered[0].text;
  assert.ok(text.includes(ID_A));
  assert.ok(text.includes('长逐字稿'));
  assert.ok(text.includes('[00:00–00:01]'));
});

test('voice_notes_read text pages userText in 4000-char chunks within budget', async (t) => {
  const vault = await makeVaultTree(t);
  const longText = '甲'.repeat(5000) + '乙'.repeat(4000);
  await seedIndexable(vault, { id: ID_B, audio: false, createdAt: localIso(9), title: '长便签', userText: longText, state: 'transcribed' });
  await seedIndexable(vault, {
    id: ID_A, createdAt: localIso(12), title: '带备注录音', userText: '一条补充备注', state: 'transcribed',
    segments: [{ index: 0, startMs: 0, endMs: 1000, text: '备注录音段落', speakerId: null }], durationMs: 2000,
  });
  const service = await startService(t, vault);
  const { voice_notes_read: read } = createVoiceTools(service);

  let value = await read.execute({ id: ID_B, part: 'text' });
  assert.equal(value.text.length, 4000);
  assert.equal(value.offset, 0);
  assert.equal(value.nextOffset, 4000);
  const parts = [value.text];
  value = await read.execute({ id: ID_B, part: 'text', offset: value.nextOffset });
  assert.equal(value.text.length, 4000);
  assert.equal(value.offset, 4000);
  assert.equal(value.nextOffset, 8000);
  parts.push(value.text);
  value = await read.execute({ id: ID_B, part: 'text', offset: 8000 });
  assert.equal(value.text.length, 1000);
  assert.equal(value.nextOffset, null);
  parts.push(value.text);
  assert.equal(parts.join(''), longText);

  value = await read.execute({ id: ID_B, part: 'text', limit: 100 });
  assert.equal(value.text.length, 100);
  assert.equal(value.nextOffset, 100);

  value = await read.execute({ id: ID_A, part: 'text' });
  assert.equal(value.text, '一条补充备注');
  assert.equal(value.nextOffset, null);
  assert.equal(value.offset, 0);

  value = await read.execute({ id: ID_B, part: 'text', offset: longText.length });
  assert.equal(value.text, '');
  assert.equal(value.nextOffset, null);

  await assert.rejects(() => read.execute({ id: ID_B, part: 'text', limit: 4001 }), /limit/);
  await assert.rejects(() => read.execute({ id: ID_B, part: 'text', offset: -1 }), /offset/);
  await assert.rejects(() => read.execute({ id: ID_B, part: 'text', limit: 0 }), /limit/);
  await assert.rejects(() => read.execute({}), /id/);

  const rendered = read.output.render({ id: ID_B, part: 'text' }, value);
  assert.ok(rendered[0].text.includes(ID_B));
  assert.ok(rendered[0].text.includes('长便签'));
});

test('registerVoiceTools registers exactly the two read-only tools through ctx.effect', async () => {
  const registered = [];
  const effects = [];
  const ctx = {
    get(name) {
      if (name === 'tools') return { register(definition) { registered.push(definition); return () => {}; } };
      return undefined;
    },
    effect(fn, label) { effects.push(label); fn(); },
  };
  registerVoiceTools(ctx, {});
  assert.deepEqual(registered.map((definition) => definition.name).sort(), ['voice_notes_read', 'voice_notes_search']);
  assert.equal(registered.length, 2);
  assert.equal(effects.length, 2);
  for (const definition of registered) {
    assert.equal(typeof definition.description, 'string');
    assert.ok(definition.description.length > 0);
    assert.equal(definition.parameters.type, 'object');
    assert.equal(definition.parameters.additionalProperties, false);
    assert.deepEqual(definition.output.schema, { type: 'object', additionalProperties: true });
    assert.equal(typeof definition.output.render, 'function');
    assert.equal(typeof definition.execute, 'function');
  }
  const search = registered.find((definition) => definition.name === 'voice_notes_search');
  const read = registered.find((definition) => definition.name === 'voice_notes_read');
  assert.deepEqual(Object.keys(search.parameters.properties).sort(), ['from', 'kind', 'limit', 'query', 'tag', 'to']);
  assert.deepEqual(Object.keys(read.parameters.properties).sort(), ['id', 'limit', 'offset', 'part']);
  assert.deepEqual(read.parameters.required, ['id']);
  assert.equal(search.parameters.properties.limit.minimum, 1);
  assert.equal(search.parameters.properties.limit.maximum, 25);

  for (const definition of registered) {
    const rendered = definition.output.render({}, {
      id: 'x', title: 't', results: [], total: 0, query: '', returned: 0, omitted: 0,
      segments: [], offset: 0, totalSegments: 0, nextOffset: null, range: null, text: '',
      template: 'meeting', revision: 1, createdAt: '2026-01-01T00:00:00.000Z', provider: 'p', model: 'm', result: {},
      markers: [], kind: 'meeting', inputType: 'audio', durationMs: 1000, state: 'ready', error: null, tags: [],
      updatedAt: '2026-01-01T00:00:00.000Z', hasTranscript: false, hasAnalysis: false,
    });
    assert.ok(Array.isArray(rendered));
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].type, 'text');
    assert.equal(typeof rendered[0].text, 'string');
  }

  let called = 0;
  registerVoiceTools({ get() { return undefined; }, effect() { called += 1; } }, {});
  assert.equal(called, 0);
});

test('voice_notes_read transcript JSON budget stops before a whole segment instead of dropping its tail', async (t) => {
  const vault = await makeVaultTree(t);
  const ctrl = '\u0001';
  const textSegment = ctrl.repeat(2000);
  const segments = Array.from({ length: 10 }, (_, i) => ({
    index: i, startMs: i * 2000, endMs: i * 2000 + 1500, text: textSegment, speakerId: null,
  }));
  await seedIndexable(vault, { id: ID_A, createdAt: localIso(12), title: '控制字符逐字稿', segments, durationMs: 40000 });
  const service = await startService(t, vault);
  const { voice_notes_read: read } = createVoiceTools(service);

  const pages = [];
  let offset = 0;
  for (let guard = 0; guard < 100; guard += 1) {
    const value = await read.execute({ id: ID_A, part: 'transcript', offset });
    assert.ok(JSON.stringify(value).length <= 16000, 'page json length ' + JSON.stringify(value).length);
    assert.notEqual(value.truncated, true);
    pages.push(...value.segments);
    if (value.nextOffset === null) break;
    assert.ok(value.nextOffset > offset);
    offset = value.nextOffset;
  }
  assert.equal(pages.length, 10);
  assert.deepEqual(pages.map((segment) => segment.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const joined = pages.map((segment) => segment.text).join('');
  assert.equal(joined.length, 20000);
  assert.equal(joined, textSegment.repeat(10));
  assert.ok(pages.every((segment) => segment.text.length === 2000));
});
