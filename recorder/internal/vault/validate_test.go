package vault

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateManifestAcceptsFixtures(t *testing.T) {
	for _, name := range manifestFixtureNames {
		m := decodeManifestFixture(t, name)
		if err := ValidateManifest(&m); err != nil {
			t.Errorf("ValidateManifest(%s): %v", name, err)
		}
	}
}

func TestValidateManifestAcceptsBoundaries(t *testing.T) {
	m := decodeManifestFixture(t, "manifest-meeting-v1.json")
	m.Markers = []Marker{{AtMs: 0, Text: ""}, {AtMs: m.Audio.TotalDurationMs, Text: "end"}}
	m.EndedAt = &m.CreatedAt
	if err := ValidateManifest(&m); err != nil {
		t.Errorf("boundary marker/endedAt values must be accepted: %v", err)
	}

	text := decodeManifestFixture(t, "manifest-idea-text-v1.json")
	text.Text = "  保留首尾空白  "
	if err := ValidateManifest(&text); err != nil {
		t.Errorf("non-blank text with surrounding whitespace must be accepted: %v", err)
	}
}

func TestValidateManifestRejects(t *testing.T) {
	textEndedAt := "2026-12-15T09:10:12.000Z"
	tests := []struct {
		name        string
		useText     bool
		nilManifest bool
		mutate      func(t *testing.T, m *Manifest)
		unsupported bool
	}{
		{name: "nil manifest", nilManifest: true},
		{name: "schemaVersion 2", unsupported: true, mutate: func(t *testing.T, m *Manifest) { m.SchemaVersion = 2 }},
		{name: "schemaVersion 0", mutate: func(t *testing.T, m *Manifest) { m.SchemaVersion = 0 }},
		{name: "uppercase id", mutate: func(t *testing.T, m *Manifest) { m.ID = strings.ToUpper(m.ID) }},
		{name: "id timestamp differs from createdAt", mutate: func(t *testing.T, m *Manifest) { m.ID = "r-1797325512001-a1b2c3d4" }},
		{name: "invalid kindIntent", mutate: func(t *testing.T, m *Manifest) { m.KindIntent = "chat" }},
		{name: "invalid inputType", mutate: func(t *testing.T, m *Manifest) { m.InputType = "video" }},
		{name: "createdAt missing milliseconds", mutate: func(t *testing.T, m *Manifest) { m.CreatedAt = "2026-12-15T09:05:12Z" }},
		{name: "createdAt non-UTC", mutate: func(t *testing.T, m *Manifest) { m.CreatedAt = "2026-12-15T09:05:12.000+08:00" }},
		{name: "createdAt unparseable", mutate: func(t *testing.T, m *Manifest) { m.CreatedAt = "not-a-timestamp" }},
		{name: "audio endedAt nil", mutate: func(t *testing.T, m *Manifest) { m.EndedAt = nil }},
		{name: "audio endedAt unparseable", mutate: func(t *testing.T, m *Manifest) { v := "tomorrow"; m.EndedAt = &v }},
		{name: "audio endedAt before createdAt", mutate: func(t *testing.T, m *Manifest) { v := "2026-12-15T09:05:11.999Z"; m.EndedAt = &v }},
		{name: "audio nil", mutate: func(t *testing.T, m *Manifest) { m.Audio = nil }},
		{name: "audio codec not pcm_s16le", mutate: func(t *testing.T, m *Manifest) { m.Audio.Codec = "pcm_s24le" }},
		{name: "audio sampleRateHz 44100", mutate: func(t *testing.T, m *Manifest) { m.Audio.SampleRateHz = 44100 }},
		{name: "audio channels 2", mutate: func(t *testing.T, m *Manifest) { m.Audio.Channels = 2 }},
		{name: "audio chunks empty", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks = nil }},
		{name: "audio chunk file wrong", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].File = "audio/1.wav" }},
		{name: "audio chunk index wrong", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].Index = 2 }},
		{name: "audio first chunk startMs not zero", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].StartMs = 1 }},
		{name: "audio startMs gap", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[1].StartMs = 30001 }},
		{name: "audio chunk duration zero", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].DurationMs = 0 }},
		{name: "audio chunk duration negative", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].DurationMs = -1 }},
		{name: "audio chunk bytes mismatch", mutate: func(t *testing.T, m *Manifest) { m.Audio.Chunks[0].Bytes++ }},
		{name: "audio total differs from chunk sum", mutate: func(t *testing.T, m *Manifest) { m.Audio.TotalDurationMs++ }},
		{name: "audio marker before start", mutate: func(t *testing.T, m *Manifest) { m.Markers[0].AtMs = -1 }},
		{name: "audio marker beyond end", mutate: func(t *testing.T, m *Manifest) { m.Markers[0].AtMs = m.Audio.TotalDurationMs + 1 }},
		{name: "audio capture nil", mutate: func(t *testing.T, m *Manifest) { m.Capture = nil }},
		{name: "audio capture deviceName empty", mutate: func(t *testing.T, m *Manifest) { m.Capture.DeviceName = "" }},
		{name: "text blank", useText: true, mutate: func(t *testing.T, m *Manifest) { m.Text = " \t\n " }},
		{name: "text with audio", useText: true, mutate: func(t *testing.T, m *Manifest) {
			audio := decodeManifestFixture(t, "manifest-meeting-v1.json").Audio
			m.Audio = audio
		}},
		{name: "text with endedAt", useText: true, mutate: func(t *testing.T, m *Manifest) { m.EndedAt = &textEndedAt }},
		{name: "text with markers", useText: true, mutate: func(t *testing.T, m *Manifest) { m.Markers = []Marker{{AtMs: 0, Text: "note"}} }},
		{name: "text with capture", useText: true, mutate: func(t *testing.T, m *Manifest) { m.Capture = &Capture{DeviceName: "Mic"} }},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var m *Manifest
			switch {
			case tt.nilManifest:
			case tt.useText:
				v := decodeManifestFixture(t, "manifest-idea-text-v1.json")
				m = &v
			default:
				v := decodeManifestFixture(t, "manifest-meeting-v1.json")
				m = &v
			}
			if tt.mutate != nil {
				tt.mutate(t, m)
			}
			err := ValidateManifest(m)
			if err == nil {
				t.Fatalf("ValidateManifest(%s): want error, got nil", tt.name)
			}
			if !errors.Is(err, ErrInvalidManifest) {
				t.Errorf("error = %v, want errors.Is(err, ErrInvalidManifest)", err)
			}
			if tt.unsupported && !errors.Is(err, ErrUnsupportedSchema) {
				t.Errorf("error = %v, want errors.Is(err, ErrUnsupportedSchema)", err)
			}
			if !tt.unsupported && errors.Is(err, ErrUnsupportedSchema) {
				t.Errorf("error = %v, unexpected errors.Is(err, ErrUnsupportedSchema)", err)
			}
		})
	}
}
