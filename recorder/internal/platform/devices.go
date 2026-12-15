package platform

import (
	"errors"
	"fmt"

	"github.com/egoist/mygo/plugins/audiocapture"
)

var (
	// ErrNoDevice reports that no microphone is available.
	ErrNoDevice = errors.New("platform: no microphone device")
	// ErrDeviceNotFound reports that the saved microphone ID is gone. Callers
	// must surface it rather than silently falling back to the default device.
	ErrDeviceNotFound = errors.New("platform: microphone device not found")
)

// InputDevice is the microphone-facing view of a capture device.
type InputDevice struct {
	ID        string
	Name      string
	IsDefault bool
}

// ListMicrophones enumerates microphones only. System-audio capture is out of
// scope for the recorder and never appears in this list.
func ListMicrophones() ([]InputDevice, error) {
	devices, err := audiocapture.Devices()
	if err != nil {
		return nil, fmt.Errorf("platform: list microphones: %w", err)
	}
	return toInputDevices(devices), nil
}

// toInputDevices maps audiocapture devices to InputDevice while filtering out
// everything that is not a microphone, preserving device order.
func toInputDevices(devices []audiocapture.Device) []InputDevice {
	out := make([]InputDevice, 0, len(devices))
	for _, device := range devices {
		if device.Kind != audiocapture.KindMicrophone {
			continue
		}
		out = append(out, InputDevice{
			ID:        device.ID,
			Name:      device.Name,
			IsDefault: device.IsDefault,
		})
	}
	return out
}

// ResolveDevice picks the device to capture from. An empty savedID means the
// system default microphone, or the first microphone when none is marked
// default. A non-empty savedID must match exactly: if it is missing this
// returns ErrDeviceNotFound and never falls back to another device.
func ResolveDevice(devices []InputDevice, savedID string) (InputDevice, error) {
	if savedID != "" {
		for _, device := range devices {
			if device.ID == savedID {
				return device, nil
			}
		}
		return InputDevice{}, fmt.Errorf("%w: %q", ErrDeviceNotFound, savedID)
	}
	if len(devices) == 0 {
		return InputDevice{}, ErrNoDevice
	}
	for _, device := range devices {
		if device.IsDefault {
			return device, nil
		}
	}
	return devices[0], nil
}
