package vault

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var (
	// ErrInvalidManifest reports a manifest that violates the v1 contract.
	ErrInvalidManifest = errors.New("vault: invalid manifest")
	// ErrUnsupportedSchema reports a schema version this code cannot handle.
	ErrUnsupportedSchema = errors.New("vault: unsupported schema version")
)

var manifestIDPattern = regexp.MustCompile(`^r-\d{13}-[0-9a-f]{8}$`)

func invalidManifestf(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidManifest, fmt.Sprintf(format, args...))
}

// ValidateManifest checks a manifest against the frozen v1 contract.
func ValidateManifest(m *Manifest) error {
	if m == nil {
		return invalidManifestf("manifest is nil")
	}
	if m.SchemaVersion > SchemaVersion {
		return fmt.Errorf("%w: %w: schemaVersion %d", ErrInvalidManifest, ErrUnsupportedSchema, m.SchemaVersion)
	}
	if m.SchemaVersion != SchemaVersion {
		return invalidManifestf("schemaVersion is %d, want %d", m.SchemaVersion, SchemaVersion)
	}

	createdAt, err := ParseTimestamp(m.CreatedAt)
	if err != nil {
		return invalidManifestf("createdAt %q: %v", m.CreatedAt, err)
	}
	if !manifestIDPattern.MatchString(m.ID) {
		return invalidManifestf("id %q must match r-<13 digits>-<8 lowercase hex>", m.ID)
	}
	idMs, err := strconv.ParseInt(m.ID[2:15], 10, 64)
	if err != nil {
		return invalidManifestf("id %q timestamp: %v", m.ID, err)
	}
	if idMs != createdAt.UnixMilli() {
		return invalidManifestf("id timestamp %d does not match createdAt %q (%d)", idMs, m.CreatedAt, createdAt.UnixMilli())
	}

	switch m.KindIntent {
	case KindMeeting, KindIdea:
	default:
		return invalidManifestf("kindIntent %q, want meeting or idea", m.KindIntent)
	}
	switch m.InputType {
	case InputAudio, InputText:
	default:
		return invalidManifestf("inputType %q, want audio or text", m.InputType)
	}

	if m.EndedAt != nil {
		endedAt, err := ParseTimestamp(*m.EndedAt)
		if err != nil {
			return invalidManifestf("endedAt %q: %v", *m.EndedAt, err)
		}
		if endedAt.Before(createdAt) {
			return invalidManifestf("endedAt %q is before createdAt %q", *m.EndedAt, m.CreatedAt)
		}
	}

	if m.InputType == InputText {
		if strings.TrimSpace(m.Text) == "" {
			return invalidManifestf("text input requires non-blank text")
		}
		if m.EndedAt != nil {
			return invalidManifestf("text input must not have endedAt")
		}
		if m.Audio != nil {
			return invalidManifestf("text input must not have audio")
		}
		if m.Capture != nil {
			return invalidManifestf("text input must not have capture")
		}
		if len(m.Markers) != 0 {
			return invalidManifestf("text input must not have markers")
		}
		return nil
	}

	if m.EndedAt == nil {
		return invalidManifestf("audio input requires endedAt")
	}
	if m.Audio == nil {
		return invalidManifestf("audio input requires audio")
	}
	if m.Capture == nil {
		return invalidManifestf("audio input requires capture")
	}
	if m.Capture.DeviceName == "" {
		return invalidManifestf("audio input requires capture.deviceName")
	}
	audio := m.Audio
	if audio.Codec != CodecPCM16LE {
		return invalidManifestf("audio.codec %q, want %q", audio.Codec, CodecPCM16LE)
	}
	if audio.SampleRateHz != SampleRateHz {
		return invalidManifestf("audio.sampleRateHz %d, want %d", audio.SampleRateHz, SampleRateHz)
	}
	if audio.Channels != Channels {
		return invalidManifestf("audio.channels %d, want %d", audio.Channels, Channels)
	}
	if len(audio.Chunks) == 0 {
		return invalidManifestf("audio.chunks must not be empty")
	}
	var elapsed int64
	for i := range audio.Chunks {
		chunk := &audio.Chunks[i]
		if chunk.Index != i+1 {
			return invalidManifestf("audio.chunks[%d].index %d, want %d", i, chunk.Index, i+1)
		}
		if want := fmt.Sprintf("audio/%06d.wav", i+1); chunk.File != want {
			return invalidManifestf("audio.chunks[%d].file %q, want %q", i, chunk.File, want)
		}
		if chunk.StartMs != elapsed {
			return invalidManifestf("audio.chunks[%d].startMs %d, want %d", i, chunk.StartMs, elapsed)
		}
		if chunk.DurationMs <= 0 {
			return invalidManifestf("audio.chunks[%d].durationMs %d, want > 0", i, chunk.DurationMs)
		}
		if want := 44 + chunk.DurationMs*32; chunk.Bytes != want {
			return invalidManifestf("audio.chunks[%d].bytes %d, want %d", i, chunk.Bytes, want)
		}
		elapsed += chunk.DurationMs
	}
	if elapsed != audio.TotalDurationMs {
		return invalidManifestf("audio.totalDurationMs %d, want chunk sum %d", audio.TotalDurationMs, elapsed)
	}
	for i, marker := range m.Markers {
		if marker.AtMs < 0 || marker.AtMs > audio.TotalDurationMs {
			return invalidManifestf("markers[%d].atMs %d, want 0..%d", i, marker.AtMs, audio.TotalDurationMs)
		}
	}
	return nil
}
