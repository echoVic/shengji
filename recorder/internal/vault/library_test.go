package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReadLibrarySummary(t *testing.T) {
	path := fixturePath(t, "library-ready-v1.json")
	beforeBytes := mustReadFile(t, path)
	beforeInfo, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	sum, err := ReadLibrarySummary(path)
	if err != nil {
		t.Fatalf("ReadLibrarySummary: %v", err)
	}
	if sum.SchemaVersion != 1 {
		t.Errorf("SchemaVersion = %d, want 1", sum.SchemaVersion)
	}
	if want := "会议录音 · 12月15日 16:05"; sum.Title != want {
		t.Errorf("Title = %q, want %q", sum.Title, want)
	}
	if want := "ready"; sum.Processing.State != want {
		t.Errorf("Processing.State = %q, want %q", sum.Processing.State, want)
	}

	afterBytes := mustReadFile(t, path)
	afterInfo, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(beforeBytes, afterBytes) {
		t.Error("ReadLibrarySummary modified file bytes")
	}
	if !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Errorf("ReadLibrarySummary changed mtime from %v to %v", beforeInfo.ModTime(), afterInfo.ModTime())
	}
}

func libraryObject(t *testing.T) map[string]any {
	t.Helper()
	var obj map[string]any
	if err := json.Unmarshal(mustReadFile(t, fixturePath(t, "library-ready-v1.json")), &obj); err != nil {
		t.Fatalf("decode library fixture: %v", err)
	}
	return obj
}

func writeLibraryObject(t *testing.T, obj map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(obj)
	if err != nil {
		t.Fatalf("marshal library object: %v", err)
	}
	path := filepath.Join(t.TempDir(), "library.json")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write library object: %v", err)
	}
	return path
}

func TestReadLibrarySummaryIgnoresUnknownFields(t *testing.T) {
	obj := libraryObject(t)
	obj["unknownTopLevel"] = map[string]any{"anything": true}
	processing, ok := obj["processing"].(map[string]any)
	if !ok {
		t.Fatalf("fixture processing = %#v, want object", obj["processing"])
	}
	processing["unknownNested"] = "ignored"
	path := writeLibraryObject(t, obj)

	sum, err := ReadLibrarySummary(path)
	if err != nil {
		t.Fatalf("ReadLibrarySummary with unknown fields: %v", err)
	}
	if sum.Title != "会议录音 · 12月15日 16:05" || sum.Processing.State != "ready" {
		t.Errorf("summary = %+v, want fixture title and ready state", sum)
	}
}

func TestReadLibrarySummaryRejectsUnsupportedSchema(t *testing.T) {
	for _, version := range []any{2, 0} {
		obj := libraryObject(t)
		obj["schemaVersion"] = version
		path := writeLibraryObject(t, obj)
		_, err := ReadLibrarySummary(path)
		if err == nil {
			t.Fatalf("schemaVersion %v: want error, got nil", version)
		}
		if !errors.Is(err, ErrUnsupportedSchema) {
			t.Errorf("schemaVersion %v: error = %v, want errors.Is(err, ErrUnsupportedSchema)", version, err)
		}
	}
}

func TestReadLibrarySummaryErrors(t *testing.T) {
	badJSON := filepath.Join(t.TempDir(), "library.json")
	if err := os.WriteFile(badJSON, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadLibrarySummary(badJSON); err == nil {
		t.Error("ReadLibrarySummary(bad JSON): want error, got nil")
	}
	missing := filepath.Join(t.TempDir(), "missing", "library.json")
	if _, err := ReadLibrarySummary(missing); err == nil {
		t.Error("ReadLibrarySummary(missing file): want error, got nil")
	}
}

func TestLibrarySummaryJSONTags(t *testing.T) {
	var sum LibrarySummary
	sum.SchemaVersion = 1
	sum.Title = "title"
	sum.Processing.State = "ready"
	raw, err := json.Marshal(sum)
	if err != nil {
		t.Fatal(err)
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		t.Fatal(err)
	}
	if obj["schemaVersion"] != float64(1) {
		t.Errorf("schemaVersion = %#v, want 1", obj["schemaVersion"])
	}
	if obj["title"] != "title" {
		t.Errorf("title = %#v, want title", obj["title"])
	}
	processing, ok := obj["processing"].(map[string]any)
	if !ok || processing["state"] != "ready" {
		t.Errorf("processing = %#v, want state=ready", obj["processing"])
	}
	if _, ok := obj["SchemaVersion"]; ok {
		t.Error("LibrarySummary marshaled without frozen json tags")
	}
}
