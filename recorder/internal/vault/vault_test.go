package vault

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNewID(t *testing.T) {
	now := time.Date(2026, 12, 15, 9, 5, 12, 0, time.UTC)
	id, err := NewID(now, bytes.NewReader([]byte{0xa1, 0xb2, 0xc3, 0xd4}))
	if err != nil {
		t.Fatalf("NewID: %v", err)
	}
	if want := "r-1797325512000-a1b2c3d4"; id != want {
		t.Fatalf("NewID = %q, want %q", id, want)
	}
	if strings.ToLower(id) != id {
		t.Errorf("NewID = %q, want all lowercase", id)
	}

	// The timestamp component must be the UTC instant regardless of the zone.
	local := now.In(time.FixedZone("UTC+8", 8*60*60))
	idLocal, err := NewID(local, bytes.NewReader([]byte{0xa1, 0xb2, 0xc3, 0xd4}))
	if err != nil {
		t.Fatalf("NewID with non-UTC time: %v", err)
	}
	if idLocal != id {
		t.Errorf("NewID with non-UTC time = %q, want %q", idLocal, id)
	}

	if _, err := NewID(now, bytes.NewReader([]byte{0x01, 0x02, 0x03})); err == nil {
		t.Error("NewID with 3-byte reader: want error, got nil")
	}
	if _, err := NewID(now, bytes.NewReader(nil)); err == nil {
		t.Error("NewID with empty reader: want error, got nil")
	}
}

func TestTimestamp(t *testing.T) {
	ts := time.Date(2026, 12, 15, 9, 5, 12, 0, time.UTC)
	if got, want := FormatTimestamp(ts), "2026-12-15T09:05:12.000Z"; got != want {
		t.Fatalf("FormatTimestamp = %q, want %q", got, want)
	}
	parsed, err := ParseTimestamp("2026-12-15T09:05:12.000Z")
	if err != nil {
		t.Fatalf("ParseTimestamp: %v", err)
	}
	if !parsed.Equal(ts) {
		t.Errorf("ParseTimestamp = %v, want %v", parsed, ts)
	}

	withMillis := time.Date(2026, 12, 15, 9, 5, 12, 345*int(time.Millisecond), time.UTC)
	parsedMillis, err := ParseTimestamp(FormatTimestamp(withMillis))
	if err != nil {
		t.Fatalf("ParseTimestamp round trip: %v", err)
	}
	if !parsedMillis.Equal(withMillis) {
		t.Errorf("round trip = %v, want %v", parsedMillis, withMillis)
	}

	for _, bad := range []string{
		"2026-12-15T09:05:12.000+08:00",
		"2026-12-15T09:05:12Z",
		"2026-12-15 09:05:12.000Z",
	} {
		if _, err := ParseTimestamp(bad); err == nil {
			t.Errorf("ParseTimestamp(%q): want error, got nil", bad)
		}
	}
}

func TestEnsureLayout(t *testing.T) {
	root := filepath.Join(t.TempDir(), "vault")
	if err := EnsureLayout(root); err != nil {
		t.Fatalf("EnsureLayout: %v", err)
	}

	dirs := []struct {
		name string
		path func(string) string
	}{
		{"sessions", SessionsDir},
		{"inbox", InboxDir},
		{"library", LibraryDir},
		{"index", IndexDir},
		{".state", StateDir},
		{".tmp", TmpDir},
		{".trash", TrashDir},
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != len(dirs) {
		t.Fatalf("top-level entries = %d, want %d", len(entries), len(dirs))
	}
	for _, d := range dirs {
		if got, want := d.path(root), filepath.Join(root, d.name); got != want {
			t.Errorf("%s helper = %q, want %q", d.name, got, want)
		}
		info, err := os.Stat(filepath.Join(root, d.name))
		if err != nil {
			t.Fatalf("stat %s: %v", d.name, err)
		}
		if !info.IsDir() {
			t.Errorf("%s: want directory", d.name)
		}
		if perm := info.Mode().Perm(); perm != 0o700 {
			t.Errorf("%s mode = %o, want 700", d.name, perm)
		}
	}
	for _, e := range entries {
		if !e.IsDir() {
			t.Errorf("EnsureLayout created non-directory %q", e.Name())
		}
	}

	if err := EnsureLayout(root); err != nil {
		t.Fatalf("EnsureLayout second call: %v", err)
	}
	again, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("ReadDir after second EnsureLayout: %v", err)
	}
	if len(again) != len(dirs) {
		t.Errorf("top-level entries after second call = %d, want %d", len(again), len(dirs))
	}
}

func TestEnsureLayoutDefaultRoot(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	got, err := DefaultRoot()
	if err != nil {
		t.Fatalf("DefaultRoot: %v", err)
	}
	want := filepath.Join(home, "Library", "Application Support", "Shengji", "Vault")
	if got != want {
		t.Errorf("DefaultRoot = %q, want %q", got, want)
	}
}

func TestWriteFileAtomic(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "note.json")
	if err := WriteFileAtomic(path, []byte("hello vault")); err != nil {
		t.Fatalf("WriteFileAtomic: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if string(raw) != "hello vault" {
		t.Errorf("content = %q, want %q", raw, "hello vault")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("mode = %o, want 600", perm)
	}
	assertOnlyFile(t, dir, "note.json")

	// Overwriting an existing file replaces its contents and enforces mode 0600.
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	if err := WriteFileAtomic(path, []byte("overwritten")); err != nil {
		t.Fatalf("WriteFileAtomic overwrite: %v", err)
	}
	raw, err = os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile after overwrite: %v", err)
	}
	if string(raw) != "overwritten" {
		t.Errorf("content after overwrite = %q, want %q", raw, "overwritten")
	}
	info, err = os.Stat(path)
	if err != nil {
		t.Fatalf("Stat after overwrite: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("mode after overwrite = %o, want 600", perm)
	}
	assertOnlyFile(t, dir, "note.json")

	missing := filepath.Join(t.TempDir(), "missing", "note.json")
	if err := WriteFileAtomic(missing, []byte("x")); err == nil {
		t.Error("WriteFileAtomic into missing directory: want error, got nil")
	}
}

func TestWriteFileAtomicJSON(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "out.json")
	v := map[string]any{"name": "shengji", "count": 3}
	if err := WriteJSONAtomic(path, v); err != nil {
		t.Fatalf("WriteJSONAtomic: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if !json.Valid(raw) {
		t.Fatalf("WriteJSONAtomic wrote invalid JSON: %q", raw)
	}
	if !bytes.HasSuffix(raw, []byte("\n")) {
		t.Errorf("WriteJSONAtomic output does not end in newline: %q", raw)
	}
	var back map[string]any
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if back["name"] != "shengji" || back["count"] != float64(3) {
		t.Errorf("round trip = %#v, want name=shengji count=3", back)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("mode = %o, want 600", perm)
	}
	assertOnlyFile(t, dir, "out.json")

	if err := WriteJSONAtomic(path, struct{ Bad chan int }{Bad: make(chan int)}); err == nil {
		t.Error("WriteJSONAtomic with unmarshalable value: want error, got nil")
	}
	if got, err := os.ReadFile(path); err != nil || !json.Valid(got) {
		t.Errorf("failed WriteJSONAtomic must not corrupt existing file: err=%v raw=%q", err, got)
	}
}

func TestSyncDir(t *testing.T) {
	if err := SyncDir(t.TempDir()); err != nil {
		t.Fatalf("SyncDir: %v", err)
	}
	if err := SyncDir(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("SyncDir on missing directory: want error, got nil")
	}
}

func assertOnlyFile(t *testing.T, dir, name string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != name {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Errorf("directory entries = %v, want only %q (no temp leftovers)", names, name)
	}
}
