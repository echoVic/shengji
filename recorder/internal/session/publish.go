package session

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"shengji/recorder/internal/vault"
)

// Publish finalizes an audio session: it writes the validated manifest into the
// session directory, removes session.json and atomically renames the session
// directory into inbox/<id>. It never overwrites an existing inbox entry.
func Publish(root string, f *File, endedAt time.Time) (vault.Manifest, error) {
	if f == nil {
		return vault.Manifest{}, fmt.Errorf("session: publish nil session file")
	}
	inboxDir := filepath.Join(vault.InboxDir(root), f.ID)
	exists, err := pathExists(inboxDir)
	if err != nil {
		return vault.Manifest{}, err
	}
	if exists {
		return vault.Manifest{}, fmt.Errorf("session: inbox entry %s already exists", inboxDir)
	}
	if len(f.Chunks) == 0 {
		return vault.Manifest{}, fmt.Errorf("session: cannot publish %s without audio chunks", f.ID)
	}

	var total int64
	for _, chunk := range f.Chunks {
		total += chunk.DurationMs
	}
	ended := vault.FormatTimestamp(endedAt)
	markers := f.Markers
	if markers == nil {
		markers = []vault.Marker{}
	}
	m := vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            f.ID,
		KindIntent:    f.KindIntent,
		InputType:     f.InputType,
		CreatedAt:     f.CreatedAt,
		EndedAt:       &ended,
		Text:          f.Text,
		Recovered:     f.Recovered,
		Audio: &vault.AudioInfo{
			Codec:           vault.CodecPCM16LE,
			SampleRateHz:    vault.SampleRateHz,
			Channels:        vault.Channels,
			TotalDurationMs: total,
			Chunks:          f.Chunks,
		},
		Markers: markers,
		Capture: &vault.Capture{DeviceName: f.DeviceName},
	}
	if err := vault.ValidateManifest(&m); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: invalid audio manifest for %s: %w", f.ID, err)
	}

	sessionDir := Dir(root, f.ID)
	if err := vault.WriteJSONAtomic(filepath.Join(sessionDir, manifestFileName), &m); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: write manifest for %s: %w", f.ID, err)
	}
	if err := os.Remove(filepath.Join(sessionDir, sessionFileName)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return vault.Manifest{}, fmt.Errorf("session: remove session.json for %s: %w", f.ID, err)
	}
	if err := os.MkdirAll(vault.InboxDir(root), 0o700); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: create inbox dir: %w", err)
	}
	if err := os.Rename(sessionDir, inboxDir); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: move %s into inbox: %w", sessionDir, err)
	}
	if err := vault.SyncDir(vault.SessionsDir(root)); err != nil {
		return m, fmt.Errorf("session: sync sessions dir after publish: %w", err)
	}
	if err := vault.SyncDir(vault.InboxDir(root)); err != nil {
		return m, fmt.Errorf("session: sync inbox dir after publish: %w", err)
	}
	return m, nil
}

// PublishText atomically publishes a text note as an idea manifest. It stages
// the manifest under .tmp/<id> and renames that directory into inbox/<id>.
func PublishText(root string, now time.Time, rand io.Reader, text string) (vault.Manifest, error) {
	if strings.TrimSpace(text) == "" {
		return vault.Manifest{}, fmt.Errorf("session: text note is blank")
	}
	id, err := vault.NewID(now, rand)
	if err != nil {
		return vault.Manifest{}, fmt.Errorf("session: create text note id: %w", err)
	}
	inboxDir := filepath.Join(vault.InboxDir(root), id)
	exists, err := pathExists(inboxDir)
	if err != nil {
		return vault.Manifest{}, err
	}
	if exists {
		return vault.Manifest{}, fmt.Errorf("session: inbox entry %s already exists", inboxDir)
	}

	m := vault.Manifest{
		SchemaVersion: vault.SchemaVersion,
		ID:            id,
		KindIntent:    vault.KindIdea,
		InputType:     vault.InputText,
		CreatedAt:     vault.FormatTimestamp(now),
		EndedAt:       nil,
		Text:          text,
		Recovered:     false,
		Audio:         nil,
		Markers:       []vault.Marker{},
		Capture:       nil,
	}
	if err := vault.ValidateManifest(&m); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: invalid text manifest for %s: %w", id, err)
	}

	tmpDir := filepath.Join(vault.TmpDir(root), id)
	committed := false
	defer func() {
		if !committed {
			_ = os.RemoveAll(tmpDir)
		}
	}()
	if err := os.RemoveAll(tmpDir); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: clear temp dir %s: %w", tmpDir, err)
	}
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: create temp dir %s: %w", tmpDir, err)
	}
	if err := os.Chmod(tmpDir, 0o700); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: chmod temp dir %s: %w", tmpDir, err)
	}
	if err := vault.WriteJSONAtomic(filepath.Join(tmpDir, manifestFileName), &m); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: write text manifest for %s: %w", id, err)
	}
	if err := os.MkdirAll(vault.InboxDir(root), 0o700); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: create inbox dir: %w", err)
	}
	if err := os.Rename(tmpDir, inboxDir); err != nil {
		return vault.Manifest{}, fmt.Errorf("session: move text note %s into inbox: %w", id, err)
	}
	committed = true
	if err := vault.SyncDir(vault.InboxDir(root)); err != nil {
		return m, fmt.Errorf("session: sync inbox dir after text publish: %w", err)
	}
	if err := vault.SyncDir(vault.TmpDir(root)); err != nil {
		return m, fmt.Errorf("session: sync tmp dir after text publish: %w", err)
	}
	return m, nil
}
