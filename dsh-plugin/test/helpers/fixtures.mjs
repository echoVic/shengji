// Shared test fixtures for the frozen Shengji v1 contract.
// Defaults mirror contracts/fixtures/*.json exactly; see test/fixtures.md.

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
