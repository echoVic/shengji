import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MAX_WINDOW_BYTES, MAX_WINDOW_MS, buildWindowWav, encodeWav, findPauseCut,
  parseWavBytes, planWindows, readPcmRange,
} from '../lib/wav.js';
import { makeVaultTree, textManifest } from './helpers/fixtures.mjs';
import {
  BYTES_PER_MS, encodeWav as encodeWavFixture, makePcm, manifestFor,
  manifestForPcm, writeChunkedAudio,
} from './helpers/pcm.mjs';

function isInvalidAudio(error) {
  assert.equal(error && error.code, 'invalid_audio', error && error.message);
  return true;
}

function patternPcm(durationMs) {
  const pcm = Buffer.alloc(durationMs * BYTES_PER_MS);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = (i * 31 + 17) % 256;
  return pcm;
}

function assertWindowInvariants(windows, totalMs, maxMs) {
  assert.ok(windows.length > 0);
  assert.equal(windows[0].startMs, 0);
  assert.equal(windows.at(-1).endMs, totalMs);
  for (let i = 0; i < windows.length; i += 1) {
    assert.equal(windows[i].index, i);
    const length = windows[i].endMs - windows[i].startMs;
    assert.ok(length > 0 && length <= maxMs, `window ${i} length ${length}`);
    if (i > 0) assert.equal(windows[i].startMs, windows[i - 1].endMs);
  }
}

async function writeTone(t, durationMs, spans = []) {
  const vault = await makeVaultTree(t);
  const pcm = makePcm(durationMs, spans);
  const manifest = manifestForPcm(pcm);
  await writeChunkedAudio(vault, manifest, pcm);
  return { vault, pcm, manifest };
}

test('window boundary: max 90s, contiguous, bounded, cut inside a real pause', async (t) => {
  assert.equal(MAX_WINDOW_MS, 90000);
  assert.equal(MAX_WINDOW_BYTES, 7 * 1024 * 1024);
  const pcm = makePcm(185000, [{ from: 86000, to: 86500, kind: 'silence' }]);
  const m = manifestForPcm(pcm); // 6*30000 + 5000
  const vault = await makeVaultTree(t);
  await writeChunkedAudio(vault, m, pcm);
  const ws = await planWindows(vault, m);
  assert.equal(ws[0].startMs, 0); assert.equal(ws.at(-1).endMs, 185000);
  for (let i = 0; i < ws.length; i++) {
    assert.ok(ws[i].endMs - ws[i].startMs > 0 && ws[i].endMs - ws[i].startMs <= 90000);
    if (i) assert.equal(ws[i].startMs, ws[i - 1].endMs);
    const wav = await buildWindowWav(vault, m, ws[i]);
    assert.ok(wav.length <= 7 * 1024 * 1024);
    assert.equal(wav.length, 44 + (ws[i].endMs - ws[i].startMs) * BYTES_PER_MS);
    const parsed = parseWavBytes(wav);
    assert.equal(parsed.durationMs, ws[i].endMs - ws[i].startMs);
    assert.deepEqual(wav.subarray(44), await readPcmRange(vault, m, ws[i].startMs, ws[i].endMs));
  }
  assert.ok(ws[0].endMs >= 86000 && ws[0].endMs <= 86500);
  assert.equal(ws[0].endMs, 86240); // midpoint of the last qualifying silent run, floored to a frame
  assertWindowInvariants(ws, 185000, 90000);
  assert.deepEqual(ws.map((w) => [w.startMs, w.endMs]), [[0, 86240], [86240, 176240], [176240, 185000]]);
});

test('short audio is one window; no pause => hard cut on 20ms frame', async (t) => {
  const { vault, manifest } = await writeTone(t, 40000);
  const one = await planWindows(vault, manifest);
  assert.deepEqual(one, [{ index: 0, startMs: 0, endMs: 40000 }]);
  assert.equal(findPauseCut(makePcm(30000), 30000), 30000);
  assert.equal(findPauseCut(makePcm(30000, [{ from: 10000, to: 10300, kind: 'silence' }]), 30000), 30000);
  assert.equal(findPauseCut(makePcm(30000, [{ from: 25000, to: 25200, kind: 'silence' }]), 30000), 30000);
});

test('2h plan via injected readPcm terminates, contiguous and bounded', async (t) => {
  const vault = await makeVaultTree(t);
  let reads = 0;
  const opts = { readPcm: async () => { reads++; return new Uint8Array(32000 * 90); } };
  const ws = await planWindows(vault, manifestFor(7_200_000), opts);
  assert.ok(reads > 0);
  assert.equal(ws.at(-1).endMs, 7_200_000);
  assert.ok(ws.every((w) => w.endMs - w.startMs <= 90000));
  assertWindowInvariants(ws, 7_200_000, 90000);
  assert.ok(ws.every((w) => 44 + (w.endMs - w.startMs) * BYTES_PER_MS <= MAX_WINDOW_BYTES));
  assert.equal(ws.length, 85);
});

test('Review Focus 2: exact 90s, 200ms pause, pause after 90s, non-20ms tail', async (t) => {
  const vault = await makeVaultTree(t);
  const slice = (pcm) => async (startMs, endMs) => pcm.subarray(startMs * BYTES_PER_MS, endMs * BYTES_PER_MS);

  // Total exactly 90s: one final window, no planning read at all.
  let reads = 0;
  const exact = await planWindows(vault, manifestFor(90000), {
    readPcm: async (startMs, endMs) => { reads++; return makePcm(endMs - startMs); },
  });
  assert.deepEqual(exact, [{ index: 0, startMs: 0, endMs: 90000 }]);
  assert.equal(reads, 0);

  // Total is not a multiple of 20ms: hard cut at 90000 and a 1ms tail window.
  const tail = makePcm(90001);
  const tailWindows = await planWindows(vault, manifestFor(90001), { readPcm: slice(tail) });
  assert.deepEqual(tailWindows.map((w) => [w.startMs, w.endMs]), [[0, 90000], [90000, 90001]]);
  assertWindowInvariants(tailWindows, 90001, 90000);

  // The last pause inside the first 90s is only 200ms: not enough to cut.
  const shortPause = makePcm(90001, [{ from: 89000, to: 89200, kind: 'silence' }]);
  const shortPauseWindows = await planWindows(vault, manifestFor(90001), { readPcm: slice(shortPause) });
  assert.deepEqual(shortPauseWindows.map((w) => [w.startMs, w.endMs]), [[0, 90000], [90000, 90001]]);

  // A pause that begins exactly at 90s is outside the first window's search range.
  const after = makePcm(100000, [{ from: 90000, to: 91000, kind: 'silence' }]);
  const afterWindows = await planWindows(vault, manifestFor(100000), { readPcm: slice(after) });
  assert.equal(afterWindows[0].endMs, 90000);
  assert.deepEqual(afterWindows.map((w) => [w.startMs, w.endMs]), [[0, 90000], [90000, 100000]]);

  // A pause straddling the 90s boundary is only partially inside the examined range.
  const straddle = makePcm(100000, [{ from: 89900, to: 90500, kind: 'silence' }]);
  const straddleWindows = await planWindows(vault, manifestFor(100000), { readPcm: slice(straddle) });
  assert.equal(straddleWindows[0].endMs, 90000);
  assertWindowInvariants(straddleWindows, 100000, 90000);
});

test('findPauseCut picks the last qualifying run, floors its midpoint, and respects the RMS threshold', () => {
  const twoRuns = makePcm(30000, [
    { from: 20000, to: 20500, kind: 'silence' },
    { from: 27000, to: 27400, kind: 'silence' },
  ]);
  assert.equal(findPauseCut(twoRuns, 30000), 27200);

  // Exactly ceil(300/20) = 15 all-silent frames qualifies; midpoint floors to 140ms.
  const exactly300ms = makePcm(30000, [{ from: 26000, to: 26300, kind: 'silence' }]);
  assert.equal(findPauseCut(exactly300ms, 30000), 26140);

  // A 300ms span not aligned to frames leaves only 14 fully silent frames.
  const unaligned = makePcm(30000, [{ from: 26010, to: 26310, kind: 'silence' }]);
  assert.equal(findPauseCut(unaligned, 30000), 30000);

  // Fallback floors limitMs to a frame boundary.
  assert.equal(findPauseCut(makePcm(30010), 30010), 30000);

  const frameOf = (value) => {
    const frame = Buffer.alloc(20 * BYTES_PER_MS);
    for (let i = 0; i < frame.length; i += 2) frame.writeInt16LE(value, i);
    return frame;
  };
  assert.equal(findPauseCut(frameOf(500), 20, { minCutMs: 0, searchMs: 20, silenceMs: 20 }), 0);
  assert.equal(findPauseCut(frameOf(-500), 20, { minCutMs: 0, searchMs: 20, silenceMs: 20 }), 0);
  assert.equal(findPauseCut(frameOf(501), 20, { minCutMs: 0, searchMs: 20, silenceMs: 20 }), 20);
});

test('encodeWav/parseWavBytes round-trip canonical 16 kHz mono PCM16 and reject malformed WAVs', () => {
  const pcm = makePcm(1000, [{ from: 200, to: 400, kind: 'silence' }]);
  const wav = encodeWav(pcm);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.toString('ascii', 12, 16), 'fmt ');
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.deepEqual(wav, encodeWavFixture(pcm));
  assert.deepEqual(parseWavBytes(wav), {
    dataOffset: 44, dataBytes: pcm.length, durationMs: 1000,
    sampleRate: 16000, channels: 1, bitsPerSample: 16,
  });
  // A Uint8Array view with a non-zero byteOffset is read without copying garbage.
  const paddedWav = Buffer.concat([Buffer.alloc(7), wav, Buffer.alloc(5)]);
  const wavView = new Uint8Array(paddedWav.buffer, paddedWav.byteOffset + 7, wav.length);
  assert.deepEqual(parseWavBytes(wavView), parseWavBytes(wav));
  const paddedPcm = Buffer.concat([Buffer.alloc(7), pcm, Buffer.alloc(5)]);
  const pcmView = new Uint8Array(paddedPcm.buffer, paddedPcm.byteOffset + 7, pcm.length);
  assert.deepEqual(encodeWav(pcmView), wav);

  const mutate = (fn) => { const b = Buffer.from(wav); fn(b); return b; };
  const cases = [
    ['sampleRate', mutate((b) => b.writeUInt32LE(8000, 24))],
    ['channels', mutate((b) => b.writeUInt16LE(2, 22))],
    ['bitsPerSample', mutate((b) => b.writeUInt16LE(8, 34))],
    ['formatTag', mutate((b) => b.writeUInt16LE(3, 20))],
    ['RIFF magic', mutate((b) => b.write('RIFX', 0, 'ascii'))],
    ['WAVE id', mutate((b) => b.write('AVI ', 8, 'ascii'))],
    ['short buffer', wav.subarray(0, 43)],
    ['RIFF size', mutate((b) => b.writeUInt32LE(b.readUInt32LE(4) - 2, 4))],
    ['data size too large', mutate((b) => b.writeUInt32LE(b.readUInt32LE(40) + 2, 40))],
    ['data size too small (trailing bytes)', mutate((b) => b.writeUInt32LE(b.readUInt32LE(40) - 2, 40))],
    ['empty data', encodeWav(Buffer.alloc(0))],
  ];
  for (const [name, bytes] of cases) {
    assert.throws(() => parseWavBytes(bytes), (e) => isInvalidAudio(e), name);
  }
  // A 16 kHz mono PCM16 WAV with an extra valid chunk after data still parses.
  const extra = Buffer.concat([wav, Buffer.from([1, 2, 3, 4, 0, 0, 0, 0])]);
  extra.writeUInt32LE(extra.length - 8, 4);
  assert.equal(parseWavBytes(extra).durationMs, 1000);
});

test('readPcmRange reads only intersecting data in global chunk order and rejects invalid ranges', async (t) => {
  const vault = await makeVaultTree(t);
  const durationMs = 65000;
  const pcm = patternPcm(durationMs);
  const m = manifestFor(durationMs);
  assert.deepEqual(m.audio.chunks.map((c) => c.durationMs), [30000, 30000, 5000]);
  await writeChunkedAudio(vault, m, pcm);

  const slice = (fromMs, toMs) => pcm.subarray(fromMs * BYTES_PER_MS, toMs * BYTES_PER_MS);
  assert.deepEqual(await readPcmRange(vault, m, 1000, 2000), slice(1000, 2000));
  assert.deepEqual(await readPcmRange(vault, m, 29990, 30010), slice(29990, 30010));
  assert.deepEqual(await readPcmRange(vault, m, 1000, 31000), slice(1000, 31000));
  assert.deepEqual(await readPcmRange(vault, m, 61000, 65000), slice(61000, 65000));
  assert.deepEqual(await readPcmRange(vault, m, 60000, 60001), slice(60000, 60001));
  assert.deepEqual(await readPcmRange(vault, m, 0, durationMs), pcm);

  for (const [startMs, endMs] of [[-1, 10], [0, 65001], [100, 100], [101, 100], [0.5, 10]]) {
    await assert.rejects(readPcmRange(vault, m, startMs, endMs), isInvalidAudio);
  }
});

test('readPcmRange needs only the chunk files whose ranges it intersects', async (t) => {
  const vault = await makeVaultTree(t);
  const durationMs = 65000;
  const pcm = patternPcm(durationMs);
  const m = manifestFor(durationMs);
  await writeChunkedAudio(vault, m, pcm);
  await unlink(join(vault, m.audio.chunks[0].file));
  await unlink(join(vault, m.audio.chunks[2].file));
  assert.deepEqual(await readPcmRange(vault, m, 30000, 31000), pcm.subarray(30000 * BYTES_PER_MS, 31000 * BYTES_PER_MS));
});

test('readPcmRange does not read whole chunk files: only headers and the requested data', async (t) => {
  const vault = await makeVaultTree(t);
  const durationMs = 65000;
  const pcm = patternPcm(durationMs);
  const m = manifestFor(durationMs);
  await writeChunkedAudio(vault, m, pcm);
  const probe = await open(join(vault, m.audio.chunks[0].file), 'r');
  const proto = Object.getPrototypeOf(probe);
  const originalRead = proto.read;
  await probe.close();
  let bytesRead = 0;
  proto.read = async function patchedRead(...args) {
    const result = await originalRead.apply(this, args);
    bytesRead += result.bytesRead;
    return result;
  };
  try {
    const got = await readPcmRange(vault, m, 29990, 30010);
    assert.deepEqual(got, pcm.subarray(29990 * BYTES_PER_MS, 30010 * BYTES_PER_MS));
  } finally {
    proto.read = originalRead;
  }
  assert.ok(bytesRead > 0);
  assert.ok(bytesRead < 4096, `expected a small positional read, read ${bytesRead} bytes of ${65 * 1024}`);
  assert.ok(bytesRead < pcm.length / 10);
});

test('planWindows resolves chunk files from a source dir or from the vault root', async (t) => {
  const vault = await makeVaultTree(t);
  const pcm = makePcm(40000);
  const m = manifestForPcm(pcm);
  const source = join(vault, 'library', m.id, 'source');
  await mkdir(source, { recursive: true });
  await writeChunkedAudio(source, m, pcm);
  assert.deepEqual(await planWindows(source, m), [{ index: 0, startMs: 0, endMs: 40000 }]);
  assert.deepEqual(await planWindows(vault, m), [{ index: 0, startMs: 0, endMs: 40000 }]);
  assert.deepEqual(await readPcmRange(source, m, 0, 1000), pcm.subarray(0, 32000));
  assert.deepEqual(await readPcmRange(vault, m, 0, 1000), pcm.subarray(0, 32000));
});

test('planWindows validates the manifest and every chunk file and throws invalid_audio', async (t) => {
  // bytes claim does not match file size
  {
    const { vault, m } = await (async () => {
      const v = await makeVaultTree(t); const pcm = makePcm(35000); const man = manifestForPcm(pcm);
      await writeChunkedAudio(v, man, pcm); return { vault: v, m: man };
    })();
    const bad = structuredClone(m); bad.audio.chunks[0].bytes += 1;
    await assert.rejects(planWindows(vault, bad), isInvalidAudio);
  }
  // WAV header duration differs from chunk.durationMs while the manifest sums still add up
  {
    const vault = await makeVaultTree(t); const pcm = makePcm(35000); const m = manifestForPcm(pcm);
    await writeChunkedAudio(vault, m, pcm);
    const bad = structuredClone(m);
    bad.audio.chunks[0].durationMs -= 1;
    bad.audio.chunks[1].startMs -= 1;
    bad.audio.totalDurationMs -= 1;
    assert.equal(bad.audio.chunks[0].bytes, m.audio.chunks[0].bytes);
    await assert.rejects(planWindows(vault, bad), isInvalidAudio);
  }
  // missing chunk file
  {
    const vault = await makeVaultTree(t); const pcm = makePcm(35000); const m = manifestForPcm(pcm);
    await writeChunkedAudio(vault, m, pcm);
    await unlink(join(vault, m.audio.chunks[1].file));
    await assert.rejects(planWindows(vault, m), isInvalidAudio);
  }
  // truncated chunk file
  {
    const vault = await makeVaultTree(t); const pcm = makePcm(35000); const m = manifestForPcm(pcm);
    await writeChunkedAudio(vault, m, pcm);
    const path = join(vault, m.audio.chunks[0].file);
    const wav = await readFile(path);
    await writeFile(path, wav.subarray(0, wav.length - 2));
    await assert.rejects(planWindows(vault, m), isInvalidAudio);
  }
  // chunk WAV is not 16 kHz mono PCM16
  {
    const vault = await makeVaultTree(t); const pcm = makePcm(35000); const m = manifestForPcm(pcm);
    await writeChunkedAudio(vault, m, pcm);
    const path = join(vault, m.audio.chunks[0].file);
    const wav = Buffer.from(await readFile(path));
    wav.writeUInt32LE(8000, 24);
    await writeFile(path, wav);
    await assert.rejects(planWindows(vault, m), isInvalidAudio);
  }
  // manifest sums do not cover totalDurationMs / startMs is not contiguous
  {
    const vault = await makeVaultTree(t); const pcm = makePcm(35000); const m = manifestForPcm(pcm);
    await writeChunkedAudio(vault, m, pcm);
    const totalBad = structuredClone(m); totalBad.audio.totalDurationMs += 1;
    await assert.rejects(planWindows(vault, totalBad), isInvalidAudio);
    const gapBad = structuredClone(m); gapBad.audio.chunks[1].startMs += 1;
    await assert.rejects(planWindows(vault, gapBad), isInvalidAudio);
  }
  // text manifest has no audio
  {
    const vault = await makeVaultTree(t);
    await assert.rejects(planWindows(vault, textManifest()), isInvalidAudio);
  }
});

test('planWindows honors smaller maxWindowMs/maxWindowBytes overrides and buildWindowWav enforces 7 MiB', async (t) => {
  const { vault, pcm, manifest } = await writeTone(t, 90000);
  const byMs = await planWindows(vault, manifest, { maxWindowMs: 30000 });
  assert.deepEqual(byMs.map((w) => [w.startMs, w.endMs]), [[0, 30000], [30000, 60000], [60000, 90000]]);
  const maxBytes = 44 + 20000 * BYTES_PER_MS;
  const byBytes = await planWindows(vault, manifest, { maxWindowBytes: maxBytes });
  assertWindowInvariants(byBytes, 90000, 90000);
  assert.equal(byBytes.length, 5);
  for (const w of byBytes) {
    assert.ok(w.endMs - w.startMs <= 20000);
    assert.ok((await buildWindowWav(vault, manifest, w)).length <= maxBytes);
  }

  const bigVault = await makeVaultTree(t);
  const bigPcm = makePcm(230000);
  const bigManifest = manifestForPcm(bigPcm);
  await writeChunkedAudio(bigVault, bigManifest, bigPcm);
  await assert.rejects(
    buildWindowWav(bigVault, bigManifest, { index: 0, startMs: 0, endMs: 230000 }),
    (e) => e.code === 'window_too_large',
  );
});
