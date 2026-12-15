package session

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/vault"
)

func testAudioManifestFor(f *File, chunks []vault.Chunk, totalMs int64, endedAt string, recovered bool) vault.Manifest {
	ended := endedAt
	return vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            f.ID,
		KindIntent:    f.KindIntent,
		InputType:     f.InputType,
		CreatedAt:     f.CreatedAt,
		EndedAt:       &ended,
		Text:          f.Text,
		Recovered:     recovered,
		Audio: &vault.AudioInfo{
			Codec:           vault.CodecPCM16LE,
			SampleRateHz:    vault.SampleRateHz,
			Channels:        vault.Channels,
			TotalDurationMs: totalMs,
			Chunks:          chunks,
		},
		Markers: append([]vault.Marker{}, f.Markers...),
		Capture: &vault.Capture{DeviceName: f.DeviceName},
	}
}

func TestRecoverReadsSealedChunksMissingFromSession(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "MacBook 麦克风")
	loaded, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(loaded.Chunks) != 0 {
		t.Fatalf("new session has %d chunks, want 0 (nothing in session.json)", len(loaded.Chunks))
	}
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	writeSealedWAV(t, AudioDir(root, f.ID), 2, 500, 0x02)

	recoveredAt := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 {
		t.Fatalf("RecoverAll returned %d reports, want 1: %+v", len(reports), reports)
	}
	rep := reports[0]
	if rep.ID != f.ID || rep.Err != nil || !rep.Published || rep.DroppedMarkers != 0 {
		t.Fatalf("report = %+v, want ID %s, Published true, no error, 0 dropped markers", rep, f.ID)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
		t.Errorf("session dir still exists after recovery (stat err = %v)", err)
	}
	m := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
	wantChunks := []vault.Chunk{
		{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044},
		{Index: 2, File: "audio/000002.wav", StartMs: 1000, DurationMs: 500, Bytes: 16044},
	}
	if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, wantChunks) {
		t.Errorf("manifest chunks = %+v, want %+v", m.Audio, wantChunks)
	}
	if m.Audio != nil && m.Audio.TotalDurationMs != 1500 {
		t.Errorf("totalDurationMs = %d, want 1500", m.Audio.TotalDurationMs)
	}
	if !m.Recovered {
		t.Errorf("manifest recovered = false, want true")
	}
	if m.EndedAt == nil || *m.EndedAt != vault.FormatTimestamp(recoveredAt) {
		t.Errorf("manifest endedAt = %v, want %s", m.EndedAt, vault.FormatTimestamp(recoveredAt))
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}
}

func TestRecoverUsesDiskNotSessionChunks(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	loaded, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	// Stale metadata claims a chunk that does not exist on disk.
	loaded.Chunks = []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 99999, Bytes: 44 + 99999*32}}
	loaded.ElapsedMs = 99999
	if err := Save(root, loaded); err != nil {
		t.Fatalf("Save: %v", err)
	}
	recoveredAt := testNow.Add(time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("reports = %+v, want one successful recovery", reports)
	}
	m := readTestManifest(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
	want := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
	if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, want) || m.Audio.TotalDurationMs != 1000 {
		t.Errorf("manifest derived from stale session metadata: audio = %+v, want chunks %+v total 1000", m.Audio, want)
	}
}

func TestRecoverRepairsTempChunk(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindIdea, "mic-1", "Mic")
	audioDir := AudioDir(root, f.ID)
	writeSealedWAV(t, audioDir, 1, 1000, 0x01)
	tempPath := writeTempWAV(t, audioDir, 2, 640, 0x02)
	st, err := os.Stat(tempPath)
	if err != nil {
		t.Fatalf("stat temp chunk: %v", err)
	}
	if st.Size() != 44+640 {
		t.Fatalf("temp size = %d, want %d", st.Size(), 44+640)
	}

	recoveredAt := testNow.Add(2 * time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("reports = %+v, want one successful recovery", reports)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	m := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
	wantChunks := []vault.Chunk{
		{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044},
		{Index: 2, File: "audio/000002.wav", StartMs: 1000, DurationMs: 20, Bytes: 684},
	}
	if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, wantChunks) {
		t.Fatalf("manifest chunks = %+v, want %+v", m.Audio, wantChunks)
	}
	if m.Audio.TotalDurationMs != 1020 {
		t.Errorf("totalDurationMs = %d, want 1020", m.Audio.TotalDurationMs)
	}
	dataBytes, err := audio.InspectWAV(filepath.Join(inboxDir, "audio", "000002.wav"))
	if err != nil {
		t.Fatalf("InspectWAV(repaired chunk): %v", err)
	}
	if dataBytes != 640 {
		t.Errorf("repaired chunk dataBytes = %d, want 640 (20ms)", dataBytes)
	}
	if !m.Recovered || m.EndedAt == nil || *m.EndedAt != vault.FormatTimestamp(recoveredAt) {
		t.Errorf("recovered=%v endedAt=%v, want true and %s", m.Recovered, m.EndedAt, vault.FormatTimestamp(recoveredAt))
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}
	for _, name := range []string{"000001.wav", "000002.wav"} {
		if _, err := os.Stat(filepath.Join(inboxDir, "audio", name)); err != nil {
			t.Errorf("recovered chunk %s missing: %v", name, err)
		}
	}
	entries, err := os.ReadDir(filepath.Join(inboxDir, "audio"))
	if err != nil {
		t.Fatalf("ReadDir(audio): %v", err)
	}
	if len(entries) != 2 {
		t.Errorf("inbox audio entries = %v, want exactly 000001.wav and 000002.wav", entries)
	}

	t.Run("temp becomes the first chunk when no sealed chunk exists", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindIdea, "mic-1", "Mic")
		writeTempWAV(t, AudioDir(root, f.ID), 1, 640, 0x03)
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
			t.Fatalf("reports = %+v, want one successful recovery", reports)
		}
		m := readTestManifest(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
		want := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 20, Bytes: 684}}
		if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, want) {
			t.Errorf("manifest chunks = %+v, want %+v", m.Audio, want)
		}
	})
}

func TestRecoverDeletesStrayTempChunks(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindIdea, "mic-1", "Mic")
	audioDir := AudioDir(root, f.ID)
	writeSealedWAV(t, audioDir, 1, 1000, 0x01)
	writeTempWAV(t, audioDir, 2, 640, 0x02)
	writeTempWAV(t, audioDir, 4, 640, 0x03)
	writeTempWAV(t, audioDir, 1, 640, 0x04)

	reports, err := RecoverAll(root, testNow.Add(time.Hour))
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("reports = %+v, want one successful recovery", reports)
	}
	inboxAudio := filepath.Join(vault.InboxDir(root), f.ID, "audio")
	entries, err := os.ReadDir(inboxAudio)
	if err != nil {
		t.Fatalf("ReadDir(inbox audio): %v", err)
	}
	if len(entries) != 2 || entries[0].Name() != "000001.wav" || entries[1].Name() != "000002.wav" {
		t.Errorf("inbox audio entries = %v, want only 000001.wav and 000002.wav", entries)
	}
	m := readTestManifest(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
	if m.Audio == nil || len(m.Audio.Chunks) != 2 || m.Audio.Chunks[1].DurationMs != 20 {
		t.Errorf("manifest chunks = %+v, want sealed chunk plus repaired 20ms temp", m.Audio)
	}
}

func TestRecoverDiscardsSubMillisecondTail(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	audioDir := AudioDir(root, f.ID)
	writeSealedWAV(t, audioDir, 1, 1000, 0x01)
	writeTempWAV(t, audioDir, 2, 20, 0x02) // 10 samples: less than one millisecond

	recoveredAt := testNow.Add(time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("reports = %+v, want one successful recovery (sealed chunk still publishes)", reports)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	m := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
	want := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
	if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, want) {
		t.Errorf("manifest chunks = %+v, want only the sealed chunk %+v", m.Audio, want)
	}
	if !m.Recovered || m.EndedAt == nil || *m.EndedAt != vault.FormatTimestamp(recoveredAt) {
		t.Errorf("recovered=%v endedAt=%v, want true and %s", m.Recovered, m.EndedAt, vault.FormatTimestamp(recoveredAt))
	}
	entries, err := os.ReadDir(filepath.Join(inboxDir, "audio"))
	if err != nil {
		t.Fatalf("ReadDir(inbox audio): %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "000001.wav" {
		t.Errorf("inbox audio entries = %v, want only 000001.wav (temp discarded)", entries)
	}

	t.Run("no sealed chunk means the session is removed", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindMeeting, "mic-1", "Mic")
		writeTempWAV(t, AudioDir(root, f.ID), 1, 20, 0x02)
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err != nil || reports[0].Published {
			t.Fatalf("reports = %+v, want one report with Published false and no error", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
			t.Errorf("session dir still exists after discarding the only temp chunk (stat err = %v)", err)
		}
		if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID)); !os.IsNotExist(err) {
			t.Errorf("inbox entry created for a session with no audio (stat err = %v)", err)
		}
	})
}

func TestRecoverDropsOutOfRangeMarkers(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	loaded, err := Load(root, f.ID)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	loaded.Markers = []vault.Marker{
		{AtMs: 0, Text: "开始"},
		{AtMs: 500, Text: "中间"},
		{AtMs: 1000, Text: "结尾"},
		{AtMs: 1001, Text: "超出总时长"},
	}
	if err := Save(root, loaded); err != nil {
		t.Fatalf("Save: %v", err)
	}

	recoveredAt := testNow.Add(time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("reports = %+v, want one successful recovery", reports)
	}
	if reports[0].DroppedMarkers != 1 {
		t.Errorf("DroppedMarkers = %d, want 1", reports[0].DroppedMarkers)
	}
	m := readTestManifest(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
	want := []vault.Marker{{AtMs: 0, Text: "开始"}, {AtMs: 500, Text: "中间"}, {AtMs: 1000, Text: "结尾"}}
	if !reflect.DeepEqual(m.Markers, want) {
		t.Errorf("manifest markers = %+v, want %+v", m.Markers, want)
	}
	if !m.Recovered || m.EndedAt == nil || *m.EndedAt != vault.FormatTimestamp(recoveredAt) {
		t.Errorf("recovered=%v endedAt=%v, want true and %s", m.Recovered, m.EndedAt, vault.FormatTimestamp(recoveredAt))
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}

	t.Run("negative markers are dropped too", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindIdea, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		loaded, err := Load(root, f.ID)
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		loaded.Markers = []vault.Marker{{AtMs: -1, Text: "负数"}, {AtMs: 0, Text: "零"}}
		if err := Save(root, loaded); err != nil {
			t.Fatalf("Save: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err != nil || reports[0].DroppedMarkers != 1 {
			t.Fatalf("reports = %+v, want DroppedMarkers 1 and no error", reports)
		}
		m := readTestManifest(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
		want := []vault.Marker{{AtMs: 0, Text: "零"}}
		if !reflect.DeepEqual(m.Markers, want) {
			t.Errorf("manifest markers = %+v, want %+v", m.Markers, want)
		}
	})
}

func TestRecoverFromFinalizingManifest(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	chunks := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
	f.Chunks = chunks
	f.ElapsedMs = 1000
	f.State = StateFinalizing
	if err := Save(root, f); err != nil {
		t.Fatalf("Save: %v", err)
	}
	m := testAudioManifestFor(f, chunks, 1000, "2026-12-15T09:10:00.000Z", false)
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("test manifest invalid: %v", err)
	}
	manifestPath := filepath.Join(Dir(root, f.ID), "manifest.json")
	if err := vault.WriteJSONAtomic(manifestPath, &m); err != nil {
		t.Fatalf("write manifest.json: %v", err)
	}
	if err := os.Remove(filepath.Join(Dir(root, f.ID), "session.json")); err != nil {
		t.Fatalf("remove session.json to simulate crash: %v", err)
	}

	recoveredAt := testNow.Add(3 * time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 {
		t.Fatalf("RecoverAll returned %d reports, want 1: %+v", len(reports), reports)
	}
	if reports[0].Err != nil || !reports[0].Published {
		t.Fatalf("report = %+v, want Published true and no error", reports[0])
	}
	if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
		t.Errorf("session dir still exists after finalizing recovery (stat err = %v)", err)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	got := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
	if !got.Recovered {
		t.Errorf("manifest recovered = false, want true")
	}
	if got.EndedAt == nil || *got.EndedAt != vault.FormatTimestamp(recoveredAt) {
		t.Errorf("manifest endedAt = %v, want %s", got.EndedAt, vault.FormatTimestamp(recoveredAt))
	}
	if got.Audio == nil || !reflect.DeepEqual(got.Audio.Chunks, chunks) {
		t.Errorf("manifest chunks = %+v, want %+v", got.Audio, chunks)
	}
	if err := vault.ValidateManifest(&got); err != nil {
		t.Fatalf("vault.ValidateManifest: %v", err)
	}
	if _, err := os.Stat(filepath.Join(inboxDir, "session.json")); !os.IsNotExist(err) {
		t.Errorf("session.json still exists in inbox (stat err = %v)", err)
	}

	t.Run("removes a leftover session.json before renaming", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{5, 6, 7, 8}, vault.KindMeeting, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		chunks := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
		f.Chunks = chunks
		f.ElapsedMs = 1000
		f.State = StateFinalizing
		if err := Save(root, f); err != nil {
			t.Fatalf("Save: %v", err)
		}
		m := testAudioManifestFor(f, chunks, 1000, "2026-12-15T09:10:00.000Z", false)
		if err := vault.WriteJSONAtomic(filepath.Join(Dir(root, f.ID), "manifest.json"), &m); err != nil {
			t.Fatalf("write manifest.json: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
			t.Fatalf("reports = %+v, want Published true and no error", reports)
		}
		if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID, "session.json")); !os.IsNotExist(err) {
			t.Errorf("session.json leaked into inbox (stat err = %v)", err)
		}
	})

	t.Run("invalid manifest leaves the session untouched", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{9, 10, 11, 12}, vault.KindMeeting, "mic-1", "Mic")
		manifestPath := filepath.Join(Dir(root, f.ID), "manifest.json")
		if err := os.WriteFile(manifestPath, []byte("{not-json"), 0o600); err != nil {
			t.Fatalf("write corrupt manifest: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want one report with Err and Published false", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("corrupt manifest session dir should remain: %v", err)
		}
		if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID)); !os.IsNotExist(err) {
			t.Errorf("inbox entry created for invalid manifest (stat err = %v)", err)
		}
	})

	t.Run("manifest id must match the directory name", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{13, 14, 15, 16}, vault.KindMeeting, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		chunks := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
		other := &File{
			SchemaVersion: vault.SchemaVersion,
			ID:            testID(t, testNow, []byte{17, 18, 19, 20}),
			KindIntent:    vault.KindMeeting,
			InputType:     vault.InputAudio,
			CreatedAt:     f.CreatedAt,
			DeviceName:    "Mic",
		}
		m := testAudioManifestFor(other, chunks, 1000, "2026-12-15T09:10:00.000Z", false)
		if err := vault.ValidateManifest(&m); err != nil {
			t.Fatalf("test manifest invalid: %v", err)
		}
		if err := vault.WriteJSONAtomic(filepath.Join(Dir(root, f.ID), "manifest.json"), &m); err != nil {
			t.Fatalf("write mismatched manifest: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want one report with Err and Published false", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("mismatched manifest session dir should remain: %v", err)
		}
	})
}

func TestRecoverNoAudioSessionIsRemoved(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindIdea, "mic-1", "Mic")
	reports, err := RecoverAll(root, testNow.Add(time.Hour))
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 {
		t.Fatalf("RecoverAll returned %d reports, want 1: %+v", len(reports), reports)
	}
	rep := reports[0]
	if rep.ID != f.ID || rep.Published || rep.DroppedMarkers != 0 || rep.Err != nil {
		t.Errorf("report = %+v, want ID %s, Published false, DroppedMarkers 0, no error", rep, f.ID)
	}
	if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
		t.Errorf("session dir still exists (stat err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID)); !os.IsNotExist(err) {
		t.Errorf("inbox entry created for a session with no audio (stat err = %v)", err)
	}
}

func TestRecoverSkipsCorruptSessionJSON(t *testing.T) {
	root := newTestRoot(t)
	bad := testAudio(t, root, testNow, []byte{0x01, 0x01, 0x01, 0x01}, vault.KindMeeting, "mic-1", "Mic")
	good := testAudio(t, root, testNow, []byte{0x02, 0x02, 0x02, 0x02}, vault.KindIdea, "mic-2", "Mic 2")
	writeSealedWAV(t, AudioDir(root, good.ID), 1, 1000, 0x01)
	badJSON := []byte("{this is not valid json")
	badPath := filepath.Join(Dir(root, bad.ID), "session.json")
	if err := os.WriteFile(badPath, badJSON, 0o600); err != nil {
		t.Fatalf("corrupt session.json: %v", err)
	}

	recoveredAt := testNow.Add(time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 2 {
		t.Fatalf("RecoverAll returned %d reports, want 2: %+v", len(reports), reports)
	}
	if reports[0].ID != bad.ID || reports[1].ID != good.ID {
		t.Fatalf("report order = [%s, %s], want ascending [%s, %s]", reports[0].ID, reports[1].ID, bad.ID, good.ID)
	}
	if reports[0].Err == nil || reports[0].Published {
		t.Errorf("corrupt report = %+v, want Err and Published false", reports[0])
	}
	if reports[1].Err != nil || !reports[1].Published {
		t.Errorf("good report = %+v, want Published true and no error", reports[1])
	}
	if _, err := os.Stat(Dir(root, bad.ID)); err != nil {
		t.Errorf("corrupt session dir should remain: %v", err)
	}
	got, err := os.ReadFile(badPath)
	if err != nil || string(got) != string(badJSON) {
		t.Errorf("corrupt session.json changed: %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), bad.ID)); !os.IsNotExist(err) {
		t.Errorf("inbox entry created for corrupt session (stat err = %v)", err)
	}
	if _, err := os.Stat(filepath.Join(vault.InboxDir(root), good.ID, "manifest.json")); err != nil {
		t.Errorf("good session was not recovered: %v", err)
	}

	t.Run("unknown state is rejected and left intact", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{3, 4, 5, 6}, vault.KindMeeting, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		f.State = State("unknown")
		if err := Save(root, f); err != nil {
			t.Fatalf("Save: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want Err and Published false for unknown state", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("unknown-state session dir should remain: %v", err)
		}
	})

	t.Run("unsupported schemaVersion is rejected", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{7, 8, 9, 10}, vault.KindMeeting, "mic-1", "Mic")
		f.SchemaVersion = 99
		if err := Save(root, f); err != nil {
			t.Fatalf("Save: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want Err and Published false for schemaVersion 99", reports)
		}
	})
}

func TestRecoverIdempotent(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	recoveredAt := testNow.Add(time.Hour)
	first, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("first RecoverAll: %v", err)
	}
	if len(first) != 1 || first[0].Err != nil || !first[0].Published {
		t.Fatalf("first reports = %+v, want one successful recovery", first)
	}
	manifestPath := filepath.Join(vault.InboxDir(root), f.ID, "manifest.json")
	before, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}

	second, err := RecoverAll(root, recoveredAt.Add(time.Hour))
	if err != nil {
		t.Fatalf("second RecoverAll: %v", err)
	}
	if len(second) != 0 {
		t.Errorf("second RecoverAll returned %d reports, want 0: %+v", len(second), second)
	}
	after, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read manifest after second RecoverAll: %v", err)
	}
	if string(before) != string(after) {
		t.Errorf("manifest changed on second RecoverAll")
	}
	if ids, err := List(root); err != nil || len(ids) != 0 {
		t.Errorf("List after recovery = %v, %v; want no sessions", ids, err)
	}

	empty := newTestRoot(t)
	reports, err := RecoverAll(empty, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll(empty): %v", err)
	}
	if len(reports) != 0 {
		t.Errorf("RecoverAll(empty) returned %d reports, want 0", len(reports))
	}
}

func TestRecoverDoesNotOverwriteInbox(t *testing.T) {
	root := newTestRoot(t)
	f := testAudio(t, root, testNow, []byte{0xa1, 0xb2, 0xc3, 0xd4}, vault.KindMeeting, "mic-1", "Mic")
	writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	if err := os.MkdirAll(inboxDir, 0o700); err != nil {
		t.Fatalf("prebuild inbox entry: %v", err)
	}
	sentinel := filepath.Join(inboxDir, "sentinel.txt")
	if err := os.WriteFile(sentinel, []byte("existing inbox"), 0o600); err != nil {
		t.Fatalf("write sentinel: %v", err)
	}

	recoveredAt := testNow.Add(time.Hour)
	reports, err := RecoverAll(root, recoveredAt)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 1 {
		t.Fatalf("RecoverAll returned %d reports, want 1: %+v", len(reports), reports)
	}
	if reports[0].Err == nil || reports[0].Published {
		t.Errorf("report = %+v, want Err and Published false when inbox exists", reports[0])
	}
	got, err := os.ReadFile(sentinel)
	if err != nil || string(got) != "existing inbox" {
		t.Errorf("inbox sentinel after recovery = %q, %v; want unchanged existing inbox", got, err)
	}
	entries, err := os.ReadDir(inboxDir)
	if err != nil {
		t.Fatalf("ReadDir(inbox): %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "sentinel.txt" {
		t.Errorf("inbox entries = %v, want only sentinel.txt", entries)
	}
	if _, err := os.Stat(Dir(root, f.ID)); err != nil {
		t.Errorf("session dir should remain when inbox blocks publishing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(Dir(root, f.ID), "manifest.json")); !os.IsNotExist(err) {
		t.Errorf("manifest.json written in session even though inbox exists (stat err = %v)", err)
	}

	t.Run("finalizing manifest path also refuses to overwrite", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{5, 6, 7, 8}, vault.KindIdea, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		chunks := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
		m := testAudioManifestFor(f, chunks, 1000, "2026-12-15T09:10:00.000Z", false)
		if err := vault.ValidateManifest(&m); err != nil {
			t.Fatalf("test manifest invalid: %v", err)
		}
		if err := vault.WriteJSONAtomic(filepath.Join(Dir(root, f.ID), "manifest.json"), &m); err != nil {
			t.Fatalf("write manifest.json: %v", err)
		}
		inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
		if err := os.MkdirAll(inboxDir, 0o700); err != nil {
			t.Fatalf("prebuild inbox entry: %v", err)
		}
		sentinel := filepath.Join(inboxDir, "sentinel.txt")
		if err := os.WriteFile(sentinel, []byte("old"), 0o600); err != nil {
			t.Fatalf("write sentinel: %v", err)
		}
		reports, err := RecoverAll(root, recoveredAt)
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want Err and Published false", reports)
		}
		got, err := os.ReadFile(sentinel)
		if err != nil || string(got) != "old" {
			t.Errorf("inbox sentinel after recovery = %q, %v; want unchanged old", got, err)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("finalizing session dir should remain: %v", err)
		}
	})
}

func TestRecoverRejectsNonContiguousSealedChunks(t *testing.T) {
	t.Run("gap in chunk indexes", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{1, 2, 3, 4}, vault.KindMeeting, "mic-1", "Mic")
		writeSealedWAV(t, AudioDir(root, f.ID), 1, 1000, 0x01)
		writeSealedWAV(t, AudioDir(root, f.ID), 3, 1000, 0x02)
		reports, err := RecoverAll(root, testNow.Add(time.Hour))
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want Err and Published false for a gap", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("session dir with gap should remain: %v", err)
		}
		if _, err := os.Stat(filepath.Join(vault.InboxDir(root), f.ID)); !os.IsNotExist(err) {
			t.Errorf("inbox entry created for non-contiguous chunks (stat err = %v)", err)
		}
	})

	t.Run("corrupt sealed wav", func(t *testing.T) {
		root := newTestRoot(t)
		f := testAudio(t, root, testNow, []byte{5, 6, 7, 8}, vault.KindMeeting, "mic-1", "Mic")
		path := filepath.Join(AudioDir(root, f.ID), "000001.wav")
		if err := os.WriteFile(path, []byte("not a wav"), 0o600); err != nil {
			t.Fatalf("write corrupt wav: %v", err)
		}
		reports, err := RecoverAll(root, testNow.Add(time.Hour))
		if err != nil {
			t.Fatalf("RecoverAll: %v", err)
		}
		if len(reports) != 1 || reports[0].Err == nil || reports[0].Published {
			t.Fatalf("reports = %+v, want Err and Published false for corrupt WAV", reports)
		}
		if _, err := os.Stat(Dir(root, f.ID)); err != nil {
			t.Errorf("session dir with corrupt WAV should remain: %v", err)
		}
	})
}

func TestRecoverProcessesSessionsInNameOrder(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"b", "a", "c"} {
		if err := os.MkdirAll(filepath.Join(vault.SessionsDir(root), name), 0o700); err != nil {
			t.Fatalf("mkdir %s: %v", name, err)
		}
	}
	reports, err := RecoverAll(root, testNow)
	if err != nil {
		t.Fatalf("RecoverAll: %v", err)
	}
	if len(reports) != 3 {
		t.Fatalf("RecoverAll returned %d reports, want 3", len(reports))
	}
	got := []string{reports[0].ID, reports[1].ID, reports[2].ID}
	want := []string{"a", "b", "c"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("report order = %v, want %v", got, want)
	}
	for _, rep := range reports {
		if rep.Err == nil {
			t.Errorf("report %s has nil Err for a dir without session.json", rep.ID)
		}
		if _, err := os.Stat(filepath.Join(vault.SessionsDir(root), rep.ID)); err != nil {
			t.Errorf("skipped dir %s was removed: %v", rep.ID, err)
		}
	}
}

func TestRecoverDiscardsUnrepairableShortTemp(t *testing.T) {
	for _, size := range []int{0, 2, 43} {
		t.Run(fmt.Sprintf("%d-byte temp", size), func(t *testing.T) {
			root := newTestRoot(t)
			f := testAudio(t, root, testNow, []byte{0xaa, 0xbb, 0xcc, 0xdd}, vault.KindMeeting, "mic-1", "Mic")
			audioDir := AudioDir(root, f.ID)
			writeSealedWAV(t, audioDir, 1, 1000, 0x01)
			tmpPath := filepath.Join(audioDir, ".000002.wav.tmp")
			if err := os.WriteFile(tmpPath, bytes.Repeat([]byte{0x02}, size), 0o600); err != nil {
				t.Fatalf("write truncated temp: %v", err)
			}
			recoveredAt := testNow.Add(time.Hour)
			reports, err := RecoverAll(root, recoveredAt)
			if err != nil {
				t.Fatalf("RecoverAll: %v", err)
			}
			if len(reports) != 1 || reports[0].Err != nil || !reports[0].Published {
				t.Fatalf("reports = %+v, want one successful recovery that discards the short temp", reports)
			}
			inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
			m := readTestManifest(t, filepath.Join(inboxDir, "manifest.json"))
			want := []vault.Chunk{{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044}}
			if m.Audio == nil || !reflect.DeepEqual(m.Audio.Chunks, want) {
				t.Errorf("manifest chunks = %+v, want only the sealed chunk %+v", m.Audio, want)
			}
			if !m.Recovered || m.EndedAt == nil || *m.EndedAt != vault.FormatTimestamp(recoveredAt) {
				t.Errorf("recovered=%v endedAt=%v, want true and %s", m.Recovered, m.EndedAt, vault.FormatTimestamp(recoveredAt))
			}
			if err := vault.ValidateManifest(&m); err != nil {
				t.Fatalf("vault.ValidateManifest: %v", err)
			}
			entries, err := os.ReadDir(filepath.Join(inboxDir, "audio"))
			if err != nil {
				t.Fatalf("ReadDir(inbox audio): %v", err)
			}
			if len(entries) != 1 || entries[0].Name() != "000001.wav" {
				t.Errorf("inbox audio entries = %v, want only 000001.wav (short temp discarded)", entries)
			}
			if _, err := os.Stat(Dir(root, f.ID)); !os.IsNotExist(err) {
				t.Errorf("session dir still exists after recovery (stat err = %v)", err)
			}
		})
	}
}
