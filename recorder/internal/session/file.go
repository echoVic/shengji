package session

import (
	"path/filepath"

	"shengji/recorder/internal/vault"
)

const (
	sessionFileName  = "session.json"
	manifestFileName = "manifest.json"
)

// State is the lifecycle state of an unpublished recording session.
type State string

const (
	StateRecording  State = "recording"
	StatePaused     State = "paused"
	StateFinalizing State = "finalizing"
	StateRecovered  State = "recovered"
)

// ActiveChunk identifies the chunk currently being written and its start
// offset on the recording timeline.
type ActiveChunk struct {
	Index   int   `json:"index"`
	StartMs int64 `json:"startMs"`
}

// File is the on-disk session.json for an unpublished session.
type File struct {
	SchemaVersion int             `json:"schemaVersion"`
	ID            string          `json:"id"`
	KindIntent    vault.Kind      `json:"kindIntent"`
	InputType     vault.InputType `json:"inputType"`
	CreatedAt     string          `json:"createdAt"`
	State         State           `json:"state"`
	Text          string          `json:"text"`
	Recovered     bool            `json:"recovered"`
	DeviceID      string          `json:"deviceId"`
	DeviceName    string          `json:"deviceName"`
	ElapsedMs     int64           `json:"elapsedMs"`
	Active        *ActiveChunk    `json:"activeChunk"`
	Chunks        []vault.Chunk   `json:"chunks"`
	Markers       []vault.Marker  `json:"markers"`
}

// Dir returns the session directory for id.
func Dir(root, id string) string {
	return filepath.Join(vault.SessionsDir(root), id)
}

// AudioDir returns the audio chunk directory for id.
func AudioDir(root, id string) string {
	return filepath.Join(Dir(root, id), "audio")
}
