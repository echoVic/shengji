# 发布与自动更新

声记的已安装版本通过 MyGo 原生更新器从 GitHub Releases 更新。更新包使用独立的 Ed25519 密钥签名；公钥已写入 `recorder/mygo.json` 的 `updates.publicKey`。

## 更新签名密钥

- 私钥只保存在维护者本机：`~/Library/Application Support/Shengji/update-keys/mygo-update.key`（0600）。**不要提交、上传或粘贴到聊天/日志里。**
- 请把私钥另行备份到密码管理器。私钥丢失后，已经安装的应用将无法验证后续更新，只能让用户手动安装用新密钥重新签名的应用；私钥泄露则应尽快更换公钥并手动分发。
- 同目录的 `mygo-update.pub` 是公钥：`9L4j9RES7q8TuCp6XUJlkYpcWE+lErvQ267dYmtwejI=`。
- 没有私钥时 `mygo build` 仍会生成签名、公证的 DMG，但不会生成更新包和 `update-darwin-arm64.json`；`mygo build -upload` 需要私钥。

## 发布一个版本

1. 将 `recorder/mygo.json` 的 `version` 升到新版本（例如 `0.2.0`），并在根目录 `CHANGELOG.md` 为该版本写一节发布说明。
2. 提交并推送源代码。
3. 在本机 signing 证书与 notarytool profile 可用的前提下，构建并上传 draft release：

   ```bash
   cd recorder
   export PATH="/opt/homebrew/bin:$PATH"   # 本机 gh 安装在 Homebrew 前缀下
   GOTOOLCHAIN=go1.27.3 \
   MYGO_UPDATER_PRIVATE_KEY="$(cat "$HOME/Library/Application Support/Shengji/update-keys/mygo-update.key")" \
   GH_TOKEN="$(gh auth token)" \
   go tool mygo build -upload
   ```

   `mygo build -upload` 会创建 `v<version>` 的 draft release，上传 DMG、完整更新归档、可用的增量更新和 `update-darwin-arm64.json`。有旧版本归档可用时 MyGo 会自动生成增量更新。
4. 检查产物与 release，再发布（会更新 latest）：

   ```bash
   /opt/homebrew/bin/gh release view "v<version>" --json isDraft,assets
   /opt/homebrew/bin/gh release edit "v<version>" --draft=false --latest
   ```

5. 用 `codesign --verify --deep --strict`、`spctl --assess --type execute -vv` 和 `xcrun stapler validate` 验证 `.app` 与 DMG。

## 用户体验

- 应用启动约 10 秒后在后台检查，此后每 4 小时检查一次 GitHub Releases。
- 发现新版本会显示更新窗口与发布说明，可安装更新、稍后提醒或跳过该版本。安装时下载并验证签名，重启后生效。
- 更新窗口可勾选「以后自动下载并安装更新」；此后后台找到的更新会直接安装，并在下次启动时生效。
- 手动入口：`声记` 应用菜单、菜单栏托盘菜单，以及「设置 → 更新 → 检查更新…」。
- `updates.github` 指向公开仓库 `echoVic/shengji`，不需要额外 token。首次检查以 GitHub 最新正式 release 为准；草稿和预发布不会被自动选择。

## 已验收

2026-12-16：正式发布 `v0.2.0` 后，用启用了同一个更新器的 `0.1.0` 测试构建实际发现 `0.2.0`、下载更新、验证签名并安装；点击重启后，`/Applications/声记.app` 的版本变为 `0.2.0`，Developer ID 签名、公证、Gatekeeper 与 `audio-input` entitlement 检查全部通过。「设置 → 更新 → 检查更新…」的手动入口也已在真机页面确认。
