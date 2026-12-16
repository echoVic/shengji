package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/permissionflow"
	"github.com/egoist/mygo/plugins/updater"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"shengji/recorder/internal/control"
	"shengji/recorder/internal/settings"
)

var chunkLengthOptions = func() []string {
	out := make([]string, 0, 46)
	for n := 15; n <= 60; n++ {
		out = append(out, strconv.Itoa(n))
	}
	return out
}()

// openSettingsWindow takes the settings window's values from the saved
// settings and shows it. It may be called from any goroutine.
func (a *application) openSettingsWindow() {
	if a.settingsWin == nil {
		return
	}
	a.uiUpdate(a.presentSettingsWindow)
}

func (a *application) presentSettingsWindow() {
	s := a.currentSettings()
	a.sig.deviceID.Set(s.DeviceID)
	a.sig.hotkeyIdea.Set(s.Hotkeys.Idea)
	a.sig.hotkeyToggle.Set(s.Hotkeys.ToggleMeeting)
	a.sig.hotkeyMarker.Set(s.Hotkeys.Marker)
	a.sig.chunkSeconds.Set(strconv.Itoa(s.ChunkSeconds))
	a.sig.dshURL.Set(s.DSHLibraryURL)
	a.sig.settingsNotice.Set("")
	a.sig.permissionStatus.Set("正在检查…")
	a.refreshDevices()
	a.settingsWin.Show()
	a.settingsWin.Focus()
	a.refreshPermissionAsync()
}

func (a *application) settingsView() {
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Padding(24), s.Gap(12), s.Background(s.Palette.Background)).Children(func() {
		ui.Row().Style(s.Align(s.Center), s.Gap(12)).Children(func() {
			ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
				ui.Text("设置").Style(s.FontSize(24), s.FontWeight(s.Bold))
				ui.Text("声音、快捷键与更新方式").Style(mutedStyle)
			})
			ui.Button("关闭").OnClick(func() { a.settingsWin.Hide() })
		})
		ui.Show(func() bool { return a.sig.settingsNotice.Get() != "" }, func() { ui.Text(a.sig.settingsNotice).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted)) })
		ui.ScrollView().Style(s.Grow(1)).Children(func() {
			ui.Column().Style(s.Gap(12), s.Width(s.Fill)).Children(func() {
				settingsCard("录音输入", func() {
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Text("输入设备").Style(s.Width(90), mutedStyle)
						ui.SelectNamed(a.sig.deviceID, a.sig.deviceIDs, a.deviceLabel).Style(s.Grow(1)).Label("输入设备").Disabled(func() bool { return a.sig.snapshot.Get().Phase != control.PhaseIdle }).OnChange(a.onDeviceChange)
						ui.Button("刷新设备").OnClick(a.refreshDevices)
					})
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Text("分块长度（秒）").Style(s.Width(90), mutedStyle)
						ui.Select(a.sig.chunkSeconds, chunkLengthOptions).Label("分块长度（秒）").OnChange(a.onChunkSecondsChange)
						ui.Text("15–60 秒；仅空闲时可改").Style(mutedStyle)
					})
				})
				settingsCard("快捷键", func() {
					a.hotkeyField("记灵感", a.sig.hotkeyIdea)
					a.hotkeyField("开始或结束会议", a.sig.hotkeyToggle)
					a.hotkeyField("标重点", a.sig.hotkeyMarker)
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Button("保存快捷键").OnClick(a.saveHotkeys)
						ui.Show(func() bool { return a.sig.hotkeyErrors.Get() != "" }, func() { ui.Text(a.sig.hotkeyErrors).Style(s.FontSize(12), s.TextColor(s.Palette.Danger)) })
					})
				})
				settingsCard("启动与权限", func() {
					ui.Checkbox(a.sig.openAtLogin, "登录时自动启动").OnChange(a.onOpenAtLoginChange)
					ui.Text("麦克风权限").Style(mutedStyle)
					ui.Text(a.sig.permissionStatus).Style(mutedStyle)
					ui.Row().Style(s.Gap(8)).Children(func() {
						ui.Button("请求权限").OnClick(func() { go a.requestPermissionFromSettings() })
						ui.Button("打开系统设置").OnClick(func() {
							go func() {
								if err := openPermissionSettings(permissionflow.Microphone); err != nil {
									a.setNotice("无法打开系统设置：" + err.Error())
								}
							}()
						})
					})
				})
				settingsCard("更新", func() {
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Button("检查更新…").OnClick(updater.CheckForUpdates)
						ui.Text("后台每 4 小时检查更新，安装前验证签名。").Style(mutedStyle)
					})
				})
				settingsCard("录音库", func() {
					ui.Text("录音库位置（只读）").Style(mutedStyle)
					ui.Text(a.root).Style(s.FontSize(12), s.TextColor(s.Palette.Text))
					ui.Text("DSH 录音库地址").Style(mutedStyle)
					ui.TextInput(a.sig.dshURL).Placeholder("留空则不启用「打开 DSH 录音库」").Label("DSH 录音库地址").OnChange(a.onDSHURLChange)
					ui.Text("留空时托盘菜单「打开 DSH 录音库」不可用。").Style(mutedStyle)
				})
			})
		})
	})
}

func settingsCard(title string, build func()) {
	ui.Column().Style(s.Width(s.Fill), s.Padding(14), s.Gap(8), s.Radius(12), s.Background(s.Palette.Surface), s.BorderWidth(1), s.BorderColor(s.Palette.Border)).Children(func() {
		ui.Text(title).Style(sectionStyle)
		build()
	})
}

func (a *application) hotkeyField(label string, value *ui.Signal[string]) {
	ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
		ui.Text(label).Style(s.Width(110))
		ui.TextInput(value).Label(label).Style(s.Grow(1))
	})
}

// deviceLabel names a select option: the default, a listed device, or a
// saved device that is no longer connected.
func (a *application) deviceLabel(id string) string {
	if id == "" {
		return "系统默认"
	}
	if name, ok := a.sig.deviceNames.Get()[id]; ok {
		return name
	}
	return "已断开的设备"
}

func (a *application) refreshDevices() {
	devices, err := listMicrophones()
	if err != nil {
		a.sig.settingsNotice.Set("读取麦克风失败：" + err.Error())
		return
	}
	names := make(map[string]string, len(devices))
	ids := make([]string, 0, len(devices)+2)
	ids = append(ids, "")
	for _, d := range devices {
		names[d.ID] = d.Name
		ids = append(ids, d.ID)
	}
	saved := a.currentSettings().DeviceID
	if saved != "" {
		if _, ok := names[saved]; !ok {
			ids = append(ids, saved)
		}
	}
	a.sig.deviceNames.Set(names)
	a.sig.deviceIDs.Set(ids)
}

func (a *application) onDeviceChange() {
	id := a.sig.deviceID.Peek()
	name := ""
	if id != "" {
		name = a.sig.deviceNames.Peek()[id]
	}
	if err := a.updateSettings(func(s *settings.Settings) {
		s.DeviceID = id
		s.DeviceName = name
	}); err != nil {
		a.sig.settingsNotice.Set("保存输入设备失败：" + err.Error())
		return
	}
	a.sig.settingsNotice.Set("已保存输入设备")
}

func (a *application) saveHotkeys() {
	hk := settings.Hotkeys{
		Idea:          strings.TrimSpace(a.sig.hotkeyIdea.Peek()),
		ToggleMeeting: strings.TrimSpace(a.sig.hotkeyToggle.Peek()),
		Marker:        strings.TrimSpace(a.sig.hotkeyMarker.Peek()),
	}
	if err := a.updateSettings(func(s *settings.Settings) { s.Hotkeys = hk }); err != nil {
		a.sig.settingsNotice.Set("快捷键设置无效：" + err.Error())
		return
	}
	errs := a.hotkeyMgr.Apply(hk)
	a.setHotkeyErrors(errs)
	if len(errs) == 0 {
		a.sig.settingsNotice.Set("快捷键已保存")
	} else {
		a.sig.settingsNotice.Set("部分快捷键注册失败，请更换组合后重试。")
	}
}

func (a *application) onOpenAtLoginChange() {
	want := a.sig.openAtLogin.Peek()
	if err := mygo.App.SetOpenAtLogin(want); err != nil {
		a.sig.settingsNotice.Set("设置开机启动失败：" + err.Error())
		a.sig.openAtLogin.Set(mygo.App.OpenAtLogin())
		return
	}
	actual := mygo.App.OpenAtLogin()
	a.sig.openAtLogin.Set(actual)
	if err := a.updateSettings(func(s *settings.Settings) { s.OpenAtLogin = actual }); err != nil {
		a.sig.settingsNotice.Set("保存开机启动设置失败：" + err.Error())
	}
}

func (a *application) onChunkSecondsChange() {
	old := a.currentSettings().ChunkSeconds
	next, err := strconv.Atoi(a.sig.chunkSeconds.Peek())
	if err != nil || next < 15 || next > 60 {
		a.sig.chunkSeconds.Set(strconv.Itoa(old))
		a.sig.settingsNotice.Set("分块长度必须在 15–60 秒之间")
		return
	}
	if next == old {
		return
	}
	if err := a.ctl.SetChunkMs(int64(next) * 1000); err != nil {
		if errors.Is(err, control.ErrSessionActive) {
			a.sig.settingsNotice.Set("请先结束当前录音")
		} else {
			a.sig.settingsNotice.Set("无法修改分块长度：" + err.Error())
		}
		a.sig.chunkSeconds.Set(strconv.Itoa(old))
		return
	}
	if err := a.updateSettings(func(s *settings.Settings) { s.ChunkSeconds = next }); err != nil {
		a.sig.settingsNotice.Set("保存分块长度失败：" + err.Error())
		return
	}
	a.sig.settingsNotice.Set(fmt.Sprintf("分块长度已设为 %d 秒（下一次录音生效）", next))
	a.refresh()
}

func (a *application) onDSHURLChange() {
	raw := strings.TrimSpace(a.sig.dshURL.Peek())
	if err := a.updateSettings(func(s *settings.Settings) { s.DSHLibraryURL = raw }); err != nil {
		a.sig.settingsNotice.Set("DSH 录音库地址无效：" + err.Error())
		return
	}
	a.sig.settingsNotice.Set("DSH 录音库地址已保存")
	a.applyTray(a.ctl.Snapshot())
}

// permissionStatusText describes a permission status for the settings page.
func permissionStatusText(st permissionflow.Status, err error) string {
	if err != nil {
		return "无法检查麦克风权限：" + err.Error()
	}
	switch st {
	case permissionflow.Granted:
		return "已授权"
	case permissionflow.Denied:
		return "已拒绝 — 请在系统设置中允许声记访问麦克风"
	case permissionflow.NotDetermined:
		return "尚未询问 — 点「请求权限」"
	default:
		return "未知"
	}
}

func (a *application) refreshPermissionAsync() {
	go func() {
		st, err := checkPermission(permissionflow.Microphone)
		text := permissionStatusText(st, err)
		a.uiUpdate(func() { a.sig.permissionStatus.Set(text) })
	}()
}

func (a *application) requestPermissionFromSettings() {
	st, err := requestPermission(context.Background(), permissionflow.Microphone)
	text := permissionStatusText(st, err)
	a.uiUpdate(func() { a.sig.permissionStatus.Set(text) })
}
