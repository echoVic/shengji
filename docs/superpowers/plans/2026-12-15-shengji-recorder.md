# 声记录音机与共享 v1 契约夹具实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `recorder/` 构建固定 MyGo v1.0.0-beta.13 的 macOS 原生「声记」录音机，并交付共享 v1 契约夹具；可靠完成 16 kHz 单声道 PCM16 录音、30 秒分块封口、暂停/继续/标重点、会议与灵感/纯文字便签、崩溃恢复、历史回放，并通过 `inbox/` 原子交接给 DSH。

**Architecture:** `internal/vault`、`audio`、`session`、`control`、`history` 是纯 Go 包，承担契约、持久化、分块、单会话状态机与读模型，全部用表驱动单测覆盖。MyGo 只留在 `main.go` 的原生 UI、托盘、全局快捷键、权限流、KeepAwake 与 `audiocapture` 适配层，且很薄。录音先写 `sessions/<id>/`，正常结束或启动恢复后用同文件系统 rename 原子发布到 `inbox/<id>/`，之后不再修改。所有入口（主窗口、托盘、热键）调用同一个 `control.Controller`。

**Tech Stack:** Go 1.27.3（每条 Go 命令前缀 `GOTOOLCHAIN=go1.27.3`）、module `shengji/recorder`、`github.com/egoist/mygo v1.0.0-beta.13` 原生 UI、`plugins/audiocapture`（仅麦克风）、`plugin/permissionflow`、`mygo.GlobalShortcut`、`mygo.NewTray`、`mygo.Power.KeepAwake`；标准库。不用 Bun、WebView、cgo、SQLite 或第三方库。

**Spec:** [2026-12-15-dsh-voice-recorder-design.md](../specs/2026-12-15-dsh-voice-recorder-design.md)

## Global Constraints

- 范围只含录音机与共享契约夹具：只创建/修改 `recorder/**` 与 `contracts/fixtures/**`；不写 DSH 插件，不改设计文档，不 commit 本计划文件。
- 所有 Go 命令在 `recorder/` 下、以 `GOTOOLCHAIN=go1.27.3` 开头运行（机器默认 Go 1.24.2 不能用）。固定 `github.com/egoist/mygo v1.0.0-beta.13`；不得升级或回退。只用 MyGo 原生 UI（`ui` 包 + `mygo.json`），不用 `mygo.config.ts`、WebView、Bun。
- 固定录音库根 `~/Library/Application Support/Shengji/Vault/`（`vault.DefaultRoot()`）。顶层只允许 `sessions/`、`inbox/`、`library/`、`index/`、`.state/`、`.tmp/`、`.trash/`。目录 0700，文件 0600；Vault 不进 git。测试一律用 `t.TempDir()`，不得读写真实 Vault。
- 所有权：录音机只在 `sessions/<id>/` 与 `inbox/<id>/` 创建条目；发布到 `inbox/` 后不改。录音机只读 `library/<id>/library.json` 的 `title`、`processing.state`（以及为拒绝未知版本的 `schemaVersion`）和 `library/<id>/source/manifest.json`。不写 `library.json`、`derived/`、`index/`、`.state/`；不转写、不调用模型、不发网络请求。已入库内容的删除只由 DSH 做；录音机只丢弃自己未发布的 `sessions` 会话。
- 冻结 ID：`r-<13 位 Unix 毫秒时间戳>-<8 位小写十六进制>`，且时间戳等于 `createdAt` 的 Unix 毫秒。`schemaVersion` 必须是 1；更高的未知版本显式拒绝。
- 冻结字段名：`manifest.json` = `schemaVersion,id,kindIntent,inputType,createdAt,endedAt,text,recovered,audio,markers,capture`；`audio` = `codec,sampleRateHz,channels,totalDurationMs,chunks`；chunk = `index,file,startMs,durationMs,bytes`；marker = `atMs,text`；capture = `deviceName`。`library.json` = `schemaVersion,id,title,titleEdited,kind,tags,userText,createdAt,updatedAt,processing{state,error},current{transcript,analysis}`。processing.state 取值 `queued|transcribing|transcribed|analyzing|ready|needs_setup|failed`。
- 音频：`codec="pcm_s16le"`，`sampleRateHz=16000`，`channels=1`；每个块是独立合法 WAV（标准 44 字节头）；`startMs` 沿不含暂停的录音时间线累加（首块 0，等于前块 durationMs 之和），`totalDurationMs` 等于末尾；`durationMs>0`，`bytes=44+durationMs*32`；`0<=marker.atMs<=totalDurationMs`。text 类型：`audio`、`endedAt`、`capture` 为 null，`text` 必填非空，`markers` 为 []。audio 类型 `endedAt` 非空、`capture.deviceName` 非空，`text` 可为空。块时长可配置 15–60 秒，默认 30 秒。
- 原子边界：先把 `manifest.json` 原子写入 `sessions/<id>/`，移除 `session.json`，然后 `os.Rename` 整个目录到 `inbox/<id>/` 并 fsync 父目录；绝不覆盖已存在的 inbox 条目。发布后只读。
- 单会话：同一时刻最多一个活动会话（含暂停），主窗口/托盘/热键共享一个 `control.Controller`。会议或灵感录音活跃（含暂停）时按「记灵感」只给当前录音加 marker，不新开；按「开始会议」只带出现有窗口，不新开也不结束；灵感录音必须显式结束或取消后才能开会议。空闲时绝不自动开始录音。
- 只录麦克风：`audiocapture.Options.SystemAudio` 必须保持 false；不启用系统内录。不得传 `VAD`（`VAD==nil`），VAD 不得作为停止条件；不用 `RecordToWAV` 做长录（外层自己封口、清单和恢复）。
- 麦克风权限：每次开始录音前 `permissionflow.Check(permissionflow.Microphone)`；未 `Granted` 不得启动采集。先 `Request(ctx, Microphone)`，仍被拒则 `OpenSettings(Microphone)`（麦克风没有 Guide 面板）。已记住的 `DeviceID` 不存在时必须明确报错，不得静默改用默认设备。设备断开或采集报错时必须封口、保存已录部分并提示，不能丢。
- 崩溃恢复：启动先 `session.RecoverAll`。已封口块必须保留；未封口 temp 按 PCM 数据量重写 44 字节头修复，可修就修，不足 1 ms 或无法修复就舍弃；恢复产出 `recovered:true` 并通知。恢复不依赖 DSH 在线，不得覆盖旧封口块。
- 日志只写记录 ID、阶段、错误码；不写正文、标记文字或音频。不新增任何网络读取。先写失败测试再实现；每个 Task 最后一步提交，提交信息用该 Task 最后一步给出的消息。不提交 `recorder/build/` 与 `recorder/.mygo/`。

## Review Focus

- **封口块已落盘但 `session.json` 还是旧内容时崩溃** → 恢复必须扫描磁盘、把合法 sealed 块纳入结果，产出 `recovered:true` 而不是只信清单。由 Task 4 `TestRecoverReadsSealedChunksMissingFromSession` 覆盖。
- **暂停中的灵感录音按「开始会议」或「记灵感」** → 必须不新建、不自动结束、不改 ID；只返回 `RevealActive`。由 Task 5 `TestSingleSessionRouting` 覆盖。
- **`library.json` 是更高 schemaVersion、坏 JSON 或未知 processing.state** → 列表行必须显示「有问题」且绝不改写该文件。由 Task 6 `TestListMapsUnknownStateToIssue` 与 `TestListLeavesLibraryFileUntouched` 覆盖。
- **刚点开始就结束（0 采样或不足 1 ms）** → 不得发布 totalDurationMs=0 / 空 chunks 的非法 manifest，不得留 inbox 残骸；会话仍可取消。由 Task 5 `TestFinishWithNoAudioPublishesNothing` 覆盖。
- **记住的麦克风 ID 已不在设备列表** → 不能静默改用默认设备，必须报错并引导重新选择。由 Task 7 `TestResolveDeviceDoesNotSilentlyFallBack` 覆盖；真实拔麦另见 Task 8 人工验收。

---

## 共享库 v1 契约速查（冻结；所有任务以本段和 Task 1 的夹具为准）

```text
~/Library/Application Support/Shengji/Vault/
  sessions/<id>/       # 仅录音机未完成会话
  inbox/<id>/          # 已封口等待 DSH 接收；发布后只读
  library/<id>/        # DSH 管理；source/ 是入库的 manifest + audio
  index/  .state/  .tmp/  .trash/
```

- `manifest.json`（创建者写一次）：字段见 Global Constraints；完整样例就是 Task 1 的 `manifest-meeting-v1.json` 与 `manifest-idea-text-v1.json`。录音机生成字段必须与夹具逐字段同名；chunk 的 `file` 是相对条目根的 `audio/000001.wav`。旧设计里出现的 `derived/analysis-<template>-<rev>.json` 一律以冻结契约为准：派生文件是 `derived/transcript-<n>.json` 与 `derived/analysis-<n>.json`（录音机不读不写）。
- `library.json`（只 DSH 写）：录音机只读 `title` 与 `processing.state`（并检查 `schemaVersion`）；其余字段只由 DSH 消费。`title` 为空时录音机用本地默认标题。`processing.state` 逐一映射为界面状态：`queued`→待整理，`transcribing/transcribed/analyzing`→整理中，`ready`→已整理，`needs_setup/failed`→有问题，未知值→有问题。`current` 和 `error` 录音机不读。
- 派生文件（DSH 写）：`derived/transcript-<n>.json` = `{schemaVersion,id,revision,createdAt,provider:{id,location:"host-local"|"cloud"},durationMs,segments:[{index,startMs,endMs,text,speakerId}]}`；`derived/analysis-<n>.json` = `{schemaVersion,id,revision,template,createdAt,provider,model,result}`。`meeting.result` 与 `idea.result` 的字段见设计 §8.4 与用户冻结契约；录音机绝不访问 `derived/`。
- `.state/settings.json`（只 DSH 写）：`{schemaVersion:1,speechProvider:"local"|"cloud",autoAnalyze:boolean,analysisConsentAt:string|null}`，默认 local/false/null。录音机的本地设置是另一份 `~/Library/Application Support/Shengji/Recorder/settings.json`，绝不能写 `.state/settings.json`。
- DSH 写入顺序（录音机只需知道不会越界）：`inbox/<id>/` 原子 rename 为 `library/<id>/source/`，再原子写初始 `library.json`；启动全量对账修复残态。索引可重建。录音机不做这些。

## 文件结构（先定边界）

```text
contracts/fixtures/            # 跨两端共享的 v1 夹具（唯一可被两边测试读取）
  manifest-meeting-v1.json
  manifest-idea-text-v1.json
  library-ready-v1.json
recorder/
  go.mod  go.sum  .gitignore  mygo.json  main.go  app.go  ui.go  capture.go  settings_ui.go  tray.go
  internal/vault/             # contract.go timeutil.go ids.go layout.go atomic.go validate.go library.go
  internal/audio/             # wav.go chunker.go
  internal/session/           # file.go store.go publish.go recover.go
  internal/control/           # controller.go（唯一单会话状态机）
  internal/history/           # list.go playback.go（读模型 + 跨块虚拟 WAV 流）
  internal/settings/          # settings.go（本地设置，不写共享 .state）
  internal/hotkeys/           # manager.go（注册/失败可观测，Registrar 可替换以便测试）
  internal/platform/          # devices.go capture.go（MyGo 适配，尽量薄）
```

测试文件与实现同目录、同包名：`*_test.go`。所有核心包不 import MyGo；`platform`、`main` 才 import。

---

### Task 1: 工程基线、工具链与共享 v1 契约夹具

**Files:**
- Create: `contracts/fixtures/manifest-meeting-v1.json`
- Create: `contracts/fixtures/manifest-idea-text-v1.json`
- Create: `contracts/fixtures/library-ready-v1.json`
- Create: `recorder/go.mod`, `recorder/go.sum`, `recorder/.gitignore`
- Create: `recorder/internal/vault/contract.go`
- Test: `recorder/internal/vault/contract_test.go`

**Interfaces:**
- Consumes: 设计 §7.3–7.4 与上面的冻结契约。
- Produces (package `vault`): `Kind`（`KindMeeting="meeting"`, `KindIdea="idea"`）、`InputType`（`InputAudio="audio"`, `InputText="text"`）、`SchemaVersion=1`、`CodecPCM16LE="pcm_s16le"`、`SampleRateHz=16000`、`Channels=1`，以及 `Manifest`、`AudioInfo`、`Chunk`、`Marker`、`Capture` 结构体（字段名和 JSON tag 见 Step 6）。

- [ ] **Step 1: 验证 Go 1.27.3 工具链**

Run: `GOTOOLCHAIN=go1.27.3 go version`
Expected: `go version go1.27.3 darwin/arm64`。若自动下载失败，从 go.dev 安装 Go 1.27.3 后重试；不得用 1.24.2。

- [ ] **Step 2: 初始化模块并固定 MyGo**

```bash
cd recorder
GOTOOLCHAIN=go1.27.3 go mod init shengji/recorder
GOTOOLCHAIN=go1.27.3 go mod edit -go=1.27.3
GOTOOLCHAIN=go1.27.3 go get github.com/egoist/mygo@v1.0.0-beta.13
```

写 `recorder/.gitignore`：`build/` 与 `.mygo/` 两行。Expected：`go.mod` 含 `go 1.27.3` 与 `require github.com/egoist/mygo v1.0.0-beta.13`。此 Task 不加 `tool` 指令。

- [ ] **Step 3: 创建三个共享夹具**

`contracts/fixtures/manifest-meeting-v1.json`：

```json
{
  "schemaVersion": 1,
  "id": "r-1797325512000-a1b2c3d4",
  "kindIntent": "meeting",
  "inputType": "audio",
  "createdAt": "2026-12-15T09:05:12.000Z",
  "endedAt": "2026-12-15T09:05:54.345Z",
  "text": "",
  "recovered": false,
  "audio": {
    "codec": "pcm_s16le",
    "sampleRateHz": 16000,
    "channels": 1,
    "totalDurationMs": 42345,
    "chunks": [
      {"index": 1, "file": "audio/000001.wav", "startMs": 0, "durationMs": 30000, "bytes": 960044},
      {"index": 2, "file": "audio/000002.wav", "startMs": 30000, "durationMs": 12345, "bytes": 395084}
    ]
  },
  "markers": [
    {"atMs": 17000, "text": "先算成本"},
    {"atMs": 31000, "text": ""}
  ],
  "capture": {"deviceName": "MacBook 麦克风"}
}
```

`contracts/fixtures/manifest-idea-text-v1.json`：

```json
{
  "schemaVersion": 1,
  "id": "r-1797325812000-c3d4e5f6",
  "kindIntent": "idea",
  "inputType": "text",
  "createdAt": "2026-12-15T09:10:12.000Z",
  "endedAt": null,
  "text": "把评审改成异步：先在文档里评论 48 小时，再开会只讨论分歧。",
  "recovered": false,
  "audio": null,
  "markers": [],
  "capture": null
}
```

`contracts/fixtures/library-ready-v1.json`（`id` 必须与 meeting fixture 一致）：

```json
{
  "schemaVersion": 1,
  "id": "r-1797325512000-a1b2c3d4",
  "title": "会议录音 · 12月15日 16:05",
  "titleEdited": false,
  "kind": "meeting",
  "tags": [],
  "userText": "",
  "createdAt": "2026-12-15T09:05:12.000Z",
  "updatedAt": "2026-12-15T09:10:01.000Z",
  "processing": {"state": "ready", "error": null},
  "current": {"transcript": 1, "analysis": 1}
}
```

这三个文件是 DSH 插件测试也会读取的共享样例；不许写注释或改字段名。字节数校验：`44 + 30000*32 = 960044`，`44 + 12345*32 = 395084`。

- [ ] **Step 4: 写失败测试 `recorder/internal/vault/contract_test.go`**

测试辅助函数 `fixturePath(t, name)` 用 `filepath.Join("..", "..", "..", "contracts", "fixtures", name)`（包测试的 cwd 是 `recorder/internal/vault`）并 `t.Fatal` 若不存在。

```go
func TestManifestFixturesRoundTrip(t *testing.T) {
	for _, name := range []string{"manifest-meeting-v1.json", "manifest-idea-text-v1.json"} {
		raw := mustReadFile(t, fixturePath(t, name))
		var m Manifest
		if err := json.Unmarshal(raw, &m); err != nil { t.Fatal(err) }
		out, err := json.Marshal(&m)
		if err != nil { t.Fatal(err) }
		var want, got any
		_ = json.Unmarshal(raw, &want)
		_ = json.Unmarshal(out, &got)
		if !reflect.DeepEqual(want, got) { t.Errorf("%s round trip changed JSON", name) }
	}
}
```

另外断言：meeting 的 `len(m.Audio.Chunks)==2`、`TotalDurationMs==42345`、chunk2 的 `StartMs==30000`/`DurationMs==12345`/`Bytes==395084`、marker 第二个 `Text==""`；text 的 `EndedAt==nil`、`Audio==nil`、`Capture==nil`、`Text!=""`。用 `map[string]any` 比较顶层 key 集合恰为 11 个（`schemaVersion,id,kindIntent,inputType,createdAt,endedAt,text,recovered,audio,markers,capture`）；`library-ready-v1.json` 断言 `id` 等于 meeting `id`、`title`/`processing.state`/`current.transcript`/`current.analysis` 精确等于上面 JSON 的值、顶层 key 为 11 个。再用 `time.Parse(time.RFC3339Nano, createdAt).UnixMilli()` 断言与 ID 中 13 位毫秒相等。

- [ ] **Step 5: 跑测试确认失败**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/vault -run TestManifestFixturesRoundTrip -v`
Expected: FAIL，`undefined: Manifest`。

- [ ] **Step 6: 实现 `recorder/internal/vault/contract.go`**

```go
package vault

type Kind string
const ( KindMeeting Kind = "meeting"; KindIdea Kind = "idea" )

type InputType string
const ( InputAudio InputType = "audio"; InputText InputType = "text" )

const ( SchemaVersion = 1; CodecPCM16LE = "pcm_s16le"; SampleRateHz = 16000; Channels = 1 )

type Manifest struct {
	SchemaVersion int        `json:"schemaVersion"`
	ID            string     `json:"id"`
	KindIntent    Kind       `json:"kindIntent"`
	InputType     InputType  `json:"inputType"`
	CreatedAt     string     `json:"createdAt"`
	EndedAt       *string    `json:"endedAt"`
	Text          string     `json:"text"`
	Recovered     bool       `json:"recovered"`
	Audio         *AudioInfo `json:"audio"`
	Markers       []Marker   `json:"markers"`
	Capture       *Capture   `json:"capture"`
}

type AudioInfo struct {
	Codec string `json:"codec"`; SampleRateHz int `json:"sampleRateHz"`; Channels int `json:"channels"`
	TotalDurationMs int64 `json:"totalDurationMs"`; Chunks []Chunk `json:"chunks"`
}
type Chunk struct { Index int `json:"index"`; File string `json:"file"`; StartMs int64 `json:"startMs"`; DurationMs int64 `json:"durationMs"`; Bytes int64 `json:"bytes"` }
type Marker struct { AtMs int64 `json:"atMs"`; Text string `json:"text"` }
type Capture struct { DeviceName string `json:"deviceName"` }
```

这些 JSON tag 必须原样保留，字段不得加 `omitempty`。

- [ ] **Step 7: 跑测试确认通过**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/vault -v`
Expected: PASS（两个 fixture 的 round-trip 与关键断言都过）。

- [ ] **Step 8: Commit**

```bash
git add contracts/fixtures recorder/go.mod recorder/go.sum recorder/.gitignore recorder/internal/vault/contract.go recorder/internal/vault/contract_test.go
git commit -m "feat(recorder): add shared v1 contract fixtures and vault types"
```

---

### Task 2: Vault 原语（时间、ID、布局、原子写、校验、library 投影）

**Files:**
- Create: `recorder/internal/vault/timeutil.go`, `ids.go`, `layout.go`, `atomic.go`, `validate.go`, `library.go`
- Test: `recorder/internal/vault/vault_test.go`, `validate_test.go`, `library_test.go`

**Interfaces:**
- Consumes: Task 1 的 `Manifest` 类型与 fixtures。
- Produces:
  `func FormatTimestamp(t time.Time) string`；`func ParseTimestamp(s string) (time.Time, error)`；`func NewID(now time.Time, r io.Reader) (string, error)`；`func DefaultRoot() (string, error)`；`func EnsureLayout(root string) error`；`SessionsDir/InboxDir/LibraryDir/IndexDir/StateDir/TmpDir/TrashDir(root string) string`；`func WriteFileAtomic(path string, data []byte) error`；`func WriteJSONAtomic(path string, v any) error`；`func SyncDir(dir string) error`；`var ErrInvalidManifest, ErrUnsupportedSchema error`；`func ValidateManifest(m *Manifest) error`；`type LibrarySummary struct{ SchemaVersion int; Title string; Processing struct{ State string } }`（JSON tag 同 frozen 字段）；`func ReadLibrarySummary(path string) (LibrarySummary, error)`。

- [ ] **Step 1: 写 `vault_test.go`（时间、ID、布局、原子写）并跑失败**

必须有的断言：
- `NewID(time.Date(2026,12,15,9,5,12,0,time.UTC), bytes.NewReader([]byte{0xa1,0xb2,0xc3,0xd4}))` 等于 `r-1797325512000-a1b2c3d4`；reader 不足 4 字节返回错误；输出全小写。
- `FormatTimestamp(t)` 恰好输出 `2026-12-15T09:05:12.000Z`；`ParseTimestamp` round-trip 等值，拒绝对非 UTC、无毫秒、空格分隔的字符串。
- `EnsureLayout` 建出 7 个顶层目录且 `mode.Perm()==0700`；重复调用幂等；`t.Setenv("HOME", t.TempDir())` 后 `DefaultRoot()==HOME/Library/Application Support/Shengji/Vault`。
- `WriteFileAtomic`：写文件后内容正确、`mode.Perm()==0600`、同目录无残留 temp、覆盖旧文件成功、目录不存在时返回错误。`WriteJSONAtomic` 读回合法 JSON 且以换行结尾。

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/vault -run 'TestNewID|TestTimestamp|TestEnsureLayout|TestWriteFileAtomic' -v`
Expected: FAIL（`undefined: NewID` 等）。

- [ ] **Step 2: 实现 `timeutil.go` / `ids.go` / `layout.go` / `atomic.go`**

固定时间 layout 为字符串 `2006-01-02T15:04:05.000Z`（`t.UTC().Format`），解析用同一 layout。`NewID` 用 `io.ReadFull(r, b[4])` + `hex.EncodeToString` + `%013d`。`EnsureLayout` 创建 `sessions inbox library index .state .tmp .trash`，逐一对每个目录 `MkdirAll(...,0700)` 并 `Chmod(0700)`；不创建任何文件。
`WriteFileAtomic`：在目标同目录 `os.CreateTemp` → `Chmod(0600)` → 写 → `Sync` → `Close` → `os.Rename` → `SyncDir`；任何错误清理 temp。`WriteJSONAtomic` 用 `json.MarshalIndent(v, "", "  ")` + `'\n'` 后调用 `WriteFileAtomic`。`SyncDir` 打开目录并 `Sync`（macOS 可用）后关闭。

- [ ] **Step 3: 跑上述测试并确认 PASS**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/vault -run 'TestNewID|TestTimestamp|TestEnsureLayout|TestWriteFileAtomic' -v` → PASS。

- [ ] **Step 4: 写 `validate_test.go` 并跑失败；实现 `validate.go`**

`ValidateManifest` 规则（失败包 `ErrInvalidManifest`；`schemaVersion>1` 包 `ErrUnsupportedSchema`）：非 nil；`schemaVersion==1`；ID 匹配 `^r-\d{13}-[0-9a-f]{8}$` 且 13 位时间 = `ParseTimestamp(createdAt).UnixMilli()`；`kindIntent` 属 meeting|idea；`inputType` 属 audio|text；`createdAt` 可解析，`endedAt` 非空时可解析且不早于 createdAt；text 类型必须 `strings.TrimSpace(text)!=""`、`endedAt==nil`、`audio==nil`、`capture==nil`、`len(markers)==0`；audio 类型必须 `endedAt!=nil`、`capture!=nil`、`capture.deviceName!=""`、`audio.codec=="pcm_s16le"`、`sampleRateHz==16000`、`channels==1`、`len(chunks)>0`，且对 i=0..n-1：`chunk.Index==i+1`、`chunk.File==fmt.Sprintf("audio/%06d.wav", i+1)`、`chunk.StartMs==累计 duration`（首块 0）、`chunk.DurationMs>0`、`chunk.Bytes==44+chunk.DurationMs*32`、累计和 == `audio.totalDurationMs`；每个 marker `0<=atMs<=totalDurationMs`（text 可空）。
测试必须包含 `TestValidateManifestAcceptsFixtures`（两个 manifest fixture 都 `err==nil`）与表驱动 `TestValidateManifestRejects`，至少覆盖：`schemaVersion=2`、uppercase id、id 与 createdAt 不一致、kindIntent/inputType 非法、`createdAt` 缺毫秒时间、audio 的 endedAt nil、codec 非 pcm_s16le、sampleRateHz 44100、channels 2、空 chunks、`file` 错、`startMs` 断档、duration 0、total 与 sum 不等、marker atMs 为 -1 或 total+1、capture nil、text 的 text 为空、text 带 audio/endedAt/markers。

- [ ] **Step 5: 写 `library_test.go` 并跑失败；实现 `library.go`**

`ReadLibrarySummary` 只反序列化 `schemaVersion`、`title`、`processing.state`；`schemaVersion!=1` 返回包 `ErrUnsupportedSchema` 的错误；文件缺失/坏 JSON 返回普通 error；不写文件。`LibrarySummary` 字段用 `json:"schemaVersion"`、`json:"title"`、`processing` 的 `json:"processing"` 与 `json:"state"`。测试：从 `library-ready-v1.json` 读得 `title=="会议录音 · 12月15日 16:05"`、`processing.state=="ready"`；读取前后文件字节完全相等且 mtime 不变；多写一个未知顶层字段仍可读；`schemaVersion:2` → `errors.Is(err, ErrUnsupportedSchema)`；坏 JSON/缺文件 → err!=nil。

- [ ] **Step 6: 全量验证并 Commit**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/vault` 与 `GOTOOLCHAIN=go1.27.3 go vet ./internal/vault` → PASS。
```bash
git add recorder/internal/vault
git commit -m "feat(recorder): add vault ids, layout, atomic writes, validation and library projection"
```

---

### Task 3: WAV 头、临时块修复与 30 秒分块 Chunker

**Files:**
- Create: `recorder/internal/audio/wav.go`, `chunker.go`
- Test: `recorder/internal/audio/wav_test.go`, `chunker_test.go`

**Interfaces:**
- Consumes: `vault.Chunk`、`vault.SyncDir`。
- Produces:
`const SampleRateHz=16000; Channels=1; BitsPerSample=16; WAVHeaderSize=44; BytesPerMs=32; MinChunkMs=15000; MaxChunkMs=60000; DefaultChunkMs=30000`；`var ErrBadWAV error`；`func WAVHeader(dataBytes uint32) [WAVHeaderSize]byte`；`func InspectWAV(path string) (int64, error)`；`func RepairTempWAV(path string) (int64, error)`；`type Options struct{ Dir string; ChunkMs int64; StartIndex int; StartMs int64 }`；`type Chunker`；`func NewChunker(o Options) (*Chunker, error)`；`func (c *Chunker) Write(pcm16 []byte) ([]vault.Chunk, error)`；`func (c *Chunker) Seal() (vault.Chunk, bool, error)`；`func (c *Chunker) ElapsedMs() int64`；`func (c *Chunker) ActiveInfo() (index int, startMs int64)`；`func (c *Chunker) Abort() error`。

- [ ] **Step 1: 写 `wav_test.go` 与 `chunker_test.go` 并跑失败**

`WAVHeader(960000)` 的字节：`0:4=="RIFF"`、`4:8` LE uint32 == 960036、`8:12=="WAVE"`、`12:16=="fmt "`、`16:20==16`、`20:22==1`（PCM）、`22:24==1`、`24:28==16000`、`28:32==32000`、`32:34==2`、`34:36==16`、`36:40=="data"`、`40:44==960000`。`WAVHeader(0)` 也要合法。

Chunker 测试必须有：
- 写 960000 字节（480000 样本）→ 返回恰 1 个 chunk：`Index 1, File "audio/000001.wav", StartMs 0, DurationMs 30000, Bytes 960044`；`ElapsedMs()==30000`；`ActiveInfo()==(2,30000)`；temp `.000001.wav.tmp` 已消失；文件 0600。
- 写 960000+64 字节 → 立即封出 chunk1；再 `Seal()` 得 index 2, startMs 30000, durationMs 2, bytes 108，`ElapsedMs()==30002`。
- 写 32000 字节 → `Seal()` 得 duration 1000、index1；再写 64000 → `Seal()` 得 index2 startMs 1000 duration 2000（暂停恢复时间线连续）。
- 写 20 样本（40 字节）→ `Seal()` 得 durationMs 1、bytes 76（尾部 4 样本丢弃，文件 76 字节）；写 10 样本（20 字节）→ `Seal()` 返回 ok=false 且不推进 index/start；奇数长度 `Write` 返回 error。
- `NewChunker` 对 ChunkMs 14999/60001/30001 报错，0 变 30000；写入过程有 `.NNNNNN.wav.tmp`，`Abort` 后该 temp 消失。
- `InspectWAV` 对 chunker 产出的文件返回 dataBytes；对坏魔数、错采样率、长度不符返回 `ErrBadWAV`。`RepairTempWAV` 对一个 44 字节占位头 + 100 字节 PCM 的 temp 返回 96 并改写 header/截断；随后 `InspectWAV` 成功；对 data<32 返回 0,nil（交由调用者删除）；文件 <44 字节返回 error。

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/audio -v` → FAIL（未定义）。

- [ ] **Step 2: 实现 `wav.go`**

`WAVHeader` 按上述 44 字节小端序列返回数组。`InspectWAV` 只读：检查 magic、`fmt` 长度 16、format 1、channels 1、sampleRate 16000、byteRate 32000、blockAlign 2、bits 16、`data` size、`fileSize==44+dataSize`、`dataSize>0 && dataSize%32==0`；否则返回包 `ErrBadWAV` 的错误；成功返回 dataSize。`RepairTempWAV`：读 file size（<44 报错），`whole=data/32*32`；若 `whole==0` 返回 0,nil；否则 `os.Truncate(path,44+whole)`，用 `WAVHeader(uint32(whole))` 在该 offset 0 写入，`Sync` 后返回 whole。它不改名、不删除。

- [ ] **Step 3: 实现 `chunker.go`**

路径固定：temp `filepath.Join(Dir, fmt.Sprintf(".%06d.wav.tmp", index))`，封口改名 `filepath.Join(Dir, fmt.Sprintf("%06d.wav", index))`；`Chunk.File` 总是 `fmt.Sprintf("audio/%06d.wav", index)`。`NewChunker` 校验 `Dir` 存在且为目录、ChunkMs 在区间且为 1000 的倍数（0→30000）、StartIndex>=1、StartMs>=0。`Write` 拒绝奇数长度；按样本（2 字节）计数，满 `chunkMs*16` 样本立即 `Seal`（返回全部刚封出的 chunk），余下数据自动进下一块；块边界跨多次 Write 也必须正确。`Seal`：活动样本 floor 到整毫秒并截断不足 1 ms 的尾样本；若最终 0 ms 则清理 temp、返回 false 且不推进 index/start；否则写正确 WAV 头、`Sync`、`Close`、`Rename`、`SyncDir`，推进 index/start，返回 `vault.Chunk{...Bytes:44+dataBytes}`。`ActiveInfo` 返回当前/下一块 `(nextIndex,nextStartMs)`；`ElapsedMs` 返回起点到已写样本的整毫秒（floor）。`Write` 后无须调用方 fsync，`Seal` 内已做。

- [ ] **Step 4: 跑测试确认通过并 Commit**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/audio -v`；Expected PASS。Run `GOTOOLCHAIN=go1.27.3 go vet ./internal/audio`。
```bash
git add recorder/internal/audio
git commit -m "feat(recorder): add WAV encoding and 30-second chunker with crash repair helpers"
```

---

### Task 4: session.json、原子发布与启动恢复

**Files:**
- Create: `recorder/internal/session/file.go`, `store.go`, `publish.go`, `recover.go`
- Test: `recorder/internal/session/session_test.go`, `recover_test.go`

**Interfaces:**
- Consumes: `vault`（atomic/validate/format）、`audio.InspectWAV`、`audio.RepairTempWAV`。
- Produces (package `session`):
  `type State string` + `StateRecording="recording"`、`StatePaused="paused"`、`StateFinalizing="finalizing"`、`StateRecovered="recovered"`；`type ActiveChunk struct{ Index int; StartMs int64 }`；`type File struct { SchemaVersion int; ID string; KindIntent vault.Kind; InputType vault.InputType; CreatedAt string; State State; Text string; Recovered bool; DeviceID string; DeviceName string; ElapsedMs int64; Active *ActiveChunk; Chunks []vault.Chunk; Markers []vault.Marker }`（JSON tag：`schemaVersion,id,kindIntent,inputType,createdAt,state,text,recovered,deviceId,deviceName,elapsedMs,activeChunk,chunks,markers`；无 omitempty；slice 初始化成 [] 非 null）；`type RecoveryReport struct{ ID string; Published bool; DroppedMarkers int; Err error }`；`func Dir(root,id string) string`；`func AudioDir(root,id string) string`；`func Load(root,id string) (*File,error)`；`func Save(root string,f *File) error`；`func List(root string) ([]string,error)`；`func CreateAudio(root string, now time.Time, rand io.Reader, kind vault.Kind, deviceID, deviceName string) (*File,error)`；`func Publish(root string, f *File, endedAt time.Time) (vault.Manifest,error)`；`func PublishText(root string, now time.Time, rand io.Reader, text string) (vault.Manifest,error)`；`func RecoverAll(root string, now time.Time) ([]RecoveryReport,error)`。

- [ ] **Step 1: 写 `session_test.go`（创建、保存、正常发布、文字便签）并跑失败**

断言：`CreateAudio` 生成 `sessions/<id>/audio/`（0700）、`session.json`：`state:"recording"`、`elapsedMs:0`、`activeChunk:{"index":1,"startMs":0}`、`chunks:[]`、`markers:[]`、`deviceId/deviceName`、`createdAt` 与 ID 一致。`Load/Save` round-trip；`List` 返回排序目录名。`Publish`：用 `audio.NewChunker` 喂 30500 ms 样本并填好 `f.Chunks/EllapsedMs/State=StateFinalizing` 后发布（endedAt 设 2026-12-15T09:15:00Z）；断言 `inbox/<id>/manifest.json` 存在、`sessions/<id>` 消失、`session.json` 不在 inbox、`manifest.recovered==false`、`manifest.audio.totalDurationMs==30500`、chunk1 `startMs 0/duration 30000/bytes 960044`、chunk2 `startMs 30000/duration 500/bytes 16044`、`capture.deviceName` 等于传入名，`vault.ValidateManifest` 通过；预建 `inbox/<id>` 时 `Publish` 报错且不覆盖。`PublishText`：out manifest `kindIntent=="idea"`、`inputType=="text"`、`text` 原样、`endedAt/audio/capture==nil`、`markers==[]`、`vault.ValidateManifest` 通过，`.tmp` 无残留；空白正文返回 error。

- [ ] **Step 2: 实现 `file.go` / `store.go` / `publish.go`**

`CreateAudio`：`vault.NewID(now, r)`，若 `sessions/<id>` 或 `inbox/<id>` 已存在则重抽最多 3 次仍冲突就报错；建 `sessions/<id>/audio`（0700）；初始化 `File` 并 `Save`（`vault.WriteJSONAtomic`）。`Load` 检查 `schemaVersion==1` 且 `f.ID==id`；`Save` 写 `sessions/<id>/session.json`。`Publish`：先检查 `inbox/<id>` 不存在、`len(f.Chunks)>0`；由 `f.Chunks` 算 `total=sum(durationMs)`，构建 `vault.Manifest`（`endedAt` 用 `vault.FormatTimestamp(endedAt)` 的指针，`AudioInfo.Codec` 用 `vault.CodecPCM16LE`，`audio.totalDurationMs=total`，`capture={deviceName:f.DeviceName}`），`ValidateManifest` 后 `WriteJSONAtomic` 到 `sessions/<id>/manifest.json`；`os.Remove(session.json)`；`os.Rename(sessionsDir, inboxDir)`；`vault.SyncDir` 两个父目录。`PublishText`：空白正文报错；用 `vault.NewID` 生成 text manifest（`kindIntent idea`、`inputType text`、`createdAt`、`endedAt/audio/capture nil`、`markers []vault.Marker{}`），`ValidateManifest`，在 `vault.TmpDir(root)/<id>/manifest.json` 写入后 `os.Rename` 到 `inbox/<id>`，sync，失败则清理 temp；不得写 `sessions`。

- [ ] **Step 3: 写 `recover_test.go` 并跑失败；实现 `recover.go`**

`RecoverAll` 按名字升序处理 `sessions/*` 每个目录：
1. 若 `manifest.json` 已存在（发布中崩溃）：读并 `ValidateManifest`，要求 `manifest.ID==目录名`；`inbox` 已存在则记 `Err` 不覆盖；否则删 `session.json` 并把目录 rename 到 `inbox/<id>`，sync，报告 `Published:true`。
2. 否则 `Load`；失败则报告 `Err` 并继续（不删目录）。state 必须是 recording/paused/finalizing/recovered 之一。
3. **只以磁盘为准**：扫描 `audio/NNNNNN.wav`（6 位数字，排序）；要求 index 从 1 连续；逐个 `audio.InspectWAV`，`dataBytes%32==0`；duration=`dataBytes/32`，startMs=累计；`Bytes=dataBytes+44`；任何错误 → 报告 `Err`，保持目录不动。
4. 扫描 `audio/.NNNNNN.wav.tmp`：对 index == len(chunks)+1 的 temp 调 `RepairTempWAV`；`>0` 则改名为最终 `NNNNNN.wav` 并追加 chunk；`0` 则删除；继续直到无下一个；其余 temp 删除。
5. 若 `len(chunks)==0`：`os.RemoveAll(sessionDir)`，报告 `Published:false`（无 Err）。否则只保留 `0<=atMs<=total` 的 marker（计 `DroppedMarkers`），设 `f.Chunks=chunks, f.ElapsedMs=total, f.State=StateRecovered, f.Recovered=true, f.Active=nil, f.Markers=kept`，`Save`，然后 `Publish(root,f,now)`；报告 `Published`。

测试必须覆盖：`TestRecoverReadsSealedChunksMissingFromSession`（`session.Chunks` 为空但磁盘有 sealed → 仍恢复）、`TestRecoverRepairsTempChunk`（temp=44+640 字节 → data=640→20ms，并入 manifest）、`TestRecoverDiscardsSubMillisecondTail`（temp 仅余 10 样本 → 丢弃；已有 sealed 仍发布，recovered true）、`TestRecoverDropsOutOfRangeMarkers`（1 个 atMs>total 被丢掉，`DroppedMarkers==1`）、`TestRecoverFromFinalizingManifest`（`session.json` 已无、manifest 已在 → 完成 rename）、`TestRecoverNoAudioSessionIsRemoved`、`TestRecoverSkipsCorruptSessionJSON`（报 Err 且目录仍在）、`TestRecoverIdempotent`（第二次调用无报告）、`TestRecoverDoesNotOverwriteInbox`。所有成功恢复的 manifest 必须 `recovered:true` 且 `endedAt` 是传入的 `now`。

- [ ] **Step 4: 跑全部测试、vet 并 Commit**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/session -v` → PASS；`go vet ./internal/session`。
```bash
git add recorder/internal/session
git commit -m "feat(recorder): add session manifests, atomic inbox publish and crash recovery"
```

---

### Task 5: 单会话 Controller（所有入口共用的状态机）

**Files:**
- Create: `recorder/internal/control/controller.go`
- Test: `recorder/internal/control/controller_test.go`

**Interfaces:**
- Consumes: `session`、`audio.NewChunker`、`vault`。
- Produces:
`type Phase string`（`PhaseIdle="idle"`、`PhaseRecording="recording"`、`PhasePaused="paused"`）；`type Device struct{ ID, Name string }`；`type Options struct{ Root string; ChunkMs int64; Now func() time.Time; Random io.Reader }`（0/nil 取默认 30000/time.Now/crypto/rand.Reader）；`type Snapshot struct{ Phase Phase; ID string; Kind vault.Kind; InputType vault.InputType; ElapsedMs int64; Device Device; MarkerCount int; Recovered bool }`；`type StartOutcome int`（`Started`、`RevealActive`）；errors `ErrNoActiveSession, ErrSessionActive, ErrNotRecording, ErrNotPaused, ErrNoAudio, ErrEmptyText, ErrDeviceRequired`；`func New(opts Options) (*Controller,error)`；`func (c *Controller) Snapshot() Snapshot`；`StartMeeting(device Device) (StartOutcome,error)`；`StartIdeaVoice(device Device) (StartOutcome,error)`；`FeedPCM16(pcm16 []byte) error`；`Checkpoint() error`；`Pause() error`；`Resume() error`；`AddMarker(text string) (vault.Marker,error)`；`SetText(text string) error`；`Finish() (vault.Manifest,error)`；`Cancel() error`；`SaveTextNote(text string) (vault.Manifest,error)`；`Recover() ([]session.RecoveryReport,error)`；`SetChunkMs(ms int64) error`。

- [ ] **Step 1: 写核心生命周期与分块测试，跑失败**

测试 helper：`now` 固定为 `time.Date(2026,12,15,9,5,12,0,time.UTC)`（可递增的 fakeClock）；`Random` 为每次返回 4 字节的 reader（第一组 `a1 b2 c3 d4` → ID `r-1797325512000-a1b2c3d4`）；`pcm(ms)` 返回 `ms*32` 字节。断言：
- `StartMeeting(Device{ID:"mic-1",Name:"MacBook 麦克风"})` → `Started`，Snapshot `PhaseRecording, KindMeeting, ElapsedMs 0`；`sessions/<id>/session.json` 存在 state recording；inbox 空。
- 写 30500ms 样本 → `ElapsedMs()==30500`，此过程中自动封出 chunk1（duration 30000）；`Finish()` 返回 manifest，`chunks` 2 个（index1 start0 30000 bytes960044；index2 start30000 500 bytes16044）、`totalDurationMs 30500`、`ValidateManifest` nil；`inbox/<id>/manifest.json` 存在；Snapshot 变 `PhaseIdle`。
- Pause→Resume→再 Feed：Feed 1000ms→Pause（chunk1 dur1000）→Feed 返回 `ErrNotRecording`→Resume→Feed 2000ms→Finish；chunks 为 [0,1000] 与 [1000,2000]，总 3000；`now` 中间前进小时也不改变 ElapsedMs（时间线按样本）。
- `Checkpoint()` 在未封口 1000ms 后读取 `session.json` 得 `elapsedMs:1000`、`activeChunk:{1,0}`；跨 30s 封口后 `chunks` 已保存、active 为 `{2,30000}`。
- `FeedPCM16` 奇数长度返回 error 且不改变状态。

- [ ] **Step 2: 实现 controller 的 Start/Feed/Pause/Resume/Finish/Checkpoint/Snapshot/New**

`New` 调 `vault.EnsureLayout` 并校验 `ChunkMs`（0→30000，15000..60000 且 1000 倍数）。`Start*` 仅在 idle 时建立 `session.CreateAudio` + `audio.NewChunker{audioDir, chunkMs, 1, 0}`，其他状态返回 `RevealActive,nil` 且不改状态/不新开目录。`FeedPCM16` 只在 recording 接受；调 `chunker.Write`，返回新封块时 append 到 `f.Chunks`，`f.ElapsedMs=chunker.ElapsedMs()`，`f.Active=chunker.ActiveInfo` 并 `session.Save`；未封口不写盘。`Checkpoint`：任一 active 状态都刷新 `f.ElapsedMs`、`f.Active`（paused 时 nil）、`State` 并 `Save`。`Pause` 只允许 recording：`Seal`、append、设 paused/Active nil、Save。`Resume` 只允许 paused：设 recording、`Active=chunker.ActiveInfo`、Save。`Finish`：Seal 并入块；若 `len(f.Chunks)==0` 则设 paused、Save、返回 `ErrNoAudio`（不发布）；否则设 `StateFinalizing`、Save，调 `session.Publish`→成功清空 active/PhaseIdle；失败则设回 paused、Save 并返回 err。全程用 `sync.Mutex` 保护 Snapshot 并发。`Cancel`：`chunker.Abort` + `os.RemoveAll(sessions/<id>)`，仅清 session，绝不动 inbox，回 idle。`SetChunkMs`：非法范围报错；非 idle 返回 `ErrSessionActive`；成功更新 `c.chunkMs`（下一次 Start 用）。

- [ ] **Step 3: 写单会话、marker、文字便签、错误路径测试并实现**

必须覆盖：
- `TestSingleSessionRouting`：`StartIdeaVoice`（Started）后 `StartMeeting` 与再次 `StartIdeaVoice` 都返回 `RevealActive`，Snapshot ID/Kind/Phase 不变，`sessions` 仍 1 个目录；`Pause` 后 `StartMeeting` 仍 `RevealActive`；`SaveTextNote` 返回 `ErrSessionActive`；`Finish` 后 `StartMeeting` 才能 Started。会议也一样；idle 时 `StartMeeting` 两次第二次 RevealActive。
- `TestMarkersUseTimeline`：17000ms→`AddMarker("先算成本")` atMs 17000；暂停时 `AddMarker("暂停时")`→ atMs 17000（等于 total 仍合法）；Resume 后 1000ms→`AddMarker("")` atMs 18000。idle 的 `AddMarker` → `ErrNoActiveSession`。
- `TestTextAndSetText`：`SetText("补充")` 后 `Finish` → manifest.text=="补充"；idle 的 `SaveTextNote("   ")` → `ErrEmptyText` 且无 inbox；`SaveTextNote("把评审改成异步")` → manifest.inputType text、kindIntent idea、text 原样、endedAt/audio/capture nil、markers []、inbox 中存在、ValidateManifest 通过；活动时 `SaveTextNote` 返回 `ErrSessionActive`。
- `TestFinishWithNoAudioPublishesNothing`：立即 `Finish` → `ErrNoAudio`，inbox 空，Snapshot `PhasePaused`；`len(pcm)==20（10 样本）` 再 `Finish` 也 `ErrNoAudio`；随后 `Cancel` 回 idle。`Cancel` 与 `SetChunkMs` 在 idle 时分别返回 `ErrNoActiveSession` / 正常设置。
- `TestInvalidTransitions`：idle `Pause`→`ErrNotRecording`，idle `Resume`→`ErrNotPaused`，paused `Feed`→`ErrNotRecording`。
- `TestCancelRemovesSessionOnly`：开始→Feed→Cancel 后 `sessions/<id>` 消失、inbox 已有文字条目不受影响、回 idle。
- `TestRecoverDelegates`：预放一个崩溃 session 目录后 `New` 建 controller，`Recover()` 返回 report 且 Published，Snapshot idle。

- [ ] **Step 4: 全量验证并 Commit**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/control -v` 与 `GOTOOLCHAIN=go1.27.3 go test ./...` → PASS；`go vet ./internal/control`。
```bash
git add recorder/internal/control
git commit -m "feat(recorder): add single-session controller with timing, markers and text notes"
```

---

### Task 6: 历史读模型与跨块回放

**Files:**
- Create: `recorder/internal/history/list.go`, `playback.go`
- Test: `recorder/internal/history/list_test.go`, `playback_test.go`

**Interfaces:**
- Consumes: `vault.Manifest`、`vault.ReadLibrarySummary`、`session.File`、`audio.InspectWAV`、`audio.WAVHeader`。
- Produces:
`type Source string`（`SourceSession="session"`, `SourceInbox="inbox"`, `SourceLibrary="library"`）；`type Status string`（`StatusRecording="recording"`, `StatusPaused="paused"`, `StatusPending="pending"`, `StatusProcessing="processing"`, `StatusReady="ready"`, `StatusIssue="issue"`）；`type Row struct{ ID, Title string; Kind vault.Kind; InputType vault.InputType; CreatedAt time.Time; DurationMs int64; Status Status; Source Source; Recovered bool }`；`func List(root string) ([]Row,error)`；`func StatusLabel(s Status) string`；`func DefaultTitle(kind vault.Kind, input vault.InputType, at time.Time, loc *time.Location) string`；`type PlaybackChunk struct{ Path string; StartMs, DurationMs, DataBytes int64 }`；`type Playback struct{ ID string; TotalMs int64; Chunks []PlaybackChunk }`；`var ErrNoPlayback error`；`func PlaybackFor(root string, row Row) (Playback,error)`；`type SequenceReader struct{...}`；`func NewSequenceReader(p Playback) (*SequenceReader,error)`；`func (r *SequenceReader) Read(p []byte) (int,error)`；`func (r *SequenceReader) Seek(offset int64, whence int) (int64,error)`；`func (r *SequenceReader) Close() error`。

- [ ] **Step 1: 写 `list_test.go` 并跑失败；实现 `list.go`**

`List` 读三种来源并去重（同 ID 优先级 session < inbox < library），再按 `CreatedAt` 降序、ID 降序排序；不存在的目录当空。sessions 用 `session.Load`：recording→`StatusRecording`、paused→`StatusPaused`、finalizing/recovered→`StatusPending`，duration 取 `ElapsedMs`。inbox 读 `manifest.json` → 待整理（Pending）。library 必须先读 `source/manifest.json`（缺失/坏则跳过该目录）：读 `ReadLibrarySummary(library.json)`，不存在→Pending；错误（含 `ErrUnsupportedSchema`）→`StatusIssue`，标题用 DefaultTitle；否则 state 映射 `queued→Pending`、`transcribing|transcribed|analyzing→Processing`、`ready→Ready`、`needs_setup|failed→Issue`、未知→Issue；`title` 非空用 summary.title，否则 DefaultTitle；**不读 library.json 其他字段**（测试放一个 `kind:"idea"` 但 manifest 是 meeting，Row.Kind 必须仍是 meeting）。`StatusLabel`：录音中/已暂停/待整理/整理中/已整理/有问题。`DefaultTitle`：meeting+audio→`会议录音 · 1月2日 15:04`，idea+audio→`灵感 · …`，idea+text→`灵感便签 · …`，meeting+text→`会议便签 · …`，用 `loc` 格式化。测试断言排序、去重、各状态、`Title` 取用规则、`TestListMapsUnknownStateToIssue`、`TestListLeavesLibraryFileUntouched`（List 前后 `library.json` 字节不变），以及 library.json 缺失但 source manifest 存在时为 Pending。

- [ ] **Step 2: 写 `playback_test.go` 并实现 `playback.go`**

`PlaybackFor`：按 `row.Source` 找条目根（inbox；library 的 `source`；session 读 `session.Load`），从 manifest 或 `File.Chunks` 取 chunks，拼接 `filepath.Join(base, ch.File)`，对每块 `audio.InspectWAV` 得 `dataBytes` 并验证 `dataBytes==ch.Bytes-44==ch.DurationMs*32`；`TotalMs` 取 `totalDurationMs`；无音频/text 返 `ErrNoPlayback`；路径不存在/坏 WAV 返回错误。`NewSequenceReader` 生成一个虚拟 WAV：合成 `WAVHeader(uint32(44 后数据总字节))` 的 44 字节头，随后顺序提供每个 chunk 去掉自身 44 字节头后的 PCM 数据（只读，不复制整段）；`Seek` 语义同 `bytes.Reader`（SeekStart/Current/End），越界报错；`Read` 到末尾 io.EOF；`Close` 关闭文件。测试：用 chunker 产生两块（15s+1s 即可）并构造 Playback，读完的虚拟文件恰 44+data 字节、header 合法、PCM 等于两段原文拼接；`Seek(0,io.SeekStart)`、`Seek(44,...)`、`Seek(total-32,...)`、`Seek(total,...)` 后可正确续读；用 `mygoaudio.NewDecoder` 解析 `SequenceReader` 成功且 `SampleRate()==16000`、`Channels()==1`；`PlaybackFor` 针对 text 返回 `ErrNoPlayback`。

- [ ] **Step 3: 全量验证并 Commit**

Run: `GOTOOLCHAIN=go1.27.3 go test ./internal/history -v` → PASS；`go vet ./internal/history`。
```bash
git add recorder/internal/history
git commit -m "feat(recorder): add history read model and seamless cross-chunk playback stream"
```

---

### Task 7: MyGo 适配（本地设置、快捷键失败可见、设备解析、麦克风采集）

**Files:**
- Create: `recorder/internal/settings/settings.go`, `settings_test.go`
- Create: `recorder/internal/hotkeys/manager.go`, `manager_test.go`
- Create: `recorder/internal/platform/devices.go`, `devices_test.go`
- Create: `recorder/internal/platform/capture.go`, `capture_test.go`

**Interfaces:**
- Consumes: `vault.WriteFileAtomic`、`mygo/plugins/audiocapture`、`mygo/plugins/permissionflow`（仅 Task 8 用）。
- Produces:
  - `settings.Settings{SchemaVersion int, DeviceID, DeviceName string, Hotkeys Hotkeys, OpenAtLogin bool, ChunkSeconds int, DSHLibraryURL string}`、`settings.Hotkeys{Idea, ToggleMeeting, Marker string}`、`Default() Settings`、`DefaultPath() (string,error)`、`Load(path string) (Settings,error)`、`Save(path string, Settings) error`、`Validate(Settings) error`。默认：`SchemaVersion 1`, `ChunkSeconds 30`, `DeviceID ""`, `DeviceName ""`, `OpenAtLogin false`, `DSHLibraryURL ""`、Hotkeys `Idea="CmdOrCtrl+Alt+Shift+I"`, `ToggleMeeting="CmdOrCtrl+Alt+Shift+M"`, `Marker="CmdOrCtrl+Alt+Shift+K"`、`OpenAtLogin=false`、`DSHLibraryURL=""`。`DefaultPath = os.UserConfigDir()/Shengji/Recorder/settings.json`（不是共享 `.state/settings.json`）。
  - `hotkeys.Action`（`Idea, ToggleMeeting, Marker`）、`hotkeys.Registrar interface{ Register(string, func()) error; Unregister(string) error }`、`hotkeys.Manager`、`New(reg Registrar, handlers map[Action]func()) *Manager`、`(m *Manager) Apply(h settings.Hotkeys) map[Action]string`、`Errors() map[Action]string`。
  - `platform.InputDevice{ID, Name string; IsDefault bool}`、`ListMicrophones() ([]InputDevice,error)`、`ResolveDevice(devices []InputDevice, savedID string) (InputDevice,error)`、`ErrDeviceNotFound`/`ErrNoDevice`、`CaptureCallbacks{PCM func([]byte); Level func(float64); Error func(error)}`、`MicrophoneCapture`、`StartMicrophoneCapture(deviceID string, cb CaptureCallbacks) (*MicrophoneCapture,error)`、`(c *MicrophoneCapture) Stop()`。

- [ ] **Step 1: settings tests → fail → implement → pass**

测试：`Default()` 精确等于上述默认值；缺少 settings 文件 `Load` 返回 `Default(),nil`；`Save` 后 `Load` round-trip（DeviceID "mic-usb"、DeviceName "USB 麦克风"、ChunkSeconds 45、OpenAtLogin true、DSHLibraryURL "http://127.0.0.1:62422/shengji"），文件 `0600`；`Validate` 拒绝 SchemaVersion 2、ChunkSeconds 14/61、空 hotkey、重复 hotkey、非 http(s) URL；`DefaultPath` 以 `Shengji/Recorder/settings.json` 结尾。`Load` 遇到坏 JSON 返回 `Default()` + error；更高的 schemaVersion 包装 `vault.ErrUnsupportedSchema`。实现直接使用 `vault.WriteFileAtomic`（并建 0700 父目录），JSON 字段 name 与结构同上，`Load` 先反序列化进 `Default()` 以保留缺省字段。

- [ ] **Step 2: hotkeys tests → fail → implement → pass**

Fake Registrar（内存 map + 可注入冲突）。`Apply`：先 `Unregister` 上次成功的所有 accelerator，再按 Idea→ToggleMeeting→Marker 顺序 `Register` 当前值；失败就写 `errs[action]` 并继续注册其余；成功就清空该 action 的 err（并记入 current）。返回 `errs` 的副本；`Errors()` 同样。错误串必须包含 `Action` 中文标签（记灵感 / 开始或结束会议 / 标重点）与 accelerator。测试：注入 `Marker` 冲突 → 返回 map 含 Marker 且包含该 accelerator，另外两个成功；再次 `Apply` 无冲突 → `Errors()` 空、旧 accelerator 已 `Unregister`；重复 Apply 不泄漏。真实 `mygo.GlobalShortcut` 只放在 Task 8 用薄 adapter 包这个 Registrar。

- [ ] **Step 3: devices tests → fail → implement → pass；写 capture.go**

`toInputDevices` 过滤 `audiocapture.KindMicrophone`（绝不包含 `KindSystem`），映射 `ID/Name`、`IsDefault`，保序。`ResolveDevice`：`savedID==""` → `IsDefault` 的项，若无 default 则第一项，无设备 → `ErrNoDevice`；`savedID` 非空 → 只认同一 `ID`，找不到 → 包 `ErrDeviceNotFound`（**不得回退到默认**）；测试覆盖 `TestResolveDeviceDoesNotSilentlyFallBack`。`StartMicrophoneCapture`：`audiocapture.Open(audiocapture.Options{DeviceID: deviceID, Format: audiocapture.PresetSpeech, FrameDuration: 20*time.Millisecond, HighPass: true, SystemAudio: false, VAD: nil, OnSamples: ..., OnLevel: ..., OnError: ...})` → OnSamples 用 `audiocapture.Float32ToPCM16` 转成 PCM16 字节后调 `cb.PCM`；OnLevel 传 `lvl.RMSDB`；OnError 传 `cb.Error`；`Start()` 失败要 `Close` 并返回 error。`Stop` 幂等，调用 `rec.Stop()` 再 `Close()`；绝不在 OnSamples 回调里调 `Stop`（文档死锁警告；Task 8 用 channel 转出）。`capture_test.go` 至少测 `pcm16FromFloat([]float32{0,0.5,-0.5})` 长度 6、0 输入全 0（用 helper 实现转换以便单测）。
Run `GOTOOLCHAIN=go1.27.3 go mod tidy` 让 MyGo 及其间接依赖进 `go.mod/go.sum`（MyGo 版本不得变）。Run `go test ./internal/settings ./internal/hotkeys ./internal/platform` → PASS。

- [ ] **Step 4: 全量验证并 Commit**

`GOTOOLCHAIN=go1.27.3 go test ./...` 与 `go vet ./...` → PASS。
```bash
git add recorder/internal/settings recorder/internal/hotkeys recorder/internal/platform recorder/go.mod recorder/go.sum
git commit -m "feat(recorder): add local settings, hotkey manager and MyGo microphone/device adapters"
```

---

### Task 8: MyGo 原生 UI、托盘、权限/热键接线与主程序

**Files:**
- Create: `recorder/mygo.json`, `main.go`, `app.go`, `ui.go`, `capture.go`, `settings_ui.go`, `tray.go`
- Modify: `recorder/go.mod`, `recorder/go.sum`（加 `go tool mygo`）
- Manual test record: 结果只在最终回报中写，不改其他文件。

**Interfaces:**
- Consumes: `control.Controller`、`history`、`settings`、`hotkeys`、`platform`、`vault`。
- Produces: 可运行的 `声记` 原生应用；以下是必须保持的行为与文案值。

- [ ] **Step 1: 加 `mygo.json`、`main.go` 骨架、单实例与原生窗口**

`mygo.json`（合法 JSON，不能是 TS）：`{"name":"声记","slug":"shengji-recorder","identifier":"com.shengji.recorder","version":"0.1.0","out":"build","macos":{"minimumSystemVersion":"13.0","infoPlist":{"NSMicrophoneUsageDescription":"声记只在你主动开始录音时使用麦克风，用于录制会议和灵感。"}}}`。
Run `GOTOOLCHAIN=go1.27.3 go get -tool github.com/egoist/mygo/cmd/mygo@v1.0.0-beta.13`（go.mod 出现 tool 指令）。`main.go`：`mygo.App.SetName("声记")` → `mygo.App.RequestSingleInstanceLock()` 为 false 直接 return → `mygo.App.OnSecondInstance(...)` 调 `showMainWindow()` → `mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)` → `mygo.App.OnWindowAllClosed(func(){})` → `mygo.App.OnActivate` 无可见窗口时显示主窗口 → `mygo.App.WhenReady(...)` 建窗口与托盘；`mygo.App.Run()`。主窗口 `mygo.WindowOptions{Title:"声记 · 录音机", Width:400, Height:560, Content:ui.View(...)}`。Run `GOTOOLCHAIN=go1.27.3 go tool mygo build` → 生成 `recorder/build/darwin-arm64/声记.app`（或同目录的 app 名，命令 exit 0 且产物存在）。

- [ ] **Step 2: app 状态、启动流程、权限与采集生命周期**

`app.go` 定义 `application{ctl *control.Controller; settings settings.Settings; capture *platform.MicrophoneCapture; wake func(); ...}`。启动：`vault.EnsureLayout` → `settings.Load` → `control.New(Options{Root: vroot, ChunkMs: settings.ChunkSeconds*1000, Now: time.Now, Random: rand.Reader})` → `ctl.Recover()` → 把已恢复的 ID 收集成「已恢复录音」通知（用 `mygo.NewNotification`，正文说明“可能少了最后最多 <ChunkSeconds> 秒”，点击显示主窗口）；`Err!=nil` 的 report 弹 dialog 显示 ID+错误；有 Published 报告时通知。启动后如果 Settings 文件不存在，不强制写（等改动保存）。
`startMeeting()` 与捕获面板的「开始录音」共用流程：`ctl.Snapshot().Phase != PhaseIdle` → `showMainWindow()` 并 return（不新开/不结束）；先 `permissionflow.Check(permissionflow.Microphone)`，非 `Granted` → 在 goroutine 里 `permissionflow.Request(context.Background(), permissionflow.Microphone)`；还是非 Granted → `mygo.Dialog.Message`（按钮「打开系统设置」「取消」）→ 选前者调 `permissionflow.OpenSettings(permissionflow.Microphone)` 后 return，绝不启动采集；已授权 → `platform.ResolveDevice(platform.ListMicrophones(), settings.DeviceID)`（设备 Missing 时 `Dialog.Error` 并打开设置，不得回退 defaults）；`ctl.StartMeeting(device)` 得 `Started` 后 `platform.StartMicrophoneCapture(device.ID, callbacks{PCM: ctl.FeedPCM16, Level: 更新电平 signal, Error: 投递到 errCh})`；若 `StartMicrophoneCapture` 失败 → `ctl.Cancel()`、`Dialog.Error` 并 return；成功后 `wake=mygo.Power.KeepAwake("声记正在录音", false)`。`StartIdeaVoice` 同构。失败时无残留 session（Cancel）。`Pause`：仅 recording 时 `ctl.Pause()` → `capture.Stop()`；`Resume`：`ctl.Resume()` → 重新 `StartMicrophoneCapture`（`device` 用当前 settings 解析）。`Finish`：`capture.Stop()` → `ctl.Finish()` → 成功则释放 `wake`、`wake=nil`、刷新列表；`ErrNoAudio` 时弹「没有录到声音」并保留 paused 状态供取消。`Cancel`：`capture.Stop` → `ctl.Cancel` → 释放 wake。每次 `ctl` 操作后调用 `refresh()` 更新 `ui.Signal[control.Snapshot]` 与 `ui.Signal[[]history.Row]`。1 秒 goroutine ticker：若有活动→ `ctl.Checkpoint()`；更新计时、`tray.SetTitle`；重新 `history.List(vroot)`；并 select `errCh`。

- [ ] **Step 3: 主窗口、快捷捕获/标重点、设置窗口**

主窗口：顶部两按钮「记灵感」「开始会议」；idle 提示；recording/paused 显示 `Kind`（会议/灵感）、`HH:MM:SS`、电平（来自 level signal）、`麦克风：<DeviceName>`、按钮「暂停」或「继续」、「标重点」、「结束并保存」、「取消本次录音」（确认后 `ctl.Cancel`）。「开始会议」若 active 只 `showMainWindow`（不新开/不结束）。「记灵感」：idle 开捕获面板；active 开「添加灵感标记」面板（显示当前 `mm:ss`，多行「标记说明（可选）」，按钮「添加标记」→ `ctl.AddMarker(text)`，关闭）。「标重点」也打开该 marker 面板（文本空也允许）。捕获面板（约 360×280）：页签「语音」/「纯文字」（default 语音）；语音页 idle 「开始录音」→ `StartIdeaVoice` 后显示计时/电平/「补充一句话（可选）」/「保存灵感」/「取消」；保存先 `ctl.SetText` 再 `ctl.Finish`；纯文字页多行输入 +「保存便签」→ `ctl.SaveTextNote(text)`（空白禁用并提示），成功后关闭；关闭面板只 hide，不停止已开始录音。设置窗口（约 420×460，标题「声记 · 设置」）：输入设备来源 `platform.ListMicrophones`（「系统默认」+每台麦克风，选中即保存 DeviceID/DeviceName；active 时禁用选择；有「刷新设备」）；快捷键三个输入 +「保存快捷键」→ `settings.Validate` → `hotkeys.Manager.Apply` → 把返回错误逐项显示「快捷键注册失败：<中文名>（<accelerator>）已占用」；开机启动 checkbox 调 `mygo.App.SetOpenAtLogin` / `mygo.App.OpenAtLogin()`；分块长度 15–60 默认 30 → `ctl.SetChunkMs(n*1000)` 仅 idle，active 报错「请先结束当前录音」；麦克风权限显示 `permissionflow.Check` 状态 +「请求权限」`Request` +「打开系统设置」`OpenSettings`；只读显示 `vault.DefaultRoot()`（不可编辑）；可选「DSH 录音库地址」输入（存 `DSHLibraryURL`，空则托盘该项不可用）。禁止任何录音机编辑/删除已入库记录的按钮。

- [ ] **Step 4: 托盘、全局热键、退出与 KeepAwake 接线**

托盘：`mygo.NewTray` + `mygo.NewMenu`，菜单项精确为「开始会议」「记灵感」「暂停」/「继续」（active 可见）「标重点」（active）「结束并保存」（active）「打开录音机」「打开 DSH 录音库」（仅 `DSHLibraryURL != ""` 可用，调 `mygo.Shell.OpenExternal`）「退出」。托盘标题：idle 空；active `HH:MM:SS`；active 用红色 32×32 PNG 图标（`image.NewNRGBA` 绘制 `#FF3B30` 实心圆，`IconIsTemplate:false`），idle 用模板黑点。每秒按 Snapshot 更新 `SetTitle`、`SetToolTip`、菜单项 `SetVisible/SetEnabled/SetLabel`。点托盘菜单各项走与窗口同一套 `app` 方法。热键（`hotkeys.Manager` + 一个包 `mygo.GlobalShortcut` 的 `Registrar` 实现）上：Idea→ idle 打开捕获面板 / active 打开 marker 面板；ToggleMeeting→ idle `startMeeting` / active meeting `finish` / active idea `showMainWindow`；Marker→ active 打开 marker 面板 / idle 主窗口提示「没有正在进行的录音」。启动时 `Apply` 的结果若非空：写入主窗口可见的 notice 并 `mygo.NewNotification` 告知；设置页也显示。
退出：`mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent))`：`e.SessionEnding` 时尽量同步 `ctl.Finish()` 后放行（不能取消）；否则 idle 直接放行；active 时 `e.PreventDefault()`，在 goroutine 里 `mygo.Dialog.Message(mygo.MessageOptions{Type: mygo.MessageQuestion, Message:"正在录音，仍要退出吗？", Detail:"请选择结束并保存，或取消本次录音。", Buttons: []string{"取消","结束并保存","取消本次录音"}, DestructiveButtons: []int{2}})`；按钮 0→无操作；1→`ctl.Finish()`，成功设 `quitting=true` 后 `mygo.App.Quit()`，失败显示错误并留在 app；2→`ctl.Cancel()` 后设 `quitting=true` `mygo.App.Quit()`。窗口 `OnClose`：非 `quitting` 时 `e.PreventDefault(); win.Hide()`；`OnQuitCanceled` 重置 `quitting`。`wake` 在进入 idle 时调用；关闭到托盘不释放（还剩录音）。设置窗口/捕获面板的 `OnClose` 一律 hide 或拒绝，不误触退出。

- [ ] **Step 5: 历史列表与基础回放**

主窗口下方「最近」：`history.List` 的行，显示 `time HH:MM`、`Title`、`StatusLabel`；无记录显示「还没有录音」。点击有音频的 row → `history.PlaybackFor` → `history.NewSequenceReader` → `mygoaudio.NewDecoder(seq)` → `mygoaudio.NewPlayer(dec).Play()`，停止按钮调用 `player.Stop()` 并 `seq.Close()`；同一时间只允许一个 player；显示行标题与 `player.Position()`/总时长（每秒刷新）。纯文字 row 点击显示正文（`manifest.text`）。播放出错显示 dialog 错误信息。列表每 1 秒与每次操作后刷新一次；录音机不提供重命名、删除、写 library.json 的界面。

- [ ] **Step 6: 自动验证、构建与人工验收（必须逐项做）**

Run: `GOTOOLCHAIN=go1.27.3 go test ./...`、`go vet ./...`、`go tool mygo build` → 全 PASS，产物存在。
Manual（启动 `cd recorder && GOTOOLCHAIN=go1.27.3 go tool mygo dev`）：
1. 首次「开始会议」弹权限；拒绝后无 session、显示引导；系统设置授权后回到 app 可立即重试成功。
2. 设置里选非默认麦克风；退出重开仍记得该设备；把该设备断开后开始录音应报设备错误，不静默回退。
3. 开始会议 → 计时与电平动；>=30 秒后 `sessions/<id>/audio/000001.wav` 存在；关主窗口到托盘后仍录且托盘标题显示计时 + 红图标；`pmset -g assertions` 可见声记的防止空闲休眠；暂停后无新样本、继续后新块 startMs 等于暂停前 elapsed、标重点在正确时间点。
4. 用其它 app 聚焦时热键「记灵感」：idle 弹捕获面板；录音中只弹 marker 面板，不新开录音；录音中点「开始会议」只带出窗口、不结束；灵感录音中按「开始会议」不能切换（必须结束或取消）。纯文字便签保存后 inbox 有 manifest，`endedAt/audio/capture` 均 null。
5. 托盘「退出」在录音中弹三选一；选取消仍在录；选结束并保存 → inbox 有完整 manifest、sessions 清空、无弹窗后真正退出；再次进入 app 后 idle。无录音时退出不弹。
6. 录 >30 秒后 `kill -9 <pid>` 再启动：出现已恢复通知，`inbox/<id>/manifest.json` 的 `recovered:true` 且 `audio.totalDurationMs` 与已封口块一致；用 DSH 端尚未接管的 inbox 存在也不影响。
7. 录中拔掉/关闭麦克风：自动封口并保存已录部分、有明确错误提示；重新选设备后可开始新录音。
8. 快捷键设成已被占用的组合：设置页和主窗口出现包含该 accelerator 的失败文案；改回可注册的快捷键恢复。
9. 设置 DSH 录音库地址后托盘菜单可点击并打开浏览器，地址空时菜单项不可用。
10. 历史列表出现 inbox 条目（待整理）、`library-ready-v1.json` 式条目（已整理）、坏 library.json 条目（有问题，且文件未被改写）；点击有声行能连续播放跨块（无 audible gap），纯文字行显示正文；按 `library.json` 的 `title` 显示标题。
11. 至少做一次 1–2 小时连续真实会议录音（或等时长真人语音/回放）：所有块合法、`totalDurationMs` 与监听时间吻合、可顺序播放；结束后不依赖 DSH 也能在 inbox 找到完整条目。
12. `git status` 只包含本 Task 与之前 Task 的 `recorder/**`、`contracts/fixtures/**` 改动，无 build/.mygo 产物，无无关文件。

- [ ] **Step 7: Commit**

```bash
git add recorder
git commit -m "feat(recorder): wire MyGo native UI, tray, hotkeys, permissions and quit flow"
```

---

## 完成定义

- 8 个任务各自测试可独立通过、各有一个 commit；`GOTOOLCHAIN=go1.27.3 go test ./...`、`go vet ./...`、`go tool mygo build` 全通过。
- 只新增/修改 `recorder/**`、`contracts/fixtures/**` 与本计划文件；没有 DSH 插件或产品需求之外的改动；未改 `library.json`/`derived`/`.state/settings.json`（无录音机写这些的代码路径）。
- Task 8 的 12 项人工验收逐项记录；任何核心自动化测试失败必须修到通过才可宣告完成。
