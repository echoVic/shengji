package platform

import (
	"fmt"
	"sync"
	"time"

	"github.com/egoist/mygo/plugins/audiocapture"
)

// CaptureCallbacks are the synchronous callbacks delivered by a
// MicrophoneCapture. PCM receives little-endian mono 16-bit PCM.
type CaptureCallbacks struct {
	PCM   func([]byte)
	Level func(float64)
	Error func(error)
}

type microphoneRecorder interface {
	Start() error
	Stop() error
	Close() error
}

// openMicrophoneRecorder is a package seam for unit tests; production uses
// audiocapture.Open directly.
var openMicrophoneRecorder = func(opts audiocapture.Options) (microphoneRecorder, error) {
	return audiocapture.Open(opts)
}

// MicrophoneCapture owns one started MyGo audiocapture recorder.
type MicrophoneCapture struct {
	rec      microphoneRecorder
	stopOnce sync.Once
}

// StartMicrophoneCapture opens and starts microphone capture with the speech
// preset (16 kHz mono, 20 ms frames, high-pass on) and forwards PCM, RMS level
// and errors to cb. Startup failure closes the recorder and returns the error.
func StartMicrophoneCapture(deviceID string, cb CaptureCallbacks) (*MicrophoneCapture, error) {
	rec, err := openMicrophoneRecorder(microphoneOptions(deviceID, cb))
	if err != nil {
		return nil, fmt.Errorf("platform: open microphone capture: %w", err)
	}
	if err := rec.Start(); err != nil {
		_ = rec.Close()
		return nil, fmt.Errorf("platform: start microphone capture: %w", err)
	}
	return &MicrophoneCapture{rec: rec}, nil
}

// microphoneOptions builds the exact MyGo capture options for the recorder.
// VAD stays nil and SystemAudio stays false: there is no auto-stop and no
// desktop audio capture.
func microphoneOptions(deviceID string, cb CaptureCallbacks) audiocapture.Options {
	return audiocapture.Options{
		DeviceID:      deviceID,
		Format:        audiocapture.PresetSpeech,
		FrameDuration: 20 * time.Millisecond,
		HighPass:      true,
		SystemAudio:   false,
		VAD:           nil,
		OnSamples: func(samples []float32, _ audiocapture.FrameInfo) {
			if cb.PCM != nil {
				cb.PCM(pcm16FromFloat(samples))
			}
		},
		OnLevel: func(level audiocapture.Level) {
			if cb.Level != nil {
				cb.Level(float64(level.RMSDB))
			}
		},
		OnError: func(err error) {
			if cb.Error != nil {
				cb.Error(err)
			}
		},
	}
}

// pcm16FromFloat converts interleaved float32 samples in [-1, 1] to
// little-endian signed 16-bit PCM bytes.
func pcm16FromFloat(samples []float32) []byte {
	dst := make([]byte, len(samples)*2)
	n := audiocapture.Float32ToPCM16(dst, samples)
	return dst[:n]
}

// Stop stops and closes the recorder. It is idempotent. Never call it from
// inside the OnSamples callback; that callback runs on the capture goroutine
// and Recorder.Stop waits for it to exit.
func (c *MicrophoneCapture) Stop() {
	if c == nil {
		return
	}
	c.stopOnce.Do(func() {
		if c.rec == nil {
			return
		}
		_ = c.rec.Stop()
		_ = c.rec.Close()
	})
}
