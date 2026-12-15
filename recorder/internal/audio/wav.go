package audio

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
)

const (
	SampleRateHz   = 16000
	Channels       = 1
	BitsPerSample  = 16
	WAVHeaderSize  = 44
	BytesPerMs     = 32
	MinChunkMs     = 15000
	MaxChunkMs     = 60000
	DefaultChunkMs = 30000
)

// ErrBadWAV marks a WAV whose header or length does not match the recorder
// format: 16 kHz, mono, 16-bit little-endian PCM in whole 32-byte frames.
var ErrBadWAV = errors.New("audio: invalid WAV")

// WAVHeader returns the canonical 44-byte little-endian WAV header for
// dataBytes bytes of 16 kHz mono PCM16 data.
func WAVHeader(dataBytes uint32) [WAVHeaderSize]byte {
	var h [WAVHeaderSize]byte
	copy(h[0:4], "RIFF")
	binary.LittleEndian.PutUint32(h[4:8], 36+dataBytes)
	copy(h[8:12], "WAVE")
	copy(h[12:16], "fmt ")
	binary.LittleEndian.PutUint32(h[16:20], 16)
	binary.LittleEndian.PutUint16(h[20:22], 1) // PCM
	binary.LittleEndian.PutUint16(h[22:24], Channels)
	binary.LittleEndian.PutUint32(h[24:28], SampleRateHz)
	binary.LittleEndian.PutUint32(h[28:32], SampleRateHz*Channels*BitsPerSample/8)
	binary.LittleEndian.PutUint16(h[32:34], Channels*BitsPerSample/8)
	binary.LittleEndian.PutUint16(h[34:36], BitsPerSample)
	copy(h[36:40], "data")
	binary.LittleEndian.PutUint32(h[40:44], dataBytes)
	return h
}

// InspectWAV reads path without modifying it and returns the number of PCM
// data bytes after the 44-byte header.
func InspectWAV(path string) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, fmt.Errorf("audio: inspect WAV %s: %w", path, err)
	}
	defer f.Close()

	var hdr [WAVHeaderSize]byte
	if _, err := io.ReadFull(f, hdr[:]); err != nil {
		return 0, fmt.Errorf("%w: %s: cannot read 44-byte header: %v", ErrBadWAV, path, err)
	}
	dataSize, err := validateWAVHeader(hdr[:])
	if err != nil {
		return 0, fmt.Errorf("%w: %s: %v", ErrBadWAV, path, err)
	}
	info, err := f.Stat()
	if err != nil {
		return 0, fmt.Errorf("audio: stat WAV %s: %w", path, err)
	}
	if info.Size() != int64(WAVHeaderSize)+int64(dataSize) {
		return 0, fmt.Errorf("%w: %s: file size %d != 44 + data size %d", ErrBadWAV, path, info.Size(), dataSize)
	}
	return int64(dataSize), nil
}

// validateWAVHeader checks the fixed recorder WAV format and returns dataSize.
func validateWAVHeader(h []byte) (uint32, error) {
	if len(h) < WAVHeaderSize {
		return 0, fmt.Errorf("header is %d bytes, want %d", len(h), WAVHeaderSize)
	}
	if string(h[0:4]) != "RIFF" {
		return 0, fmt.Errorf("RIFF magic = %q", h[0:4])
	}
	if string(h[8:12]) != "WAVE" {
		return 0, fmt.Errorf("WAVE id = %q", h[8:12])
	}
	if string(h[12:16]) != "fmt " {
		return 0, fmt.Errorf("fmt id = %q", h[12:16])
	}
	if size := binary.LittleEndian.Uint32(h[16:20]); size != 16 {
		return 0, fmt.Errorf("fmt chunk size = %d, want 16", size)
	}
	if format := binary.LittleEndian.Uint16(h[20:22]); format != 1 {
		return 0, fmt.Errorf("audio format = %d, want 1 (PCM)", format)
	}
	if ch := binary.LittleEndian.Uint16(h[22:24]); ch != Channels {
		return 0, fmt.Errorf("channels = %d, want %d", ch, Channels)
	}
	if rate := binary.LittleEndian.Uint32(h[24:28]); rate != SampleRateHz {
		return 0, fmt.Errorf("sample rate = %d, want %d", rate, SampleRateHz)
	}
	if rate := binary.LittleEndian.Uint32(h[28:32]); rate != SampleRateHz*Channels*BitsPerSample/8 {
		return 0, fmt.Errorf("byte rate = %d, want %d", rate, SampleRateHz*Channels*BitsPerSample/8)
	}
	if align := binary.LittleEndian.Uint16(h[32:34]); align != Channels*BitsPerSample/8 {
		return 0, fmt.Errorf("block align = %d, want %d", align, Channels*BitsPerSample/8)
	}
	if bits := binary.LittleEndian.Uint16(h[34:36]); bits != BitsPerSample {
		return 0, fmt.Errorf("bits per sample = %d, want %d", bits, BitsPerSample)
	}
	if string(h[36:40]) != "data" {
		return 0, fmt.Errorf("data id = %q", h[36:40])
	}
	dataSize := binary.LittleEndian.Uint32(h[40:44])
	if dataSize == 0 {
		return 0, fmt.Errorf("data size is 0")
	}
	if dataSize%BytesPerMs != 0 {
		return 0, fmt.Errorf("data size %d is not a multiple of %d", dataSize, BytesPerMs)
	}
	if riffSize := binary.LittleEndian.Uint32(h[4:8]); riffSize != 36+dataSize {
		return 0, fmt.Errorf("RIFF size = %d, want %d", riffSize, 36+dataSize)
	}
	return dataSize, nil
}

// RepairTempWAV makes a crashed temp chunk inspectable in place: it rounds the
// PCM payload down to whole 32-byte millisecond frames, truncates the tail and
// rewrites the header. A temp with no whole frame is left for the caller to
// remove and reported as 0, nil. It never renames or deletes the file.
func RepairTempWAV(path string) (int64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, fmt.Errorf("audio: stat temp WAV %s: %w", path, err)
	}
	size := info.Size()
	if size < WAVHeaderSize {
		return 0, fmt.Errorf("%w: %s: temp file is %d bytes, shorter than %d", ErrBadWAV, path, size, WAVHeaderSize)
	}
	whole := (size - WAVHeaderSize) / int64(BytesPerMs) * int64(BytesPerMs)
	if whole == 0 {
		return 0, nil
	}

	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return 0, fmt.Errorf("audio: open temp WAV %s: %w", path, err)
	}
	if err := f.Truncate(int64(WAVHeaderSize) + whole); err != nil {
		_ = f.Close()
		return 0, fmt.Errorf("audio: truncate temp WAV %s: %w", path, err)
	}
	hdr := WAVHeader(uint32(whole))
	if _, err := f.WriteAt(hdr[:], 0); err != nil {
		_ = f.Close()
		return 0, fmt.Errorf("audio: write repaired header %s: %w", path, err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return 0, fmt.Errorf("audio: sync repaired temp WAV %s: %w", path, err)
	}
	if err := f.Close(); err != nil {
		return 0, fmt.Errorf("audio: close repaired temp WAV %s: %w", path, err)
	}
	return whole, nil
}
