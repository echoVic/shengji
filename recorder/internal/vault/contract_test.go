package vault

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"testing"
	"time"
)

var manifestFixtureNames = []string{"manifest-meeting-v1.json", "manifest-idea-text-v1.json"}

func fixturePath(t *testing.T, name string) string {
	t.Helper()
	path := filepath.Join("..", "..", "..", "contracts", "fixtures", name)
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("fixture %q not accessible at %s: %v", name, path, err)
	}
	return path
}

func mustReadFile(t *testing.T, path string) []byte {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func decodeManifestFixture(t *testing.T, name string) Manifest {
	t.Helper()
	var m Manifest
	if err := json.Unmarshal(mustReadFile(t, fixturePath(t, name)), &m); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return m
}

func decodeFixtureObject(t *testing.T, name string) map[string]any {
	t.Helper()
	var obj map[string]any
	if err := json.Unmarshal(mustReadFile(t, fixturePath(t, name)), &obj); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return obj
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func assertTopLevelKeys(t *testing.T, name string, obj map[string]any, want []string) {
	t.Helper()
	got := sortedKeys(obj)
	sortedWant := append([]string(nil), want...)
	sort.Strings(sortedWant)
	if !reflect.DeepEqual(got, sortedWant) {
		t.Errorf("%s top-level keys = %v, want %v", name, got, sortedWant)
	}
}

func TestManifestFixturesRoundTrip(t *testing.T) {
	for _, name := range []string{"manifest-meeting-v1.json", "manifest-idea-text-v1.json"} {
		raw := mustReadFile(t, fixturePath(t, name))
		var m Manifest
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		out, err := json.Marshal(&m)
		if err != nil {
			t.Fatal(err)
		}
		var want, got any
		_ = json.Unmarshal(raw, &want)
		_ = json.Unmarshal(out, &got)
		if !reflect.DeepEqual(want, got) {
			t.Errorf("%s round trip changed JSON", name)
		}
	}
}

func TestManifestFixtureValues(t *testing.T) {
	meeting := decodeManifestFixture(t, "manifest-meeting-v1.json")
	if meeting.Audio == nil {
		t.Fatal("meeting audio is nil")
	}
	if got := len(meeting.Audio.Chunks); got != 2 {
		t.Errorf("meeting audio chunks = %d, want 2", got)
	}
	if meeting.Audio.TotalDurationMs != 42345 {
		t.Errorf("meeting totalDurationMs = %d, want 42345", meeting.Audio.TotalDurationMs)
	}
	if len(meeting.Audio.Chunks) > 1 {
		chunk2 := meeting.Audio.Chunks[1]
		if chunk2.StartMs != 30000 {
			t.Errorf("chunk2 startMs = %d, want 30000", chunk2.StartMs)
		}
		if chunk2.DurationMs != 12345 {
			t.Errorf("chunk2 durationMs = %d, want 12345", chunk2.DurationMs)
		}
		if chunk2.Bytes != 395084 {
			t.Errorf("chunk2 bytes = %d, want 395084", chunk2.Bytes)
		}
	}
	if got := len(meeting.Markers); got != 2 {
		t.Errorf("meeting markers = %d, want 2", got)
	} else if meeting.Markers[1].Text != "" {
		t.Errorf("second marker text = %q, want empty", meeting.Markers[1].Text)
	}
	if meeting.Audio.Codec != CodecPCM16LE || meeting.Audio.SampleRateHz != SampleRateHz || meeting.Audio.Channels != Channels {
		t.Errorf("meeting audio format = %s/%d/%d, want %s/%d/%d", meeting.Audio.Codec, meeting.Audio.SampleRateHz, meeting.Audio.Channels, CodecPCM16LE, SampleRateHz, Channels)
	}
	if meeting.KindIntent != KindMeeting || meeting.InputType != InputAudio || meeting.SchemaVersion != SchemaVersion {
		t.Errorf("meeting kindIntent/inputType/schemaVersion = %s/%s/%d", meeting.KindIntent, meeting.InputType, meeting.SchemaVersion)
	}

	idea := decodeManifestFixture(t, "manifest-idea-text-v1.json")
	if idea.EndedAt != nil {
		t.Errorf("idea endedAt = %v, want nil", *idea.EndedAt)
	}
	if idea.Audio != nil {
		t.Errorf("idea audio = %+v, want nil", idea.Audio)
	}
	if idea.Capture != nil {
		t.Errorf("idea capture = %+v, want nil", idea.Capture)
	}
	if idea.Text == "" {
		t.Error("idea text is empty")
	}
	if idea.KindIntent != KindIdea || idea.InputType != InputText || idea.SchemaVersion != SchemaVersion {
		t.Errorf("idea kindIntent/inputType/schemaVersion = %s/%s/%d", idea.KindIntent, idea.InputType, idea.SchemaVersion)
	}
}

func TestManifestFixtureTopLevelKeys(t *testing.T) {
	want := []string{
		"schemaVersion", "id", "kindIntent", "inputType", "createdAt", "endedAt",
		"text", "recovered", "audio", "markers", "capture",
	}
	for _, name := range manifestFixtureNames {
		obj := decodeFixtureObject(t, name)
		if len(obj) != 11 {
			t.Errorf("%s has %d top-level keys, want 11", name, len(obj))
		}
		assertTopLevelKeys(t, name, obj, want)
	}
}

func TestLibraryReadyFixture(t *testing.T) {
	meeting := decodeFixtureObject(t, "manifest-meeting-v1.json")
	library := decodeFixtureObject(t, "library-ready-v1.json")
	wantKeys := []string{
		"schemaVersion", "id", "title", "titleEdited", "kind", "tags", "userText",
		"createdAt", "updatedAt", "processing", "current",
	}
	if len(library) != 11 {
		t.Errorf("library has %d top-level keys, want 11", len(library))
	}
	assertTopLevelKeys(t, "library-ready-v1.json", library, wantKeys)
	if library["id"] != meeting["id"] {
		t.Errorf("library id = %v, want meeting id %v", library["id"], meeting["id"])
	}
	if library["title"] != "会议录音 · 12月15日 16:05" {
		t.Errorf("library title = %v", library["title"])
	}
	if library["titleEdited"] != false || library["kind"] != "meeting" || library["userText"] != "" {
		t.Errorf("library metadata = titleEdited:%v kind:%v userText:%v", library["titleEdited"], library["kind"], library["userText"])
	}
	if tags, ok := library["tags"].([]any); !ok || len(tags) != 0 {
		t.Errorf("library tags = %v, want empty array", library["tags"])
	}
	if library["createdAt"] != meeting["createdAt"] || library["updatedAt"] != "2026-12-15T09:10:01.000Z" {
		t.Errorf("library createdAt/updatedAt = %v/%v", library["createdAt"], library["updatedAt"])
	}
	processing, ok := library["processing"].(map[string]any)
	if !ok {
		t.Fatalf("library processing = %v, want object", library["processing"])
	}
	if processing["state"] != "ready" {
		t.Errorf("library processing.state = %v, want ready", processing["state"])
	}
	if errValue, present := processing["error"]; !present || errValue != nil {
		t.Errorf("library processing.error = %v (present %v), want null", errValue, present)
	}
	current, ok := library["current"].(map[string]any)
	if !ok {
		t.Fatalf("library current = %v, want object", library["current"])
	}
	if transcript, ok := current["transcript"].(float64); !ok || transcript != 1 {
		t.Errorf("library current.transcript = %v, want 1", current["transcript"])
	}
	if analysis, ok := current["analysis"].(float64); !ok || analysis != 1 {
		t.Errorf("library current.analysis = %v, want 1", current["analysis"])
	}
}

var fixtureIDPattern = regexp.MustCompile("^r-([0-9]{13})-[0-9a-f]{8}$")

func idMillis(t *testing.T, id string) int64 {
	t.Helper()
	match := fixtureIDPattern.FindStringSubmatch(id)
	if len(match) != 2 {
		t.Fatalf("id %q does not contain a 13-digit millisecond timestamp", id)
	}
	ms, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return ms
}

func TestFixtureTimestampsMatchIDMillis(t *testing.T) {
	for _, name := range manifestFixtureNames {
		m := decodeManifestFixture(t, name)
		createdAt, err := time.Parse(time.RFC3339Nano, m.CreatedAt)
		if err != nil {
			t.Fatalf("%s createdAt: %v", name, err)
		}
		if got, want := createdAt.UnixMilli(), idMillis(t, m.ID); got != want {
			t.Errorf("%s createdAt millis = %d, id millis = %d", name, got, want)
		}
	}

	library := decodeFixtureObject(t, "library-ready-v1.json")
	libraryID, ok := library["id"].(string)
	if !ok {
		t.Fatalf("library id = %v, want string", library["id"])
	}
	libraryCreatedAt, ok := library["createdAt"].(string)
	if !ok {
		t.Fatalf("library createdAt = %v, want string", library["createdAt"])
	}
	createdAt, err := time.Parse(time.RFC3339Nano, libraryCreatedAt)
	if err != nil {
		t.Fatalf("library createdAt: %v", err)
	}
	if got, want := createdAt.UnixMilli(), idMillis(t, libraryID); got != want {
		t.Errorf("library createdAt millis = %d, id millis = %d", got, want)
	}
}
