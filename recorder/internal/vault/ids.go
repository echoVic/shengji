package vault

import (
	"encoding/hex"
	"fmt"
	"io"
	"time"
)

// NewID builds a recording ID from the UTC millisecond timestamp and four bytes
// read from r.
func NewID(now time.Time, r io.Reader) (string, error) {
	var b [4]byte
	if _, err := io.ReadFull(r, b[:]); err != nil {
		return "", fmt.Errorf("vault: read ID entropy: %w", err)
	}
	return fmt.Sprintf("r-%013d-%s", now.UTC().UnixMilli(), hex.EncodeToString(b[:])), nil
}
