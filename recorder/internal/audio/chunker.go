package audio

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"shengji/recorder/internal/vault"
)

// Options configures a Chunker. ChunkMs 0 means DefaultChunkMs. StartIndex and
// StartMs place the first chunk on the recording timeline.
type Options struct {
	Dir        string
	ChunkMs    int64
	StartIndex int
	StartMs    int64
}

// Chunker writes 16 kHz mono PCM16 into sequential WAV chunk files. It buffers
// only the open chunk on disk (a .NNNNNN.wav.tmp file) and seals it atomically
// into NNNNNN.wav once it reaches ChunkMs.
type Chunker struct {
	dir           string
	chunkMs       int64
	chunkSamples  int64
	nextIndex     int
	nextStartMs   int64
	activeSamples int64
	file          *os.File
	tempPath      string
}

// NewChunker validates the options and returns a Chunker with no open chunk.
func NewChunker(o Options) (*Chunker, error) {
	chunkMs := o.ChunkMs
	if chunkMs == 0 {
		chunkMs = DefaultChunkMs
	}
	if chunkMs < MinChunkMs || chunkMs > MaxChunkMs {
		return nil, fmt.Errorf("audio: chunk duration %dms is outside [%d, %d]", chunkMs, MinChunkMs, MaxChunkMs)
	}
	if chunkMs%1000 != 0 {
		return nil, fmt.Errorf("audio: chunk duration %dms must be a multiple of 1000", chunkMs)
	}
	if o.StartIndex < 1 {
		return nil, fmt.Errorf("audio: start index %d must be >= 1", o.StartIndex)
	}
	if o.StartMs < 0 {
		return nil, fmt.Errorf("audio: start ms %d must be >= 0", o.StartMs)
	}
	info, err := os.Stat(o.Dir)
	if err != nil {
		return nil, fmt.Errorf("audio: stat chunk dir %s: %w", o.Dir, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("audio: chunk dir %s is not a directory", o.Dir)
	}
	return &Chunker{
		dir:          o.Dir,
		chunkMs:      chunkMs,
		chunkSamples: chunkMs * 16, // 16 samples per millisecond at 16 kHz
		nextIndex:    o.StartIndex,
		nextStartMs:  o.StartMs,
	}, nil
}

// Write appends PCM16 samples and returns every chunk sealed as a result, in
// order. Any data beyond a chunk boundary starts the next chunk. Odd byte
// counts are rejected before any state changes.
func (c *Chunker) Write(pcm16 []byte) ([]vault.Chunk, error) {
	if len(pcm16)%2 != 0 {
		return nil, fmt.Errorf("audio: PCM16 payload length %d is odd", len(pcm16))
	}
	if len(pcm16) == 0 {
		return nil, nil
	}

	samples := int64(len(pcm16) / 2)
	var sealed []vault.Chunk
	for samples > 0 {
		if err := c.openActive(); err != nil {
			return sealed, err
		}
		room := c.chunkSamples - c.activeSamples
		if room <= 0 {
			return sealed, fmt.Errorf("audio: chunk %d is already full", c.nextIndex)
		}
		take := samples
		if take > room {
			take = room
		}
		n := int(take) * 2
		if _, err := c.file.Write(pcm16[:n]); err != nil {
			return sealed, fmt.Errorf("audio: write chunk %d: %w", c.nextIndex, err)
		}
		pcm16 = pcm16[n:]
		samples -= take
		c.activeSamples += take
		if c.activeSamples == c.chunkSamples {
			ch, ok, err := c.sealActive()
			if err != nil {
				return sealed, err
			}
			if ok {
				sealed = append(sealed, ch)
			}
		}
	}
	return sealed, nil
}

// Seal closes the active chunk at a whole-millisecond boundary, discarding any
// sub-millisecond tail. With no whole millisecond pending it removes the temp
// file and returns ok=false without advancing the index or start time.
func (c *Chunker) Seal() (vault.Chunk, bool, error) {
	return c.sealActive()
}

func (c *Chunker) sealActive() (vault.Chunk, bool, error) {
	wholeMs := c.activeSamples / 16
	if wholeMs == 0 {
		if err := c.discardActive(); err != nil {
			return vault.Chunk{}, false, fmt.Errorf("audio: discard empty chunk %d: %w", c.nextIndex, err)
		}
		c.activeSamples = 0
		return vault.Chunk{}, false, nil
	}
	if c.file == nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: chunk %d has no open temp file", c.nextIndex)
	}

	wholeBytes := wholeMs * BytesPerMs
	f := c.file
	if err := f.Truncate(int64(WAVHeaderSize) + wholeBytes); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: truncate chunk %d: %w", c.nextIndex, err)
	}
	hdr := WAVHeader(uint32(wholeBytes))
	if _, err := f.WriteAt(hdr[:], 0); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: write header for chunk %d: %w", c.nextIndex, err)
	}
	if err := f.Sync(); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: sync chunk %d: %w", c.nextIndex, err)
	}
	if err := f.Close(); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: close chunk %d: %w", c.nextIndex, err)
	}
	c.file = nil

	finalPath := filepath.Join(c.dir, fmt.Sprintf("%06d.wav", c.nextIndex))
	if err := os.Rename(c.tempPath, finalPath); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: rename chunk %d into place: %w", c.nextIndex, err)
	}
	c.tempPath = ""
	if err := vault.SyncDir(c.dir); err != nil {
		return vault.Chunk{}, false, fmt.Errorf("audio: sync chunk directory: %w", err)
	}

	ch := vault.Chunk{
		Index:      c.nextIndex,
		File:       fmt.Sprintf("audio/%06d.wav", c.nextIndex),
		StartMs:    c.nextStartMs,
		DurationMs: wholeMs,
		Bytes:      int64(WAVHeaderSize) + wholeBytes,
	}
	c.nextIndex++
	c.nextStartMs += wholeMs
	c.activeSamples = 0
	return ch, true, nil
}

// ElapsedMs is the recording timeline position after the bytes written so far,
// floored to whole milliseconds.
func (c *Chunker) ElapsedMs() int64 {
	return c.nextStartMs + c.activeSamples/16
}

// ActiveInfo returns the index and start offset of the chunk currently being
// written (or the next chunk when none is open).
func (c *Chunker) ActiveInfo() (index int, startMs int64) {
	return c.nextIndex, c.nextStartMs
}

// Abort closes and removes the open temp chunk without sealing it. Already
// sealed chunks and the timeline position of the next chunk are unchanged.
func (c *Chunker) Abort() error {
	if err := c.discardActive(); err != nil {
		return fmt.Errorf("audio: abort chunk %d: %w", c.nextIndex, err)
	}
	c.activeSamples = 0
	return nil
}

// openActive creates the next temp chunk with a placeholder 44-byte header.
func (c *Chunker) openActive() error {
	if c.file != nil {
		return nil
	}
	tempPath := filepath.Join(c.dir, fmt.Sprintf(".%06d.wav.tmp", c.nextIndex))
	f, err := os.OpenFile(tempPath, os.O_CREATE|os.O_RDWR|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("audio: create temp chunk %s: %w", tempPath, err)
	}
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		_ = os.Remove(tempPath)
		return fmt.Errorf("audio: chmod temp chunk %s: %w", tempPath, err)
	}
	hdr := WAVHeader(0)
	if _, err := f.Write(hdr[:]); err != nil {
		_ = f.Close()
		_ = os.Remove(tempPath)
		return fmt.Errorf("audio: write placeholder header %s: %w", tempPath, err)
	}
	c.file = f
	c.tempPath = tempPath
	return nil
}

// discardActive closes and removes the open temp chunk, if any.
func (c *Chunker) discardActive() error {
	var firstErr error
	if c.file != nil {
		if err := c.file.Close(); err != nil {
			firstErr = fmt.Errorf("audio: close temp chunk %s: %w", c.tempPath, err)
		}
		c.file = nil
	}
	if c.tempPath != "" {
		if err := os.Remove(c.tempPath); err != nil && !errors.Is(err, os.ErrNotExist) && firstErr == nil {
			firstErr = fmt.Errorf("audio: remove temp chunk %s: %w", c.tempPath, err)
		}
		c.tempPath = ""
	}
	return firstErr
}
