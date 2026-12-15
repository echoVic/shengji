import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, inject, createShengjiPlugin } from '../index.js';
import { ShengjiService } from '../lib/service.js';
import { fakeSpeechService } from './helpers/fixtures.mjs';

function vaultDirFor(home) {
  return join(home, 'Library', 'Application Support', 'Shengji', 'Vault');
}

function makeContext() {
  const routes = [];
  const tools = [];
  const effects = [];
  const services = {
    tools: {
      register(definition) {
        tools.push(definition);
        return () => {};
      },
    },
  };
  const ctx = {
    logger: { warn() {}, info() {} },
    connection: {
      fetch: {
        register(options) {
          routes.push(options);
          return () => {};
        },
      },
    },
    get(name) {
      return services[name];
    },
    effect(fn, label) {
      const result = fn();
      effects.push({ label, dispose: typeof result === 'function' ? result : null });
      return result;
    },
  };
  return { ctx, routes, tools, effects };
}

test('plugin injects connection and apply registers the fixed route plus two read-only tools', async (t) => {
  assert.deepEqual(inject, ['connection']);
  const home = await mkdtemp(join(tmpdir(), 'shengji-home-'));
  const oldHome = process.env.HOME;
  t.after(async () => {
    process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  const vault = vaultDirFor(home);
  await mkdir(vault, { recursive: true });

  const { ctx, routes, tools, effects } = makeContext();
  apply(ctx);

  assert.equal(routes.length, 1);
  const route = routes[0];
  assert.equal(route.path, '/api/shengji');
  assert.ok(Array.isArray(route.methods));
  assert.ok(route.methods.includes('GET'));
  assert.ok(route.methods.includes('POST'));
  assert.equal(route.requestBody, 'buffered');
  assert.equal(typeof route.fetch, 'function');
  assert.deepEqual(tools.map((definition) => definition.name).sort(), ['voice_notes_read', 'voice_notes_search']);
  assert.equal(tools.length, 2);

  const response = await route.fetch(new Request('http://localhost/api/shengji?action=status'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.vault.exists, true);
  assert.equal(body.vault.path, vault);

  for (const effect of [...effects].reverse()) {
    if (effect.dispose) await effect.dispose();
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  process.env.HOME = oldHome;
});

test('createShengjiPlugin returns a handler that awaits start and a stop function', async (t) => {
  const vault = await mkdtemp(join(tmpdir(), 'shengji-plugin-'));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const speech = fakeSpeechService();
  const ctx = {
    logger: { warn() {}, info() {} },
    get(name) {
      if (name === 'speechToText') return speech;
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) };
      }
      return undefined;
    },
  };
  const plugin = createShengjiPlugin({ ctx, vaultPath: vault, watch: false });
  assert.ok(plugin.service instanceof ShengjiService);
  assert.equal(typeof plugin.handler, 'function');
  assert.equal(typeof plugin.stop, 'function');

  const response = await plugin.handler(new Request('http://localhost/api/shengji?action=status'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.vault.exists, true);
  assert.equal(body.vault.path, vault);
  assert.equal(body.speech.ready, true);
  assert.equal(body.speech.provider.id, 'sensevoice-local');
  assert.deepEqual(body.model, { provider: 'deepseek-official', model: 'deepseek-chat' });

  await plugin.stop();
  await plugin.stop();
});

test('plugin handler reports a missing vault without creating it', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'shengji-plugin-missing-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const vault = join(parent, 'Vault');
  const plugin = createShengjiPlugin({
    ctx: { get() { return undefined; } },
    vaultPath: vault,
    watch: false,
  });
  const response = await plugin.handler(new Request('http://localhost/api/shengji?action=status'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.vault.exists, false);
  assert.equal(existsSync(vault), false);
  await plugin.stop();
});
