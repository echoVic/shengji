/**
 * Shengji DSH plugin Host entry: create one ShengjiService, register the
 * /api/shengji connection route and the two read-only agent tools.
 */
import { ShengjiService } from './lib/service.js';
import { defaultVaultPath } from './lib/vault.js';
import { ROUTE, createHttpHandler } from './lib/http.js';
import { registerVoiceTools } from './lib/tools.js';

export const inject = ['connection'];
export { ROUTE };

function optional(ctx, name) {
  try {
    return ctx !== null && ctx !== undefined && typeof ctx.get === 'function' ? ctx.get(name) : undefined;
  } catch {
    return undefined;
  }
}

function logStartFailure(ctx, error) {
  try {
    const logger = ctx && ctx.logger;
    if (!logger) return;
    const code = error && typeof error.code === 'string' ? error.code : 'start_failed';
    if (typeof logger.warn === 'function') logger.warn('shengji: service start failed', { code });
    else if (typeof logger.info === 'function') logger.info('shengji: service start failed', { code });
  } catch {}
}

/**
 * Build the plugin pieces for tests without touching ctx registrations.
 * Optional services are read lazily from ctx; explicit options can override.
 */
export function createShengjiPlugin({
  ctx = {},
  vaultPath = defaultVaultPath(),
  speechToText,
  llm,
  agentDefaultModel,
  ...serviceOptions
} = {}) {
  const service = new ShengjiService({
    vaultPath,
    logger: ctx ? ctx.logger : undefined,
    speechToText: speechToText || (() => optional(ctx, 'speechToText')),
    llm: llm || (() => optional(ctx, 'llm')),
    agentDefaultModel: agentDefaultModel || (() => optional(ctx, 'agentDefaultModel')),
    ...serviceOptions,
  });
  const handler = createHttpHandler(service);
  const stop = () => service.stop();
  return { service, handler, stop };
}

/**
 * Host apply: own the service lifecycle, one fixed fetch route and the two
 * optional read-only tools.
 */
export function apply(ctx) {
  const plugin = createShengjiPlugin({ ctx, vaultPath: defaultVaultPath() });
  const { service, handler } = plugin;

  ctx.effect(() => {
    service.start().catch((error) => {
      logStartFailure(ctx, error);
    });
    return () => { void service.stop(); };
  }, 'shengji: service');

  const connection = ctx.connection || optional(ctx, 'connection');
  if (connection && connection.fetch && typeof connection.fetch.register === 'function') {
    ctx.effect(() => connection.fetch.register({
      path: ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: handler,
    }), 'shengji: route');
  }

  registerVoiceTools(ctx, service);
}
