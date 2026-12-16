# Changelog

## [0.3.0] - 2026-12-16

### Changed

- 重新设计原生录音机界面：深青色侧栏、录音库标题与搜索筛选、双栏录音详情、分组设置卡片，以及更清楚的录音状态和危险操作视觉层次。

### Added

- 原生录音库管理：按类型 / 状态筛选、搜索、重命名、在访达中显示，以及删除到 Vault `.trash`（需确认）。
- 原生删除后 DSH 会在下一次同步时重建索引，文件仍可从废纸篓恢复。

## [0.2.1] - 2026-12-16

### Changed

- 重绘菜单栏图标：空闲时显示与 App logo 一致的五道声波模板图标，录音时为红色声波。

## [0.2.0] - 2026-12-16

### Added

- Signed automatic updates from GitHub Releases. Installed builds check in the background at launch and every four hours, show release notes, verify the update with an Ed25519 key, and install it after confirmation.
- 「检查更新…」 in the 声记 app menu, the menu-bar tray, and Settings.
- New app icon.

### Fixed

- The signed, hardened-runtime app now includes the audio-input entitlement, so macOS shows the microphone permission prompt and records successfully.
