# Changelog

## [0.2.1] - 2026-12-16

### Changed

- 自动更新窗口和更新菜单中文化。
- 发布说明补充本机 GitHub CLI 的 PATH 设置。

## [0.2.0] - 2026-12-16

### Added

- Signed automatic updates from GitHub Releases. Installed builds check in the background at launch and every four hours, show release notes, verify the update with an Ed25519 key, and install it after confirmation.
- 「检查更新…」 in the 声记 app menu, the menu-bar tray, and Settings.
- New app icon.

### Fixed

- The signed, hardened-runtime app now includes the audio-input entitlement, so macOS shows the microphone permission prompt and records successfully.
