package control

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

var testNow = time.Date(2026, 12, 15, 9, 5, 12, 0, time.UTC)

const testFirstID = "r-1797325512000-a1b2c3d4"

type fakeClock struct{ t time.Time }

func (c *fakeClock) Now() time.Time { return c.t }

func (c *fakeClock) Advance(d time.Duration) { c.t = c.t.Add(d) }

// testRandom yields four-byte groups a1 b2 c3 d4, a1 b2 c3 d5, ... so every
// draw of four bytes produces a distinct recording ID.
type testRandom struct{ next byte }

func (r *testRandom) Read(p []byte) (int, error) {
	for i := range p {
		switch i % 4 {
		case 0:
			p[i] = 0xa1
		case 1:
			p[i] = 0xb2
		case 2:
			p[i] = 0xc3
		case 3:
			p[i] = r.next
			r.next++
		}
	}
	return len(p), nil
}

type testEnv struct {
	root  string
	clock *fakeClock
	rnd   *testRandom
	ctl   *Controller
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := t.TempDir()
	clock := &fakeClock{t: testNow}
	rnd := &testRandom{next: 0xd4}
	ctl, err := New(Options{Root: root, Now: clock.Now, Random: rnd})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return &testEnv{root: root, clock: clock, rnd: rnd, ctl: ctl}
}

func pcm(ms int64) []byte { return make([]byte, ms*32) }

func testDevice() Device { return Device{ID: "mic-1", Name: "MacBook 麦克风"} }

func (e *testEnv) loadSession(t *testing.T, id string) *session.File {
	t.Helper()
	f, err := session.Load(e.root, id)
	if err != nil {
		t.Fatalf("session.Load(%s): %v", id, err)
	}
	return f
}

func listDir(t *testing.T, path string) []string {
	t.Helper()
	entries, err := os.ReadDir(path)
	if err != nil {
		t.Fatalf("os.ReadDir(%s): %v", path, err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func (e *testEnv) inbox(t *testing.T) []string {
	t.Helper()
	return listDir(t, vault.InboxDir(e.root))
}

func (e *testEnv) sessions(t *testing.T) []string {
	t.Helper()
	names, err := session.List(e.root)
	if err != nil {
		t.Fatalf("session.List: %v", err)
	}
	return names
}

func startMeeting(t *testing.T, ctl *Controller) string {
	t.Helper()
	outcome, err := ctl.StartMeeting(testDevice())
	if err != nil || outcome != Started {
		t.Fatalf("StartMeeting = (%v, %v), want (Started, nil)", outcome, err)
	}
	return ctl.Snapshot().ID
}

func readManifestFile(t *testing.T, path string) vault.Manifest {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var m vault.Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal %s: %v", path, err)
	}
	return m
}

func TestStartMeetingBeginsSingleRecording(t *testing.T) {
	env := newTestEnv(t)
	if got := env.ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("initial Snapshot = %+v, want idle only", got)
	}

	outcome, err := env.ctl.StartMeeting(testDevice())
	if err != nil {
		t.Fatalf("StartMeeting: %v", err)
	}
	if outcome != Started {
		t.Fatalf("StartMeeting outcome = %v, want Started", outcome)
	}

	want := Snapshot{
		Phase:       PhaseRecording,
		ID:          testFirstID,
		Kind:        vault.KindMeeting,
		InputType:   vault.InputAudio,
		ElapsedMs:   0,
		Device:      testDevice(),
		MarkerCount: 0,
		Recovered:   false,
	}
	if got := env.ctl.Snapshot(); got != want {
		t.Fatalf("Snapshot = %+v, want %+v", got, want)
	}

	f := env.loadSession(t, testFirstID)
	if f.State != session.StateRecording {
		t.Fatalf("session.json state = %q, want recording", f.State)
	}
	if f.KindIntent != vault.KindMeeting || f.InputType != vault.InputAudio {
		t.Fatalf("session kind/input = %q/%q", f.KindIntent, f.InputType)
	}
	if f.DeviceID != "mic-1" || f.DeviceName != "MacBook 麦克风" {
		t.Fatalf("session device = %q/%q", f.DeviceID, f.DeviceName)
	}
	if f.ElapsedMs != 0 || f.Active == nil || f.Active.Index != 1 || f.Active.StartMs != 0 {
		t.Fatalf("session elapsed/active = %d/%+v", f.ElapsedMs, f.Active)
	}
	if len(f.Chunks) != 0 || len(f.Markers) != 0 {
		t.Fatalf("new session chunks/markers = %d/%d, want 0/0", len(f.Chunks), len(f.Markers))
	}

	raw, err := os.ReadFile(filepath.Join(session.Dir(env.root, testFirstID), "session.json"))
	if err != nil {
		t.Fatalf("read session.json: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal session.json: %v", err)
	}
	if doc["state"] != "recording" {
		t.Fatalf("raw session.json state = %v, want recording", doc["state"])
	}

	if got := env.sessions(t); !reflect.DeepEqual(got, []string{testFirstID}) {
		t.Fatalf("sessions = %v, want [%s]", got, testFirstID)
	}
	if got := env.inbox(t); len(got) != 0 {
		t.Fatalf("inbox after start = %v, want empty", got)
	}
}

func TestMeetingChunkingAndFinish(t *testing.T) {
	env := newTestEnv(t)
	id := startMeeting(t, env.ctl)

	if err := env.ctl.FeedPCM16(pcm(30500)); err != nil {
		t.Fatalf("FeedPCM16(30500ms): %v", err)
	}
	if got := env.ctl.Snapshot().ElapsedMs; got != 30500 {
		t.Fatalf("ElapsedMs after 30500ms = %d, want 30500", got)
	}

	f := env.loadSession(t, id)
	if len(f.Chunks) != 1 {
		t.Fatalf("auto-sealed chunks = %d, want 1", len(f.Chunks))
	}
	if f.Chunks[0].Index != 1 || f.Chunks[0].StartMs != 0 || f.Chunks[0].DurationMs != 30000 {
		t.Fatalf("auto-sealed chunk = %+v, want index 1 start 0 duration 30000", f.Chunks[0])
	}

	m, err := env.ctl.Finish()
	if err != nil {
		t.Fatalf("Finish: %v", err)
	}
	if got := env.ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("Snapshot after Finish = %+v, want idle only", got)
	}

	wantChunks := []vault.Chunk{
		{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 30000, Bytes: 960044},
		{Index: 2, File: "audio/000002.wav", StartMs: 30000, DurationMs: 500, Bytes: 16044},
	}
	if m.ID != id {
		t.Fatalf("manifest id = %q, want %q", m.ID, id)
	}
	if m.KindIntent != vault.KindMeeting || m.InputType != vault.InputAudio {
		t.Fatalf("manifest kind/input = %q/%q", m.KindIntent, m.InputType)
	}
	if m.Audio == nil {
		t.Fatal("manifest audio is nil")
	}
	if m.Audio.TotalDurationMs != 30500 {
		t.Fatalf("totalDurationMs = %d, want 30500", m.Audio.TotalDurationMs)
	}
	if !reflect.DeepEqual(m.Audio.Chunks, wantChunks) {
		t.Fatalf("chunks = %+v, want %+v", m.Audio.Chunks, wantChunks)
	}
	if m.Capture == nil || m.Capture.DeviceName != "MacBook 麦克风" {
		t.Fatalf("capture = %+v, want device name MacBook 麦克风", m.Capture)
	}
	if m.CreatedAt != "2026-12-15T09:05:12.000Z" {
		t.Fatalf("createdAt = %q", m.CreatedAt)
	}
	if m.EndedAt == nil || *m.EndedAt != "2026-12-15T09:05:12.000Z" {
		t.Fatalf("endedAt = %v, want 2026-12-15T09:05:12.000Z", m.EndedAt)
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("ValidateManifest: %v", err)
	}

	manifestPath := filepath.Join(vault.InboxDir(env.root), id, "manifest.json")
	if _, err := os.Stat(manifestPath); err != nil {
		t.Fatalf("inbox manifest: %v", err)
	}
	if got := readManifestFile(t, manifestPath); !reflect.DeepEqual(got, m) {
		t.Fatalf("inbox manifest = %+v, want %+v", got, m)
	}
	if _, err := os.Stat(session.Dir(env.root, id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("sessions/<id> still exists after Finish: %v", err)
	}
	if got := env.sessions(t); len(got) != 0 {
		t.Fatalf("sessions after Finish = %v, want empty", got)
	}
}

func TestPauseResumeUsesSampleTimeline(t *testing.T) {
	env := newTestEnv(t)
	id := startMeeting(t, env.ctl)

	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	snap := env.ctl.Snapshot()
	if snap.Phase != PhasePaused || snap.ElapsedMs != 1000 {
		t.Fatalf("Snapshot after Pause = %+v, want paused elapsed 1000", snap)
	}

	f := env.loadSession(t, id)
	if f.State != session.StatePaused {
		t.Fatalf("session state = %q, want paused", f.State)
	}
	if f.Active != nil {
		t.Fatalf("paused activeChunk = %+v, want null", f.Active)
	}
	if len(f.Chunks) != 1 || f.Chunks[0].StartMs != 0 || f.Chunks[0].DurationMs != 1000 {
		t.Fatalf("paused chunks = %+v, want one [0,1000] chunk", f.Chunks)
	}
	if f.ElapsedMs != 1000 {
		t.Fatalf("paused elapsedMs = %d, want 1000", f.ElapsedMs)
	}

	if err := env.ctl.FeedPCM16(pcm(500)); !errors.Is(err, ErrNotRecording) {
		t.Fatalf("Feed while paused error = %v, want ErrNotRecording", err)
	}

	env.clock.Advance(time.Hour)
	if err := env.ctl.Resume(); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	snap = env.ctl.Snapshot()
	if snap.Phase != PhaseRecording || snap.ElapsedMs != 1000 {
		t.Fatalf("Snapshot after Resume = %+v, want recording elapsed 1000", snap)
	}
	f = env.loadSession(t, id)
	if f.State != session.StateRecording {
		t.Fatalf("session state after Resume = %q, want recording", f.State)
	}
	if f.Active == nil || f.Active.Index != 2 || f.Active.StartMs != 1000 {
		t.Fatalf("resumed activeChunk = %+v, want {2 1000}", f.Active)
	}

	if err := env.ctl.FeedPCM16(pcm(2000)); err != nil {
		t.Fatalf("FeedPCM16(2000ms): %v", err)
	}
	if got := env.ctl.Snapshot().ElapsedMs; got != 3000 {
		t.Fatalf("ElapsedMs after resume = %d, want 3000", got)
	}

	m, err := env.ctl.Finish()
	if err != nil {
		t.Fatalf("Finish: %v", err)
	}
	if m.Audio == nil || m.Audio.TotalDurationMs != 3000 {
		t.Fatalf("manifest audio = %+v, want totalDurationMs 3000", m.Audio)
	}
	wantChunks := []vault.Chunk{
		{Index: 1, File: "audio/000001.wav", StartMs: 0, DurationMs: 1000, Bytes: 32044},
		{Index: 2, File: "audio/000002.wav", StartMs: 1000, DurationMs: 2000, Bytes: 64044},
	}
	if !reflect.DeepEqual(m.Audio.Chunks, wantChunks) {
		t.Fatalf("chunks = %+v, want %+v", m.Audio.Chunks, wantChunks)
	}
	if m.EndedAt == nil || *m.EndedAt != "2026-12-15T10:05:12.000Z" {
		t.Fatalf("endedAt = %v, want 2026-12-15T10:05:12.000Z", m.EndedAt)
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("ValidateManifest: %v", err)
	}
}

func TestCheckpointPersistsOpenAndSealedState(t *testing.T) {
	env := newTestEnv(t)
	id := startMeeting(t, env.ctl)

	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	// Unsealed data must not be written to disk by Feed.
	f := env.loadSession(t, id)
	if f.ElapsedMs != 0 || len(f.Chunks) != 0 {
		t.Fatalf("session after unsealed Feed = elapsed %d chunks %d, want 0/0", f.ElapsedMs, len(f.Chunks))
	}
	if f.Active == nil || f.Active.Index != 1 || f.Active.StartMs != 0 {
		t.Fatalf("session active after unsealed Feed = %+v, want {1 0}", f.Active)
	}

	if err := env.ctl.Checkpoint(); err != nil {
		t.Fatalf("Checkpoint: %v", err)
	}
	f = env.loadSession(t, id)
	if f.State != session.StateRecording {
		t.Fatalf("session state after Checkpoint = %q, want recording", f.State)
	}
	if f.ElapsedMs != 1000 {
		t.Fatalf("elapsedMs after Checkpoint = %d, want 1000", f.ElapsedMs)
	}
	if f.Active == nil || f.Active.Index != 1 || f.Active.StartMs != 0 {
		t.Fatalf("activeChunk after Checkpoint = %+v, want {1 0}", f.Active)
	}
	if len(f.Chunks) != 0 {
		t.Fatalf("chunks after Checkpoint = %d, want 0", len(f.Chunks))
	}

	if err := env.ctl.FeedPCM16(pcm(29000)); err != nil {
		t.Fatalf("FeedPCM16(29000ms): %v", err)
	}
	f = env.loadSession(t, id)
	if len(f.Chunks) != 1 || f.Chunks[0].DurationMs != 30000 {
		t.Fatalf("chunks after crossing 30s = %+v, want one 30000ms chunk", f.Chunks)
	}
	if f.Active == nil || f.Active.Index != 2 || f.Active.StartMs != 30000 {
		t.Fatalf("activeChunk after crossing 30s = %+v, want {2 30000}", f.Active)
	}
	if f.ElapsedMs != 30000 {
		t.Fatalf("elapsedMs after crossing 30s = %d, want 30000", f.ElapsedMs)
	}

	if err := env.ctl.Checkpoint(); err != nil {
		t.Fatalf("Checkpoint after seal: %v", err)
	}
	f = env.loadSession(t, id)
	if f.State != session.StateRecording || f.ElapsedMs != 30000 {
		t.Fatalf("session after second Checkpoint = %+v", f)
	}

	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	if err := env.ctl.Checkpoint(); err != nil {
		t.Fatalf("Checkpoint while paused: %v", err)
	}
	f = env.loadSession(t, id)
	if f.State != session.StatePaused {
		t.Fatalf("state after paused Checkpoint = %q, want paused", f.State)
	}
	if f.Active != nil {
		t.Fatalf("activeChunk after paused Checkpoint = %+v, want null", f.Active)
	}
	if f.ElapsedMs != 30000 || len(f.Chunks) != 1 {
		t.Fatalf("session after paused Checkpoint = elapsed %d chunks %d", f.ElapsedMs, len(f.Chunks))
	}
}

func TestFeedRejectsOddLengthWithoutChangingState(t *testing.T) {
	env := newTestEnv(t)
	id := startMeeting(t, env.ctl)
	path := filepath.Join(session.Dir(env.root, id), "session.json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read session.json: %v", err)
	}
	snapBefore := env.ctl.Snapshot()

	if err := env.ctl.FeedPCM16([]byte{1, 2, 3}); err == nil {
		t.Fatal("FeedPCM16(odd length) returned nil error")
	}
	if got := env.ctl.Snapshot(); got != snapBefore {
		t.Fatalf("Snapshot after odd Feed = %+v, want %+v", got, snapBefore)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("re-read session.json: %v", err)
	}
	if string(after) != string(before) {
		t.Fatal("odd Feed rewrote session.json")
	}

	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms) after odd Feed: %v", err)
	}
	if got := env.ctl.Snapshot().ElapsedMs; got != 1000 {
		t.Fatalf("ElapsedMs after valid Feed = %d, want 1000", got)
	}
}

func TestSingleSessionRouting(t *testing.T) {
	env := newTestEnv(t)
	outcome, err := env.ctl.StartIdeaVoice(testDevice())
	if err != nil || outcome != Started {
		t.Fatalf("StartIdeaVoice = (%v, %v), want (Started, nil)", outcome, err)
	}
	first := env.ctl.Snapshot()
	if first.Phase != PhaseRecording || first.Kind != vault.KindIdea {
		t.Fatalf("Snapshot after StartIdeaVoice = %+v, want recording idea", first)
	}
	id := first.ID

	outcome, err = env.ctl.StartMeeting(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartMeeting during idea = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.ctl.Snapshot(); got != first {
		t.Fatalf("Snapshot after RevealActive = %+v, want %+v", got, first)
	}
	outcome, err = env.ctl.StartIdeaVoice(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartIdeaVoice again = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.sessions(t); len(got) != 1 || got[0] != id {
		t.Fatalf("sessions after RevealActive = %v, want [%s]", got, id)
	}

	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	paused := env.ctl.Snapshot()
	if paused.Phase != PhasePaused {
		t.Fatalf("Snapshot after Pause = %+v, want paused", paused)
	}
	outcome, err = env.ctl.StartMeeting(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartMeeting while paused = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.ctl.Snapshot(); got != paused {
		t.Fatalf("Snapshot after paused StartMeeting = %+v, want %+v", got, paused)
	}
	if _, err := env.ctl.SaveTextNote("活动中"); !errors.Is(err, ErrSessionActive) {
		t.Fatalf("SaveTextNote while active error = %v, want ErrSessionActive", err)
	}
	if got := env.sessions(t); len(got) != 1 || got[0] != id {
		t.Fatalf("sessions after paused starts = %v, want [%s]", got, id)
	}

	if err := env.ctl.Resume(); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms) after Resume: %v", err)
	}
	if _, err := env.ctl.Finish(); err != nil {
		t.Fatalf("Finish idea: %v", err)
	}

	outcome, err = env.ctl.StartMeeting(testDevice())
	if err != nil || outcome != Started {
		t.Fatalf("StartMeeting after Finish = (%v, %v), want (Started, nil)", outcome, err)
	}
	meeting := env.ctl.Snapshot()
	if meeting.Phase != PhaseRecording || meeting.Kind != vault.KindMeeting {
		t.Fatalf("Snapshot after meeting start = %+v, want recording meeting", meeting)
	}
	if meeting.ID == id {
		t.Fatalf("meeting reused idea id %q", id)
	}
	if got := env.sessions(t); len(got) != 1 || got[0] != meeting.ID {
		t.Fatalf("sessions after meeting start = %v, want [%s]", got, meeting.ID)
	}

	// Meetings obey the same single-session rules.
	outcome, err = env.ctl.StartMeeting(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("second StartMeeting = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.ctl.Snapshot(); got != meeting {
		t.Fatalf("Snapshot after second StartMeeting = %+v, want %+v", got, meeting)
	}
	outcome, err = env.ctl.StartIdeaVoice(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartIdeaVoice during meeting = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.ctl.Snapshot(); got != meeting {
		t.Fatalf("Snapshot after StartIdeaVoice during meeting = %+v, want %+v", got, meeting)
	}
	if err := env.ctl.FeedPCM16(pcm(500)); err != nil {
		t.Fatalf("FeedPCM16(500ms): %v", err)
	}
	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause meeting: %v", err)
	}
	outcome, err = env.ctl.StartMeeting(testDevice())
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartMeeting while meeting paused = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.sessions(t); len(got) != 1 || got[0] != meeting.ID {
		t.Fatalf("sessions after paused meeting start = %v, want [%s]", got, meeting.ID)
	}
	if _, err := env.ctl.Finish(); err != nil {
		t.Fatalf("Finish meeting: %v", err)
	}
}

func TestMarkersUseTimeline(t *testing.T) {
	env := newTestEnv(t)
	if _, err := env.ctl.AddMarker("idle"); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle AddMarker error = %v, want ErrNoActiveSession", err)
	}

	id := startMeeting(t, env.ctl)
	if err := env.ctl.FeedPCM16(pcm(17000)); err != nil {
		t.Fatalf("FeedPCM16(17000ms): %v", err)
	}
	marker, err := env.ctl.AddMarker("先算成本")
	if err != nil {
		t.Fatalf("AddMarker: %v", err)
	}
	if want := (vault.Marker{AtMs: 17000, Text: "先算成本"}); marker != want {
		t.Fatalf("marker = %+v, want %+v", marker, want)
	}
	if got := env.ctl.Snapshot().MarkerCount; got != 1 {
		t.Fatalf("MarkerCount = %d, want 1", got)
	}

	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	marker, err = env.ctl.AddMarker("暂停时")
	if err != nil {
		t.Fatalf("AddMarker paused: %v", err)
	}
	if want := (vault.Marker{AtMs: 17000, Text: "暂停时"}); marker != want {
		t.Fatalf("paused marker = %+v, want %+v", marker, want)
	}
	if got := env.ctl.Snapshot().MarkerCount; got != 2 {
		t.Fatalf("MarkerCount after paused marker = %d, want 2", got)
	}
	f := env.loadSession(t, id)
	wantMarkers := []vault.Marker{{AtMs: 17000, Text: "先算成本"}, {AtMs: 17000, Text: "暂停时"}}
	if !reflect.DeepEqual(f.Markers, wantMarkers) {
		t.Fatalf("saved markers = %+v, want %+v", f.Markers, wantMarkers)
	}

	if err := env.ctl.Resume(); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	marker, err = env.ctl.AddMarker("")
	if err != nil {
		t.Fatalf("AddMarker empty: %v", err)
	}
	if want := (vault.Marker{AtMs: 18000, Text: ""}); marker != want {
		t.Fatalf("resumed marker = %+v, want %+v", marker, want)
	}
	if got := env.ctl.Snapshot().MarkerCount; got != 3 {
		t.Fatalf("MarkerCount after resumed marker = %d, want 3", got)
	}

	m, err := env.ctl.Finish()
	if err != nil {
		t.Fatalf("Finish: %v", err)
	}
	wantMarkers = append(wantMarkers, vault.Marker{AtMs: 18000, Text: ""})
	if !reflect.DeepEqual(m.Markers, wantMarkers) {
		t.Fatalf("manifest markers = %+v, want %+v", m.Markers, wantMarkers)
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("ValidateManifest: %v", err)
	}
	if m.Audio == nil || m.Audio.TotalDurationMs != 18000 {
		t.Fatalf("manifest audio = %+v, want totalDurationMs 18000", m.Audio)
	}
}

func TestTextAndSetText(t *testing.T) {
	env := newTestEnv(t)

	if _, err := env.ctl.SaveTextNote("   "); !errors.Is(err, ErrEmptyText) {
		t.Fatalf("SaveTextNote(blank) error = %v, want ErrEmptyText", err)
	}
	if got := env.inbox(t); len(got) != 0 {
		t.Fatalf("inbox after blank text note = %v, want empty", got)
	}

	id := startMeeting(t, env.ctl)
	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	if _, err := env.ctl.SaveTextNote("正在进行"); !errors.Is(err, ErrSessionActive) {
		t.Fatalf("SaveTextNote while recording error = %v, want ErrSessionActive", err)
	}
	if err := env.ctl.SetText("补充"); err != nil {
		t.Fatalf("SetText: %v", err)
	}
	if got := env.loadSession(t, id).Text; got != "补充" {
		t.Fatalf("saved session text = %q, want 补充", got)
	}
	m, err := env.ctl.Finish()
	if err != nil {
		t.Fatalf("Finish: %v", err)
	}
	if m.Text != "补充" {
		t.Fatalf("manifest text = %q, want 补充", m.Text)
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("ValidateManifest: %v", err)
	}

	note, err := env.ctl.SaveTextNote("把评审改成异步")
	if err != nil {
		t.Fatalf("SaveTextNote: %v", err)
	}
	if note.InputType != vault.InputText {
		t.Fatalf("text note inputType = %q, want text", note.InputType)
	}
	if note.KindIntent != vault.KindIdea {
		t.Fatalf("text note kindIntent = %q, want idea", note.KindIntent)
	}
	if note.Text != "把评审改成异步" {
		t.Fatalf("text note text = %q, want 把评审改成异步", note.Text)
	}
	if note.EndedAt != nil || note.Audio != nil || note.Capture != nil {
		t.Fatalf("text note endedAt/audio/capture = %v/%v/%v, want nil", note.EndedAt, note.Audio, note.Capture)
	}
	if note.Markers == nil || len(note.Markers) != 0 {
		t.Fatalf("text note markers = %#v, want []", note.Markers)
	}
	if err := vault.ValidateManifest(&note); err != nil {
		t.Fatalf("ValidateManifest(text note): %v", err)
	}
	manifestPath := filepath.Join(vault.InboxDir(env.root), note.ID, "manifest.json")
	if _, err := os.Stat(manifestPath); err != nil {
		t.Fatalf("text note manifest: %v", err)
	}
	if got := readManifestFile(t, manifestPath); !reflect.DeepEqual(got, note) {
		t.Fatalf("text note on disk = %+v, want %+v", got, note)
	}
	if _, err := os.Stat(session.Dir(env.root, note.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("text note created a session dir: %v", err)
	}
	if got := env.inbox(t); len(got) != 2 {
		t.Fatalf("inbox = %v, want 2 entries", got)
	}
}

func TestFinishWithNoAudioPublishesNothing(t *testing.T) {
	env := newTestEnv(t)
	id := startMeeting(t, env.ctl)

	m, err := env.ctl.Finish()
	if !errors.Is(err, ErrNoAudio) {
		t.Fatalf("Finish with no audio error = %v, want ErrNoAudio", err)
	}
	if m.ID != "" {
		t.Fatalf("Finish with no audio returned manifest %+v", m)
	}
	if got := env.inbox(t); len(got) != 0 {
		t.Fatalf("inbox after empty Finish = %v, want empty", got)
	}
	if got := env.ctl.Snapshot().Phase; got != PhasePaused {
		t.Fatalf("Snapshot phase after empty Finish = %q, want paused", got)
	}
	f := env.loadSession(t, id)
	if f.State != session.StatePaused {
		t.Fatalf("session state after empty Finish = %q, want paused", f.State)
	}
	if f.Active != nil || len(f.Chunks) != 0 {
		t.Fatalf("session after empty Finish active/chunks = %+v/%d", f.Active, len(f.Chunks))
	}

	if err := env.ctl.Resume(); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if err := env.ctl.FeedPCM16(make([]byte, 20)); err != nil {
		t.Fatalf("FeedPCM16(10 samples): %v", err)
	}
	if got := env.ctl.Snapshot().ElapsedMs; got != 0 {
		t.Fatalf("ElapsedMs for sub-millisecond audio = %d, want 0", got)
	}
	if _, err := env.ctl.Finish(); !errors.Is(err, ErrNoAudio) {
		t.Fatalf("Finish with 10 samples error = %v, want ErrNoAudio", err)
	}
	if got := env.inbox(t); len(got) != 0 {
		t.Fatalf("inbox after sub-millisecond Finish = %v, want empty", got)
	}
	if got := env.ctl.Snapshot().Phase; got != PhasePaused {
		t.Fatalf("Snapshot phase after sub-millisecond Finish = %q, want paused", got)
	}

	if err := env.ctl.Cancel(); err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	if got := env.ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("Snapshot after Cancel = %+v, want idle only", got)
	}
	if _, err := os.Stat(session.Dir(env.root, id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("session dir after Cancel: %v", err)
	}
	if err := env.ctl.Cancel(); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle Cancel error = %v, want ErrNoActiveSession", err)
	}

	if err := env.ctl.SetChunkMs(15000); err != nil {
		t.Fatalf("idle SetChunkMs(15000): %v", err)
	}
	if err := env.ctl.SetChunkMs(60000); err != nil {
		t.Fatalf("idle SetChunkMs(60000): %v", err)
	}
	for _, bad := range []int64{-1, 0, 14999, 15500, 60001} {
		if err := env.ctl.SetChunkMs(bad); err == nil {
			t.Fatalf("SetChunkMs(%d) = nil, want error", bad)
		}
	}
}

func TestInvalidTransitions(t *testing.T) {
	env := newTestEnv(t)
	idle := env.ctl.Snapshot()
	if err := env.ctl.Pause(); !errors.Is(err, ErrNotRecording) {
		t.Fatalf("idle Pause error = %v, want ErrNotRecording", err)
	}
	if err := env.ctl.Resume(); !errors.Is(err, ErrNotPaused) {
		t.Fatalf("idle Resume error = %v, want ErrNotPaused", err)
	}
	if err := env.ctl.FeedPCM16(pcm(100)); !errors.Is(err, ErrNotRecording) {
		t.Fatalf("idle Feed error = %v, want ErrNotRecording", err)
	}
	if _, err := env.ctl.Finish(); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle Finish error = %v, want ErrNoActiveSession", err)
	}
	if err := env.ctl.Checkpoint(); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle Checkpoint error = %v, want ErrNoActiveSession", err)
	}
	if err := env.ctl.SetText("x"); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle SetText error = %v, want ErrNoActiveSession", err)
	}
	if err := env.ctl.Cancel(); !errors.Is(err, ErrNoActiveSession) {
		t.Fatalf("idle Cancel error = %v, want ErrNoActiveSession", err)
	}
	if got := env.ctl.Snapshot(); got != idle {
		t.Fatalf("Snapshot after idle errors = %+v, want %+v", got, idle)
	}

	id := startMeeting(t, env.ctl)
	recording := env.ctl.Snapshot()
	if err := env.ctl.Resume(); !errors.Is(err, ErrNotPaused) {
		t.Fatalf("recording Resume error = %v, want ErrNotPaused", err)
	}
	if got := env.ctl.Snapshot(); got != recording {
		t.Fatalf("Snapshot after recording Resume error = %+v, want %+v", got, recording)
	}
	if err := env.ctl.Pause(); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	paused := env.ctl.Snapshot()
	if paused.Phase != PhasePaused {
		t.Fatalf("Snapshot after Pause = %+v, want paused", paused)
	}
	if err := env.ctl.FeedPCM16(pcm(100)); !errors.Is(err, ErrNotRecording) {
		t.Fatalf("paused Feed error = %v, want ErrNotRecording", err)
	}
	if err := env.ctl.Pause(); !errors.Is(err, ErrNotRecording) {
		t.Fatalf("paused Pause error = %v, want ErrNotRecording", err)
	}
	if got := env.ctl.Snapshot(); got != paused {
		t.Fatalf("Snapshot after paused errors = %+v, want %+v", got, paused)
	}
	if err := env.ctl.Cancel(); err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	if got := env.ctl.Snapshot(); got != idle {
		t.Fatalf("Snapshot after Cancel = %+v, want %+v", got, idle)
	}
	if _, err := os.Stat(session.Dir(env.root, id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("session dir after Cancel: %v", err)
	}
}

func TestCancelRemovesSessionOnly(t *testing.T) {
	env := newTestEnv(t)
	note, err := env.ctl.SaveTextNote("保留的便签")
	if err != nil {
		t.Fatalf("SaveTextNote: %v", err)
	}
	notePath := filepath.Join(vault.InboxDir(env.root), note.ID, "manifest.json")
	before, err := os.ReadFile(notePath)
	if err != nil {
		t.Fatalf("read text note manifest: %v", err)
	}

	id := startMeeting(t, env.ctl)
	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	if err := env.ctl.Cancel(); err != nil {
		t.Fatalf("Cancel: %v", err)
	}

	if _, err := os.Stat(session.Dir(env.root, id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("session dir after Cancel: %v", err)
	}
	after, err := os.ReadFile(notePath)
	if err != nil {
		t.Fatalf("re-read text note manifest: %v", err)
	}
	if string(after) != string(before) {
		t.Fatal("Cancel changed an existing inbox text note")
	}
	if got := env.inbox(t); !reflect.DeepEqual(got, []string{note.ID}) {
		t.Fatalf("inbox after Cancel = %v, want [%s]", got, note.ID)
	}
	if got := env.ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("Snapshot after Cancel = %+v, want idle only", got)
	}
	if got := env.sessions(t); len(got) != 0 {
		t.Fatalf("sessions after Cancel = %v, want empty", got)
	}
}

func TestRecoverDelegates(t *testing.T) {
	root := t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatalf("vault.EnsureLayout: %v", err)
	}
	clock := &fakeClock{t: testNow}
	rnd := &testRandom{next: 0xd4}

	f, err := session.CreateAudio(root, clock.Now(), rnd, vault.KindMeeting, "mic-1", "MacBook 麦克风")
	if err != nil {
		t.Fatalf("session.CreateAudio: %v", err)
	}
	chunker, err := audio.NewChunker(audio.Options{Dir: session.AudioDir(root, f.ID), ChunkMs: 30000, StartIndex: 1, StartMs: 0})
	if err != nil {
		t.Fatalf("audio.NewChunker: %v", err)
	}
	if _, err := chunker.Write(pcm(1000)); err != nil {
		t.Fatalf("chunker.Write: %v", err)
	}
	if _, ok, err := chunker.Seal(); err != nil || !ok {
		t.Fatalf("chunker.Seal = (ok %v, err %v), want (true, nil)", ok, err)
	}
	// The session is deliberately left in state recording, as after a crash.

	ctl, err := New(Options{Root: root, Now: clock.Now, Random: rnd})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	reports, err := ctl.Recover()
	if err != nil {
		t.Fatalf("Recover: %v", err)
	}
	if len(reports) != 1 {
		t.Fatalf("Recover reports = %+v, want 1 report", reports)
	}
	if reports[0].ID != f.ID || !reports[0].Published || reports[0].Err != nil {
		t.Fatalf("recovery report = %+v, want published %s with no error", reports[0], f.ID)
	}
	if got := ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("Snapshot after Recover = %+v, want idle only", got)
	}

	m := readManifestFile(t, filepath.Join(vault.InboxDir(root), f.ID, "manifest.json"))
	if !m.Recovered {
		t.Fatalf("recovered manifest recovered = false, want true")
	}
	if err := vault.ValidateManifest(&m); err != nil {
		t.Fatalf("ValidateManifest(recovered): %v", err)
	}
	if m.Audio == nil || m.Audio.TotalDurationMs != 1000 {
		t.Fatalf("recovered audio = %+v, want totalDurationMs 1000", m.Audio)
	}
}

func TestNewValidatesChunkMsAndEnsuresLayout(t *testing.T) {
	root := t.TempDir()
	ctl, err := New(Options{Root: root})
	if err != nil {
		t.Fatalf("New with defaults: %v", err)
	}
	if ctl == nil {
		t.Fatal("New returned nil controller")
	}
	for _, dir := range []string{
		vault.SessionsDir(root),
		vault.InboxDir(root),
		vault.LibraryDir(root),
		vault.IndexDir(root),
		vault.StateDir(root),
		vault.TmpDir(root),
		vault.TrashDir(root),
	} {
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			t.Fatalf("layout dir %s: info %v err %v", dir, info, err)
		}
	}
	for _, bad := range []int64{-1, 14999, 15500, 60001} {
		if _, err := New(Options{Root: root, ChunkMs: bad}); err == nil {
			t.Fatalf("New(ChunkMs %d) = nil error, want error", bad)
		}
	}
	for _, ok := range []int64{0, 15000, 30000, 60000} {
		if _, err := New(Options{Root: root, ChunkMs: ok}); err != nil {
			t.Fatalf("New(ChunkMs %d): %v", ok, err)
		}
	}
}

func TestSetChunkMsControlsNextStart(t *testing.T) {
	env := newTestEnv(t)
	if err := env.ctl.SetChunkMs(15000); err != nil {
		t.Fatalf("SetChunkMs(15000): %v", err)
	}
	id := startMeeting(t, env.ctl)
	if err := env.ctl.FeedPCM16(pcm(15000)); err != nil {
		t.Fatalf("FeedPCM16(15000ms): %v", err)
	}
	f := env.loadSession(t, id)
	if len(f.Chunks) != 1 || f.Chunks[0].DurationMs != 15000 {
		t.Fatalf("chunks with 15s chunk size = %+v, want one 15000ms chunk", f.Chunks)
	}
	if err := env.ctl.SetChunkMs(20000); !errors.Is(err, ErrSessionActive) {
		t.Fatalf("SetChunkMs while recording error = %v, want ErrSessionActive", err)
	}
	if err := env.ctl.FeedPCM16(pcm(1000)); err != nil {
		t.Fatalf("FeedPCM16(1000ms): %v", err)
	}
	m, err := env.ctl.Finish()
	if err != nil {
		t.Fatalf("Finish: %v", err)
	}
	if m.Audio == nil || len(m.Audio.Chunks) != 2 || m.Audio.TotalDurationMs != 16000 {
		t.Fatalf("manifest audio = %+v, want two chunks totaling 16000ms", m.Audio)
	}

	if err := env.ctl.SetChunkMs(20000); err != nil {
		t.Fatalf("SetChunkMs(20000) after Finish: %v", err)
	}
	id = startMeeting(t, env.ctl)
	if err := env.ctl.FeedPCM16(pcm(20000)); err != nil {
		t.Fatalf("FeedPCM16(20000ms): %v", err)
	}
	f = env.loadSession(t, id)
	if len(f.Chunks) != 1 || f.Chunks[0].DurationMs != 20000 {
		t.Fatalf("chunks with 20s chunk size = %+v, want one 20000ms chunk", f.Chunks)
	}
	if _, err := env.ctl.Finish(); err != nil {
		t.Fatalf("Finish second meeting: %v", err)
	}
}

func TestStartRequiresDeviceName(t *testing.T) {
	env := newTestEnv(t)
	if _, err := env.ctl.StartMeeting(Device{}); !errors.Is(err, ErrDeviceRequired) {
		t.Fatalf("StartMeeting without device error = %v, want ErrDeviceRequired", err)
	}
	if _, err := env.ctl.StartIdeaVoice(Device{ID: "mic-1", Name: "  "}); !errors.Is(err, ErrDeviceRequired) {
		t.Fatalf("StartIdeaVoice with blank name error = %v, want ErrDeviceRequired", err)
	}
	if got := env.ctl.Snapshot(); got != (Snapshot{Phase: PhaseIdle}) {
		t.Fatalf("Snapshot after rejected start = %+v, want idle only", got)
	}
	if got := env.sessions(t); len(got) != 0 {
		t.Fatalf("sessions after rejected start = %v, want empty", got)
	}

	// While active every start still reveals the existing session.
	id := startMeeting(t, env.ctl)
	outcome, err := env.ctl.StartMeeting(Device{})
	if err != nil || outcome != RevealActive {
		t.Fatalf("StartMeeting during active = (%v, %v), want (RevealActive, nil)", outcome, err)
	}
	if got := env.ctl.Snapshot().ID; got != id {
		t.Fatalf("Snapshot ID after RevealActive = %q, want %q", got, id)
	}
}
