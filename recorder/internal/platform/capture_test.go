package platform

import (
	"bytes"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/egoist/mygo/plugins/audiocapture"
)

func TestPCM16FromFloatLengthAndValues(t *testing.T) {
	got := pcm16FromFloat([]float32{0, 0.5, -0.5})
	if len(got) != 6 {
		t.Fatalf("len(pcm16FromFloat([0, 0.5, -0.5])) = %d, want 6", len(got))
	}
	want := []byte{0x00, 0x00, 0x00, 0x40, 0x00, 0xC0}
	if !bytes.Equal(got, want) {
		t.Errorf("pcm16FromFloat([0, 0.5, -0.5]) = % x, want % x", got, want)
	}
}

func TestPCM16FromFloatZeroIsAllZero(t *testing.T) {
	for _, samples := range [][]float32{nil, {}, make([]float32, 8), make([]float32, 320)} {
		got := pcm16FromFloat(samples)
		if len(got) != len(samples)*2 {
			t.Fatalf("len(pcm16FromFloat(%d samples)) = %d, want %d", len(samples), len(got), len(samples)*2)
		}
		for i, b := range got {
			if b != 0 {
				t.Fatalf("pcm16FromFloat(%d zero samples)[%d] = %d, want 0", len(samples), i, b)
			}
		}
	}
}

func TestPCM16FromFloatClampsExtremes(t *testing.T) {
	got := pcm16FromFloat([]float32{1, -1})
	want := []byte{0xFF, 0x7F, 0x00, 0x80}
	if !bytes.Equal(got, want) {
		t.Errorf("pcm16FromFloat([1, -1]) = % x, want % x", got, want)
	}
}

func TestMicrophoneOptionsUsesSpeechCaptureSettings(t *testing.T) {
	var gotPCM []byte
	var gotLevels []float64
	var gotErr error
	cb := CaptureCallbacks{
		PCM:   func(pcm []byte) { gotPCM = append([]byte(nil), pcm...) },
		Level: func(db float64) { gotLevels = append(gotLevels, db) },
		Error: func(err error) { gotErr = err },
	}
	opts := microphoneOptions("mic-usb", cb)
	if opts.DeviceID != "mic-usb" {
		t.Errorf("Options.DeviceID = %q, want mic-usb", opts.DeviceID)
	}
	if opts.Format != audiocapture.PresetSpeech {
		t.Errorf("Options.Format = %+v, want PresetSpeech", opts.Format)
	}
	if opts.FrameDuration != 20*time.Millisecond {
		t.Errorf("Options.FrameDuration = %v, want 20ms", opts.FrameDuration)
	}
	if !opts.HighPass {
		t.Error("Options.HighPass = false, want true")
	}
	if opts.SystemAudio {
		t.Error("Options.SystemAudio = true, want false")
	}
	if opts.VAD != nil {
		t.Errorf("Options.VAD = %+v, want nil", opts.VAD)
	}
	if opts.Backend != nil {
		t.Errorf("Options.Backend = %v, want nil (platform default)", opts.Backend)
	}
	if opts.OnSamples == nil || opts.OnLevel == nil || opts.OnError == nil {
		t.Fatal("Options callbacks must all be set")
	}

	samples := []float32{0, 0.5, -0.5}
	opts.OnSamples(samples, audiocapture.FrameInfo{})
	if want := pcm16FromFloat(samples); !bytes.Equal(gotPCM, want) {
		t.Errorf("OnSamples delivered % x, want % x", gotPCM, want)
	}
	opts.OnLevel(audiocapture.Level{RMSDB: -23.5})
	if len(gotLevels) != 1 || gotLevels[0] != -23.5 {
		t.Errorf("OnLevel delivered %v, want [-23.5]", gotLevels)
	}
	sentinel := errors.New("capture failed")
	opts.OnError(sentinel)
	if gotErr != sentinel {
		t.Errorf("OnError delivered %v, want %v", gotErr, sentinel)
	}
}

type fakeRecorder struct {
	startErr error
	events   []string
}

func (f *fakeRecorder) Start() error {
	f.events = append(f.events, "start")
	return f.startErr
}

func (f *fakeRecorder) Stop() error {
	f.events = append(f.events, "stop")
	return nil
}

func (f *fakeRecorder) Close() error {
	f.events = append(f.events, "close")
	return nil
}

func withFakeOpener(t *testing.T, fr *fakeRecorder, openErr error) {
	t.Helper()
	old := openMicrophoneRecorder
	openMicrophoneRecorder = func(opts audiocapture.Options) (microphoneRecorder, error) {
		if openErr != nil {
			return nil, openErr
		}
		return fr, nil
	}
	t.Cleanup(func() { openMicrophoneRecorder = old })
}

func TestStartMicrophoneCaptureOpensAndStarts(t *testing.T) {
	fr := &fakeRecorder{}
	withFakeOpener(t, fr, nil)
	c, err := StartMicrophoneCapture("mic-1", CaptureCallbacks{})
	if err != nil {
		t.Fatalf("StartMicrophoneCapture() error = %v", err)
	}
	if c == nil {
		t.Fatal("StartMicrophoneCapture() returned nil capture")
	}
	if want := []string{"start"}; !reflect.DeepEqual(fr.events, want) {
		t.Errorf("recorder events = %v, want %v", fr.events, want)
	}
}

func TestStartMicrophoneCaptureOpensErrorIsReturned(t *testing.T) {
	sentinel := errors.New("open failed")
	withFakeOpener(t, nil, sentinel)
	c, err := StartMicrophoneCapture("mic-1", CaptureCallbacks{})
	if c != nil {
		t.Errorf("StartMicrophoneCapture() = %v, want nil", c)
	}
	if !errors.Is(err, sentinel) {
		t.Errorf("StartMicrophoneCapture() error = %v, want wrapped %v", err, sentinel)
	}
}

func TestStartMicrophoneCaptureClosesWhenStartFails(t *testing.T) {
	fr := &fakeRecorder{startErr: errors.New("permission denied")}
	withFakeOpener(t, fr, nil)
	c, err := StartMicrophoneCapture("mic-1", CaptureCallbacks{})
	if err == nil {
		t.Fatal("StartMicrophoneCapture() error = nil, want startup error")
	}
	if c != nil {
		t.Errorf("StartMicrophoneCapture() = %v, want nil on startup failure", c)
	}
	if want := []string{"start", "close"}; !reflect.DeepEqual(fr.events, want) {
		t.Errorf("recorder events on startup failure = %v, want %v (Close without Stop)", fr.events, want)
	}
}

func TestMicrophoneCaptureStopIsIdempotentAndOrdersStopThenClose(t *testing.T) {
	fr := &fakeRecorder{}
	withFakeOpener(t, fr, nil)
	c, err := StartMicrophoneCapture("mic-1", CaptureCallbacks{})
	if err != nil {
		t.Fatalf("StartMicrophoneCapture() error = %v", err)
	}
	c.Stop()
	c.Stop()
	c.Stop()
	want := []string{"start", "stop", "close"}
	if !reflect.DeepEqual(fr.events, want) {
		t.Errorf("recorder events after repeated Stop = %v, want %v", fr.events, want)
	}
}
