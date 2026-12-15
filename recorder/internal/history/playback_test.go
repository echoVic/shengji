package history

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	mygoaudio "github.com/egoist/mygo/audio"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

// testPCM returns deterministic 16 kHz mono PCM16 data for ms milliseconds.
func testPCM(ms int64) []byte {
	pcm := make([]byte, ms*audio.BytesPerMs)
	for i := range pcm {
		pcm[i] = byte((i*37 + 11) % 251)
	}
	return pcm
}

func writeChunkedAudio(t *testing.T, audioDir string, pcm []byte, chunkMs int64) []vault.Chunk {
	t.Helper()
	chunker, err := audio.NewChunker(audio.Options{Dir: audioDir, ChunkMs: chunkMs, StartIndex: 1})
	if err != nil {
		t.Fatalf("NewChunker: %v", err)
	}
	chunks, err := chunker.Write(pcm)
	if err != nil {
		t.Fatalf("chunker.Write: %v", err)
	}
	last, ok, err := chunker.Seal()
	if err != nil {
		t.Fatalf("chunker.Seal: %v", err)
	}
	if ok {
		chunks = append(chunks, last)
	}
	return chunks
}

// seedAudioEntry writes a chunked recording under base and its manifest.json.
// It returns the manifest so a test can perturb it.
func seedAudioEntry(t *testing.T, base, id string, at time.Time, pcm []byte, chunkMs int64) vault.Manifest {
	t.Helper()
	audioDir := filepath.Join(base, "audio")
	if err := os.MkdirAll(audioDir, 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", audioDir, err)
	}
	chunks := writeChunkedAudio(t, audioDir, pcm, chunkMs)
	var total int64
	for _, ch := range chunks {
		total += ch.DurationMs
	}
	ended := vault.FormatTimestamp(at.Add(time.Duration(total) * time.Millisecond))
	m := vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    vault.KindMeeting,
		InputType:     vault.InputAudio,
		CreatedAt:     vault.FormatTimestamp(at),
		EndedAt:       &ended,
		Text:          "",
		Recovered:     false,
		Audio: &vault.AudioInfo{
			Codec:           vault.CodecPCM16LE,
			SampleRateHz:    vault.SampleRateHz,
			Channels:        vault.Channels,
			TotalDurationMs: total,
			Chunks:          chunks,
		},
		Markers: []vault.Marker{},
		Capture: &vault.Capture{DeviceName: "MacBook 麦克风"},
	}
	writeHistoryJSON(t, filepath.Join(base, "manifest.json"), m)
	return m
}

// seedPlaybackInbox lays out inbox/<id> with a 15s + 1s two-chunk recording
// for pcmMs milliseconds (16000 in the playback tests).
func seedPlaybackInbox(t *testing.T, id string, pcmMs int64) (root, base string, pcm []byte, m vault.Manifest) {
	t.Helper()
	root = t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatalf("EnsureLayout: %v", err)
	}
	base = filepath.Join(vault.InboxDir(root), id)
	pcm = testPCM(pcmMs)
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	m = seedAudioEntry(t, base, id, at, pcm, 15000)
	return root, base, pcm, m
}

func TestPlaybackForInboxLibraryAndSession(t *testing.T) {
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	const pcmMs = int64(16000)
	root := t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatalf("EnsureLayout: %v", err)
	}

	inboxID := "r-inbox-playback"
	inboxBase := filepath.Join(vault.InboxDir(root), inboxID)
	inboxPCM := testPCM(pcmMs)
	seedAudioEntry(t, inboxBase, inboxID, at, inboxPCM, 15000)

	libID := "r-library-playback"
	libBase := filepath.Join(vault.LibraryDir(root), libID, "source")
	libPCM := testPCM(pcmMs)
	seedAudioEntry(t, libBase, libID, at.Add(time.Minute), libPCM, 15000)
	writeHistoryJSON(t, filepath.Join(vault.LibraryDir(root), libID, "library.json"), testLibraryDoc("", "ready"))

	sessionPCM := testPCM(pcmMs)
	f, err := session.CreateAudio(root, at.Add(2*time.Minute), bytes.NewReader([]byte{1, 2, 3, 4}), vault.KindMeeting, "mic-1", "MacBook 麦克风")
	if err != nil {
		t.Fatalf("session.CreateAudio: %v", err)
	}
	chunks := writeChunkedAudio(t, session.AudioDir(root, f.ID), sessionPCM, 15000)
	f.Chunks = chunks
	f.ElapsedMs = pcmMs
	f.Active = nil
	f.State = session.StatePaused
	if err := session.Save(root, f); err != nil {
		t.Fatalf("session.Save: %v", err)
	}

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("len(rows) = %d, want 3", len(rows))
	}

	cases := []struct {
		id     string
		source Source
		base   string
		pcm    []byte
	}{
		{inboxID, SourceInbox, inboxBase, inboxPCM},
		{libID, SourceLibrary, libBase, libPCM},
		{f.ID, SourceSession, session.Dir(root, f.ID), sessionPCM},
	}
	for _, tc := range cases {
		row := findRow(t, rows, tc.id)
		if row.Source != tc.source {
			t.Errorf("%s Source = %q, want %q", tc.id, row.Source, tc.source)
		}
		p, err := PlaybackFor(root, row)
		if err != nil {
			t.Fatalf("PlaybackFor(%s): %v", tc.id, err)
		}
		if p.ID != tc.id {
			t.Errorf("%s Playback.ID = %q, want %q", tc.id, p.ID, tc.id)
		}
		if p.TotalMs != pcmMs {
			t.Errorf("%s Playback.TotalMs = %d, want %d", tc.id, p.TotalMs, pcmMs)
		}
		if len(p.Chunks) != 2 {
			t.Fatalf("%s len(Playback.Chunks) = %d, want 2", tc.id, len(p.Chunks))
		}
		wantFirst := PlaybackChunk{
			Path:       filepath.Join(tc.base, "audio", "000001.wav"),
			StartMs:    0,
			DurationMs: 15000,
			DataBytes:  15000 * audio.BytesPerMs,
		}
		if p.Chunks[0] != wantFirst {
			t.Errorf("%s Chunks[0] = %+v, want %+v", tc.id, p.Chunks[0], wantFirst)
		}
		wantSecond := PlaybackChunk{
			Path:       filepath.Join(tc.base, "audio", "000002.wav"),
			StartMs:    15000,
			DurationMs: 1000,
			DataBytes:  1000 * audio.BytesPerMs,
		}
		if p.Chunks[1] != wantSecond {
			t.Errorf("%s Chunks[1] = %+v, want %+v", tc.id, p.Chunks[1], wantSecond)
		}
		if _, err := os.Stat(tc.base); err != nil {
			t.Fatalf("%s base disappeared: %v", tc.id, err)
		}
		_ = tc.pcm
	}
}

func TestPlaybackForTextReturnsErrNoPlayback(t *testing.T) {
	root := t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatalf("EnsureLayout: %v", err)
	}
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)

	const textID = "r-text-playback"
	seedInboxManifest(t, root, testTextManifest(textID, vault.KindIdea, at, "只有文字"))

	// An audio manifest without audio is also not playable.
	const noAudioID = "r-no-audio-playback"
	noAudio := vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            noAudioID,
		KindIntent:    vault.KindMeeting,
		InputType:     vault.InputAudio,
		CreatedAt:     vault.FormatTimestamp(at.Add(time.Minute)),
		Markers:       []vault.Marker{},
	}
	seedInboxManifest(t, root, noAudio)

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("len(rows) = %d, want 2", len(rows))
	}
	for _, id := range []string{textID, noAudioID} {
		row := findRow(t, rows, id)
		if _, err := PlaybackFor(root, row); !errors.Is(err, ErrNoPlayback) {
			t.Errorf("PlaybackFor(%s) error = %v, want ErrNoPlayback", id, err)
		}
	}
}

func TestPlaybackForRejectsBadChunks(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(t *testing.T, base string, m *vault.Manifest)
	}{
		{
			"missing-file",
			func(t *testing.T, base string, m *vault.Manifest) {
				t.Helper()
				if err := os.Remove(filepath.Join(base, "audio", "000001.wav")); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			"bad-wav",
			func(t *testing.T, base string, m *vault.Manifest) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(base, "audio", "000001.wav"), []byte("not a wav"), 0o600); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			"bytes-mismatch",
			func(t *testing.T, base string, m *vault.Manifest) {
				t.Helper()
				m.Audio.Chunks[0].Bytes++
				writeHistoryJSON(t, filepath.Join(base, "manifest.json"), *m)
			},
		},
		{
			"duration-mismatch",
			func(t *testing.T, base string, m *vault.Manifest) {
				t.Helper()
				m.Audio.Chunks[0].DurationMs++
				writeHistoryJSON(t, filepath.Join(base, "manifest.json"), *m)
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			const id = "r-bad-chunk"
			root, base, _, m := seedPlaybackInbox(t, id, 16000)
			tc.mutate(t, base, &m)
			row := Row{ID: id, Source: SourceInbox}
			if _, err := PlaybackFor(root, row); err == nil {
				t.Error("PlaybackFor = nil error, want error")
			}
		})
	}
}

func TestNewSequenceReaderVirtualWAV(t *testing.T) {
	const id = "r-sequence-virtual"
	root, _, pcm, _ := seedPlaybackInbox(t, id, 16000)
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	p, err := PlaybackFor(root, findRow(t, rows, id))
	if err != nil {
		t.Fatalf("PlaybackFor: %v", err)
	}
	r, err := NewSequenceReader(p)
	if err != nil {
		t.Fatalf("NewSequenceReader: %v", err)
	}
	defer func() {
		if err := r.Close(); err != nil {
			t.Errorf("Close: %v", err)
		}
	}()

	got, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("io.ReadAll: %v", err)
	}
	if len(got) != audio.WAVHeaderSize+len(pcm) {
		t.Fatalf("virtual WAV length = %d, want %d", len(got), audio.WAVHeaderSize+len(pcm))
	}
	wantHeader := audio.WAVHeader(uint32(len(pcm)))
	if !bytes.Equal(got[:audio.WAVHeaderSize], wantHeader[:]) {
		t.Errorf("virtual WAV header = %x, want %x", got[:audio.WAVHeaderSize], wantHeader)
	}
	if !bytes.Equal(got[audio.WAVHeaderSize:], pcm) {
		t.Error("virtual WAV PCM does not equal the concatenated chunk PCM")
	}

	// InspectWAV is the same validation used for real chunk files.
	path := filepath.Join(t.TempDir(), "virtual.wav")
	if err := os.WriteFile(path, got, 0o600); err != nil {
		t.Fatal(err)
	}
	dataBytes, err := audio.InspectWAV(path)
	if err != nil {
		t.Fatalf("InspectWAV(virtual WAV): %v", err)
	}
	if dataBytes != int64(len(pcm)) {
		t.Errorf("virtual WAV dataBytes = %d, want %d", dataBytes, len(pcm))
	}

	n, err := r.Read(make([]byte, 8))
	if n != 0 || !errors.Is(err, io.EOF) {
		t.Errorf("Read at end = (%d, %v), want (0, io.EOF)", n, err)
	}
}

func TestSequenceReaderSeek(t *testing.T) {
	const id = "r-sequence-seek"
	root, _, pcm, _ := seedPlaybackInbox(t, id, 16000)
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	p, err := PlaybackFor(root, findRow(t, rows, id))
	if err != nil {
		t.Fatalf("PlaybackFor: %v", err)
	}
	r, err := NewSequenceReader(p)
	if err != nil {
		t.Fatalf("NewSequenceReader: %v", err)
	}
	defer r.Close()

	total := int64(audio.WAVHeaderSize + len(pcm))
	header := audio.WAVHeader(uint32(len(pcm)))

	assertSeek := func(offset int64, whence int, want int64) {
		t.Helper()
		got, err := r.Seek(offset, whence)
		if err != nil || got != want {
			t.Fatalf("Seek(%d, %d) = (%d, %v), want (%d, nil)", offset, whence, got, err, want)
		}
	}

	// Start of the virtual file: the synthesized header.
	assertSeek(0, io.SeekStart, 0)
	got := make([]byte, audio.WAVHeaderSize)
	if _, err := io.ReadFull(r, got); err != nil {
		t.Fatalf("ReadFull(header): %v", err)
	}
	if !bytes.Equal(got, header[:]) {
		t.Errorf("header read after Seek(0) = %x, want %x", got, header)
	}

	// Start of PCM (after the 44-byte header).
	assertSeek(audio.WAVHeaderSize, io.SeekStart, audio.WAVHeaderSize)
	first := make([]byte, 32)
	if _, err := io.ReadFull(r, first); err != nil {
		t.Fatalf("ReadFull(first PCM): %v", err)
	}
	if !bytes.Equal(first, pcm[:32]) {
		t.Errorf("PCM after Seek(44) = %x, want %x", first, pcm[:32])
	}

	// A read that crosses the boundary between the two chunks.
	boundary := int64(15000 * audio.BytesPerMs)
	crossAt := int64(audio.WAVHeaderSize) + boundary - 16
	assertSeek(crossAt, io.SeekStart, crossAt)
	cross := make([]byte, 48)
	if _, err := io.ReadFull(r, cross); err != nil {
		t.Fatalf("ReadFull(crossing boundary): %v", err)
	}
	wantCross := pcm[boundary-16 : boundary+32]
	if !bytes.Equal(cross, wantCross) {
		t.Errorf("PCM crossing chunk boundary = %x, want %x", cross, wantCross)
	}

	// The final 32 bytes, then EOF.
	assertSeek(total-32, io.SeekStart, total-32)
	last := make([]byte, 32)
	if _, err := io.ReadFull(r, last); err != nil {
		t.Fatalf("ReadFull(last 32 bytes): %v", err)
	}
	if !bytes.Equal(last, pcm[len(pcm)-32:]) {
		t.Errorf("last 32 PCM bytes = %x, want %x", last, pcm[len(pcm)-32:])
	}
	if n, err := r.Read(make([]byte, 8)); n != 0 || !errors.Is(err, io.EOF) {
		t.Errorf("Read after final byte = (%d, %v), want (0, io.EOF)", n, err)
	}

	// Exactly at the end: the next read reports EOF.
	assertSeek(total, io.SeekStart, total)
	if n, err := r.Read(make([]byte, 8)); n != 0 || !errors.Is(err, io.EOF) {
		t.Errorf("Read at total = (%d, %v), want (0, io.EOF)", n, err)
	}

	// SeekEnd and SeekCurrent.
	assertSeek(-32, io.SeekEnd, total-32)
	tail := make([]byte, 32)
	if _, err := io.ReadFull(r, tail); err != nil {
		t.Fatalf("ReadFull(SeekEnd tail): %v", err)
	}
	if !bytes.Equal(tail, pcm[len(pcm)-32:]) {
		t.Errorf("SeekEnd tail = %x, want %x", tail, pcm[len(pcm)-32:])
	}
	assertSeek(audio.WAVHeaderSize, io.SeekStart, audio.WAVHeaderSize)
	assertSeek(4, io.SeekCurrent, audio.WAVHeaderSize+4)
	afterHeader := make([]byte, 4)
	if _, err := io.ReadFull(r, afterHeader); err != nil {
		t.Fatalf("ReadFull after SeekCurrent: %v", err)
	}
	if !bytes.Equal(afterHeader, pcm[4:8]) {
		t.Errorf("PCM at 48 = %x, want %x", afterHeader, pcm[4:8])
	}

	// Negative positions and an unknown whence are errors; a failed Seek
	// leaves the current position unchanged.
	pos := int64(audio.WAVHeaderSize + 8)
	if _, err := r.Seek(-1, io.SeekStart); err == nil {
		t.Error("Seek(-1, SeekStart) = nil error, want error")
	}
	if _, err := r.Seek(-total-1, io.SeekEnd); err == nil {
		t.Error("Seek(-total-1, SeekEnd) = nil error, want error")
	}
	if _, err := r.Seek(total+1, io.SeekStart); err == nil {
		t.Error("Seek(total+1, SeekStart) = nil error, want error")
	}
	if _, err := r.Seek(1, io.SeekEnd); err == nil {
		t.Error("Seek(1, SeekEnd) = nil error, want error")
	}
	if _, err := r.Seek(0, 12345); err == nil {
		t.Error("Seek with invalid whence = nil error, want error")
	}
	if got, err := r.Seek(0, io.SeekCurrent); err != nil || got != pos {
		t.Errorf("Seek(0, SeekCurrent) after failed seeks = (%d, %v), want (%d, nil)", got, err, pos)
	}
}

func TestSequenceReaderMyGoDecoder(t *testing.T) {
	const id = "r-sequence-decode"
	root, _, pcm, _ := seedPlaybackInbox(t, id, 16000)
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	p, err := PlaybackFor(root, findRow(t, rows, id))
	if err != nil {
		t.Fatalf("PlaybackFor: %v", err)
	}
	r, err := NewSequenceReader(p)
	if err != nil {
		t.Fatalf("NewSequenceReader: %v", err)
	}
	defer r.Close()

	dec, format, err := mygoaudio.NewDecoder(r)
	if err != nil {
		t.Fatalf("mygoaudio.NewDecoder(SequenceReader): %v", err)
	}
	if format != "wav" {
		t.Errorf("decoder format = %q, want %q", format, "wav")
	}
	if dec.SampleRate() != audio.SampleRateHz {
		t.Errorf("decoder SampleRate() = %d, want %d", dec.SampleRate(), audio.SampleRateHz)
	}
	if dec.Channels() != audio.Channels {
		t.Errorf("decoder Channels() = %d, want %d", dec.Channels(), audio.Channels)
	}
	wantFrames := int64(len(pcm) / 2)
	if dec.Len() != wantFrames {
		t.Errorf("decoder Len() = %d, want %d", dec.Len(), wantFrames)
	}
	buf := make([]float32, 4096)
	var frames int64
	for {
		n, err := dec.Read(buf)
		frames += int64(n)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("decoder.Read: %v", err)
		}
		if n == 0 {
			t.Fatal("decoder.Read made no progress")
		}
	}
	if frames != wantFrames {
		t.Errorf("decoded %d samples, want %d", frames, wantFrames)
	}
}

func TestSequenceReaderClose(t *testing.T) {
	const id = "r-sequence-close"
	root, _, pcm, _ := seedPlaybackInbox(t, id, 16000)
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	p, err := PlaybackFor(root, findRow(t, rows, id))
	if err != nil {
		t.Fatalf("PlaybackFor: %v", err)
	}
	r, err := NewSequenceReader(p)
	if err != nil {
		t.Fatalf("NewSequenceReader: %v", err)
	}
	if _, err := r.Seek(audio.WAVHeaderSize, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadFull(r, make([]byte, 32)); err != nil {
		t.Fatalf("ReadFull: %v", err)
	}
	if err := r.Close(); err != nil {
		t.Errorf("Close: %v", err)
	}
	if _, err := r.Read(make([]byte, 4)); err == nil {
		t.Error("Read after Close = nil error, want error")
	}
	if err := r.Close(); err != nil {
		t.Errorf("second Close: %v", err)
	}
	_ = pcm
}

func TestNewSequenceReaderRejectsEmptyPlayback(t *testing.T) {
	if _, err := NewSequenceReader(Playback{ID: "r-empty"}); err == nil {
		t.Error("NewSequenceReader(empty Playback) = nil error, want error")
	}
}

func TestPlaybackForRejectsUnsupportedManifestSchema(t *testing.T) {
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	const id = "r-future-schema"
	for _, source := range []Source{SourceInbox, SourceLibrary} {
		t.Run(string(source), func(t *testing.T) {
			root := t.TempDir()
			if err := vault.EnsureLayout(root); err != nil {
				t.Fatalf("EnsureLayout: %v", err)
			}
			var base string
			if source == SourceInbox {
				base = filepath.Join(vault.InboxDir(root), id)
			} else {
				base = filepath.Join(vault.LibraryDir(root), id, "source")
			}
			m := seedAudioEntry(t, base, id, at, testPCM(1000), 15000)
			m.SchemaVersion = 2
			writeHistoryJSON(t, filepath.Join(base, "manifest.json"), m)

			_, err := PlaybackFor(root, Row{ID: id, Source: source})
			if err == nil {
				t.Fatal("PlaybackFor = nil error, want unsupported schema error")
			}
			if !errors.Is(err, vault.ErrUnsupportedSchema) {
				t.Errorf("PlaybackFor error = %v, want errors.Is(err, vault.ErrUnsupportedSchema)", err)
			}
		})
	}
}
