// Package control implements the single-session voice recording state machine
// that every entry point (main window, tray and global hotkeys) shares.
package control

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

// Phase is the externally visible lifecycle phase of the recorder.
type Phase string

const (
	PhaseIdle      Phase = "idle"
	PhaseRecording Phase = "recording"
	PhasePaused    Phase = "paused"
)

// Device identifies the microphone and its display name for capture metadata.
type Device struct {
	ID   string
	Name string
}

// Options configures a Controller. A zero ChunkMs, a nil Now and a nil Random
// select audio.DefaultChunkMs, time.Now and crypto/rand.Reader respectively.
type Options struct {
	Root    string
	ChunkMs int64
	Now     func() time.Time
	Random  io.Reader
}

// Snapshot is a point-in-time view of the single active session. When Phase is
// PhaseIdle every other field is zero.
type Snapshot struct {
	Phase       Phase
	ID          string
	Kind        vault.Kind
	InputType   vault.InputType
	ElapsedMs   int64
	Device      Device
	MarkerCount int
	Recovered   bool
}

// StartOutcome says whether a start request began a new session or whether it
// revealed the already active one.
type StartOutcome int

const (
	Started StartOutcome = iota
	RevealActive
)

var (
	ErrNoActiveSession = errors.New("control: no active session")
	ErrSessionActive   = errors.New("control: a session is already active")
	ErrNotRecording    = errors.New("control: session is not recording")
	ErrNotPaused       = errors.New("control: session is not paused")
	ErrNoAudio         = errors.New("control: no audio recorded")
	ErrEmptyText       = errors.New("control: text is empty")
	ErrDeviceRequired  = errors.New("control: device name is required")
)

// Controller is the single-session state machine. All exported methods are
// safe for concurrent use; the mutex guards the active session file and the
// chunker that writes its audio.
type Controller struct {
	mu sync.Mutex

	root    string
	chunkMs int64
	now     func() time.Time
	random  io.Reader

	phase   Phase
	file    *session.File
	chunker *audio.Chunker
}

// New validates the options, ensures the vault layout exists and returns an
// idle Controller.
func New(opts Options) (*Controller, error) {
	chunkMs := opts.ChunkMs
	if chunkMs == 0 {
		chunkMs = audio.DefaultChunkMs
	}
	if err := validateChunkMs(chunkMs); err != nil {
		return nil, err
	}
	if err := vault.EnsureLayout(opts.Root); err != nil {
		return nil, err
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	rnd := opts.Random
	if rnd == nil {
		rnd = rand.Reader
	}
	return &Controller{
		root:    opts.Root,
		chunkMs: chunkMs,
		now:     now,
		random:  rnd,
		phase:   PhaseIdle,
	}, nil
}

func validateChunkMs(ms int64) error {
	if ms < audio.MinChunkMs || ms > audio.MaxChunkMs {
		return fmt.Errorf("control: chunk duration %dms is outside [%d, %d]", ms, audio.MinChunkMs, audio.MaxChunkMs)
	}
	if ms%1000 != 0 {
		return fmt.Errorf("control: chunk duration %dms must be a multiple of 1000", ms)
	}
	return nil
}

// Snapshot returns a copy of the active session state under the mutex.
func (c *Controller) Snapshot() Snapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshotLocked()
}

func (c *Controller) snapshotLocked() Snapshot {
	if c.phase == PhaseIdle || c.file == nil {
		return Snapshot{Phase: PhaseIdle}
	}
	s := Snapshot{
		Phase:       c.phase,
		ID:          c.file.ID,
		Kind:        c.file.KindIntent,
		InputType:   c.file.InputType,
		ElapsedMs:   c.file.ElapsedMs,
		Device:      Device{ID: c.file.DeviceID, Name: c.file.DeviceName},
		MarkerCount: len(c.file.Markers),
		Recovered:   c.file.Recovered,
	}
	if c.phase == PhaseRecording && c.chunker != nil {
		s.ElapsedMs = c.chunker.ElapsedMs()
	}
	return s
}

// StartMeeting begins a meeting recording when idle. When any session is
// active (recording or paused) it returns RevealActive without changing state.
func (c *Controller) StartMeeting(device Device) (StartOutcome, error) {
	return c.start(vault.KindMeeting, device)
}

// StartIdeaVoice begins an idea voice recording when idle. When any session is
// active (recording or paused) it returns RevealActive without changing state.
func (c *Controller) StartIdeaVoice(device Device) (StartOutcome, error) {
	return c.start(vault.KindIdea, device)
}

func (c *Controller) start(kind vault.Kind, device Device) (StartOutcome, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseIdle {
		return RevealActive, nil
	}
	if strings.TrimSpace(device.Name) == "" {
		return 0, ErrDeviceRequired
	}
	f, err := session.CreateAudio(c.root, c.now(), c.random, kind, device.ID, device.Name)
	if err != nil {
		return 0, err
	}
	chunker, err := audio.NewChunker(audio.Options{
		Dir:        session.AudioDir(c.root, f.ID),
		ChunkMs:    c.chunkMs,
		StartIndex: 1,
		StartMs:    0,
	})
	if err != nil {
		_ = os.RemoveAll(session.Dir(c.root, f.ID))
		return 0, err
	}
	c.file = f
	c.chunker = chunker
	c.phase = PhaseRecording
	return Started, nil
}

// FeedPCM16 appends 16 kHz mono PCM16 samples while recording. Newly sealed
// chunks and the resulting timeline are persisted; an open chunk stays on disk
// only as the chunker temp file and is not written to session.json.
func (c *Controller) FeedPCM16(pcm16 []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseRecording {
		return ErrNotRecording
	}
	if len(pcm16)%2 != 0 {
		return fmt.Errorf("control: PCM16 payload length %d is odd", len(pcm16))
	}
	sealed, err := c.chunker.Write(pcm16)
	if len(sealed) > 0 {
		c.file.Chunks = append(c.file.Chunks, sealed...)
		c.refreshLocked()
		if saveErr := session.Save(c.root, c.file); saveErr != nil && err == nil {
			err = saveErr
		}
	}
	return err
}

// refreshLocked copies the chunker timeline into the session file so the next
// Save persists a coherent state.
func (c *Controller) refreshLocked() {
	if c.file == nil || c.chunker == nil {
		return
	}
	c.file.ElapsedMs = c.chunker.ElapsedMs()
	switch c.phase {
	case PhaseRecording:
		index, startMs := c.chunker.ActiveInfo()
		c.file.Active = &session.ActiveChunk{Index: index, StartMs: startMs}
		c.file.State = session.StateRecording
	case PhasePaused:
		c.file.Active = nil
		c.file.State = session.StatePaused
	}
}

// Checkpoint persists the current elapsed timeline and active chunk position
// for any active session.
func (c *Controller) Checkpoint() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase == PhaseIdle || c.file == nil {
		return ErrNoActiveSession
	}
	c.refreshLocked()
	return session.Save(c.root, c.file)
}

// Pause seals the open chunk and pauses the recording timeline.
func (c *Controller) Pause() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseRecording {
		return ErrNotRecording
	}
	chunk, ok, err := c.chunker.Seal()
	if err != nil {
		return err
	}
	if ok {
		c.file.Chunks = append(c.file.Chunks, chunk)
	}
	c.file.ElapsedMs = c.chunker.ElapsedMs()
	c.file.Active = nil
	c.file.State = session.StatePaused
	if err := session.Save(c.root, c.file); err != nil {
		return err
	}
	c.phase = PhasePaused
	return nil
}

// Resume continues a paused recording on the sample timeline.
func (c *Controller) Resume() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhasePaused {
		return ErrNotPaused
	}
	index, startMs := c.chunker.ActiveInfo()
	c.file.ElapsedMs = c.chunker.ElapsedMs()
	c.file.Active = &session.ActiveChunk{Index: index, StartMs: startMs}
	c.file.State = session.StateRecording
	if err := session.Save(c.root, c.file); err != nil {
		return err
	}
	c.phase = PhaseRecording
	return nil
}

// AddMarker records a marker at the current position of the sample timeline.
// Markers are allowed while recording and while paused.
func (c *Controller) AddMarker(text string) (vault.Marker, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase == PhaseIdle || c.file == nil {
		return vault.Marker{}, ErrNoActiveSession
	}
	marker := vault.Marker{AtMs: c.chunker.ElapsedMs(), Text: text}
	c.file.Markers = append(c.file.Markers, marker)
	c.refreshLocked()
	if err := session.Save(c.root, c.file); err != nil {
		c.file.Markers = c.file.Markers[:len(c.file.Markers)-1]
		return vault.Marker{}, err
	}
	return marker, nil
}

// SetText updates the optional text attached to the active audio session.
func (c *Controller) SetText(text string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase == PhaseIdle || c.file == nil {
		return ErrNoActiveSession
	}
	c.file.Text = text
	c.refreshLocked()
	return session.Save(c.root, c.file)
}

// Finish seals the final chunk and publishes the session to the inbox. A
// session without any whole millisecond of audio becomes paused and returns
// ErrNoAudio without publishing.
func (c *Controller) Finish() (vault.Manifest, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase == PhaseIdle || c.file == nil {
		return vault.Manifest{}, ErrNoActiveSession
	}
	chunk, ok, err := c.chunker.Seal()
	if err != nil {
		return vault.Manifest{}, err
	}
	if ok {
		c.file.Chunks = append(c.file.Chunks, chunk)
	}
	c.file.ElapsedMs = c.chunker.ElapsedMs()
	if len(c.file.Chunks) == 0 {
		c.file.Active = nil
		c.file.State = session.StatePaused
		if err := session.Save(c.root, c.file); err != nil {
			return vault.Manifest{}, err
		}
		c.phase = PhasePaused
		return vault.Manifest{}, ErrNoAudio
	}
	c.file.Active = nil
	c.file.State = session.StateFinalizing
	if err := session.Save(c.root, c.file); err != nil {
		return vault.Manifest{}, err
	}
	manifest, err := session.Publish(c.root, c.file, c.now())
	if err != nil {
		c.file.State = session.StatePaused
		c.file.Active = nil
		c.file.ElapsedMs = c.chunker.ElapsedMs()
		if saveErr := session.Save(c.root, c.file); saveErr != nil {
			return vault.Manifest{}, err
		}
		c.phase = PhasePaused
		return vault.Manifest{}, err
	}
	c.resetLocked()
	return manifest, nil
}

// Cancel aborts the active session, removes only its sessions/<id> directory
// and returns the controller to idle. The inbox is never touched.
func (c *Controller) Cancel() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase == PhaseIdle || c.file == nil {
		return ErrNoActiveSession
	}
	id := c.file.ID
	var firstErr error
	if c.chunker != nil {
		if err := c.chunker.Abort(); err != nil {
			firstErr = err
		}
	}
	if err := os.RemoveAll(session.Dir(c.root, id)); err != nil && firstErr == nil {
		firstErr = err
	}
	c.resetLocked()
	return firstErr
}

func (c *Controller) resetLocked() {
	c.phase = PhaseIdle
	c.file = nil
	c.chunker = nil
}

// SaveTextNote publishes a plain text idea note. It is only available when no
// audio session is active.
func (c *Controller) SaveTextNote(text string) (vault.Manifest, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseIdle {
		return vault.Manifest{}, ErrSessionActive
	}
	if strings.TrimSpace(text) == "" {
		return vault.Manifest{}, ErrEmptyText
	}
	return session.PublishText(c.root, c.now(), c.random, text)
}

// Recover delegates crash recovery to session.RecoverAll. It is only allowed
// while idle so recovery can never disturb the session this controller owns.
func (c *Controller) Recover() ([]session.RecoveryReport, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseIdle {
		return nil, ErrSessionActive
	}
	return session.RecoverAll(c.root, c.now())
}

// SetChunkMs changes the chunk duration used by the next recording. Invalid
// durations fail and an active session blocks the change.
func (c *Controller) SetChunkMs(ms int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phase != PhaseIdle {
		return ErrSessionActive
	}
	if err := validateChunkMs(ms); err != nil {
		return err
	}
	c.chunkMs = ms
	return nil
}
