package main

import (
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/history"
	"shengji/recorder/internal/settings"
	"shengji/recorder/internal/vault"
)

func viewTestApp() *application {
	a := &application{root: "/tmp/shengji-vault-test"}
	a.sig = newAppSignals(settings.Default())
	return a
}

func TestMainViewIdle(t *testing.T) {
	a := viewTestApp()
	tt := ui.NewTester(a.mainView, 400, 560)
	for _, want := range []string{"记灵感", "开始会议", "还没有录音", "设置", "最近"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestMainViewRecordingAndRows(t *testing.T) {
	a := viewTestApp()
	a.sig.snapshot.Set(control.Snapshot{
		Phase:     control.PhaseRecording,
		Kind:      vault.KindMeeting,
		ElapsedMs: 1000,
		Device:    control.Device{Name: "USB Mic"},
	})
	at := time.Date(2026, 12, 15, 15, 4, 0, 0, time.Local)
	a.sig.rows.Set([]history.Row{{
		ID:         "r-1",
		Title:      "周会",
		Kind:       vault.KindMeeting,
		InputType:  vault.InputAudio,
		CreatedAt:  at,
		DurationMs: 30000,
		Status:     history.StatusPending,
		Source:     history.SourceInbox,
	}})
	tt := ui.NewTester(a.mainView, 400, 560)
	for _, want := range []string{
		"暂停", "标重点", "结束并保存", "取消本次录音",
		"麦克风：USB Mic", "00:00:01", "周会", "待整理", "15:04",
	} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestMainViewPausedAndPlayback(t *testing.T) {
	a := viewTestApp()
	a.sig.snapshot.Set(control.Snapshot{Phase: control.PhasePaused, Kind: vault.KindIdea, ElapsedMs: 65000, Device: control.Device{Name: "内置麦克风"}})
	a.sig.playing.Set(true)
	a.sig.playingTitle.Set("灵感 · 12月15日 15:04")
	a.sig.playingPosMs.Set(15000)
	a.sig.playingDurMs.Set(60000)
	tt := ui.NewTester(a.mainView, 400, 560)
	for _, want := range []string{"继续", "灵感", "00:01:05", "停止", "00:00:15 / 00:01:00"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if tt.HasText("暂停") {
		t.Error("paused view should not offer 暂停")
	}
}

func TestSettingsView(t *testing.T) {
	a := viewTestApp()
	tt := ui.NewTester(a.settingsView, 420, 460)
	for _, want := range []string{
		"输入设备", "系统默认", "刷新设备", "保存快捷键", "请求权限", "打开系统设置",
		"录音库位置（只读）", "/tmp/shengji-vault-test", "DSH 录音库地址",
		"登录时自动启动", "分块长度（秒）", "麦克风权限", "记灵感",
	} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestCapturePanelTabs(t *testing.T) {
	a := viewTestApp()
	tt := ui.NewTester(a.captureView, 360, 280)
	if !tt.HasText("语音") || !tt.HasText("纯文字") || !tt.HasText("开始录音") {
		t.Fatalf("voice tab missing: %q", tt.Texts())
	}
	if err := tt.Click("纯文字"); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"保存便签", "请输入便签内容"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if tt.HasText("开始录音") {
		t.Error("voice view still showing after switching to text tab")
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestCapturePanelIdeaRecording(t *testing.T) {
	a := viewTestApp()
	a.sig.snapshot.Set(control.Snapshot{Phase: control.PhaseRecording, Kind: vault.KindIdea, ElapsedMs: 5000})
	tt := ui.NewTester(a.captureView, 360, 280)
	for _, want := range []string{"00:00:05", "保存灵感", "取消"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if tt.HasText("开始录音") {
		t.Error("active idea capture still offers 开始录音")
	}
}

func TestMarkerPanel(t *testing.T) {
	a := viewTestApp()
	a.sig.snapshot.Set(control.Snapshot{Phase: control.PhaseRecording, Kind: vault.KindMeeting, ElapsedMs: 61000})
	tt := ui.NewTester(a.markerView, 360, 240)
	for _, want := range []string{"添加灵感标记", "01:01", "添加标记"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestCapturePanelDuringMeetingRecordingShowsNoIdeaControls(t *testing.T) {
	a := viewTestApp()
	a.sig.snapshot.Set(control.Snapshot{
		Phase: control.PhaseRecording, Kind: vault.KindMeeting, ElapsedMs: 3000,
	})
	tt := ui.NewTester(a.captureView, 360, 280)
	if !tt.HasText("会议正在录制") || !tt.HasText("打开主窗口") {
		t.Fatalf("meeting-active capture panel missing notice: %q", tt.Texts())
	}
	for _, unwanted := range []string{"保存灵感", "取消", "开始录音"} {
		if tt.HasText(unwanted) {
			t.Errorf("capture panel offered idea control %q while a meeting is recording", unwanted)
		}
	}
	if err := tt.Click("打开主窗口"); err != nil {
		t.Fatal(err)
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked reads: %v", u)
	}
}

func TestSaveIdeaCannotFinishMeetingRecording(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	stubDeviceAndCapture(t)
	stubQuietDialogs(t)
	swap(t, &keepAwake, func(string, bool) func() { return func() {} })

	a.startFlow(vault.KindMeeting)
	if err := a.ctl.FeedPCM16(make([]byte, 32000)); err != nil {
		t.Fatal(err)
	}
	a.saveIdea("会议不是灵感")
	snap := a.ctl.Snapshot()
	if snap.Phase != control.PhaseRecording || snap.Kind != vault.KindMeeting {
		t.Fatalf("saveIdea touched the meeting session: %+v", snap)
	}
	if n := inboxCount(t, a.root); n != 0 {
		t.Fatalf("saveIdea published the meeting as an idea: inbox=%d", n)
	}
	a.cancel()
}

func TestIdeaCaptureCancelAsksForConfirmation(t *testing.T) {
	a := newTestApplication(t)
	grantMicrophone(t)
	stubDeviceAndCapture(t)
	swap(t, &keepAwake, func(string, bool) func() { return func() {} })
	asked := make(chan struct{}, 1)
	answer := make(chan int, 1)
	swap(t, &dialogMessage, func(opts mygo.MessageOptions) (mygo.MessageResult, error) {
		asked <- struct{}{}
		return mygo.MessageResult{Button: <-answer}, nil
	})
	swap(t, &dialogError, func(title, content string) { t.Errorf("unexpected dialog: %s", title) })

	a.startFlow(vault.KindIdea)
	tt := ui.NewTester(a.captureView, 360, 280)
	if err := tt.Click("取消"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-asked:
	case <-time.After(2 * time.Second):
		t.Fatal("取消 did not ask for confirmation")
	}
	answer <- 0 // 继续录音
	time.Sleep(20 * time.Millisecond)
	if snap := a.ctl.Snapshot(); snap.Phase == control.PhaseIdle {
		t.Fatal("取消 discarded the recording without confirmation")
	}
	go a.confirmCancel()
	select {
	case <-asked:
	case <-time.After(2 * time.Second):
		t.Fatal("confirmCancel did not prompt")
	}
	answer <- 1
	deadline := time.Now().Add(2 * time.Second)
	for a.ctl.Snapshot().Phase != control.PhaseIdle {
		if time.Now().After(deadline) {
			t.Fatal("confirmed cancel did not discard the idea recording")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
