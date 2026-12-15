import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SearchIndex, STATUS_GROUPS, buildDocuments, normalizeSearch,
} from '../lib/search.js';
import {
  makeVaultTree, audioManifest, textManifest, libraryDocFor,
  transcriptDoc, analysisDoc, meetingResult, ideaResult,
} from './helpers/fixtures.mjs';

// Local-time helper: the day-boundary assertions below use the host local day.
const localIso = (h, m = 0, s = 0, ms = 0, day = 15) => new Date(2026, 11, day, h, m, s, ms).toISOString();

const ID_A = 'r-1797325512000-a1b2c3d4';
const ID_B = 'r-1797325812000-c3d4e5f6';
const ID_C = 'r-1797325912000-0badf00d';
const ID_D = 'r-1797325913000-0badf00e';
const ID_E = 'r-1797325914000-0badf00f';
const ID_F = 'r-1797325915000-0badf010';
const ID_G = 'r-1797325916000-0badf011';
const ID_H = 'r-1797325917000-0badf012';

const SEGMENTS = [
  { index: 0, startMs: 0, endMs: 10000, text: '开场寒暄', speakerId: null },
  { index: 1, startMs: 10000, endMs: 20000, text: '我们讨论 a+b 和 pricing 方案', speakerId: null },
  { index: 2, startMs: 20000, endMs: 30000, text: '定价要考虑预算', speakerId: null },
];

function meetingAnalysis(id, result = meetingResult()) {
  return analysisDoc({ id, template: 'meeting', result });
}

function ideaAnalysis(id, result = ideaResult()) {
  return analysisDoc({ id, template: 'idea', result });
}

function makeDetail({
  id = ID_A,
  inputType = 'audio',
  kind = 'meeting',
  title = '定价会',
  tags = [],
  userText = '',
  createdAt = localIso(12),
  state = 'ready',
  error = null,
  segments = null,
  analysis = null,
} = {}) {
  const manifest = inputType === 'text'
    ? textManifest({ id, kindIntent: kind, createdAt, text: userText || '文字便签正文' })
    : audioManifest({ id, kindIntent: kind, createdAt });
  const transcript = inputType === 'text' || segments === null
    ? null
    : transcriptDoc({ id, durationMs: 42345, segments });
  const library = libraryDocFor(manifest, {
    title, kind, tags, userText, createdAt, updatedAt: createdAt,
    processing: { state, error },
    current: {
      transcript: transcript ? transcript.revision : null,
      analysis: analysis ? analysis.revision : null,
    },
  });
  return {
    library, manifest, transcript, analysis,
    revisions: { transcript: transcript ? [1] : [], analysis: analysis ? [1] : [] },
  };
}

function defaultDetails() {
  const A = makeDetail({
    id: ID_A, title: '定价会', tags: ['定价', '产品'], createdAt: localIso(12),
    segments: SEGMENTS, analysis: meetingAnalysis(ID_A),
  });
  const B = makeDetail({
    id: ID_B, inputType: 'text', kind: 'idea', title: '预算便签', tags: ['预算'],
    userText: '预算是今年的重点，先做预算表。', createdAt: localIso(9),
    analysis: ideaAnalysis(ID_B),
  });
  const C = makeDetail({
    id: ID_C, kind: 'idea', title: '年付折扣灵感', tags: ['产品'],
    createdAt: localIso(11, 0, 0, 0, 14), state: 'needs_setup',
    error: { step: 'transcribe', code: 'speech_unavailable', message: 'speech down' },
  });
  const D = makeDetail({ id: ID_D, title: '午夜记录', createdAt: localIso(0, 0, 0, 0), state: 'queued' });
  const E = makeDetail({
    id: ID_E, title: '夜末记录', createdAt: localIso(23, 59, 59, 999),
    state: 'ready', userText: '夜末补充',
  });
  const F = makeDetail({
    id: ID_F, title: '次日记录', createdAt: localIso(0, 0, 0, 0, 16), state: 'transcribed',
  });
  return { A, B, C, D, E, F };
}

function openIndex(t, vault, details) {
  const index = new SearchIndex(vault);
  index.open();
  index.rebuild(details);
  t.after(() => index.close());
  return index;
}

test('query uses literal substring (CJK char, case-insensitive English, a+b) and ANDs terms', async (t) => {
  const vault = await makeVaultTree(t);
  const { A, B, C } = defaultDetails();
  const index = openIndex(t, vault, [A, B, C]);

  assert.equal(index.query({ query: '价' }).items[0].id, ID_A);
  assert.equal(index.query({ query: '价' }).total, 1);
  assert.equal(index.query({ query: 'PRICING' }).items.length, 1);
  assert.equal(index.query({ query: 'a+b' }).items.length, 1); // literal, not a regex
  assert.equal(index.query({ query: 'pricing 方案' }).items.length, 1);
  assert.equal(index.query({ query: '价 不存在的词' }).total, 0);
  // whitespace, NFKC and case folding all apply before matching
  assert.equal(index.query({ query: '  PRICING  ' }).items.length, 1);
  assert.equal(index.query({ query: 'Ａ＋Ｂ' }).items.length, 1);
  assert.equal(index.query({ query: 'pricing    方案' }).items.length, 1);
  assert.equal(index.query({ query: '定价 定价' }).total, 1);

  const hit = index.query({ query: '定价' }).items[0];
  assert.ok(hit.snippet.text.includes('定价'));
  assert.ok(hit.snippet.text.length <= 200);
  // meta and the transcript tie; transcript wins the tie and carries its time range
  assert.equal(hit.snippet.startMs, 20000);
  assert.equal(hit.snippet.endMs, 30000);
  assert.equal(hit.id, ID_A);
  assert.equal(hit.title, '定价会');
  assert.equal(hit.kind, 'meeting');
  assert.equal(hit.inputType, 'audio');
  assert.equal(hit.createdAt, A.library.createdAt);
  assert.equal(hit.durationMs, 42345);
  assert.equal(hit.state, 'ready');
  assert.equal(hit.error, null);
  assert.deepEqual(hit.tags, ['定价', '产品']);
  assert.deepEqual(Object.keys(hit).sort(), [
    'id', 'title', 'kind', 'inputType', 'createdAt', 'durationMs',
    'state', 'error', 'tags', 'snippet',
  ].sort());

  const t1 = index.query({ query: 'a+b' }).items[0].snippet;
  assert.ok(Number.isInteger(t1.startMs) && t1.endMs > t1.startMs);
  assert.equal(t1.startMs, 10000);
  assert.equal(t1.endMs, 20000);

  const both = index.query({ query: 'pricing 方案' }).items[0].snippet;
  assert.equal(both.startMs, 10000); // only the transcript segment has both terms
  assert.equal(both.endMs, 20000);
  // a text-only record has durationMs null and never reports transcript time
  const b = index.query({ query: '预算', inputType: 'text' }).items[0];
  assert.equal(b.id, ID_B);
  assert.equal(b.durationMs, null);
  assert.equal(b.snippet.startMs, null);
  assert.equal(b.snippet.endMs, null);
});

test('filters kind/tag/date boundary and limit/offset; rebuild after deleting the db returns same hits', async (t) => {
  const vault = await makeVaultTree(t);
  const details = defaultDetails();
  const index = openIndex(t, vault, Object.values(details));
  const dbPath = join(vault, 'index', 'shengji.sqlite');
  assert.ok(existsSync(dbPath));

  const from = new Date(2026, 11, 15, 0, 0, 0, 0).getTime();
  const to = new Date(2026, 11, 15, 23, 59, 59, 999).getTime();
  assert.equal(index.query({ fromMs: from, toMs: to }).total, 4);
  // both ends are closed intervals
  assert.deepEqual(index.query({ fromMs: from, toMs: from }).items.map((i) => i.id), [ID_D]);
  assert.deepEqual(index.query({ fromMs: to, toMs: to }).items.map((i) => i.id), [ID_E]);
  assert.deepEqual(index.query({ toMs: from - 1 }).items.map((i) => i.id), [ID_C]);
  assert.deepEqual(index.query({ fromMs: to + 1 }).items.map((i) => i.id), [ID_F]);

  assert.equal(index.query({ kind: 'idea', tag: '预算' }).total, 1);
  assert.equal(index.query({ kind: 'idea', tag: '预算' }).items[0].id, ID_B);
  assert.equal(index.query({ tag: '预算' }).total, 1);
  assert.equal(index.query({ inputType: 'text' }).total, 1);
  assert.deepEqual(index.query({ kind: 'meeting' }).items.map((i) => i.id).sort(), [ID_A, ID_D, ID_E, ID_F].sort());
  assert.deepEqual(index.query({ states: ['needs_setup'] }).items.map((i) => i.id), [ID_C]);
  assert.deepEqual(index.query({ states: ['queued', 'transcribed'] }).items.map((i) => i.id).sort(), [ID_D, ID_F].sort());

  const all = index.query({});
  assert.equal(all.total, 6);
  assert.deepEqual(all.items.map((i) => i.id), [ID_F, ID_E, ID_A, ID_B, ID_D, ID_C]);
  const page = index.query({ query: '', limit: 1, offset: 1 });
  assert.equal(page.total, 6);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, ID_E);
  const page2 = index.query({ query: '', limit: 2, offset: 4 });
  assert.deepEqual(page2.items.map((i) => i.id), [ID_D, ID_C]);
  assert.equal(index.query({ query: '', limit: 0 }).items.length, 0);

  // deleting the sqlite file (even while it is open) and rebuilding must restore the same hits
  await rm(dbPath);
  assert.equal(existsSync(dbPath), false);
  index.rebuild(Object.values(details));
  assert.equal(existsSync(dbPath), true);
  assert.equal(index.query({ query: '定价' }).total, 1);
  assert.equal(index.query({ query: '定价' }).items[0].id, ID_A);
  assert.equal(index.query({}).total, 6);

  // close/reopen keeps the persisted index usable
  index.close();
  assert.equal(index.query({ query: '定价' }).total, 1);
});

test('empty query snippets use summary/gist, userText[:120] fallback, or null', async (t) => {
  const vault = await makeVaultTree(t);
  const { A, B, D, E } = defaultDetails();
  const G = makeDetail({
    id: ID_G, inputType: 'text', kind: 'idea', title: '长备注',
    userText: '长'.repeat(150), createdAt: localIso(13), state: 'queued',
  });
  const index = openIndex(t, vault, [A, B, D, E, G]);
  const all = index.query({});
  const a = all.items.find((i) => i.id === ID_A);
  assert.deepEqual(a.snippet, { text: '团队讨论了定价方案与下一步。', startMs: null, endMs: null });
  const b = all.items.find((i) => i.id === ID_B);
  assert.deepEqual(b.snippet, { text: '把评审改成异步，先评论再开会。', startMs: null, endMs: null });
  assert.equal(b.kind, 'idea');
  assert.equal(b.inputType, 'text');
  const g = all.items.find((i) => i.id === ID_G);
  assert.equal(g.snippet.text.length, 120);
  assert.equal(g.snippet.text, '长'.repeat(120));
  assert.equal(g.snippet.startMs, null);
  const e = all.items.find((i) => i.id === ID_E);
  assert.equal(e.snippet.text, '夜末补充');
  const d = all.items.find((i) => i.id === ID_D);
  assert.equal(d.snippet, null);
});

test('buildDocuments builds one meta doc plus transcript segment docs with normalized text', () => {
  const { A } = defaultDetails();
  const docs = buildDocuments(A);
  assert.equal(docs.length, 4);
  assert.equal(docs[0].field, 'meta');
  assert.equal(docs[0].seq, 0);
  assert.equal(docs[0].start_ms, null);
  assert.equal(docs[0].end_ms, null);
  const meta = docs[0].text;
  assert.ok(meta.includes('定价会'));
  assert.ok(meta.includes('产品'));
  assert.ok(meta.includes('团队讨论了定价方案与下一步。'));
  assert.ok(meta.includes('整理报价单'));
  assert.ok(meta.includes('先做本地优先版本'));
  assert.ok(meta.includes('是否需要年付折扣？'));
  assert.ok(meta.includes('先算成本'));
  assert.ok(meta.includes('成本估算尚未验证'));
  assert.ok(meta.includes('开场'));
  assert.deepEqual(docs[1], {
    seq: 1, field: 'transcript', start_ms: 0, end_ms: 10000,
    text: '开场寒暄', text_norm: '开场寒暄',
  });
  assert.equal(docs[2].field, 'transcript');
  assert.equal(docs[2].start_ms, 10000);
  assert.equal(docs[2].end_ms, 20000);
  assert.ok(docs[2].text_norm.includes('a+b 和 pricing'));
  assert.equal(docs[3].start_ms, 20000);
  assert.equal(docs[3].end_ms, 30000);
  assert.equal(docs[3].text_norm, '定价要考虑预算');
  // no transcript: only the meta document exists
  const { D } = defaultDetails();
  assert.equal(buildDocuments(D).length, 1);
  assert.equal(buildDocuments(D)[0].field, 'meta');
  assert.equal(normalizeSearch('ＡＢＣ Pricing'), 'abc pricing');
});

test('upsert replaces old rows and documents; remove drops the note from every table', async (t) => {
  const vault = await makeVaultTree(t);
  const { A, B } = defaultDetails();
  const index = openIndex(t, vault, [A, B]);

  const replacement = makeDetail({
    id: ID_A, title: '新版标题', tags: ['新标签'], userText: '量子计算',
    createdAt: localIso(12), state: 'transcribed',
    segments: [{ index: 0, startMs: 0, endMs: 5000, text: '量子计算的正文', speakerId: null }],
  });
  index.upsert(replacement);
  assert.equal(index.query({ query: '定价' }).total, 0);
  assert.equal(index.query({ query: 'a+b' }).total, 0);
  assert.equal(index.query({ query: '量子计算' }).total, 1);
  assert.equal(index.query({ query: '量子计算' }).items[0].title, '新版标题');
  assert.equal(index.query({ tag: '定价' }).total, 0);
  assert.equal(index.query({ tag: '新标签' }).total, 1);
  assert.deepEqual(index.query({ query: '量子计算' }).items[0].tags, ['新标签']);
  assert.equal(index.query({}).total, 2);

  index.remove(ID_A);
  assert.equal(index.query({ query: '量子计算' }).total, 0);
  assert.equal(index.query({ tag: '新标签' }).total, 0);
  assert.equal(index.query({}).total, 1);
  assert.equal(index.query({}).items[0].id, ID_B);
  index.remove(ID_A); // idempotent
  assert.equal(index.query({}).total, 1);
});

test('snippet is capped at 200 chars with ellipses when clipped, and prefers an all-terms doc', async (t) => {
  const vault = await makeVaultTree(t);
  const H = makeDetail({
    id: ID_H, title: '长逐字稿', createdAt: localIso(14), state: 'ready',
    segments: [{
      index: 0, startMs: 1000, endMs: 9000,
      text: '前'.repeat(120) + '命中词' + '后'.repeat(200), speakerId: null,
    }],
  });
  const index = openIndex(t, vault, [H]);
  const hit = index.query({ query: '命中词' }).items[0];
  assert.ok(hit.snippet.text.includes('命中词'));
  assert.ok(hit.snippet.text.length <= 200);
  assert.ok(hit.snippet.text.startsWith('…'));
  assert.ok(hit.snippet.text.endsWith('…'));
  assert.equal(hit.snippet.startMs, 1000);
  assert.equal(hit.snippet.endMs, 9000);
});

test('rebuild recovers from a corrupt sqlite file and open creates a fresh schema', async (t) => {
  const vault = await makeVaultTree(t);
  const dbPath = join(vault, 'index', 'shengji.sqlite');
  await mkdir(join(vault, 'index'), { recursive: true });
  await writeFile(dbPath, 'this is not a sqlite database');
  const { A } = defaultDetails();
  const index = new SearchIndex(vault);
  t.after(() => index.close());
  index.rebuild([A]);
  assert.equal(index.query({ query: '定价' }).total, 1);
  assert.equal(index.query({}).total, 1);

  const freshVault = await makeVaultTree(t);
  const fresh = new SearchIndex(freshVault);
  t.after(() => fresh.close());
  assert.deepEqual(fresh.query({}), { total: 0, items: [] }); // opens lazily on first use
});

test('STATUS_GROUPS matches the UI state grouping contract exactly', () => {
  assert.deepEqual(STATUS_GROUPS, {
    todo: ['queued', 'transcribed'],
    working: ['transcribing', 'analyzing'],
    ready: ['ready'],
    attention: ['needs_setup', 'failed'],
  });
});
test('sqlite index file is chmodded to 0600 on open (new and pre-existing wider modes)', async (t) => {
  const vault = await makeVaultTree(t);
  const { A } = defaultDetails();
  const dbPath = join(vault, 'index', 'shengji.sqlite');
  const index = new SearchIndex(vault);
  index.open();
  index.rebuild([A]);
  assert.equal((await stat(dbPath)).mode & 0o777, 0o600);

  index.close();
  await chmod(dbPath, 0o644);
  assert.equal((await stat(dbPath)).mode & 0o777, 0o644);
  const reopened = new SearchIndex(vault);
  reopened.open();
  assert.equal((await stat(dbPath)).mode & 0o777, 0o600);
  assert.equal(reopened.query({ query: '定价' }).total, 1);
  reopened.close();
});

test('open on a missing vault throws and never creates the Vault or index directories', async (t) => {
  const vault = await makeVaultTree(t);
  await rm(vault, { recursive: true, force: true });
  const index = new SearchIndex(vault);
  assert.throws(() => index.open(), (error) => Boolean(error) && error.code === 'VAULT_MISSING');
  assert.equal(existsSync(vault), false);
  assert.equal(existsSync(join(vault, 'index')), false);
  assert.throws(() => index.query({}), (error) => Boolean(error) && error.code === 'VAULT_MISSING');
  assert.throws(() => index.rebuild([]), (error) => Boolean(error) && error.code === 'VAULT_MISSING');
  assert.equal(existsSync(vault), false);
});
