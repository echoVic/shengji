package settings

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"shengji/recorder/internal/vault"
)

func TestDefaultMatchesSpec(t *testing.T) {
	want := Settings{
		SchemaVersion: 1,
		DeviceID:      "",
		DeviceName:    "",
		Hotkeys: Hotkeys{
			Idea:          "CmdOrCtrl+Alt+Shift+I",
			ToggleMeeting: "CmdOrCtrl+Alt+Shift+M",
			Marker:        "CmdOrCtrl+Alt+Shift+K",
		},
		OpenAtLogin:   false,
		ChunkSeconds:  30,
		DSHLibraryURL: "",
	}
	if got := Default(); got != want {
		t.Fatalf("Default() = %+v, want %+v", got, want)
	}
}

func TestLoadMissingFileReturnsDefault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Shengji", "Recorder", "settings.json")
	got, err := Load(path)
	if err != nil {
		t.Fatalf("Load(missing) error = %v, want nil", err)
	}
	if got != Default() {
		t.Fatalf("Load(missing) = %+v, want Default()", got)
	}
}

func TestSaveLoadRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Shengji", "Recorder", "settings.json")
	want := Default()
	want.DeviceID = "mic-usb"
	want.DeviceName = "USB 麦克风"
	want.ChunkSeconds = 45
	want.OpenAtLogin = true
	want.DSHLibraryURL = "http://127.0.0.1:62422/shengji"

	if err := Save(path, want); err != nil {
		t.Fatalf("Save() error = %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat settings file: %v", err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Errorf("settings file mode = %o, want 600", got)
	}
	dirInfo, err := os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatalf("stat settings dir: %v", err)
	}
	if got := dirInfo.Mode().Perm(); got != 0o700 {
		t.Errorf("settings dir mode = %o, want 700", got)
	}

	got, err := Load(path)
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if got != want {
		t.Errorf("Load() = %+v, want %+v", got, want)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read saved file: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal saved JSON: %v", err)
	}
	if len(doc) != 7 {
		t.Errorf("saved JSON has %d top-level keys, want 7: %v", len(doc), doc)
	}
	for _, key := range []string{"schemaVersion", "deviceId", "deviceName", "hotkeys", "openAtLogin", "chunkSeconds", "dshLibraryUrl"} {
		if _, ok := doc[key]; !ok {
			t.Errorf("saved JSON missing top-level key %q", key)
		}
	}
	hk, ok := doc["hotkeys"].(map[string]any)
	if !ok {
		t.Fatalf("saved JSON hotkeys = %T, want object", doc["hotkeys"])
	}
	for _, key := range []string{"idea", "toggleMeeting", "marker"} {
		if _, exists := hk[key]; !exists {
			t.Errorf("saved JSON hotkeys missing key %q", key)
		}
	}
}

func TestLoadBadJSONReturnsDefaultAndError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte("{not valid json"), 0o600); err != nil {
		t.Fatalf("write bad JSON: %v", err)
	}
	got, err := Load(path)
	if err == nil {
		t.Fatal("Load(bad JSON) error = nil, want non-nil")
	}
	if got != Default() {
		t.Errorf("Load(bad JSON) = %+v, want Default()", got)
	}
}

func TestLoadHigherSchemaVersionWrapsVaultError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"schemaVersion":2}`), 0o600); err != nil {
		t.Fatalf("write settings: %v", err)
	}
	got, err := Load(path)
	if !errors.Is(err, vault.ErrUnsupportedSchema) {
		t.Fatalf("Load(schema 2) error = %v, want errors.Is(err, vault.ErrUnsupportedSchema)", err)
	}
	if got != Default() {
		t.Errorf("Load(schema 2) = %+v, want Default()", got)
	}
}

func TestLoadFillsMissingFieldsFromDefault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"deviceId":"mic-1","hotkeys":{"idea":"Alt+I"}}`), 0o600); err != nil {
		t.Fatalf("write settings: %v", err)
	}
	got, err := Load(path)
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	want := Default()
	want.DeviceID = "mic-1"
	want.Hotkeys.Idea = "Alt+I"
	if got != want {
		t.Errorf("Load() = %+v, want %+v", got, want)
	}
}

func TestLoadValidatesLoadedSettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"chunkSeconds":14}`), 0o600); err != nil {
		t.Fatalf("write settings: %v", err)
	}
	if _, err := Load(path); err == nil {
		t.Fatal("Load(chunkSeconds 14) error = nil, want error")
	}
}

func TestValidateRejectsInvalidSettings(t *testing.T) {
	if err := Validate(Default()); err != nil {
		t.Fatalf("Validate(Default()) error = %v, want nil", err)
	}
	cases := []struct {
		name   string
		mutate func(*Settings)
	}{
		{"schema version 2", func(s *Settings) { s.SchemaVersion = 2 }},
		{"schema version 0", func(s *Settings) { s.SchemaVersion = 0 }},
		{"chunkSeconds 14", func(s *Settings) { s.ChunkSeconds = 14 }},
		{"chunkSeconds 61", func(s *Settings) { s.ChunkSeconds = 61 }},
		{"empty idea hotkey", func(s *Settings) { s.Hotkeys.Idea = "" }},
		{"empty toggleMeeting hotkey", func(s *Settings) { s.Hotkeys.ToggleMeeting = "" }},
		{"empty marker hotkey", func(s *Settings) { s.Hotkeys.Marker = "" }},
		{"duplicate idea/toggleMeeting", func(s *Settings) { s.Hotkeys.ToggleMeeting = s.Hotkeys.Idea }},
		{"duplicate toggleMeeting/marker", func(s *Settings) { s.Hotkeys.Marker = s.Hotkeys.ToggleMeeting }},
		{"duplicate idea/marker", func(s *Settings) { s.Hotkeys.Marker = s.Hotkeys.Idea }},
		{"ftp URL", func(s *Settings) { s.DSHLibraryURL = "ftp://example.com/x" }},
		{"URL without scheme", func(s *Settings) { s.DSHLibraryURL = "example.com/x" }},
		{"URL without host", func(s *Settings) { s.DSHLibraryURL = "http://" }},
		{"schema-relative URL", func(s *Settings) { s.DSHLibraryURL = "//example.com/x" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := Default()
			tc.mutate(&s)
			if err := Validate(s); err == nil {
				t.Fatalf("Validate(%+v) error = nil, want non-nil", s)
			}
		})
	}
}

func TestValidateAcceptsBoundaries(t *testing.T) {
	valid := []func(*Settings){
		func(s *Settings) {},
		func(s *Settings) { s.ChunkSeconds = 15 },
		func(s *Settings) { s.ChunkSeconds = 60 },
		func(s *Settings) { s.DSHLibraryURL = "http://127.0.0.1:62422/shengji" },
		func(s *Settings) { s.DSHLibraryURL = "https://example.com/library?x=1" },
	}
	for i, mutate := range valid {
		s := Default()
		mutate(&s)
		if err := Validate(s); err != nil {
			t.Errorf("valid case %d rejected: %v", i, err)
		}
	}
}

func TestSaveRejectsInvalidSettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	s := Default()
	s.ChunkSeconds = 5
	if err := Save(path, s); err == nil {
		t.Fatal("Save(invalid) error = nil, want error")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("invalid Save created a file: stat err = %v", err)
	}
}

func TestDefaultPath(t *testing.T) {
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Fatalf("os.UserConfigDir: %v", err)
	}
	got, err := DefaultPath()
	if err != nil {
		t.Fatalf("DefaultPath() error = %v", err)
	}
	want := filepath.Join(dir, "Shengji", "Recorder", "settings.json")
	if got != want {
		t.Errorf("DefaultPath() = %q, want %q", got, want)
	}
	if !strings.HasSuffix(filepath.ToSlash(got), "Shengji/Recorder/settings.json") {
		t.Errorf("DefaultPath() = %q, want suffix Shengji/Recorder/settings.json", got)
	}
	if strings.Contains(got, ".state") {
		t.Errorf("DefaultPath() = %q, must not point into the shared vault .state", got)
	}
}
