package history

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"shengji/recorder/internal/audio"
	"shengji/recorder/internal/session"
	"shengji/recorder/internal/vault"
)

// PlaybackChunk is one sealed WAV chunk positioned on the recording timeline.
type PlaybackChunk struct {
	Path       string
	StartMs    int64
	DurationMs int64
	DataBytes  int64
}

// Playback is the ordered list of WAV chunks that make up one recording.
type Playback struct {
	ID      string
	TotalMs int64
	Chunks  []PlaybackChunk
}

// ErrNoPlayback reports an entry that has no audio to play (such as a text
// note or an audio session with no sealed chunks).
var ErrNoPlayback = errors.New("history: no playback available")

// PlaybackFor resolves the chunk files of row from the vault. It only reads:
// every chunk is validated with audio.InspectWAV and must agree with its
// manifest metadata.
func PlaybackFor(root string, row Row) (Playback, error) {
	switch row.Source {
	case SourceSession:
		f, err := session.Load(root, row.ID)
		if err != nil {
			return Playback{}, err
		}
		if f.InputType == vault.InputText || len(f.Chunks) == 0 {
			return Playback{}, fmt.Errorf("%w: session %s", ErrNoPlayback, row.ID)
		}
		return buildPlayback(row.ID, session.Dir(root, row.ID), f.Chunks, f.ElapsedMs)
	case SourceInbox:
		base := filepath.Join(vault.InboxDir(root), row.ID)
		return manifestPlayback(row.ID, base)
	case SourceLibrary:
		base := filepath.Join(vault.LibraryDir(root), row.ID, "source")
		return manifestPlayback(row.ID, base)
	default:
		return Playback{}, fmt.Errorf("history: playback: unknown source %q for %s", row.Source, row.ID)
	}
}

func manifestPlayback(id, base string) (Playback, error) {
	m, err := readManifest(filepath.Join(base, "manifest.json"))
	if err != nil {
		return Playback{}, err
	}
	if m.InputType == vault.InputText || m.Audio == nil || len(m.Audio.Chunks) == 0 {
		return Playback{}, fmt.Errorf("%w: %s", ErrNoPlayback, id)
	}
	return buildPlayback(id, base, m.Audio.Chunks, m.Audio.TotalDurationMs)
}

func buildPlayback(id, base string, chunks []vault.Chunk, totalMs int64) (Playback, error) {
	if len(chunks) == 0 {
		return Playback{}, fmt.Errorf("%w: %s", ErrNoPlayback, id)
	}
	p := Playback{ID: id, TotalMs: totalMs, Chunks: make([]PlaybackChunk, 0, len(chunks))}
	for _, ch := range chunks {
		path := filepath.Join(base, ch.File)
		dataBytes, err := audio.InspectWAV(path)
		if err != nil {
			return Playback{}, fmt.Errorf("history: playback %s chunk %d: %w", id, ch.Index, err)
		}
		expectedBytes := ch.Bytes - audio.WAVHeaderSize
		expectedDurationBytes := ch.DurationMs * audio.BytesPerMs
		if dataBytes != expectedBytes || dataBytes != expectedDurationBytes {
			return Playback{}, fmt.Errorf(
				"history: playback %s chunk %d: data bytes %d do not match bytes-44 %d and duration*32 %d",
				id, ch.Index, dataBytes, expectedBytes, expectedDurationBytes)
		}
		p.Chunks = append(p.Chunks, PlaybackChunk{
			Path:       path,
			StartMs:    ch.StartMs,
			DurationMs: ch.DurationMs,
			DataBytes:  dataBytes,
		})
	}
	return p, nil
}

// SequenceReader exposes a Playback as one virtual, seekable WAV file: a
// synthesized 44-byte WAV header followed by every chunk's PCM data with the
// per-chunk headers omitted. Chunk files are opened on demand and only the
// current chunk file is kept open; PCM data is never copied in full.
type SequenceReader struct {
	header  [audio.WAVHeaderSize]byte
	size    int64
	pos     int64
	chunks  []sequenceChunk
	file    *os.File
	fileIdx int
	closed  bool
}

type sequenceChunk struct {
	path      string
	dataStart int64
	dataBytes int64
}

var (
	_ io.ReadSeeker = (*SequenceReader)(nil)
	_ io.Closer     = (*SequenceReader)(nil)
)

// maxWAVPayload is the largest PCM payload a canonical uint32 WAV header can
// describe (data size plus the 36-byte header bookkeeping in the RIFF size).
const maxWAVPayload = int64(1<<32 - 1 - 36)

// NewSequenceReader validates p and returns a reader over its virtual WAV.
func NewSequenceReader(p Playback) (*SequenceReader, error) {
	if len(p.Chunks) == 0 {
		return nil, fmt.Errorf("history: playback %s has no chunks", p.ID)
	}
	r := &SequenceReader{fileIdx: -1, chunks: make([]sequenceChunk, 0, len(p.Chunks))}
	var dataBytes int64
	for i, ch := range p.Chunks {
		if ch.Path == "" {
			return nil, fmt.Errorf("history: playback %s chunk %d has an empty path", p.ID, i+1)
		}
		if ch.DataBytes <= 0 {
			return nil, fmt.Errorf("history: playback %s chunk %d has data bytes %d, want > 0", p.ID, i+1, ch.DataBytes)
		}
		if ch.DataBytes > maxWAVPayload-dataBytes {
			return nil, fmt.Errorf("history: playback %s is too large for a WAV header", p.ID)
		}
		r.chunks = append(r.chunks, sequenceChunk{
			path:      ch.Path,
			dataStart: dataBytes,
			dataBytes: ch.DataBytes,
		})
		dataBytes += ch.DataBytes
	}
	r.header = audio.WAVHeader(uint32(dataBytes))
	r.size = int64(audio.WAVHeaderSize) + dataBytes
	return r, nil
}

// chunkIndex finds the chunk holding dataPos in the concatenated PCM stream.
func (r *SequenceReader) chunkIndex(dataPos int64) int {
	lo, hi := 0, len(r.chunks)
	for lo < hi {
		mid := lo + (hi-lo)/2
		c := &r.chunks[mid]
		switch {
		case dataPos < c.dataStart:
			hi = mid
		case dataPos >= c.dataStart+c.dataBytes:
			lo = mid + 1
		default:
			return mid
		}
	}
	return -1
}

func (r *SequenceReader) openChunk(idx int) (*os.File, error) {
	if r.file != nil && r.fileIdx == idx {
		return r.file, nil
	}
	if r.file != nil {
		_ = r.file.Close()
		r.file = nil
		r.fileIdx = -1
	}
	f, err := os.Open(r.chunks[idx].path)
	if err != nil {
		return nil, fmt.Errorf("history: open playback chunk %s: %w", r.chunks[idx].path, err)
	}
	r.file = f
	r.fileIdx = idx
	return f, nil
}

// Read fills p with the virtual WAV stream and reports io.EOF at its end.
func (r *SequenceReader) Read(p []byte) (int, error) {
	if r.closed {
		return 0, os.ErrClosed
	}
	if len(p) == 0 {
		if r.pos >= r.size {
			return 0, io.EOF
		}
		return 0, nil
	}
	if r.pos >= r.size {
		return 0, io.EOF
	}
	written := 0
	for written < len(p) && r.pos < r.size {
		if r.pos < int64(audio.WAVHeaderSize) {
			n := copy(p[written:], r.header[r.pos:])
			written += n
			r.pos += int64(n)
			continue
		}
		dataPos := r.pos - int64(audio.WAVHeaderSize)
		idx := r.chunkIndex(dataPos)
		if idx < 0 {
			return written, fmt.Errorf("history: playback position %d is outside its chunks", r.pos)
		}
		c := &r.chunks[idx]
		off := dataPos - c.dataStart
		remaining := c.dataBytes - off
		buf := p[written:]
		if int64(len(buf)) > remaining {
			buf = buf[:remaining]
		}
		f, err := r.openChunk(idx)
		if err != nil {
			if written > 0 {
				return written, err
			}
			return 0, err
		}
		n, err := f.ReadAt(buf, int64(audio.WAVHeaderSize)+off)
		written += n
		r.pos += int64(n)
		if err != nil {
			if errors.Is(err, io.EOF) && n == len(buf) {
				continue
			}
			if errors.Is(err, io.EOF) {
				err = io.ErrUnexpectedEOF
			}
			return written, err
		}
	}
	return written, nil
}

// Seek mirrors bytes.Reader for the three standard whence values. The reader
// allows positions in [0, size]; a negative or past-the-end position and an
// invalid whence return an error without moving the cursor.
func (r *SequenceReader) Seek(offset int64, whence int) (int64, error) {
	if r.closed {
		return 0, os.ErrClosed
	}
	var abs int64
	switch whence {
	case io.SeekStart:
		abs = offset
	case io.SeekCurrent:
		abs = r.pos + offset
	case io.SeekEnd:
		abs = r.size + offset
	default:
		return 0, fmt.Errorf("history: seek: invalid whence %d", whence)
	}
	if abs < 0 {
		return 0, fmt.Errorf("history: seek: negative position %d", abs)
	}
	if abs > r.size {
		return 0, fmt.Errorf("history: seek: position %d is past the end %d", abs, r.size)
	}
	r.pos = abs
	return abs, nil
}

// Close closes the chunk file currently held open. It is idempotent.
func (r *SequenceReader) Close() error {
	if r.closed {
		return nil
	}
	r.closed = true
	if r.file == nil {
		return nil
	}
	err := r.file.Close()
	r.file = nil
	r.fileIdx = -1
	return err
}
