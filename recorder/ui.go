package main

import (
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/history"
	"shengji/recorder/internal/settings"
	"shengji/recorder/internal/vault"
)

// appSignals is the shared state the views bind to. Signals belong to the
// main thread; code on other goroutines writes them through uiUpdate.
type appSignals struct {
	snapshot *ui.Signal[control.Snapshot]
	rows     *ui.Signal[[]history.Row]
	level    *ui.Signal[float64]
	notice   *ui.Signal[string]

	captureTab *ui.Signal[int]
	ideaText   *ui.Signal[string]
	noteText   *ui.Signal[string]
	markerText *ui.Signal[string]

	deviceID         *ui.Signal[string]
	deviceIDs        *ui.Signal[[]string]
	deviceNames      *ui.Signal[map[string]string]
	hotkeyIdea       *ui.Signal[string]
	hotkeyToggle     *ui.Signal[string]
	hotkeyMarker     *ui.Signal[string]
	openAtLogin      *ui.Signal[bool]
	chunkSeconds     *ui.Signal[string]
	permissionStatus *ui.Signal[string]
	settingsNotice   *ui.Signal[string]
	hotkeyErrors     *ui.Signal[string]
	dshURL           *ui.Signal[string]

	playing      *ui.Signal[bool]
	playingTitle *ui.Signal[string]
	playingPosMs *ui.Signal[int64]
	playingDurMs *ui.Signal[int64]

	textTitle *ui.Signal[string]
	textBody  *ui.Signal[string]
}

func newAppSignals(s settings.Settings) appSignals {
	return appSignals{
		snapshot:         ui.NewSignal(control.Snapshot{Phase: control.PhaseIdle}),
		rows:             ui.NewSignalFunc([]history.Row(nil), slices.Equal),
		level:            ui.NewSignal(-100.0),
		notice:           ui.NewSignal(""),
		captureTab:       ui.NewSignal(0),
		ideaText:         ui.NewSignal(""),
		noteText:         ui.NewSignal(""),
		markerText:       ui.NewSignal(""),
		deviceID:         ui.NewSignal(s.DeviceID),
		deviceIDs:        ui.NewSignalFunc([]string{""}, slices.Equal),
		deviceNames:      ui.NewSignalFunc(map[string]string{}, maps.Equal),
		hotkeyIdea:       ui.NewSignal(s.Hotkeys.Idea),
		hotkeyToggle:     ui.NewSignal(s.Hotkeys.ToggleMeeting),
		hotkeyMarker:     ui.NewSignal(s.Hotkeys.Marker),
		openAtLogin:      ui.NewSignal(s.OpenAtLogin),
		chunkSeconds:     ui.NewSignal(strconv.Itoa(s.ChunkSeconds)),
		permissionStatus: ui.NewSignal("尚未检查"),
		settingsNotice:   ui.NewSignal(""),
		hotkeyErrors:     ui.NewSignal(""),
		dshURL:           ui.NewSignal(s.DSHLibraryURL),
		playing:          ui.NewSignal(false),
		playingTitle:     ui.NewSignal(""),
		playingPosMs:     ui.NewSignal(int64(0)),
		playingDurMs:     ui.NewSignal(int64(0)),
		textTitle:        ui.NewSignal(""),
		textBody:         ui.NewSignal(""),
	}
}

var (
	mutedStyle   = s.Of(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	sectionStyle = s.Of(s.FontSize(13), s.FontWeight(s.Semibold))
	cardStyle    = s.Of(
		s.Width(s.Fill),
		s.Padding(12),
		s.Gap(6),
		s.Radius(10),
		s.Background(s.Palette.Surface),
	)
	recentRowStyle = s.Of(
		s.Width(s.Fill),
		s.Padding(8),
		s.Gap(2),
		s.Radius(8),
		s.Background(s.Palette.Surface),
		s.Hover(s.Background(s.Palette.SurfaceHover)),
	)
	mainColumnStyle = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Padding(16), s.Gap(10))
)

// hhmmss formats a timeline position as HH:MM:SS.
func hhmmss(ms int64) string {
	if ms < 0 {
		ms = 0
	}
	total := ms / 1000
	return fmt.Sprintf("%02d:%02d:%02d", total/3600, (total/60)%60, total%60)
}

// mmss formats a marker time as mm:ss.
func mmss(ms int64) string {
	if ms < 0 {
		ms = 0
	}
	total := ms / 1000
	return fmt.Sprintf("%02d:%02d", total/60, total%60)
}

func kindLabel(kind vault.Kind) string {
	switch kind {
	case vault.KindMeeting:
		return "会议"
	case vault.KindIdea:
		return "灵感"
	default:
		return "录音"
	}
}

// createWindows builds the four native windows. Close always hides the
// recorder's windows instead of ending anything; App.Quit still closes them
// through the quitting flag.
func (a *application) createWindows() {
	a.mainWin = mygo.NewWindow(mygo.WindowOptions{
		Title:   "声记 · 录音机",
		Width:   400,
		Height:  560,
		Content: ui.View(a.mainView),
	})
	a.mainWin.OnClose(func(e *mygo.CloseEvent) {
		if a.quitting.Load() {
			return
		}
		e.PreventDefault()
		a.mainWin.Hide()
	})

	a.settingsWin = mygo.NewWindow(mygo.WindowOptions{
		Title:   "声记 · 设置",
		Width:   420,
		Height:  460,
		Hidden:  true,
		Content: ui.View(a.settingsView),
	})
	a.settingsWin.OnClose(func(e *mygo.CloseEvent) {
		if a.quitting.Load() {
			return
		}
		e.PreventDefault()
		a.settingsWin.Hide()
	})

	a.captureWin = mygo.NewWindow(mygo.WindowOptions{
		Title:   "声记 · 记灵感",
		Width:   360,
		Height:  280,
		Hidden:  true,
		Content: ui.View(a.captureView),
	})
	a.captureWin.OnClose(func(e *mygo.CloseEvent) {
		if a.quitting.Load() {
			return
		}
		e.PreventDefault()
		a.captureWin.Hide()
	})

	a.markerWin = mygo.NewWindow(mygo.WindowOptions{
		Title:   "声记 · 添加灵感标记",
		Width:   360,
		Height:  240,
		Hidden:  true,
		Content: ui.View(a.markerView),
	})
	a.markerWin.OnClose(func(e *mygo.CloseEvent) {
		if a.quitting.Load() {
			return
		}
		e.PreventDefault()
		a.markerWin.Hide()
	})
}

func (a *application) openCapturePanel() {
	if a.captureWin == nil {
		return
	}
	a.uiUpdate(func() {
		a.sig.captureTab.Set(0)
		a.sig.ideaText.Set("")
		a.sig.noteText.Set("")
		a.captureWin.Show()
		a.captureWin.Focus()
	})
}

func (a *application) openMarkerPanel() {
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.setNotice("没有正在进行的录音")
		a.showMainWindow()
		return
	}
	if a.markerWin == nil {
		return
	}
	a.uiUpdate(func() {
		a.sig.markerText.Set("")
		a.markerWin.Show()
		a.markerWin.Focus()
	})
}

// ---- main window ----

func (a *application) mainView() {
	ui.Column().Style(mainColumnStyle).Children(func() {
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			ui.Text("声记").Style(s.FontSize(20), s.FontWeight(s.Bold))
			ui.Spacer()
			ui.Button("设置").OnClick(a.openSettingsWindow)
		})
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("记灵感").OnClick(a.onIdeaEntry)
			ui.PrimaryButton("开始会议").OnClick(a.startMeeting)
		})
		ui.Show(func() bool { return a.sig.notice.Get() != "" }, func() {
			ui.Text(a.sig.notice).Style(s.FontSize(12), s.TextColor(s.Palette.Danger))
		})
		ui.Show(func() bool { return a.sig.snapshot.Get().Phase == control.PhaseIdle }, func() {
			ui.Text("还没有开始录音。点「开始会议」录下会议，或点「记灵感」随手记一条。").Style(mutedStyle)
		})
		ui.Show(func() bool { return a.sig.snapshot.Get().Phase != control.PhaseIdle }, func() {
			a.activeControls()
		})
		ui.Show(a.sig.playing, func() { a.playbackBar() })
		ui.Show(func() bool { return a.sig.textBody.Get() != "" }, func() { a.textPanel() })
		ui.Divider()
		ui.Text("最近").Style(sectionStyle)
		ui.Show(func() bool { return len(a.sig.rows.Get()) == 0 }, func() {
			ui.Text("还没有录音").Style(mutedStyle)
		})
		ui.ScrollView().Style(s.Grow(1)).Children(func() {
			ui.Column().Style(s.Gap(6), s.Width(s.Fill)).Children(func() {
				ui.For(a.sig.rows, func(r history.Row) string { return r.ID }, func(r history.Row) {
					a.recentRow(r)
				})
			})
		})
	})
}

func (a *application) activeControls() {
	snap := a.sig.snapshot
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			ui.Text(func() string { return kindLabel(snap.Get().Kind) }).
				Style(s.FontSize(16), s.FontWeight(s.Semibold))
			ui.Spacer()
			ui.Text(func() string { return hhmmss(snap.Get().ElapsedMs) }).
				Style(s.FontSize(20), s.FontWeight(s.Bold))
		})
		ui.Meter(a.sig.level, -60, 0, nil).Label("输入电平")
		ui.Text(func() string { return "麦克风：" + snap.Get().Device.Name }).Style(mutedStyle)
		ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
			ui.Show(func() bool { return snap.Get().Phase == control.PhaseRecording }, func() {
				ui.Button("暂停").OnClick(func() { go a.pauseResume() })
			})
			ui.Show(func() bool { return snap.Get().Phase == control.PhasePaused }, func() {
				ui.Button("继续").OnClick(func() { go a.pauseResume() })
			})
			ui.Button("标重点").OnClick(a.openMarkerPanel)
			ui.Button("结束并保存").OnClick(func() { go a.finish() })
			ui.Button("取消本次录音").OnClick(func() { go a.confirmCancel() })
		})
	})
}

func (a *application) recentRow(row history.Row) {
	ui.Column().Style(recentRowStyle).Role(ui.RoleButton).OnClick(func() {
		a.onRowClick(row)
	}).Children(func() {
		ui.Row().Style(s.Gap(6), s.Align(s.Center)).Children(func() {
			ui.Text(row.CreatedAt.Local().Format("15:04")).Style(mutedStyle)
			ui.Text(row.Title).Style(s.FontSize(13), s.Grow(1), s.SingleLine(true))
			ui.Text(history.StatusLabel(row.Status)).Style(mutedStyle)
		})
	})
}

func (a *application) playbackBar() {
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			ui.Text("正在播放").Style(mutedStyle)
			ui.Text(a.sig.playingTitle).
				Style(s.FontSize(13), s.FontWeight(s.Semibold), s.Grow(1), s.SingleLine(true))
			ui.Button("停止").OnClick(a.stopPlayback)
		})
		ui.Text(func() string {
			return hhmmss(a.sig.playingPosMs.Get()) + " / " + hhmmss(a.sig.playingDurMs.Get())
		}).Style(mutedStyle)
	})
}

func (a *application) textPanel() {
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			ui.Text("便签正文").Style(mutedStyle)
			ui.Text(a.sig.textTitle).
				Style(s.FontSize(13), s.FontWeight(s.Semibold), s.Grow(1), s.SingleLine(true))
			ui.Button("关闭正文").OnClick(func() {
				a.sig.textBody.Set("")
				a.sig.textTitle.Set("")
			})
		})
		ui.Text(a.sig.textBody).Style(s.FontSize(13))
	})
}

// ---- capture panel ----

func (a *application) captureView() {
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Padding(16), s.Gap(10)).Children(func() {
		ui.Text("记灵感").Style(s.FontSize(18), s.FontWeight(s.Bold))
		ui.Segmented(a.sig.captureTab, "语音", "纯文字").Label("输入方式")
		ui.Show(func() bool { return a.sig.captureTab.Get() == 0 }, func() { a.captureVoiceView() })
		ui.Show(func() bool { return a.sig.captureTab.Get() == 1 }, func() { a.captureTextView() })
	})
}

func (a *application) captureVoiceView() {
	snap := a.sig.snapshot
	ui.Show(func() bool { return snap.Get().Phase == control.PhaseIdle }, func() {
		ui.Column().Style(s.Gap(10)).Children(func() {
			ui.Text("说下一闪而过的念头。").Style(mutedStyle)
			ui.PrimaryButton("开始录音").OnClick(func() { go a.startFlow(vault.KindIdea) })
		})
	})
	// This panel only owns the idea capture it started. While another session
	// (for example a meeting started from the tray or hotkey) is active it
	// must not offer to save or cancel that session.
	ui.Show(func() bool {
		return snap.Get().Phase != control.PhaseIdle && snap.Get().Kind != vault.KindIdea
	}, func() {
		ui.Column().Style(s.Gap(10)).Children(func() {
			ui.Text("会议正在录制").Style(s.FontSize(16), s.FontWeight(s.Semibold))
			ui.Text("这个面板只用于记灵感，不会影响正在录制的会议。").Style(mutedStyle)
			ui.Button("打开主窗口").OnClick(a.showMainWindow)
		})
	})
	ui.Show(func() bool {
		return snap.Get().Phase != control.PhaseIdle && snap.Get().Kind == vault.KindIdea
	}, func() {
		ui.Column().Style(s.Gap(8), s.Grow(1)).Children(func() {
			ui.Text(func() string { return hhmmss(snap.Get().ElapsedMs) }).
				Style(s.FontSize(22), s.FontWeight(s.Bold))
			ui.Meter(a.sig.level, -60, 0, nil).Label("输入电平")
			ui.TextArea(a.sig.ideaText).
				Placeholder("补充一句话（可选）").
				Label("补充一句话（可选）").
				Style(s.MinHeight(60), s.MaxHeight(100))
			ui.Row().Style(s.Gap(8)).Children(func() {
				ui.PrimaryButton("保存灵感").OnClick(func() {
					text := a.sig.ideaText.Peek()
					go a.saveIdea(text)
				})
				ui.Button("取消").OnClick(func() { go a.confirmCancel() })
			})
		})
	})
}

func (a *application) captureTextView() {
	blank := func() bool { return strings.TrimSpace(a.sig.noteText.Get()) == "" }
	ui.Column().Style(s.Gap(8), s.Grow(1)).Children(func() {
		ui.TextArea(a.sig.noteText).
			Placeholder("写下一个想法…").
			Label("便签内容").
			Style(s.Grow(1), s.MinHeight(120))
		ui.Show(blank, func() { ui.Text("请输入便签内容").Style(mutedStyle) })
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("保存便签").Disabled(blank).OnClick(func() {
				text := a.sig.noteText.Peek()
				go a.saveTextNote(text)
			})
			ui.Button("取消").OnClick(func() { a.captureWin.Hide() })
		})
	})
}

// ---- marker panel ----

func (a *application) markerView() {
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Padding(16), s.Gap(10)).Children(func() {
		ui.Text("添加灵感标记").Style(s.FontSize(18), s.FontWeight(s.Bold))
		ui.Text(func() string { return mmss(a.sig.snapshot.Get().ElapsedMs) }).
			Style(s.FontSize(20), s.FontWeight(s.Bold))
		ui.TextArea(a.sig.markerText).
			Placeholder("标记说明（可选）").
			Label("标记说明（可选）").
			Style(s.MinHeight(60))
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.Spacer()
			ui.Button("取消").OnClick(func() { a.markerWin.Hide() })
			ui.PrimaryButton("添加标记").OnClick(func() {
				text := a.sig.markerText.Peek()
				go a.addMarker(text)
			})
		})
	})
}
