# 声记 DSH 录音库插件实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `dsh-plugin/` 交付名为 `shengji-dsh` 的 DSH 0.3.0-rc.2 插件（Host + Client）：对共享录音库做接收与对账、长音频分窗转写、会议/灵感模板分析、可重建 SQLite 索引、录音库界面，以及 `voice_notes_search` / `voice_notes_read` 两个只读工具。

**Architecture:** Host 入口 `index.js` 只会组合并启动一个 `ShengjiService`：`RecordStore` 负责单写者、按 ID 串行化的文件写入，`ProcessingQueue` 是进程内单 worker 状态机，`search.js` 维护可重建的 SQLite 索引。所有写路径经 `store.update(id, fn, {epoch})`；删除会提升 epoch，使迟到任务写不回去。Client 用 `window.__ModuleLoader__.load` 工厂注册 `sidebar.panellist` + `main` 两个 slot，只用 `react` 和 `--dsw-alias-*` 主题变量。外部能力全部可注入：`speechToText` 的 snapshot/resolve/transcribe、`llm.stream` + `agentDefaultModel.currentSelection()`。

**Tech Stack:** ESM JavaScript（无 TypeScript、无 bundler、无第三方依赖）、Node 24 内置 `node:test` / `node:sqlite` / `node:fs`、DSH Host services、DSH Client slot/locale 服务、React（只从 `require('react')` 取）。

**Spec:** [docs/superpowers/specs/2026-12-15-dsh-voice-recorder-design.md](../specs/2026-12-15-dsh-voice-recorder-design.md)

## Global Constraints

- 除本计划文件外，只创建/修改 `dsh-plugin/` 下的文件；不改 `recorder/`、设计文档、共享契约或别的计划；每个 Task 结束时单独 commit（不 push），不提交生成的 Vault 或测试临时目录。
- 运行时是 DSH 0.3.0-rc.2（已读安装包 package.json）。`package.json` 写 `"engines": {"dsh": "^0.3.0-rc.2"}`。
- 纯 ESM JS + Node 24 内置模块；零第三方依赖、零构建步骤。**不要 import 任何 `@deepseek-ai/*` 包**（从 profile 链接安装后解析不到）。Host 可选服务用 `ctx.get(name)` 读取（参考 `dsh-usage-stats/lib/index.js` 的 `optional(ctx, name)` 写法）；拿不到就按“服务不可用”处理。Client 只 `require('react')`，不得 require `@deepseek-ai/dsh-client-*`。
- 包名 `shengji-dsh`，目录 `dsh-plugin/`，Host 入口 `index.js`，Client 入口 `lib/client.js`，侧栏/主面板 id `shengji`，路由 `/api/shengji`，工具 `voice_notes_search` / `voice_notes_read`。
- Vault 固定为 `~/Library/Application Support/Shengji/Vault/`，结构固定：`sessions/`（录音机未完成，DSH 不碰）、`inbox/`、`library/`、`index/`、`.state/`、`.tmp/`、`.trash/`。**Vault 不存在时绝不创建它**；只在已存在的 Vault 里创建 DSH 子目录（`library, index, .state, .tmp, .trash, inbox`）。目录 0700、文件 0600。
- 记录 ID：`/^r-\d{13}-[0-9a-f]{8}$/`；新 ID 用当前毫秒时间戳 + 4 个随机字节的小写 hex。所有 JSON 写入 = 同目录临时文件 → fsync → atomic rename；写入前校验 id 与 schema；遇到 `schemaVersion > 1` 必须拒绝写入并在诊断 issue 中展示，不能清空或覆盖。
- `manifest.json` 由创建者一次写；`library.json` 只由 DSH 写。永远不修改 `library/<id>/source/`；派生文件只在 `derived/`；`current` 是 `{transcript: number|null, analysis: number|null}` 的修订号指针；派生文件名 `transcript-<n>.json` / `analysis-<n>.json`（`n` 从 1 起，全局按类型递增），模板写在 analysis 文件的 `template` 里。新版本成功后原子更新指针；重新解析期间旧指针与旧内容不动。
- 处理状态枚举固定：`queued | transcribing | transcribed | analyzing | ready | needs_setup | failed`；`processing.error` 为 `null` 或 `{step: 'transcribe'|'analyze'|'index', code: string, message: string}`。只在 `needs_setup` / `failed` 带 error。其他字段一律用冻结契约 v1 的字段名，不新增 `library.json` 字段。
- 默认设置必须逐字为 `{schemaVersion:1, speechProvider:'local', autoAnalyze:false, analysisConsentAt:null}`，写在 `.state/settings.json`。只有用户显式把 `speechProvider` 设为 `'cloud'` 才可用云端；本地不可用不能回退云端。自动分析仅在 `autoAnalyze === true && analysisConsentAt !== null` 时启动；手动“整理”由用户明确同意（请求带 `consent:true`）后写 `analysisConsentAt`。不修改 DSH 的全局语音听写选择：只用 `snapshot.providers` 的 `location` 选 provider，调用 `resolve({audio, providerId, language:'auto'})` 固定 provider，再 `transcribe(spec, signal)`。
- 音频处理：16 kHz 单声道 PCM16 WAV；一个识别窗口 `≤ 90_000 ms` 且 `≤ 7 MiB`（含新 WAV 头），优先在 ≥300 ms 的静音停顿中点切，无停顿才按帧硬切；窗口映射回全局毫秒，不重叠加权、不丢时间线。不是逐字级时间戳。不要一次性把两小时音频读进内存。
- 搜索：`node:sqlite` 普通表即可，但不得只按空格分词；中文子串与英文关键词都要支持，用参数化 `instr()` / prepared statement，不能拼 SQL 或用户正则。索引可删除并仅靠 `library/` 重建。
- 删除只能显式、带确认；删除整个 `library/<id>`（移到 `.trash/<id>`）+ 移除索引 + 取消未完成任务，迟到结果绝对不能再写回；不做保留期限、不做仅删音频。纯文字便签通过 `inbox` 创建，不直接写已有 library。`manifest.text` 与 `source/` 是不可改写的原始输入；`library.userText` 可由用户编辑（纯文字便签的正文 / 音频便签的补充备注），只走 updateMeta 并更新索引。
- 隐私：日志只记记录 ID、阶段、状态、错误码等元数据，不写逐字稿、便签正文、音频、prompt 或响应正文。没有 DSH 之外的自建网络服务。
- UI 只经 `sidebar.panellist`（id `shengji`）+ `main`（key `shengji`）两个 slot 渲染；不得 iframe；不得读其他插件 DOM；颜色只用 `var(--dsw-alias-*)` 主题变量；全部可见文案经 `ctx.locale`（zh + en 完整对齐）。不用精确百分比，进度只显示状态词（可加不定式条）。
- 测试运行（当前环境 PATH 没有 node；已验证用 DSH 自带 Electron 的 Node 模式）：在仓库根运行
  `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/<file>.test.mjs`。
  相关测试用 `--test dsh-plugin/test/*.test.mjs`（shell 展开）；期望全 pass。若 `node --version >= 24` 在 PATH 上，直接用 `node --test ...` 亦可。
- 共享夹具：`contracts/fixtures/` 当前不存在（录音机计划会建）。本计划的测试夹具在 `dsh-plugin/test/helpers/fixtures.mjs` 按相同字段自建；若实现时 `contracts/fixtures/` 已存在，逐字段比对并在 `dsh-plugin/test/fixtures.md` 记录一致，不改其内容。
- 每个 Task 的步骤顺序：写失败测试 → 运行并确认失败 → 最小实现 → 运行并通过 → commit。每 Task 的最后一步固定为 “Commit”。

## Review Focus

下面五类输入/故障是 spec 隐含但最容易出问题的，必须在所属 Task 的测试里钉住（Task 编号已注明）：

1. **崩在交接中间**：`inbox/<id>` 已 rename 成 `library/<id>/source` 但 `library.json` 还没写，或只留下空 `library/<id>`。重启对账要幂等补齐、不重复入库、不丢 source，也不改 source。测试：Task 2 的 `reconcile repairs source-without-library ...`。
2. **窗口边界**：总长刚好 90s、90s 内最后停顿只有 200ms、停顿恰好在 90s 之后、PCM 总长不是 20ms 整数倍。必须每个窗口 ≤90000ms 且 ≤7MiB、起止严格相接、无倒序/零长，切点必须落在静音里（找不到才硬切）。测试：Task 3 的 `window boundary ...`。
3. **用户改过的元数据被再分析覆盖**：手改标题后 reanalyze 不改标题；手改 tags 后 reanalyze 不合并、不覆盖；否则只有仍是上一轮自动 tags 时才跟随新建议。测试：Task 5 的 `reanalysis preserves manual title and manual tags`。
4. **删除时任务仍在飞**：fake analyzer 无视 abort 而延迟 resolve。删除后不得再出现 `library/<id>` 目录、派生文件、`library.json` 或索引行。测试：Task 5 的 `delete during analysis leaves no resurrection`。
5. **检索的字面量语义与日期边界**：查询含中文单字、英文大小写、正则元字符 `a+b`、前后空白/多词、以及 `from`/`to` 为同一天。必须字面匹配、不抛正则错、AND 多词、日期包含边界，且逐字稿命中的 snippet 带 `startMs/endMs`。测试：Task 6 的 `query uses literal substring ...`。

---

## 冻结契约 v1 速查（后续 Task 的字段名都以此为准）

```json
{
  "library": {
    "schemaVersion": 1, "id": "r-...", "title": "会议录音 · 12月15日 16:05",
    "titleEdited": false, "kind": "meeting", "tags": [], "userText": "",
    "createdAt": "2026-12-15T09:05:12.000Z", "updatedAt": "2026-12-15T09:10:01.000Z",
    "processing": {"state": "queued", "error": null},
    "current": {"transcript": null, "analysis": null}
  },
  "transcript": {
    "schemaVersion": 1, "id": "r-...", "revision": 1, "createdAt": "ISO",
    "provider": {"id": "sensevoice-local", "location": "host-local"},
    "durationMs": 299000,
    "segments": [{"index": 0, "startMs": 0, "endMs": 90000, "text": "…", "speakerId": null}]
  },
  "analysis": {
    "schemaVersion": 1, "id": "r-...", "revision": 1, "template": "meeting",
    "createdAt": "ISO", "provider": "deepseek-official", "model": "deepseek-chat",
    "result": {"…": "见 Task 4 的精确字段"}
  }
}
```

- `analysis.provider` 是 DSH LLM 路由 id 字符串，`analysis.model` 是模型 id 字符串；`transcript.provider` 是 `{id, location: 'host-local'|'cloud'}`（照契约）。`segments[].index` 从 0 起、连续；`audio.chunks[].index` 从 1 起（manifest 原样）。`createdAt`/`updatedAt` 都用 `new Date().toISOString()`。
- 初始标题用 Host 本地时区：meeting 音频 `会议录音 · M月D日 HH:mm`；idea 音频 `灵感 · M月D日 HH:mm`；纯文字 `文字便签 · M月D日 HH:mm`（月日不补零，时分两位；取 manifest.createdAt）。标题不写年份。
- 状态到 UI 归组：`todo = [queued, transcribed]`、`working = [transcribing, analyzing]`、`ready = [ready]`、`attention = [needs_setup, failed]`。列表状态筛选只使用 `all|todo|working|ready|attention` 五值。
- 状态迁移总览：`queued` 音频先 `transcribing` → `transcribed`；纯文字跳过转写直接从 `queued→transcribed`；满足自动整理条件或用户点整理时 `transcribed→analyzing→ready`。缺 provider/模型 → `needs_setup`（带对应 step 的 error）；识别/解析/索引异常 → `failed`。重启时 `transcribing→queued`、`analyzing→transcribed`（清 error），再按条件跑。

## 文件地图（相对 `dsh-plugin/`）

| 文件 | 责任 | Task |
|---|---|---|
| `package.json`, `cordis.patch.yml`, `index.js` | bundle 清单、插入 row、Host 入口 | 1, 7 |
| `lib/errors.js` | `ShengjiError` / `SetupRequiredError` | 1 |
| `lib/contracts.js` | v1 校验器、ID 生成 | 1 |
| `lib/vault.js` | 固定路径、目录布局、原子 JSON、record 路径、磁盘占用 | 1 |
| `lib/settings.js` | `.state/settings.json` 读写与默认值 | 1 |
| `lib/intake.js` | inbox 对账、半状态修复、初建 library.json、新建文字便签 | 2 |
| `lib/wav.js` | WAV 校验/拼接/停顿切窗 | 3 |
| `lib/speech.js` | provider 选择、窗口转写、重试 | 3 |
| `lib/analysis.js` | 模板 prompt、LLM 调用的流式拼装、结果校验 | 4 |
| `lib/store.js` | RecordStore：锁、epoch、revision、derived、detail | 5 |
| `lib/queue.js` | ProcessingQueue：状态机、自动条件、取消/恢复 | 5 |
| `lib/service.js` | ShengjiService：start/stop/对账/watcher/settings/业务操作 | 5, 6, 7 |
| `lib/search.js` | SearchIndex：SQLite schema、upsert、rebuild、query | 6 |
| `lib/http.js` | `/api/shengji` 的 `Request→Response` handler | 7 |
| `lib/tools.js` | 两个只读工具定义及注册 | 7 |
| `lib/client.js` | `__ModuleLoader__` factory、slot 注册、全部 UI | 8, 9 |
| `locale/{zh,en}.json`, `icon.svg`, `docs/DETAIL.md` | 展示元数据/详情/图标 | 1 |
| `test/helpers/*.mjs`, `test/*.test.mjs` | 夹具、fake、测试 | 1–9 |

---


### Task 1: Bundle 骨架、v1 契约校验、Vault 与设置原语

**Files:**
- Create: `dsh-plugin/package.json`, `dsh-plugin/cordis.patch.yml`
- Create: `dsh-plugin/index.js`（本 Task 只要一个合法 stub）, `dsh-plugin/lib/client.js`（只放最小 loader stub，Task 8 替换）
- Create: `dsh-plugin/lib/errors.js`, `dsh-plugin/lib/contracts.js`, `dsh-plugin/lib/vault.js`, `dsh-plugin/lib/settings.js`
- Create: `dsh-plugin/locale/zh.json`, `dsh-plugin/locale/en.json`, `dsh-plugin/icon.svg`, `dsh-plugin/docs/DETAIL.md`
- Create: `dsh-plugin/test/helpers/fixtures.mjs`, `dsh-plugin/test/contracts.test.mjs`, `dsh-plugin/test/vault-settings.test.mjs`

**Interfaces:**
- `lib/errors.js`：`export class ShengjiError extends Error { code; status; }`；`export class SetupRequiredError extends ShengjiError { step; }`（构造 `new SetupRequiredError(step, code, message)`）。
- `lib/contracts.js`：`assertManifest` / `assertLibrary` / `assertTranscript` / `assertAnalysis` / `assertSettings` 返回入参，不合法抛 `ShengjiError`（`schemaVersion > 1` 的 `.code` 必须为 `'UNSUPPORTED_SCHEMA'`，其余校验为 `'INVALID_CONTRACT'`）；`newRecordId(nowMs = Date.now(), randomBytes = crypto.randomBytes)` → `r-<13位毫秒>-<8hex>`；`RECORD_ID_RE`。
- `lib/vault.js`：`defaultVaultPath(home = os.homedir())` → 绝对路径；`inspectVault(path)` → `Promise<{path, exists, writable}>`；`ensureDshLayout(path)` → Promise<void>（path 不存在抛 `VAULT_MISSING`，存在则补 `library,index,.state,.tmp,.trash,inbox` 0700）；`writeJsonAtomic(file, value)`；`readJsonFile(file)`（ENOENT → null）；`recordPaths(vaultPath, id)` → `{dir, sourceDir, manifestPath, libraryPath, derivedDir}`（非法 id 立即抛错）；`listRecordIds(vaultPath)`；`diskUsageBytes(root)` → `Promise<{bytes, files, dirs}>`。
- `lib/settings.js`：`DEFAULT_SETTINGS`（冻结对象）; `readSettings(vaultPath)`（缺文件返回它的深拷贝）；`writeSettings(vaultPath, next)` → 校验后原子写 `.state/settings.json`。
- `package.json` 必须含：`"name":"shengji-dsh"`, `"type":"module"`, `"private":true`, `"exports": {".":"./index.js","./client":"./lib/client.js","./locale/*.json":"./locale/*.json","./icon":"./icon.svg","./package.json":"./package.json"}`, `"files":["index.js","lib","cordis.patch.yml","locale","icon.svg","docs"]`, `"scripts":{"test":"node --test test/*.test.mjs"}`, `"engines":{"dsh":"^0.3.0-rc.2"}`, `"dsh":{"bundle":{"patch":"./cordis.patch.yml"},"client":{"platform":"web","immediately":true,"inject":["@deepseek-ai/dsh-client-locale","@deepseek-ai/dsh-client-ui-layout"]}}`。
- `cordis.patch.yml`：
  ```yaml
  - insert:
      - id: shengji
        name: 'shengji-dsh'
  ```
- `locale/zh.json` / `locale/en.json` 的 `meta`：`title` 中/英为「声记录音库」/「Shengji voice library」，`description` 说明“转写、整理、检索与存储管理声记录音与文字便签”，`detail` 为 `docs/DETAIL.md`。`docs/DETAIL.md` 写：能做什么、Vault 位置、隐私（默认本机；云端需选择）、已知限制（无说话人分离/无保留期限/不能导入外部音频）。`icon.svg` 用原创 64×64 波形图标（不引用外部资源）。
- `index.js`（临时）：`export const inject = ['connection']; export function apply() {}`。`lib/client.js`（临时）：调用 `window.__ModuleLoader__.load({id:'shengji-dsh', factory(require){ return {inject:['slots','locale'], apply(){}}; }})`。

- [ ] **Step 1: 写契约与 Vault/设置失败测试**

```js
// dsh-plugin/test/contracts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertManifest, assertLibrary, assertAnalysis, newRecordId } from '../lib/contracts.js';
import { audioManifest, libraryDoc, analysisDoc } from './helpers/fixtures.mjs';

test('v1 fixtures pass; higher schema is UNSUPPORTED_SCHEMA', () => {
  assert.doesNotThrow(() => assertManifest(audioManifest()));
  const v2 = audioManifest(); v2.schemaVersion = 2;
  assert.throws(() => assertManifest(v2), (e) => e.code === 'UNSUPPORTED_SCHEMA');
});
test('manifest chunks are contiguous from 0 and markers are inside duration', () => {
  const m = audioManifest(); m.audio.chunks[1].startMs = 29999;
  assert.throws(() => assertManifest(m), (e) => e.code === 'INVALID_CONTRACT');
  const n = audioManifest(); n.markers[0].atMs = 999999;
  assert.throws(() => assertManifest(n), (e) => e.code === 'INVALID_CONTRACT');
});
test('record id has 13 ms digits and 8 lowercase hex; bad current pointers rejected', () => {
  assert.match(newRecordId(1797325512000), /^r-1797325512000-[0-9a-f]{8}$/);
  const l = libraryDoc(); l.current.analysis = 0;
  assert.throws(() => assertLibrary(l));
  assert.equal(assertAnalysis(analysisDoc()).schemaVersion, 1);
});
```

```js
// dsh-plugin/test/vault-settings.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultVaultPath, ensureDshLayout, writeJsonAtomic, inspectVault, readJsonFile, recordPaths } from '../lib/vault.js';
import { DEFAULT_SETTINGS, readSettings, writeSettings } from '../lib/settings.js';

test('defaultVaultPath is fixed and missing vault is never created', async () => {
  assert.equal(defaultVaultPath('/Users/example'), '/Users/example/Library/Application Support/Shengji/Vault');
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  const missing = join(root, 'Vault');
  assert.equal((await inspectVault(missing)).exists, false);
  await assert.rejects(ensureDshLayout(missing), (e) => e.code === 'VAULT_MISSING');
  await assert.rejects(stat(missing));
  await ensureDshLayout(root);
  assert.equal((await stat(root)).mode & 0o777, 0o700);
});
test('writeJsonAtomic writes 0600, leaves no temp file, and reads back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  await ensureDshLayout(root);
  const file = join(root, '.state', 'x.json');
  await writeJsonAtomic(file, { a: 1 });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(root, '.state')), ['x.json']);
  assert.deepEqual(await readJsonFile(file), { a: 1 });
  assert.equal(await readJsonFile(join(root, 'no.json')), null);
});
test('settings default and round-trip', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shengji-'));
  assert.deepEqual(await readSettings(root), DEFAULT_SETTINGS);
  await writeSettings(root, { ...DEFAULT_SETTINGS, speechProvider: 'cloud' });
  assert.equal((await readSettings(root)).speechProvider, 'cloud');
  await assert.rejects(writeSettings(root, { ...DEFAULT_SETTINGS, speechProvider: 'auto' }));
  assert.throws(() => recordPaths(root, '../../etc/passwd'));
});
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/contracts.test.mjs dsh-plugin/test/vault-settings.test.mjs`
Expected: FAIL — `ERR_MODULE_NOT_FOUND`（`../lib/contracts.js`）。

- [ ] **Step 3: 实现 lib/errors.js、lib/contracts.js、lib/vault.js、lib/settings.js 与 bundle 文件**

实现约束：`assertManifest` 检查 schemaVersion=1、id、kindIntent、inputType、createdAt 可解析、recovered 布尔、text 字符串；audio 输入必须含 `audio`（codec==='pcm_s16le', sampleRateHz===16000, channels===1, totalDurationMs>0）、endedAt、capture、markers（0 ≤ atMs < totalDurationMs）、chunks 从 index=1 连续、file 为 `audio/000001.wav` 形式、`chunks[i].startMs` 从 0 连续累加到 totalDurationMs、`durationMs>0`、`bytes>44`；text 输入必须 audio/endedAt/capture 为 null、text 非空。`assertLibrary` 的 `current` 值只能是 null 或正整数，state 只能在枚举里，error 只能是 null 或合法 `{step, code, message}`（非 needs_setup/failed 时必须 null）。`assertSettings` 只允许这三个字段；`writeJsonAtomic` 临时文件用 `wx` 创建在同一目录，写后 `fsync` 再 `rename`，`chmod 0600`。`ensureDshLayout` 对不存在的 vault 抛 `ShengjiError('VAULT_MISSING', …, 503)`，绝不 `mkdir` vault 根。

- [ ] **Step 4: 运行测试并确认通过**

Run: `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/contracts.test.mjs dsh-plugin/test/vault-settings.test.mjs`
Expected: PASS；同时 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --check dsh-plugin/index.js` 通过。

- [ ] **Step 5: Commit**

```bash
git add dsh-plugin
git commit -m "feat(dsh-plugin): scaffold bundle and vault contract primitives"
```

---

### Task 2: Inbox 对账、初始化 library.json、修复半状态、新建文字便签

**Files:**
- Create: `dsh-plugin/lib/intake.js`
- Create: `dsh-plugin/test/intake.test.mjs`
- Modify: `dsh-plugin/test/helpers/fixtures.mjs`（加 `makeVaultTree`、`seedInboxMeeting` helper）

**Interfaces:**
- `initialTitle(manifest: Manifest): string`（按契约速查的本地时间格式）。
- `makeInitialLibrary(manifest, nowIso: string): Library` → `title: initialTitle(manifest), titleEdited:false, kind: manifest.kindIntent, tags:[], userText: manifest.text, createdAt: manifest.createdAt, updatedAt: nowIso, processing:{state:'queued', error:null}, current:{transcript:null, analysis:null}`。
- `reconcileVault(vaultPath, {now = () => new Date()} = {}): Promise<ReconcileReport>`，其中 `ReconcileReport = {ingested: string[], repaired: string[], skipped: {path, code}[], issues: {code, message, path}[]}`。所有 id 来自目录名并先过 `RECORD_ID_RE`。
- `createTextNote(vaultPath, text: string, {now = () => new Date(), randomBytes} = {}): Promise<{id: string, manifest: Manifest}>`。
- **对账算法（每个 id 都必须幂等）**：先修 `library/<id>/` 的残态：若它是空目录（`readdir` 为空）就 `rmdir`；若有 `source/` 但无 `library.json` 且 manifest 有效，则用 `makeInitialLibrary` 写 `library.json` 并记入 `repaired`（不移动 source，不再搬 inbox）。若 `library.json` 存在则跳过（不重写 `updatedAt`）。对 `inbox/<id>`：若同 id 的 `library/<id>` 已存在记录则记 `skipped`（`duplicate-inbox`），保持 inbox 不动。读并 `assertManifest` 成功后才：`mkdir library/<id>` → `rename(inbox/<id>, library/<id>/source)` → 原子写 `library/<id>/library.json`。第 2 步崩在任何位置都由下一次 `reconcileVault` 按第 1 步修复。若 `library/<id>` 无 source 只有旧版本等，不要覆盖。manifest 缺文件 / JSON 解析失败 / schemaVersion>1 → 记 `issues` 与 `skipped`，不动 inbox；不抛异常中断其他 id。按 id 升序处理以便报告稳定。
- `createTextNote`：`text.trim()` 为空或长度 >100000 → 抛 `ShengjiError('invalid_text', …, 400)`；否则 `id = newRecordId(now.getTime())`，manifest 为 `{schemaVersion:1,id,kindIntent:'idea',inputType:'text',createdAt:now.toISOString(),endedAt:null,text,recovered:false,audio:null,markers:[],capture:null}`（text 原样，不 trim）。写 `.tmp/<id>/manifest.json`（`writeJsonAtomic`）然后 `rename(.tmp/<id>, inbox/<id>)`。不要写入 library。

- [ ] **Step 1: 写失败测试（必须钉 Review Focus 1）**

```js
// dsh-plugin/test/intake.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { reconcileVault, createTextNote, initialTitle } from '../lib/intake.js';
import { audioManifest } from './helpers/fixtures.mjs';

test('reconcile ingests inbox once and is idempotent', async (t) => {
  const v = await seedInboxMeeting(t);
  const first = await reconcileVault(v.vault);
  assert.deepEqual(first.ingested, [v.id]);
  await assert.rejects(access(v.inbox + '/' + v.id));
  const lib = JSON.parse(await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8'));
  assert.equal(lib.processing.state, 'queued'); assert.equal(lib.titleEdited, false);
  assert.equal(lib.title, '会议录音 · 12月15日 16:05');
  const before = await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8');
  assert.equal((await reconcileVault(v.vault)).ingested.length, 0);
  assert.equal(await readFile(v.vault + '/library/' + v.id + '/library.json', 'utf8'), before);
});

test('reconcile repairs source-without-library and removes empty staging dirs', async (t) => {
  const v = await seedHalfMovedMeeting(t); // library/<id>/source 有 manifest，无 library.json
  const r = await reconcileVault(v.vault);
  assert.deepEqual(r.repaired, [v.id]);
  assert.equal(JSON.parse(await readFile(v.libraryPath, 'utf8')).processing.state, 'queued');
  // 另一个空 library/<id> + inbox：空目录被删，随后正常 ingest
});

test('unknown schema stays in inbox and is reported', async (t) => {
  const v = await seedInboxWithSchema(t, 2);
  const r = await reconcileVault(v.vault);
  assert.equal(r.ingested.length, 0);
  assert.ok(r.issues.some((x) => x.code === 'UNSUPPORTED_SCHEMA'));
  await access(v.inbox + '/' + v.id + '/manifest.json');
});

test('createTextNote writes an inbox manifest atomically and preserves raw text', async (t) => {
  const v = await seedEmptyVault(t);
  const { id } = await createTextNote(v.vault, '  第一行\n第二行  ');
  const m = JSON.parse(await readFile(v.vault + '/inbox/' + id + '/manifest.json', 'utf8'));
  assert.equal(m.inputType, 'text'); assert.equal(m.kindIntent, 'idea');
  assert.equal(m.text, '  第一行\n第二行  '); assert.equal(m.audio, null); assert.equal(m.endedAt, null);
  assert.deepEqual(await readdir(v.vault + '/.tmp'), []);
  await assert.rejects(createTextNote(v.vault, '   '));
  const local = new Date(2026, 11, 15, 16, 5);
  assert.equal(initialTitle(audioManifest({ createdAt: local.toISOString() })), '会议录音 · 12月15日 16:05');
});
```

- [ ] **Step 2: 运行并确认失败** — Run: `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/intake.test.mjs`；Expected: FAIL（`ERR_MODULE_NOT_FOUND`）。
- [ ] **Step 3: 实现 `lib/intake.js`** — 按上面的对账算法与接口；所有写入走 `writeJsonAtomic`，所有路径由 `recordPaths` 构造；单个坏记录记入 `issues` 后继续。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS；再对同一 fixture 跑一次对账仍无新 `ingested`。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): reconcile inbox and create text notes"`

---

### Task 3: WAV 分窗与 DSH 语音识别适配

**Files:**
- Create: `dsh-plugin/lib/wav.js`, `dsh-plugin/lib/speech.js`
- Create: `dsh-plugin/test/helpers/pcm.mjs`（tone/silence PCM、`encodeWav`、`writeChunkedAudio`）, `dsh-plugin/test/wav.test.mjs`, `dsh-plugin/test/speech.test.mjs`

**Interfaces:**
- `lib/wav.js`：`parseWavBytes(buffer)` → `{dataOffset, dataBytes, durationMs, sampleRate, channels, bitsPerSample}`（不是 16 kHz/mono/PCM16 或 RIFF/data 长度不符抛 `.code='invalid_audio'`）；`encodeWav(pcm: Uint8Array): Buffer`（44 字节 WAV 头 + pcm）；`readPcmRange(vaultPath, manifest, startMs, endMs): Promise<Buffer>` — 只读与 `[startMs,endMs)` 相交的 chunk 的 `data` 段（用 `fs.open` 的带 position `fh.read`，不整文件/整段录音读入），按 chunk.startMs 拼 PCM；`findPauseCut(pcm, limitMs, {minCutMs=10000, searchMs=10000, frameMs=20, silenceMs=300, rmsThreshold=500}={}): number` — 只看 `[max(minCutMs, limitMs-searchMs), limitMs)` 内的 20ms 帧；选最后一个长度 `≥ ceil(silenceMs/frameMs)` 且帧 RMS `≤ rmsThreshold` 的连续静音段，返回其中点（向下取整到帧边界）；无则返回 `Math.floor(limitMs/frameMs)*frameMs`。
- `planWindows(vaultPath, manifest, options={}): Promise<{index,startMs,endMs}[]>` — 常量 `MAX_WINDOW_MS=90000`、`MAX_WINDOW_BYTES=7*1024*1024`；由字节上限算出的时长 `floor((MAX_WINDOW_BYTES-44)/32)` 与 `MAX_WINDOW_MS` 取小。从 start=0 循环：若剩余 ≤ 上限就收最后一个窗口；否则读 `[start, start+limit)` 的 PCM → `findPauseCut` 得 end；push 后 start=end。`options` 可覆盖 `maxWindowMs`、`maxWindowBytes` 及注入 `readPcm`（2 小时边界测试用）。要求窗口首尾严格相接、不超上限、无零长。调用前校验 manifest 与各 chunk 文件（文件大小===chunk.bytes；WAV 的 `durationMs` 与 `chunk.durationMs` 相等；sum 覆盖 totalDurationMs），不一致抛 `.code='invalid_audio'`。`buildWindowWav(vaultPath, manifest, window): Promise<Buffer>` 返回完整 WAV 并断言字节 ≤ MAX_WINDOW_BYTES。
- `lib/speech.js`：`RECORDABLE_PHASES = new Set(['ready','standby','waking'])`；`pickSpeechProvider(snapshot, mode): {ok:true, provider:{id,name,location,phase}} | {ok:false, code:'speech_unavailable'|'speech_not_ready', message}` — 只看 `snapshot.providers`（绝不看 `snapshot.selection`）。`mode` 为 `'local'|'cloud'`，过滤 `location==='host-local'|'cloud'`；同 location 多个时先取 id `'sensevoice-local'` / `'deepseek-asr'`，否则按 id 字典序第一个；`preparation?.phase ?? 'ready'` 不在 recordable 中就 `ok:false, code:'speech_not_ready'`。没有候选 → `speech_unavailable`。
- `transcribeManifest({vaultPath, manifest, speechToText, mode, signal, retryDelayMs=1000, sleep, onWindow}): Promise<{provider:{id,location}, durationMs, segments}>` — 先 `snapshot = speechToText.snapshot()` 并用 `pickSpeechProvider(snapshot, mode)`；失败抛 `SetupRequiredError('transcribe', code, message)`。对每个 window：`wav = await buildWindowWav(...)`；`spec = speechToText.resolve({audio:wav, providerId, language:'auto'})`（固定该 provider，不再改）；`await speechToText.transcribe(spec, signal)`。每窗口最多试 `2` 次（同 provider；`await sleep(retryDelayMs)`，可注入；`signal.aborted` 立即停），全部失败抛错并保留其 `.code`，否则 `'speech_failed'`。文本 `trim()` 为空不生成 segment；否则 append `{index: segments.length, startMs: window.startMs, endMs: window.endMs, text, speakerId: null}`。返回 `provider: {id: picked.id, location: picked.location}`、`durationMs`、`segments`。每窗口调 `onWindow?.({index,startMs,endMs})`。

- [ ] **Step 1: 写失败测试（必须钉 Review Focus 2）**

```js
// dsh-plugin/test/wav.test.mjs
test('window boundary: max 90s, contiguous, bounded, cut inside a real pause', async () => {
  const pcm = makePcm(185000, [{ from: 86000, to: 86500, kind: 'silence' }]);
  const m = manifestForPcm(pcm); // 6*30000 + 5000
  const ws = await planWindows(vault, m);
  assert.equal(ws[0].startMs, 0); assert.equal(ws.at(-1).endMs, 185000);
  for (let i = 0; i < ws.length; i++) {
    assert.ok(ws[i].endMs - ws[i].startMs > 0 && ws[i].endMs - ws[i].startMs <= 90000);
    if (i) assert.equal(ws[i].startMs, ws[i - 1].endMs);
    assert.ok((await buildWindowWav(vault, m, ws[i])).length <= 7 * 1024 * 1024);
  }
  assert.ok(ws[0].endMs >= 86000 && ws[0].endMs <= 86500);
});
test('short audio is one window; no pause => hard cut on 20ms frame', async () => {
  assert.equal((await planWindows(vault, manifestForPcm(makePcm(40000)))).length, 1);
  assert.equal(findPauseCut(makePcm(30000), 30000), 30000);
  assert.equal(findPauseCut(makePcm(30000, [{from:10000,to:10300,kind:'silence'}]), 30000), 30000);
  assert.equal(findPauseCut(makePcm(30000, [{from:25000,to:25200,kind:'silence'}]), 30000), 30000);
});
test('2h plan via injected readPcm terminates, contiguous and bounded', async () => {
  let reads = 0; const opts = { readPcm: async () => { reads++; return new Uint8Array(32000 * 90); } };
  const ws = await planWindows(vault, manifestFor(7_200_000), opts);
  assert.ok(reads > 0); assert.equal(ws.at(-1).endMs, 7_200_000);
  assert.ok(ws.every((w) => w.endMs - w.startMs <= 90000));
});
```

```js
// dsh-plugin/test/speech.test.mjs
test('pickSpeechProvider uses location, ignores selection, never falls back to cloud', () => {
  const snap = { selection:{providerId:'deepseek-asr'}, providers:[
    {id:'deepseek-asr', location:'cloud', name:'DeepSeek', preparation:{phase:'ready'}},
    {id:'sensevoice-local', location:'host-local', name:'SenseVoice', preparation:{phase:'unprepared'}}]};
  const local = pickSpeechProvider(snap, 'local');
  assert.equal(local.ok, false); assert.equal(local.code, 'speech_not_ready');
  assert.equal(pickSpeechProvider(snap, 'cloud').provider.id, 'deepseek-asr');
  assert.equal(pickSpeechProvider({providers:[]}, 'local').code, 'speech_unavailable');
});
test('transcribeManifest maps windows and retries only the failed window once', async () => {
  const fake = fakeSpeech({ failOnceOnCall: 2, text: () => '文本' });
  const out = await transcribeManifest({ vaultPath, manifest, speechToText: fake, mode: 'local', signal,
    retryDelayMs: 0, sleep: async () => {} });
  assert.deepEqual(out.segments.map((s) => [s.startMs, s.endMs]), windows.map((w) => [w.startMs, w.endMs]));
  assert.equal(fake.calls.filter((c) => c.windowIndex === 1).length, 2);
  assert.equal(fake.calls[0].providerId, 'sensevoice-local');
  assert.equal(fake.resolveCalls[0].language, 'auto');
  assert.equal(out.segments[0].speakerId, null);
  assert.equal(out.provider.location, 'host-local');
  // local 未 ready：assert.rejects(..., e => e instanceof SetupRequiredError && e.code==='speech_not_ready')
  // 且 fake 没收到 transcribe 调用（无跨 provider 回退）
});
```

- [ ] **Step 2: 运行并确认失败** — Run: `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/wav.test.mjs dsh-plugin/test/speech.test.mjs`；Expected: FAIL。
- [ ] **Step 3: 实现 `lib/wav.js` 与 `lib/speech.js`** — 按接口；帧 RMS 用 Float64 累加；`readPcmRange` 不得 `readFile` 整块文件。`transcribeManifest` 要 `signal.throwIfAborted()` 并让 abort 直接上抛（不记普通失败）。不 import `@deepseek-ai/*`；`speechToText` 由参数传入。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): window audio and transcribe with DSH speech service"`

---


### Task 4: 会议/灵感模板、结果校验与 LLM 分析调用

**Files:** 新建 `dsh-plugin/lib/analysis.js`, `dsh-plugin/test/analysis.test.mjs`, `dsh-plugin/test/helpers/fake-llm.mjs`。

**Interfaces:**
- `ANALYSIS_TEMPLATES = ['meeting', 'idea']`.
- `validateAnalysisResult(template, value, durationMs = null): result` — 不合格抛 `ShengjiError` 且 `.code='analysis_invalid'`，`.issues` 是字符串数组。**meeting result 必须恰好有** `{titleSuggestion, summary, chapters:[{title,startMs}], decisions:[{text,atMs}], actionItems:[{task,owner,due,atMs}], openQuestions:[{text,atMs}], risks:[{text,atMs}], highlights:[{text,atMs}], tags:[string]}`；**idea result 必须恰好有** `{titleSuggestion, gist, keyPoints:[string], nextSteps:[string], openQuestions:[string], quotes:[{text,startMs}], tags:[string]}`。字符串非空；`owner/due` 为 `string|null`；时间点默认 `null` 或整数。`durationMs` 为数字时所有 `atMs/startMs` 必须 `0 ≤ x ≤ durationMs`；为 null（纯文字）时数字时间判非法，且 meeting 的 `chapters` 只能为 []。`titleSuggestion` trim 后 1–120 字；`tags` 去重后 ≤20 个、非空 ≤40 字；`JSON.stringify(result).length ≤ 20000`。不自动纠正模型结果。
- `buildAnalysisPrompt({kind, library, manifest, transcript}): {system, user}` — system 固定含“只依据给定逐字稿/原文；不得补全未说过的姓名、决定、负责人、日期或事实；不确定处留空/null；只输出一个符合字段清单的 JSON 对象，不要 Markdown”。user 为 JSON 文本，含 `kind, title, userText, markers, durationMs`、逐字稿 `segments`（audio）或 `text`（text）及该模板字段清单。meeting 九个键，idea 六个键；idea 不得出现 `actionItems`。
- `readModelSelection(agentDefaultModel): {provider, model, reasoningEffort?} | null` — 安全调用 `currentSelection()`；缺服务或字段返回 null。
- `callLlmJson({llm, selection, prompt, signal}): Promise<unknown>` — 调 `llm.stream({provider, model, reasoningEffort?, system: prompt.system, messages:[{role:'user', content:[{type:'text', text: prompt.user}]}], signal})`；只收 `type==='text-delta'` 的 `chunk.text`；遇到 `chunk.type==='finish'`：`reason.kind==='error'|'aborted'` → 抛 `ShengjiError('analysis_failed', …)`；无 finish 或空输出 → `analysis_failed`。剥离首尾 JSON 代码围栏后 `JSON.parse`；失败抛 `analysis_invalid`。不写日志正文。
- `analyzeRecord({llm, selection, kind, library, manifest, transcript, signal}): Promise<{template, provider, model, result}>` — 缺 `selection` 或 `llm` 抛 `SetupRequiredError('analyze','model_unavailable', …)`；audio 无 `transcript` 抛 `transcript_missing`；text 不看 transcript。`buildAnalysisPrompt` → `callLlmJson` → `validateAnalysisResult` → 返回 `{template: kind, provider: selection.provider, model: selection.model, result}`。`provider` 是路由 id 字符串。纯函数，不写盘。

- [ ] **Step 1: 写失败测试**

```js
// dsh-plugin/test/analysis.test.mjs（关键断言）
test('meeting and idea results validate strictly by template', () => {
  assert.doesNotThrow(() => validateAnalysisResult('meeting', meetingResult(), 299000));
  assert.doesNotThrow(() => validateAnalysisResult('idea', ideaResult(), 299000));
  const bad = meetingResult(); bad.actionItems[0].atMs = 300001;
  assert.throws(() => validateAnalysisResult('meeting', bad, 299000), (e) => e.code === 'analysis_invalid');
  const x = meetingResult(); delete x.summary;
  assert.throws(() => validateAnalysisResult('meeting', x, 299000));
  assert.throws(() => validateAnalysisResult('meeting', meetingResult(), null));
  assert.doesNotThrow(() => validateAnalysisResult('meeting', { ...meetingResult(), chapters: [] }, null));
  assert.throws(() => validateAnalysisResult('idea', meetingResult(), 299000));
});
test('fake llm stream: text-delta only; finish error -> analysis_failed; fenced JSON allowed', async () => {
  const ok = fakeLlm([{type:'text-delta', text:'{"a":'}, {type:'reasoning-delta', text:'x'},
    {type:'text-delta', text:'1}'}, {type:'finish', reason:{kind:'stop'}}]);
  assert.deepEqual(await callLlmJson({llm: ok, selection:{provider:'p',model:'m'}, prompt:{system:'s',user:'u'}, signal}), {a:1});
  assert.equal(ok.requests[0].messages[0].content[0].type, 'text');
  assert.equal(ok.requests[0].provider, 'p');
  const failed = fakeLlm([{type:'finish', reason:{kind:'error', failure:{code:'QUOTA', message:'quota'}}}]);
  await assert.rejects(callLlmJson({llm: failed, selection:{provider:'p',model:'m'}, prompt:{system:'s',user:'u'}, signal}), (e) => e.code === 'analysis_failed');
});
test('prompt carries markers/user text, chosen-template fields only; missing selection is needs_setup', async () => {
  const prompt = buildAnalysisPrompt({ kind:'idea', library, manifest, transcript });
  assert.match(prompt.user, /先算成本/); assert.match(prompt.user, /quotes/);
  assert.doesNotMatch(prompt.user, /actionItems/);
  await assert.rejects(analyzeRecord({llm:null, selection:null, kind:'idea', library, manifest, transcript, signal}), (e) => e.code === 'model_unavailable');
});
```

- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/analysis.test.mjs`；Expected: FAIL。
- [ ] **Step 3: 实现 `lib/analysis.js`** — 按接口，严格白名单（多一个键也 analysis_invalid）；不 import `@deepseek-ai/*`；callLlmJson 要处理缺失 finish 的流结束；analyzeRecord 不写文件、不写日志正文。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): validate meeting and idea analysis templates"`

---


### Task 5: RecordStore（锁 / epoch / revision）+ ProcessingQueue + 启动恢复与监听

**Files:** 新建 `dsh-plugin/lib/store.js`, `dsh-plugin/lib/queue.js`, `dsh-plugin/lib/service.js`; 测试 `dsh-plugin/test/store.test.mjs`, `dsh-plugin/test/queue.test.mjs`, `dsh-plugin/test/service.test.mjs`; 扩展 test/helpers/fixtures.mjs。

**Interfaces: lib/store.js**
- `export class RecordStore`，`new RecordStore(vaultPath, {now = () => new Date()} = {})`。
- `async listIds()` → 有 library.json 的有效 id 升序；`async read(id)` → `Library|null`；`async list()` → createdAt 降序；`epoch(id)`（进程内，初始 0）。
- `async update(id, mutate, {epoch} = {})` → 按 id 串行（Map<id,Promise> 链）；epoch 已变 → null；读入 → structuredClone 给 mutate → 成功后 assertLibrary、`updatedAt = now().toISOString()`、writeJsonAtomic → 返回新 doc；mutate 返回 false 表示取消。**所有 library.json 写只能经这里**。
- `nextRevision(id, 'transcript'|'analysis')` → 扫 derived 同前缀最大 n+1（没有则 1）。`writeDerived(id, kind, doc)` → 校验后原子写 `derived/transcript-<n>.json` / `analysis-<n>.json`（不覆盖已有）。`readTranscript/readAnalysis` → doc|null。`detail(id)` → `{library, manifest, transcript, analysis, revisions:{transcript:number[], analysis:number[]}} | null`（manifest 来自 source；text 的 transcript 为 null）。`allDetails()` → 全部。
- `async delete(id)` → id 锁内：epochs[id] += 1 → `rename(library/<id>, .trash/<id>)`（重名加 `-<ms>`）→ true；不存在 false。**已捕获旧 epoch 的 update 永远返回 null**。不得在删除后 mkdir 重建该目录。

**Interfaces: lib/queue.js**
- `export class ProcessingQueue` 构造 `{store, vaultPath, speechToText = () => undefined, llm = () => undefined, agentDefaultModel = () => undefined, now, readSettings = () => readSettings(vaultPath), onChanged = async () => {}, logger, retryDelayMs = 0, sleep}`。依赖全是函数。
- 方法：`start()`, `stop()`, `kick()`, `requestTranscribe(id)`, `requestAnalyze(id)`, `cancel(id): Promise<void>`, `idle(): Promise<void>`。**单 worker FIFO，并发 1**；待办集合去重。
  - `kick()`：读 settings；每个 library：queued 且 audio 且 true current.transcript===null → 入列转写；queued 的 text（或已有 transcript）→ 置 transcribed；transcribed 且 `autoAnalyze===true && analysisConsentAt!==null` → 入列分析。不得重复入列同 id 同类型。
  - `requestTranscribe(id)`：置 queued（error null）并入列；`requestAnalyze(id)`：入列分析（实际开始才置 analyzing），已有 ready 也允许（新 revision，旧 current 保持到成功）。
  - `cancel(id)`：从队移除 + AbortController.abort() + 等 Promise 结束。abort 不写 failed、不写 terminal。
- **每个任务在开始时捕获 epoch；所有 store.update 传 {epoch}；返回 null 就停。**
- 转写任务：update `{state:'transcribing',error:null}` → `transcribeManifest(... mode: settings.speechProvider)` → rev=nextRevision → 构造 `{schemaVersion:1,id,revision:rev,createdAt:now,provider,durationMs:manifest.audio.totalDurationMs,segments}` → writeDerived('transcript',doc) → update `current.transcript=rev, processing:{state:'transcribed',error:null}` → onChanged(id) → kick()。SetupRequiredError → `{state:'needs_setup',error:{step:'transcribe',code,message}}`；其他 → failed（`code=err.code||'speech_failed'`，step transcribe）。abort → 不写 terminal。
- 分析任务：update `{state:'analyzing',error:null}` → 用 store.detail 与 library.kind 调 analyzeRecord（`selection=readModelSelection(agentDefaultModel())`）→ rev → `writeDerived('analysis', {schemaVersion:1,id,revision:rev,template:kind,createdAt:now,provider,model,result})` → 一次 update：
  - `processing:{state:'ready',error:null}`, `current.analysis=rev`；
  - titleEdited===false 且 titleSuggestion.trim() 非空 → title=titleSuggestion.trim()；
  - tags：previous 是旧 current.analysis 的 result（没有则 null）；previous===null 时若 library.tags.length===0 设为新 tags；否则仅当 library.tags 与 previous.result.tags 逐项相等时替换；否则保留；
  - 失败：SetupRequiredError → needs_setup；校验 → failed step analyze code analysis_invalid；其他 → analysis_failed。旧 current 不动。
  - onChanged 抛错 → 保留 current，记 `{state:'failed',error:{step:'index',code:'index_failed',message}}`。
- start()：store.list() 中 transcribing→queued、analyzing→transcribed（清 error）→ kick()。stop()：abort 活动任务并等结束。idle()：无待办且无活动时 resolve。

**Interfaces: lib/service.js（本 Task 最小版本）**
- `export class ShengjiService`，构造 `{vaultPath = defaultVaultPath(), now, speechToText = () => undefined, llm = () => undefined, agentDefaultModel = () => undefined, logger, watch = true, debounceMs = 200, reconcileIntervalMs = 30000, onChanged}`。建 `this.store = new RecordStore(...)`, `this.queue = new ProcessingQueue(...)`。
- `async start()`：inspectVault；不存在 → 记 `this.vaultIssue='vault_missing'` 并返回（不抛、不建）；存在 → ensureDshLayout → reconcileVault → queue.start() → queue.kick() → 若 watch：`fs.watch(vault/inbox,{persistent:false})` + setTimeout 去抖 → 再 reconcile；setInterval(reconcileIntervalMs).unref()。reconcile single-flight。`stop()`：clear timers、watcher.close、queue.stop。`reconcileNow()` → report。settings 不缓存，每次 readSettings(vaultPath)。

- [ ] **Step 1: 写失败测试（必须钉 Review Focus 3、4）**

```js
// dsh-plugin/test/queue.test.mjs
test('audio: transcribe revision 1; auto analysis only with consent and autoAnalyze', async () => {
  const h = await queueHarness(t);
  await h.queue.kick(); await h.queue.idle();
  let lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'transcribed'); assert.equal(lib.current.transcript, 1);
  assert.equal(lib.current.analysis, null);
  await writeSettings(h.vault, { ...DEFAULT_SETTINGS, autoAnalyze:true, analysisConsentAt:new Date().toISOString() });
  await h.queue.kick(); await h.queue.idle();
  lib = await h.store.read(h.id);
  assert.equal(lib.processing.state, 'ready'); assert.equal(lib.current.analysis, 1);
  assert.equal(lib.title, '定价会');
});
test('reanalysis preserves manual title and manual tags', async () => {
  // 先跑成 ready；updateMeta 改 title + tags；requestAnalyze 成功 → title 不变、tags 不变、current.analysis=2
});
test('delete during analysis leaves no resurrection', async () => {
  const pending = deferred(); const fakeLlm = hangingLlm(pending.promise);
  const run = h.queue.requestAnalyze(h.id);
  await waitState(h, 'analyzing');
  await h.queue.cancel(h.id); await h.store.delete(h.id);
  pending.resolve(meetingResult()); await run;
  await assert.rejects(access(h.vault + '/library/' + h.id));
  assert.equal(await h.store.read(h.id), null);
  assert.equal(h.changedIds.includes(h.id), false);
});
test('start recovers interrupted transcribing->queued and analyzing->transcribed', async () => {
  // seed library; queue.start() → transcript 1
});
```

```js
// dsh-plugin/test/store.test.mjs
test('updates on one id serialize; epoch guards late writes; delete moves to .trash', async () => {
  await Promise.all([store.update(id, async (d) => { await tick(); d.tags.push('A'); return d; }),
                     store.update(id, (d) => { d.tags.push('B'); return d; })]);
  assert.deepEqual((await store.read(id)).tags, ['A', 'B']);
  const e = store.epoch(id);
  assert.equal(await store.delete(id), true);
  assert.equal(await store.update(id, (d) => d, { epoch: e }), null);
  assert.equal(existsSync(path.join(vault, 'library', id)), false);
  assert.equal(existsSync(path.join(vault, '.trash', id)), true);
});
```

```js
// dsh-plugin/test/service.test.mjs
test('start reconciles existing inbox and watcher accepts a later inbox atomically', async (t) => {
  const s = new ShengjiService({ vaultPath, watch:true, debounceMs:20, speechToText:() => fakeSpeech() });
  await s.start(); assert.ok(await s.store.read(id));
  await seedInboxAnother(t);
  await waitUntil(async () => (await s.store.list()).length === 2, 2000);
  await s.stop();
});
```

- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/store.test.mjs dsh-plugin/test/queue.test.mjs dsh-plugin/test/service.test.mjs`；Expected: FAIL。
- [ ] **Step 3: 实现 lib/store.js、lib/queue.js、lib/service.js** — 按上面接口/状态机。必要点：store.update 不能在锁外读旧值；delete 先在 id 锁里 bump epoch 再 rename；queue 的 onChanged 在状态写成功后统一调用；异常只记录 `{id, step, code}`；service.start 不得对调用者抛 vault_missing。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): add record store and processing queue"`

---


### Task 6: 可重建的 SQLite 搜索索引 + 列表查询

**Files:** 新建 `dsh-plugin/lib/search.js`, `dsh-plugin/test/search.test.mjs`, `dsh-plugin/test/service-search.test.mjs`; 修改 `dsh-plugin/lib/service.js`。

**Interfaces: lib/search.js**
- `export class SearchIndex`，`new SearchIndex(vaultPath)`，索引文件固定 `index/shengji.sqlite`（SQLite 打不开/缺表时由 rebuild 重建）；`open()`, `close()`。
- 表：`notes(id TEXT PRIMARY KEY, title, kind, input_type, state, created_at, created_ms INTEGER, duration_ms INTEGER NULL, tags_json, error_json, summary_text, search_text)`；`note_tags(note_id, tag)`；`documents(note_id, seq INTEGER, field TEXT, start_ms INTEGER NULL, end_ms INTEGER NULL, text TEXT, text_norm TEXT)`。主键 `(note_id, seq)`。不使用 FTS 默认分词器，也不使用任何正则；查询全部 prepared 「instr」。
- `buildDocuments(detail)` → 每记录一个 meta doc（title + tags + userText + 当前 analysis 的扁平文本，`field:'meta'`, 时间为 null；summary_text 取 analysis 的 summary/gist 或 userText 前 120 字）+ 每个 transcript segment 一个 doc（field 为 'transcript'，带 segment.startMs/endMs）。`search_text` 为所有 doc.text 及 title 的 `normalizeSearch(s) = s.normalize('NFKC').toLowerCase()` 拼接。
- `rebuild(details)`, `upsert(detail)`, `remove(id)`。rebuild 用事务：先 DELETE 全表再插全部。索引每次可由 `library/ + derived/` 现有文件完整重建。
- `query({query='', kind=null, inputType=null, states=null, tag=null, fromMs=null, toMs=null, limit=20, offset=0})` → `{total, items}`；item 为 `{id,title,kind,inputType,createdAt,durationMs,state,error,tags,snippet:{text,startMs,endMs}|null}`。算法：
  - `query.trim().normalize('NFKC').toLowerCase().split(/\s+/)` 去重、每词截 64 字、最多 8 词；每个词都要 `instr(notes.search_text, ?) > 0`（多词 AND）；空 query 不限制。过滤 kind/inputType/state IN/tag EXISTS/created_ms 范围；排序 `created_ms DESC, id DESC`；total 为过滤后的全部行数。
  - snippet：查询词非空时，在该 note 的 documents 中优先选包含全部词的 doc（同分优先 transcript），否则选含任一词的 doc；从首个命中词位置截 \(\pm\)30/50 字，总长 ≤200，前后加省略号；transcript doc 带 startMs/endMs，meta 的为 null。空 query 时 snippet = summary_text（startMs/endMs null），无摘要为 null。**所有证据：Task 6 测试同时断言中文单字/双字、英文大小写、含 `a+b` 的字面查询、多词 AND、日期边界（fromMs/toMs 闭区间）、tag 过滤、limit/offset、snippet 长度与时间。**
- service 增加：`async list(params)` → 调 index.query；`status` 所需的 state 分组常量 `STATUS_GROUPS = {todo:['queued','transcribed'], working:['transcribing','analyzing'], ready:['ready'], attention:['needs_setup','failed']}` 导出于 search.js；`async rebuildIndex()` → 由 store.allDetails() → index.rebuild → 对 `processing.error.step==='index'` 的记录按 current 恢复状态（analysis→ready；transcript 或 text→transcribed；否则 queued）→ queue.kick()，返回 `{count}`。
- service 改动：start() 后创建 SearchIndex 并 `rebuild(await store.allDetails())`；如失败记入 `this.indexIssue` 但 start 不抛。给 queue 的 onChanged 注入 `refreshIndex(id)`：detail → index.upsert；若抛错 → `store.update` 记 failed/index_failed（保留 current）并把 issue 记上；删除后 index.remove。watch/reconcile 后 refresh 也可全量 rebuild（便宜、可靠）。
- HTTP/UI 列表参数（由 service.list 接受）：`{q, kind, type, status, tag, fromMs, toMs, limit, offset}`；type 为 `'audio'|'text'`，status 为 `'all'|'todo'|'working'|'ready'|'attention'`；limit 夹到 1..200 默认 50；offset ≥0。返回 `{total, items}`。q 为空也走 index 以便带 snippet。

- [ ] **Step 1: 写失败测试（必须钉 Review Focus 5）**

```js
// dsh-plugin/test/search.test.mjs
test('query uses literal substring (CJK char, case-insensitive English, a+b) and ANDs terms', () => {
  // seed 3 details：转录段 "我们讨论 a+b 和 pricing 方案"，另一条 idea "预算"
  assert.equal(index.query({query:'价'}).items[0].id, id1);
  assert.equal(index.query({query:'PRICING'}).items.length, 1);
  assert.equal(index.query({query:'a+b'}).items.length, 1);       // 不是正则
  assert.equal(index.query({query:'pricing 方案'}).items.length, 1);
  assert.equal(index.query({query:'价 不存在的词'}).total, 0);
  const hit = index.query({query:'定价'}).items[0];
  assert.ok(hit.snippet.text.includes('定价')); assert.ok(hit.snippet.text.length <= 200);
  const t = index.query({query:'a+b'}).items[0].snippet;
  assert.ok(Number.isInteger(t.startMs) && t.endMs > t.startMs);  // transcript 命中带时间段
});
test('filters kind/tag/date boundary and limit/offset; rebuild after deleting the db returns same hits', async () => {
  const day = '2026-12-15';
  const from = new Date(2026, 11, 15, 0, 0, 0).getTime();
  const to = new Date(2026, 11, 15, 23, 59, 59, 999).getTime();
  assert.equal(index.query({fromMs: from, toMs: to}).total, expectedToday);
  assert.equal(index.query({kind:'idea', tag:'预算'}).total, 1);
  assert.equal(index.query({query:'', limit:1, offset:1}).items.length, 1);
  await rm(dbPath); await service.rebuildIndex();
  assert.equal(index.query({query:'定价'}).total, 1);
});
test('index failure keeps current results and rebuild restores state', async () => {
  // fake index.upsert 抛错 → library.processing.state==='failed', error.step==='index',
  // current.analysis 仍为原 revision；rebuildIndex 后恢复 ready。
});
```

- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/search.test.mjs dsh-plugin/test/service-search.test.mjs`；Expected: FAIL。
- [ ] **Step 3: 实现 lib/search.js，并修改 lib/service.js 接索引** — 用 `import { DatabaseSync } from 'node:sqlite'`；参数绑定用 `?`；查询前 `normalize`；处理来自 HTTP 的 limit/offset 边界。日期换算在 HTTP 层（Task 7）做，本层只收 fromMs/toMs。索引文件可删除后由 start 或 rebuildIndex 重建。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS；另跑前 5 个 Task 的测试。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): add rebuildable SQLite search index"`

---

### Task 7: Host HTTP 路由、业务操作与两个只读 agent 工具

**Files:** 新建 `dsh-plugin/lib/http.js`, `dsh-plugin/lib/tools.js`; 修改 `dsh-plugin/lib/service.js`, `dsh-plugin/index.js`; 测试 `dsh-plugin/test/http.test.mjs`, `dsh-plugin/test/tools.test.mjs`, `dsh-plugin/test/plugin.test.mjs`。

**Route contract:** `ctx.connection.fetch.register({path:'/api/shengji', methods:['GET','POST'], requestBody:'buffered', fetch: createHttpHandler(service)})`；Client 用相对 URL `api/shengji?action=…`。所有 JSON 响应 `{ok:true,...}` 或 `{ok:false,error:{code,message}}`（带 HTTP 状态）；未知 action→400 `unknown_action`，方法错→405，内部错误→500 且不把 transcript 放 message。

**GET（query string）：**
- `action=status` → `{vault:{path,exists,writable,bytes,fileCount}, settings, speech:{selected, ready, provider, providers:[{id,name,location,phase}]}, model:{provider,model}|null, counts:{total,todo,working,ready,attention}, issues}`。speech 用 `speechToText.snapshot()` + pickSpeechProvider；model 用 readModelSelection；vault 用 inspectVault + diskUsageBytes；issues 最多 20 条（reconcile 的 issues + vaultIssue + indexIssue）。vault 缺失时 status 仍 200 且 exists:false。
- `action=list&q=&kind=&type=&status=&tag=&from=&to=&limit=&offset=` → `{total,items}`；from/to 为 ISO 或 `YYYY-MM-DD`：date-only 按 Host 本地日界，from 含当日 00:00:00.000，to 含当日的 23:59:59.999。
- `action=detail&id=` → `{detail:{library,manifest,transcript,analysis,revisions}}`；不存在 404 `not_found`。
- `action=audioChunk&id=&index=` → 200 二进制 WAV（`Content-Type: audio/wav`, `Cache-Control: no-store`），只读 manifest.audio.chunks 里列出的那个文件（index 必须匹配现有 chunk.index，不得拼任意路径）。没有音频 404。
**POST（JSON body）：**
- `createTextNote {text}` → `{id}`；校验后 createTextNote + reconcileNow + queue.kick（等返回时记录可在 library 里查到）。
- `updateMeta {id, title?, tags?, userText?}` → `{detail}`；只允许这三字段。title trim 1–120 且设 `titleEdited:true`；tags 字符串数组去重 ≤20、每项非空 ≤40；userText 字符串 ≤100000。不重新转写、不自动分析；只 reindex。
- `setKind {id, kind, consent?}` → `{queued}`；kind 必须 meeting|idea；改 kind 后若已有 transcript（或 text）则触发分析：若 `analysisConsentAt===null` 需 consent:true 否 409 `consent_required`，并写 analysisConsentAt=now（与 updateSettings 相同的 consent 规则）。
- `analyze {id, consent?}` → `{queued:true}`；若 consentAt null 需 consent:true→写 now；audio 无 transcript → 409 `transcript_missing`；入 queue 分析。
- `retranscribe {id}` → `{queued:true}`；入 queue.requestTranscribe；不会自动改 speechProvider。
- `delete {id, confirm:true}` → `{ok:true}`；无 confirm→400。先 `queue.cancel(id)`，再 store.delete（epoch 提升、移 .trash），再 index.remove。之后 detail=404、list 无此 id。
- `updateSettings {speechProvider?, autoAnalyze?, analysisConsent?}` → `{settings}`；只接受这些键。speechProvider 仅 local|cloud。若 autoAnalyze===true 且 analysisConsentAt===null，必须 `analysisConsent===true`，写 analysisConsentAt=now；否则 409 `consent_required`。保存后 `queue.kick()`（新开启自动整理会开始扫 transcribed）。云端选择由 UI 的确认框决定，不额外改契约字段。
- `rebuildIndex {}` → `{count}`。
**service 要补的方法**（供 HTTP 与 tools）：`status()`, `list(params)`, `detail(id)`, `updateMeta(id,patch)`, `setKind(id,kind,{consent})`, `requestAnalyze(id,{consent})`, `requestRetranscribe(id)`, `deleteRecord(id,{confirm})`, `updateSettings(patch)`, `rebuildIndex()`, `audioChunk(id,index)`（用 recordPaths + manifest 的 chunk.file 读 Buffer）。校验错误用 `ShengjiError(code, message, status)` 抛，HTTP 统一转 JSON。所有 service 方法先 await `start()` 的 ready 承诺（避免页面比服务先到）。

**tools.js（只读，名称固定）**
- `createVoiceTools(service)` → `{voice_notes_search, voice_notes_read}` 两个 tool definition；`registerVoiceTools(ctx, service)` 用 `optional(ctx,'tools')`，在 `ctx.effect(() => tools.register(def), ... )` 里注册，两工具。definition 形状照 `dsh-usage-stats/lib/index.js` 的 `tools.register({name, description, parameters, output:{schema, render}, execute})`。
- `voice_notes_search` 参数 schema：`{query?:string, kind?:'meeting'|'idea', tag?:string, from?:string, to?:string, limit?:integer}`，additionalProperties:false。manual 校验：limit 1..25 默认 10；query ≤200；from/to 同日界规则（与 HTTP 一样，可共用解析 helper）；非法参数抛带清楚消息的 Error。结果形如 `{query,total,returned,results:[{id,title,kind,inputType,createdAt,durationMs,state,tags,snippet:{text,startMs,endMs}}],omitted}`；最多 25 条、每条 snippet ≤200 字。render 文本每行带 ID、标题、时间、状态，逐字稿命中附 `[mm:ss–mm:ss]`；空结果明确说无结果。
- `voice_notes_read` 参数：`{id (required, record id), part?: 'overview'|'analysis'|'transcript'|'text', offset?: integer>=0, limit?: integer}`，additionalProperties:false。
  - `overview`（默认）：`{id,title,kind,inputType,createdAt,updatedAt,durationMs,state,error,tags,markers(≤50),hasTranscript,hasAnalysis,totalSegments}`。
  - `analysis`：当前 analysis 的 `{template,revision,createdAt,provider,model,result}`；无结果抛 `no_analysis`。
  - `transcript`：`offset` 是 segment 下标（默认 0），`limit` 默认 12、最大 30；返回 `{segments:[{index,startMs,endMs,text}], offset, totalSegments, nextOffset, range:{startMs,endMs}|null}`；超出范围 offset 抛 invalid。总文本字符预算 6000：下一个 segment 会超预算就停（至少返回一个）；单段 >6000 字时截断并写 `truncated:true`；`nextOffset` 为 null 表示已到末尾。**必须覆盖：第 1 页 + 下一页拼起来正好是全部 segments 不重不漏，输出 JSON 长度 ≤ 16000。**
  - `text`：`library.userText` 的字符分页：offset 默认 0，limit 默认 4000 最大 4000，返回 `{text, offset, nextOffset}`；nextOffset null 到末尾（对 text note 就是原文分页；audio 的 userText 也可读）。
  - 无此 id 抛 `not_found`；audio 的 transcript 为 null 时抛 `no_transcript`。render 输出逐字稿行用 `[mm:ss–mm:ss] text`，并带记录 ID 与标题，方便引用。
- `tools.register` 的 output.schema 用 `{type:'object', additionalProperties:true}`，render 只返回 `[{type:'text',text}]`。
**index.js（真实 apply）**
- `export const inject = ['connection']`（已核实 usage-stats 写法）。`export function apply(ctx)` 创建 `new ShengjiService({vaultPath: defaultVaultPath(), speechToText: () => optional(ctx,'speechToText'), llm: () => optional(ctx,'llm'), agentDefaultModel: () => optional(ctx,'agentDefaultModel'), logger: ctx.logger, ...})`；`ctx.effect(() => { service.start().catch(...); return () => { void service.stop(); }; }, 'shengji: service')`；注册 fetch route（同上）；`registerVoiceTools(ctx, service)`。导出 `createShengjiPlugin({ctx, vaultPath, ...})` 给测试，返回 `{service, handler, stop}`；apply 内部复用它。服务启动前 handler 要 await ready。
- 注意：`ctx.effect` 可接受返回的值作为 disposer（照 usage-stats）；`ctx.connection.fetch.register` 只注册一次，path 固定。若 connection 是必需服务而缺失，插件不激活；这是已声明的 inject。

- [ ] **Step 1: 写失败测试**
  - `http.test.mjs` 用真实 service + 临时 vault 或 fake service：未知 action 400；detail 404；POST createTextNote→list 能见→q 命中；updateMeta 后 q 命中新备注并能从 index 查到；updateSettings autoAnalyze:true 无 consent →409 且未写 settings；带 consent→写 analysisConsentAt；delete 需 confirm:true，完成后 detail=404、list 总数目减 1；audioChunk 返回 44 字节 RIFF 头且 Content-Type audio/wav。
  - `tools.test.mjs`：调用两个 definition.execute；断言 search 的 limit 默认/上限、invalid limit 抛错、snippet 有 startMs；read 的 transcript 分页拼接全等（不重不漏）、每页 JSON 长度 ≤16000、nextOffset=null 最后页、overview 有 title、analysis 无结果抛 no_analysis、text 分页。注册 fake ctx（get('tools') 返回 `{register}`）恰好注册两个名字。
  - `plugin.test.mjs`：在同进程用 fake ctx + 假 connection（fetch.register 收集参数）调用 apply，断言 path `/api/shengji`、methods 数组含 GET/POST、两份工具注册；临时 HOME 下创建 vault 后 handler 的 `status` 有 `{vault.exists:true}`。
- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/http.test.mjs dsh-plugin/test/tools.test.mjs dsh-plugin/test/plugin.test.mjs`；Expected: FAIL。
- [ ] **Step 3: 实现 lib/http.js、lib/tools.js、补 service 方法、接 index.js**
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS；再跑全量测试。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): expose library route and read-only tools"`

---


### Task 8: Client shell、录音库列表/搜索/筛选、新建文字便签、设置引导

**Files:** Modify `dsh-plugin/lib/client.js`（替换 stub）; 新建 `dsh-plugin/test/client.test.mjs`（复用 dsh-usage-stats/test/client.test.mjs 的 vm + stateful fake React + fake ctx 方法：fake window.__ModuleLoader__, fake React, document.baseURI, fetch stub）。确认 package.json 有 `dsh.client` 字段（见 Task 1）。

**Client module shape（必须照当前 usage-stats 的 loader 契约）**
- `window.__ModuleLoader__.load({ id: 'shengji-dsh', factory(require) { const React = require('react'); … return { inject: ['slots','locale'], apply(ctx) { … }, __test: pureHelpers }; } })`。工厂无副作用；注册必须在 apply 内，清理用 ctx.effect。
- 常量 `NS='shengji-dsh'`，`PANEL_ID='shengji'`。`ctx.effect(() => ctx.locale.register(NS, DICT), 'shengji: dictionaries')`；`const t = ctx.locale.bind(NS)`。`ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name:'sidebar.panellist', id:'shengji', order:30, label:()=>t('panel'), locale:NS}, ShengjiIcon))`；`ctx.slots.inject('main', () => ctx.slots.register({name:'main', key:'shengji', locale:NS}, (props)=>h(ShengjiRoot,{t: props?.t ?? t, localeId: activeLocale})))`。在 main 外绑一个 class ErrorBoundary（componentDidCatch 后显示 t('crash')），避免 slot 崩溃。
- DICT 必须 zh 与 en 同 key、不得写空字符串；所有可见文案只来自 DICT。测试遍历所有渲染出的 key 并断言双语存在。占位符格式照 locale 服务用法（t(key, vars)）。
- 使用内联 style 对象，颜色值只能出 `var(--dsw-alias-*)`（用 TOKEN(name) helper）。用 token：bg-base/bg-layer-1/bg-layer-2, label-primary/label-secondary, border-l1/l2, brand-primary, state-error-primary, state-warn-primary, state-success-primary。禁止 hex/rgb 颜色。
- `__test` 暴露给 node 测试的纯 helper：`formatClock(ms)`（0→00:00, 65000→01:05, 3661000→01:01:01）、`formatBytes(n)`、`statusGroup(state)`（todo/working/ready/attention 映射）、`stateLabelKey(state)`、`buildListQuery(state)`（把 q/kind/type/status 编为 query string，空字段省略）、`listDate(iso, localeId)`、`segmentAt(segments, ms)`。

**UI（Task 8 范围，都从 main slot 进入）**
- ShengjiRoot 有 view 状态 'list'|'detail'|'settings'（detail 可以先放最小占位，Task 9 完成）和 selectedId。挂载时 GET status → list?limit=100；loading/error 有可见反馈；错误来自 response error.message，按钮重试。
- 列表 header：标题「录音库」、刷新按钮、「新建文字便签」按钮、「设置」按钮。搜索框（debounce 250ms 调 list?q=…）、类型筛选 select（全部/会议/灵感/纯文字 → 会议 kind=meeting、灵感 kind=idea、纯文字 type=text）、状态筛选 select（全部/待处理/整理中/已整理/需要处理 → all/todo/working/ready/attention）。每行显示 title、类型、本地日期时间、formatClock(durationMs)（无音频不显示时长）、状态 badge、snippet.text 摘要/匹配片段（若有）。点击行 → selectedId + view detail。空列表显示空态文字；有 item state ∈ queued/transcribing/analyzing 时页面可见时每 2500ms 自动 list（清理 timer）。
- 新建文字便签：按钮打开 role=dialog aria-modal=true 的模态；textarea 必填（空白禁用提交）；Escape/取消关闭；提交 POST createTextNote {text}；成功后关闭、刷新 list、显示成功反馈；失败把 error.message 显示在 modal 内。
- 设置/首次使用引导（view=settings，也用于空库入口）：读 GET status；显示 vault.path 只读（<code>）、exists/writable 状态、diskUsageBytes、issues；缺失时明确显示“未找到录音库，请先启动声记录音机创建…”并给「重新检查」。**不能显示可编辑路径**。
  - 语音识别：展示 settings.speechProvider（本机/云端 radio）与 speech.providers 的 id/location/preparation.phase；选云端时先弹确认框（说明音频会发到 DeepSeek 语音识别服务；只有确认后 POST updateSettings {speechProvider:'cloud'}）；选本机直接 POST。本地 unavailable 时显示“本机识别未准备好”，说明不会自动改用云端；显示准备指引文案。
  - 自动整理：checkbox（role=switch, aria-checked）对应 settings.autoAnalyze；开启且 analysisConsentAt===null 时必须先弹确认框（逐字稿/文字会发送给当前 DSH 模型，不会发送原始音频，除用户已选云端识别），确认后 POST updateSettings {autoAnalyze:true, analysisConsent:true}；否则 {autoAnalyze:true}；关闭 {autoAnalyze:false}。显示当前模型 provider/model 或“未配置模型”。
  - 「重建索引」按钮 → POST rebuildIndex 并显示 count。显示状态说明与帮助文案。
  - 首次使用：counts.total===0 时列表上方显示引导卡（不阻断）；needs_setup 的条目在列表行有「需要处理」入口和错误文本（详情在 Task 9 完成）。
- 所有 fetch 都走 helper apiGet(action, params) / apiPost(action, body)，URL 必须相对 `api/shengji?action=…`（沿用 usage-stats）；解析 JSON 后若 !response.ok 或 payload.ok!==true 抛 Error(payload.error.message)。不读 cookie，不自己加认证头。

- [ ] **Step 1: 写失败测试（vm harness + fake React）**
  - 断言 apply 注册恰好 2 次 slot injection（sidebar.panellist → id 'shengji', order 30, label()=='录音库'；main → key 'shengji', locale 'shengji-dsh'），并注册 locale 字典（zh/en 同 key 集，无缺 key）。
  - 断言 boot：第一次 fetch 是 `api/shengji?action=status`，随后 list；渲染出「录音库」「新建文字便签」「设置」及 fixture item 的标题/状态/时长；无列表时出现空态。切换筛选后 fetch URL 含 kind=meeting / type=text / status=attention。
  - 断言打开新建文字便签 modal（role=dialog）后 textarea 输入并提交 → fetch POST URL 是 `api/shengji?action=createTextNote`，body 是 {text:'…'}。
  - 断言设置页显示只读 vault path 与磁盘占用；切换自动整理先出现确认文案；确认后 POST body 含 {autoAnalyze:true, analysisConsent:true}；切换 cloud 有确认；本地未就绪文案出现。样式扫描：所有颜色值匹配 /^var\(--dsw-alias-[a-z0-9-]+\)$/（不能有 hex/rgb）。所有渲染出的 t(key) 在 zh 和 en 都非空。
  - helper 断言：formatClock(65000)==='01:05'; formatClock(3661000)==='01:01:01'; statusGroup('transcribed')==='todo'; buildListQuery({q:' 定价 ',kind:'meeting'}) 与预期 query string 等。
- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/client.test.mjs`；Expected: FAIL（stub 不注册 slots）。
- [ ] **Step 3: 实现 lib/client.js 的 loader/字典/slots/列表/设置部分** — 照上面。用 fake React 测试要容忍 hook 多次 render；fetch 可在 vm sandbox 注入。
- [ ] **Step 4: 运行并通过** — 同 Step 2；Expected: PASS；`node --check dsh-plugin/lib/client.js` 也过。
- [ ] **Step 5: Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): add library list and settings UI"`

---

### Task 9: 详情/编辑/播放/逐字稿同步/操作，以及安装启用与真实验证

**Files:** Modify `dsh-plugin/lib/client.js`; 新建 `dsh-plugin/test/client-detail.test.mjs`, `dsh-plugin/scripts/seed-manual-fixture.mjs`; 修改 `dsh-plugin/docs/DETAIL.md`（把最终行为写准确）。

**详情数据契约（GET detail）：** 返回 `{library, manifest, transcript, analysis, revisions}`。UI 只读；title/kind/tags/userText 来自 library；audio chunk 元数据来自 manifest.audio.chunks；当前 transcript/analysis 来自响应（null 时无此区）。detail 的 state 为 queued/transcribing/analyzing 时每 2000ms GET detail。

**详情 UI（从列表行进入，返回列表保留筛选状态）**
- 顶栏：返回按钮、标题（点击编辑：input + 保存/取消；Enter 保存，Escape 取消；POST updateMeta {id,title} 后用返回 detail）；类型 select（meeting/idea；改动先弹确认“切换类型会按新模板重新整理”，POST setKind {id,kind,consent:true}；409 consent_required 时再走 consent 确认再重试）。显示 created 日期、时长、state/error。
- 标签：chip 列表 + 删除按钮 + 输入新增；保存 POST updateMeta {id,tags:[…]}。备注/纯文字正文：textarea 预填 library.userText，保存 POST updateMeta {id,userText}，显示“已保存并更新索引”。**保存备注不调用 analyze。** text note 的 textarea 标签是「正文」，保存后仍是 library.userText。
- 会中标记：manifest.markers 列表（mm:ss + text），点击跳到对应音频位置（无音频不可点）。
- 结构化结果（按 current.analysis.template）：meeting → summary、chapters（title+startMs，可点跳转）、decisions、actionItems（task；只有非 null 的 owner/due 才显示）、openQuestions、risks、highlights（可点）、tags。idea → gist、keyPoints、nextSteps、openQuestions、quotes（可点 startMs 跳转）、tags。逐字稿用 details/summary 折叠展示 segments（mm:ss text）；点击 segment 跳到 startMs 并高亮当前（由 player 的 currentMs 决定）。重新解析期间旧 transcript/analysis 仍显示。
- 操作区：根据 state/error 显示「重试转写」「重试整理」「重建索引」「重新解析」「重新转写」「删除」及错误消息。重新解析 POST analyze {id, consent:true}（consent 缺失先确认）；重试整理同 analyze；重试转写 POST retranscribe；索引错误 POST rebuildIndex。删除必须 modal 确认（说明会删除录音、逐字稿与纪要）→ POST delete {id,confirm:true} → 回列表并刷新。转写中/分析中也允许删除（后端取消 + epoch 防写回）。显示当前 transcript.provider.id 与 location（本机/云端）。
- **音频播放（仅 manifest.audio 存在才显示；text note 不显示播放器）**
  - 分块：只通过 `api/shengji?action=audioChunk&id=<id>&index=<index>` 逐块 fetch（Uint8Array），用 AudioContext.decodeAudioData 解码。**任意时刻只保留当前与下一块**，永不请求所有 chunk 集合；页面不能直接读本地路径。
  - 播放器用 helper/类 ChunkPlayer：locateChunk(chunks, ms) → chunk+offset；start(ms) 用 AudioContext 立即排程当前块（start(ac.currentTime+0.05, offset秒)），同时预取解码下一块，并在当前块结束的绝对 AudioContext 时间排程下一块（source.start(nextStartTime)），跨块无 audible gap；之后的块用同法预取。seek(ms) 停掉已排程 source 并从 ms 重新开始；pause()/resume() 用 ac.suspend()/ac.resume()。用 requestAnimationFrame 或 50ms timer 按已排程片段的 ac 绝对时间算 globalMs 并调 onTime(globalMs)；到末尾 onEnded。unmount 时 stop + close AudioContext。
  - 控件：播放/暂停按钮、全局进度 range（0..totalDurationMs，onChange seek）、当前/总时间（formatClock）。进度基于 globalMs。点 transcript segment 或 marker 调 seek(segment.startMs) 并确保开始播放。当前高亮用 segmentAt(segments, currentMs)（最后一个 startMs ≤ ms 的 segment）。出错显示玩家错误文本，不崩溃。
  - 测试（轻量 fake React）：无 audio 的 text detail 渲染不含播放器（没有 play 按钮）；有 audio 时点播放，fake AudioContext 的已排程 source 显示第二块在块一结束时刻 start（连续无 gap），且 fetch 的 audioChunk URL 只有 index 0 与 1；点 transcript 后 seek 到目标 ms 对应 chunk/offset；segmentAt 断言边界（ms 落在间隙取上一个；空数组 null）。不依赖真实音频设备。
- **安装/启用（本 Task 的最终验收，必须执行）**
  1. 先跑全量测试；再 `node --check`。
  2. 用可用的 DSH 插件管理能力：有 plugin_manager 工具就调用 `{action:'install_bundle', target:'/Users/bytedance/Documents/deepseek-harness/default-workspace/dsh-voice-recorder/dsh-plugin'}`（绝对目录；无 install 脚本，不需要 approvedBuilds）。读返回的 application 与 warnings；若 bundle 未启用用 list_bundles 找 id 后 set_bundle {enabled:true}；若 row 被禁用用 list_plugins 找 id 后 set_plugin {enabled:true}。**不要**手改 profile。若当前执行环境没有 plugin_manager 工具，走 DSH 的 Plugins → Add plugin 选择同一绝对目录并启用名为 shengji-dsh 的 bundle；如实记录未能调用 tool 的原因。
  3. 校验 DSH 当前页面（刷新或新会话）：侧栏出现「录音库」，点开主面板没有控制台 slot crash；用 cordis_inspect（若可用）确认 sidebar.panellist 的 id=shengji 与 main 的 key=shengji；否则用页面截图/可见文本证。
  4. 若真实 Vault 不存在：运行 `node dsh-plugin/scripts/seed-manual-fixture.mjs --vault "$HOME/Library/Application Support/Shengji/Vault" --create --id-only`。该脚本只创建缺失的 Vault/必要目录、生成约 60 秒 2 块 WAV 的 inbox fixture（来自测试 helper，不覆盖任何已有 record；Vault 已存在则拒绝 --create）。若 Vault 已存在，只添加新的 inbox record，记下 id；不要动已有记录。脚本完成后打印 id。
  5. 刷新录音库：看到 fixture 记录；等/点重试直至有 transcript（若有 local provider）。打开详情 → 播放 → 跨块连续 → 点逐字稿时间 → 高亮跳到对应段；点击标记。若有模型可用，点「重新解析」并确认 consent → 等 ready → 看到结构化结果；无模型时确认出现「需要设置」提示（不编造结果）。编辑标题/标签/备注并刷新：保留；新建文字便签：立即出现在列表并可搜到；搜索 fixture 的中文词和英文词有结果（已转写时）。删除 fixture：确认后消失，library/<id> 不存在且 .trash/<id> 存在。
  6. 在 DSH 新会话用自然语言要求搜索录音库，确认工具列表出现 voice_notes_search 与 voice_notes_read，返回带记录 ID/标题/时间范围的结果（若不能直接与 agent 对话，就用测试中的 definition.execute 结果 + cordis_inspect 工具列出并记录任一种证据）。
  7. 自查一次 UX review：可让 reviewer 子代理或自己按 discoverability、主流程、反馈、视觉一致性检查；修正阻塞问题并复测。记录未做/缺工具的验证项，不要声称已验证未验证项。
- [ ] **Step 1: 写详情/播放失败测试**，按上面断言。
- [ ] **Step 2: 运行并确认失败** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/client-detail.test.mjs`。
- [ ] **Step 3: 实现详情、编辑、操作、ChunkPlayer 与安装脚本；补 docs/DETAIL.md 最终内容。**
- [ ] **Step 4: 全量测试** — `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test dsh-plugin/test/*.test.mjs`，Expected: 0 failed。
- [ ] **Step 5: 安装、启用与真实页面验证（第 1–7 条），把观察结果写进交付报告；然后 Commit** — `git add dsh-plugin && git commit -m "feat(dsh-plugin): add detail player and verify installation"`

---

## 自查与交付说明

- Self-review 逐项（写完后做并据此改）：
  1. **Spec 覆盖**：设计 §8 后处理（Task 3/4/5/6）、§5.2 UI 与 §9 存储管理（Task 2/7/8/9）、§5.2 agent 工具（Task 7）、§7.4 原子交接/恢复（Task 1/2/5）、§8.5 搜索（Task 6）、隐私/云端同意（Global constraints + Task 4/7/8）。明确「不做」的项没有 Task。
  2. **步骤扫描**：每 Step 只做一件事（写测试→跑→实现→跑→commit）；没有 TBD / 按需处理 / 适量校验。
  3. **接口一致**：全程 store.update(...,{epoch})、ProcessingQueue 的 6 个方法、ShengjiService 供 HTTP/工具的方法、SearchIndex.query 字段名（fromMs/toMs、inputType、states）和 UI 的 api/shengji?action= 拼写一致。
  4. **Review Focus**：5 条各有一个命名测试并引到所属 Task（2、3、5、5、6）。
  5. **比例**：只给签名/关键常量/断言；body 只在签名与测试不足时给出（窗口中点切法、epoch 顺序）。
- 风险（未验证）：DSH 0.3.0-rc.2 的 experimental speech API 名（实现前用 cordis_inspect 或读已安装 dsh-experimental-speech-to-text / dsh-llm 源码确认 snapshot()/resolve()/transcribe() 与 llm.stream）；connection.fetch 与 tools.register 返回 disposer 的形态按已安装 usage-stats 样例；真实页面主题与 slot 外观必须按 Task 9 实测；真实模型/本机 SenseVoice provider 可用性与真实 Vault 状态不在撰写时可验证范围。
- 共享夹具 contracts/fixtures/ 在撰写时不存在：Task 1 的本地 fixture 使用冻结契约字段；录音机计划落地后需逐字段对一遍（不阻断）。
- 本文件之外没有创建/修改任何文件，也没有 commit。