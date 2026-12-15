/**
 * SearchIndex: a rebuildable SQLite index under index/shengji.sqlite.
 *
 * All matching is literal substring matching over normalized text: every
 * term is bound to a prepared `instr(notes.search_text, ?)` statement (no
 * FTS tokenizer, no SQL concatenation, no user-supplied regular
 * expressions). The index can always be rebuilt from library/ + derived/.
 */
import { chmodSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ShengjiError } from './errors.js';

/** UI state groups for the list status filter. */
export const STATUS_GROUPS = {
  todo: ['queued', 'transcribed'],
  working: ['transcribing', 'analyzing'],
  ready: ['ready'],
  attention: ['needs_setup', 'failed'],
};

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    title TEXT,
    kind TEXT,
    input_type TEXT,
    state TEXT,
    created_at TEXT,
    created_ms INTEGER,
    duration_ms INTEGER NULL,
    tags_json TEXT,
    error_json TEXT,
    summary_text TEXT,
    search_text TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS note_tags (
    note_id TEXT,
    tag TEXT,
    PRIMARY KEY (note_id, tag)
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    note_id TEXT,
    seq INTEGER,
    field TEXT,
    start_ms INTEGER NULL,
    end_ms INTEGER NULL,
    text TEXT,
    text_norm TEXT,
    PRIMARY KEY (note_id, seq)
  )`,
  'CREATE INDEX IF NOT EXISTS notes_created_idx ON notes (created_ms DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS note_tags_tag_idx ON note_tags (tag)',
].join(';\n');

const INSERT_NOTE_SQL = 'INSERT INTO notes (id, title, kind, input_type, state, created_at, created_ms, duration_ms, tags_json, error_json, summary_text, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const INSERT_TAG_SQL = 'INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)';
const INSERT_DOC_SQL = 'INSERT INTO documents (note_id, seq, field, start_ms, end_ms, text, text_norm) VALUES (?, ?, ?, ?, ?, ?, ?)';

const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 50;
const SNIPPET_MAX = 200;

/** NFKC + lowercase normalization used for both indexed text and query terms. */
export function normalizeSearch(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase();
}

function collectStrings(value, out) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

function analysisText(analysis) {
  if (!analysis || typeof analysis !== 'object' || !analysis.result) return '';
  return collectStrings(analysis.result, []).join('\n');
}

function summaryOf(detail) {
  const result = detail.analysis && typeof detail.analysis === 'object' ? detail.analysis.result : null;
  if (result && typeof result === 'object') {
    for (const key of ['summary', 'gist']) {
      const value = result[key];
      if (typeof value === 'string' && value.trim().length > 0) return value;
    }
  }
  const userText = detail.library && typeof detail.library.userText === 'string' ? detail.library.userText : '';
  if (userText.trim().length > 0) return userText.slice(0, 120);
  return null;
}

/**
 * Build the document rows for one detail: one meta doc (title, tags,
 * userText, flattened current analysis text) followed by one doc per
 * transcript segment (with its global startMs/endMs).
 */
export function buildDocuments(detail) {
  const library = detail.library || {};
  const parts = [];
  if (typeof library.title === 'string' && library.title.length > 0) parts.push(library.title);
  if (Array.isArray(library.tags)) {
    for (const tag of library.tags) {
      if (typeof tag === 'string' && tag.length > 0) parts.push(tag);
    }
  }
  if (typeof library.userText === 'string' && library.userText.length > 0) parts.push(library.userText);
  const analysis = analysisText(detail.analysis);
  if (analysis.length > 0) parts.push(analysis);
  const metaText = parts.join('\n');
  const docs = [{
    seq: 0,
    field: 'meta',
    start_ms: null,
    end_ms: null,
    text: metaText,
    text_norm: normalizeSearch(metaText),
  }];
  const segments = detail.transcript && Array.isArray(detail.transcript.segments)
    ? detail.transcript.segments
    : [];
  let seq = 1;
  for (const segment of segments) {
    const text = typeof segment.text === 'string' ? segment.text : '';
    docs.push({
      seq,
      field: 'transcript',
      start_ms: Number.isInteger(segment.startMs) ? segment.startMs : null,
      end_ms: Number.isInteger(segment.endMs) ? segment.endMs : null,
      text,
      text_norm: normalizeSearch(text),
    });
    seq += 1;
  }
  return docs;
}

function buildNoteRow(detail, docs) {
  const library = detail.library || {};
  const manifest = detail.manifest || {};
  const inputType = typeof manifest.inputType === 'string' ? manifest.inputType : null;
  const createdMs = Date.parse(library.createdAt);
  let durationMs = null;
  if (inputType !== 'text') {
    if (detail.transcript && Number.isFinite(detail.transcript.durationMs)) {
      durationMs = detail.transcript.durationMs;
    } else if (manifest.audio && Number.isFinite(manifest.audio.totalDurationMs)) {
      durationMs = manifest.audio.totalDurationMs;
    }
  }
  const tags = [];
  if (Array.isArray(library.tags)) {
    const seen = new Set();
    for (const tag of library.tags) {
      if (typeof tag !== 'string' || tag.length === 0 || seen.has(tag)) continue;
      seen.add(tag);
      tags.push(tag);
    }
  }
  const error = library.processing && library.processing.error !== undefined
    ? library.processing.error
    : null;
  const texts = [typeof library.title === 'string' ? library.title : ''];
  for (const doc of docs) texts.push(doc.text ?? '');
  return {
    id: library.id,
    title: typeof library.title === 'string' ? library.title : null,
    kind: typeof library.kind === 'string' ? library.kind : null,
    input_type: inputType,
    state: library.processing && typeof library.processing.state === 'string'
      ? library.processing.state
      : null,
    created_at: typeof library.createdAt === 'string' ? library.createdAt : null,
    created_ms: Number.isFinite(createdMs) ? createdMs : 0,
    duration_ms: durationMs,
    tags_json: JSON.stringify(tags),
    error_json: error === null ? null : JSON.stringify(error),
    summary_text: summaryOf(detail),
    search_text: normalizeSearch(texts.join('\n')),
  };
}

function queryTerms(raw) {
  const normalized = raw.trim().normalize('NFKC').toLowerCase();
  if (normalized.length === 0) return [];
  const seen = new Set();
  const terms = [];
  for (const part of normalized.split(/\s+/)) {
    if (part.length === 0) continue;
    const term = part.slice(0, 64);
    if (seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length === 8) break;
  }
  return terms;
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeLimit(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  return i < 0 ? 0 : i;
}

function normalizeOffset(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const i = Math.trunc(n);
  return i < 0 ? 0 : i;
}

function parseJsonColumn(text, fallback) {
  if (typeof text !== 'string') return fallback;
  try {
    const value = JSON.parse(text);
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

/**
 * Map a [start, end) range of the normalized text back to the original text.
 * Returns null when normalization changed the text shape in a way the
 * per-code-point map cannot reproduce (caller then snippets normalized text).
 */
function mapNormalizedRange(text, norm, start, end) {
  if (text === norm || text.length === norm.length) return { start, end };
  let built = '';
  const starts = [];
  const ends = [];
  let pos = 0;
  for (const ch of text) {
    const n = ch.normalize('NFKC').toLowerCase();
    for (let k = 0; k < n.length; k += 1) {
      starts[built.length + k] = pos;
      ends[built.length + k] = pos + ch.length;
    }
    built += n;
    pos += ch.length;
  }
  if (built !== norm) return null;
  const s = starts[start];
  const e = ends[end - 1];
  if (s === undefined || e === undefined) return null;
  return { start: s, end: e };
}

function makeTextSnippet(doc, terms) {
  const text = typeof doc.text === 'string' ? doc.text : '';
  const norm = typeof doc.text_norm === 'string' ? doc.text_norm : normalizeSearch(text);
  let first = -1;
  let hitLength = 0;
  for (const term of terms) {
    const idx = norm.indexOf(term);
    if (idx < 0) continue;
    if (first < 0 || idx < first) {
      first = idx;
      hitLength = term.length;
    }
  }
  if (first < 0) return null;
  let source = text;
  let mapped = mapNormalizedRange(text, norm, first, first + hitLength);
  if (mapped === null) {
    source = norm;
    mapped = { start: first, end: first + hitLength };
  }
  let start = Math.max(0, mapped.start - SNIPPET_BEFORE);
  let end = Math.min(source.length, mapped.end + SNIPPET_AFTER);
  if (end - start > SNIPPET_MAX - 2) end = start + SNIPPET_MAX - 2;
  let out = (start > 0 ? '…' : '') + source.slice(start, end) + (end < source.length ? '…' : '');
  if (out.length > SNIPPET_MAX) out = out.slice(0, SNIPPET_MAX);
  return {
    text: out,
    startMs: doc.field === 'transcript' && doc.start_ms !== null && doc.start_ms !== undefined
      ? doc.start_ms
      : null,
    endMs: doc.field === 'transcript' && doc.end_ms !== null && doc.end_ms !== undefined
      ? doc.end_ms
      : null,
  };
}

function summarySnippet(summaryText) {
  if (typeof summaryText !== 'string' || summaryText.length === 0) return null;
  return { text: summaryText, startMs: null, endMs: null };
}

export class SearchIndex {
  #db = null;

  constructor(vaultPath) {
    this.vaultPath = vaultPath;
    this.dbPath = join(vaultPath, 'index', 'shengji.sqlite');
  }

  /** Open (or create) the index database and ensure its schema exists. */
  open() {
    if (this.#db !== null) return this;
    // Never create the Vault (or its ancestors) from the index layer: only
    // an existing Vault may gain the index/ subdirectory and the sqlite file.
    let vaultInfo = null;
    try {
      vaultInfo = statSync(this.vaultPath);
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
    }
    if (vaultInfo === null || !vaultInfo.isDirectory()) {
      throw new ShengjiError('VAULT_MISSING', `Vault not found: ${this.vaultPath}`, 503);
    }
    mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.dbPath);
    try {
      // The index holds transcript/notes text: always enforce 0600, also for
      // a pre-existing file whose mode is wider.
      chmodSync(this.dbPath, 0o600);
      db.exec(SCHEMA_SQL);
    } catch (error) {
      try { db.close(); } catch {}
      throw error;
    }
    this.#db = db;
    return this;
  }

  close() {
    const db = this.#db;
    this.#db = null;
    if (db !== null) {
      try { db.close(); } catch {}
    }
  }

  #ensureOpen() {
    if (this.#db === null) {
      this.open();
      return;
    }
    // A deleted index file is recreated on the next access (then rebuilt).
    if (!existsSync(this.dbPath)) {
      this.close();
      this.open();
    }
  }

  #discardDatabase() {
    this.close();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try {
        unlinkSync(this.dbPath + suffix);
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
      }
    }
  }

  #insertDetail(detail, insertNote, insertTag, insertDoc) {
    const docs = buildDocuments(detail);
    const row = buildNoteRow(detail, docs);
    insertNote.run(
      row.id, row.title, row.kind, row.input_type, row.state, row.created_at,
      row.created_ms, row.duration_ms, row.tags_json, row.error_json,
      row.summary_text, row.search_text,
    );
    for (const tag of JSON.parse(row.tags_json)) insertTag.run(row.id, tag);
    for (const doc of docs) {
      insertDoc.run(row.id, doc.seq, doc.field, doc.start_ms, doc.end_ms, doc.text, doc.text_norm);
    }
  }

  #writeAll(details) {
    const db = this.#db;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM documents');
      db.exec('DELETE FROM note_tags');
      db.exec('DELETE FROM notes');
      const insertNote = db.prepare(INSERT_NOTE_SQL);
      const insertTag = db.prepare(INSERT_TAG_SQL);
      const insertDoc = db.prepare(INSERT_DOC_SQL);
      for (const detail of details) this.#insertDetail(detail, insertNote, insertTag, insertDoc);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  /**
   * Full rebuild in one transaction: DELETE every table, then insert all
   * details. A corrupt or missing database file is recreated once.
   */
  rebuild(details = []) {
    const list = Array.isArray(details) ? details : [];
    try {
      this.#ensureOpen();
      this.#writeAll(list);
      return list.length;
    } catch (error) {
      try {
        this.#discardDatabase();
        this.open();
      } catch {
        throw error;
      }
      this.#writeAll(list);
      return list.length;
    }
  }

  /** Replace one note's rows (notes, tags, documents) transactionally. */
  upsert(detail) {
    this.#ensureOpen();
    const id = detail.library.id;
    const db = this.#db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const delDocs = db.prepare('DELETE FROM documents WHERE note_id = ?');
      delDocs.run(id);
      db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(id);
      db.prepare('DELETE FROM notes WHERE id = ?').run(id);
      this.#insertDetail(
        detail,
        db.prepare(INSERT_NOTE_SQL),
        db.prepare(INSERT_TAG_SQL),
        db.prepare(INSERT_DOC_SQL),
      );
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  /** Remove one note from notes, note_tags and documents. Idempotent. */
  remove(id) {
    this.#ensureOpen();
    const db = this.#db;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM documents WHERE note_id = ?').run(id);
      db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(id);
      db.prepare('DELETE FROM notes WHERE id = ?').run(id);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  #snippetFor(row, terms) {
    const docs = this.#db.prepare(
      'SELECT seq, field, start_ms, end_ms, text, text_norm FROM documents WHERE note_id = ? ORDER BY seq ASC',
    ).all(row.id);
    let best = null;
    for (const doc of docs) {
      let hits = 0;
      for (const term of terms) {
        if (doc.text_norm.indexOf(term) >= 0) hits += 1;
      }
      if (hits === 0) continue;
      const all = hits === terms.length;
      if (best === null) {
        best = { doc, hits, all };
        continue;
      }
      let better = false;
      if (all !== best.all) {
        better = all;
      } else if (hits !== best.hits) {
        better = hits > best.hits;
      } else {
        const transcript = doc.field === 'transcript';
        const bestTranscript = best.doc.field === 'transcript';
        if (transcript !== bestTranscript) better = transcript;
        else better = doc.seq < best.doc.seq;
      }
      if (better) best = { doc, hits, all };
    }
    if (best === null) return summarySnippet(row.summary_text);
    const snippet = makeTextSnippet(best.doc, terms);
    return snippet === null ? summarySnippet(row.summary_text) : snippet;
  }

  #toItem(row, terms) {
    const snippet = terms.length === 0
      ? summarySnippet(row.summary_text)
      : this.#snippetFor(row, terms);
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      inputType: row.input_type,
      createdAt: row.created_at,
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : row.duration_ms,
      state: row.state,
      error: row.error_json === null ? null : parseJsonColumn(row.error_json, null),
      tags: parseJsonColumn(row.tags_json, []),
      snippet,
    };
  }

  /**
   * Filtered, searched list. Every whitespace-separated term must occur as a
   * literal substring of notes.search_text (AND); empty query imposes no
   * search constraint. Returns {total, items}.
   */
  query(params = {}) {
    const p = params && typeof params === 'object' ? params : {};
    this.#ensureOpen();
    const terms = queryTerms(typeof p.query === 'string' ? p.query : '');
    const kind = typeof p.kind === 'string' && p.kind.length > 0 ? p.kind : null;
    const inputType = typeof p.inputType === 'string' && p.inputType.length > 0 ? p.inputType : null;
    let states = p.states;
    if (typeof states === 'string') states = [states];
    if (!Array.isArray(states)) states = null;
    if (states !== null) states = states.filter((s) => typeof s === 'string' && s.length > 0);
    if (states !== null && states.length === 0) states = null;
    const tag = typeof p.tag === 'string' && p.tag.length > 0 ? p.tag : null;
    const fromMs = toFiniteNumberOrNull(p.fromMs);
    const toMs = toFiniteNumberOrNull(p.toMs);
    const limit = normalizeLimit(p.limit, 20);
    const offset = normalizeOffset(p.offset);

    const clauses = [];
    const values = [];
    for (const term of terms) {
      clauses.push('instr(notes.search_text, ?) > 0');
      values.push(term);
    }
    if (kind !== null) {
      clauses.push('notes.kind = ?');
      values.push(kind);
    }
    if (inputType !== null) {
      clauses.push('notes.input_type = ?');
      values.push(inputType);
    }
    if (states !== null) {
      clauses.push('notes.state IN (' + states.map(() => '?').join(', ') + ')');
      values.push(...states);
    }
    if (tag !== null) {
      clauses.push('EXISTS (SELECT 1 FROM note_tags WHERE note_tags.note_id = notes.id AND note_tags.tag = ?)');
      values.push(tag);
    }
    if (fromMs !== null) {
      clauses.push('notes.created_ms >= ?');
      values.push(fromMs);
    }
    if (toMs !== null) {
      clauses.push('notes.created_ms <= ?');
      values.push(toMs);
    }
    const where = clauses.length > 0 ? ' WHERE ' + clauses.join(' AND ') : '';
    const totalRow = this.#db.prepare('SELECT COUNT(*) AS total FROM notes' + where).get(...values);
    const total = Number(totalRow.total);
    const rows = this.#db.prepare(
      'SELECT id, title, kind, input_type, state, created_at, duration_ms, tags_json, error_json, summary_text FROM notes'
      + where + ' ORDER BY created_ms DESC, id DESC LIMIT ? OFFSET ?',
    ).all(...values, limit, offset);
    const items = rows.map((row) => this.#toItem(row, terms));
    return { total, items };
  }
}
