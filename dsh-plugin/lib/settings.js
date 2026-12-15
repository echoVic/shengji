import { join } from 'node:path';
import { assertSettings } from './contracts.js';
import { ensureDshLayout, readJsonFile, writeJsonAtomic } from './vault.js';

export const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 1,
  speechProvider: 'local',
  autoAnalyze: false,
  analysisConsentAt: null,
});

export async function readSettings(vaultPath) {
  const doc = await readJsonFile(join(vaultPath, '.state', 'settings.json'));
  if (doc === null) return { ...DEFAULT_SETTINGS };
  return assertSettings(doc);
}

export async function writeSettings(vaultPath, next) {
  const settings = assertSettings(next);
  await ensureDshLayout(vaultPath);
  await writeJsonAtomic(join(vaultPath, '.state', 'settings.json'), settings);
  return settings;
}
