/**
 * Canonical 16 kHz mono PCM16 WAV parsing/encoding, bounded random-access PCM
 * reads over manifest chunks, pause-aware window planning and WAV builders.
 */
import { open, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertManifest } from './contracts.js';
import { ShengjiError } from './errors.js';

export const MAX_WINDOW_MS = 90000;
export const MAX_WINDOW_BYTES = 7 * 1024 * 1024;

// 16 kHz * mono * 16-bit = 32 bytes per millisecond.
const BYTES_PER_MS = 32;

function invalidAudio(message, cause) {
  const error = new ShengjiError('invalid_audio', message, 422);
  if (cause !== undefined) error.cause = cause;
  return error;
}

function toByteView(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('WAV input must be a Buffer, Uint8Array or ArrayBuffer');
}

function decodeFormat(view) {
  if (view.length < 16) throw invalidAudio('WAV fmt chunk is shorter than 16 bytes');
  const formatTag = view.readUInt16LE(0);
  const channels = view.readUInt16LE(2);
  const sampleRate = view.readUInt32LE(4);
  const bitsPerSample = view.readUInt16LE(14);
  if (formatTag !== 1) throw invalidAudio(`WAV encoding is not PCM (format tag ${formatTag})`);
  if (channels !== 1) throw invalidAudio(`WAV must be mono, got ${channels} channels`);
  if (sampleRate !== 16000) throw invalidAudio(`WAV sample rate must be 16000 Hz, got ${sampleRate}`);
  if (bitsPerSample !== 16) throw invalidAudio(`WAV must be 16-bit PCM, got ${bitsPerSample} bits`);
  return { sampleRate, channels, bitsPerSample };
}

function durationMsFor(dataBytes, fmt) {
  if (dataBytes <= 0) throw invalidAudio('WAV data chunk is empty');
  const frameBytes = fmt.channels * (fmt.bitsPerSample / 8);
  if (dataBytes % frameBytes !== 0) throw invalidAudio('WAV data is not aligned to 16-bit samples');
  return (dataBytes / (fmt.sampleRate * frameBytes)) * 1000;
}

/**
 * Parse one canonical 16 kHz mono PCM16 WAV from memory. Any RIFF/chunk length
 * inconsistency or non-PCM16/16 kHz/mono format throws .code = 'invalid_audio'.
 * @returns {{dataOffset:number, dataBytes:number, durationMs:number, sampleRate:number, channels:number, bitsPerSample:number}}
 */
export function parseWavBytes(buffer) {
  const buf = toByteView(buffer);
  if (buf.length < 12) throw invalidAudio(`WAV is too short (${buf.length} bytes)`);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw invalidAudio('WAV is missing the RIFF magic');
  if (buf.toString('ascii', 8, 12) !== 'WAVE') throw invalidAudio('WAV is missing the WAVE id');
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 !== buf.length) {
    throw invalidAudio(`RIFF size ${riffSize} does not match file length ${buf.length}`);
  }
  let fmt = null;
  let dataOffset = -1;
  let dataBytes = -1;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body + size > buf.length) throw invalidAudio(`WAV chunk ${JSON.stringify(id)} exceeds file length`);
    if (id === 'fmt ') {
      if (size < 16) throw invalidAudio('WAV fmt chunk is shorter than 16 bytes');
      fmt = decodeFormat(buf.subarray(body, body + 16));
    } else if (id === 'data') {
      dataOffset = body;
      dataBytes = size;
    }
    pos = body + size + (size % 2);
  }
  if (pos !== buf.length) throw invalidAudio('WAV chunk lengths do not add up to the file length');
  if (!fmt) throw invalidAudio('WAV is missing an fmt chunk');
  if (dataOffset < 0) throw invalidAudio('WAV is missing a data chunk');
  const durationMs = durationMsFor(dataBytes, fmt);
  return { dataOffset, dataBytes, durationMs, sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: fmt.bitsPerSample };
}

/** Encode raw PCM as a canonical 44-byte WAV header followed by the PCM bytes. */
export function encodeWav(pcm) {
  if (!(pcm instanceof Uint8Array)) throw new TypeError('encodeWav expects a Uint8Array');
  const src = toByteView(pcm);
  if (src.length > 0xffffffff - 36) throw new RangeError('PCM is too large for a WAV data chunk');
  const out = Buffer.allocUnsafe(44 + src.length);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + src.length, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(16000, 24);
  out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(src.length, 40);
  out.set(src, 44);
  return out;
}

async function readExact(fh, length, position, label) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, position + done);
    if (bytesRead === 0) throw invalidAudio(`${label}: unexpected end of file`);
    done += bytesRead;
  }
  return buf;
}

// Parse header chunks only, using positional reads. Data is never loaded here.
async function readWavFileInfo(fh, label) {
  const info = await fh.stat();
  const fileSize = info.size;
  if (fileSize < 12) throw invalidAudio(`${label}: WAV is too short`);
  const lead = await readExact(fh, 12, 0, label);
  if (lead.toString('ascii', 0, 4) !== 'RIFF') throw invalidAudio(`${label}: WAV is missing the RIFF magic`);
  if (lead.toString('ascii', 8, 12) !== 'WAVE') throw invalidAudio(`${label}: WAV is missing the WAVE id`);
  const riffSize = lead.readUInt32LE(4);
  if (riffSize + 8 !== fileSize) {
    throw invalidAudio(`${label}: RIFF size ${riffSize} does not match file length ${fileSize}`);
  }
  let fmt = null;
  let dataOffset = -1;
  let dataBytes = -1;
  let pos = 12;
  while (pos + 8 <= fileSize) {
    const header = await readExact(fh, 8, pos, label);
    const id = header.toString('ascii', 0, 4);
    const size = header.readUInt32LE(4);
    const body = pos + 8;
    if (body + size > fileSize) throw invalidAudio(`${label}: WAV chunk ${JSON.stringify(id)} exceeds file length`);
    if (id === 'fmt ') {
      if (size < 16) throw invalidAudio(`${label}: WAV fmt chunk is shorter than 16 bytes`);
      fmt = decodeFormat(await readExact(fh, 16, body, label));
    } else if (id === 'data') {
      dataOffset = body;
      dataBytes = size;
    }
    pos = body + size + (size % 2);
  }
  if (pos !== fileSize) throw invalidAudio(`${label}: WAV chunk lengths do not add up to the file length`);
  if (!fmt) throw invalidAudio(`${label}: WAV is missing an fmt chunk`);
  if (dataOffset < 0) throw invalidAudio(`${label}: WAV is missing a data chunk`);
  const durationMs = durationMsFor(dataBytes, fmt);
  return {
    dataOffset, dataBytes, durationMs,
    sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: fmt.bitsPerSample,
    fileSize,
  };
}

function assertAudioManifest(manifest) {
  try {
    assertManifest(manifest);
  } catch (error) {
    throw invalidAudio(error instanceof Error ? error.message : String(error), error);
  }
  if (!manifest.audio) throw invalidAudio('manifest.audio is required for audio processing');
  return manifest;
}

async function fileExists(path) {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

// Callers may pass the record source directory, the record directory or the
// vault root; resolve chunk.file against the first location that contains it.
async function resolveChunkBase(vaultPath, manifest) {
  const root = resolve(vaultPath);
  const first = manifest?.audio?.chunks?.[0];
  if (!first || typeof first.file !== 'string') return root;
  const candidates = [root];
  if (typeof manifest.id === 'string') candidates.push(join(root, 'library', manifest.id, 'source'));
  candidates.push(join(root, 'source'));
  for (const base of candidates) {
    if (await fileExists(join(base, first.file))) return base;
  }
  return root;
}

async function openChunk(vaultPath, manifest, file) {
  const root = resolve(vaultPath);
  const candidates = [join(root, file)];
  if (typeof manifest.id === 'string') candidates.push(join(root, 'library', manifest.id, 'source', file));
  candidates.push(join(root, 'source', file));
  let lastError;
  for (const candidate of candidates) {
    try {
      return await open(candidate, 'r');
    } catch (error) {
      lastError = error;
    }
  }
  throw invalidAudio(`audio chunk is missing or unreadable: ${file}`, lastError);
}

async function validateAudioFiles(vaultPath, manifest) {
  const base = await resolveChunkBase(vaultPath, manifest);
  for (const chunk of manifest.audio.chunks) {
    let fh;
    try {
      fh = await open(join(base, chunk.file), 'r');
    } catch (error) {
      throw invalidAudio(`audio chunk is missing or unreadable: ${chunk.file}`, error);
    }
    try {
      const info = await readWavFileInfo(fh, chunk.file);
      if (info.fileSize !== chunk.bytes) {
        throw invalidAudio(`audio chunk ${chunk.file} is ${info.fileSize} bytes, manifest says ${chunk.bytes}`);
      }
      if (info.durationMs !== chunk.durationMs) {
        throw invalidAudio(`audio chunk ${chunk.file} is ${info.durationMs} ms, manifest says ${chunk.durationMs}`);
      }
    } finally {
      await fh.close();
    }
  }
  return base;
}

/**
 * Read the PCM bytes intersecting [startMs, endMs) from only the intersecting
 * chunk files. Chunk headers are parsed with positional reads and only the
 * overlapping data slice is read; files are never read wholesale.
 * @returns {Promise<Buffer>}
 */
export async function readPcmRange(vaultPath, manifest, startMs, endMs) {
  assertAudioManifest(manifest);
  const audio = manifest.audio;
  const total = audio.totalDurationMs;
  if (!Number.isInteger(startMs) || !Number.isInteger(endMs) || startMs < 0 || endMs > total || endMs <= startMs) {
    throw invalidAudio(`invalid PCM range [${startMs}, ${endMs}) for ${total} ms audio`);
  }
  const parts = [];
  for (const chunk of audio.chunks) {
    const chunkStart = chunk.startMs;
    const chunkEnd = chunk.startMs + chunk.durationMs;
    if (chunkEnd <= startMs || chunkStart >= endMs) continue;
    const fh = await openChunk(vaultPath, manifest, chunk.file);
    try {
      const info = await readWavFileInfo(fh, chunk.file);
      if (info.fileSize !== chunk.bytes) {
        throw invalidAudio(`audio chunk ${chunk.file} is ${info.fileSize} bytes, manifest says ${chunk.bytes}`);
      }
      if (info.durationMs !== chunk.durationMs) {
        throw invalidAudio(`audio chunk ${chunk.file} is ${info.durationMs} ms, manifest says ${chunk.durationMs}`);
      }
      const fromMs = Math.max(startMs, chunkStart) - chunkStart;
      const toMs = Math.min(endMs, chunkEnd) - chunkStart;
      const fromByte = fromMs * BYTES_PER_MS;
      const toByte = toMs * BYTES_PER_MS;
      const length = toByte - fromByte;
      if (length <= 0) continue;
      const out = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await fh.read(out, done, length - done, info.dataOffset + fromByte + done);
        if (bytesRead <= 0) throw invalidAudio(`audio chunk ${chunk.file}: unexpected end of data`);
        done += bytesRead;
      }
      parts.push(out);
    } finally {
      await fh.close();
    }
  }
  return Buffer.concat(parts);
}

/**
 * Find a pause-aware cut point inside [max(minCutMs, limitMs-searchMs), limitMs).
 * Frames are 20ms by default and aligned to absolute 20ms boundaries; only
 * frames fully inside the search range are considered. A qualifying run has at
 * least ceil(silenceMs/frameMs) frames whose RMS is <= rmsThreshold. The last
 * qualifying run wins and its midpoint is floored to a frame boundary. Without
 * a qualifying run the hard cut is floor(limitMs/frameMs)*frameMs.
 */
export function findPauseCut(pcm, limitMs, {
  minCutMs = 10000, searchMs = 10000, frameMs = 20, silenceMs = 300, rmsThreshold = 500,
} = {}) {
  const bytes = toByteView(pcm);
  const fallback = Math.floor(limitMs / frameMs) * frameMs;
  if (!(frameMs > 0) || !Number.isFinite(limitMs)) return fallback;
  const frameBytes = Math.floor(frameMs * BYTES_PER_MS);
  if (frameBytes < 2) return fallback;
  const samplesPerFrame = Math.floor(frameBytes / 2);
  const frameCount = Math.floor(bytes.length / frameBytes);
  const lowMs = Math.max(minCutMs, limitMs - searchMs);
  const firstFrame = Math.max(0, Math.ceil(lowMs / frameMs));
  const lastFrame = Math.min(Math.floor(limitMs / frameMs), frameCount);
  const neededFrames = Math.max(1, Math.ceil(silenceMs / frameMs));
  let runStart = -1;
  let best = null;
  for (let frame = firstFrame; frame < lastFrame; frame += 1) {
    const offset = frame * frameBytes;
    let sum = 0; // Float64 accumulation avoids 32-bit overflow on loud frames.
    for (let i = 0; i < samplesPerFrame; i += 1) {
      const sample = bytes.readInt16LE(offset + i * 2);
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / samplesPerFrame);
    if (rms <= rmsThreshold) {
      if (runStart < 0) runStart = frame;
    } else if (runStart >= 0) {
      if (frame - runStart >= neededFrames) best = { start: runStart, end: frame };
      runStart = -1;
    }
  }
  if (runStart >= 0 && lastFrame - runStart >= neededFrames) {
    best = { start: runStart, end: lastFrame };
  }
  if (!best) return fallback;
  const midFrame = Math.floor((best.start + best.end) / 2);
  return midFrame * frameMs;
}

function windowLimit(options) {
  const requestedMs = options.maxWindowMs ?? MAX_WINDOW_MS;
  const requestedBytes = options.maxWindowBytes ?? MAX_WINDOW_BYTES;
  if (!Number.isFinite(requestedMs) || !Number.isFinite(requestedBytes)) {
    throw new RangeError('window limits must be finite numbers');
  }
  const maxWindowMs = Math.min(MAX_WINDOW_MS, Math.floor(requestedMs));
  const maxWindowBytes = Math.min(MAX_WINDOW_BYTES, Math.floor(requestedBytes));
  if (!(maxWindowMs > 0) || !(maxWindowBytes > 44)) {
    throw new RangeError('window limits must allow a positive window');
  }
  const byteLimitMs = Math.floor((maxWindowBytes - 44) / BYTES_PER_MS);
  const limitMs = Math.min(maxWindowMs, byteLimitMs);
  if (!(limitMs > 0)) throw new RangeError('window limits must allow a positive window');
  return { limitMs, maxWindowMs, maxWindowBytes };
}

/**
 * Plan contiguous 16 kHz PCM windows no longer than 90s and 7 MiB (WAV).
 * Windows always tile [0, totalDurationMs) without gaps, overlap or zero-length
 * entries. Pass options.readPcm(startMs, endMs) to supply PCM without disk I/O
 * (the 2h boundary test); when omitted manifest chunk files are validated.
 * @returns {Promise<{index:number,startMs:number,endMs:number}[]>}
 */
export async function planWindows(vaultPath, manifest, options = {}) {
  assertAudioManifest(manifest);
  const { limitMs } = windowLimit(options);
  const injected = typeof options.readPcm === 'function';
  if (!injected) await validateAudioFiles(vaultPath, manifest);
  const readRange = injected
    ? options.readPcm
    : (from, to) => readPcmRange(vaultPath, manifest, from, to);
  const total = manifest.audio.totalDurationMs;
  const windows = [];
  let start = 0;
  while (start < total) {
    const remaining = total - start;
    if (remaining <= limitMs) {
      windows.push({ index: windows.length, startMs: start, endMs: total });
      break;
    }
    const pcm = await readRange(start, start + limitMs);
    if (!pcm || typeof pcm.length !== 'number' || pcm.length < limitMs * BYTES_PER_MS) {
      throw invalidAudio(`readPcm returned fewer than ${limitMs * BYTES_PER_MS} bytes for [${start}, ${start + limitMs})`);
    }
    let next = start + findPauseCut(pcm, limitMs);
    if (!(next > start) || next > start + limitMs) {
      // Defensive: never stall or overrun even for unusual frame/gap options.
      const hardCutMs = Math.floor(limitMs / 20) * 20;
      next = start + (hardCutMs > 0 ? hardCutMs : limitMs);
    }
    windows.push({ index: windows.length, startMs: start, endMs: next });
    start = next;
  }
  return windows;
}

/** Build one complete canonical WAV for a planned window; assert the 7 MiB cap. */
export async function buildWindowWav(vaultPath, manifest, window) {
  if (!window || !Number.isInteger(window.startMs) || !Number.isInteger(window.endMs)) {
    throw invalidAudio('invalid window');
  }
  const pcm = await readPcmRange(vaultPath, manifest, window.startMs, window.endMs);
  const wav = encodeWav(pcm);
  if (wav.length > MAX_WINDOW_BYTES) {
    throw new ShengjiError('window_too_large',
      `WAV window is ${wav.length} bytes, exceeding the ${MAX_WINDOW_BYTES} byte limit`, 422);
  }
  return wav;
}
