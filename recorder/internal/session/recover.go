package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"time"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/vault"
)

// RecoveryReport describes what RecoverAll did for one session directory.
type RecoveryReport struct {
	ID             string
	Published      bool
	DroppedMarkers int
	Err            error
}

var (
	sealedChunkPattern = regexp.MustCompile(`^[0-9]{6}\.wav$`)
	tempChunkPattern   = regexp.MustCompile(`^\.([0-9]{6})\.wav\.tmp$`)
)

// RecoverAll scans vault/sessions in ascending name order and turns every
// crash-interrupted session into a manifest in the inbox, using only the
// chunk files found on disk. Per-session failures are reported in the returned
// reports and never abort processing of the remaining sessions.
func RecoverAll(root string, now time.Time) ([]RecoveryReport, error) {
	entries, err := os.ReadDir(vault.SessionsDir(root))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []RecoveryReport{}, nil
		}
		return nil, fmt.Errorf("session: read sessions dir: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	reports := make([]RecoveryReport, 0, len(names))
	for _, name := range names {
		reports = append(reports, recoverSession(root, name, now))
	}
	return reports, nil
}

func recoverSession(root, id string, now time.Time) RecoveryReport {
	report := RecoveryReport{ID: id}
	sessionDir := Dir(root, id)
	manifestPath := filepath.Join(sessionDir, manifestFileName)
	inboxDir := filepath.Join(vault.InboxDir(root), id)

	if _, err := os.Stat(manifestPath); err == nil {
		return recoverFinalizedManifest(root, id, sessionDir, manifestPath, inboxDir, now)
	} else if !errors.Is(err, os.ErrNotExist) {
		report.Err = fmt.Errorf("session: stat %s: %w", manifestPath, err)
		return report
	}

	f, err := Load(root, id)
	if err != nil {
		report.Err = err
		return report
	}
	switch f.State {
	case StateRecording, StatePaused, StateFinalizing, StateRecovered:
	default:
		report.Err = fmt.Errorf("session: %s: invalid state %q", id, f.State)
		return report
	}

	audioDir := AudioDir(root, id)
	entries, err := os.ReadDir(audioDir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		report.Err = fmt.Errorf("session: read audio dir %s: %w", audioDir, err)
		return report
	}
	sealedNames := make([]string, 0, len(entries))
	temps := make(map[int]string)
	for _, entry := range entries {
		name := entry.Name()
		if sealedChunkPattern.MatchString(name) {
			sealedNames = append(sealedNames, name)
			continue
		}
		if match := tempChunkPattern.FindStringSubmatch(name); match != nil {
			idx, err := strconv.Atoi(match[1])
			if err != nil {
				continue
			}
			temps[idx] = filepath.Join(audioDir, name)
		}
	}
	sort.Strings(sealedNames)

	chunks := make([]vault.Chunk, 0, len(sealedNames))
	var total int64
	for i, name := range sealedNames {
		want := i + 1
		got, err := strconv.Atoi(name[:6])
		if err != nil || got != want {
			report.Err = fmt.Errorf("session: %s: chunk %s is out of sequence, want index %d", id, name, want)
			return report
		}
		path := filepath.Join(audioDir, name)
		dataBytes, err := audio.InspectWAV(path)
		if err != nil {
			report.Err = fmt.Errorf("session: %s: %w", id, err)
			return report
		}
		if dataBytes%audio.BytesPerMs != 0 {
			report.Err = fmt.Errorf("session: %s: chunk %s data length %d is not a multiple of %d", id, name, dataBytes, audio.BytesPerMs)
			return report
		}
		duration := dataBytes / audio.BytesPerMs
		chunks = append(chunks, vault.Chunk{
			Index:      got,
			File:       "audio/" + name,
			StartMs:    total,
			DurationMs: duration,
			Bytes:      dataBytes + audio.WAVHeaderSize,
		})
		total += duration
	}

	audioChanged := false
	for {
		next := len(chunks) + 1
		tmpPath, ok := temps[next]
		if !ok {
			break
		}
		dataBytes, err := audio.RepairTempWAV(tmpPath)
		if err != nil {
			if !errors.Is(err, audio.ErrBadWAV) {
				report.Err = fmt.Errorf("session: %s: repair temp chunk %06d: %w", id, next, err)
				return report
			}
			// The temp was created but its 44-byte placeholder header was
			// never written (crash inside openActive): it is unrepairable,
			// so discard it and keep the already sealed chunks recoverable.
			delete(temps, next)
			if err := os.Remove(tmpPath); err != nil && !errors.Is(err, os.ErrNotExist) {
				report.Err = fmt.Errorf("session: %s: remove unrepairable temp chunk %06d: %w", id, next, err)
				return report
			}
			audioChanged = true
			continue
		}
		delete(temps, next)
		if dataBytes == 0 {
			if err := os.Remove(tmpPath); err != nil && !errors.Is(err, os.ErrNotExist) {
				report.Err = fmt.Errorf("session: %s: remove empty temp chunk: %w", id, err)
				return report
			}
			audioChanged = true
			continue
		}
		finalName := fmt.Sprintf("%06d.wav", next)
		finalPath := filepath.Join(audioDir, finalName)
		if err := os.Rename(tmpPath, finalPath); err != nil {
			report.Err = fmt.Errorf("session: %s: seal repaired chunk %06d: %w", id, next, err)
			return report
		}
		audioChanged = true
		duration := dataBytes / audio.BytesPerMs
		chunks = append(chunks, vault.Chunk{
			Index:      next,
			File:       "audio/" + finalName,
			StartMs:    total,
			DurationMs: duration,
			Bytes:      dataBytes + audio.WAVHeaderSize,
		})
		total += duration
	}
	for idx, tmpPath := range temps {
		if err := os.Remove(tmpPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			report.Err = fmt.Errorf("session: %s: remove stray temp chunk: %w", id, err)
			return report
		}
		delete(temps, idx)
		audioChanged = true
	}
	if audioChanged {
		if err := vault.SyncDir(audioDir); err != nil {
			report.Err = fmt.Errorf("session: %s: %w", id, err)
			return report
		}
	}

	if len(chunks) == 0 {
		if err := os.RemoveAll(sessionDir); err != nil {
			report.Err = fmt.Errorf("session: remove empty session %s: %w", id, err)
			return report
		}
		return report
	}

	kept := make([]vault.Marker, 0, len(f.Markers))
	for _, marker := range f.Markers {
		if marker.AtMs < 0 || marker.AtMs > total {
			report.DroppedMarkers++
			continue
		}
		kept = append(kept, marker)
	}
	f.Chunks = chunks
	f.ElapsedMs = total
	f.State = StateRecovered
	f.Recovered = true
	f.Active = nil
	f.Markers = kept
	if err := Save(root, f); err != nil {
		report.Err = err
		return report
	}
	if _, err := Publish(root, f, now); err != nil {
		report.Err = err
		return report
	}
	report.Published = true
	return report
}

// recoverFinalizedManifest completes a publish that crashed after writing
// manifest.json but before the session directory reached the inbox.
func recoverFinalizedManifest(root, id, sessionDir, manifestPath, inboxDir string, now time.Time) RecoveryReport {
	report := RecoveryReport{ID: id}
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		report.Err = fmt.Errorf("session: read %s: %w", manifestPath, err)
		return report
	}
	var m vault.Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		report.Err = fmt.Errorf("session: decode %s: %w", manifestPath, err)
		return report
	}
	if err := vault.ValidateManifest(&m); err != nil {
		report.Err = fmt.Errorf("session: %s: %w", manifestPath, err)
		return report
	}
	if m.ID != id {
		report.Err = fmt.Errorf("session: %s: manifest id %q does not match directory %q", manifestPath, m.ID, id)
		return report
	}
	exists, err := pathExists(inboxDir)
	if err != nil {
		report.Err = err
		return report
	}
	if exists {
		report.Err = fmt.Errorf("session: inbox entry %s already exists; refusing to overwrite", inboxDir)
		return report
	}

	m.Recovered = true
	if m.InputType == vault.InputAudio {
		ended := vault.FormatTimestamp(now)
		m.EndedAt = &ended
	}
	if err := vault.ValidateManifest(&m); err != nil {
		report.Err = fmt.Errorf("session: recovered manifest for %s: %w", id, err)
		return report
	}
	if err := vault.WriteJSONAtomic(manifestPath, &m); err != nil {
		report.Err = fmt.Errorf("session: rewrite manifest for %s: %w", id, err)
		return report
	}
	if err := os.Remove(filepath.Join(sessionDir, sessionFileName)); err != nil && !errors.Is(err, os.ErrNotExist) {
		report.Err = fmt.Errorf("session: remove session.json for %s: %w", id, err)
		return report
	}
	if err := os.MkdirAll(vault.InboxDir(root), 0o700); err != nil {
		report.Err = fmt.Errorf("session: create inbox dir: %w", err)
		return report
	}
	if err := os.Rename(sessionDir, inboxDir); err != nil {
		report.Err = fmt.Errorf("session: move %s into inbox: %w", sessionDir, err)
		return report
	}
	report.Published = true
	if err := vault.SyncDir(vault.SessionsDir(root)); err != nil {
		report.Err = fmt.Errorf("session: sync sessions dir after recovery: %w", err)
		return report
	}
	if err := vault.SyncDir(vault.InboxDir(root)); err != nil {
		report.Err = fmt.Errorf("session: sync inbox dir after recovery: %w", err)
		return report
	}
	return report
}
