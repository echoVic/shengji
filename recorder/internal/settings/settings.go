package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"shengji/recorder/internal/vault"
)

// SchemaVersion is the local recorder settings schema version.
const SchemaVersion = 1

const (
	minChunkSeconds = 15
	maxChunkSeconds = 60
)

// Hotkeys holds the three recorder global accelerator strings.
type Hotkeys struct {
	Idea          string `json:"idea"`
	ToggleMeeting string `json:"toggleMeeting"`
	Marker        string `json:"marker"`
}

// Settings is the recorder's local settings document, stored separately from
// the shared vault .state/settings.json.
type Settings struct {
	SchemaVersion int     `json:"schemaVersion"`
	DeviceID      string  `json:"deviceId"`
	DeviceName    string  `json:"deviceName"`
	Hotkeys       Hotkeys `json:"hotkeys"`
	OpenAtLogin   bool    `json:"openAtLogin"`
	ChunkSeconds  int     `json:"chunkSeconds"`
	DSHLibraryURL string  `json:"dshLibraryUrl"`
}

// Default returns the recorder settings defaults.
func Default() Settings {
	return Settings{
		SchemaVersion: SchemaVersion,
		Hotkeys: Hotkeys{
			Idea:          "CmdOrCtrl+Alt+Shift+I",
			ToggleMeeting: "CmdOrCtrl+Alt+Shift+M",
			Marker:        "CmdOrCtrl+Alt+Shift+K",
		},
		ChunkSeconds: 30,
	}
}

// DefaultPath returns the per-user local settings path. It deliberately lives
// at ~/Library/Application Support (or the platform config root) rather than in
// the shared vault .state directory.
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("settings: user config dir: %w", err)
	}
	return filepath.Join(dir, "Shengji", "Recorder", "settings.json"), nil
}

// Load reads settings from path. A missing file yields Default() with a nil
// error. Fields absent from the file retain their defaults.
func Load(path string) (Settings, error) {
	s := Default()
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return s, fmt.Errorf("settings: read %s: %w", path, err)
	}
	if err := json.Unmarshal(raw, &s); err != nil {
		return Default(), fmt.Errorf("settings: parse %s: %w", path, err)
	}
	if err := Validate(s); err != nil {
		return Default(), fmt.Errorf("settings: %s: %w", path, err)
	}
	return s, nil
}

// Save validates s and atomically writes it to path with 0600 permissions,
// creating the parent directory with 0700 permissions when needed.
func Save(path string, s Settings) error {
	if err := Validate(s); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return fmt.Errorf("settings: marshal: %w", err)
	}
	raw = append(raw, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("settings: create directory for %s: %w", path, err)
	}
	if err := vault.WriteFileAtomic(path, raw); err != nil {
		return fmt.Errorf("settings: save %s: %w", path, err)
	}
	return nil
}

// Validate checks a settings document against the recorder v1 contract.
func Validate(s Settings) error {
	if s.SchemaVersion > SchemaVersion {
		return fmt.Errorf("settings: schemaVersion %d: %w", s.SchemaVersion, vault.ErrUnsupportedSchema)
	}
	if s.SchemaVersion != SchemaVersion {
		return fmt.Errorf("settings: schemaVersion %d, want %d", s.SchemaVersion, SchemaVersion)
	}
	if s.ChunkSeconds < minChunkSeconds || s.ChunkSeconds > maxChunkSeconds {
		return fmt.Errorf("settings: chunkSeconds %d, want %d..%d", s.ChunkSeconds, minChunkSeconds, maxChunkSeconds)
	}
	hotkeys := []struct {
		name  string
		value string
	}{
		{"idea", s.Hotkeys.Idea},
		{"toggleMeeting", s.Hotkeys.ToggleMeeting},
		{"marker", s.Hotkeys.Marker},
	}
	seen := make(map[string]string, len(hotkeys))
	for _, hk := range hotkeys {
		key := strings.ToLower(strings.TrimSpace(hk.value))
		if key == "" {
			return fmt.Errorf("settings: hotkeys.%s is empty", hk.name)
		}
		if first, ok := seen[key]; ok {
			return fmt.Errorf("settings: hotkeys.%s duplicates hotkeys.%s (%q)", hk.name, first, hk.value)
		}
		seen[key] = hk.name
	}
	if s.DSHLibraryURL != "" {
		if strings.TrimSpace(s.DSHLibraryURL) == "" {
			return fmt.Errorf("settings: dshLibraryUrl is blank")
		}
		u, err := url.Parse(s.DSHLibraryURL)
		if err != nil {
			return fmt.Errorf("settings: dshLibraryUrl %q: %w", s.DSHLibraryURL, err)
		}
		scheme := strings.ToLower(u.Scheme)
		if (scheme != "http" && scheme != "https") || u.Host == "" {
			return fmt.Errorf("settings: dshLibraryUrl %q must be an http(s) URL", s.DSHLibraryURL)
		}
	}
	return nil
}
