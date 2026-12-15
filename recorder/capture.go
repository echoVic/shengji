package main

import (
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/permissionflow"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/platform"
	"shengji/recorder/internal/vault"
)

// The system boundaries of capture.go are variables so view/flow tests can
// replace them without a microphone, a hotkey or a dialog.
var (
	checkPermission        = permissionflow.Check
	requestPermission      = permissionflow.Request
	openPermissionSettings = permissionflow.OpenSettings
	dialogError            = mygo.Dialog.Error
	dialogMessage          = mygo.Dialog.Message
	listMicrophones        = platform.ListMicrophones
	resolveDevice          = platform.ResolveDevice
	startMicrophoneCapture = platform.StartMicrophoneCapture
	keepAwake              = func(reason string, display bool) func() {
		return mygo.Power.KeepAwake(reason, display)
	}
)

// deviceForRecording resolves the saved microphone. A missing saved device is
// an error: it never falls back to the system default.
func (a *application) deviceForRecording() (platform.InputDevice, error) {
	devices, err := listMicrophones()
	if err != nil {
		return platform.InputDevice{}, err
	}
	return resolveDevice(devices, a.currentSettings().DeviceID)
}

// reportDeviceError tells the user why recording could not start and opens
// the recorder's settings so a device can be chosen.
func (a *application) reportDeviceError(err error) {
	title := "无法使用麦克风"
	detail := err.Error()
	switch {
	case errors.Is(err, platform.ErrDeviceNotFound):
		title = "找不到已选的麦克风"
		detail = "已选择的麦克风不在可用设备列表中，不会改用其它设备。请在设置里重新选择输入设备。\n\n" + err.Error()
	case errors.Is(err, platform.ErrNoDevice):
		title = "没有可用的麦克风"
		detail = "请连接麦克风后再试。\n\n" + err.Error()
	}
	dialogError(title, detail)
	a.openSettingsWindow()
}

// startFlow is the one path to begin audio: it checks permission first
// (Check -> Request -> a dialog offering system settings), resolves the saved
// device, starts the controller session and only then starts capture. The
// controller is the single authority: if any session is active the main
// window is shown instead.
func (a *application) startFlow(kind vault.Kind) {
	if a.ctl.Snapshot().Phase != control.PhaseIdle {
		a.showMainWindow()
		return
	}
	if !a.starting.CompareAndSwap(false, true) {
		a.showMainWindow()
		return
	}
	defer a.starting.Store(false)

	status, err := checkPermission(permissionflow.Microphone)
	if err != nil {
		log.Printf("声记: check microphone permission: %v", err)
	}
	if status != permissionflow.Granted {
		status, err = requestPermission(context.Background(), permissionflow.Microphone)
		if err != nil {
			log.Printf("声记: request microphone permission: %v", err)
		}
		if status != permissionflow.Granted {
			res, msgErr := dialogMessage(mygo.MessageOptions{
				Type:         mygo.MessageWarning,
				Message:      "需要麦克风权限",
				Detail:       "声记只在你主动开始录音时使用麦克风。请在系统设置中允许「声记」访问麦克风，然后回到声记重试。",
				Buttons:      []string{"打开系统设置", "取消"},
				CancelButton: 1,
			})
			if msgErr == nil && res.Button == 0 {
				if err := openPermissionSettings(permissionflow.Microphone); err != nil {
					log.Printf("声记: open microphone settings: %v", err)
				}
			}
			return
		}
	}

	device, err := a.deviceForRecording()
	if err != nil {
		a.reportDeviceError(err)
		return
	}

	a.opMu.Lock()
	if a.ctl.Snapshot().Phase != control.PhaseIdle {
		a.opMu.Unlock()
		a.showMainWindow()
		return
	}
	cd := control.Device{ID: device.ID, Name: device.Name}
	var outcome control.StartOutcome
	if kind == vault.KindIdea {
		outcome, err = a.ctl.StartIdeaVoice(cd)
	} else {
		outcome, err = a.ctl.StartMeeting(cd)
	}
	if err != nil {
		a.opMu.Unlock()
		a.refresh()
		dialogError("无法开始录音", err.Error())
		return
	}
	if outcome != control.Started {
		a.opMu.Unlock()
		a.showMainWindow()
		return
	}
	capture, captureErr := startMicrophoneCapture(device.ID, a.captureCallbacks())
	if captureErr != nil {
		// Never leave a session behind when its capture could not start.
		_ = a.ctl.Cancel()
		a.opMu.Unlock()
		a.refresh()
		dialogError("无法开始录音", captureErr.Error())
		return
	}
	a.capture = capture
	a.wake = keepAwake("声记正在录音", false)
	a.opMu.Unlock()
	a.refresh()
}

func (a *application) captureCallbacks() platform.CaptureCallbacks {
	return platform.CaptureCallbacks{
		PCM: func(pcm []byte) {
			if err := a.ctl.FeedPCM16(pcm); err != nil && !errors.Is(err, control.ErrNotRecording) {
				a.reportCaptureError(err)
			}
		},
		Level: func(db float64) {
			a.setLevel(db)
		},
		Error: func(err error) {
			a.reportCaptureError(err)
		},
	}
}

// reportCaptureError hands an error to the ticker goroutine. It never blocks
// the capture callback; a full queue means an error is already pending.
func (a *application) reportCaptureError(err error) {
	if err == nil {
		return
	}
	select {
	case a.errCh <- err:
	default:
		log.Printf("声记: capture error queue full, dropping: %v", err)
	}
}

// setLevel throttles level updates to about 20 per second and posts them to
// the main thread.
func (a *application) setLevel(db float64) {
	now := time.Now().UnixNano()
	last := a.lastLevelNano.Load()
	if now-last < int64(50*time.Millisecond) {
		return
	}
	a.lastLevelNano.Store(now)
	if db < -100 {
		db = -100
	}
	if db > 0 {
		db = 0
	}
	value := db
	a.uiUpdate(func() { a.sig.level.Set(value) })
}

// pauseResume pauses a recording or continues a paused one.
func (a *application) pauseResume() {
	a.opMu.Lock()
	snap := a.ctl.Snapshot()
	switch snap.Phase {
	case control.PhaseRecording:
		if err := a.ctl.Pause(); err != nil {
			a.opMu.Unlock()
			a.refresh()
			dialogError("无法暂停", err.Error())
			return
		}
		if a.capture != nil {
			a.capture.Stop()
			a.capture = nil
		}
	case control.PhasePaused:
		device, err := a.deviceForRecording()
		if err != nil {
			a.opMu.Unlock()
			a.reportDeviceError(err)
			return
		}
		if err := a.ctl.Resume(); err != nil {
			a.opMu.Unlock()
			a.refresh()
			dialogError("无法继续录音", err.Error())
			return
		}
		capture, err := startMicrophoneCapture(device.ID, a.captureCallbacks())
		if err != nil {
			// Back to paused; nothing was captured after the resume.
			_ = a.ctl.Pause()
			a.opMu.Unlock()
			a.refresh()
			dialogError("无法继续录音", err.Error())
			return
		}
		a.capture = capture
	default:
		a.opMu.Unlock()
		return
	}
	a.opMu.Unlock()
	a.refresh()
}

// finish stops capture, seals and publishes the recording.
func (a *application) finish() {
	a.opMu.Lock()
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.opMu.Unlock()
		return
	}
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	_, err := a.ctl.Finish()
	if err != nil {
		a.opMu.Unlock()
		a.refresh()
		if errors.Is(err, control.ErrNoAudio) {
			dialogError("没有录到声音", "这次录音没有可以保存的声音。可以取消本次录音后再试。")
		} else {
			dialogError("无法结束录音", err.Error())
		}
		return
	}
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.refresh()
}

// cancel stops capture, discards the active session and releases KeepAwake.
func (a *application) cancel() {
	a.opMu.Lock()
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.opMu.Unlock()
		return
	}
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	_ = a.ctl.Cancel()
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.refresh()
}

// confirmCancel asks before discarding a recording.
func (a *application) confirmCancel() {
	res, err := dialogMessage(mygo.MessageOptions{
		Type:               mygo.MessageQuestion,
		Message:            "取消本次录音吗？",
		Detail:             "本次录音将被删除，已录的声音不会保存。",
		Buttons:            []string{"继续录音", "取消本次录音"},
		CancelButton:       0,
		DestructiveButtons: []int{1},
	})
	if err != nil {
		log.Printf("声记: cancel confirmation: %v", err)
		return
	}
	if res.Button == 1 {
		a.cancel()
	}
}

// handleCaptureError reacts to a capture failure: seal and save what was
// recorded, release resources and show a clear error. If there was no audio
// the session stays paused so the user can cancel it.
func (a *application) handleCaptureError(err error) {
	if err == nil {
		return
	}
	a.opMu.Lock()
	if a.ctl.Snapshot().Phase != control.PhaseRecording {
		a.opMu.Unlock()
		return
	}
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	_, finishErr := a.ctl.Finish()
	if finishErr == nil || errors.Is(finishErr, control.ErrNoAudio) {
		if finishErr == nil {
			a.releaseWakeLocked()
		}
	}
	a.opMu.Unlock()
	a.refresh()

	detail := err.Error()
	switch {
	case finishErr == nil:
		detail += "\n已自动保存已录制的部分。"
	case errors.Is(finishErr, control.ErrNoAudio):
		detail += "\n没有录到声音。"
	default:
		detail += "\n保存已录部分失败：" + finishErr.Error()
	}
	dialogError("麦克风录音中断", detail)
}

// ---- idea capture panel actions ----

// saveIdea attaches the optional text and finishes the idea recording.
func (a *application) saveIdea(text string) {
	a.opMu.Lock()
	snap := a.ctl.Snapshot()
	if snap.Phase == control.PhaseIdle || snap.Kind != vault.KindIdea {
		a.opMu.Unlock()
		return
	}
	if a.capture != nil {
		a.capture.Stop()
		a.capture = nil
	}
	if err := a.ctl.SetText(text); err != nil {
		a.opMu.Unlock()
		a.refresh()
		dialogError("无法保存灵感", err.Error())
		return
	}
	_, err := a.ctl.Finish()
	if err != nil {
		a.opMu.Unlock()
		a.refresh()
		if errors.Is(err, control.ErrNoAudio) {
			dialogError("没有录到声音", "这次录音没有可以保存的声音。可以取消后再试。")
		} else {
			dialogError("无法保存灵感", err.Error())
		}
		return
	}
	a.releaseWakeLocked()
	a.opMu.Unlock()
	a.refresh()
	a.uiUpdate(func() {
		a.sig.ideaText.Set("")
		if a.captureWin != nil {
			a.captureWin.Hide()
		}
	})
}

// saveTextNote publishes a plain-text note. The button is disabled while
// the text is blank; this still guards against a stray call.
func (a *application) saveTextNote(text string) {
	if strings.TrimSpace(text) == "" {
		dialogError("便签是空的", "请输入便签内容后再保存。")
		return
	}
	if _, err := a.ctl.SaveTextNote(text); err != nil {
		dialogError("无法保存便签", err.Error())
		return
	}
	a.refresh()
	a.uiUpdate(func() {
		a.sig.noteText.Set("")
		if a.captureWin != nil {
			a.captureWin.Hide()
		}
	})
}

// addMarker records a marker at the current timeline position.
func (a *application) addMarker(text string) {
	a.opMu.Lock()
	if a.ctl.Snapshot().Phase == control.PhaseIdle {
		a.opMu.Unlock()
		a.uiUpdate(func() { a.sig.markerText.Set("") })
		return
	}
	_, err := a.ctl.AddMarker(text)
	a.opMu.Unlock()
	if err != nil {
		dialogError("无法添加标记", err.Error())
		return
	}
	a.refresh()
	a.uiUpdate(func() {
		a.sig.markerText.Set("")
		if a.markerWin != nil {
			a.markerWin.Hide()
		}
	})
}
