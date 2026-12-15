package session

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
	"time"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/vault"
)

const testTimestampMillis = int64(1797325512000)

var testNow = time.UnixMilli(testTimestampMillis).UTC()

func newTestRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatalf("vault.EnsureLayout: %v", err)
	}
	return root
}

func testID(t *testing.T, now time.Time, entropy []byte) string {
	t.Helper()
	id, err := vault.NewID(now, bytes.NewReader(entropy))
	if err != nil {
		t.Fatalf("vault.NewID: %v", err)
	}
	return id
}

func testAudio(t *testing.T, root string, now time.Time, entropy []byte, kind vault.Kind, deviceID, deviceName string) *File {
	t.Helper()
	f, err := CreateAudio(root, now, bytes.NewReader(entropy), kind, deviceID, deviceName)
	if err != nil {
		t.Fatalf("CreateAudio: %v", err)
	}
	return f
}

// writeSealedWAV writes a canonical sealed chunk directly, for recovery tests.
func writeSealedWAV(t *testing.T, audioDir string, index int, durationMs int64, fill byte) string {
	t.Helper()
	dataBytes := durationMs * audio.BytesPerMs
	hdr := audio.WAVHeader(uint32(dataBytes))
	raw := make([]byte, 0, audio.WAVHeaderSize+int(dataBytes))
	raw = append(raw, hdr[:]...)
	raw = append(raw, bytes.Repeat([]byte{fill}, int(dataBytes))...)
	path := filepath.Join(audioDir, fmt.Sprintf("%06d.wav", index))
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write sealed WAV %s: %v", path, err)
	}
	return path
}

// writeTempWAV writes a crash-left temp chunk whose placeholder header claims
// zero data bytes, mirroring the chunker.
func writeTempWAV(t *testing.T, audioDir string, index int, dataBytes int, fill byte) string {
	t.Helper()
	hdr := audio.WAVHeader(0)
	raw := make([]byte, 0, audio.WAVHeaderSize+dataBytes)
	raw = append(raw, hdr[:]...)
	if dataBytes > 0 {
		raw = append(raw, bytes.Repeat([]byte{fill}, dataBytes)...)
	}
	path := filepath.Join(audioDir, fmt.Sprintf(".%06d.wav.tmp", index))
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write temp WAV %s: %v", path, err)
	}
	return path
}

func readTestManifest(t *testing.T, path string) vault.Manifest {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read manifest %s: %v", path, err)
	}
	var m vault.Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("decode manifest %s: %v", path, err)
	}
	return m
}

func feedChunker(t *testing.T, dir string, totalMs int64) []vault.Chunk {
	t.Helper()
	c, err := audio.NewChunker(audio.Options{Dir: dir, ChunkMs: audio.DefaultChunkMs, StartIndex: 1, StartMs: 0})
	if err != nil {
		t.Fatalf("audio.NewChunker: %v", err)
	}
	chunks, err := c.Write(make([]byte, totalMs*audio.BytesPerMs))
	if err != nil {
		t.Fatalf("chunker.Write: %v", err)
	}
	last, ok, err := c.Seal()
	if err != nil {
		t.Fatalf("chunker.Seal: %v", err)
	}
	if ok {
		chunks = append(chunks, last)
	}
	return chunks
}

func TestCreateAudioInitialSession(t *testing.T) {
	root := newTestRoot(t)
	entropy := []byte{0xa1, 0xb2, 0xc3, 0xd4}
	f, err := CreateAudio(root, testNow, bytes.NewReader(entropy), vault.KindMeeting, "mic-1", "MacBook 麦克风")
	if err != nil {
		t.Fatalf("CreateAudio: %v", err)
	}

	wantID := "r-1797325512000-a1b2c3d4"
	if f.ID != wantID {
		t.Errorf("ID = %q, want %q", f.ID, wantID)
	}
	if f.SchemaVersion != 1 {
		t.Errorf("SchemaVersion = %d, want 1", f.SchemaVersion)
	}
	if f.KindIntent != vault.KindMeeting {
		t.Errorf("KindIntent = %q, want %q", f.KindIntent, vault.KindMeeting)
	}
	if f.InputType != vault.InputAudio {
		t.Errorf("InputType = %q, want %q", f.InputType, vault.InputAudio)
	}
	if f.CreatedAt != "2026-12-15T09:05:12.000Z" {
		t.Errorf("CreatedAt = %q, want 2026-12-15T09:05:12.000Z", f.CreatedAt)
	}
	createdAt, err := vault.ParseTimestamp(f.CreatedAt)
	if err != nil {
		t.Fatalf("ParseTimestamp(CreatedAt): %v", err)
	}
	if createdAt.UnixMilli() != testTimestampMillis {
		t.Errorf("CreatedAt timestamp = %d, want %d (must match ID)", createdAt.UnixMilli(), testTimestampMillis)
	}
	if f.State != StateRecording {
		t.Errorf("State = %q, want %q", f.State, StateRecording)
	}
	if f.Text != "" {
		t.Errorf("Text = %q, want empty", f.Text)
	}
	if f.Recovered {
		t.Errorf("Recovered = true, want false")
	}
	if f.DeviceID != "mic-1" || f.DeviceName != "MacBook 麦克风" {
		t.Errorf("device = (%q, %q), want (mic-1, MacBook 麦克风)", f.DeviceID, f.DeviceName)
	}
	if f.ElapsedMs != 0 {
		t.Errorf("ElapsedMs = %d, want 0", f.ElapsedMs)
	}
	if f.Active == nil || *f.Active != (ActiveChunk{Index: 1, StartMs: 0}) {
		t.Errorf("Active = %+v, want {Index:1 StartMs:0}", f.Active)
	}
	if f.Chunks == nil || len(f.Chunks) != 0 {
		t.Errorf("Chunks = %#v, want non-nil empty slice", f.Chunks)
	}
	if f.Markers == nil || len(f.Markers) != 0 {
		t.Errorf("Markers = %#v, want non-nil empty slice", f.Markers)
	}

	audioDir := AudioDir(root, wantID)
	if want := filepath.Join(root, "sessions", wantID, "audio"); audioDir != want {
		t.Errorf("AudioDir = %q, want %q", audioDir, want)
	}
	if Dir(root, wantID) != filepath.Join(root, "sessions", wantID) {
		t.Errorf("Dir = %q, want sessions/<id>", Dir(root, wantID))
	}
	st, err := os.Stat(audioDir)
	if err != nil {
		t.Fatalf("stat audio dir: %v", err)
	}
	if !st.IsDir() || st.Mode().Perm() != 0o700 {
		t.Errorf("audio dir mode = %v dir=%v, want directory with mode 0700", st.Mode().Perm(), st.IsDir())
	}

	sessionJSON := filepath.Join(Dir(root, wantID), "session.json")
	raw, err := os.ReadFile(sessionJSON)
	if err != nil {
		t.Fatalf("read session.json: %v", err)
	}
	st, err = os.Stat(sessionJSON)
	if err != nil {
		t.Fatalf("stat session.json: %v", err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Errorf("session.json mode = %v, want 0600", st.Mode().Perm())
	}

	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		t.Fatalf("decode session.json: %v", err)
	}
	wantKeys := []string{
		"schemaVersion", "id", "kindIntent", "inputType", "createdAt", "state", "text",
		"recovered", "deviceId", "deviceName", "elapsedMs", "activeChunk", "chunks", "markers",
	}
	for _, key := range wantKeys {
		if _, ok := obj[key]; !ok {
			t.Errorf("session.json missing key %q (no omitempty allowed)", key)
		}
	}
	if len(obj) != len(wantKeys) {
		t.Errorf("session.json has %d keys, want %d: %v", len(obj), len(wantKeys), obj)
	}
	if obj["schemaVersion"] != float64(1) {
		t.Errorf("schemaVersion = %v, want 1", obj["schemaVersion"])
	}
	if obj["id"] != wantID {
		t.Errorf("id = %v, want %s", obj["id"], wantID)
	}
	if obj["kindIntent"] != "meeting" {
		t.Errorf("kindIntent = %v, want meeting", obj["kindIntent"])
	}
	if obj["inputType"] != "audio" {
		t.Errorf("inputType = %v, want audio", obj["inputType"])
	}
	if obj["createdAt"] != f.CreatedAt {
		t.Errorf("createdAt = %v, want %s", obj["createdAt"], f.CreatedAt)
	}
	if obj["state"] != "recording" {
		t.Errorf("state = %v, want recording", obj["state"])
	}
	if obj["text"] != "" {
		t.Errorf("text = %v, want empty string", obj["text"])
	}
	if obj["recovered"] != false {
		t.Errorf("recovered = %v, want false", obj["recovered"])
	}
	if obj["deviceId"] != "mic-1" || obj["deviceName"] != "MacBook 麦克风" {
		t.Errorf("deviceId/deviceName = %v/%v, want mic-1/MacBook 麦克风", obj["deviceId"], obj["deviceName"])
	}
	if obj["elapsedMs"] != float64(0) {
		t.Errorf("elapsedMs = %v, want 0", obj["elapsedMs"])
	}
	active, ok := obj["activeChunk"].(map[string]any)
	if !ok || len(active) != 2 || active["index"] != float64(1) || active["startMs"] != float64(0) {
		t.Errorf("activeChunk = %v, want {index:1 startMs:0}", obj["activeChunk"])
	}
	chunks, ok := obj["chunks"].([]any)
	if !ok || len(chunks) != 0 {
		t.Errorf("chunks = %#v, want [] (non-null array)", obj["chunks"])
	}
	markers, ok := obj["markers"].([]any)
	if !ok || len(markers) != 0 {
		t.Errorf("markers = %#v, want [] (non-null array)", obj["markers"])
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), wantID)); !os.IsNotExist(err) {
		t.Errorf("CreateAudio must not create an inbox entry (stat err = %v)", err)
	}
}

func TestCreateAudioRetriesOnIDCollision(t *testing.T) {
	t.Run("sessions and inbox collisions are skipped", func(t *testing.T) {
		root := newTestRoot(t)
		entropy := []byte{
			0x01, 0x02, 0x03, 0x04,
			0x05, 0x06, 0x07, 0x08,
			0x09, 0x0a, 0x0b, 0x0c,
		}
		if err := os.MkdirAll(filepath.Join(vault.SessionsDir(root), testID(t, testNow, entropy[0:4])), 0o700); err != nil {
			t.Fatalf("prebuild sessions collision: %v", err)
		}
		if err := os.MkdirAll(filepath.Join(vault.InboxDir(root), testID(t, testNow, entropy[4:8])), 0o700); err != nil {
			t.Fatalf("prebuild inbox collision: %v", err)
		}
		f, err := CreateAudio(root, testNow, bytes.NewReader(entropy), vault.KindIdea, "mic-1", "Mic")
		if err != nil {
			t.Fatalf("CreateAudio: %v", err)
		}
		if want := testID(t, testNow, entropy[8:12]); f.ID != want {
			t.Errorf("ID = %q, want third id %q", f.ID, want)
		}
	})

	t.Run("gives up after three redraws", func(t *testing.T) {
		root := newTestRoot(t)
		collision := []byte{0xde, 0xad, 0xbe, 0xef}
		if err := os.MkdirAll(filepath.Join(vault.SessionsDir(root), testID(t, testNow, collision)), 0o700); err != nil {
			t.Fatalf("prebuild collision: %v", err)
		}
		r := bytes.NewReader(bytes.Repeat(collision, 4))
		if _, err := CreateAudio(root, testNow, r, vault.KindMeeting, "mic-1", "Mic"); err == nil {
			t.Fatal("CreateAudio = nil error, want conflict error after 3 redraws")
		}
		if r.Len() != 0 {
			t.Errorf("CreateAudio consumed %d entropy bytes, want 16 (initial attempt plus 3 redraws)", 16-r.Len())
		}
	})
}

func TestLoadSaveRoundTrip(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "MacBook 麦克风")

	loaded, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !reflect.DeepEqual(loaded, f) {
		t.Errorf("Load = %+v, want %+v", loaded, f)
	}

	f.State = StatePaused
	f.ElapsedMs = 4321
	f.Text = "补充说明"
	f.Chunks = []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 4000, Bytes: 128044}}
	f.Markers = []vault.Marker{{AtMs: 1000, Text: "重点"}, {AtMs: 4000, Text: "结尾"}}
	f.Active = nil
	if err := Save(root, f); err != nil {
		t.Fatalf("Save: %v", err)
	}
	roundTripped, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load after Save: %v", err)
	}
	if !reflect.DeepEqual(roundTripped, f) {
		t.Errorf("Load after Save = %+v, want %+v", roundTripped, f)
	}
	if roundTripped.Active != nil {
		t.Errorf("Active = %+v, want nil", roundTripped.Active)
	}

	raw, err := os.ReadFile(filepath.Join(Dir(root, f.ID), "session.json"))
	if err != nil {
		t.Fatalf("read session.json: %v", err)
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatalf("decode session.json: %v", err)
	}
	if _, ok := generic["chunks"].([]any); !ok {
		t.Errorf("chunks JSON = %#v, want an array", generic["chunks"])
	}
	if _, ok := generic["markers"].([]any); !ok {
		t.Errorf("markers JSON = %#v, want an array", generic["markers"])
	}
}

func TestSaveNormalizesNilSlicesToEmptyArrays(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindIdea, "mic-1", "Mic")
	f.Chunks = nil
	f.Markers = nil
	if err := Save(root, f); err != nil {
		t.Fatalf("Save: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(Dir(root, f.ID), "session.json"))
	if err != nil {
		t.Fatalf("read session.json: %v", err)
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatalf("decode session.json: %v", err)
	}
	if _, ok := generic["chunks"].([]any); !ok {
		t.Errorf("chunks JSON = %#v, want an array", generic["chunks"])
	}
	if _, ok := generic["markers"].([]any); !ok {
		t.Errorf("markers JSON = %#v, want an array", generic["markers"])
	}
	loaded, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.Chunks == nil || loaded.Markers == nil {
		t.Errorf("Load returned nil slices: chunks=%#v markers=%#v", loaded.Chunks, loaded.Markers)
	}
}

func TestLoadValidation(t *testing.T) {
	t.Run("missing file", func(t *testing.T) {
		root := newTestRoot(t)
		if _, err := Load(root, "r-1797325512000-a1b2c3d4"); err == nil {
			t.Fatal("Load = nil error for missing session.json")
		}
	})

	t.Run("wrong schema version", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindMeeting, "mic-1", "Mic")
		f.SchemaVersion = 2
		if err := vault.WriteJSONAtomic(filepath.Join(Dir(root, f.ID), "session.json"), f); err != nil {
			t.Fatalf("write bad session.json: %v", err)
		}
		if _, err := Load(root, f.ID); err == nil {
			t.Fatal("Load = nil error for schemaVersion 2")
		}
	})

	t.Run("id mismatch", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindMeeting, "mic-1", "Mic")
		f.ID = testID(t, testNow, []byte{9, 9, 9, 9})
		if err := vault.WriteJSONAtomic(filepath.Join(Dir(root, testID(t, testNow, []byte{1, 2, 3, 4})), "session.json"), f); err != nil {
			t.Fatalf("write mismatched session.json: %v", err)
		}
		if _, err := Load(root, testID(t, testNow, []byte{1, 2, 3, 4})); err == nil {
			t.Fatal("Load = nil error when file id does not match directory name")
		}
	})

	t.Run("invalid JSON", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindMeeting, "mic-1", "Mic")
		if err := os.WriteFile(filepath.Join(Dir(root, f.ID), "session.json"), []byte("{not-json"), 0o600); err != nil {
			t.Fatalf("write invalid session.json: %v", err)
		}
		if _, err := Load(root, f.ID); err == nil {
			t.Fatal("Load = nil error for invalid JSON")
		}
	})
}

func TestListReturnsSortedDirectoryNames(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"charlie", "alpha", "bravo"} {
		if err := os.MkdirAll(filepath.Join(vault.SessionsDir(root), name), 0o700); err != nil {
			t.Fatalf("mkdir %s: %v", name, err)
		}
	}
	if err := os.WriteFile(filepath.Join(vault.SessionsDir(root), "not-a-dir.txt"), []byte("x"), 0o600); err != nil {
		t.Fatalf("write stray file: %v", err)
	}
	got, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	want := []string{"alpha", "bravo", "charlie"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("List = %v, want %v", got, want)
	}
	if !sort.StringsAreSorted(got) {
		t.Errorf("List = %v, want sorted input", got)
	}

	empty, err := List(t.TempDir())
	if err != nil {
		t.Errorf("List(missing sessions dir) error = %v, want nil", err)
	}
	if len(empty) != 0 {
		t.Errorf("List(missing sessions dir) = %v, want empty", empty)
	}
}

func TestPublishAudioManifest(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "MacBook 麦克风")

	chunks := feedChunker(t, AudioDir(root, f.ID), 30500)
	wantChunks := []vault.Chunk{
		{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 30000, Bytes: 960044},
		{Index: 2, File: "audio/000002.wav", StartMs: 30000, DurationMs: 500, Bytes: 16044},
	}
	if !reflect.DeepEqual(chunks, wantChunks) {
		t.Fatalf("chunker chunks = %+v, want %+v", chunks, wantChunks)
	}
	f.Chunks = chunks
	f.ElapsedMs = 30500
	f.State = StateFinalizing
	f.Markers = []vault.Marker{{AtMs: 17000, Text: "先算成本"}}
	if err := Save(root, f); err != nil {
		t.Fatalf("Save: %v", err)
	}

	endedAt := time.Date(2026, 12, 15, 9, 15, 0, 0, time.UTC)
	m, err := Publish(root, f, endedAt)
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	if _, err := os.Stat(inboxDir); err != nil {
		t.Fatalf("stat inbox entry: %v", err)
	}
	if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
		t.Errorf("session dir still exists after Publish (stat err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(inboxDir, "session.json")); !os.IsNotExist(err) {
		t.Errorf("session.json leaked into inbox (stat err = %v)", err)
	}
	for _, name := range []string{"000001.wav", "000002.wav"} {
		if _, err := os.Stat(filepath.Join(inboxDir, "audio", name)); err != nil {
			t.Errorf("inbox audio chunk %s missing: %v", name, err)
		}
	}

	onDisk := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
	if !reflect.DeepEqual(m, onDisk) {
		t.Errorf("returned manifest = %+v, want on-disk manifest %+v", m, onDisk)
	}
	if err := vault.ValidateManifest(&onDisk); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}
	if onDisk.SchemaVersion != 1 || onDisk.ID != f.ID {
		t.Errorf("manifest schema/id = %d/%q, want 1/%q", onDisk.SchemaVersion, onDisk.ID, f.ID)
	}
	if onDisk.KindIntent != vault.KindMeeting || onDisk.InputType != vault.InputAudio {
		t.Errorf("manifest kind/input = %q/%q, want meeting/audio", onDisk.KindIntent, onDisk.InputType)
	}
	if onDisk.CreatedAt != f.CreatedAt {
		t.Errorf("manifest createdAt = %q, want %q", onDisk.CreatedAt, f.CreatedAt)
	}
	if onDisk.EndedAt == nil || *onDisk.EndedAt != "2026-12-15T09:15:00.000Z" {
		t.Errorf("manifest endedAt = %v, want 2026-12-15T09:15:00.000Z", onDisk.EndedAt)
	}
	if onDisk.Recovered {
		t.Errorf("manifest recovered = true, want false for a normal publish")
	}
	if onDisk.Audio == nil {
		t.Fatal("manifest audio = nil")
	}
	if onDisk.Audio.Codec != vault.CodecPCM16LE || onDisk.Audio.SampleRateHz != vault.SampleRateHz || onDisk.Audio.Channels != vault.Channels {
		t.Errorf("audio format = %q/%d/%d, want pcm_s16le/16000/1", onDisk.Audio.Codec, onDisk.Audio.SampleRateHz, onDisk.Audio.Channels)
	}
	if onDisk.Audio.TotalDurationMs != 30500 {
		t.Errorf("audio.totalDurationMs = %d, want 30500", onDisk.Audio.TotalDurationMs)
	}
	if !reflect.DeepEqual(onDisk.Audio.Chunks, wantChunks) {
		t.Errorf("audio.chunks = %+v, want %+v", onDisk.Audio.Chunks, wantChunks)
	}
	if onDisk.Capture == nil || onDisk.Capture.DeviceName != "MacBook 麦克风" {
		t.Errorf("capture = %+v, want deviceName MacBook 麦克风", onDisk.Capture)
	}
	if len(onDisk.Markers) != 1 || onDisk.Markers[0] != (vault.Marker{AtMs: 17000, Text: "先算成本"}) {
		t.Errorf("markers = %+v, want [{17000 先算成本}]", onDisk.Markers)
	}
}

func TestPublishRefusesExistingInbox(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "MacBook 麦克风")
	f.Chunks = feedChunker(t, AudioDir(root, f.ID), 1000)
	f.ElapsedMs = 1000
	f.State = StateFinalizing
	if err := Save(root, f); err != nil {
		t.Fatalf("Save: %v", err)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	if err := os.MkdirAll(inboxDir, 0o700); err != nil {
		t.Fatalf("prebuild inbox dir: %v", err)
	}
	sentinel := filepath.Join(inboxDir, "sentinel.txt")
	if err := os.WriteFile(sentinel, []byte("keep me"), 0o600); err != nil {
		t.Fatalf("write sentinel: %v", err)
	}

	if _, err := Publish(root, f, testNow.Add(time.Minute)); err == nil {
		t.Fatal("Publish = nil error, want existing inbox error")
	}
	got, err := os.ReadFile(sentinel)
	if err != nil || string(got) != "keep me" {
		t.Errorf("sentinel after Publish = %q, %v; want unchanged keep me", got, err)
	}
	entries, err := os.ReadDir(inboxDir)
	if err != nil {
		t.Fatalf("ReadDir(inbox): %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "sentinel.txt" {
		t.Errorf("inbox entries = %v, want only sentinel.txt", entries)
	}
	if _, err := os.Stat(filepath.Join(Dir(root, f.ID), "session.json")); err != nil {
		t.Errorf("session.json should remain after refused Publish: %v", err)
	}
	if _, err := os.Stat(filepath.Join(Dir(root, f.ID), "manifest.json")); !os.IsNotExist(err) {
		t.Errorf("manifest.json should not be written when inbox already exists (stat err = %v)", err)
	}
}

func TestPublishRequiresChunks(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindIdea, "mic-1", "Mic")
	if _, err := Publish(root, f, testNow.Add(time.Minute)); err == nil {
		t.Fatal("Publish = nil error for a session with no chunks")
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID)); !os.IsNotExist(err) {
		t.Errorf("inbox entry created for empty session (stat err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(Dir(root, f.ID), "session.json")); err != nil {
		t.Errorf("session.json should remain after refused Publish: %v", err)
	}
}

func TestPublishText(t *testing.T) {
	root := newTestRoot(t)
	entropy := []byte{0x01, 0x02, 0x03, 0x04}
	text := "把评审改成异步"
	m, err := PublishText(root, testNow, bytes.NewReader(entropy), text)
	if err != nil {
		t.Fatalf("PublishText: %v", err)
	}
	wantID := testID(t, testNow, entropy)
	if m.ID != wantID {
		t.Errorf("ID = %q, want %q", m.ID, wantID)
	}
	if m.SchemaVersion != 1 {
		t.Errorf("SchemaVersion = %d, want 1", m.SchemaVersion)
	}
	if m.KindIntent != vault.KindIdea {
		t.Errorf("KindIntent = %q, want idea", m.KindIntent)
	}
	if m.InputType != vault.InputText {
		t.Errorf("InputType = %q, want text", m.InputType)
	}
	if m.CreatedAt != "2026-12-15T09:05:12.000Z" {
		t.Errorf("CreatedAt = %q, want 2026-12-15T09:05:12.000Z", m.CreatedAt)
	}
	if m.Text != text {
		t.Errorf("Text = %q, want %q", m.Text, text)
	}
	if m.EndedAt != nil {
		t.Errorf("EndedAt = %v, want nil", *m.EndedAt)
	}
	if m.Audio != nil {
		t.Errorf("Audio = %+v, want nil", m.Audio)
	}
	if m.Capture != nil {
		t.Errorf("Capture = %+v, want nil", m.Capture)
	}
	if m.Recovered {
		t.Errorf("Recovered = true, want false")
	}
	if m.Markers == nil || len(m.Markers) != 0 {
		t.Errorf("Markers = %#v, want non-nil empty slice", m.Markers)
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}

	manifestPath := filepath.Join(vault.InboxDir(root), wantID, "manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read text manifest: %v", err)
	}
	var onDisk vault.Manifest
	if err := json.Unmarshal(raw, &onDisk); err != nil {
		t.Fatalf("decode text manifest: %v", err)
	}
	if !reflect.DeepEqual(onDisk, m) {
		t.Errorf("on-disk manifest = %+v, want %+v", onDisk, m)
	}
	if err := vault.ValidateManifest(&onDisk); err != nil {
		t.Fatalf("vault.ValidateManifest(on disk): %v", err)
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatalf("decode text manifest generically: %v", err)
	}
	if markers, ok := generic["markers"].([]any); !ok || len(markers) != 0 {
		t.Errorf("markers JSON = %#v, want []", generic["markers"])
	}
	if generic["text"] != text {
		t.Errorf("text JSON = %v, want %q verbatim", generic["text"], text)
	}

	// PublishText must not write anything under sessions.
	entries, err := os.ReadDir(vault.SessionsDir(root))
	if err != nil {
		t.Fatalf("ReadDir(sessions): %v", err)
	}
	if len(entries) != 0 {
		t.Errorf("sessions entries = %v, want none after PublishText", entries)
	}
	// No leftover temp files or directories.
	tmpEntries, err := os.ReadDir(vault.TmpDir(root))
	if err != nil {
		t.Fatalf("ReadDir(.tmp): %v", err)
	}
	if len(tmpEntries) != 0 {
		t.Errorf(".tmp entries = %v, want none after PublishText", tmpEntries)
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), wantID, "audio")); !os.IsNotExist(err) {
		t.Errorf("text note inbox entry unexpectedly has audio dir (stat err = %v)", err)
	}

	t.Run("blank text is rejected", func(t *testing.T) {
		before, err := os.ReadDir(vault.InboxDir(root))
		if err != nil {
			t.Fatalf("ReadDir(inbox): %v", err)
		}
		for i, blank := range []string{"", "   ", "\n\t "} {
			if _, err := PublishText(root, testNow, bytes.NewReader([]byte{byte(100 + i), 2, 3, 4}), blank); err == nil {
				t.Errorf("PublishText(%q) = nil error, want blank text error", blank)
			}
		}
		after, err := os.ReadDir(vault.InboxDir(root))
		if err != nil {
			t.Fatalf("ReadDir(inbox) after blank: %v", err)
		}
		if len(after) != len(before) {
			t.Errorf("inbox entries changed after blank text: before %v after %v", before, after)
		}
		tmpEntries, err := os.ReadDir(vault.TmpDir(root))
		if err != nil {
			t.Fatalf("ReadDir(.tmp) after blank: %v", err)
		}
		if len(tmpEntries) != 0 {
			t.Errorf(".tmp entries after blank = %v, want none", tmpEntries)
		}
	})

	t.Run("whitespace around text is preserved", func(t *testing.T) {
		padded := "  带空格  \n"
		m2, err := PublishText(root, testNow, bytes.NewReader([]byte{5, 6, 7, 8}), padded)
		if err != nil {
			t.Fatalf("PublishText padded: %v", err)
		}
		if m2.Text != padded {
			t.Errorf("Text = %q, want verbatim %q", m2.Text, padded)
		}
	})

	t.Run("existing inbox entry is not overwritten", func(t *testing.T) {
		entropy2 := []byte{0x0b, 0x0c, 0x0d, 0x0e}
		id2 := testID(t, testNow, entropy2)
		existing := filepath.Join(vault.InboxDir(root), id2)
		if err := os.MkdirAll(existing, 0o700); err != nil {
			t.Fatalf("prebuild inbox entry: %v", err)
		}
		sentinel := filepath.Join(existing, "sentinel.txt")
		if err := os.WriteFile(sentinel, []byte("existing"), 0o600); err != nil {
			t.Fatalf("write sentinel: %v", err)
		}
		if _, err := PublishText(root, testNow, bytes.NewReader(entropy2), "新便签"); err == nil {
			t.Fatal("PublishText = nil error, want inbox collision error")
		}
		got, err := os.ReadFile(sentinel)
		if err != nil || string(got) != "existing" {
			t.Errorf("sentinel after collision = %q, %v; want unchanged existing", got, err)
		}
		entries, err := os.ReadDir(existing)
		if err != nil {
			t.Fatalf("ReadDir(existing inbox): %v", err)
		}
		if len(entries) != 1 || entries[0].Name() != "sentinel.txt" {
			t.Errorf("existing inbox entries = %v, want only sentinel.txt", entries)
		}
		tmpEntries, err := os.ReadDir(vault.TmpDir(root))
		if err != nil {
			t.Fatalf("ReadDir(.tmp) after collision: %v", err)
		}
		if len(tmpEntries) != 0 {
			t.Errorf(".tmp entries after collision = %v, want none", tmpEntries)
		}
	})
}
