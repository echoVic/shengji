package vault

import (
	"encoding/json"
	"fmt"
	"os"
)

// LibrarySummary is the read-only projection of a library.json file used for
// listing recordings.
type LibrarySummary struct {
	SchemaVersion int    `json:"schemaVersion"`
	Title         string `json:"title"`
	Processing    struct {
		State string `json:"state"`
	} `json:"processing"`
}

// ReadLibrarySummary reads only the library fields needed by the history view.
// It never modifies the underlying file.
func ReadLibrarySummary(path string) (LibrarySummary, error) {
	var summary LibrarySummary
	raw, err := os.ReadFile(path)
	if err != nil {
		return LibrarySummary{}, err
	}
	if err := json.Unmarshal(raw, &summary); err != nil {
		return LibrarySummary{}, err
	}
	if summary.SchemaVersion != SchemaVersion {
		return LibrarySummary{}, fmt.Errorf("%w: library schemaVersion %d", ErrUnsupportedSchema, summary.SchemaVersion)
	}
	return summary, nil
}
