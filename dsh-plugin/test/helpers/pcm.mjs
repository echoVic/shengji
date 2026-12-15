// PCM / WAV fixtures for Task 3 windowing and speech tests.
// 16 kHz, mono, signed 16-bit little-endian PCM: 32 bytes per millisecond.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const SAMPLE_RATE = 16000;
export const BYTES_PER_MS = 32;

function toneCycle() {
  // A 250 Hz sine (64 samples) with amplitude 6000: RMS is ~4243, well above
  // the default 500 silence threshold.
  const cycle = Buffer.alloc(64 * 2);
  for (let i = 0; i < 64; i += 1) {
    cycle.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * i) / 64)), i * 2);
  }
  return cycle;
}

/**
 * Build 16 kHz mono PCM16 for durationMs. The baseline is a tone; each span
 * with `kind: 'silence'` zeroes [from, to) milliseconds. Spans default to
 * silence when kind is omitted.
 */
export function makePcm(durationMs, spans = []) {
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    throw new TypeError('makePcm durationMs must be a positive integer');
  }
  const pcm = Buffer.alloc(durationMs * BYTES_PER_MS);
  const cycle = toneCycle();
  for (let offset = 0; offset < pcm.length; offset += cycle.length) {
    cycle.copy(pcm, offset, 0, Math.min(cycle.length, pcm.length - offset));
  }
  for (const span of spans) {
    if (!span || span.kind === 'tone') continue;
    const from = Math.max(0, Math.min(durationMs, span.from ?? 0));
    const to = Math.max(0, Math.min(durationMs, span.to ?? 0));
    if (to > from) pcm.fill(0, from * BYTES_PER_MS, to * BYTES_PER_MS);
  }
  return pcm;
}

/** Independent canonical 44-byte WAV encoder used by tests (mirrors lib/wav.js). */
export function encodeWav(pcm) {
  if (!(pcm instanceof Uint8Array)) throw new TypeError('encodeWav expects bytes');
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = Buffer.alloc(44 + data.length);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + data.length, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24);
  out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(data.length, 40);
  out.set(data, 44);
  return out;
}

/** Build a valid v1 audio manifest for durationMs split into chunkMs chunks. */
export function manifestFor(durationMs, { chunkMs = 30000 } = {}) {
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    throw new TypeError('manifestFor durationMs must be a positive integer');
  }
  if (!Number.isInteger(chunkMs) || chunkMs <= 0) {
    throw new TypeError('manifestFor chunkMs must be a positive integer');
  }
  const chunks = [];
  let startMs = 0;
  let index = 1;
  while (startMs < durationMs) {
    const partMs = Math.min(chunkMs, durationMs - startMs);
    chunks.push({
      index,
      file: `audio/${String(index).padStart(6, '0')}.wav`,
      startMs,
      durationMs: partMs,
      bytes: 44 + partMs * BYTES_PER_MS,
    });
    startMs += partMs;
    index += 1;
  }
  return {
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
      totalDurationMs: durationMs,
      chunks,
    },
    markers: [],
    capture: { deviceName: 'test microphone' },
  };
}

/** Manifest whose total duration is the PCM byte length at 32 bytes per ms. */
export function manifestForPcm(pcm, options = {}) {
  if (pcm.length % BYTES_PER_MS !== 0) {
    throw new TypeError('manifestForPcm requires PCM length to be a multiple of 32 bytes');
  }
  return manifestFor(pcm.length / BYTES_PER_MS, options);
}

/**
 * Write one canonical WAV per manifest chunk under vaultPath. `pcm` is the
 * concatenated raw PCM for the whole manifest; chunk bytes come from durationMs.
 */
export async function writeChunkedAudio(vaultPath, manifest, pcm) {
  let offset = 0;
  for (const chunk of manifest.audio.chunks) {
    const byteLength = chunk.durationMs * BYTES_PER_MS;
    const body = pcm.subarray(offset, offset + byteLength);
    if (body.length !== byteLength) throw new Error(`pcm is too short for chunk ${chunk.index}`);
    const wav = encodeWav(body);
    if (wav.length !== chunk.bytes) {
      throw new Error(`chunk ${chunk.index} bytes ${chunk.bytes} do not match encoded WAV ${wav.length}`);
    }
    const file = join(vaultPath, chunk.file);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, wav);
    offset += byteLength;
  }
  if (offset !== pcm.length) throw new Error('pcm is longer than the manifest chunks');
  return manifest;
}
