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

// trayIdleIcon is the template black dot macOS tints for the menu bar.
func trayIdleIcon() []byte {
	trayIdleOnce.Do(func() {
		trayIdlePNG = discPNG(color.NRGBA{R: 0, G: 0, B: 0, A: 255}, 4.5)
	})
	return trayIdlePNG
}

// trayActiveIcon is the solid #FF3B30 circle shown while recording.
func trayActiveIcon() []byte {
	trayActiveOnce.Do(func() {
		trayActivePNG = discPNG(color.NRGBA{R: 0xFF, G: 0x3B, B: 0x30, A: 255}, 8.5)
	})
	return trayActivePNG
}

func discPNG(c color.NRGBA, radius float64) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	const center = 16.0
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			dx := float64(x) + 0.5 - center
			dy := float64(y) + 0.5 - center
			coverage := radius + 0.5 - math.Sqrt(dx*dx+dy*dy)
			if coverage <= 0 {
				continue
			}
			if coverage > 1 {
				coverage = 1
			}
			img.SetNRGBA(x, y, color.NRGBA{R: c.R, G: c.G, B: c.B, A: uint8(math.Round(coverage * float64(c.A)))})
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
