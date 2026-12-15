package audio

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"shengji/recorder/internal/vault"
)

func newChunkerForTest(t *testing.T, mutate func(*Options)) (*Chunker, string) {
	t.Helper()
	dir := t.TempDir()
	o := Options{Dir: dir, ChunkMs: DefaultChunkMs, StartIndex: 1, StartMs: 0}
	if mutate != nil {
		mutate(&o)
	}
	c, err := NewChunker(o)
	if err != nil {
		t.Fatalf("NewChunker(%+v): %v", o, err)
	}
	return c, dir
}

func TestChunkerWriteSealsChunkAtDefault30Seconds(t *testing.T) {
	c, dir := newChunkerForTest(t, func(o *Options) { o.ChunkMs = 0 })
	data := pcmForMs(30000)
	chunks, err := c.Write(data)
	if err != nil {
		t.Fatalf("Write: %v", err)
	}
	if len(chunks) != 1 {
		t.Fatalf("Write returned %d chunks, want 1", len(chunks))
	}
	want := vault.Chunk{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 30000, Bytes: 960044}
	if chunks[0] != want {
		t.Errorf("chunk = %+v, want %+v", chunks[0], want)
	}
	if got := c.ElapsedMs(); got != 30000 {
		t.Errorf("ElapsedMs = %d, want 30000", got)
	}
	if idx, start := c.ActiveInfo(); idx != 2 || start != 30000 {
		t.Errorf("ActiveInfo = (%d, %d), want (2, 30000)", idx, start)
	}

	if _, err := os.Stat(filepath.Join(dir, ".000001.wav.tmp")); !os.IsNotExist(err) {
		t.Errorf("temp .000001.wav.tmp still exists (stat err = %v)", err)
	}
	final := filepath.Join(dir, "000001.wav")
	st, err := os.Stat(final)
	if err != nil {
		t.Fatalf("stat sealed chunk: %v", err)
	}
	if got := st.Mode().Perm(); got != 0o600 {
		t.Errorf("sealed chunk mode = %#o, want 0600", got)
	}
	n, err := InspectWAV(final)
	if err != nil {
		t.Fatalf("InspectWAV(sealed): %v", err)
	}
	if n != 960000 {
		t.Errorf("InspectWAV = %d, want 960000", n)
	}
	raw, err := os.ReadFile(final)
	if err != nil {
		t.Fatalf("read sealed chunk: %v", err)
	}
	wantHdr := WAVHeader(960000)
	if !bytes.Equal(raw[:44], wantHdr[:]) {
		t.Errorf("sealed header = %x, want %x", raw[:44], wantHdr[:])
	}
	if !bytes.Equal(raw[44:], data) {
		t.Errorf("sealed PCM data does not equal written PCM")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "000001.wav" {
		t.Errorf("audio dir entries = %v, want only 000001.wav", entries)
	}
}

func TestChunkerWriteThenSealRemainder(t *testing.T) {
	c, dir := newChunkerForTest(t, nil)
	data := pcmPattern(960000 + 64)
	chunks, err := c.Write(data)
	if err != nil {
		t.Fatalf("Write: %v", err)
	}
	if len(chunks) != 1 {
		t.Fatalf("Write returned %d chunks, want 1 (only the full chunk)", len(chunks))
	}
	want1 := vault.Chunk{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 30000, Bytes: 960044}
	if chunks[0] != want1 {
		t.Errorf("chunk1 = %+v, want %+v", chunks[0], want1)
	}
	if _, err := os.Stat(filepath.Join(dir, ".000002.wav.tmp")); err != nil {
		t.Fatalf("stat open chunk 2 temp: %v", err)
	}
	if got := c.ElapsedMs(); got != 30002 {
		t.Errorf("ElapsedMs after Write = %d, want 30002", got)
	}

	ch, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal = %+v, %v, %v; want ok, nil", ch, ok, err)
	}
	want2 := vault.Chunk{Index: 2, File: "audio/000002.wav", StartMs: 30000, DurationMs: 2, Bytes: 108}
	if ch != want2 {
		t.Errorf("chunk2 = %+v, want %+v", ch, want2)
	}
	if got := c.ElapsedMs(); got != 30002 {
		t.Errorf("ElapsedMs = %d, want 30002", got)
	}
	if idx, start := c.ActiveInfo(); idx != 3 || start != 30002 {
		t.Errorf("ActiveInfo = (%d, %d), want (3, 30002)", idx, start)
	}
	n, err := InspectWAV(filepath.Join(dir, "000002.wav"))
	if err != nil || n != 64 {
		t.Errorf("InspectWAV(chunk2) = %d, %v; want 64, nil", n, err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "000002.wav"))
	if !bytes.Equal(raw[44:], data[960000:]) {
		t.Errorf("chunk2 PCM does not equal the trailing 64 bytes of the write")
	}
}

func TestChunkerSealGivesContinuousPauseResumeTimeline(t *testing.T) {
	c, dir := newChunkerForTest(t, nil)
	if chunks, err := c.Write(pcmForMs(1000)); err != nil || len(chunks) != 0 {
		t.Fatalf("Write(1000ms) = %v, %v; want no chunks, nil", chunks, err)
	}
	ch1, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal 1 = %+v, %v, %v", ch1, ok, err)
	}
	want1 := vault.Chunk{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}
	if ch1 != want1 {
		t.Errorf("chunk1 = %+v, want %+v", ch1, want1)
	}
	if _, err := c.Write(pcmForMs(2000)); err != nil {
		t.Fatalf("Write(2000ms): %v", err)
	}
	ch2, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal 2 = %+v, %v, %v", ch2, ok, err)
	}
	want2 := vault.Chunk{Index: 2, File: "audio/000002.wav", StartMs: 1000, DurationMs: 2000, Bytes: 64044}
	if ch2 != want2 {
		t.Errorf("chunk2 = %+v, want %+v", ch2, want2)
	}
	if got := c.ElapsedMs(); got != 3000 {
		t.Errorf("ElapsedMs = %d, want 3000", got)
	}
	if idx, start := c.ActiveInfo(); idx != 3 || start != 3000 {
		t.Errorf("ActiveInfo = (%d, %d), want (3, 3000)", idx, start)
	}
	if _, err := os.Stat(filepath.Join(dir, "000001.wav")); err != nil {
		t.Errorf("000001.wav missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "000002.wav")); err != nil {
		t.Errorf("000002.wav missing: %v", err)
	}
}

func TestChunkerSealTruncatesSubMillisecondTail(t *testing.T) {
	c, dir := newChunkerForTest(t, nil)
	data := pcmPattern(40) // 20 samples = 1ms + 4 samples
	if chunks, err := c.Write(data); err != nil || len(chunks) != 0 {
		t.Fatalf("Write(40 bytes) = %v, %v; want no chunks, nil", chunks, err)
	}
	if got := c.ElapsedMs(); got != 1 {
		t.Errorf("ElapsedMs = %d, want floor 1", got)
	}
	ch, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal = %+v, %v, %v; want ok, nil", ch, ok, err)
	}
	want := vault.Chunk{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1, Bytes: 76}
	if ch != want {
		t.Errorf("chunk = %+v, want %+v", ch, want)
	}
	final := filepath.Join(dir, "000001.wav")
	st, err := os.Stat(final)
	if err != nil {
		t.Fatalf("stat sealed chunk: %v", err)
	}
	if st.Size() != 76 {
		t.Errorf("sealed size = %d, want 76", st.Size())
	}
	n, err := InspectWAV(final)
	if err != nil || n != 32 {
		t.Errorf("InspectWAV = %d, %v; want 32, nil", n, err)
	}
	raw, _ := os.ReadFile(final)
	if !bytes.Equal(raw[44:], data[:32]) {
		t.Errorf("sealed PCM = %x, want the first 32 bytes", raw[44:])
	}

	// 10 samples < 1ms: Seal must discard the temp and not advance the timeline.
	if chunks, err := c.Write(pcmPattern(20)); err != nil || len(chunks) != 0 {
		t.Fatalf("Write(20 bytes) = %v, %v; want no chunks, nil", chunks, err)
	}
	if got := c.ElapsedMs(); got != 1 {
		t.Errorf("ElapsedMs after 10 samples = %d, want 1", got)
	}
	ch2, ok, err := c.Seal()
	if err != nil {
		t.Fatalf("Seal of sub-millisecond tail: %v", err)
	}
	if ok {
		t.Fatalf("Seal of sub-millisecond tail = ok true, chunk %+v; want ok false", ch2)
	}
	if ch2 != (vault.Chunk{}) {
		t.Errorf("zero chunk on false Seal = %+v", ch2)
	}
	if idx, start := c.ActiveInfo(); idx != 2 || start != 1 {
		t.Errorf("ActiveInfo after false Seal = (%d, %d), want (2, 1)", idx, start)
	}
	if got := c.ElapsedMs(); got != 1 {
		t.Errorf("ElapsedMs after false Seal = %d, want 1", got)
	}
	if _, err := os.Stat(filepath.Join(dir, ".000002.wav.tmp")); !os.IsNotExist(err) {
		t.Errorf("temp .000002.wav.tmp exists after false Seal (err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "000002.wav")); !os.IsNotExist(err) {
		t.Errorf("000002.wav exists after false Seal (err = %v)", err)
	}

	// Odd-length PCM is rejected before any state changes.
	if _, err := c.Write([]byte{1, 2, 3}); err == nil {
		t.Error("Write(odd length) = nil error, want error")
	}
	if idx, start := c.ActiveInfo(); idx != 2 || start != 1 {
		t.Errorf("ActiveInfo after odd Write = (%d, %d), want (2, 1)", idx, start)
	}
	if got := c.ElapsedMs(); got != 1 {
		t.Errorf("ElapsedMs after odd Write = %d, want 1", got)
	}
	if _, err := os.Stat(filepath.Join(dir, ".000002.wav.tmp")); !os.IsNotExist(err) {
		t.Errorf("odd Write created a temp file (err = %v)", err)
	}
}

func TestChunkerWriteRejectsOddLengthWithoutChangingState(t *testing.T) {
	c, dir := newChunkerForTest(t, nil)
	if _, err := c.Write(pcmForMs(100)); err != nil {
		t.Fatalf("Write(100ms): %v", err)
	}
	temp := filepath.Join(dir, ".000001.wav.tmp")
	stBefore, err := os.Stat(temp)
	if err != nil {
		t.Fatalf("stat temp after valid write: %v", err)
	}
	if _, err := c.Write(make([]byte, 3)); err == nil {
		t.Error("Write(3 bytes) = nil error, want error")
	}
	if idx, start := c.ActiveInfo(); idx != 1 || start != 0 {
		t.Errorf("ActiveInfo after odd Write = (%d, %d), want (1, 0)", idx, start)
	}
	if got := c.ElapsedMs(); got != 100 {
		t.Errorf("ElapsedMs after odd Write = %d, want 100", got)
	}
	stAfter, err := os.Stat(temp)
	if err != nil {
		t.Fatalf("stat temp after odd write: %v", err)
	}
	if stAfter.Size() != stBefore.Size() {
		t.Errorf("temp size changed from %d to %d after odd Write", stBefore.Size(), stAfter.Size())
	}
	ch, ok, err := c.Seal()
	if err != nil || !ok || ch.DurationMs != 100 {
		t.Fatalf("Seal after odd Write = %+v, %v, %v; want a 100ms chunk", ch, ok, err)
	}
}

func TestNewChunkerValidatesOptions(t *testing.T) {
	dir := t.TempDir()
	base := func() Options {
		return Options{Dir: dir, ChunkMs: 30000, StartIndex: 1, StartMs: 0}
	}

	for _, ms := range []int64{14999, 60001, 30001, 15001, 29500, -1} {
		o := base()
		o.ChunkMs = ms
		if _, err := NewChunker(o); err == nil {
			t.Errorf("NewChunker(ChunkMs=%d) = nil error, want error", ms)
		}
	}
	for _, ms := range []int64{0, 15000, 30000, 60000} {
		o := base()
		o.ChunkMs = ms
		c, err := NewChunker(o)
		if err != nil {
			t.Errorf("NewChunker(ChunkMs=%d): %v", ms, err)
			continue
		}
		if ms == 0 && c.chunkMs != DefaultChunkMs {
			t.Errorf("ChunkMs=0 normalized to %d, want %d", c.chunkMs, DefaultChunkMs)
		}
		if ms != 0 && c.chunkMs != ms {
			t.Errorf("chunkMs = %d, want %d", c.chunkMs, ms)
		}
	}

	o := base()
	o.Dir = filepath.Join(dir, "missing")
	if _, err := NewChunker(o); err == nil {
		t.Error("NewChunker(missing dir) = nil error, want error")
	}

	file := filepath.Join(dir, "not-a-dir")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatalf("write file: %v", err)
	}
	o = base()
	o.Dir = file
	if _, err := NewChunker(o); err == nil {
		t.Error("NewChunker(dir is a file) = nil error, want error")
	}

	for _, idx := range []int{0, -1, -99} {
		o := base()
		o.StartIndex = idx
		if _, err := NewChunker(o); err == nil {
			t.Errorf("NewChunker(StartIndex=%d) = nil error, want error", idx)
		}
	}
	for _, start := range []int64{-1, -30000} {
		o := base()
		o.StartMs = start
		if _, err := NewChunker(o); err == nil {
			t.Errorf("NewChunker(StartMs=%d) = nil error, want error", start)
		}
	}
	o = base()
	o.StartIndex = 2
	o.StartMs = 5000
	if _, err := NewChunker(o); err != nil {
		t.Errorf("NewChunker(valid StartIndex=2 StartMs=5000): %v", err)
	}
}

func TestChunkerUsesStartIndexAndStartMs(t *testing.T) {
	dir := t.TempDir()
	c, err := NewChunker(Options{Dir: dir, ChunkMs: 15000, StartIndex: 5, StartMs: 10000})
	if err != nil {
		t.Fatalf("NewChunker: %v", err)
	}
	if idx, start := c.ActiveInfo(); idx != 5 || start != 10000 {
		t.Errorf("ActiveInfo = (%d, %d), want (5, 10000)", idx, start)
	}
	if got := c.ElapsedMs(); got != 10000 {
		t.Errorf("ElapsedMs = %d, want 10000", got)
	}
	if _, err := c.Write(pcmForMs(1000)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if got := c.ElapsedMs(); got != 11000 {
		t.Errorf("ElapsedMs after Write = %d, want 11000", got)
	}
	ch, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal = %+v, %v, %v", ch, ok, err)
	}
	want := vault.Chunk{Index: 5, File: "audio/000005.wav", StartMs: 10000, DurationMs: 1000, Bytes: 32044}
	if ch != want {
		t.Errorf("chunk = %+v, want %+v", ch, want)
	}
	if idx, start := c.ActiveInfo(); idx != 6 || start != 11000 {
		t.Errorf("ActiveInfo = (%d, %d), want (6, 11000)", idx, start)
	}
	if _, err := os.Stat(filepath.Join(dir, "000005.wav")); err != nil {
		t.Errorf("000005.wav missing: %v", err)
	}
}

func TestChunkerTempFileLifecycleAndAbort(t *testing.T) {
	c, dir := newChunkerForTest(t, nil)
	if _, err := c.Write(pcmForMs(1000)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	temp := filepath.Join(dir, ".000001.wav.tmp")
	st, err := os.Stat(temp)
	if err != nil {
		t.Fatalf("temp .000001.wav.tmp missing during write: %v", err)
	}
	if st.Size() != 44+32000 {
		t.Errorf("temp size = %d, want %d", st.Size(), 44+32000)
	}
	if got := st.Mode().Perm(); got != 0o600 {
		t.Errorf("temp mode = %#o, want 0600", got)
	}
	if err := c.Abort(); err != nil {
		t.Fatalf("Abort: %v", err)
	}
	if _, err := os.Stat(temp); !os.IsNotExist(err) {
		t.Errorf("temp exists after Abort (stat err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "000001.wav")); !os.IsNotExist(err) {
		t.Errorf("sealed file unexpectedly exists after Abort (err = %v)", err)
	}
	if err := c.Abort(); err != nil {
		t.Errorf("second Abort: %v", err)
	}
	if idx, start := c.ActiveInfo(); idx != 1 || start != 0 {
		t.Errorf("ActiveInfo after Abort = (%d, %d), want (1, 0)", idx, start)
	}
}

func TestChunkerBoundariesAcrossMultipleWrites(t *testing.T) {
	dir := t.TempDir()
	c, err := NewChunker(Options{Dir: dir, ChunkMs: 15000, StartIndex: 1})
	if err != nil {
		t.Fatalf("NewChunker: %v", err)
	}
	if chunks, err := c.Write(pcmForMs(7000)); err != nil || len(chunks) != 0 {
		t.Fatalf("Write(7000ms) = %v, %v; want no chunk", chunks, err)
	}
	chunks, err := c.Write(pcmForMs(8000))
	if err != nil || len(chunks) != 1 {
		t.Fatalf("Write(8000ms) = %v, %v; want 1 chunk", chunks, err)
	}
	want1 := vault.Chunk{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 15000, Bytes: 480044}
	if chunks[0] != want1 {
		t.Errorf("chunk1 = %+v, want %+v", chunks[0], want1)
	}
	if chunks, err := c.Write(pcmForMs(14999)); err != nil || len(chunks) != 0 {
		t.Fatalf("Write(14999ms) = %v, %v; want no chunk", chunks, err)
	}
	chunks, err = c.Write(pcmForMs(1))
	if err != nil || len(chunks) != 1 {
		t.Fatalf("Write(1ms) = %v, %v; want 1 chunk", chunks, err)
	}
	want2 := vault.Chunk{Index: 2, File: "audio/000002.wav", StartMs: 15000, DurationMs: 15000, Bytes: 480044}
	if chunks[0] != want2 {
		t.Errorf("chunk2 = %+v, want %+v", chunks[0], want2)
	}

	// One Write spanning two full chunks plus a 5ms tail returns all sealed chunks.
	tail := pcmForMs(5)
	big := append(pcmForMs(15000), pcmForMs(15000)...)
	big = append(big, tail...)
	chunks, err = c.Write(big)
	if err != nil || len(chunks) != 2 {
		t.Fatalf("Write(2 chunks + 5ms) = %v, %v; want 2 chunks", chunks, err)
	}
	want3 := vault.Chunk{Index: 3, File: "audio/000003.wav", StartMs: 30000, DurationMs: 15000, Bytes: 480044}
	want4 := vault.Chunk{Index: 4, File: "audio/000004.wav", StartMs: 45000, DurationMs: 15000, Bytes: 480044}
	if chunks[0] != want3 || chunks[1] != want4 {
		t.Errorf("chunks = %+v; want %+v and %+v", chunks, want3, want4)
	}
	if got := c.ElapsedMs(); got != 60005 {
		t.Errorf("ElapsedMs = %d, want 60005", got)
	}
	if idx, start := c.ActiveInfo(); idx != 5 || start != 60000 {
		t.Errorf("ActiveInfo = (%d, %d), want (5, 60000)", idx, start)
	}
	ch, ok, err := c.Seal()
	if err != nil || !ok {
		t.Fatalf("Seal tail = %+v, %v, %v", ch, ok, err)
	}
	if ch != (vault.Chunk{Index: 5, File: "audio/000005.wav", StartMs: 60000, DurationMs: 5, Bytes: 204}) {
		t.Errorf("tail chunk = %+v", ch)
	}
}

func TestChunkerAbortWithNoActiveTempIsNil(t *testing.T) {
	c, _ := newChunkerForTest(t, nil)
	if err := c.Abort(); err != nil {
		t.Errorf("Abort on fresh chunker: %v", err)
	}
}
