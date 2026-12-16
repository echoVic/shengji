package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"shengji/recorder/internal/history"
	"shengji/recorder/internal/vault"
)

// validRecordID keeps native management inside its library/<id> directory.
func validRecordID(id string) bool {
	return id != "" && id != "." && id != ".." && filepath.Base(id) == id && !strings.ContainsAny(id, `/\`)
}

func (a *application) rowDir(row history.Row) (string, bool) {
	if !validRecordID(row.ID) {
		return "", false
	}
	switch row.Source {
	case history.SourceLibrary:
		return filepath.Join(vault.LibraryDir(a.root), row.ID), true
	case history.SourceInbox:
		return filepath.Join(vault.InboxDir(a.root), row.ID), true
	default:
		return "", false
	}
}

func (a *application) selectedRow() (history.Row, bool) {
	id := a.sig.selectedID.Get()
	for _, row := range a.sig.rows.Get() {
		if row.ID == id {
			return row, true
		}
	}
	return history.Row{}, false
}

// visibleCount reports how many rows the current search and filter leave.
func (a *application) visibleCount() int {
	count := 0
	for _, row := range a.sig.rows.Get() {
		if a.rowMatches(row) {
			count++
		}
	}
	return count
}

func (a *application) rowMatches(row history.Row) bool {
	switch a.sig.filter.Get() {
	case "meeting":
		if row.Kind != vault.KindMeeting {
			return false
		}
	case "idea":
		if row.Kind != vault.KindIdea {
			return false
		}
	case "issue":
		if row.Status != history.StatusIssue {
			return false
		}
	}
	q := strings.ToLower(strings.TrimSpace(a.sig.query.Get()))
	return q == "" || strings.Contains(strings.ToLower(row.Title), q) || strings.Contains(strings.ToLower(kindLabel(row.Kind)), q) || strings.Contains(strings.ToLower(history.StatusLabel(row.Status)), q)
}

func (a *application) selectRow(row history.Row) {
	a.sig.selectedID.Set(row.ID)
	a.sig.renaming.Set(false)
	a.sig.manageNotice.Set("")
}

func (a *application) ensureSelection() {
	if _, ok := a.selectedRow(); ok {
		return
	}
	for _, row := range a.sig.rows.Get() {
		if a.rowMatches(row) {
			a.sig.selectedID.Set(row.ID)
			return
		}
	}
	a.sig.selectedID.Set("")
}

func (a *application) confirmDelete(row history.Row) {
	dir, ok := a.rowDir(row)
	if !ok {
		dialogError("无法删除这条记录", "正在录制的条目请先在录音台结束或取消。")
		return
	}
	_ = dir
	res, err := dialogMessage(mygo.MessageOptions{
		Type:               mygo.MessageWarning,
		Message:            "删除这条录音？",
		Detail:             fmt.Sprintf("「%s」将被移到废纸篓；录音、逐字稿和整理结果都可从废纸篓恢复。", row.Title),
		Buttons:            []string{"取消", "移到废纸篓"},
		CancelButton:       0,
		DestructiveButtons: []int{1},
	})
	if err != nil {
		dialogError("无法删除录音", err.Error())
		return
	}
	if res.Button != 1 {
		return
	}
	if err := a.deleteRecord(row); err != nil {
		dialogError("无法删除录音", err.Error())
		return
	}
}

func (a *application) deleteRecord(row history.Row) error {
	dir, ok := a.rowDir(row)
	if !ok {
		return fmt.Errorf("这条记录还不能删除")
	}
	if _, err := os.Stat(dir); err != nil {
		return err
	}
	trashRoot := vault.TrashDir(a.root)
	if err := os.MkdirAll(trashRoot, 0o700); err != nil {
		return err
	}
	target := filepath.Join(trashRoot, row.ID)
	if _, err := os.Lstat(target); err == nil {
		target = filepath.Join(trashRoot, fmt.Sprintf("%s-%d", row.ID, time.Now().UnixMilli()))
		for suffix := 1; ; suffix++ {
			if _, err := os.Lstat(target); os.IsNotExist(err) {
				break
			}
			target = filepath.Join(trashRoot, fmt.Sprintf("%s-%d-%d", row.ID, time.Now().UnixMilli(), suffix))
		}
	}
	if err := os.Rename(dir, target); err != nil {
		return err
	}
	a.uiUpdate(func() {
		if a.sig.selectedID.Get() == row.ID {
			a.sig.selectedID.Set("")
		}
		a.sig.renaming.Set(false)
		a.sig.manageNotice.Set("录音已移到废纸篓，可在访达中恢复。")
	})
	a.refresh()
	return nil
}

func (a *application) saveRename(row history.Row, raw string) {
	title := strings.TrimSpace(raw)
	if title == "" {
		dialogError("无法重命名", "标题不能为空。")
		return
	}
	if row.Source != history.SourceLibrary {
		dialogError("无法重命名", "这条记录还在整理中，稍后再试。")
		return
	}
	dir, ok := a.rowDir(row)
	if !ok {
		dialogError("无法重命名", "无效的记录。")
		return
	}
	path := filepath.Join(dir, "library.json")
	data, err := os.ReadFile(path)
	if err != nil {
		dialogError("无法重命名", err.Error())
		return
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(data, &doc); err != nil {
		dialogError("无法重命名", err.Error())
		return
	}
	titleJSON, _ := json.Marshal(title)
	doc["title"] = titleJSON
	doc["titleEdited"] = json.RawMessage("true")
	nowJSON, _ := json.Marshal(time.Now().UTC().Format(time.RFC3339Nano))
	doc["updatedAt"] = nowJSON
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		dialogError("无法重命名", err.Error())
		return
	}
	out = append(out, '\n')
	tmp := filepath.Join(dir, fmt.Sprintf(".library-rename-%d.tmp", time.Now().UnixNano()))
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		dialogError("无法重命名", err.Error())
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		dialogError("无法重命名", err.Error())
		return
	}
	a.uiUpdate(func() {
		a.sig.renaming.Set(false)
		a.sig.manageNotice.Set("标题已重命名，DSH 录音库会在下次同步时更新。")
	})
	a.refresh()
}
