package platform

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/egoist/mygo/plugins/audiocapture"
)

func TestToInputDevicesFiltersMicrophonesAndPreservesOrder(t *testing.T) {
	devices := []audiocapture.Device{
		{ID: "sys-1", Name: "系统音频", Kind: audiocapture.KindSystem, IsDefault: true},
		{ID: "mic-1", Name: "内置麦克风", Kind: audiocapture.KindMicrophone, IsDefault: false},
		{ID: "other", Name: "未知设备", Kind: audiocapture.DeviceKind("other")},
		{ID: "mic-2", Name: "USB 麦克风", Kind: audiocapture.KindMicrophone, IsDefault: true},
	}
	got := toInputDevices(devices)
	want := []InputDevice{
		{ID: "mic-1", Name: "内置麦克风", IsDefault: false},
		{ID: "mic-2", Name: "USB 麦克风", IsDefault: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("toInputDevices() = %+v, want %+v", got, want)
	}
	for _, d := range got {
		if d.ID == "sys-1" {
			t.Error("toInputDevices() included a KindSystem device")
		}
	}
}

func TestToInputDevicesEmpty(t *testing.T) {
	got := toInputDevices(nil)
	if len(got) != 0 {
		t.Errorf("toInputDevices(nil) = %+v, want empty", got)
	}
}

func TestResolveDeviceUsesDefaultThenFirst(t *testing.T) {
	devices := []InputDevice{
		{ID: "mic-1", Name: "内置麦克风", IsDefault: false},
		{ID: "mic-2", Name: "USB 麦克风", IsDefault: true},
	}
	got, err := ResolveDevice(devices, "")
	if err != nil {
		t.Fatalf("ResolveDevice default error = %v", err)
	}
	if got.ID != "mic-2" || !got.IsDefault {
		t.Errorf("ResolveDevice default = %+v, want mic-2", got)
	}

	noDefault := []InputDevice{{ID: "mic-1", Name: "one"}, {ID: "mic-2", Name: "two"}}
	got, err = ResolveDevice(noDefault, "")
	if err != nil {
		t.Fatalf("ResolveDevice(first) error = %v", err)
	}
	if got.ID != "mic-1" {
		t.Errorf("ResolveDevice(first) = %+v, want mic-1", got)
	}
}

func TestResolveDeviceNoDevice(t *testing.T) {
	if _, err := ResolveDevice(nil, ""); !errors.Is(err, ErrNoDevice) {
		t.Errorf("ResolveDevice(no devices) error = %v, want ErrNoDevice", err)
	}

	if _, err := ResolveDevice([]InputDevice{}, ""); !errors.Is(err, ErrNoDevice) {
		t.Errorf("ResolveDevice(empty) error = %v, want ErrNoDevice", err)
	}
}

func TestResolveDeviceMatchesSavedIDExactly(t *testing.T) {
	devices := []InputDevice{
		{ID: "mic-1", Name: "内置麦克风", IsDefault: true},
		{ID: "mic-2", Name: "USB 麦克风"},
	}
	got, err := ResolveDevice(devices, "mic-2")
	if err != nil {
		t.Fatalf("ResolveDevice(saved) error = %v", err)
	}
	if got.ID != "mic-2" || got.Name != "USB 麦克风" {
		t.Errorf("ResolveDevice(saved) = %+v, want mic-2", got)
	}
}

func TestResolveDeviceDoesNotSilentlyFallBack(t *testing.T) {
	devices := []InputDevice{
		{ID: "mic-default", Name: "默认麦克风", IsDefault: true},
		{ID: "mic-other", Name: "其它麦克风"},
	}
	got, err := ResolveDevice(devices, "mic-missing")
	if err == nil {
		t.Fatal("ResolveDevice(missing saved ID) error = nil, want ErrDeviceNotFound")
	}
	if !errors.Is(err, ErrDeviceNotFound) {
		t.Errorf("ResolveDevice(missing saved ID) error = %v, want ErrDeviceNotFound", err)
	}
	if got.ID != "" {
		t.Errorf("ResolveDevice(missing saved ID) = %+v, must not silently fall back to a default", got)
	}
	if !strings.Contains(err.Error(), "mic-missing") {
		t.Errorf("ResolveDevice error %q should name the missing device ID", err)
	}

	// A missing explicit selection must not fall back to the first device when
	// no device is marked default either.
	noDefault := []InputDevice{{ID: "mic-only", Name: "唯一麦克风"}}
	if _, err := ResolveDevice(noDefault, "mic-missing"); !errors.Is(err, ErrDeviceNotFound) {
		t.Errorf("ResolveDevice(no default, missing saved ID) error = %v, want ErrDeviceNotFound", err)
	}
}

func TestResolveDeviceEmptyListWithSavedID(t *testing.T) {
	_, err := ResolveDevice(nil, "mic-missing")
	if !errors.Is(err, ErrDeviceNotFound) {
		t.Errorf("ResolveDevice(no devices, saved ID) error = %v, want ErrDeviceNotFound", err)
	}
}
