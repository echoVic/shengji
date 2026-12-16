package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/permissionflow"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/history"
	"shengji/recorder/internal/hotkeys"
	"shengji/recorder/internal/platform"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/settings"
	"shengji/recorder/internal/vault"
)

// swap replaces a package-level boundary for the duration of a test.
func swap[T any](t *testing.T, p *T, v T) {
	t.Helper()
	old := *p
	*p = v
	t.Cleanup(func() { *p = old })
}

func newTestApplication(t *testing.T) *application {
	t.Helper()
	root := t.TempDir()
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatal(err)
	}
	s := settings.Default()
	s.DeviceID = "mic-1"
	s.DeviceName = "USB Mic"
	ctl, err := control.New(control.Options{
		Root:    root,
		ChunkMs: int64(s.ChunkSeconds) * 1000,
		Now:     time.Now,
		Random:  rand.Reader,
	})
	if err != nil {
		t.Fatal(err)
	}
	a := &application{
		ctl:          ctl,
		root:         root,
		settings:     s,
		settingsPath: filepath.Join(t.TempDir(), "settings.json"),
		errCh:        make(chan error, 32),
		doneCh:       make(chan struct{}),
		hotkeyErrs:   map[hotkeys.Action]string{},
	}
	a.sig = newAppSignals(s)
	return a
}

func grantMicrophone(t *testing.T) {
	t.Helper()
	swap(t, &checkPermission, func(permissionflow.Permission) (permissionflow.Status, error) {
		return permissionflow.Granted, nil
	})
}

func stubDeviceAndCapture(t *testing.T) (*int, *[]string) {
	t.Helper()
	swap(t, &listMicrophones, func() ([]platform.InputDevice, error) {
		return []platform.InputDevice{{ID: "mic-1", Name: "USB Mic", IsDefault: true}}, nil
	})
	starts := 0
	var startedIDs []string
	swap(t, &startMicrophoneCapture, func(id string, cb platform.CaptureCallbacks) (*platform.MicrophoneCapture, error) {
		starts++
		startedIDs = append(startedIDs, id)
		return nil, nil
	})
	return &starts, &startedIDs
}

func stubQuietDialogs(t *testing.T) (*[]string, *[]mygo.MessageOptions) {
	t.Helper()
	var errs []string
	var messages []mygo.MessageOptions
	swap(t, &dialogError, func(title, content string) {
		errs = append(errs, title)
	})
	swap(t, &dialogMessage, func(opts mygo.MessageOptions) (mygo.MessageResult, error) {
		messages = append(messages, opts)
		return mygo.MessageResult{Button: 0}, nil
	})
	return &errs, &messages
}

func inboxCount(t *testing.T, root string) int {
	t.Helper()
	entries, err := os.ReadDir(vault.InboxDir(root))
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range entries {
		if e.IsDir() {
			n++
		}
	}
	return n
}

func TestStartPauseResumeFinishPublishes(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	starts, ids := stubDeviceAndCapture(t)
	errs, _ := stubQuietDialogs(t)
	releases := 0
	swap(t, &keepAwake, func(string, bool) func() {
		return func() { releases++ }
	})

	a.startFlow(vault.KindMeeting)
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseRecording || snap.Kind != vault.KindMeeting {
		t.Fatalf("after start: %+v", snap)
	}
	if a.sig.snapshot.Peek().Phase != control.PhaseRecording {
		t.Fatalf("snapshot signal not refreshed: %+v", a.sig.snapshot.Peek())
	}
	if len(*errs) != 0 {
		t.Fatalf("unexpected dialogs: %v", *errs)
	}

	if err := a.ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}

	a.pauseResume()
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhasePaused {
		t.Fatalf("after pause: %+v", snap)
	}
	a.pauseResume()
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseRecording {
		t.Fatalf("after resume: %+v", snap)
	}
	if *starts != 2 || (*ids)[0] != "mic-1" || (*ids)[1] != "mic-1" {
		t.Fatalf("capture starts = %d ids = %v", *starts, *ids)
	}

	if err := a.ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}
	a.finish()
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("after finish: %+v", snap)
	}
	if releases != 1 {
		t.Fatalf("wake released %d times, want 1", releases)
	}
	if n := inboxCount(t, a.root); n != 1 {
		t.Fatalf("inbox entries = %d, want 1", n)
	}
	if len(*errs) != 0 {
		t.Fatalf("unexpected dialogs: %v", *errs)
	}
}

func TestStartPermissionDeniedOpensSettingsOnly(t *testing.T) {
	a := newTestApplication(t)
	swap(t, &checkPermission, func(permissionflow.Permission) (permissionflow.Status, error) {
		return permissionflow.Denied, nil
	})
	swap(t, &requestPermission, func(context.Context, permissionflow.Permission) (permissionflow.Status, error) {
		return permissionflow.Denied, nil
	})
	opened := 0
	swap(t, &openPermissionSettings, func(permissionflow.Permission) error {
		opened++
		return nil
	})
	captureStarted := false
	swap(t, &startMicrophoneCapture, func(string, platform.CaptureCallbacks) (*platform.MicrophoneCapture, error) {
		captureStarted = true
		return nil, nil
	})
	errs, messages := stubQuietDialogs(t)

	a.startFlow(vault.KindMeeting)
	if len(*messages) != 1 {
		t.Fatalf("permission dialogs = %d, want 1", len(*messages))
	}
	buttons := (*messages)[0].Buttons
	if len(buttons) != 2 || buttons[0] != "打开系统设置" || buttons[1] != "取消" {
		t.Fatalf("permission buttons = %v", buttons)
	}
	if opened != 1 {
		t.Fatalf("open settings calls = %d, want 1", opened)
	}
	if captureStarted {
		t.Fatal("capture started without permission")
	}
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("session left behind: %+v", snap)
	}
	if len(*errs) != 0 {
		t.Fatalf("unexpected error dialogs: %v", *errs)
	}
}

func TestMissingDeviceNeverFallsBack(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	swap(t, &listMicrophones, func() ([]platform.InputDevice, error) {
		return []platform.InputDevice{{ID: "other", Name: "Built-in", IsDefault: true}}, nil
	})
	captureStarted := false
	swap(t, &startMicrophoneCapture, func(string, platform.CaptureCallbacks) (*platform.MicrophoneCapture, error) {
		captureStarted = true
		return nil, nil
	})
	errs, _ := stubQuietDialogs(t)

	a.startFlow(vault.KindMeeting)
	if len(*errs) != 1 || !strings.Contains((*errs)[0], "找不到已选的麦克风") {
		t.Fatalf("error dialogs = %v", *errs)
	}
	if captureStarted {
		t.Fatal("missing saved device fell back to another microphone")
	}
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("session left behind: %+v", snap)
	}
}

func TestCaptureStartFailureCancelsSession(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	swap(t, &listMicrophones, func() ([]platform.InputDevice, error) {
		return []platform.InputDevice{{ID: "mic-1", Name: "USB Mic"}}, nil
	})
	swap(t, &startMicrophoneCapture, func(string, platform.CaptureCallbacks) (*platform.MicrophoneCapture, error) {
		return nil, errors.New("cannot open input")
	})
	errs, _ := stubQuietDialogs(t)
	kept := 0
	swap(t, &keepAwake, func(string, bool) func() {
		kept++
		return func() {}
	})

	a.startFlow(vault.KindMeeting)
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("session leaked after capture failure: %+v", snap)
	}
	if len(*errs) != 1 || (*errs)[0] != "无法开始录音" {
		t.Fatalf("dialogs = %v", *errs)
	}
	if kept != 0 {
		t.Fatalf("keep awake called %d times after capture failure", kept)
	}
	if n := inboxCount(t, a.root); n != 0 {
		t.Fatalf("inbox entries = %d, want 0", n)
	}
}

func TestFinishWithoutAudioKeepsPausedUntilCancel(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	stubDeviceAndCapture(t)
	errs, _ := stubQuietDialogs(t)
	releases := 0
	swap(t, &keepAwake, func(string, bool) func() { return func() { releases++ } })

	a.startFlow(vault.KindMeeting)
	a.finish()
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhasePaused {
		t.Fatalf("phase after silent finish = %+v, want paused", snap)
	}
	if len(*errs) != 1 || (*errs)[0] != "没有录到声音" {
		t.Fatalf("dialogs = %v", *errs)
	}
	if releases != 0 {
		t.Fatal("wake released while still paused")
	}
	a.cancel()
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("phase after cancel = %+v", snap)
	}
	if releases != 1 {
		t.Fatalf("wake releases = %d, want 1", releases)
	}
	if n := inboxCount(t, a.root); n != 0 {
		t.Fatalf("inbox entries = %d, want 0", n)
	}
}

func TestCaptureErrorPublishesPartialRecording(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	stubDeviceAndCapture(t)
	errs, _ := stubQuietDialogs(t)
	releases := 0
	swap(t, &keepAwake, func(string, bool) func() { return func() { releases++ } })

	a.startFlow(vault.KindMeeting)
	if err := a.ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}
	a.handleCaptureError(errors.New("microphone disconnected"))
	if snap := a.ctl.Snapshot(); snap.Phase != control.PhaseIdle {
		t.Fatalf("phase after capture error = %+v, want idle", snap)
	}
	if releases != 1 {
		t.Fatalf("wake releases = %d, want 1", releases)
	}
	if len(*errs) != 1 || (*errs)[0] != "麦克风录音中断" {
		t.Fatalf("dialogs = %v", *errs)
	}
	if n := inboxCount(t, a.root); n != 1 {
		t.Fatalf("inbox entries after capture error = %d, want 1", n)
	}
}

func TestJSONShortcutFailureText(t *testing.T) {
	a := newTestApplication(t)
	reg := &fakeRegistrar{fail: a.settings.Hotkeys.Idea}
	a.hotkeyMgr = hotkeys.New(reg, nil)

	a.saveHotkeys()
	want := a.settings.Hotkeys.Idea
	if !strings.Contains(a.sig.hotkeyErrors.Peek(), want) ||
		!strings.Contains(a.sig.hotkeyErrors.Peek(), "快捷键注册失败") {
		t.Fatalf("hotkey errors = %q", a.sig.hotkeyErrors.Peek())
	}
	if a.sig.notice.Peek() != a.sig.hotkeyErrors.Peek() {
		t.Fatalf("main notice %q != settings errors %q", a.sig.notice.Peek(), a.sig.hotkeyErrors.Peek())
	}
	raw, err := os.ReadFile(a.settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var saved settings.Settings
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Hotkeys.Idea != want {
		t.Fatalf("saved hotkey = %q, want %q", saved.Hotkeys.Idea, want)
	}

	// Fix the accelerator: the returned error text clears again.
	reg.fail = ""
	a.saveHotkeys()
	if a.sig.hotkeyErrors.Peek() != "" || a.sig.notice.Peek() != "" {
		t.Fatalf("errors did not clear: %q / %q", a.sig.hotkeyErrors.Peek(), a.sig.notice.Peek())
	}
}

type fakeRegistrar struct{ fail string }

func (r *fakeRegistrar) Register(acc string, handler func()) error {
	if acc == r.fail {
		return errors.New("already in use")
	}
	return nil
}
func (r *fakeRegistrar) Unregister(string) error { return nil }

func TestChunkSecondsChangeOnlyWhenIdle(t *testing.T) {
	a := newTestApplication(t)
	a.sig.chunkSeconds.Set("45")
	a.onChunkSecondsChange()
	if got := a.currentSettings().ChunkSeconds; got != 45 {
		t.Fatalf("chunk seconds = %d, want 45", got)
	}
	raw, err := os.ReadFile(a.settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"chunkSeconds": 45`) {
		t.Fatalf("settings file does not contain the new chunk length: %s", raw)
	}

	if _, err := a.ctl.StartMeeting(control.Device{ID: "mic-1", Name: "USB Mic"}); err != nil {
		t.Fatal(err)
	}
	a.sig.chunkSeconds.Set("15")
	a.onChunkSecondsChange()
	if got := a.currentSettings().ChunkSeconds; got != 45 {
		t.Fatalf("active chunk change was saved: %d", got)
	}
	if a.sig.chunkSeconds.Peek() != "45" {
		t.Fatalf("chunk selection not reverted: %q", a.sig.chunkSeconds.Peek())
	}
	if got := a.sig.settingsNotice.Peek(); got != "请先结束当前录音" {
		t.Fatalf("active chunk notice = %q", got)
	}
	_ = a.ctl.Cancel()
}

func TestTrayIconsAndTimers(t *testing.T) {
	if got := hhmmss(3723000); got != "01:02:03" {
		t.Fatalf("hhmmss = %q", got)
	}
	if got := mmss(125000); got != "02:05" {
		t.Fatalf("mmss = %q", got)
	}
	if kindLabel(vault.KindMeeting) != "会议" || kindLabel(vault.KindIdea) != "灵感" {
		t.Fatal("kind labels")
	}
	for name, data := range map[string][]byte{"active": trayActiveIcon(), "idle": trayIdleIcon()} {
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("%s icon: %v", name, err)
		}
		if b := img.Bounds(); b.Dx() != 32 || b.Dy() != 32 {
			t.Fatalf("%s icon size = %v", name, b)
		}
		r, g, bl, a := img.At(16, 16).RGBA()
		if a == 0 {
			t.Fatalf("%s icon center is transparent", name)
		}
		if name == "active" && (uint8(r>>8) != 0xFF || uint8(g>>8) != 0x3B || uint8(bl>>8) != 0x30) {
			t.Fatalf("active icon center = %02x%02x%02x", r>>8, g>>8, bl>>8)
		}
		if name == "idle" && (r != 0 || g != 0 || bl != 0) {
			t.Fatalf("idle icon is not black: %02x%02x%02x", r>>8, g>>8, bl>>8)
		}
		if name == "idle" {
			if got := trayInkRuns(img, 16); got != 5 {
				t.Fatalf("tray icon middle row has %d bars, want 5", got)
			}
			if got := trayInkRuns(img, 4); got != 1 {
				t.Fatalf("tray icon top row has %d bars, want only the center bar", got)
			}
		}
	}
}

// trayInkRuns counts separate inked segments on one scanline of a tray icon.
func trayInkRuns(img image.Image, y int) int {
	runs, inked := 0, false
	for x := img.Bounds().Min.X; x < img.Bounds().Max.X; x++ {
		_, _, _, a := img.At(x, y).RGBA()
		on := a > 0x8000
		if on && !inked {
			runs++
		}
		inked = on
	}
	return runs
}

func TestReadRowTextForTextNote(t *testing.T) {
	a := newTestApplication(t)
	if _, err := a.ctl.SaveTextNote("买牛奶\n以及面包"); err != nil {
		t.Fatal(err)
	}
	rows, err := history.List(a.root)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].InputType != vault.InputText {
		t.Fatalf("rows = %+v", rows)
	}
	text, err := readRowText(a.root, rows[0])
	if err != nil {
		t.Fatal(err)
	}
	if text != "买牛奶\n以及面包" {
		t.Fatalf("text = %q", text)
	}
	a.showRowText(rows[0])
	if a.sig.textBody.Peek() != "买牛奶\n以及面包" || a.sig.textTitle.Peek() != rows[0].Title {
		t.Fatalf("text signals = %q / %q", a.sig.textTitle.Peek(), a.sig.textBody.Peek())
	}
}

// A second launch must be turned away by the single-instance lock before
// newApplication runs control.Recover: otherwise it would repair and publish
// the first instance's still-recording session.
func TestSecondInstanceDoesNotRecoverLiveSession(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	root, err := vault.DefaultRoot()
	if err != nil {
		t.Fatal(err)
	}
	if err := vault.EnsureLayout(root); err != nil {
		t.Fatal(err)
	}
	s := settings.Default()
	ctl, err := control.New(control.Options{
		Root:    root,
		ChunkMs: int64(s.ChunkSeconds) * 1000,
		Now:     time.Now,
		Random:  rand.Reader,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ctl.StartMeeting(control.Device{ID: "mic-1", Name: "USB Mic"}); err != nil {
		t.Fatal(err)
	}
	if err := ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}
	id := ctl.Snapshot().ID
	if id == "" {
		t.Fatal("no live session id")
	}
	tempPath := filepath.Join(session.AudioDir(root, id), ".000001.wav.tmp")
	if _, err := os.Stat(tempPath); err != nil {
		t.Fatalf("first instance's live temp chunk: %v", err)
	}

	oldLock := requestSingleInstanceLock
	requestSingleInstanceLock = func() bool { return false }
	t.Cleanup(func() { requestSingleInstanceLock = oldLock })

	run() // second launch: lock refused, so it must return before recovery

	if _, err := os.Stat(tempPath); err != nil {
		t.Fatalf("second launch touched the live session's temp chunk: %v", err)
	}
	if _, err := os.Stat(filepath.Join(session.Dir(root, id), "session.json")); err != nil {
		t.Fatalf("second launch removed the live session: %v", err)
	}
	if n := inboxCount(t, root); n != 0 {
		t.Fatalf("second launch published %d inbox entries: recovery ran before the lock", n)
	}
	live, err := session.Load(root, id)
	if err != nil {
		t.Fatal(err)
	}
	if live.State != session.StateRecording {
		t.Fatalf("live session state = %q, want recording", live.State)
	}
}

// stopPlayback must not close the sequence reader while mygoaudio's decoder
// goroutine can still be reading it. Run with -race.
func TestStopPlaybackDoesNotRaceWithDecoder(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	stubDeviceAndCapture(t)
	stubQuietDialogs(t)
	swap(t, &keepAwake, func(string, bool) func() { return func() {} })

	a.startFlow(vault.KindMeeting)
	if err := a.ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}
	a.finish()
	rows, err := history.List(a.root)
	if err != nil {
		t.Fatal(err)
	}
	var row *history.Row
	for i := range rows {
		if rows[i].InputType == vault.InputAudio {
			row = &rows[i]
			break
		}
	}
	if row == nil {
		t.Fatalf("no audio row after finish: %+v", rows)
	}

	for i := 0; i < 20; i++ {
		a.playRow(*row)
		a.playbackMu.Lock()
		p := a.playback
		a.playbackMu.Unlock()
		if p == nil {
			t.Fatal("playRow did not set a playback")
		}
		a.stopPlayback()
		if _, err := p.seq.Read(make([]byte, 2)); !errors.Is(err, os.ErrClosed) {
			t.Fatalf("sequence reader still open after stop: err=%v", err)
		}
		if p.player.Playing() {
			t.Fatal("player still playing after stopPlayback")
		}
	}
}
