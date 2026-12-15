package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"

	"shengji/recorder/internal/vault"
)

const maxIDAttempts = 4 // initial draw plus at most three redraws

func normalizeFile(f *File) {
	if f.Chunks == nil {
		f.Chunks = []vault.Chunk{}
	}
	if f.Markers == nil {
		f.Markers = []vault.Marker{}
	}
}

func pathExists(path string) (bool, error) {
	_, err := os.Stat(path)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, fmt.Errorf("session: stat %s: %w", path, err)
}

// Load reads sessions/<id>/session.json and checks its schema version and id.
func Load(root, id string) (*File, error) {
	path := filepath.Join(Dir(root, id), sessionFileName)
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("session: read %s: %w", path, err)
	}
	var f File
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("session: decode %s: %w", path, err)
	}
	if f.SchemaVersion != vault.SchemaVersion {
		return nil, fmt.Errorf("session: %s: schemaVersion %d, want %d", path, f.SchemaVersion, vault.SchemaVersion)
	}
	if f.ID != id {
		return nil, fmt.Errorf("session: %s: id %q does not match directory %q", path, f.ID, id)
	}
	normalizeFile(&f)
	return &f, nil
}

// Save atomically writes sessions/<f.ID>/session.json.
func Save(root string, f *File) error {
	if f == nil {
		return fmt.Errorf("session: save nil session file")
	}
	normalizeFile(f)
	path := filepath.Join(Dir(root, f.ID), sessionFileName)
	if err := vault.WriteJSONAtomic(path, f); err != nil {
		return fmt.Errorf("session: save %s: %w", path, err)
	}
	return nil
}

// List returns the sorted session directory names. A missing sessions
// directory is treated as empty.
func List(root string) ([]string, error) {
	entries, err := os.ReadDir(vault.SessionsDir(root))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []string{}, nil
		}
		return nil, fmt.Errorf("session: list sessions: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

// CreateAudio allocates a fresh recording id, creates sessions/<id>/audio and
// writes the initial recording session.json.
func CreateAudio(root string, now time.Time, rand io.Reader, kind vault.Kind, deviceID, deviceName string) (*File, error) {
	var id string
	for attempt := 0; attempt < maxIDAttempts; attempt++ {
		next, err := vault.NewID(now, rand)
		if err != nil {
			return nil, fmt.Errorf("session: create recording id: %w", err)
		}
		sessionExists, err := pathExists(filepath.Join(vault.SessionsDir(root), next))
		if err != nil {
			return nil, err
		}
		if sessionExists {
			continue
		}
		inboxExists, err := pathExists(filepath.Join(vault.InboxDir(root), next))
		if err != nil {
			return nil, err
		}
		if inboxExists {
			continue
		}
		id = next
		break
	}
	if id == "" {
		return nil, fmt.Errorf("session: could not allocate a unique recording id after %d attempts", maxIDAttempts)
	}

	sessionDir := Dir(root, id)
	audioDir := AudioDir(root, id)
	if err := os.MkdirAll(audioDir, 0o700); err != nil {
		return nil, fmt.Errorf("session: create audio dir %s: %w", audioDir, err)
	}
	if err := os.Chmod(sessionDir, 0o700); err != nil {
		return nil, fmt.Errorf("session: chmod %s: %w", sessionDir, err)
	}
	if err := os.Chmod(audioDir, 0o700); err != nil {
		return nil, fmt.Errorf("session: chmod %s: %w", audioDir, err)
	}

	f := &File{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    kind,
		InputType:     vault.InputAudio,
		CreatedAt:     vault.FormatTimestamp(now),
		State:         StateRecording,
		Text:          "",
		Recovered:     false,
		DeviceID:      deviceID,
		DeviceName:    deviceName,
		ElapsedMs:     0,
		Active:        &ActiveChunk{Index: 1, StartMs: 0},
		Chunks:        []vault.Chunk{},
		Markers:       []vault.Marker{},
	}
	if err := Save(root, f); err != nil {
		_ = os.RemoveAll(sessionDir)
		return nil, err
	}
	return f, nil
}
