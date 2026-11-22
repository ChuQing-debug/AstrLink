# Changelog

All notable changes to this project are documented here. Versioning follows [SemVer 2.0](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Chinese version: [CHANGELOG.md](CHANGELOG.md).

## [0.3.0] - 2026-11-23

### Added

- **Friend avatar editing**: the add-friend dialog supports setting, replacing and clearing avatars in both create and edit modes
- **Top-positioned toasts**: all toasts now appear at the top of the window with a × close button
- Database schema V6: contacts gains origin / dirty reservation columns and clears legacy binding rows (additive migration; existing data unaffected)

### Changed

- **Instance entry unification**: each instance's AstrBot entry on the contacts page now shows that instance's custom nickname / avatar (falls back to "Unnamed instance" and a solid hash color block when unset), fully in sync with the chat list; edits to the instance profile follow immediately — no more a fixed second "AstrBot" identity
- Every instance is represented by exactly one entry in the friends list, opening its main conversation

## [0.2.0] - 2026-11-22

### Added

- **Parallel multi-instance connections**: connect to several AstrBot instances at once with an aggregated session list (source-instance badges + inline connection status); sessions and messages are isolated per instance
- **Instance uniqueness check**: the same host + port cannot be added twice (path differences do not affect the check); editing an instance itself is exempt
- **Per-instance identity**: custom display name / avatar per instance, applied to the session list, chat window header and message bubbles (historical messages follow immediately)
- **Optional WS URL path**: the `/ws` path (AstrBot aiocqhttp default) is auto-appended when omitted
- **UI polish**: Motion transition system (page switches / message entrances / session resorting / nav indicator), custom frameless titlebar that blends into the UI (with a LOGO brand slot)
- **Settings page** now shows the current version

### Changed

- Product naming unified as **AstrLink** (app config, window title, protocol responses, all docs)
- Version number single-sourced from package.json, injected at build time wherever the app reports it
- Database schema V3: instances gains display_name / avatar_path columns (additive migration, backward compatible)

### Fixed

- Creating an instance silently overwrote an existing one (M1 legacy logic); multi-instance coexistence and "save & create another" are now supported
- Duplicate messages caused by stale connections still receiving data after reconnect/replace (zombie-connection guards)
- "Test connection" always failing for token-protected instances after editing (stored token was not resolved)
- State corruption when manually disconnecting raced with an in-flight connection
- HTTP 405 when the WS URL had no path (now auto-completed)

## [0.1.0] - 2026-11-21

### Added

- First public release: OneBot v11 reverse WS client connection + single-instance text chat
- Virtual identity wizard (nickname / account ID / avatar) used as AstrBot's view of `self_id`
- Instance management (create / edit / delete / connection dial-test), auto-reconnect with exponential backoff, heartbeat keep-alive
- Local SQLite persistence (sessions / messages / credentials; history survives restarts)
- Dark / light theme, browser Mock mode (try it without AstrBot)
- AGPL-3.0 license, CI and contribution guidelines

[0.2.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.2.0
[0.1.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.1.0
