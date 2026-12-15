/**
 * Client shell test: boots lib/client.js in a vm with a stateful fake React
 * double and a fake Client context (slots + locale), then asserts the Task 8
 * surface: slot registration, boot/loading/error feedback, list search and
 * filters, the text-note modal, settings consent flows, and theme/locale
 * hygiene.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CLIENT_SOURCE = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8');

const VAULT_PATH = '/Users/test/Library/Application Support/Shengji/Vault';

function fixtureStatus(overrides = {}) {
  const base = {
    ok: true,
    vault: { path: VAULT_PATH, exists: true, writable: true, bytes: 1536, fileCount: 4 },
    settings: { schemaVersion: 1, speechProvider: 'local', autoAnalyze: false, analysisConsentAt: null },
    speech: {
      selected: 'local',
      ready: false,
      provider: null,
      providers: [
        { id: 'sensevoice-local', name: 'SenseVoice Local', location: 'host-local', phase: 'unavailable' },
        { id: 'deepseek-asr', name: 'DeepSeek ASR', location: 'cloud', phase: 'ready' },
      ],
    },
    model: { provider: 'deepseek-official', model: 'deepseek-flash' },
    counts: { total: 3, todo: 1, working: 1, ready: 0, attention: 1 },
    issues: [{ code: 'index_rebuild', message: 'index needs rebuild' }],
  };
  return Object.assign(base, overrides);
}

function fixtureItems() {
  return [
    {
      id: 'r-1111111111111-aaaaaaaa',
      title: '产品周会',
      kind: 'meeting',
      inputType: 'audio',
      createdAt: '2026-12-15T06:30:00.000Z',
      durationMs: 65000,
      state: 'transcribed',
      error: null,
      tags: [],
      snippet: { text: '……讨论定价……', startMs: 1000, endMs: 3000 },
    },
    {
      id: 'r-2222222222222-bbbbbbbb',
      title: '灵感便签',
      kind: 'idea',
      inputType: 'text',
      createdAt: '2026-12-14T02:00:00.000Z',
      durationMs: null,
      state: 'needs_setup',
      error: { step: 'transcribe', code: 'speech_unavailable', message: 'No local speech recognition provider is available.' },
      tags: [],
      snippet: { text: '一个关于搜索的想法', startMs: null, endMs: null },
    },
    {
      id: 'r-3333333333333-cccccccc',
      title: '正在录制的会议',
      kind: 'meeting',
      inputType: 'audio',
      createdAt: '2026-12-13T08:00:00.000Z',
      durationMs: 3661000,
      state: 'transcribing',
      error: null,
      tags: [],
      snippet: null,
    },
  ];
}

/**
 * Task 9 detail payload for one list item: enough of the frozen contract for
 * the detail view (no transcript or analysis in this shell-level harness).
 */
function detailFixture(item) {
  const isText = item.inputType === 'text';
  const durationMs = isText ? 0 : Number(item.durationMs) || 0;
  const chunks = isText ? [] : [{ index: 1, file: 'audio/000001.wav', startMs: 0, durationMs, bytes: 44 + durationMs * 32 }];
  return {
    library: {
      schemaVersion: 1,
      id: item.id,
      title: item.title,
      titleEdited: false,
      kind: item.kind,
      tags: Array.isArray(item.tags) ? item.tags.slice() : [],
      userText: '',
      createdAt: item.createdAt,
      updatedAt: item.createdAt,
      processing: { state: item.state, error: item.error || null },
      current: { transcript: null, analysis: null },
    },
    manifest: {
      schemaVersion: 1,
      id: item.id,
      kindIntent: item.kind,
      inputType: item.inputType,
      createdAt: item.createdAt,
      endedAt: isText ? null : item.createdAt,
      text: isText ? 'text' : '',
      recovered: false,
      audio: isText ? null : {
        codec: 'pcm_s16le',
        sampleRateHz: 16000,
        channels: 1,
        totalDurationMs: durationMs,
        chunks,
      },
      markers: [],
      capture: isText ? null : { deviceName: 'test microphone' },
    },
    transcript: null,
    analysis: null,
    revisions: { transcript: [], analysis: [] },
  };
}

/**
 * A small in-memory stand-in for the Host route. Every call is recorded with
 * its method, URL and parsed JSON body.
 */
function createBackend(initial = {}) {
  const state = {
    status: initial.status || fixtureStatus(),
    items: initial.items || fixtureItems(),
    requests: [],
    nextId: 'r-4444444444444-dddddddd',
    failStatus: null,
    failList: null,
    failCreate: null,
    failSettings: null,
    failRebuild: null,
  };

  function payloadFor(request) {
    const parsed = new URL(request.url, 'http://localhost/');
    const action = parsed.searchParams.get('action');
    if (request.method === 'GET' && action === 'status') {
      if (state.failStatus) return { status: 500, body: { ok: false, error: { code: 'internal_error', message: state.failStatus } } };
      return { status: 200, body: state.status };
    }
    if (request.method === 'GET' && action === 'list') {
      if (state.failList) return { status: 500, body: { ok: false, error: { code: 'internal_error', message: state.failList } } };
      let items = state.items.slice();
      const q = parsed.searchParams.get('q');
      if (q) items = items.filter((item) => (item.title || '').indexOf(q) >= 0 || (item.snippet && (item.snippet.text || '').indexOf(q) >= 0));
      const kind = parsed.searchParams.get('kind');
      if (kind) items = items.filter((item) => item.kind === kind);
      const type = parsed.searchParams.get('type');
      if (type) items = items.filter((item) => item.inputType === type);
      const status = parsed.searchParams.get('status');
      if (status === 'todo') items = items.filter((item) => item.state === 'queued' || item.state === 'transcribed');
      if (status === 'working') items = items.filter((item) => item.state === 'transcribing' || item.state === 'analyzing');
      if (status === 'ready') items = items.filter((item) => item.state === 'ready');
      if (status === 'attention') items = items.filter((item) => item.state === 'needs_setup' || item.state === 'failed');
      return { status: 200, body: { ok: true, total: items.length, items } };
    }
    if (request.method === 'POST' && action === 'createTextNote') {
      if (state.failCreate) return { status: 400, body: { ok: false, error: { code: 'invalid_text', message: state.failCreate } } };
      const text = request.body && typeof request.body.text === 'string' ? request.body.text : '';
      state.items.unshift({
        id: state.nextId,
        title: text.slice(0, 20),
        kind: 'idea',
        inputType: 'text',
        createdAt: '2026-12-15T10:00:00.000Z',
        durationMs: null,
        state: 'queued',
        error: null,
        tags: [],
        snippet: { text, startMs: null, endMs: null },
      });
      state.status.counts.total += 1;
      return { status: 200, body: { ok: true, id: state.nextId } };
    }
    if (request.method === 'POST' && action === 'updateSettings') {
      if (state.failSettings) return { status: 400, body: { ok: false, error: { code: 'invalid_settings', message: state.failSettings } } };
      const patch = request.body || {};
      const next = Object.assign({}, state.status.settings);
      if (patch.speechProvider) next.speechProvider = patch.speechProvider;
      if (typeof patch.autoAnalyze === 'boolean') next.autoAnalyze = patch.autoAnalyze;
      if (patch.analysisConsent === true && next.analysisConsentAt === null) next.analysisConsentAt = '2026-12-15T10:00:00.000Z';
      state.status.settings = next;
      return { status: 200, body: { ok: true, settings: next } };
    }
    if (request.method === 'POST' && action === 'rebuildIndex') {
      if (state.failRebuild) return { status: 500, body: { ok: false, error: { code: 'index_failed', message: state.failRebuild } } };
      return { status: 200, body: { ok: true, count: state.items.length } };
    }
    if (request.method === 'GET' && action === 'detail') {
      const id = parsed.searchParams.get('id');
      const item = state.items.find((entry) => entry.id === id);
      if (!item) return { status: 404, body: { ok: false, error: { code: 'not_found', message: 'Record not found.' } } };
      return { status: 200, body: { ok: true, detail: detailFixture(item) } };
    }
    return { status: 400, body: { ok: false, error: { code: 'unknown_action', message: 'Unknown action: ' + String(action) } } };
  }

  async function fetch(url, init) {
    const request = {
      url: String(url),
      method: init && init.method ? init.method : 'GET',
      headers: init && init.headers ? init.headers : {},
      body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null,
    };
    state.requests.push(request);
    const result = payloadFor(request);
    const body = result.body;
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      async json() {
        return body;
      },
    };
  }

  return { state, fetch };
}

/**
 * A minimal but stateful React double: hooks, class components, effect deps and
 * re-render on state change. Modelled on the dsh-usage-stats test harness.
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
      props: {
        ...(props === null || props === undefined ? {} : props),
        children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children,
      },
    };
  }

  class Component {
    constructor(props) {
      this.props = props;
      this.state = {};
    }

    setState(patch) {
      this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) };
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
        instance.pending = instance.pending ?? [];
        instance.effects = instance.effects ?? {};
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
    const props = { ...element.props };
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
    for (let iteration = 0; iteration < 60; iteration += 1) {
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

/**
 * Boot the module in a vm sandbox, apply the plugin and mount the main panel.
 */
function bootClient(localeId, backend) {
  const dictionaries = { zh: null, en: null };
  const missing = new Set();
  const seenKeys = new Set();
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

  const translate = (key, params) => {
    seenKeys.add(key);
    return translatorFor(dictionaries, currentLocale, missing)(key, params);
  };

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
    seenKeys,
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
    setLocale(next) {
      currentLocale = next;
    },
  };
}

async function bootApp(localeId, backend) {
  const boot = bootClient(localeId, backend);
  boot.face.apply(boot.ctx);
  for (const injection of boot.injections) injection.callback();
  const main = boot.registrations.find((entry) => entry.options.name === 'main');
  const tree = await boot.mount(main.component, {});
  return { boot, main, tree };
}

function findButton(tree, text) {
  return elementsOf(tree, (node) => node.type === 'button' && textOf(node).trim() === text);
}

function assertNoMissing(boot) {
  assert.deepEqual([...boot.missing], [], 'every rendered locale key must exist in both zh and en');
}

test('module face registers exactly two slots and symmetric zh/en dictionaries', () => {
  const backend = createBackend();
  const boot = bootClient('zh', backend);
  assert.deepEqual(Array.from(boot.face.inject).sort(), ['locale', 'slots']);
  assert.equal(typeof boot.face.__test, 'object');
  for (const name of ['formatClock', 'formatBytes', 'statusGroup', 'stateLabelKey', 'buildListQuery', 'listDate', 'segmentAt']) {
    assert.equal(typeof boot.face.__test[name], 'function', 'missing __test helper: ' + name);
  }
  boot.face.apply(boot.ctx);
  assert.equal(boot.effects.length, 1, 'dictionary registration is one effect');
  assert.deepEqual(boot.injections.map((entry) => entry.key), ['sidebar.panellist', 'main']);
  assert.deepEqual(boot.localeRegistrations, ['shengji-dsh']);

  for (const injection of boot.injections) injection.callback();
  assert.equal(boot.registrations.length, 2);

  const rail = boot.registrations.find((entry) => entry.options.name === 'sidebar.panellist');
  const main = boot.registrations.find((entry) => entry.options.name === 'main');
  assert.equal(rail.options.id, 'shengji');
  assert.equal(rail.options.order, 30);
  assert.equal(rail.options.label(), '录音库');
  assert.equal(rail.options.locale, 'shengji-dsh');
  assert.equal(typeof rail.component, 'function');
  assert.equal(main.options.key, 'shengji');
  assert.equal(main.options.locale, 'shengji-dsh');
  assert.equal(typeof main.component, 'function');

  const icon = rail.component({ size: 16, active: false });
  assert.equal(icon.type, 'svg');
  assert.equal(icon.props['aria-hidden'], true);

  assert.notEqual(boot.dictionaries.zh, null);
  assert.notEqual(boot.dictionaries.en, null);
  const zhKeys = Object.keys(boot.dictionaries.zh).sort();
  const enKeys = Object.keys(boot.dictionaries.en).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh and en dictionaries must share the same keys');
  for (const key of zhKeys) {
    assert.equal(typeof boot.dictionaries.zh[key], 'string', key);
    assert.equal(typeof boot.dictionaries.en[key], 'string', key);
    assert.ok(boot.dictionaries.zh[key].length > 0, 'empty zh value: ' + key);
    assert.ok(boot.dictionaries.en[key].length > 0, 'empty en value: ' + key);
    const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(placeholders(boot.dictionaries.zh[key]), placeholders(boot.dictionaries.en[key]), 'placeholder mismatch: ' + key);
  }
  assert.match(boot.dictionaries.zh.crash, /\{message\}/);
  assert.match(CLIENT_SOURCE, /componentDidCatch/);
  assert.match(CLIENT_SOURCE, /window\.__ModuleLoader__\.load/);
});

test('boot fetches status then list?limit=100 and renders header and fixture rows', async () => {
  const backend = createBackend();
  const { boot, tree } = await bootApp('zh', backend);
  assert.equal(boot.requests[0].url, 'api/shengji?action=status');
  assert.equal(boot.requests[0].method, 'GET');
  const listUrl = new URL(boot.requests[1].url, 'http://localhost/');
  assert.equal(listUrl.searchParams.get('action'), 'list');
  assert.equal(listUrl.searchParams.get('limit'), '100');

  const inspected = inspectTree(tree);
  for (const label of ['录音库', '新建文字便签', '设置', '刷新']) {
    assert.ok(inspected.text.includes(label), 'header label missing: ' + label);
  }
  assert.ok(inspected.text.includes('产品周会'));
  assert.ok(inspected.text.includes('灵感便签'));
  assert.ok(inspected.text.includes('01:05'));
  assert.ok(inspected.text.includes('……讨论定价……'));
  assert.ok(inspected.text.includes('待整理'), 'state badge uses the state label');
  assert.ok(inspected.text.includes('需要处理'), 'needs_setup row shows the attention entry');
  assert.ok(inspected.text.includes('No local speech recognition provider is available.'), 'needs_setup error text');
  assert.ok(inspected.text.includes('01:01:01'));
  assert.ok(inspected.text.includes('会议'));
  assert.ok(inspected.text.includes('灵感'));

  // The text note has no duration: its row does not render a clock.
  const rows = elementsOf(tree, (node) => node.props['data-shengji-item'] === 'r-2222222222222-bbbbbbbb');
  assert.equal(rows.length, 1);
  const clockSpans = elementsOf(rows[0], (node) => node.type === 'span' && /^\d{2}:\d{2}(?::\d{2})?$/.test(textOf(node).trim()));
  assert.equal(clockSpans.length, 0, 'a text note must not display a duration');

  const dateText = boot.face.__test.listDate('2026-12-15T06:30:00.000Z', 'zh');
  assert.ok(inspected.text.includes(dateText), 'row shows the local date-time');
  assertTheme(inspected);
  assertNoMissing(boot);
});

test('loading feedback is visible before the first status request settles', async () => {
  const boot = bootClient('zh', { state: { requests: [] }, fetch: () => new Promise(() => {}) });
  boot.face.apply(boot.ctx);
  for (const injection of boot.injections) injection.callback();
  const main = boot.registrations.find((entry) => entry.options.name === 'main');
  const tree = await boot.mount(main.component, {});
  assert.ok(textOf(tree).includes('加载中'), 'loading feedback is visible while status is pending');
});

test('an empty library shows the empty state and the non-blocking onboarding card', async () => {
  const status = fixtureStatus({ counts: { total: 0, todo: 0, working: 0, ready: 0, attention: 0 } });
  const backend = createBackend({ status, items: [] });
  const { boot, tree } = await bootApp('zh', backend);
  const inspected = inspectTree(tree);
  assert.match(inspected.text, /录音库还是空的/);
  assert.match(inspected.text, /欢迎使用声记录音库/);
  assert.match(inspected.text, /查看设置与引导/);
  assert.ok(findButton(tree, '新建文字便签').length >= 1, 'new note stays available');
  assert.ok(findButton(tree, '设置').length >= 1, 'settings stays available');
  assertTheme(inspected);
  assertNoMissing(boot);
});

test('type, status and debounced search filters refetch list with the right query', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);

  const typeSelect = () => elementsOf(tree, (node) => node.type === 'select' && node.props['data-shengji'] === 'type-filter');
  let rendered = tree;
  let selects = elementsOf(rendered, (node) => node.type === 'select' && node.props['data-shengji'] === 'type-filter');
  assert.equal(selects.length, 1);
  selects[0].props.onChange({ target: { value: 'meeting' } });
  rendered = await boot.settle(main.component, {});
  let params = new URL(boot.requests.at(-1).url, 'http://localhost/').searchParams;
  assert.equal(params.get('kind'), 'meeting');

  selects = elementsOf(rendered, (node) => node.type === 'select' && node.props['data-shengji'] === 'type-filter');
  selects[0].props.onChange({ target: { value: 'text' } });
  rendered = await boot.settle(main.component, {});
  params = new URL(boot.requests.at(-1).url, 'http://localhost/').searchParams;
  assert.equal(params.get('type'), 'text');
  assert.equal(params.get('kind'), null);

  selects = elementsOf(rendered, (node) => node.type === 'select' && node.props['data-shengji'] === 'type-filter');
  selects[0].props.onChange({ target: { value: 'all' } });
  rendered = await boot.settle(main.component, {});
  params = new URL(boot.requests.at(-1).url, 'http://localhost/').searchParams;
  assert.equal(params.get('type'), null);

  const statusSelect = elementsOf(rendered, (node) => node.type === 'select' && node.props['data-shengji'] === 'status-filter')[0];
  assert.ok(statusSelect, 'status filter select exists');
  statusSelect.props.onChange({ target: { value: 'attention' } });
  rendered = await boot.settle(main.component, {});
  params = new URL(boot.requests.at(-1).url, 'http://localhost/').searchParams;
  assert.equal(params.get('status'), 'attention');

  // Select option labels come from the dictionary and stay stable.
  const selectText = textOf(rendered);
  for (const label of ['会议', '灵感', '纯文字', '待处理', '整理中', '已整理', '需要处理']) {
    assert.ok(selectText.includes(label), 'filter option missing: ' + label);
  }

  // Debounced search: no request on the immediate render, one after 250ms.
  const beforeSearch = boot.requests.length;
  const search = elementsOf(rendered, (node) => node.type === 'input' && node.props['data-shengji'] === 'search')[0];
  assert.ok(search, 'search input exists');
  search.props.onChange({ target: { value: '定价' } });
  rendered = await boot.settle(main.component, {});
  assert.equal(boot.requests.length, beforeSearch, 'search must be debounced');
  await new Promise((resolve) => setTimeout(resolve, 320));
  rendered = await boot.settle(main.component, {});
  assert.ok(boot.requests.length > beforeSearch, 'debounced search triggers a list fetch');
  params = new URL(boot.requests.at(-1).url, 'http://localhost/').searchParams;
  assert.equal(params.get('q'), '定价');
  assert.equal(params.get('status'), 'attention', 'filters are preserved with the search');
  assertNoMissing(boot);
  assertTheme(inspectTree(rendered));
});

test('clicking a row opens the detail view and back restores the list', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  const row = elementsOf(tree, (node) => node.props['data-shengji-item'] === 'r-1111111111111-aaaaaaaa')[0];
  assert.ok(row, 'row exists');
  row.props.onClick();
  const detailTree = await boot.settle(main.component, {});
  const detailText = textOf(detailTree);
  assert.ok(detailText.includes('录音详情'));
  assert.ok(detailText.includes('r-1111111111111-aaaaaaaa'));
  const viewNode = elementsOf(detailTree, (node) => node.props['data-shengji-view'] === 'detail');
  assert.ok(viewNode.length >= 1, 'view switches to detail');

  const back = findButton(detailTree, '返回录音库');
  assert.ok(back.length >= 1);
  back[0].props.onClick();
  const listTree = await boot.settle(main.component, {});
  assert.ok(textOf(listTree).includes('产品周会'));
  assertNoMissing(boot);
});

test('new text note modal requires text, posts createTextNote, closes and refreshes', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  const open = findButton(tree, '新建文字便签')[0];
  assert.ok(open);
  open.props.onClick();
  let modalTree = await boot.settle(main.component, {});
  let dialogs = elementsOf(modalTree, (node) => node.props.role === 'dialog');
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].props['aria-modal'], true);
  let textareas = elementsOf(modalTree, (node) => node.type === 'textarea');
  assert.equal(textareas.length, 1);
  let submit = elementsOf(modalTree, (node) => node.type === 'button' && textOf(node).trim() === '保存便签')[0];
  assert.ok(submit, 'submit button exists');
  assert.equal(submit.props.disabled, true, 'blank text disables submit');

  textareas[0].props.onChange({ target: { value: '   ' } });
  modalTree = await boot.settle(main.component, {});
  submit = elementsOf(modalTree, (node) => node.type === 'button' && textOf(node).trim() === '保存便签')[0];
  assert.equal(submit.props.disabled, true, 'whitespace-only text stays disabled');

  textareas = elementsOf(modalTree, (node) => node.type === 'textarea');
  textareas[0].props.onChange({ target: { value: '新想法：记录定价' } });
  modalTree = await boot.settle(main.component, {});
  submit = elementsOf(modalTree, (node) => node.type === 'button' && textOf(node).trim() === '保存便签')[0];
  assert.equal(submit.props.disabled, false);

  const before = boot.requests.length;
  submit.props.onClick();
  const afterTree = await boot.settle(main.component, {});
  const posts = boot.requests.slice(before).filter((request) => request.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'api/shengji?action=createTextNote');
  assert.deepEqual(posts[0].body, { text: '新想法：记录定价' });
  assert.equal(elementsOf(afterTree, (node) => node.props.role === 'dialog').length, 0, 'modal closes on success');
  assert.ok(textOf(afterTree).includes('文字便签已创建'), 'success feedback is visible');
  assert.ok(boot.requests.slice(before).some((request) => request.method === 'GET' && request.url.indexOf('action=list') >= 0), 'list refreshes');
  assert.ok(textOf(afterTree).includes('新想法：记录定价'), 'new item appears after refresh');

  // Escape and Cancel close the modal.
  findButton(afterTree, '新建文字便签')[0].props.onClick();
  modalTree = await boot.settle(main.component, {});
  dialogs = elementsOf(modalTree, (node) => node.props.role === 'dialog');
  dialogs[0].props.onKeyDown({ key: 'Escape', preventDefault() {} });
  const closedByEscape = await boot.settle(main.component, {});
  assert.equal(elementsOf(closedByEscape, (node) => node.props.role === 'dialog').length, 0);

  findButton(closedByEscape, '新建文字便签')[0].props.onClick();
  modalTree = await boot.settle(main.component, {});
  const cancel = elementsOf(modalTree, (node) => node.type === 'button' && textOf(node).trim() === '取消')[0];
  cancel.props.onClick();
  const closedByCancel = await boot.settle(main.component, {});
  assert.equal(elementsOf(closedByCancel, (node) => node.props.role === 'dialog').length, 0);
  assertNoMissing(boot);
  assertTheme(inspectTree(closedByCancel));
});

test('createTextNote failure shows the server error.message inside the modal', async () => {
  const backend = createBackend();
  backend.state.failCreate = '便签写入失败：磁盘已满';
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '新建文字便签')[0].props.onClick();
  let rendered = await boot.settle(main.component, {});
  elementsOf(rendered, (node) => node.type === 'textarea')[0].props.onChange({ target: { value: '会失败' } });
  rendered = await boot.settle(main.component, {});
  elementsOf(rendered, (node) => node.type === 'button' && textOf(node).trim() === '保存便签')[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  const dialogs = elementsOf(rendered, (node) => node.props.role === 'dialog');
  assert.equal(dialogs.length, 1, 'modal stays open after a failure');
  assert.ok(textOf(dialogs[0]).includes('便签写入失败：磁盘已满'));
  assertNoMissing(boot);
});

test('settings view shows read-only vault path, disk usage, providers, issues and local guidance', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  const statusRequestsBefore = boot.requests.filter((request) => request.url === 'api/shengji?action=status').length;
  findButton(tree, '设置')[0].props.onClick();
  const rendered = await boot.settle(main.component, {});
  const inspected = inspectTree(rendered);
  const statusRequestsAfter = boot.requests.filter((request) => request.url === 'api/shengji?action=status').length;
  assert.ok(statusRequestsAfter > statusRequestsBefore, 'entering settings reads GET status');

  const sh = boot.dictionaries.zh;
  assert.ok(inspected.text.includes(VAULT_PATH), 'vault path is visible');
  assert.ok(inspected.text.includes('磁盘占用'), 'disk usage label is visible');
  assert.ok(inspected.text.includes(boot.face.__test.formatBytes(1536)), 'formatted byte count is visible');
  assert.ok(inspected.text.includes('录音库存在'));
  assert.ok(inspected.text.includes('可写'));
  assert.ok(inspected.text.includes('index needs rebuild'));
  assert.ok(inspected.text.includes(sh['settings.speech.localUnavailable']));
  assert.ok(inspected.text.includes('本机识别未准备好'));
  assert.ok(inspected.text.includes('不会自动改用云端识别'));
  assert.ok(inspected.text.includes(sh['settings.speech.guidance']));
  assert.ok(inspected.text.includes('sensevoice-local'));
  assert.ok(inspected.text.includes('host-local'));
  assert.ok(inspected.text.includes('unavailable'));
  assert.ok(inspected.text.includes('deepseek-asr'));
  assert.ok(inspected.text.includes('deepseek-official'));
  assert.ok(inspected.text.includes('deepseek-flash'));

  const codes = elementsOf(rendered, (node) => node.type === 'code');
  assert.equal(codes.some((node) => textOf(node) === VAULT_PATH), true, 'vault path uses <code>');
  const inputs = elementsOf(rendered, (node) => node.type === 'input' || node.type === 'textarea');
  for (const input of inputs) {
    assert.notEqual(input.props.value, VAULT_PATH, 'vault path must not be editable');
  }
  assertTheme(inspected);
  assertNoMissing(boot);
});

test('cloud-ready speech with no local provider still shows local recognition unavailable', async () => {
  const status = fixtureStatus({
    settings: { schemaVersion: 1, speechProvider: 'cloud', autoAnalyze: false, analysisConsentAt: null },
    speech: {
      selected: 'cloud',
      ready: true,
      provider: { id: 'deepseek-asr', name: 'DeepSeek ASR', location: 'cloud', phase: 'ready' },
      providers: [{ id: 'deepseek-asr', name: 'DeepSeek ASR', location: 'cloud', phase: 'ready' }],
    },
  });
  const backend = createBackend({ status });
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '设置')[0].props.onClick();
  const rendered = await boot.settle(main.component, {});
  const text = textOf(rendered);
  assert.ok(text.includes('本机识别未准备好'), 'no local provider means local is not ready even when cloud is ready');
  assert.ok(text.includes('不会自动改用云端识别'));
  assert.equal(text.includes('本机识别已准备好。'), false, 'must not fall back to the cloud ready flag');
  assertNoMissing(boot);
});

test('missing vault shows the setup text, issues and a working Recheck button', async () => {
  const status = fixtureStatus({
    vault: { path: '/missing/Vault', exists: false, writable: false, bytes: 0, fileCount: 0 },
    counts: { total: 0, todo: 0, working: 0, ready: 0, attention: 0 },
    issues: [{ code: 'vault_missing', message: 'Vault not found: /missing/Vault' }],
    model: null,
    speech: { selected: 'local', ready: false, provider: null, providers: [] },
  });
  const backend = createBackend({ status, items: [] });
  const { boot, main, tree } = await bootApp('zh', backend);
  // Enter settings through the empty-library onboarding entry.
  const onboardingButton = findButton(tree, '查看设置与引导')[0];
  assert.ok(onboardingButton, 'onboarding offers a settings entry');
  onboardingButton.props.onClick();
  let rendered = await boot.settle(main.component, {});
  const inspected = inspectTree(rendered);
  assert.ok(inspected.text.includes('未找到录音库，请先启动声记录音机创建'));
  assert.ok(inspected.text.includes('Vault not found: /missing/Vault'));
  assert.ok(inspected.text.includes('未配置模型'));
  const rechecks = findButton(rendered, '重新检查');
  assert.ok(rechecks.length >= 1);
  const before = boot.requests.filter((request) => request.url === 'api/shengji?action=status').length;
  rechecks[0].props.onClick();
  await boot.settle(main.component, {});
  const after = boot.requests.filter((request) => request.url === 'api/shengji?action=status').length;
  assert.ok(after > before, 'Recheck fetches status again');
  assertNoMissing(boot);
  assertTheme(inspected);
});

test('auto-analyze switch asks for consent then posts both flags', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '设置')[0].props.onClick();
  let rendered = await boot.settle(main.component, {});
  let switches = elementsOf(rendered, (node) => node.props.role === 'switch');
  assert.equal(switches.length, 1);
  assert.equal(switches[0].props['aria-checked'], false);
  assert.equal(switches[0].type, 'input');
  assert.equal(switches[0].props.type, 'checkbox');

  const updatePosts = () => boot.requests.filter((request) => request.method === 'POST' && request.url === 'api/shengji?action=updateSettings');
  switches[0].props.onChange({ target: { checked: true } });
  rendered = await boot.settle(main.component, {});
  let dialog = elementsOf(rendered, (node) => node.props.role === 'dialog');
  assert.equal(dialog.length, 1, 'turning auto-analyze on prompts first');
  const dialogText = textOf(dialog[0]);
  assert.ok(dialogText.includes('逐字稿'));
  assert.ok(dialogText.includes('当前 DSH 模型'));
  assert.ok(dialogText.includes('不会发送原始音频'));
  assert.ok(dialogText.includes('云端识别'));
  assert.equal(updatePosts().length, 0, 'no POST before confirmation');

  let confirm = elementsOf(dialog[0], (node) => node.type === 'button' && textOf(node).trim() === '确认')[0];
  assert.ok(confirm);
  confirm.props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.equal(updatePosts().length, 1);
  assert.deepEqual(updatePosts()[0].body, { autoAnalyze: true, analysisConsent: true });
  switches = elementsOf(rendered, (node) => node.props.role === 'switch');
  assert.equal(switches[0].props['aria-checked'], true, 'settings update applied from the POST response');
  assert.ok(textOf(rendered).includes('设置已保存'));

  // Turning it off posts only autoAnalyze:false.
  switches[0].props.onChange({ target: { checked: false } });
  rendered = await boot.settle(main.component, {});
  const offPosts = updatePosts();
  assert.equal(offPosts.length, 2);
  assert.deepEqual(offPosts[1].body, { autoAnalyze: false });
  assertNoMissing(boot);
});

test('auto-analyze without prior consent needs no extra consent flag when consent exists', async () => {
  const status = fixtureStatus();
  status.settings = { schemaVersion: 1, speechProvider: 'local', autoAnalyze: false, analysisConsentAt: '2026-12-01T00:00:00.000Z' };
  const backend = createBackend({ status });
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '设置')[0].props.onClick();
  let rendered = await boot.settle(main.component, {});
  const sw = elementsOf(rendered, (node) => node.props.role === 'switch')[0];
  sw.props.onChange({ target: { checked: true } });
  rendered = await boot.settle(main.component, {});
  assert.equal(elementsOf(rendered, (node) => node.props.role === 'dialog').length, 0, 'no consent dialog when consent exists');
  const posts = boot.requests.filter((request) => request.method === 'POST' && request.url === 'api/shengji?action=updateSettings');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { autoAnalyze: true });
  assertNoMissing(boot);
});

test('cloud speech provider confirms first and local applies immediately', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '设置')[0].props.onClick();
  let rendered = await boot.settle(main.component, {});
  const updatePosts = () => boot.requests.filter((request) => request.method === 'POST' && request.url === 'api/shengji?action=updateSettings');

  const radios = elementsOf(rendered, (node) => node.type === 'input' && node.props.type === 'radio');
  assert.equal(radios.length, 2);
  const cloudRadio = radios.find((node) => node.props.value === 'cloud');
  assert.ok(cloudRadio, 'cloud radio exists');
  assert.equal(radios.find((node) => node.props.value === 'local').props.checked, true);

  cloudRadio.props.onChange({ target: { checked: true, value: 'cloud' } });
  rendered = await boot.settle(main.component, {});
  let dialogs = elementsOf(rendered, (node) => node.props.role === 'dialog');
  assert.equal(dialogs.length, 1, 'cloud selection prompts first');
  assert.ok(textOf(dialogs[0]).includes('DeepSeek 语音识别服务'));
  assert.equal(updatePosts().length, 0, 'no POST before cloud confirmation');

  // Cancel keeps everything unchanged.
  elementsOf(dialogs[0], (node) => node.type === 'button' && textOf(node).trim() === '取消')[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.equal(updatePosts().length, 0);
  assert.equal(elementsOf(rendered, (node) => node.props.role === 'dialog').length, 0);

  // Confirm now posts speechProvider:'cloud'.
  let cloud = elementsOf(rendered, (node) => node.type === 'input' && node.props.type === 'radio' && node.props.value === 'cloud')[0];
  cloud.props.onChange({ target: { checked: true, value: 'cloud' } });
  rendered = await boot.settle(main.component, {});
  dialogs = elementsOf(rendered, (node) => node.props.role === 'dialog');
  elementsOf(dialogs[0], (node) => node.type === 'button' && textOf(node).trim() === '确认')[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.equal(updatePosts().length, 1);
  assert.deepEqual(updatePosts()[0].body, { speechProvider: 'cloud' });
  cloud = elementsOf(rendered, (node) => node.type === 'input' && node.props.type === 'radio' && node.props.value === 'cloud')[0];
  assert.equal(cloud.props.checked, true);

  // Local is applied directly, with no confirmation dialog.
  const local = elementsOf(rendered, (node) => node.type === 'input' && node.props.type === 'radio' && node.props.value === 'local')[0];
  local.props.onChange({ target: { checked: true, value: 'local' } });
  rendered = await boot.settle(main.component, {});
  assert.equal(elementsOf(rendered, (node) => node.props.role === 'dialog').length, 0);
  assert.equal(updatePosts().length, 2);
  assert.deepEqual(updatePosts()[1].body, { speechProvider: 'local' });
  assertNoMissing(boot);
  assertTheme(inspectTree(rendered));
});

test('rebuild index posts rebuildIndex and shows the count; failures are visible', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  findButton(tree, '设置')[0].props.onClick();
  let rendered = await boot.settle(main.component, {});
  let rebuild = elementsOf(rendered, (node) => node.type === 'button' && textOf(node).trim() === '重建索引');
  assert.equal(rebuild.length, 1);
  rebuild[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  const post = boot.requests.find((request) => request.method === 'POST' && request.url === 'api/shengji?action=rebuildIndex');
  assert.ok(post, 'rebuildIndex POST happened');
  assert.ok(textOf(rendered).includes('索引已重建，共 3 条。'));

  backend.state.failRebuild = '索引重建失败';
  rebuild = elementsOf(rendered, (node) => node.type === 'button' && textOf(node).trim() === '重建索引');
  rebuild[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.ok(textOf(rendered).includes('索引重建失败'));
  assert.ok(elementsOf(rendered, (node) => node.props.role === 'alert').length >= 1);
  assertNoMissing(boot);
});

test('status and list errors surface response error.message and retry works', async () => {
  const backend = createBackend();
  backend.state.failStatus = '服务暂时不可用';
  const { boot, main, tree } = await bootApp('zh', backend);
  let rendered = tree;
  assert.ok(textOf(rendered).includes('服务暂时不可用'));
  const retry = findButton(rendered, '重试');
  assert.ok(retry.length >= 1, 'status error offers a retry button');
  backend.state.failStatus = null;
  retry[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.ok(textOf(rendered).includes('产品周会'));
  assert.equal(textOf(rendered).includes('服务暂时不可用'), false);

  // List failure and its retry.
  backend.state.failList = '列表读取失败';
  const reload = findButton(rendered, '刷新')[0];
  reload.props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.ok(textOf(rendered).includes('列表读取失败'));
  backend.state.failList = null;
  const listRetry = findButton(rendered, '重试');
  assert.ok(listRetry.length >= 1);
  listRetry[0].props.onClick();
  rendered = await boot.settle(main.component, {});
  assert.ok(textOf(rendered).includes('产品周会'));
  assert.equal(textOf(rendered).includes('列表读取失败'), false);
  assertNoMissing(boot);
});

test('active items poll the list every 2500ms only while visible and clear the timer when idle', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('zh', backend);
  assert.equal(boot.intervals.size, 1, 'an active item schedules a poll');
  const entry = [...boot.intervals.values()][0];
  assert.equal(entry.ms, 2500);

  boot.documentObject.visibilityState = 'hidden';
  const beforeHidden = boot.requests.length;
  entry.callback();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await boot.settle(main.component, {});
  assert.equal(boot.requests.length, beforeHidden, 'hidden page does not poll');

  boot.documentObject.visibilityState = 'visible';
  entry.callback();
  await boot.settle(main.component, {});
  assert.ok(boot.requests.length > beforeHidden, 'visible page polls');
  assert.ok(boot.requests[boot.requests.length - 1].url.indexOf('action=list') >= 0);

  // Once no item is active, the timer is cleared.
  backend.state.items = backend.state.items.filter((item) => item.state !== 'transcribing');
  const poll = [...boot.intervals.values()][0];
  poll.callback();
  await boot.settle(main.component, {});
  assert.equal(boot.intervals.size, 0, 'no active items means no timer');
  assertNoMissing(boot);
});

test('pure helpers behave as specified', () => {
  const backend = createBackend();
  const boot = bootClient('zh', backend);
  const helpers = boot.face.__test;
  assert.equal(helpers.formatClock(0), '00:00');
  assert.equal(helpers.formatClock(65000), '01:05');
  assert.equal(helpers.formatClock(3661000), '01:01:01');
  assert.equal(helpers.formatClock(3600000), '01:00:00');
  assert.equal(helpers.formatClock(59999), '00:59');

  assert.equal(helpers.formatBytes(0), '0 B');
  assert.equal(helpers.formatBytes(1023), '1023 B');
  assert.equal(helpers.formatBytes(1024), '1.0 KB');
  assert.equal(helpers.formatBytes(1536), '1.5 KB');
  assert.equal(helpers.formatBytes(1048576), '1.0 MB');

  assert.equal(helpers.statusGroup('queued'), 'todo');
  assert.equal(helpers.statusGroup('transcribed'), 'todo');
  assert.equal(helpers.statusGroup('transcribing'), 'working');
  assert.equal(helpers.statusGroup('analyzing'), 'working');
  assert.equal(helpers.statusGroup('ready'), 'ready');
  assert.equal(helpers.statusGroup('needs_setup'), 'attention');
  assert.equal(helpers.statusGroup('failed'), 'attention');

  assert.equal(helpers.stateLabelKey('transcribed'), 'state.transcribed');
  assert.equal(typeof boot.face.__test.stateLabelKey('nonesuch'), 'string');

  assert.equal(helpers.buildListQuery({ q: ' 定价 ', kind: 'meeting' }), 'q=%E5%AE%9A%E4%BB%B7&kind=meeting');
  assert.equal(helpers.buildListQuery({ q: 'a b', type: 'text', status: 'attention' }), 'q=a+b&type=text&status=attention');
  assert.equal(helpers.buildListQuery({ q: '', kind: 'all', type: '', status: 'all' }), '');
  assert.equal(helpers.buildListQuery({}), '');

  assert.equal(helpers.listDate('', 'zh'), '');
  assert.equal(helpers.listDate('not-a-date', 'zh'), '');
  const formatted = helpers.listDate('2026-12-15T06:30:00.000Z', 'zh');
  assert.ok(formatted.includes('2026'));
  assert.ok(/\d{2}:\d{2}/.test(formatted));

  const segments = [
    { index: 0, startMs: 0, endMs: 1000, text: 'a' },
    { index: 1, startMs: 2000, endMs: 3000, text: 'b' },
  ];
  assert.equal(helpers.segmentAt(segments, -1), null);
  assert.equal(helpers.segmentAt(segments, 0), segments[0]);
  assert.equal(helpers.segmentAt(segments, 999), segments[0]);
  assert.equal(helpers.segmentAt(segments, 1000), segments[0], 'gap keeps the previous segment');
  assert.equal(helpers.segmentAt(segments, 2000), segments[1]);
  assert.equal(helpers.segmentAt(segments, 2999), segments[1]);
  assert.equal(helpers.segmentAt(segments, 9999), segments[1]);
  assert.equal(helpers.segmentAt([], 0), null);
  assert.equal(helpers.segmentAt(null, 0), null);
});

test('renders in English without missing keys and visits settings in English', async () => {
  const backend = createBackend();
  const { boot, main, tree } = await bootApp('en', backend);
  let inspected = inspectTree(tree);
  for (const label of ['Voice library', 'New text note', 'Settings', 'Refresh', 'To do', 'Needs attention', 'Meeting', 'Text only']) {
    assert.ok(inspected.text.includes(label), 'english label missing: ' + label);
  }
  const open = findButton(tree, 'Settings')[0];
  open.props.onClick();
  const rendered = await boot.settle(main.component, {});
  inspected = inspectTree(rendered);
  assert.ok(inspected.text.includes('Vault location'));
  assert.ok(inspected.text.includes('Disk usage'));
  assert.ok(inspected.text.includes('On-device recognition is not ready'));
  assert.ok(inspected.text.includes('No model configured') || inspected.text.includes('Current model:'));
  assertTheme(inspected);
  assertNoMissing(boot);
});

test('client source does not import Harness client packages, touch document.body, or use raw colors', () => {
  assert.doesNotMatch(CLIENT_SOURCE, /require\(['"]@deepseek-ai\//);
  assert.doesNotMatch(CLIENT_SOURCE, /document\.body/);
  assert.doesNotMatch(CLIENT_SOURCE, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CLIENT_SOURCE, /\brgba?\(/);
  assert.doesNotMatch(CLIENT_SOURCE, /<iframe|iframe/);
});
