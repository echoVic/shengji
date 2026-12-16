package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	mygoaudio "github.com/egoist/mygo/audio"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/history"
	"shengji/recorder/internal/hotkeys"
	"shengji/recorder/internal/platform"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/settings"
	"shengji/recorder/internal/vault"
)

// application owns the recorder: one Controller for every entry point, the
// one microphone capture feeding it, the hotkey manager and the UI signals
// shown in the native windows and the tray.
type application struct {
	ctl          *control.Controller
	root         string
	settingsPath string

	settingsMu sync.Mutex
	settings   settings.Settings

	// opMu serialises session/capture operations. Callbacks (PCM, level,
	// error) never take it: capture.Stop waits for them.
	opMu    sync.Mutex
	capture *platform.MicrophoneCapture
	wake    func()

	errCh    chan error
	doneCh   chan struct{}
	doneOnce sync.Once

	mainWin     *mygo.Window
	settingsWin *mygo.Window
	captureWin  *mygo.Window
	markerWin   *mygo.Window

	tray        *mygo.Tray
	trayStart   *mygo.MenuItem
	trayIdea    *mygo.MenuItem
	trayPause   *mygo.MenuItem
	trayMarker  *mygo.MenuItem
	trayFinish  *mygo.MenuItem
	trayOpen    *mygo.MenuItem
	trayLibrary *mygo.MenuItem
	trayQuit    *mygo.MenuItem
	trayIconRed bool

	hotkeyMgr  *hotkeys.Manager
	hotkeyErrs map[hotkeys.Action]string

	sig appSignals

	recovery []session.RecoveryReport

	quitting atomic.Bool
	starting atomic.Bool

	lastLevelNano atomic.Int64

	playbackMu sync.Mutex
	playback   *activePlayback
}

// activePlayback is the one player the main window may have at a time.
type activePlayback struct {
	player   *mygoaudio.Player
	seq      *history.SequenceReader
	reader   *playbackReader
	title    string
	duration time.Duration
}

// playbackReader closes the sequence reader at most once and closes done
// after it. mygoaudio's decoder goroutine calls Close when the player closes;
// as that goroutine is the only one reading the sequence, Close is serialised
// with every Read.
type playbackReader struct {
	seq  *history.SequenceReader
	done chan struct{}
	once sync.Once
	err  error
}

func (r *playbackReader) Close() error {
	r.once.Do(func() {
		r.err = r.seq.Close()
		close(r.done)
	})
	return r.err
}

// playbackDecoder gives the mygoaudio decoder an io.Closer. Its stream decode
// goroutine calls Close after it stops reading; Player.Close sets the stream
// closed and wakes it, whereas Player.Stop alone does not wait for it.
type playbackDecoder struct {
	mygoaudio.Decoder
	reader *playbackReader
}

func (d *playbackDecoder) Close() error { return d.reader.Close() }

// newApplication loads the vault and settings, builds the single controller
// and recovers crash-interrupted sessions. It performs no UI work so it can
// run before mygo.App.Run.
func newApplication() (*application, error) {
	root, err := vault.DefaultRoot()
	if err != nil {
		return nil, err
	}
	if err := vault.EnsureLayout(root); err != nil {
		return nil, err
	}
	settingsPath, err := settings.DefaultPath()
	if err != nil {
		return nil, err
	}
	s, err := settings.Load(settingsPath)
	if err != nil {
		return nil, err
	}
	ctl, err := control.New(control.Options{
		Root:    root,
		ChunkMs: int64(s.ChunkSeconds) * 1000,
		Now:     time.Now,
		Random:  rand.Reader,
	})
	if err != nil {
		return nil, err
	}
	a := &application{
		ctl:          ctl,
		root:         root,
		settings:     s,
		settingsPath: settingsPath,
		errCh:        make(chan error, 32),
		doneCh:       make(chan struct{}),
		hotkeyErrs:   map[hotkeys.Action]string{},
	}
	a.sig = newAppSignals(s)
	reports, err := ctl.Recover()
	if err != nil {
		return nil, err
	}
	a.recovery = reports
	return a, nil
}

func (a *application) currentSettings() settings.Settings {
	a.settingsMu.Lock()
	defer a.settingsMu.Unlock()
	return a.settings
}

// updateSettings validates, saves and then remembers next. A failure leaves
// the previous settings in place.
func (a *application) updateSettings(fn func(*settings.Settings)) error {
	a.settingsMu.Lock()
	defer a.settingsMu.Unlock()
	next := a.settings
	fn(&next)
	if err := settings.Validate(next); err != nil {
		return err
	}
	if err := settings.Save(a.settingsPath, next); err != nil {
		return err
	}
	a.settings = next
	return nil
}

// whenReady builds the windows, tray and hotkeys once the app event loop is
// alive.
func (a *application) whenReady() {
	a.sig.openAtLogin.Set(mygo.App.OpenAtLogin())
	a.createWindows()
	a.buildTray()
	a.initHotkeys()
	a.startTicker()
	a.refresh()
	a.showStartupReports()
	a.showMainWindow()
}

// uiUpdate runs fn on the main thread and asks the main window for a frame:
// signals belong to the main thread. With no window (view tests) fn runs
// directly.
func (a *application) uiUpdate(fn func()) {
	if a.mainWin == nil {
		fn()
		return
	}
	a.mainWin.Update(fn)
}

// refresh publishes the controller snapshot and the recent list.
func (a *application) refresh() {
	snap := a.ctl.Snapshot()
	rows, err := history.List(a.root)
	if err != nil {
		log.Printf("声记: list recent recordings: %v", err)
	}
	a.uiUpdate(func() {
		a.sig.snapshot.Set(snap)
		if err == nil {
			a.sig.rows.Set(rows)
			a.ensureSelection()
		}
		if snap.Phase != control.PhaseRecording {
			a.sig.level.Set(-100)
		}
		a.applyTray(snap)
	})
}

func (a *application) setNotice(text string) {
	a.uiUpdate(func() { a.sig.notice.Set(text) })
}

func (a *application) showMainWindow() {
	if a.mainWin == nil {
		return
	}
	a.mainWin.Show()
	a.mainWin.Focus()
}

// startTicker runs once: it checkpoints an active session every second,
// republishes the recent list and timer, and consumes capture errors.
func (a *application) startTicker() {
	go func() {
		t := time.NewTicker(time.Second)
		defer t.Stop()
		for {
			select {
			case <-a.doneCh:
				return
			case err := <-a.errCh:
				a.handleCaptureError(err)
			case <-t.C:
				a.tick()
			}
		}
	}()
}

func (a *application) tick() {
	snap := a.ctl.Snapshot()
	if snap.Phase != control.PhaseIdle {
		if err := a.ctl.Checkpoint(); err != nil && !errors.Is(err, control.ErrNoActiveSession) {
			log.Printf("声记: checkpoint: %v", err)
		}
	}
	a.refresh()
	a.refreshPlayback()
}

func (a *application) stopTicker() {
	a.doneOnce.Do(func() { close(a.doneCh) })
}

// ---- startup reports ----

// showStartupReports tells the user about recovered sessions and recovery
// failures. It must run after the app is ready.
func (a *application) showStartupReports() {
	chunk := a.currentSettings().ChunkSeconds
	var recovered []string
	for _, r := range a.recovery {
		if r.Err != nil {
			report := r
			go dialogError("恢复录音失败："+report.ID, report.Err.Error())
		}
		if r.Published {
			recovered = append(recovered, r.ID)
		}
	}
	if len(recovered) == 0 {
		return
	}
	var body string
	if len(recovered) == 1 {
		body = fmt.Sprintf("已恢复录音 %s。可能少了最后最多 %d 秒。点击打开声记。", recovered[0], chunk)
	} else {
		body = fmt.Sprintf("已恢复 %d 条录音（%s）。可能少了最后最多 %d 秒。点击打开声记。",
			len(recovered), strings.Join(recovered, "、"), chunk)
	}
	n := mygo.NewNotification(mygo.NotificationOptions{
		ID:    "recovered-" + recovered[0],
		Title: "已恢复录音",
		Body:  body,
	})
	n.OnClick(a.showMainWindow)
	go func() {
		if err := n.Show(); err != nil {
			log.Printf("声记: recovery notification: %v", err)
		}
	}()
}

// ---- hotkeys ----

type globalShortcutRegistrar struct{}

func (globalShortcutRegistrar) Register(accelerator string, handler func()) error {
	return mygo.GlobalShortcut.Register(accelerator, handler)
}

func (globalShortcutRegistrar) Unregister(accelerator string) error {
	mygo.GlobalShortcut.Unregister(accelerator)
	return nil
}

var hotkeyActionOrder = []hotkeys.Action{hotkeys.Idea, hotkeys.ToggleMeeting, hotkeys.Marker}

// formatHotkeyErrors returns one failure line per action, in display order.
func formatHotkeyErrors(errs map[hotkeys.Action]string) string {
	var lines []string
	for _, action := range hotkeyActionOrder {
		if msg := errs[action]; msg != "" {
			lines = append(lines, msg)
		}
	}
	return strings.Join(lines, "\n")
}

func (a *application) setHotkeyErrors(errs map[hotkeys.Action]string) {
	a.hotkeyErrs = errs
	text := formatHotkeyErrors(errs)
	a.sig.hotkeyErrors.Set(text)
	a.sig.notice.Set(text)
}

// initHotkeys registers the three global shortcuts and reports every
// failure in the main window notice, the settings page and a notification.
func (a *application) initHotkeys() {
	a.hotkeyMgr = hotkeys.New(globalShortcutRegistrar{}, map[hotkeys.Action]func(){
		hotkeys.Idea:          a.onIdeaEntry,
		hotkeys.ToggleMeeting: a.onToggleMeetingHotkey,
		hotkeys.Marker:        a.onMarkerHotkey,
	})
	errs := a.hotkeyMgr.Apply(a.currentSettings().Hotkeys)
	a.setHotkeyErrors(errs)
	if text := formatHotkeyErrors(errs); text != "" {
		n := mygo.NewNotification(mygo.NotificationOptions{
			Title: "快捷键注册失败",
			Body:  text,
		})
		go func() {
			if err := n.Show(); err != nil {
				log.Printf("声记: hotkey notification: %v", err)
			}
		}()
	}
}

func (a *application) onIdeaEntry() {
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.openCapturePanel()
		return
	}
	a.openMarkerPanel()
}

func (a *application) onToggleMeetingHotkey() {
	snap := a.ctl.Snapshot()
	switch {
	case snap.Phase == control.PhaseIdle:
		go a.startFlow(vault.KindMeeting)
	case snap.Kind == vault.KindMeeting:
		go a.finish()
	default:
		a.showMainWindow()
	}
}

func (a *application) onMarkerHotkey() {
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.setNotice("没有正在进行的录音")
		a.showMainWindow()
		return
	}
	a.openMarkerPanel()
}

// startMeeting is the shared "开始会议" entry point.
func (a *application) startMeeting() {
	go a.startFlow(vault.KindMeeting)
}

// ---- quit flow ----

func (a *application) onBeforeQuit(e *mygo.QuitEvent) {
	if e.SessionEnding {
		a.quitting.Store(true)
		a.sessionEndingShutdown()
		return
	}
	if a.quitting.Load() {
		return
	}
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.quitting.Store(true)
		return
	}
	e.PreventDefault()
	go a.promptQuit()
}

// sessionEndingShutdown makes the best effort to finish and publish the
// active recording before the OS ends the session. It cannot be cancelled.
func (a *application) sessionEndingShutdown() {
	a.opMu.Lock()
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	if a.ctl.Snapshot().Phase != control.PhaseIdle {
		if _, err := a.ctl.Finish(); err != nil {
			log.Printf("声记: finish before session end: %v", err)
		}
	}
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.refresh()
}

func (a *application) promptQuit() {
	res, err := dialogMessage(mygo.MessageOptions{
		Type:               mygo.MessageQuestion,
		Message:            "正在录音，仍要退出吗？",
		Detail:             "请选择结束并保存，或取消本次录音。",
		Buttons:            []string{"取消", "结束并保存", "取消本次录音"},
		DestructiveButtons: []int{2},
		CancelButton:       0,
	})
	if err != nil {
		log.Printf("声记: quit prompt: %v", err)
		return
	}
	switch res.Button {
	case 1:
		a.finishForQuit()
	case 2:
		a.cancelForQuit()
	}
}

func (a *application) finishForQuit() {
	a.opMu.Lock()
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.opMu.Unlock()
		a.quitting.Store(true)
		a.refresh()
		mygo.App.Quit()
		return
	}
	_, err := a.ctl.Finish()
	if err != nil {
		a.opMu.Unlock()
		a.refresh()
		if errors.Is(err, control.ErrNoAudio) {
			dialogError("没有录到声音", "这次录音没有可以保存的声音。请选择「取消本次录音」后再退出。")
		} else {
			dialogError("无法结束录音", err.Error())
		}
		return
	}
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.quitting.Store(true)
	a.refresh()
	mygo.App.Quit()
}

func (a *application) cancelForQuit() {
	a.opMu.Lock()
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	if a.ctl.Snapshot().Phase != control.PhaseIdle {
		_ = a.ctl.Cancel()
	}
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.quitting.Store(true)
	a.refresh()
	mygo.App.Quit()
}

func (a *application) releaseWakeLocked() {
	if a.wake != nil {
		a.wake()
		a.wake = nil
	}
}

// ---- playback of recent recordings ----

func (a *application) onRowClick(row history.Row) {
	if row.InputType == vault.InputText {
		a.showRowText(row)
		return
	}
	a.playRow(row)
}

func (a *application) playRow(row history.Row) {
	pb, err := history.PlaybackFor(a.root, row)
	if err != nil {
		if errors.Is(err, history.ErrNoPlayback) {
			a.showRowText(row)
			return
		}
		dialogError("无法播放", err.Error())
		return
	}
	seq, err := history.NewSequenceReader(pb)
	if err != nil {
		dialogError("无法播放", err.Error())
		return
	}
	dec, _, err := mygoaudio.NewDecoder(seq)
	if err != nil {
		_ = seq.Close()
		dialogError("无法播放", err.Error())
		return
	}
	reader := &playbackReader{seq: seq, done: make(chan struct{})}
	player := mygoaudio.NewPlayer(&playbackDecoder{Decoder: dec, reader: reader})
	// Only one player at a time.
	a.stopPlayback()
	p := &activePlayback{
		player:   player,
		seq:      seq,
		reader:   reader,
		title:    row.Title,
		duration: time.Duration(pb.TotalMs) * time.Millisecond,
	}
	a.playbackMu.Lock()
	a.playback = p
	a.playbackMu.Unlock()
	player.OnEnd(func() { a.playbackEnded(p) })
	player.Play()
	a.sig.playingTitle.Set(row.Title)
	a.sig.playingPosMs.Set(0)
	a.sig.playingDurMs.Set(p.duration.Milliseconds())
	a.sig.playing.Set(true)
}

// stopPlayback stops the player, lets the decoder goroutine stop reading
// and close the sequence reader, then waits for that close before returning.
// Closing the reader right after Stop would race with an in-flight Read.
func (a *application) stopPlayback() {
	a.playbackMu.Lock()
	p := a.playback
	a.playback = nil
	a.playbackMu.Unlock()
	if p == nil {
		return
	}
	p.player.Stop()
	p.player.Close()
	<-p.reader.done
	_ = p.seq.Close() // idempotent; the decoder goroutine closed it above
	a.sig.playing.Set(false)
}

func (a *application) playbackEnded(p *activePlayback) {
	a.playbackMu.Lock()
	if a.playback != p {
		a.playbackMu.Unlock()
		return
	}
	a.playback = nil
	a.playbackMu.Unlock()
	playErr := p.player.Err()
	p.player.Close()
	<-p.reader.done
	_ = p.seq.Close()
	dur := p.duration.Milliseconds()
	a.uiUpdate(func() {
		a.sig.playing.Set(false)
		a.sig.playingPosMs.Set(dur)
	})
	if playErr != nil {
		dialogError("播放出错", playErr.Error())
	}
}

// refreshPlayback publishes the player position once a second.
func (a *application) refreshPlayback() {
	a.playbackMu.Lock()
	p := a.playback
	if p == nil {
		a.playbackMu.Unlock()
		return
	}
	pos := p.player.Position().Milliseconds()
	dur := p.duration.Milliseconds()
	a.playbackMu.Unlock()
	a.uiUpdate(func() {
		a.sig.playingPosMs.Set(pos)
		a.sig.playingDurMs.Set(dur)
	})
}

// ---- text notes shown by the recent list ----

func (a *application) showRowText(row history.Row) {
	text, err := readRowText(a.root, row)
	if err != nil {
		dialogError("无法读取便签", err.Error())
		return
	}
	if strings.TrimSpace(text) == "" {
		text = "（没有文字内容）"
	}
	a.sig.textTitle.Set(row.Title)
	a.sig.textBody.Set(text)
}

func readRowText(root string, row history.Row) (string, error) {
	switch row.Source {
	case history.SourceSession:
		f, err := session.Load(root, row.ID)
		if err != nil {
			return "", err
		}
		return f.Text, nil
	case history.SourceInbox:
		return readManifestText(filepath.Join(vault.InboxDir(root), row.ID, "manifest.json"))
	case history.SourceLibrary:
		return readManifestText(filepath.Join(vault.LibraryDir(root), row.ID, "source", "manifest.json"))
	default:
		return "", fmt.Errorf("unknown row source %q", row.Source)
	}
}

func readManifestText(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	var m vault.Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return "", err
	}
	return m.Text, nil
}
