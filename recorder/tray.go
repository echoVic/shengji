package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"log"
	"math"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"

	"shengji/recorder/internal/control"
)

var (
	trayIdleOnce   sync.Once
	trayIdlePNG    []byte
	trayActiveOnce sync.Once
	trayActivePNG  []byte
)

// The menu bar mark follows the five sound-wave bars of the app icon. It is
// deliberately all ink and no tile: macOS tints a template image to match the
// menu bar (the active recording icon stays red).
var trayBarGeometry = []struct{ x, height, width float64 }{
	{4.8, 10, 4.2},
	{10.4, 17, 4.2},
	{16, 26, 4.2},
	{21.6, 21, 4.2},
	{27.2, 13, 4.2},
}

// trayIdleIcon is the black template waveform macOS tints for the menu bar.
func trayIdleIcon() []byte {
	trayIdleOnce.Do(func() {
		trayIdlePNG = waveformPNG(color.NRGBA{R: 0, G: 0, B: 0, A: 255})
	})
	return trayIdlePNG
}

// trayActiveIcon is the red waveform shown while recording or paused.
func trayActiveIcon() []byte {
	trayActiveOnce.Do(func() {
		trayActivePNG = waveformPNG(color.NRGBA{R: 0xFF, G: 0x3B, B: 0x30, A: 255})
	})
	return trayActivePNG
}

// waveformPNG renders a 32x32 retina template image with five rounded bars.
// The coverage is the signed distance to each capsule, so the bars stay
// smooth at the 18-point menu bar size without a drawing dependency.
func waveformPNG(ink color.NRGBA) []byte {
	const center = 16.0
	img := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			coverage := 0.0
			for _, bar := range trayBarGeometry {
				d := math.Hypot(math.Abs(float64(x)+0.5-bar.x), math.Max(math.Abs(float64(y)+0.5-center)-(bar.height-bar.width)/2, 0)) - bar.width/2
				coverage = math.Max(coverage, math.Max(0, math.Min(1, 0.5-d)))
			}
			if coverage > 0 {
				img.SetNRGBA(x, y, color.NRGBA{R: ink.R, G: ink.G, B: ink.B, A: uint8(math.Round(coverage * float64(ink.A)))})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		log.Printf("声记: encode tray icon: %v", err)
		return nil
	}
	return buf.Bytes()
}

// buildTray creates the menu bar item and its menu. The active-only items
// start hidden and are shown by applyTray from the controller snapshot.
func (a *application) buildTray() {
	click := func(fn func()) func(*mygo.MenuItem, *mygo.Window) {
		return func(*mygo.MenuItem, *mygo.Window) { fn() }
	}
	a.trayStart = &mygo.MenuItem{ID: "start-meeting", Label: "开始会议", Click: click(a.startMeeting)}
	a.trayIdea = &mygo.MenuItem{ID: "idea", Label: "记灵感", Click: click(a.onIdeaEntry)}
	a.trayPause = &mygo.MenuItem{ID: "pause-resume", Label: "暂停", Hidden: true, Click: click(func() { go a.pauseResume() })}
	a.trayMarker = &mygo.MenuItem{ID: "marker", Label: "标重点", Hidden: true, Click: click(a.onMarkerHotkey)}
	a.trayFinish = &mygo.MenuItem{ID: "finish", Label: "结束并保存", Hidden: true, Click: click(func() { go a.finish() })}
	a.trayOpen = &mygo.MenuItem{ID: "open-recorder", Label: "打开录音机", Click: click(a.showMainWindow)}
	a.trayLibrary = &mygo.MenuItem{ID: "open-library", Label: "打开 DSH 录音库", Disabled: true, Click: click(a.openLibrary)}
	a.trayQuit = &mygo.MenuItem{ID: "quit", Label: "退出", Click: click(mygo.App.Quit)}

	menu := mygo.NewMenu([]*mygo.MenuItem{
		a.trayStart,
		a.trayIdea,
		a.trayPause,
		a.trayMarker,
		a.trayFinish,
		mygo.Separator(),
		a.trayOpen,
		a.trayLibrary,
		mygo.Separator(),
		updater.MenuItem(),
		mygo.Separator(),
		a.trayQuit,
	})
	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID:             "shengji",
		Icon:           trayIdleIcon(),
		IconIsTemplate: true,
		Title:          "",
		ToolTip:        "声记 · 录音机",
		Menu:           menu,
	})
	if err != nil {
		log.Printf("声记: create tray: %v", err)
		return
	}
	a.tray = tray
	a.trayIconRed = false
	a.applyTray(a.ctl.Snapshot())
}

// applyTray mirrors the snapshot into the tray title, tooltip, icon and the
// menu items. It runs on the main thread (inside refresh's uiUpdate, or in a
// settings handler).
func (a *application) applyTray(snap control.Snapshot) {
	if a.tray == nil {
		return
	}
	active := snap.Phase != control.PhaseIdle
	title := ""
	if active {
		title = hhmmss(snap.ElapsedMs)
	}
	a.tray.SetTitle(title)
	tooltip := "声记 · 录音机"
	switch snap.Phase {
	case control.PhaseRecording:
		tooltip = "声记正在录音 · " + title
	case control.PhasePaused:
		tooltip = "声记已暂停 · " + title
	}
	a.tray.SetToolTip(tooltip)

	a.trayPause.SetVisible(active)
	a.trayMarker.SetVisible(active)
	a.trayFinish.SetVisible(active)
	if snap.Phase == control.PhasePaused {
		a.trayPause.SetLabel("继续")
	} else {
		a.trayPause.SetLabel("暂停")
	}
	a.trayLibrary.SetEnabled(strings.TrimSpace(a.currentSettings().DSHLibraryURL) != "")

	if active != a.trayIconRed {
		a.trayIconRed = active
		if active {
			_ = a.tray.SetIcon(trayActiveIcon(), false)
		} else {
			_ = a.tray.SetIcon(trayIdleIcon(), true)
		}
	}
}

// openLibrary opens the configured DSH library address in the browser.
func (a *application) openLibrary() {
	url := strings.TrimSpace(a.currentSettings().DSHLibraryURL)
	if url == "" {
		return
	}
	if err := mygo.Shell.OpenExternal(url); err != nil {
		go dialogError("无法打开 DSH 录音库", err.Error())
	}
}
