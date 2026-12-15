package history

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

// writeHistoryJSON writes a JSON fixture and creates its parent directory.
func writeHistoryJSON(t *testing.T, path string, value any) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		t.Fatalf("marshal %s: %v", path, err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

// testAudioManifest builds an audio manifest with enough structure for the
// read model tests; its metadata is internally consistent.
func testAudioManifest(id string, kind vault.Kind, createdAt time.Time, durationMs int64, recovered bool) vault.Manifest {
	ended := vault.FormatTimestamp(createdAt.Add(time.Duration(durationMs) * time.Millisecond))
	return vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    kind,
		InputType:     vault.InputAudio,
		CreatedAt:     vault.FormatTimestamp(createdAt),
		EndedAt:       &ended,
		Recovered:     recovered,
		Audio: &vault.AudioInfo{
			Codec:           vault.CodecPCM16LE,
			SampleRateHz:    vault.SampleRateHz,
			Channels:        vault.Channels,
			TotalDurationMs: durationMs,
			Chunks: []vault.Chunk{{
				Index:      1,
				File:       "audio/000001.wav",
				StartMs:    0,
				DurationMs: durationMs,
				Bytes:      44 + durationMs*32,
			}},
		},
		Markers: []vault.Marker{},
		Capture: &vault.Capture{DeviceName: "MacBook 麦克风"},
	}
}

func testTextManifest(id string, kind vault.Kind, createdAt time.Time, text string) vault.Manifest {
	return vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    kind,
		InputType:     vault.InputText,
		CreatedAt:     vault.FormatTimestamp(createdAt),
		Text:          text,
		Markers:       []vault.Marker{},
	}
}

func testLibraryDoc(title, state string) map[string]any {
	return map[string]any{
		"schemaVersion": vault.SchemaVersion,
		"title":         title,
		"processing":    map[string]any{"state": state, "error": nil},
	}
}

func seedSessionRow(t *testing.T, root, id string, kind vault.Kind, at time.Time, state session.State, elapsedMs int64, recovered bool) {
	t.Helper()
	if err := os.MkdirAll(session.Dir(root, id), 0o700); err != nil {
		t.Fatalf("mkdir session %s: %v", id, err)
	}
	f := &session.File{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    kind,
		InputType:     vault.InputAudio,
		CreatedAt:     vault.FormatTimestamp(at),
		State:         state,
		ElapsedMs:     elapsedMs,
		Recovered:     recovered,
	}
	if err := session.Save(root, f); err != nil {
		t.Fatalf("save session %s: %v", id, err)
	}
}

func seedInboxManifest(t *testing.T, root string, m vault.Manifest) {
	t.Helper()
	writeHistoryJSON(t, filepath.Join(vault.InboxDir(root), m.ID, "manifest.json"), m)
}

// seedLibraryManifest seeds library/<id>/source/manifest.json and, when
// library is non-nil, library/<id>/library.json.
func seedLibraryManifest(t *testing.T, root string, m vault.Manifest, library any) {
	t.Helper()
	dir := filepath.Join(vault.LibraryDir(root), m.ID)
	writeHistoryJSON(t, filepath.Join(dir, "source", "manifest.json"), m)
	if library != nil {
		writeHistoryJSON(t, filepath.Join(dir, "library.json"), library)
	}
}

func findRow(t *testing.T, rows []Row, id string) Row {
	t.Helper()
	for _, row := range rows {
		if row.ID == id {
			return row
		}
	}
	t.Fatalf("row %q not found in %d rows", id, len(rows))
	return Row{}
}

func TestListMapsSessionStates(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	cases := []struct {
		id        string
		state     session.State
		status    Status
		elapsedMs int64
		recovered bool
		kind      vault.Kind
	}{
		{"s-recording", session.StateRecording, StatusRecording, 1234, false, vault.KindMeeting},
		{"s-paused", session.StatePaused, StatusPaused, 5000, false, vault.KindIdea},
		{"s-finalizing", session.StateFinalizing, StatusPending, 6000, false, vault.KindMeeting},
		{"s-recovered", session.StateRecovered, StatusPending, 7000, true, vault.KindIdea},
	}
	for i, tc := range cases {
		seedSessionRow(t, root, tc.id, tc.kind, at.Add(time.Duration(i)*time.Minute), tc.state, tc.elapsedMs, tc.recovered)
	}
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != len(cases) {
		t.Fatalf("len(rows) = %d, want %d", len(rows), len(cases))
	}
	for i, tc := range cases {
		row := findRow(t, rows, tc.id)
		created := at.Add(time.Duration(i) * time.Minute)
		if row.Source != SourceSession {
			t.Errorf("%s Source = %q, want %q", tc.id, row.Source, SourceSession)
		}
		if row.Status != tc.status {
			t.Errorf("%s Status = %q, want %q", tc.id, row.Status, tc.status)
		}
		if row.DurationMs != tc.elapsedMs {
			t.Errorf("%s DurationMs = %d, want %d", tc.id, row.DurationMs, tc.elapsedMs)
		}
		if row.Recovered != tc.recovered {
			t.Errorf("%s Recovered = %v, want %v", tc.id, row.Recovered, tc.recovered)
		}
		if row.Kind != tc.kind {
			t.Errorf("%s Kind = %q, want %q", tc.id, row.Kind, tc.kind)
		}
		if row.InputType != vault.InputAudio {
			t.Errorf("%s InputType = %q, want %q", tc.id, row.InputType, vault.InputAudio)
		}
		if !row.CreatedAt.Equal(created) {
			t.Errorf("%s CreatedAt = %v, want %v", tc.id, row.CreatedAt, created)
		}
		if want := DefaultTitle(tc.kind, vault.InputAudio, created, time.Local); row.Title != want {
			t.Errorf("%s Title = %q, want %q", tc.id, row.Title, want)
		}
	}
}

func TestListReadsInboxAsPending(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	const audioID = "i-audio"
	const textID = "i-text"
	seedInboxManifest(t, root, testAudioManifest(audioID, vault.KindIdea, at, 12345, true))
	seedInboxManifest(t, root, testTextManifest(textID, vault.KindMeeting, at.Add(time.Minute), "便签正文"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("len(rows) = %d, want 2", len(rows))
	}
	audioRow := findRow(t, rows, audioID)
	if audioRow.Source != SourceInbox || audioRow.Status != StatusPending {
		t.Errorf("audio row source/status = %q/%q, want inbox/pending", audioRow.Source, audioRow.Status)
	}
	if audioRow.Kind != vault.KindIdea || audioRow.InputType != vault.InputAudio {
		t.Errorf("audio row kind/input = %q/%q, want idea/audio", audioRow.Kind, audioRow.InputType)
	}
	if audioRow.DurationMs != 12345 || !audioRow.Recovered {
		t.Errorf("audio row duration/recovered = %d/%v, want 12345/true", audioRow.DurationMs, audioRow.Recovered)
	}
	if !audioRow.CreatedAt.Equal(at) {
		t.Errorf("audio row CreatedAt = %v, want %v", audioRow.CreatedAt, at)
	}
	if want := DefaultTitle(vault.KindIdea, vault.InputAudio, at, time.Local); audioRow.Title != want {
		t.Errorf("audio row Title = %q, want %q", audioRow.Title, want)
	}

	textRow := findRow(t, rows, textID)
	if textRow.Source != SourceInbox || textRow.Status != StatusPending {
		t.Errorf("text row source/status = %q/%q, want inbox/pending", textRow.Source, textRow.Status)
	}
	if textRow.Kind != vault.KindMeeting || textRow.InputType != vault.InputText {
		t.Errorf("text row kind/input = %q/%q, want meeting/text", textRow.Kind, textRow.InputType)
	}
	if textRow.DurationMs != 0 || textRow.Recovered {
		t.Errorf("text row duration/recovered = %d/%v, want 0/false", textRow.DurationMs, textRow.Recovered)
	}
	if want := DefaultTitle(vault.KindMeeting, vault.InputText, at.Add(time.Minute), time.Local); textRow.Title != want {
		t.Errorf("text row Title = %q, want %q", textRow.Title, want)
	}
}

func TestListMapsLibraryStates(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	cases := []struct {
		state string
		want  Status
	}{
		{"queued", StatusPending},
		{"transcribing", StatusProcessing},
		{"transcribed", StatusProcessing},
		{"analyzing", StatusProcessing},
		{"ready", StatusReady},
		{"needs_setup", StatusIssue},
		{"failed", StatusIssue},
	}
	for i, tc := range cases {
		id := "lib-" + tc.state
		m := testAudioManifest(id, vault.KindMeeting, at.Add(time.Duration(i)*time.Minute), 1000, false)
		seedLibraryManifest(t, root, m, testLibraryDoc("", tc.state))
	}
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != len(cases) {
		t.Fatalf("len(rows) = %d, want %d", len(rows), len(cases))
	}
	for i, tc := range cases {
		id := "lib-" + tc.state
		row := findRow(t, rows, id)
		if row.Source != SourceLibrary {
			t.Errorf("%s Source = %q, want %q", id, row.Source, SourceLibrary)
		}
		if row.Status != tc.want {
			t.Errorf("%s Status = %q, want %q", id, row.Status, tc.want)
		}
		if row.DurationMs != 1000 {
			t.Errorf("%s DurationMs = %d, want 1000", id, row.DurationMs)
		}
		if row.Kind != vault.KindMeeting || row.InputType != vault.InputAudio {
			t.Errorf("%s kind/input = %q/%q, want meeting/audio", id, row.Kind, row.InputType)
		}
		if want := DefaultTitle(vault.KindMeeting, vault.InputAudio, at.Add(time.Duration(i)*time.Minute), time.Local); row.Title != want {
			t.Errorf("%s Title = %q, want %q", id, row.Title, want)
		}
	}
}

func TestListMapsUnknownStateToIssue(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	m := testAudioManifest("lib-unknown-state", vault.KindIdea, at, 2000, false)
	seedLibraryManifest(t, root, m, testLibraryDoc("", "waiting_for_engine"))
	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("len(rows) = %d, want 1", len(rows))
	}
	if rows[0].Status != StatusIssue {
		t.Errorf("Status = %q, want %q", rows[0].Status, StatusIssue)
	}
	if want := DefaultTitle(vault.KindIdea, vault.InputAudio, at, time.Local); rows[0].Title != want {
		t.Errorf("Title = %q, want %q", rows[0].Title, want)
	}
}

func TestListMapsLibraryErrorsToIssue(t *testing.T) {
	cases := []struct {
		name string
		doc  string
	}{
		{"bad-json", "{"},
		{"unsupported-schema", `{"schemaVersion":2,"title":"不能显示","processing":{"state":"ready"}}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
			m := testAudioManifest("lib-"+tc.name, vault.KindMeeting, at, 1000, false)
			seedLibraryManifest(t, root, m, nil)
			libPath := filepath.Join(vault.LibraryDir(root), m.ID, "library.json")
			if err := os.WriteFile(libPath, []byte(tc.doc), 0o600); err != nil {
				t.Fatalf("write library.json: %v", err)
			}
			rows, err := List(root)
			if err != nil {
				t.Fatalf("List: %v", err)
			}
			if len(rows) != 1 {
				t.Fatalf("len(rows) = %d, want 1", len(rows))
			}
			if rows[0].Status != StatusIssue {
				t.Errorf("Status = %q, want %q", rows[0].Status, StatusIssue)
			}
			if want := DefaultTitle(vault.KindMeeting, vault.InputAudio, at, time.Local); rows[0].Title != want {
				t.Errorf("Title = %q, want %q", rows[0].Title, want)
			}
		})
	}
}

func TestListLibraryTitleAndManifestPrecedence(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)

	titled := testAudioManifest("lib-titled", vault.KindMeeting, at, 4321, true)
	doc := map[string]any{
		"schemaVersion": vault.SchemaVersion,
		"id":            "not-the-manifest-id",
		"title":         "用户标题",
		"kind":          "idea",
		"createdAt":     "1999-01-01T00:00:00.000Z",
		"processing":    map[string]any{"state": "ready"},
	}
	seedLibraryManifest(t, root, titled, doc)

	untitled := testTextManifest("lib-untitled", vault.KindIdea, at.Add(time.Minute), "正文")
	seedLibraryManifest(t, root, untitled, testLibraryDoc("", "queued"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("len(rows) = %d, want 2", len(rows))
	}
	row := findRow(t, rows, "lib-titled")
	if row.Title != "用户标题" {
		t.Errorf("Title = %q, want %q", row.Title, "用户标题")
	}
	if row.Kind != vault.KindMeeting {
		t.Errorf("Kind = %q, want manifest kind %q", row.Kind, vault.KindMeeting)
	}
	if row.InputType != vault.InputAudio || row.DurationMs != 4321 || !row.Recovered {
		t.Errorf("InputType/DurationMs/Recovered = %q/%d/%v, want audio/4321/true", row.InputType, row.DurationMs, row.Recovered)
	}
	if !row.CreatedAt.Equal(at) {
		t.Errorf("CreatedAt = %v, want manifest createdAt %v", row.CreatedAt, at)
	}

	row = findRow(t, rows, "lib-untitled")
	if want := DefaultTitle(vault.KindIdea, vault.InputText, at.Add(time.Minute), time.Local); row.Title != want {
		t.Errorf("untitled Title = %q, want %q", row.Title, want)
	}
	if row.Kind != vault.KindIdea || row.InputType != vault.InputText || row.DurationMs != 0 {
		t.Errorf("untitled kind/input/duration = %q/%q/%d, want idea/text/0", row.Kind, row.InputType, row.DurationMs)
	}
}

func TestListLibraryWithoutLibraryFileIsPending(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	m := testAudioManifest("lib-no-summary", vault.KindIdea, at, 2500, false)
	seedLibraryManifest(t, root, m, nil)
	libPath := filepath.Join(vault.LibraryDir(root), m.ID, "library.json")
	if _, err := os.Stat(libPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("precondition: library.json stat err = %v, want not exist", err)
	}

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("len(rows) = %d, want 1", len(rows))
	}
	row := rows[0]
	if row.Source != SourceLibrary || row.Status != StatusPending {
		t.Errorf("Source/Status = %q/%q, want library/pending", row.Source, row.Status)
	}
	if want := DefaultTitle(vault.KindIdea, vault.InputAudio, at, time.Local); row.Title != want {
		t.Errorf("Title = %q, want %q", row.Title, want)
	}
	if row.DurationMs != 2500 {
		t.Errorf("DurationMs = %d, want 2500", row.DurationMs)
	}
	if _, err := os.Stat(libPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("List created library.json: stat err = %v, want not exist", err)
	}
}

func TestListLeavesLibraryFileUntouched(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)
	m := testAudioManifest("lib-untouched", vault.KindMeeting, at, 1000, false)
	seedLibraryManifest(t, root, m, nil)
	dir := filepath.Join(vault.LibraryDir(root), m.ID)
	libPath := filepath.Join(dir, "library.json")
	raw := []byte("{\n  \"schemaVersion\": 1,\n  \"title\": \"保留原样\",\n  \"kind\": \"idea\",\n  \"processing\": {\"state\": \"ready\"}\n}\n")
	if err := os.WriteFile(libPath, raw, 0o600); err != nil {
		t.Fatalf("write library.json: %v", err)
	}
	beforeInfo, err := os.Stat(libPath)
	if err != nil {
		t.Fatalf("stat library.json: %v", err)
	}
	beforeEntries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir library entry: %v", err)
	}

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 1 || rows[0].Status != StatusReady {
		t.Fatalf("rows = %+v, want one ready row", rows)
	}

	afterBytes, err := os.ReadFile(libPath)
	if err != nil {
		t.Fatalf("read library.json after List: %v", err)
	}
	if !bytes.Equal(afterBytes, raw) {
		t.Errorf("List modified library.json:\nbefore: %q\nafter:  %q", raw, afterBytes)
	}
	afterInfo, err := os.Stat(libPath)
	if err != nil {
		t.Fatalf("stat library.json after List: %v", err)
	}
	if !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Errorf("List changed library.json mtime from %v to %v", beforeInfo.ModTime(), afterInfo.ModTime())
	}
	afterEntries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir library entry after List: %v", err)
	}
	if len(afterEntries) != len(beforeEntries) {
		t.Errorf("library entry entry count changed: %d -> %d", len(beforeEntries), len(afterEntries))
	} else {
		for i := range afterEntries {
			if afterEntries[i].Name() != beforeEntries[i].Name() {
				t.Errorf("library entry name %d changed: %q -> %q", i, beforeEntries[i].Name(), afterEntries[i].Name())
			}
		}
	}
}

func TestListSortsByCreatedAtThenIDDescending(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)
	seedInboxManifest(t, root, testAudioManifest("id-a", vault.KindMeeting, at, 100, false))
	seedInboxManifest(t, root, testAudioManifest("id-b", vault.KindMeeting, at, 100, false))
	seedInboxManifest(t, root, testAudioManifest("id-c", vault.KindMeeting, at.Add(time.Minute), 100, false))
	seedInboxManifest(t, root, testAudioManifest("id-d", vault.KindMeeting, at.Add(-time.Minute), 100, false))
	seedSessionRow(t, root, "id-e", vault.KindIdea, at.Add(2*time.Minute), session.StatePaused, 100, false)
	lib := testAudioManifest("id-f", vault.KindMeeting, at.Add(3*time.Minute), 100, false)
	seedLibraryManifest(t, root, lib, testLibraryDoc("", "ready"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	want := []string{"id-f", "id-e", "id-c", "id-b", "id-a", "id-d"}
	if len(rows) != len(want) {
		t.Fatalf("len(rows) = %d, want %d", len(rows), len(want))
	}
	for i, id := range want {
		if rows[i].ID != id {
			t.Errorf("rows[%d].ID = %q, want %q", i, rows[i].ID, id)
		}
	}
}

func TestListDeduplicatesBySourcePriority(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)

	// session + inbox + library: library wins
	seedSessionRow(t, root, "dup-all", vault.KindMeeting, at, session.StateRecording, 111, false)
	seedInboxManifest(t, root, testAudioManifest("dup-all", vault.KindMeeting, at, 222, false))
	seedLibraryManifest(t, root, testAudioManifest("dup-all", vault.KindMeeting, at, 333, false), testLibraryDoc("库里的标题", "ready"))

	// session + inbox: inbox wins
	seedSessionRow(t, root, "dup-inbox", vault.KindMeeting, at, session.StateRecording, 111, false)
	seedInboxManifest(t, root, testAudioManifest("dup-inbox", vault.KindMeeting, at, 222, false))

	// inbox + library: library wins
	seedInboxManifest(t, root, testAudioManifest("dup-library", vault.KindMeeting, at, 222, false))
	seedLibraryManifest(t, root, testAudioManifest("dup-library", vault.KindMeeting, at, 333, false), testLibraryDoc("", "queued"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("len(rows) = %d, want 3 unique rows: %+v", len(rows), rows)
	}
	seen := map[string]int{}
	for _, row := range rows {
		seen[row.ID]++
	}
	for _, id := range []string{"dup-all", "dup-inbox", "dup-library"} {
		if seen[id] != 1 {
			t.Errorf("row %q appears %d times, want 1", id, seen[id])
		}
	}
	all := findRow(t, rows, "dup-all")
	if all.Source != SourceLibrary || all.Status != StatusReady || all.Title != "库里的标题" || all.DurationMs != 333 {
		t.Errorf("dup-all = %+v, want library row with summary title and duration 333", all)
	}
	inbox := findRow(t, rows, "dup-inbox")
	if inbox.Source != SourceInbox || inbox.Status != StatusPending || inbox.DurationMs != 222 {
		t.Errorf("dup-inbox = %+v, want inbox row with duration 222", inbox)
	}
	lib := findRow(t, rows, "dup-library")
	if lib.Source != SourceLibrary || lib.Status != StatusPending || lib.DurationMs != 333 {
		t.Errorf("dup-library = %+v, want library row with duration 333", lib)
	}
}

func TestListSkipsMalformedEntries(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)

	// sessions: unreadable JSON and a missing session.json are skipped.
	badSessionDir := session.Dir(root, "s-bad")
	if err := os.MkdirAll(badSessionDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badSessionDir, "session.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(session.Dir(root, "s-missing"), 0o700); err != nil {
		t.Fatal(err)
	}

	// inbox: unreadable JSON and a missing manifest.json are skipped.
	badInbox := filepath.Join(vault.InboxDir(root), "i-bad")
	if err := os.MkdirAll(badInbox, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badInbox, "manifest.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(vault.InboxDir(root), "i-missing"), 0o700); err != nil {
		t.Fatal(err)
	}

	// library: no source manifest, or a broken source manifest, is skipped.
	libNoSource := filepath.Join(vault.LibraryDir(root), "l-no-source")
	writeHistoryJSON(t, filepath.Join(libNoSource, "library.json"), testLibraryDoc("没有源", "ready"))
	libBadSource := filepath.Join(vault.LibraryDir(root), "l-bad-source")
	if err := os.MkdirAll(filepath.Join(libBadSource, "source"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(libBadSource, "source", "manifest.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	writeHistoryJSON(t, filepath.Join(libBadSource, "library.json"), testLibraryDoc("坏源", "ready"))

	seedSessionRow(t, root, "s-good", vault.KindMeeting, at, session.StateRecording, 10, false)
	seedInboxManifest(t, root, testAudioManifest("i-good", vault.KindMeeting, at, 100, false))
	seedLibraryManifest(t, root, testAudioManifest("l-good", vault.KindMeeting, at, 200, false), testLibraryDoc("", "ready"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("len(rows) = %d, want 3: %+v", len(rows), rows)
	}
	want := map[string]bool{"s-good": true, "i-good": true, "l-good": true}
	for _, row := range rows {
		if !want[row.ID] {
			t.Errorf("unexpected row from malformed entry: %+v", row)
		}
		delete(want, row.ID)
	}
	if len(want) != 0 {
		t.Errorf("missing good rows: %v", want)
	}
}

func TestListMissingDirectoriesAreEmpty(t *testing.T) {
	cases := []struct {
		name string
		root string
	}{
		{"empty-root", t.TempDir()},
		{"missing-root", filepath.Join(t.TempDir(), "no-such-vault")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := List(tc.root)
			if err != nil {
				t.Fatalf("List: %v", err)
			}
			if len(rows) != 0 {
				t.Fatalf("len(rows) = %d, want 0", len(rows))
			}
		})
	}
}

func TestDefaultTitle(t *testing.T) {
	loc := time.FixedZone("UTC+8", 8*60*60)
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC) // 1月2日 15:04 in UTC+8
	cases := []struct {
		kind  vault.Kind
		input vault.InputType
		want  string
	}{
		{vault.KindMeeting, vault.InputAudio, "会议录音 · 1月2日 15:04"},
		{vault.KindIdea, vault.InputAudio, "灵感 · 1月2日 15:04"},
		{vault.KindIdea, vault.InputText, "灵感便签 · 1月2日 15:04"},
		{vault.KindMeeting, vault.InputText, "会议便签 · 1月2日 15:04"},
	}
	for _, tc := range cases {
		if got := DefaultTitle(tc.kind, tc.input, at, loc); got != tc.want {
			t.Errorf("DefaultTitle(%q, %q) = %q, want %q", tc.kind, tc.input, got, tc.want)
		}
	}

	// The title is formatted in loc, with an unpadded month and day and a
	// zero-padded clock.
	other := time.FixedZone("UTC-5", -5*60*60)
	at2 := time.Date(2026, 3, 5, 14, 5, 0, 0, time.UTC) // 3月5日 09:05 in UTC-5
	if got, want := DefaultTitle(vault.KindIdea, vault.InputAudio, at2, other), "灵感 · 3月5日 09:05"; got != want {
		t.Errorf("DefaultTitle with another location = %q, want %q", got, want)
	}
}

func TestStatusLabel(t *testing.T) {
	cases := []struct {
		status Status
		want   string
	}{
		{StatusRecording, "录音中"},
		{StatusPaused, "已暂停"},
		{StatusPending, "待整理"},
		{StatusProcessing, "整理中"},
		{StatusReady, "已整理"},
		{StatusIssue, "有问题"},
	}
	for _, tc := range cases {
		if got := StatusLabel(tc.status); got != tc.want {
			t.Errorf("StatusLabel(%q) = %q, want %q", tc.status, got, tc.want)
		}
	}
}

func TestListSkipsUnsupportedManifestSchema(t *testing.T) {
	root := t.TempDir()
	at := time.Date(2026, 1, 2, 7, 4, 0, 0, time.UTC)

	inboxFuture := testAudioManifest("i-future-schema", vault.KindMeeting, at, 1000, false)
	inboxFuture.SchemaVersion = 2
	seedInboxManifest(t, root, inboxFuture)
	seedInboxManifest(t, root, testAudioManifest("i-v1", vault.KindMeeting, at.Add(time.Minute), 1000, false))

	libFuture := testAudioManifest("l-future-schema", vault.KindMeeting, at, 1000, false)
	libFuture.SchemaVersion = 2
	seedLibraryManifest(t, root, libFuture, testLibraryDoc("未来版本的标题", "ready"))
	seedLibraryManifest(t, root, testAudioManifest("l-v1", vault.KindMeeting, at.Add(2*time.Minute), 1000, false), testLibraryDoc("", "ready"))

	rows, err := List(root)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("len(rows) = %d, want 2 v1 rows: %+v", len(rows), rows)
	}
	for _, row := range rows {
		if row.ID == "i-future-schema" || row.ID == "l-future-schema" {
			t.Errorf("List included unsupported-schema manifest row: %+v", row)
		}
	}
	findRow(t, rows, "i-v1")
	findRow(t, rows, "l-v1")
}
