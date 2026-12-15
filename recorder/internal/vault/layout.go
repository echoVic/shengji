package vault

import (
	"fmt"
	"os"
	"path/filepath"
)

const (
	sessionsDirName = "sessions"
	inboxDirName    = "inbox"
	libraryDirName  = "library"
	indexDirName    = "index"
	stateDirName    = ".state"
	tmpDirName      = ".tmp"
	trashDirName    = ".trash"
)

// DefaultRoot returns the default Vault location on this computer.
func DefaultRoot() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("vault: locate home directory: %w", err)
	}
	return filepath.Join(home, "Library", "Application Support", "Shengji", "Vault"), nil
}

func SessionsDir(root string) string { return filepath.Join(root, sessionsDirName) }
func InboxDir(root string) string    { return filepath.Join(root, inboxDirName) }
func LibraryDir(root string) string  { return filepath.Join(root, libraryDirName) }
func IndexDir(root string) string    { return filepath.Join(root, indexDirName) }
func StateDir(root string) string    { return filepath.Join(root, stateDirName) }
func TmpDir(root string) string      { return filepath.Join(root, tmpDirName) }
func TrashDir(root string) string    { return filepath.Join(root, trashDirName) }

// EnsureLayout creates the seven top-level Vault directories with mode 0700.
// It is idempotent and creates no files.
func EnsureLayout(root string) error {
	names := []string{
		sessionsDirName,
		inboxDirName,
		libraryDirName,
		indexDirName,
		stateDirName,
		tmpDirName,
		trashDirName,
	}
	for _, name := range names {
		dir := filepath.Join(root, name)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("vault: create %s: %w", dir, err)
		}
		if err := os.Chmod(dir, 0o700); err != nil {
			return fmt.Errorf("vault: chmod %s: %w", dir, err)
		}
	}
	return nil
}
