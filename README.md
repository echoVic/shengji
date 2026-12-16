<p align="center">
  <img src="docs/logo.png" width="168" alt="声记 logo">
</p>

# 声记（Shengji）

声记是一套本地优先的会议 / 灵感录音库：macOS 原生录音机负责采集并写入本地 Vault，
DeepSeek Harness（DSH）插件负责接收、转写、整理、检索与管理这些录音和文字便签。

## 结构

- `recorder/` — Go + MyGo 原生 macOS 录音机（会议录音、灵感快捷捕获、托盘、全局快捷键、回放）。
- `dsh-plugin/` — DSH 插件 `shengji-dsh`（纯 ESM、无构建步骤）：收件箱归档、处理队列、
  SQLite 搜索索引、库页面、详情播放与 agent 只读工具。
- `contracts/fixtures/` — 冻结的 v1 数据契约样例（manifest / library）。
- `docs/` — 设计、实施计划与 `docs/logo.png`（应用与 README 的声记 logo；app 图标源文件为 `recorder/resources/icon.png`）。
- `.agents/skills/shengji/` — 给其他 agent 使用的声记 skill。

## 数据流与 Vault

录音机把会话写入 Vault，结束时发布到 `inbox/<id>/`。DSH 插件启动或轮询时整理收件箱，
把记录移入 `library/<id>/`（`source/` 为不可变原始输入，`derived/` 为逐字稿与分析版本）。
索引可重建；`library.json` 只由 DSH 写入，`library/<id>/derived/analysis-<n>.json` 里的
`template` 必须与 `library.kind` 对应。队列的待处理意图存放在 DSH 自己的
`.state/queue.json`，不改动 `library.json` 的 v1 契约。

Vault 根目录（macOS，`vault.DefaultRoot()`）：

```
~/Library/Application Support/Shengji/Vault/
```

顶层目录：`sessions/`、`inbox/`、`library/`、`index/`、`.state/`、`.tmp/`、`.trash/`。
录音机自己的设置是另一份文件：`~/Library/Application Support/Shengji/Recorder/settings.json`；
DSH 设置位于 Vault 的 `.state/settings.json`（语音识别方式、autoAnalyze、分析同意时间）。

## 运行录音机（macOS 13+）

Go 工具链固定为 1.27.3（本机默认 Go 版本不能直接用，每条 Go 命令前加 `GOTOOLCHAIN=go1.27.3`）：

```bash
cd recorder
GOTOOLCHAIN=go1.27.3 go test -count=1 ./...
GOTOOLCHAIN=go1.27.3 go tool mygo dev      # 开发运行
GOTOOLCHAIN=go1.27.3 go tool mygo build    # 产物在 recorder/build/
```

发布构建使用 `recorder/mygo.json` 中配置的 Developer ID 证书与 `notarize.keychainProfile`（`clipnest-notary`）。在存有对应证书和公证凭据的本机上，`go tool mygo build` 会自动签名、公证并装订 `.app` 和 `.dmg`；没有这些凭据的机器可用 `GOTOOLCHAIN=go1.27.3 go tool mygo build -sign=- -skip-notarize` 做仅本机可用的临时签名构建。

首次录音会通过系统权限流程申请麦克风权限；未授权时按提示到「系统设置 → 隐私与安全性」开启。
录音机的麦克风、输出设备、全局快捷键与登录启动设置都在应用「设置」窗口里。

## 安装 DSH 插件

1. 在 DSH 的 **Plugins → Add plugin** 中选择本仓库的 `dsh-plugin/` 目录（绝对路径）。
2. 启用名为 `shengji-dsh` 的 bundle（若用插件管理接口，`install_bundle` 的 `target` 也指向该目录）。
3. 打开 DSH 录音库页面，或使用 `voice_notes_search` / `voice_notes_read` 工具。

插件不需要构建，不需要安装脚本，也不应手改 DSH profile。

插件测试：

```bash
cd dsh-plugin
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/*.test.mjs
```

## 已实现 / 未验证

自动化测试覆盖 Vault 契约、录音状态机、WAV 分块、收件箱幂等、队列恢复、分析校验、
搜索、HTTP 路由、插件页面状态与工具参数等。以下真机/真实环境检查仍需手动验收，
当前**未验证**：真实 TCC 麦克风授权/拒绝/重新授权、真实麦克风与外设、真实音频回放、
真实本机 SenseVoice / 云端语音识别、真实模型解析结果质量、1–2 小时长录音、
系统休眠/强杀恢复与真实 DSH 浏览器页面中的手动流程。

## Agent skill（供其他 agent 使用）

仓库内的 skill 源文件在 `.agents/skills/shengji/SKILL.md`（name: `shengji`）。它教其他 DSH agent 通过 `voice_notes_search` / `voice_notes_read` 正确检索、引用和区分录音原话与整理摘要。使用前需启用 `shengji-dsh` 插件。

让当前机器的 DSH/Codex agent 自动发现（目录链接可按实际仓库位置调整）：

```bash
ln -s "$PWD/.agents/skills/shengji" ~/.agents/skills/shengji
```

之后在新会话或下一轮模型步骤的 skill 目录里会出现 `shengji`。Claude Code 等不读取 DSH 工具的运行时可手动加载该 `SKILL.md`；若工具列表中不存在声记工具，skill 会要求 agent 如实说明不可用。
