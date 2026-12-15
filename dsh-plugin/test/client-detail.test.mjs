
/**
 * Task 9 detail test: boots lib/client.js in a vm with a stateful fake React
 * double, a stateful detail/audio backend and a fake AudioContext so the
 * detail, edit, consent, action, polling and chunked playback surfaces can
 * be asserted without a browser or a real audio device.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CLIENT_SOURCE = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8');

const AUDIO_ID = 'r-1797325512000-a1b2c3d4';
const TEXT_ID = 'r-1797325812000-c3d4e5f6';

function meetingAnalysis() {
  return {
    schemaVersion: 1,
    id: AUDIO_ID,
    revision: 1,
    template: 'meeting',
    createdAt: '2026-12-15T09:12:00.000Z',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    result: {
      titleSuggestion: '定价会',
      summary: '团队讨论了定价方案与下一步。',
      chapters: [
        { title: '开场', startMs: 0 },
        { title: '成本', startMs: 10000 },
      ],
      decisions: [{ text: '先做本地优先版本', atMs: 1000 }],
      actionItems: [
        { task: '整理报价单', owner: null, due: null, atMs: 2000 },
        { task: '确认折扣', owner: '小王', due: '周五', atMs: 3000 },
      ],
      openQuestions: [{ text: '是否需要年付折扣？', atMs: 3000 }],
      risks: [{ text: '成本估算尚未验证', atMs: 4000 }],
      highlights: [{ text: '先算成本', atMs: 17000 }],
      tags: ['定价'],
    },
  };
}

function ideaAnalysis() {
  return {
    schemaVersion: 1,
    id: TEXT_ID,
    revision: 1,
    template: 'idea',
    createdAt: '2026-12-15T09:12:00.000Z',
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    result: {
      titleSuggestion: '异步评审',
      gist: '把评审改成异步。',
      keyPoints: ['先评论 48 小时', '只讨论分歧'],
      nextSteps: ['更新评审模板'],
      openQuestions: ['哪些讨论必须同步？'],
      quotes: [{ text: '再开会只讨论分歧', startMs: null }],
      tags: ['流程'],
    },
  };
}

function audioDetail() {
  return {
    library: {
      schemaVersion: 1,
      id: AUDIO_ID,
      title: '定价会',
      titleEdited: false,
      kind: 'meeting',
      tags: ['定价', '产品'],
      userText: '',
      createdAt: '2026-12-15T09:05:12.000Z',
      updatedAt: '2026-12-15T09:10:01.000Z',
      processing: { state: 'ready', error: null },
      current: { transcript: 1, analysis: 1 },
    },
    manifest: {
      schemaVersion: 1,
      id: AUDIO_ID,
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
        totalDurationMs: 45000,
        chunks: [
          { index: 1, file: 'audio/000001.wav', startMs: 0, durationMs: 30000, bytes: 960044 },
          { index: 2, file: 'audio/000002.wav', startMs: 30000, durationMs: 15000, bytes: 480044 },
        ],
      },
      markers: [
        { atMs: 17000, text: '先算成本' },
        { atMs: 31000, text: '讲报价' },
      ],
      capture: { deviceName: 'MacBook 麦克风' },
    },
    transcript: {
      schemaVersion: 1,
      id: AUDIO_ID,
      revision: 1,
      createdAt: '2026-12-15T09:12:00.000Z',
      provider: { id: 'sensevoice-local', location: 'host-local' },
      durationMs: 45000,
      segments: [
        { index: 0, startMs: 0, endMs: 8000, text: '今天讨论定价。', speakerId: null },
        { index: 1, startMs: 10000, endMs: 20000, text: '先算成本。', speakerId: null },
        { index: 2, startMs: 31000, endMs: 44000, text: '然后是年付方案。', speakerId: null },
      ],
    },
    analysis: meetingAnalysis(),
    revisions: { transcript: [], analysis: [] },
  };
}

function textDetail() {
  const body = '把评审改成异步：先在文档里评论 48 小时，再开会只讨论分歧。';
  return {
    library: {
      schemaVersion: 1,
      id: TEXT_ID,
      title: '异步评审便签',
      titleEdited: false,
      kind: 'idea',
      tags: ['流程'],
      userText: body,
      createdAt: '2026-12-15T09:10:12.000Z',
      updatedAt: '2026-12-15T09:10:12.000Z',
      processing: { state: 'ready', error: null },
      current: { transcript: null, analysis: 1 },
    },
    manifest: {
      schemaVersion: 1,
      id: TEXT_ID,
      kindIntent: 'idea',
      inputType: 'text',
      createdAt: '2026-12-15T09:10:12.000Z',
      endedAt: null,
      text: body,
      recovered: false,
      audio: null,
      markers: [],
      capture: null,
    },
    transcript: null,
    analysis: ideaAnalysis(),
    revisions: { transcript: [], analysis: [] },
  };
}

function baseStatus(overrides = {}) {
  return Object.assign({
    ok: true,
    vault: { path: '/tmp/fake-vault', exists: true, writable: true, bytes: 1200, fileCount: 3 },
    settings: { schemaVersion: 1, speechProvider: 'local', autoAnalyze: false, analysisConsentAt: null },
    speech: { selected: 'local', ready: true, provider: null, providers: [] },
    model: { provider: 'deepseek-official', model: 'deepseek-chat' },
    counts: { total: 2, todo: 0, working: 0, ready: 2, attention: 0 },
    issues: [],
  }, overrides);
}

function summaryOf(detail) {
  const lib = detail.library;
  return {
    id: lib.id,
    title: lib.title,
    kind: lib.kind,
    inputType: detail.manifest.inputType,
    createdAt: lib.createdAt,
    durationMs: detail.manifest.audio ? detail.manifest.audio.totalDurationMs : null,
    state: lib.processing.state,
    error: lib.processing.error,
    tags: lib.tags,
    snippet: { text: lib.userText || '', startMs: null, endMs: null },
  };
}

function errorBody(code, message) {
  return { ok: false, error: { code, message } };
}

function createDetailBackend(initial = {}) {
  const state = {
    details: initial.details || { [AUDIO_ID]: audioDetail(), [TEXT_ID]: textDetail() },
    status: initial.status || baseStatus(),
    requests: [],
    chunkRequests: [],
    updateMetaBodies: [],
    setKindBodies: [],
    analyzeBodies: [],
    retranscribeBodies: [],
    deleteBodies: [],
    rebuildBodies: [],
    detailGets: 0,
    pendingStaleDetails: [],
    lagAnalyzeState: false,
    analyzeSetsQueued: false,
    failChunk: false,
    setKindConsentErrors: 0,
    analyzeConsentErrors: 0,
  };

  function payloadFor(request) {
    const parsed = new URL(request.url, 'http://localhost/');
    const action = parsed.searchParams.get('action');
    if (request.method === 'GET' && action === 'status') {
      return { status: 200, body: state.status };
    }
    if (request.method === 'GET' && action === 'list') {
      const items = Object.keys(state.details).map((id) => summaryOf(state.details[id]));
      return { status: 200, body: { ok: true, total: items.length, items } };
    }
    if (request.method === 'GET' && action === 'detail') {
      state.detailGets += 1;
      if (state.pendingStaleDetails.length > 0) {
        return { status: 200, body: { ok: true, detail: state.pendingStaleDetails.shift() } };
      }
      const detail = state.details[parsed.searchParams.get('id')];
      if (!detail) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      return { status: 200, body: { ok: true, detail: structuredClone(detail) } };
    }
    if (request.method === 'GET' && action === 'audioChunk') {
      const id = parsed.searchParams.get('id');
      const index = Number(parsed.searchParams.get('index'));
      state.chunkRequests.push({ id, index });
      if (state.failChunk) return { status: 500, body: errorBody('chunk_failed', 'Audio chunk failed to load.') };
      const detail = state.details[id];
      const chunks = detail && detail.manifest.audio ? detail.manifest.audio.chunks : [];
      const chunk = chunks.find((candidate) => candidate.index === index);
      if (!chunk) return { status: 404, body: errorBody('not_found', 'Audio chunk not found.') };
      return { status: 200, body: null, bytes: new Uint8Array([index, 0, 1, 2, 3]) };
    }
    if (request.method !== 'POST') return { status: 400, body: errorBody('unknown_action', 'Unknown action: ' + String(action)) };
    const body = request.body || {};
    const detail = state.details[body.id];
    const consentMissing = state.status.settings.analysisConsentAt === null;
    if (action === 'updateMeta') {
      if (!detail) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      state.updateMetaBodies.push(body);
      const patch = Object.assign({}, body);
      delete patch.id;
      Object.assign(detail.library, patch);
      detail.library.updatedAt = '2026-12-15T11:00:00.000Z';
      return { status: 200, body: { ok: true, detail: structuredClone(detail) } };
    }
    if (action === 'setKind') {
      if (!detail) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      state.setKindBodies.push(body);
      if (state.setKindConsentErrors > 0) {
        state.setKindConsentErrors -= 1;
        return { status: 409, body: errorBody('consent_required', 'Explicit consent is required.') };
      }
      if (consentMissing && body.consent !== true) return { status: 409, body: errorBody('consent_required', 'Explicit consent is required.') };
      if (consentMissing) state.status.settings.analysisConsentAt = '2026-12-15T11:00:00.000Z';
      detail.library.kind = body.kind;
      detail.library.processing.state = 'analyzing';
      return { status: 200, body: { ok: true, queued: true } };
    }
    if (action === 'analyze') {
      if (!detail) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      state.analyzeBodies.push(body);
      if (state.analyzeConsentErrors > 0) {
        state.analyzeConsentErrors -= 1;
        return { status: 409, body: errorBody('consent_required', 'Explicit consent is required.') };
      }
      if (consentMissing && body.consent !== true) return { status: 409, body: errorBody('consent_required', 'Explicit consent is required.') };
      if (consentMissing) state.status.settings.analysisConsentAt = '2026-12-15T11:00:00.000Z';
      if (state.lagAnalyzeState === true) state.pendingStaleDetails.push(structuredClone(detail));
      detail.library.processing.state = state.analyzeSetsQueued === true ? 'queued' : 'analyzing';
      detail.library.processing.error = null;
      return { status: 200, body: { ok: true, queued: true } };
    }
    if (action === 'retranscribe') {
      if (!detail) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      state.retranscribeBodies.push(body);
      detail.library.processing.state = 'transcribing';
      detail.library.processing.error = null;
      return { status: 200, body: { ok: true, queued: true } };
    }
    if (action === 'rebuildIndex') {
      state.rebuildBodies.push(body);
      return { status: 200, body: { ok: true, count: Object.keys(state.details).length } };
    }
    if (action === 'delete') {
      state.deleteBodies.push(body);
      if (body.confirm !== true) return { status: 400, body: errorBody('confirmation_required', 'Deletion requires confirm:true.') };
      if (!state.details[body.id]) return { status: 404, body: errorBody('not_found', 'Record not found.') };
      delete state.details[body.id];
      return { status: 200, body: { ok: true } };
    }
    return { status: 400, body: errorBody('unknown_action', 'Unknown action: ' + String(action)) };
  }

  async function fetch(url, init) {
    const request = {
      url: String(url),
      method: init && init.method ? init.method : 'GET',
      body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null,
    };
    state.requests.push(request);
    const result = payloadFor(request);
    if (result.bytes) {
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        async json() { return result.body; },
        async arrayBuffer() {
          return result.bytes.buffer.slice(result.bytes.byteOffset, result.bytes.byteOffset + result.bytes.byteLength);
        },
      };
    }
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      async json() { return result.body; },
    };
  }

  return { state, fetch };
}

function makeFakeAudioContext() {
  const contexts = [];
  class FakeSource {
    constructor() {
      this.started = [];
      this.stopped = false;
      this.buffer = null;
      this.destination = null;
    }
    connect(destination) { this.destination = destination; }
    start(when, offset) { this.started.push({ when, offset: offset || 0 }); }
    stop() { this.stopped = true; }
  }
  class FakeAudioContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'running';
      this.destination = { __fake: true };
      this.sources = [];
      this.suspendCalls = 0;
      this.resumeCalls = 0;
      this.closeCalls = 0;
      this.decodeCalls = 0;
      contexts.push(this);
    }
    createBufferSource() {
      const source = new FakeSource();
      this.sources.push(source);
      return source;
    }
    async decodeAudioData(bytes) {
      this.decodeCalls += 1;
      return { __decodedByteLength: bytes.byteLength };
    }
    async suspend() { this.suspendCalls += 1; this.state = 'suspended'; }
    async resume() { this.resumeCalls += 1; this.state = 'running'; }
    async close() { this.closeCalls += 1; this.state = 'closed'; }
  }
  return { FakeAudioContext, contexts };
}

/**
 * Minimal but stateful React double (same shape as client.test.mjs).
 */
function reactDouble() {
  const instances = new Map();
  let current = null;
  let dirty = false;

  const sameDeps = (left, right) => left !== undefined && right !== undefined
    && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]));

  function useSlot() {
    const instance = current;
    const index = instance.cursor;
    instance.cursor += 1;
    return [instance, index];
  }

  function createElement(type, props, ...children) {
    return {
      type,
      props: Object.assign({}, props === null || props === undefined ? {} : props, {
        children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children,
      }),
    };
  }

  class Component {
    constructor(props) {
      this.props = props;
      this.state = {};
    }
    setState(patch) {
      this.state = Object.assign({}, this.state, typeof patch === 'function' ? patch(this.state) : patch);
      dirty = true;
    }
  }

  const React = {
    createElement,
    Component,
    useState(initial) {
      const [instance, index] = useSlot();
      if (!(index in instance.hooks)) {
        instance.hooks[index] = typeof initial === 'function' ? initial() : initial;
      }
      const set = (next) => {
        const value = typeof next === 'function' ? next(instance.hooks[index]) : next;
        if (Object.is(value, instance.hooks[index])) return;
        instance.hooks[index] = value;
        dirty = true;
      };
      return [instance.hooks[index], set];
    },
    useMemo(factory, deps) {
      const [instance, index] = useSlot();
      const slot = instance.memos[index];
      if (slot !== undefined && sameDeps(slot.deps, deps)) return slot.value;
      const value = factory();
      instance.memos[index] = { deps, value };
      return value;
    },
    useCallback(callback, deps) {
      return React.useMemo(() => callback, deps);
    },
    useRef(initial) {
      const [instance, index] = useSlot();
      if (!(index in instance.refs)) instance.refs[index] = { current: initial };
      return instance.refs[index];
    },
    useEffect(callback, deps) {
      const [instance, index] = useSlot();
      instance.pending.push({ index, callback, deps });
    },
  };

  function renderElement(element) {
    if (element === null || element === undefined) return null;
    if (typeof element === 'string' || typeof element === 'number') return element;
    if (Array.isArray(element)) return element.map(renderElement);
    const isClass = typeof element.type === 'function'
      && element.type.prototype !== undefined
      && typeof element.type.prototype.render === 'function';
    if (isClass) {
      const key = element.type.name + ':class';
      let instance = instances.get(key);
      if (instance === undefined) {
        instance = new element.type(element.props);
        instance.pending = instance.pending || [];
        instance.effects = instance.effects || {};
        instances.set(key, instance);
      }
      instance.props = element.props;
      return renderElement(instance.render());
    }
    if (typeof element.type === 'function') {
      const key = element.type.name;
      let instance = instances.get(key);
      if (instance === undefined) {
        instance = { hooks: [], memos: {}, refs: {}, cursor: 0, pending: [], effects: {} };
        instances.set(key, instance);
      }
      const outer = current;
      current = instance;
      instance.cursor = 0;
      let rendered;
      try {
        rendered = element.type(element.props);
      } finally {
        current = outer;
      }
      return renderElement(rendered);
    }
    const props = Object.assign({}, element.props);
    const children = props.children;
    delete props.children;
    if (children !== undefined) props.children = renderElement(children);
    return { type: element.type, props };
  }

  async function runEffects() {
    for (const instance of instances.values()) {
      const pending = instance.pending;
      instance.pending = [];
      for (const effect of pending) {
        if (!(effect.index in instance.effects) || !sameDeps(instance.effects[effect.index].deps, effect.deps)) {
          const previous = instance.effects[effect.index];
          if (previous !== undefined && typeof previous.cleanup === 'function') previous.cleanup();
          const cleanup = effect.callback();
          instance.effects[effect.index] = { deps: effect.deps, cleanup };
        }
      }
    }
  }

  async function settle(component, props) {
    let tree = null;
    for (let iteration = 0; iteration < 120; iteration += 1) {
      dirty = false;
      tree = renderElement(createElement(component, props));
      await runEffects();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
      if (!dirty) return tree;
    }
    return tree;
  }

  return { React, mount: settle, settle };
}

function walk(tree, visit) {
  if (tree === null || tree === undefined) return;
  if (Array.isArray(tree)) {
    for (const child of tree) walk(child, visit);
    return;
  }
  if (typeof tree === 'string' || typeof tree === 'number') {
    visit({ kind: 'text', value: String(tree) });
    return;
  }
  visit({ kind: 'element', type: tree.type, props: tree.props });
  walk(tree.props.children, visit);
}

function textOf(tree) {
  const parts = [];
  walk(tree, (node) => {
    if (node.kind === 'text') parts.push(node.value);
  });
  return parts.join('\n');
}

function elementsOf(tree, predicate) {
  const out = [];
  walk(tree, (node) => {
    if (node.kind === 'element' && predicate(node)) out.push(node);
  });
  return out;
}

function translatorFor(dictionaries, locale, missing) {
  return function translate(key, params) {
    const zh = dictionaries.zh === null ? undefined : dictionaries.zh[key];
    const en = dictionaries.en === null ? undefined : dictionaries.en[key];
    if (typeof zh !== 'string' || zh.length === 0 || typeof en !== 'string' || en.length === 0) missing.add(key);
    const dict = dictionaries[locale] || dictionaries.en || {};
    const template = typeof dict[key] === 'string' ? dict[key] : typeof en === 'string' ? en : key;
    if (params === undefined || params === null) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(params, name) ? String(params[name]) : match));
  };
}

function inspectTree(tree) {
  const texts = [];
  const colorValues = [];
  walk(tree, (node) => {
    if (node.kind === 'text') {
      texts.push(node.value);
      return;
    }
    const style = node.props.style;
    if (style !== null && typeof style === 'object') {
      for (const value of Object.values(style)) {
        if (typeof value !== 'string') continue;
        if (value.indexOf('var(') >= 0 || value[0] === '#') colorValues.push(value);
      }
    }
  });
  return { text: texts.join('\n'), colorValues };
}

function assertTheme(inspected) {
  assert.ok(inspected.colorValues.length > 0, 'styles must use theme tokens');
  for (const value of inspected.colorValues) {
    assert.match(value, /^var\(--dsw-alias-[a-z0-9-]+\)$/, 'color value must be a theme token: ' + value);
  }
}

function bootClient(localeId, backend, audio) {
  const dictionaries = { zh: null, en: null };
  const missing = new Set();
  const injections = [];
  const registrations = [];
  const effects = [];
  const localeRegistrations = [];
  const intervals = new Map();
  let nextIntervalId = 1;
  let currentLocale = localeId;
  const double = reactDouble();
  const documentObject = { visibilityState: 'visible', baseURI: 'http://127.0.0.1:62422/' };
  let face = null;

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          assert.equal(definition.id, 'shengji-dsh');
          face = definition.factory(fakeRequire);
        },
      },
    },
    AudioContext: audio.FakeAudioContext,
    fetch: backend.fetch,
    AbortController,
    AbortSignal,
    Intl,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Promise,
    Map,
    Set,
    Error,
    String,
    Number,
    Boolean,
    URLSearchParams,
    Uint8Array,
    ArrayBuffer,
    encodeURIComponent,
    decodeURIComponent,
    RegExp,
    Symbol,
    console,
    setTimeout,
    clearTimeout,
    setInterval(callback, ms) {
      const id = nextIntervalId;
      nextIntervalId += 1;
      intervals.set(id, { callback, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    document: documentObject,
  };

  const fakeRequire = (specifier) => {
    if (specifier === 'react') return double.React;
    throw new Error('unexpected require(' + specifier + ')');
  };

  vm.createContext(sandbox);
  vm.runInContext(CLIENT_SOURCE, sandbox, { filename: 'client.js' });
  assert.notEqual(face, null, 'the client module must register itself with the module loader');

  const translate = (key, params) => translatorFor(dictionaries, currentLocale, missing)(key, params);

  const localeService = {
    register(ns, dicts) {
      localeRegistrations.push(ns);
      dictionaries.zh = dicts.zh;
      dictionaries.en = dicts.en;
      return () => {};
    },
    bind(ns) {
      assert.equal(ns, 'shengji-dsh');
      return translate;
    },
    getLocale() {
      return { active: currentLocale, locales: [], revision: 0 };
    },
  };

  const slotsService = {
    inject(key, callback) {
      injections.push({ key, callback });
      return () => {};
    },
    register(options, component) {
      registrations.push({ options, component });
      return () => {};
    },
  };

  const ctx = {
    effect(callback) {
      const disposer = callback();
      effects.push(disposer);
      return disposer;
    },
    get() {
      return undefined;
    },
    slots: slotsService,
    locale: localeService,
  };

  return {
    dictionaries,
    missing,
    injections,
    registrations,
    effects,
    localeRegistrations,
    intervals,
    documentObject,
    face,
    ctx,
    mount: double.mount,
    settle: double.settle,
    requests: backend.state.requests,
    backend,
    sandbox,
    setLocale(next) { currentLocale = next; },
  };
}

async function bootApp(localeId, backend, audio) {
  const boot = bootClient(localeId, backend, audio);
  boot.face.apply(boot.ctx);
  for (const injection of boot.injections) injection.callback();
  const main = boot.registrations.find((entry) => entry.options.name === 'main');
  const tree = await boot.mount(main.component, {});
  return { boot, main, tree };
}

async function openDetail(localeId, backend, audio, id) {
  const booted = await bootApp(localeId, backend, audio);
  const row = elementsOf(booted.tree, (node) => node.props['data-shengji-item'] === id)[0];
  assert.ok(row, 'list row exists for ' + id);
  row.props.onClick();
  const tree = await booted.boot.settle(booted.main.component, {});
  return { boot: booted.boot, main: booted.main, tree };
}

function assertNoMissing(boot) {
  assert.deepEqual([...boot.missing], [], 'every rendered locale key must exist in both zh and en');
}

function buttonText(tree, text) {
  return elementsOf(tree, (node) => node.type === 'button' && textOf(node).trim() === text);
}

function findByAttr(tree, attr, value) {
  return elementsOf(tree, (node) => node.props && node.props[attr] === value);
}

async function settle(boot, main) {
  return boot.settle(main.component, {});
}

test('detail renders meeting summary, chapters, action items, transcript provider, markers and jump buttons', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const inspected = inspectTree(tree);
  const text = inspected.text;
  for (const expected of [
    '定价会', '团队讨论了定价方案与下一步。', '开场', '成本', '先做本地优先版本',
    '整理报价单', '确认折扣', '负责人：小王', '截止：周五', '是否需要年付折扣？',
    '成本估算尚未验证', '先算成本', '讲报价', 'sensevoice-local', '本机', '逐字稿',
    '今天讨论定价。', '先算成本。', '然后是年付方案。', '摘要', '章节', '待办', '风险',
  ]) {
    assert.ok(text.includes(expected), 'detail text is missing: ' + expected);
  }
  assert.ok(text.includes(AUDIO_ID), 'detail shows the record id');
  assert.equal((text.match(/负责人/g) || []).length, 1, 'null owner must not be rendered');
  assert.equal((text.match(/截止/g) || []).length, 1, 'null due must not be rendered');
  assertTheme(inspected);
  assertNoMissing(boot);
  const detailRequest = boot.requests.find((request) => request.url.includes('action=detail'));
  assert.ok(detailRequest, 'detail was requested');
  assert.ok(detailRequest.url.includes('id=' + AUDIO_ID));
  assert.equal(detailRequest.method, 'GET');
  assert.ok(findByAttr(tree, 'data-shengji-jump', '10000').length >= 1, 'chapter jump button exists');
});

test('text detail has no player, labels its textarea 正文, and renders the idea template', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, tree } = await openDetail('zh', backend, audio, TEXT_ID);
  const text = textOf(tree);
  assert.ok(text.includes('把评审改成异步。'));
  assert.ok(text.includes('先评论 48 小时'));
  assert.ok(text.includes('更新评审模板'));
  assert.ok(text.includes('哪些讨论必须同步？'));
  assert.ok(text.includes('再开会只讨论分歧'));
  assert.ok(text.includes('流程'));
  assert.equal(buttonText(tree, '播放').length, 0, 'no play button for a text note');
  assert.equal(elementsOf(tree, (node) => node.type === 'input' && node.props.type === 'range').length, 0, 'no progress range');
  const textarea = elementsOf(tree, (node) => node.type === 'textarea')[0];
  assert.ok(textarea, 'note textarea exists');
  assert.equal(textarea.props.value, '把评审改成异步：先在文档里评论 48 小时，再开会只讨论分歧。');
  assert.equal(textarea.props['aria-label'], '正文');
  assert.ok(text.includes('正文'), 'the textarea is labelled 正文');
  assert.equal(audio.contexts.length, 0, 'no AudioContext is created for a text note');
  assertNoMissing(boot);
});

test('title edit saves with Enter through updateMeta and cancels with Escape', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;

  findByAttr(rendered, 'data-shengji', 'title-edit')[0].props.onClick();
  rendered = await settle(boot, main);
  let input = findByAttr(rendered, 'data-shengji', 'title-input')[0];
  assert.ok(input, 'title input appears');
  assert.equal(input.props.value, '定价会');
  input.props.onChange({ target: { value: '新标题' } });
  rendered = await settle(boot, main);
  input = findByAttr(rendered, 'data-shengji', 'title-input')[0];
  let prevented = false;
  input.props.onKeyDown({ key: 'Enter', preventDefault: () => { prevented = true; } });
  rendered = await settle(boot, main);
  assert.equal(prevented, true);
  const saved = backend.state.updateMetaBodies.at(-1);
  assert.deepEqual(saved, { id: AUDIO_ID, title: '新标题' });
  assert.ok(textOf(rendered).includes('新标题'));
  assert.equal(findByAttr(rendered, 'data-shengji', 'title-input').length, 0, 'edit mode closes after save');

  // Escape cancels the edit without posting.
  const bodiesBefore = backend.state.updateMetaBodies.length;
  findByAttr(rendered, 'data-shengji', 'title-edit')[0].props.onClick();
  rendered = await settle(boot, main);
  input = findByAttr(rendered, 'data-shengji', 'title-input')[0];
  input.props.onChange({ target: { value: '不要保存' } });
  rendered = await settle(boot, main);
  input = findByAttr(rendered, 'data-shengji', 'title-input')[0];
  input.props.onKeyDown({ key: 'Escape' });
  rendered = await settle(boot, main);
  assert.equal(findByAttr(rendered, 'data-shengji', 'title-input').length, 0);
  assert.equal(backend.state.updateMetaBodies.length, bodiesBefore, 'Escape must not post');
  assert.ok(textOf(rendered).includes('新标题'));
  assert.ok(!textOf(rendered).includes('不要保存'));

  // Save button path.
  findByAttr(rendered, 'data-shengji', 'title-edit')[0].props.onClick();
  rendered = await settle(boot, main);
  findByAttr(rendered, 'data-shengji', 'title-input')[0].props.onChange({ target: { value: '标题二' } });
  rendered = await settle(boot, main);
  findByAttr(rendered, 'data-shengji', 'title-save')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.updateMetaBodies.at(-1), { id: AUDIO_ID, title: '标题二' });
  assert.ok(textOf(rendered).includes('标题二'));
  assertNoMissing(boot);
});

test('tags can be removed and added, then saved with updateMeta {id,tags}', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  const removes = findByAttr(rendered, 'data-shengji', 'tag-remove');
  assert.equal(removes.length, 2, 'one remove button per tag');
  removes[1].props.onClick();
  rendered = await settle(boot, main);
  assert.ok(!textOf(rendered).includes('产品'));

  const tagInput = findByAttr(rendered, 'data-shengji', 'tag-input')[0];
  tagInput.props.onChange({ target: { value: '新标签' } });
  rendered = await settle(boot, main);
  findByAttr(rendered, 'data-shengji', 'tag-add')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.ok(textOf(rendered).includes('新标签'));
  findByAttr(rendered, 'data-shengji', 'tag-save')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.updateMetaBodies.at(-1), { id: AUDIO_ID, tags: ['定价', '新标签'] });
  assert.deepEqual(backend.state.analyzeBodies, [], 'saving tags must not analyze');
  assertNoMissing(boot);
});

test('saving a note posts userText only, shows 已保存并更新索引, and never calls analyze', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  const textarea = findByAttr(rendered, 'data-shengji', 'note-input')[0];
  assert.ok(textarea, 'note textarea exists');
  assert.equal(textarea.props.value, '');
  textarea.props.onChange({ target: { value: '这是备注' } });
  rendered = await settle(boot, main);
  findByAttr(rendered, 'data-shengji', 'note-save')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.updateMetaBodies.at(-1), { id: AUDIO_ID, userText: '这是备注' });
  assert.ok(textOf(rendered).includes('已保存并更新索引'));
  assert.equal(backend.state.analyzeBodies.length, 0, 'saving a note must not call analyze');
  assert.equal(backend.state.retranscribeBodies.length, 0);
  assert.equal(findByAttr(rendered, 'data-shengji', 'note-input')[0].props.value, '这是备注');
  assertNoMissing(boot);
});

test('kind select confirms the switch, posts setKind consent:true and reloads the detail', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  let select = findByAttr(rendered, 'data-shengji', 'detail-kind')[0];
  assert.ok(select, 'kind select exists');
  assert.equal(select.props.value, 'meeting');
  select.props.onChange({ target: { value: 'idea' } });
  rendered = await settle(boot, main);
  const dialogs = elementsOf(rendered, (node) => node.props.role === 'dialog');
  assert.equal(dialogs.length, 1);
  assert.ok(textOf(rendered).includes('切换类型会按新模板重新整理'));
  assert.equal(backend.state.setKindBodies.length, 0, 'no setKind before the confirm');
  buttonText(rendered, '确认')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.setKindBodies.at(-1), { id: AUDIO_ID, kind: 'idea', consent: true });
  select = findByAttr(rendered, 'data-shengji', 'detail-kind')[0];
  assert.equal(select.props.value, 'idea');
  assert.equal(elementsOf(rendered, (node) => node.props.role === 'dialog').length, 0);

  // Cancel path: no request.
  const before = backend.state.setKindBodies.length;
  select.props.onChange({ target: { value: 'meeting' } });
  rendered = await settle(boot, main);
  buttonText(rendered, '取消')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.setKindBodies.length, before);
  assertNoMissing(boot);
});

test('setKind 409 consent_required opens a consent dialog and retries with consent:true', async () => {
  const backend = createDetailBackend();
  backend.state.setKindConsentErrors = 1;
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  findByAttr(rendered, 'data-shengji', 'detail-kind')[0].props.onChange({ target: { value: 'idea' } });
  rendered = await settle(boot, main);
  buttonText(rendered, '确认')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.setKindBodies.length, 1);
  assert.ok(backend.state.setKindBodies[0].consent === true);
  const dialogs = elementsOf(rendered, (node) => node.props.role === 'dialog');
  assert.equal(dialogs.length, 1, 'consent dialog is shown after 409');
  assert.ok(textOf(rendered).includes('发送给当前模型'));
  buttonText(rendered, '确认')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.setKindBodies.length, 2);
  assert.deepEqual(backend.state.setKindBodies.at(-1), { id: AUDIO_ID, kind: 'idea', consent: true });
  assert.equal(findByAttr(rendered, 'data-shengji', 'detail-kind')[0].props.value, 'idea');
  assertNoMissing(boot);
});

test('reanalyze asks for consent first, posts analyze consent:true, then polls detail every 2000ms while keeping old results', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  buttonText(rendered, '重新解析')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.analyzeBodies.length, 0, 'no analyze before consent');
  assert.equal(elementsOf(rendered, (node) => node.props.role === 'dialog').length, 1);
  assert.ok(textOf(rendered).includes('发送给当前模型'));
  buttonText(rendered, '确认')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.analyzeBodies.at(-1), { id: AUDIO_ID, consent: true });
  let text = textOf(rendered);
  assert.ok(text.includes('团队讨论了定价方案与下一步。'), 'old analysis stays visible while analyzing');
  assert.ok(text.includes('今天讨论定价。'), 'old transcript stays visible while analyzing');
  assert.ok(text.includes('整理中'));
  const poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'analyzing detail schedules a 2000ms poll');
  const detailGets = backend.state.detailGets;
  poll.callback();
  rendered = await settle(boot, main);
  assert.ok(backend.state.detailGets > detailGets, 'polling refetches detail');
  text = textOf(rendered);
  assert.ok(text.includes('团队讨论了定价方案与下一步。'));
  assertNoMissing(boot);
});

test('an accepted analyze keeps polling when the first detail GET still returns the old ready state', async () => {
  const backend = createDetailBackend();
  backend.state.status.settings.analysisConsentAt = '2026-12-15T10:00:00.000Z';
  backend.state.lagAnalyzeState = true;
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  const getsBefore = backend.state.detailGets;
  buttonText(rendered, '重新解析')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.analyzeBodies.length, 1);
  assert.deepEqual(backend.state.analyzeBodies[0], { id: AUDIO_ID });
  assert.ok(backend.state.detailGets > getsBefore, 'the accepted action immediately re-reads the detail');
  assert.ok(textOf(rendered).includes('团队讨论了定价方案与下一步。'), 'the stale read still shows the old analysis');
  assert.ok(!textOf(rendered).includes('整理中'), 'the first GET really returned the old ready state');

  // This is the race: the first detail GET after the POST is stale (state ready)
  // and must not stop the poll that waits for the accepted job to finish.
  let poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'polling continues after an accepted analyze even though the first GET still reads ready');
  poll.callback();
  rendered = await settle(boot, main);
  assert.ok(textOf(rendered).includes('整理中'), 'the next poll sees the state become analyzing');
  assert.ok(textOf(rendered).includes('团队讨论了定价方案与下一步。'), 'old analysis stays visible while analyzing');

  const detail = backend.state.details[AUDIO_ID];
  detail.library.processing.state = 'ready';
  detail.analysis = Object.assign({}, detail.analysis, {
    revision: 2,
    result: Object.assign({}, detail.analysis.result, { summary: '新的摘要。' }),
  });
  poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'polling continues while the detail is analyzing');
  const getsBeforePoll = backend.state.detailGets;
  poll.callback();
  rendered = await settle(boot, main);
  assert.ok(backend.state.detailGets > getsBeforePoll);
  assert.ok(textOf(rendered).includes('新的摘要。'), 'the new analysis appears once the poll reads ready');
  assert.equal([...boot.intervals.values()].filter((entry) => entry.ms === 2000).length, 0, 'polling stops after the new ready result is seen');
  assertNoMissing(boot);
});

test('an accepted analyze polls through queued, analyzing and ready while the watch stays active', async () => {
  const backend = createDetailBackend();
  backend.state.status.settings.analysisConsentAt = '2026-12-15T10:00:00.000Z';
  backend.state.analyzeSetsQueued = true;
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  buttonText(rendered, '重新解析')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.analyzeBodies.length, 1);
  assert.ok(textOf(rendered).includes('排队中'), 'the accepted analyze shows the queued state');
  let poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'the queued state keeps the 2000ms poll');

  backend.state.details[AUDIO_ID].library.processing.state = 'analyzing';
  poll.callback();
  rendered = await settle(boot, main);
  assert.ok(textOf(rendered).includes('整理中'));
  assert.ok(textOf(rendered).includes('团队讨论了定价方案与下一步。'));
  poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'analyzing keeps polling');

  const detail = backend.state.details[AUDIO_ID];
  detail.library.processing.state = 'ready';
  detail.analysis = Object.assign({}, detail.analysis, {
    revision: 2,
    result: Object.assign({}, detail.analysis.result, { summary: '新一轮摘要。' }),
  });
  poll.callback();
  rendered = await settle(boot, main);
  assert.ok(textOf(rendered).includes('新一轮摘要。'));
  assert.equal([...boot.intervals.values()].filter((entry) => entry.ms === 2000).length, 0, 'polling stops at the new ready result');
  assertNoMissing(boot);
});

test('error-driven actions: retry transcribe, retry analyze, rebuild index, retranscribe', async () => {
  // transcribe error -> 重试转写
  const backend1 = createDetailBackend();
  backend1.state.details[AUDIO_ID].library.processing = {
    state: 'needs_setup',
    error: { step: 'transcribe', code: 'speech_unavailable', message: 'no local speech provider' },
  };
  const audio1 = makeFakeAudioContext();
  const first = await openDetail('zh', backend1, audio1, AUDIO_ID);
  let rendered = first.tree;
  assert.ok(textOf(rendered).includes('no local speech provider'));
  buttonText(rendered, '重试转写')[0].props.onClick();
  rendered = await settle(first.boot, first.main);
  assert.deepEqual(backend1.state.retranscribeBodies.at(-1), { id: AUDIO_ID });
  assert.ok(textOf(rendered).includes('转写中'));

  // analyze error -> 重试整理 (consent already present)
  const backend2 = createDetailBackend();
  backend2.state.status.settings.analysisConsentAt = '2026-12-15T10:00:00.000Z';
  backend2.state.details[AUDIO_ID].library.processing = {
    state: 'failed',
    error: { step: 'analyze', code: 'model_failed', message: 'model crashed' },
  };
  const audio2 = makeFakeAudioContext();
  const second = await openDetail('zh', backend2, audio2, AUDIO_ID);
  rendered = second.tree;
  assert.ok(textOf(rendered).includes('model crashed'));
  buttonText(rendered, '重试整理')[0].props.onClick();
  rendered = await settle(second.boot, second.main);
  assert.equal(backend2.state.analyzeBodies.length, 1);
  assert.deepEqual(backend2.state.analyzeBodies[0], { id: AUDIO_ID });
  assert.ok(textOf(rendered).includes('整理中'));

  // index error -> 重建索引
  const backend3 = createDetailBackend();
  backend3.state.details[AUDIO_ID].library.processing = {
    state: 'needs_setup',
    error: { step: 'index', code: 'index_failed', message: 'index is behind' },
  };
  const audio3 = makeFakeAudioContext();
  const third = await openDetail('zh', backend3, audio3, AUDIO_ID);
  rendered = third.tree;
  assert.ok(textOf(rendered).includes('index is behind'));
  buttonText(rendered, '重建索引')[0].props.onClick();
  rendered = await settle(third.boot, third.main);
  assert.equal(backend3.state.rebuildBodies.length, 1);
  assert.ok(textOf(rendered).includes('索引已重建'));

  // Always-present re-transcribe button on an audio record.
  const backend4 = createDetailBackend();
  const audio4 = makeFakeAudioContext();
  const fourth = await openDetail('zh', backend4, audio4, AUDIO_ID);
  buttonText(fourth.tree, '重新转写')[0].props.onClick();
  await settle(fourth.boot, fourth.main);
  assert.deepEqual(backend4.state.retranscribeBodies.at(-1), { id: AUDIO_ID });
  assert.ok(buttonText(fourth.tree, '删除').length >= 1);
});

test('delete requires a modal confirm then posts delete confirm:true, returns to list and refreshes', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  buttonText(rendered, '删除')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.deleteBodies.length, 0, 'no delete before confirm');
  const dialog = elementsOf(rendered, (node) => node.props.role === 'dialog')[0];
  assert.ok(dialog, 'delete confirmation modal is shown');
  assert.ok(textOf(rendered).includes('会删除这条录音、逐字稿与纪要'));
  buttonText(rendered, '取消')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(backend.state.deleteBodies.length, 0);
  assert.ok(textOf(rendered).includes('团队讨论了定价方案与下一步。'));

  const listRequestsBefore = boot.requests.filter((request) => request.url.includes('action=list')).length;
  buttonText(rendered, '删除')[0].props.onClick();
  rendered = await settle(boot, main);
  buttonText(rendered, '确认')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.deleteBodies.at(-1), { id: AUDIO_ID, confirm: true });
  assert.ok(!textOf(rendered).includes('定价会'), 'deleted record is gone from the list');
  assert.equal(elementsOf(rendered, (node) => node.props['data-shengji-view'] === 'list').length, 1);
  assert.ok(boot.requests.filter((request) => request.url.includes('action=list')).length > listRequestsBefore, 'list is refreshed after delete');
  assert.ok(textOf(rendered).includes('异步评审便签'));
  assertNoMissing(boot);
});

test('detail polls every 2000ms while active and stops polling once ready', async () => {
  const backend = createDetailBackend();
  backend.state.details[AUDIO_ID].library.processing = { state: 'transcribing', error: null };
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const poll = [...boot.intervals.values()].find((entry) => entry.ms === 2000);
  assert.ok(poll, 'transcribing detail schedules a 2000ms poll');
  backend.state.details[AUDIO_ID].library.processing = { state: 'ready', error: null };
  poll.callback();
  await settle(boot, main);
  assert.equal([...boot.intervals.values()].filter((entry) => entry.ms === 2000).length, 0, 'polling stops when ready');
  assert.equal([...boot.intervals.values()].length, 0, 'no other detail timer remains');
});

test('play schedules chunk 2 at the exact end of chunk 1 and fetches only the current and next chunk', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const play = findByAttr(tree, 'data-shengji', 'play')[0];
  assert.ok(play, 'play button exists for audio records');
  play.props.onClick();
  const rendered = await settle(boot, main);
  assert.equal(audio.contexts.length, 1);
  const ac = audio.contexts[0];
  assert.equal(ac.sources.length, 2, 'current and next chunk are scheduled');
  assert.equal(ac.sources[0].started[0].when, 0.05);
  assert.equal(ac.sources[0].started[0].offset, 0);
  assert.equal(ac.sources[1].started[0].when, 0.05 + 30000 / 1000);
  assert.equal(ac.sources[1].started[0].offset, 0);
  assert.deepEqual(backend.state.chunkRequests.map((entry) => entry.index), [1, 2], 'only chunk 1 and 2 are fetched');
  assert.equal(backend.state.chunkRequests[0].id, AUDIO_ID);
  assert.equal(ac.sources[0].buffer.__decodedByteLength, 5);
  assert.ok(ac.decodeCalls >= 2);
  assert.ok(textOf(rendered).includes('暂停'), 'button switches to pause while playing');
  assertNoMissing(boot);
});

test('after the next chunk begins, the following chunk is prefetched and scheduled at the exact end time; the end reports total', async () => {
  const backend = createDetailBackend();
  const detail = backend.state.details[AUDIO_ID];
  detail.manifest.audio.chunks.push({ index: 3, file: 'audio/000003.wav', startMs: 45000, durationMs: 15000, bytes: 480044 });
  detail.manifest.audio.totalDurationMs = 60000;
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  findByAttr(tree, 'data-shengji', 'play')[0].props.onClick();
  let rendered = await settle(boot, main);
  const ac = audio.contexts[0];
  assert.deepEqual(backend.state.chunkRequests.map((entry) => entry.index), [1, 2], 'chunk 3 is not fetched before it is next');
  assert.equal(ac.sources.length, 2);

  ac.currentTime = 30.05;
  const tick = [...boot.intervals.values()].find((entry) => entry.ms === 50);
  tick.callback();
  rendered = await settle(boot, main);
  assert.deepEqual(backend.state.chunkRequests.map((entry) => entry.index), [1, 2, 3]);
  assert.equal(ac.sources.length, 3);
  assert.equal(ac.sources[2].started[0].when, 45.05);
  assert.equal(ac.sources[2].started[0].offset, 0);
  assert.equal(findByAttr(rendered, 'data-shengji', 'time')[0].props.children, '00:30 / 01:00');

  ac.currentTime = 60.05;
  tick.callback();
  rendered = await settle(boot, main);
  assert.equal(findByAttr(rendered, 'data-shengji', 'time')[0].props.children, '01:00 / 01:00');
  assert.equal(findByAttr(rendered, 'data-shengji', 'progress')[0].props.value, 60000);
  assert.ok(textOf(rendered).includes('播放'), 'ended playback returns to the play button');
  assert.equal([...boot.intervals.values()].filter((entry) => entry.ms === 50).length, 0, 'the time ticker stops at the end');
});

test('clicking a transcript segment seeks to the matching chunk and offset and highlights that segment', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const segment = elementsOf(tree, (node) => node.props['data-shengji-seg'] === '10000')[0];
  assert.ok(segment, 'transcript segment is rendered');
  segment.props.onClick();
  let rendered = await settle(boot, main);
  const ac = audio.contexts[0];
  assert.ok(ac, 'AudioContext created on seek');
  assert.equal(ac.sources.length, 2, 'seek starts playing with current and next chunk');
  assert.equal(ac.sources[0].started[0].when, 0.05);
  assert.equal(ac.sources[0].started[0].offset, 10, 'chunk 1 offset is 10 seconds');
  assert.equal(ac.sources[1].started[0].when, 0.05 + 20000 / 1000);
  assert.equal(ac.sources[1].started[0].offset, 0);
  const highlighted = elementsOf(rendered, (node) => node.props['aria-current'] === 'true');
  assert.equal(highlighted.length, 1, 'exactly one segment is highlighted');
  assert.equal(highlighted[0].props['data-shengji-seg'], '10000');
  assert.equal(findByAttr(rendered, 'data-shengji', 'time')[0].props.children, '00:10 / 00:45');
  assert.deepEqual(backend.state.chunkRequests.map((entry) => entry.index), [1, 2]);

  // Advancing the audio clock moves the highlighted time and progress.
  ac.currentTime = 5;
  const tick = [...boot.intervals.values()].find((entry) => entry.ms === 50);
  assert.ok(tick, '50ms time ticker exists');
  tick.callback();
  rendered = await settle(boot, main);
  assert.equal(findByAttr(rendered, 'data-shengji', 'time')[0].props.children, '00:14 / 00:45');
  const after = elementsOf(rendered, (node) => node.props['aria-current'] === 'true');
  assert.equal(after.length, 1);
  assert.equal(after[0].props['data-shengji-seg'], '10000');
  assert.equal(findByAttr(rendered, 'data-shengji', 'progress')[0].props.value, 14950);

  // Seeking into the last chunk stops the previous sources and starts there.
  const last = elementsOf(rendered, (node) => node.props['data-shengji-seg'] === '31000')[0];
  last.props.onClick();
  rendered = await settle(boot, main);
  assert.equal(ac.sources.length, 3);
  assert.equal(ac.sources[0].stopped, true, 'previous sources are stopped on seek');
  assert.equal(ac.sources[2].started[0].when, 5.05);
  assert.equal(ac.sources[2].started[0].offset, 1, 'chunk 2 offset is 1 second');
  const lastHighlight = elementsOf(rendered, (node) => node.props['aria-current'] === 'true');
  assert.equal(lastHighlight.length, 1);
  assert.equal(lastHighlight[0].props['data-shengji-seg'], '31000');
  assert.equal(findByAttr(rendered, 'data-shengji', 'time')[0].props.children, '00:31 / 00:45');
  assert.deepEqual(backend.state.chunkRequests.map((entry) => entry.index), [1, 2, 2]);
});
test('clicking a marker seeks to its startMs and ensures playback; text notes have no markers', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const marker = elementsOf(tree, (node) => node.props['data-shengji-marker'] === '17000')[0];
  assert.ok(marker, 'marker button exists for audio records');
  marker.props.onClick();
  await settle(boot, main);
  const ac = audio.contexts[0];
  assert.equal(ac.sources[0].started[0].offset, 17);
  assert.equal(ac.sources[1].started[0].when, 0.05 + 13000 / 1000);

  const textBackend = createDetailBackend();
  const textAudio = makeFakeAudioContext();
  const textOpened = await openDetail('zh', textBackend, textAudio, TEXT_ID);
  assert.equal(elementsOf(textOpened.tree, (node) => node.props['data-shengji-marker'] !== undefined).length, 0);
  assert.equal(textAudio.contexts.length, 0);
});

test('segmentAt and locateChunk keep the previous segment in a gap and return null for empty input', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot } = await bootApp('zh', backend, audio);
  const helpers = boot.face.__test;
  assert.equal(typeof helpers.segmentAt, 'function');
  assert.equal(typeof helpers.locateChunk, 'function');
  assert.equal(typeof helpers.ChunkPlayer, 'function');
  const segments = [
    { index: 0, startMs: 0, endMs: 1000, text: 'a' },
    { index: 1, startMs: 2000, endMs: 3000, text: 'b' },
  ];
  assert.equal(helpers.segmentAt(segments, -1), null);
  assert.equal(helpers.segmentAt(segments, 0), segments[0]);
  assert.equal(helpers.segmentAt(segments, 999), segments[0]);
  assert.equal(helpers.segmentAt(segments, 1000), segments[0], 'gap keeps the previous segment');
  assert.equal(helpers.segmentAt(segments, 1999), segments[0], 'gap keeps the previous segment');
  assert.equal(helpers.segmentAt(segments, 2000), segments[1]);
  assert.equal(helpers.segmentAt(segments, 9999), segments[1]);
  assert.equal(helpers.segmentAt([], 0), null);
  assert.equal(helpers.segmentAt(null, 0), null);

  const chunks = audioDetail().manifest.audio.chunks;
  assert.deepEqual(
    { index: helpers.locateChunk(chunks, 0).chunk.index, offsetMs: helpers.locateChunk(chunks, 0).offsetMs },
    { index: 1, offsetMs: 0 },
  );
  assert.equal(helpers.locateChunk(chunks, 29999).chunk.index, 1);
  assert.equal(helpers.locateChunk(chunks, 29999).offsetMs, 29999);
  assert.equal(helpers.locateChunk(chunks, 30000).chunk.index, 2);
  assert.equal(helpers.locateChunk(chunks, 30000).offsetMs, 0);
  assert.equal(helpers.locateChunk(chunks, 31500).offsetMs, 1500);
  assert.equal(helpers.locateChunk(chunks, 999999).chunk.index, 2, 'clamps to the last chunk');
  assert.equal(helpers.locateChunk(chunks, 999999).offsetMs, 14999);
  assert.equal(helpers.locateChunk([], 0), null);
});

test('pause and resume use AudioContext suspend/resume and leaving the detail disposes the player', async () => {
  const backend = createDetailBackend();
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  let rendered = tree;
  findByAttr(rendered, 'data-shengji', 'play')[0].props.onClick();
  rendered = await settle(boot, main);
  const ac = audio.contexts[0];
  findByAttr(rendered, 'data-shengji', 'play')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(ac.suspendCalls, 1);
  assert.ok(textOf(rendered).includes('继续播放'));
  findByAttr(rendered, 'data-shengji', 'play')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(ac.resumeCalls, 1);
  assert.ok(textOf(rendered).includes('暂停'));

  buttonText(rendered, '返回录音库')[0].props.onClick();
  rendered = await settle(boot, main);
  assert.equal(ac.closeCalls, 1, 'leaving detail stops and closes the AudioContext');
  assert.ok(ac.sources.every((source) => source.stopped), 'all scheduled sources are stopped');
  assert.equal(elementsOf(rendered, (node) => node.props['data-shengji-view'] === 'list').length, 1);
});

test('a failed chunk shows the player error text without crashing the panel', async () => {
  const backend = createDetailBackend();
  backend.state.failChunk = true;
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  findByAttr(tree, 'data-shengji', 'play')[0].props.onClick();
  const rendered = await settle(boot, main);
  const text = textOf(rendered);
  assert.ok(text.includes('Audio chunk failed to load.'), 'player error message is visible');
  assert.ok(elementsOf(rendered, (node) => node.props.role === 'alert').length >= 1);
  assert.equal(buttonText(rendered, '播放').length, 1, 'the player remains usable after an error');
  assertNoMissing(boot);
});

test('idea template renders gist, key points, next steps, open questions and clickable quotes', async () => {
  const backend = createDetailBackend();
  backend.state.details[AUDIO_ID].analysis = ideaAnalysis();
  backend.state.details[AUDIO_ID].analysis.template = 'idea';
  backend.state.details[AUDIO_ID].analysis.result.quotes = [{ text: '先算成本', startMs: 31000 }];
  const audio = makeFakeAudioContext();
  const { boot, main, tree } = await openDetail('zh', backend, audio, AUDIO_ID);
  const text = textOf(tree);
  assert.ok(text.includes('把评审改成异步。'));
  assert.ok(text.includes('先评论 48 小时'));
  assert.ok(text.includes('更新评审模板'));
  assert.ok(text.includes('哪些讨论必须同步？'));
  assert.ok(text.includes('先算成本'));
  const jump = findByAttr(tree, 'data-shengji-jump', '31000');
  assert.ok(jump.length >= 1, 'quote jump button exists');
  jump[jump.length - 1].props.onClick();
  await settle(boot, main);
  const ac = audio.contexts[0];
  assert.ok(ac);
  assert.equal(ac.sources[0].started[0].offset, 1);
  assertNoMissing(boot);
});

test('seed-manual-fixture creates a missing vault once, refuses --create on it, and only adds new inbox records', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'shengji-seed-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const vault = join(base, 'Shengji', 'Vault');
  const script = fileURLToPath(new URL('../scripts/seed-manual-fixture.mjs', import.meta.url));
  const run = (args) => execFileAsync(process.execPath, [script, ...args], {
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
  });

  const first = await run(['--vault', vault, '--create', '--id-only']);
  const id1 = first.stdout.trim();
  assert.match(id1, /^r-\d{13}-[0-9a-f]{8}$/);
  const entries = (await readdir(vault)).sort();
  for (const name of ['index', 'library', '.state', '.tmp', '.trash', 'inbox']) {
    assert.ok(entries.includes(name), 'vault has layout dir ' + name);
  }
  const manifest1 = JSON.parse(await readFile(join(vault, 'inbox', id1, 'manifest.json'), 'utf8'));
  assert.equal(manifest1.id, id1);
  assert.equal(manifest1.audio.totalDurationMs, 60000);
  assert.equal(manifest1.audio.chunks.length, 2);
  assert.equal(manifest1.audio.chunks[1].startMs, 30000);
  assert.deepEqual(manifest1.markers.map((marker) => marker.atMs), [17000, 31000]);
  const firstWav = await readFile(join(vault, 'inbox', id1, 'audio', '000001.wav'));
  assert.equal(firstWav.length, manifest1.audio.chunks[0].bytes);
  assert.equal(firstWav.subarray(0, 4).toString('ascii'), 'RIFF');

  await assert.rejects(() => run(['--vault', vault, '--create', '--id-only']));

  const second = await run(['--vault', vault, '--id-only']);
  const id2 = second.stdout.trim();
  assert.match(id2, /^r-\d{13}-[0-9a-f]{8}$/);
  assert.notEqual(id2, id1);
  const after = await readdir(join(vault, 'inbox'));
  assert.equal(after.length, 2);
  assert.ok(after.includes(id1) && after.includes(id2));
  const manifest1Again = JSON.parse(await readFile(join(vault, 'inbox', id1, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest1Again, manifest1, 'the existing inbox record is untouched');

  await assert.rejects(() => run(['--vault', join(base, 'missing'), '--id-only']));
});
