// Package history builds the recorder's read-only history view over the
// shared vault and provides seamless playback across chunked WAV recordings.
package history

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"

	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

// Source identifies where a history row came from.
type Source string

const (
	SourceSession Source = "session"
	SourceInbox   Source = "inbox"
	SourceLibrary Source = "library"
)

// Status is the recorder-facing state of a history row.
type Status string

const (
	StatusRecording  Status = "recording"
	StatusPaused     Status = "paused"
	StatusPending    Status = "pending"
	StatusProcessing Status = "processing"
	StatusReady      Status = "ready"
	StatusIssue      Status = "issue"
)

// Row is one entry of the recorder's recent history.
type Row struct {
	ID         string
	Title      string
	Kind       vault.Kind
	InputType  vault.InputType
	CreatedAt  time.Time
	DurationMs int64
	Status     Status
	Source     Source
	Recovered  bool
}

// A duplicate id is shown from its most advanced source: a session that has
// not moved yet is superseded by its inbox entry, which is in turn superseded
// by the library copy.
const (
	prioritySession = iota
	priorityInbox
	priorityLibrary
)

type listedRow struct {
	row      Row
	priority int
}

func addListedRow(byID map[string]listedRow, row Row, priority int) {
	if existing, ok := byID[row.ID]; ok && existing.priority >= priority {
		return
	}
	byID[row.ID] = listedRow{row: row, priority: priority}
}

// List reads sessions, inbox and library entries and returns them newest
// first (CreatedAt descending, then ID descending). It is read-only: missing
// directories are treated as empty and malformed entries are skipped. Library
// entries whose source manifest is missing or unreadable are skipped; a
// library entry whose library.json is missing is still listed as pending, and
// an unreadable or unsupported library.json is listed as an issue.
func List(root string) ([]Row, error) {
	byID := make(map[string]listedRow)
	if err := listSessions(root, byID); err != nil {
		return nil, err
	}
	if err := listInbox(root, byID); err != nil {
		return nil, err
	}
	if err := listLibrary(root, byID); err != nil {
		return nil, err
	}
	rows := make([]Row, 0, len(byID))
	for _, entry := range byID {
		rows = append(rows, entry.row)
	}
	sort.Slice(rows, func(i, j int) bool {
		if !rows[i].CreatedAt.Equal(rows[j].CreatedAt) {
			return rows[i].CreatedAt.After(rows[j].CreatedAt)
		}
		return rows[i].ID > rows[j].ID
	})
	return rows, nil
}

func listSessions(root string, byID map[string]listedRow) error {
	names, err := session.List(root)
	if err != nil {
		return err
	}
	for _, dirName := range names {
		f, err := session.Load(root, dirName)
		if err != nil {
			continue
		}
		createdAt, err := vault.ParseTimestamp(f.CreatedAt)
		if err != nil {
			continue
		}
		addListedRow(byID, Row{
			ID:         f.ID,
			Title:      DefaultTitle(f.KindIntent, f.InputType, createdAt, time.Local),
			Kind:       f.KindIntent,
			InputType:  f.InputType,
			CreatedAt:  createdAt,
			DurationMs: f.ElapsedMs,
			Status:     sessionStatus(f.State),
			Source:     SourceSession,
			Recovered:  f.Recovered,
		}, prioritySession)
	}
	return nil
}

func sessionStatus(state session.State) Status {
	switch state {
	case session.StateRecording:
		return StatusRecording
	case session.StatePaused:
		return StatusPaused
	case session.StateFinalizing, session.StateRecovered:
		return StatusPending
	default:
		return StatusIssue
	}
}

func listInbox(root string, byID map[string]listedRow) error {
	inboxDir := vault.InboxDir(root)
	entries, err := os.ReadDir(inboxDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("history: read inbox dir: %w", err)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		m, err := readManifest(filepath.Join(inboxDir, entry.Name(), "manifest.json"))
		if err != nil {
			continue
		}
		createdAt, err := vault.ParseTimestamp(m.CreatedAt)
		if err != nil {
			continue
		}
		id := m.ID
		if id == "" {
			id = entry.Name()
		}
		addListedRow(byID, Row{
			ID:         id,
			Title:      DefaultTitle(m.KindIntent, m.InputType, createdAt, time.Local),
			Kind:       m.KindIntent,
			InputType:  m.InputType,
			CreatedAt:  createdAt,
			DurationMs: manifestDurationMs(m),
			Status:     StatusPending,
			Source:     SourceInbox,
			Recovered:  m.Recovered,
		}, priorityInbox)
	}
	return nil
}

func listLibrary(root string, byID map[string]listedRow) error {
	libraryDir := vault.LibraryDir(root)
	entries, err := os.ReadDir(libraryDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("history: read library dir: %w", err)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(libraryDir, entry.Name())
		// The source manifest is the immutable input fact. Without it there is
		// no entry to show, even if a library.json happens to exist.
		m, err := readManifest(filepath.Join(dir, "source", "manifest.json"))
		if err != nil {
			continue
		}
		createdAt, err := vault.ParseTimestamp(m.CreatedAt)
		if err != nil {
			continue
		}
		id := m.ID
		if id == "" {
			id = entry.Name()
		}

		// Only the read-only summary projection is used: title, state and the
		// schema version checked by ReadLibrarySummary. Nothing else from
		// library.json may influence the row.
		status := StatusPending
		title := ""
		summary, summaryErr := vault.ReadLibrarySummary(filepath.Join(dir, "library.json"))
		switch {
		case summaryErr == nil:
			status = libraryStatus(summary.Processing.State)
			title = summary.Title
		case errors.Is(summaryErr, os.ErrNotExist):
			status = StatusPending
		default:
			status = StatusIssue
		}
		if title == "" {
			title = DefaultTitle(m.KindIntent, m.InputType, createdAt, time.Local)
		}
		addListedRow(byID, Row{
			ID:         id,
			Title:      title,
			Kind:       m.KindIntent,
			InputType:  m.InputType,
			CreatedAt:  createdAt,
			DurationMs: manifestDurationMs(m),
			Status:     status,
			Source:     SourceLibrary,
			Recovered:  m.Recovered,
		}, priorityLibrary)
	}
	return nil
}

func libraryStatus(state string) Status {
	switch state {
	case "queued":
		return StatusPending
	case "transcribing", "transcribed", "analyzing":
		return StatusProcessing
	case "ready":
		return StatusReady
	case "needs_setup", "failed":
		return StatusIssue
	default:
		return StatusIssue
	}
}

func readManifest(path string) (vault.Manifest, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return vault.Manifest{}, fmt.Errorf("history: read manifest %s: %w", path, err)
	}
	var m vault.Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return vault.Manifest{}, fmt.Errorf("history: decode manifest %s: %w", path, err)
	}
	if m.SchemaVersion != vault.SchemaVersion {
		if m.SchemaVersion > vault.SchemaVersion {
			return vault.Manifest{}, fmt.Errorf("history: manifest %s: schemaVersion %d: %w", path, m.SchemaVersion, vault.ErrUnsupportedSchema)
		}
		return vault.Manifest{}, fmt.Errorf("history: manifest %s: schemaVersion %d, want %d", path, m.SchemaVersion, vault.SchemaVersion)
	}
	return m, nil
}

func manifestDurationMs(m vault.Manifest) int64 {
	if m.Audio == nil {
		return 0
	}
	return m.Audio.TotalDurationMs
}

// StatusLabel returns the Chinese display label for a status.
func StatusLabel(s Status) string {
	switch s {
	case StatusRecording:
		return "录音中"
	case StatusPaused:
		return "已暂停"
	case StatusPending:
		return "待整理"
	case StatusProcessing:
		return "整理中"
	case StatusReady:
		return "已整理"
	case StatusIssue:
		return "有问题"
	default:
		return string(s)
	}
}

// DefaultTitle builds the local fallback title for a row, formatted in loc.
func DefaultTitle(kind vault.Kind, input vault.InputType, at time.Time, loc *time.Location) string {
	if loc == nil {
		loc = time.Local
	}
	var prefix string
	switch kind {
	case vault.KindMeeting:
		if input == vault.InputText {
			prefix = "会议便签"
		} else {
			prefix = "会议录音"
		}
	case vault.KindIdea:
		if input == vault.InputText {
			prefix = "灵感便签"
		} else {
			prefix = "灵感"
		}
	default:
		if input == vault.InputText {
			prefix = "便签"
		} else {
			prefix = "录音"
		}
	}
	return prefix + " · " + at.In(loc).Format("1月2日 15:04")
}
