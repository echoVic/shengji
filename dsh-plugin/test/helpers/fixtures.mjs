// Shared test fixtures for the frozen Shengji v1 contract.
// Defaults mirror contracts/fixtures/*.json exactly; see test/fixtures.md.

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePcm, manifestForPcm, writeChunkedAudio } from './pcm.mjs';

const MEETING_MANIFEST = {
  schemaVersion: 1,
  id: 'r-1797325512000-a1b2c3d4',
  kindIntent: 'meeting',
  inputType: 'audio',
  createdAt: '2026-12-15T09:05:12.000Z',
  endedAt: '2026-12-15T09:05:54.345Z',
  text: '',
  recovered: false,
  audio: {
    codec: 'pcm_s16le',
    sampleRateHz: 16000,
    channels: 1,
    totalDurationMs: 42345,
    chunks: [
      { index: 1, file: 'audio/000001.wav', startMs: 0, durationMs: 30000, bytes: 960044 },
      { index: 2, file: 'audio/000002.wav', startMs: 30000, durationMs: 12345, bytes: 395084 },
    ],
  },
  markers: [
    { atMs: 17000, text: '先算成本' },
    { atMs: 31000, text: '' },
  ],
  capture: { deviceName: 'MacBook 麦克风' },
};

const TEXT_MANIFEST = {
  schemaVersion: 1,
  id: 'r-1797325812000-c3d4e5f6',
  kindIntent: 'idea',
  inputType: 'text',
  createdAt: '2026-12-15T09:10:12.000Z',
  endedAt: null,
  text: '把评审改成异步：先在文档里评论 48 小时，再开会只讨论分歧。',
  recovered: false,
  audio: null,
  markers: [],
  capture: null,
};

const LIBRARY = {
  schemaVersion: 1,
  id: 'r-1797325512000-a1b2c3d4',
  title: '会议录音 · 12月15日 16:05',
  titleEdited: false,
  kind: 'meeting',
  tags: [],
  userText: '',
  createdAt: '2026-12-15T09:05:12.000Z',
  updatedAt: '2026-12-15T09:10:01.000Z',
  processing: { state: 'ready', error: null },
  current: { transcript: 1, analysis: 1 },
};

export function audioManifest(overrides = {}) {
  return { ...structuredClone(MEETING_MANIFEST), ...overrides };
}

export function textManifest(overrides = {}) {
  return { ...structuredClone(TEXT_MANIFEST), ...overrides };
}

export function libraryDoc(overrides = {}) {
  return { ...structuredClone(LIBRARY), ...overrides };
}

export function meetingResult(overrides = {}) {
  return {
    titleSuggestion: '定价会',
    summary: '团队讨论了定价方案与下一步。',
    chapters: [{ title: '开场', startMs: 0 }],
    decisions: [{ text: '先做本地优先版本', atMs: 1000 }],
    actionItems: [{ task: '整理报价单', owner: null, due: null, atMs: 2000 }],
    openQuestions: [{ text: '是否需要年付折扣？', atMs: 3000 }],
    risks: [{ text: '成本估算尚未验证', atMs: 4000 }],
    highlights: [{ text: '先算成本', atMs: 17000 }],
    tags: ['定价'],
    ...overrides,
  };
}

export function ideaResult(overrides = {}) {
  return {
    titleSuggestion: '异步评审',
    gist: '把评审改成异步，先评论再开会。',
    keyPoints: ['先在文档里评论 48 小时'],
    nextSteps: ['再开会只讨论分歧'],
    openQuestions: ['评论由谁汇总？'],
    quotes: [{ text: '先开会只讨论分歧', startMs: 30000 }],
    tags: ['协作'],
    ...overrides,
  };
}

export function transcriptDoc(overrides = {}) {
  const base = {
    schemaVersion: 1,
    id: 'r-1797325512000-a1b2c3d4',
    revision: 1,
    createdAt: '2026-12-15T09:11:00.000Z',
    provider: { id: 'sensevoice-local', location: 'host-local' },
    durationMs: 42345,
    segments: [
      { index: 0, startMs: 0, endMs: 30000, text: '先算成本再定价。', speakerId: null },
      { index: 1, startMs: 30000, endMs: 42345, text: '下周给报价。', speakerId: null },
    ],
  };
  return { ...base, ...overrides };
}

export function analysisDoc(overrides = {}) {
  const base = {
    schemaVersion: 1,
    id: 'r-1797325512000-a1b2c3d4',
    revision: 1,
    template: 'meeting',
    createdAt: '2026-12-15T09:12:00.000Z',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    result: meetingResult(),
  };
  return { ...base, ...overrides };
}

// --- Vault tree and intake seed helpers (Task 2) ---

export const VAULT_LAYOUT_DIRS = Object.freeze(['library', 'index', '.state', '.tmp', '.trash', 'inbox']);

// Creates a fresh temp vault with the six DSH layout directories, registers
// cleanup on the node:test context when provided, and returns the vault path.
export async function makeVaultTree(t, { layout = true } = {}) {
  const vault = await mkdtemp(join(tmpdir(), 'shengji-vault-'));
  if (layout) {
    for (const name of VAULT_LAYOUT_DIRS) await mkdir(join(vault, name), { mode: 0o700 });
  }
  if (t && typeof t.after === 'function') {
    t.after(() => rm(vault, { recursive: true, force: true }));
  }
  return vault;
}

// A meeting manifest that always renders as 16:05 in the host's local zone,
// independent of the machine timezone running the tests.
export function localMeetingManifest(overrides = {}) {
  const local = new Date(2026, 11, 15, 16, 5, 12);
  const ms = String(local.getTime()).padStart(13, '0');
  return audioManifest({ id: `r-${ms}-a1b2c3d4`, createdAt: local.toISOString(), ...overrides });
}

export async function seedEmptyVault(t) {
  const vault = await makeVaultTree(t);
  return { vault };
}

function meetingSeed(vault, manifest) {
  const id = manifest.id;
  return {
    vault,
    id,
    manifest,
    inbox: join(vault, 'inbox'),
    inboxDir: join(vault, 'inbox', id),
    inboxManifestPath: join(vault, 'inbox', id, 'manifest.json'),
    libraryDir: join(vault, 'library', id),
    libraryPath: join(vault, 'library', id, 'library.json'),
    sourceDir: join(vault, 'library', id, 'source'),
    sourceManifestPath: join(vault, 'library', id, 'source', 'manifest.json'),
  };
}

export async function seedInboxMeeting(t, { manifest = localMeetingManifest() } = {}) {
  const vault = await makeVaultTree(t);
  const seed = meetingSeed(vault, manifest);
  await mkdir(seed.inboxDir, { recursive: true, mode: 0o700 });
  await writeFile(seed.inboxManifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  return seed;
}

export async function seedHalfMovedMeeting(t, { manifest = localMeetingManifest() } = {}) {
  const vault = await makeVaultTree(t);
  const seed = meetingSeed(vault, manifest);
  await mkdir(seed.sourceDir, { recursive: true, mode: 0o700 });
  await writeFile(seed.sourceManifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  return seed;
}

export async function seedInboxWithSchema(t, schemaVersion) {
  const manifest = audioManifest({ schemaVersion });
  return seedInboxMeeting(t, { manifest });
}


// --- RecordStore / ProcessingQueue / ShengjiService fixtures (Task 5) ---

/** Build a minimal valid library.json for a manifest. */
export function libraryDocFor(manifest, overrides = {}) {
  const isText = manifest.inputType === 'text';
  const base = {
    schemaVersion: 1,
    id: manifest.id,
    title: isText
      ? '文字便签 · 12月15日 17:10'
      : manifest.kindIntent === 'meeting'
        ? '会议录音 · 12月15日 16:05'
        : '灵感 · 12月15日 16:05',
    titleEdited: false,
    kind: manifest.kindIntent,
    tags: [],
    userText: isText ? manifest.text : '',
    createdAt: manifest.createdAt,
    updatedAt: manifest.createdAt,
    processing: { state: 'queued', error: null },
    current: { transcript: null, analysis: null },
  };
  return { ...base, ...overrides };
}

/** Seed an audio record directly into an existing vault's library/. */
export async function seedAudioRecord(vault, {
  durationMs = 30000,
  manifest: manifestOverrides = {},
  library: libraryOverrides = {},
} = {}) {
  const pcm = makePcm(durationMs);
  const manifest = { ...manifestForPcm(pcm), ...manifestOverrides };
  const id = manifest.id;
  const dir = join(vault, 'library', id);
  const sourceDir = join(dir, 'source');
  await mkdir(sourceDir, { recursive: true, mode: 0o700 });
  await writeFile(join(sourceDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await writeChunkedAudio(sourceDir, manifest, pcm);
  const library = libraryDocFor(manifest, libraryOverrides);
  await writeFile(join(dir, 'library.json'), JSON.stringify(library, null, 2) + '\n', { mode: 0o600 });
  return { id, manifest, library, pcm, dir, sourceDir };
}

/** Seed a text record directly into an existing vault's library/. */
export async function seedTextRecord(vault, {
  manifest: manifestOverrides = {},
  library: libraryOverrides = {},
} = {}) {
  const manifest = { ...textManifest(), ...manifestOverrides };
  const id = manifest.id;
  const dir = join(vault, 'library', id);
  const sourceDir = join(dir, 'source');
  await mkdir(sourceDir, { recursive: true, mode: 0o700 });
  await writeFile(join(sourceDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  const library = libraryDocFor(manifest, libraryOverrides);
  await writeFile(join(dir, 'library.json'), JSON.stringify(library, null, 2) + '\n', { mode: 0o600 });
  return { id, manifest, library, dir, sourceDir };
}

/** Seed a complete audio inbox entry (manifest + WAV chunks) into a vault. */
export async function seedInboxAudio(vault, { durationMs = 1000, manifest: manifestOverrides = {} } = {}) {
  const pcm = makePcm(durationMs);
  const manifest = { ...manifestForPcm(pcm), ...manifestOverrides };
  const id = manifest.id;
  const dir = join(vault, 'inbox', id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await writeChunkedAudio(dir, manifest, pcm);
  return { id, manifest, dir, pcm };
}

/** A minimal speechToText service double (snapshot/resolve/transcribe). */
export function fakeSpeechService({ text = '文本', snapshot } = {}) {
  const calls = [];
  return {
    calls,
    snapshot() {
      return structuredClone(snapshot ?? {
        providers: [{
          id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', preparation: { phase: 'ready' },
        }],
      });
    },
    resolve(request) {
      return { providerId: request.providerId, language: request.language, audio: request.audio };
    },
    async transcribe(spec, signal) {
      calls.push({ spec, signal });
      return typeof text === 'function' ? { text: text(calls.length) } : { text };
    },
  };
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export async function waitUntil(predicate, timeoutMs = 2000, stepMs = 10) {
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}
