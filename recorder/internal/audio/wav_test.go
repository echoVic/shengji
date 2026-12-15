package audio

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// pcmPattern returns deterministic PCM bytes so tests can verify that data
// survives chunk boundaries and repair untouched.
func pcmPattern(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte((i*31 + 7) % 251)
	}
	return b
}

func pcmForMs(n int64) []byte {
	return pcmPattern(int(n * BytesPerMs))
}

func TestAudioConstants(t *testing.T) {
	if SampleRateHz != 16000 {
		t.Errorf("SampleRateHz = %d, want 16000", SampleRateHz)
	}
	if Channels != 1 {
		t.Errorf("Channels = %d, want 1", Channels)
	}
	if BitsPerSample != 16 {
		t.Errorf("BitsPerSample = %d, want 16", BitsPerSample)
	}
	if WAVHeaderSize != 44 {
		t.Errorf("WAVHeaderSize = %d, want 44", WAVHeaderSize)
	}
	if BytesPerMs != 32 {
		t.Errorf("BytesPerMs = %d, want 32", BytesPerMs)
	}
	if MinChunkMs != 15000 {
		t.Errorf("MinChunkMs = %d, want 15000", MinChunkMs)
	}
	if MaxChunkMs != 60000 {
		t.Errorf("MaxChunkMs = %d, want 60000", MaxChunkMs)
	}
	if DefaultChunkMs != 30000 {
		t.Errorf("DefaultChunkMs = %d, want 30000", DefaultChunkMs)
	}
}

func TestWAVHeader(t *testing.T) {
	h := WAVHeader(960000)
	if len(h) != WAVHeaderSize {
		t.Fatalf("len(WAVHeader) = %d, want %d", len(h), WAVHeaderSize)
	}
	if string(h[0:4]) != "RIFF" {
		t.Errorf("magic = %q, want RIFF", h[0:4])
	}
	if got := binary.LittleEndian.Uint32(h[4:8]); got != 960036 {
		t.Errorf("RIFF size = %d, want 960036", got)
	}
	if string(h[8:12]) != "WAVE" {
		t.Errorf("WAVE id = %q, want WAVE", h[8:12])
	}
	if string(h[12:16]) != "fmt " {
		t.Errorf("fmt id = %q, want %q", h[12:16], "fmt ")
	}
	if got := binary.LittleEndian.Uint32(h[16:20]); got != 16 {
		t.Errorf("fmt size = %d, want 16", got)
	}
	if got := binary.LittleEndian.Uint16(h[20:22]); got != 1 {
		t.Errorf("audio format = %d, want 1 (PCM)", got)
	}
	if got := binary.LittleEndian.Uint16(h[22:24]); got != 1 {
		t.Errorf("channels = %d, want 1", got)
	}
	if got := binary.LittleEndian.Uint32(h[24:28]); got != 16000 {
		t.Errorf("sample rate = %d, want 16000", got)
	}
	if got := binary.LittleEndian.Uint32(h[28:32]); got != 32000 {
		t.Errorf("byte rate = %d, want 32000", got)
	}
	if got := binary.LittleEndian.Uint16(h[32:34]); got != 2 {
		t.Errorf("block align = %d, want 2", got)
	}
	if got := binary.LittleEndian.Uint16(h[34:36]); got != 16 {
		t.Errorf("bits per sample = %d, want 16", got)
	}
	if string(h[36:40]) != "data" {
		t.Errorf("data id = %q, want data", h[36:40])
	}
	if got := binary.LittleEndian.Uint32(h[40:44]); got != 960000 {
		t.Errorf("data size = %d, want 960000", got)
	}

	zero := WAVHeader(0)
	if string(zero[0:4]) != "RIFF" || string(zero[8:12]) != "WAVE" {
		t.Errorf("WAVHeader(0) magic = %q/%q, want RIFF/WAVE", zero[0:4], zero[8:12])
	}
	if got := binary.LittleEndian.Uint32(zero[4:8]); got != 36 {
		t.Errorf("WAVHeader(0) RIFF size = %d, want 36", got)
	}
	if got := binary.LittleEndian.Uint32(zero[40:44]); got != 0 {
		t.Errorf("WAVHeader(0) data size = %d, want 0", got)
	}
	if !bytes.Equal(zero[8:36], h[8:36]) {
		t.Errorf("WAVHeader(0) fixed fmt fields differ from WAVHeader(960000)")
	}
	if !bytes.Equal(zero[36:40], h[36:40]) {
		t.Errorf("WAVHeader(0) data id differs from WAVHeader(960000)")
	}
}

func writeValidWAVTestFile(t *testing.T, dir, name string, data []byte) string {
	t.Helper()
	h := WAVHeader(uint32(len(data)))
	raw := append(h[:], data...)
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, raw, 0o600); err != nil {
		t.Fatalf("write test WAV: %v", err)
	}
	return p
}

func TestInspectWAV(t *testing.T) {
	dir := t.TempDir()
	for _, size := range []int{32, 64, 960000} {
		data := pcmPattern(size)
		p := writeValidWAVTestFile(t, dir, fmtName(size), data)
		before, err := os.Stat(p)
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		got, err := InspectWAV(p)
		if err != nil {
			t.Fatalf("InspectWAV(%d byte file): %v", size, err)
		}
		if got != int64(size) {
			t.Errorf("InspectWAV = %d, want %d", got, size)
		}
		after, err := os.Stat(p)
		if err != nil {
			t.Fatalf("stat after InspectWAV: %v", err)
		}
		if after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) {
			t.Errorf("InspectWAV modified the file")
		}
	}

	if _, err := InspectWAV(filepath.Join(dir, "missing.wav")); err == nil {
		t.Error("InspectWAV(missing) = nil error, want error")
	}
}

func fmtName(n int) string {
	switch n {
	case 32:
		return "valid-32.wav"
	case 64:
		return "valid-64.wav"
	default:
		return "valid-big.wav"
	}
}

func TestInspectWAVRejectsBadWAV(t *testing.T) {
	base := func() []byte {
		h := WAVHeader(64)
		return append(h[:], pcmPattern(64)...)
	}
	le16 := func(b []byte, off int, v uint16) { binary.LittleEndian.PutUint16(b[off:off+2], v) }
	le32 := func(b []byte, off int, v uint32) { binary.LittleEndian.PutUint32(b[off:off+4], v) }

	cases := []struct {
		name   string
		mutate func([]byte) []byte
	}{
		{"bad RIFF magic", func(b []byte) []byte { b[0] = 'X'; return b }},
		{"bad RIFF size", func(b []byte) []byte { le32(b, 4, 999); return b }},
		{"bad WAVE id", func(b []byte) []byte { b[8] = 'X'; return b }},
		{"bad fmt id", func(b []byte) []byte { copy(b[12:16], "JUNK"); return b }},
		{"bad fmt size", func(b []byte) []byte { le32(b, 16, 15); return b }},
		{"non-PCM format", func(b []byte) []byte { le16(b, 20, 3); return b }},
		{"stereo channels", func(b []byte) []byte { le16(b, 22, 2); return b }},
		{"wrong sample rate", func(b []byte) []byte { le32(b, 24, 8000); return b }},
		{"wrong byte rate", func(b []byte) []byte { le32(b, 28, 16000); return b }},
		{"wrong block align", func(b []byte) []byte { le16(b, 32, 1); return b }},
		{"wrong bits per sample", func(b []byte) []byte { le16(b, 34, 8); return b }},
		{"bad data id", func(b []byte) []byte { copy(b[36:40], "junk"); return b }},
		{"zero data size", func(b []byte) []byte { h := WAVHeader(0); return append([]byte{}, h[:]...) }},
		{"data size not multiple of 32", func(b []byte) []byte {
			h := WAVHeader(48)
			return append(h[:], pcmPattern(48)...)
		}},
		{"file shorter than data size", func(b []byte) []byte { return b[:len(b)-1] }},
		{"file longer than data size", func(b []byte) []byte { return append(b, 0) }},
		{"short header", func(b []byte) []byte { return b[:43] }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := tc.mutate(base())
			p := filepath.Join(t.TempDir(), "bad.wav")
			if err := os.WriteFile(p, raw, 0o600); err != nil {
				t.Fatalf("write file: %v", err)
			}
			got, err := InspectWAV(p)
			if err == nil {
				t.Fatalf("InspectWAV = %d, nil error; want ErrBadWAV", got)
			}
			if !errors.Is(err, ErrBadWAV) {
				t.Errorf("error %v does not wrap ErrBadWAV", err)
			}
			if got != 0 {
				t.Errorf("InspectWAV = %d on error, want 0", got)
			}
		})
	}
}

func TestRepairTempWAVTruncatesAndRewritesHeader(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, ".000001.wav.tmp")
	data := pcmPattern(100)
	raw := append(make([]byte, WAVHeaderSize), data...)
	if err := os.WriteFile(p, raw, 0o600); err != nil {
		t.Fatalf("write temp: %v", err)
	}

	got, err := RepairTempWAV(p)
	if err != nil {
		t.Fatalf("RepairTempWAV: %v", err)
	}
	if got != 96 {
		t.Fatalf("RepairTempWAV = %d, want 96", got)
	}
	st, err := os.Stat(p)
	if err != nil {
		t.Fatalf("stat repaired temp: %v", err)
	}
	if st.Size() != 44+96 {
		t.Errorf("repaired size = %d, want %d", st.Size(), 44+96)
	}
	if _, err := os.Stat(filepath.Join(dir, "000001.wav")); !os.IsNotExist(err) {
		t.Errorf("RepairTempWAV renamed the temp file; stat err = %v", err)
	}
	rawAfter, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read repaired temp: %v", err)
	}
	wantHdr := WAVHeader(96)
	if !bytes.Equal(rawAfter[:44], wantHdr[:]) {
		t.Errorf("repaired header = %x, want %x", rawAfter[:44], wantHdr[:])
	}
	if !bytes.Equal(rawAfter[44:], data[:96]) {
		t.Errorf("repaired PCM does not equal first 96 bytes of the original data")
	}
	n, err := InspectWAV(p)
	if err != nil {
		t.Fatalf("InspectWAV after repair: %v", err)
	}
	if n != 96 {
		t.Errorf("InspectWAV after repair = %d, want 96", n)
	}
}

func TestRepairTempWAVBoundaries(t *testing.T) {
	newTemp := func(t *testing.T, dataLen int) (string, []byte) {
		t.Helper()
		p := filepath.Join(t.TempDir(), ".000001.wav.tmp")
		raw := append(make([]byte, WAVHeaderSize), pcmPattern(dataLen)...)
		if err := os.WriteFile(p, raw, 0o600); err != nil {
			t.Fatalf("write temp: %v", err)
		}
		return p, raw
	}

	t.Run("exactly 32 data bytes", func(t *testing.T) {
		p, raw := newTemp(t, 32)
		got, err := RepairTempWAV(p)
		if err != nil || got != 32 {
			t.Fatalf("RepairTempWAV = %d, %v; want 32, nil", got, err)
		}
		n, err := InspectWAV(p)
		if err != nil || n != 32 {
			t.Fatalf("InspectWAV = %d, %v; want 32, nil", n, err)
		}
		rawAfter, _ := os.ReadFile(p)
		if len(rawAfter) != 44+32 {
			t.Errorf("repaired size = %d, want 76", len(rawAfter))
		}
		if !bytes.Equal(rawAfter[44:], raw[44:]) {
			t.Errorf("repair changed the 32-byte PCM payload")
		}
	})

	t.Run("31 data bytes returns zero and leaves file alone", func(t *testing.T) {
		p, raw := newTemp(t, 31)
		got, err := RepairTempWAV(p)
		if err != nil || got != 0 {
			t.Fatalf("RepairTempWAV = %d, %v; want 0, nil", got, err)
		}
		rawAfter, _ := os.ReadFile(p)
		if !bytes.Equal(rawAfter, raw) {
			t.Errorf("RepairTempWAV modified a file with no whole millisecond")
		}
	})

	t.Run("44-byte placeholder only returns zero", func(t *testing.T) {
		p := filepath.Join(t.TempDir(), ".000001.wav.tmp")
		if err := os.WriteFile(p, make([]byte, 44), 0o600); err != nil {
			t.Fatalf("write temp: %v", err)
		}
		got, err := RepairTempWAV(p)
		if err != nil || got != 0 {
			t.Fatalf("RepairTempWAV = %d, %v; want 0, nil", got, err)
		}
		st, _ := os.Stat(p)
		if st.Size() != 44 {
			t.Errorf("file size = %d, want unchanged 44", st.Size())
		}
	})

	t.Run("shorter than a header returns error", func(t *testing.T) {
		p := filepath.Join(t.TempDir(), ".000001.wav.tmp")
		if err := os.WriteFile(p, make([]byte, 43), 0o600); err != nil {
			t.Fatalf("write temp: %v", err)
		}
		if _, err := RepairTempWAV(p); err == nil {
			t.Error("RepairTempWAV(43 bytes) = nil error, want error")
		}
	})

	t.Run("missing file returns error", func(t *testing.T) {
		p := filepath.Join(t.TempDir(), "nope.wav")
		if _, err := RepairTempWAV(p); err == nil {
			t.Error("RepairTempWAV(missing) = nil error, want error")
		}
	})
}
