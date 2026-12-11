# Changelog

All notable changes to this project are documented here. Versioning follows [SemVer 2.0](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Chinese version: [CHANGELOG.md](CHANGELOG.md).

## [0.4.2] - 2026-12-12

### Added

- **Message recall display**: recalled messages now render as a recall notice in the chat window, and the session list preview updates to a "message recalled" placeholder

### Fixed

- **False send success**: when reporting a message over WS fails, the database and UI both mark it as "send failed" (resendable) instead of still showing it as sent
- Duplicate leading @ segment in group messages when the user already mentioned the bot manually (could trigger duplicate wake-ups)
- Long unresponsiveness after a disconnect: pending requests are now cancelled immediately instead of waiting out the 30s timeout
- Early frames / close events could be lost right after WS connect (occasionally missing messages after reconnect)
- Opening a background session that had already received new messages could load incomplete history or duplicate messages (memory and DB messages are now merged and deduplicated by message ID)
- The composer could retain the previous session's @ mention candidates after switching sessions; the "no more messages" paging marker leaked across sessions and caused first-frame flicker
- Resending a failed message kept only text segments; it now resends the full content (including @ and other segments)

## [0.4.1-alpha] - 2026-12-04

### Added

- **Friend list bound to the configured instance roster**: every configured instance always has one built-in friend entry in the friend/contact list (persisted in the database, pinned at the top); its nickname and avatar can be customized, and editing them stops following the instance profile (remark-only edits do not)
- Group member list always shows the user (virtual identity): pinned at the top with a "me" badge; the member count matches the list length (synthesized by the service and not persisted when the user is not a stored member)

### Changed

- Instance display name/avatar are the default profile for the built-in friend entry: entries that have not been customized follow instance profile changes automatically
- Clearing contact data preserves built-in instance friend entries (only manual friends/groups/group members are removed); contact statistics exclude built-in entries
- **Removed the "Add friend" button and manual friend-creation entry from the contacts page**; existing friends/built-in instance friends remain editable and deletable, and group creation is unaffected
- **Removed the instance "bot account ID" setting and display**: bot identity always uses the numeric ID derived from the instance internal id (legacy configured values ignored); the instance form no longer shows the field
- **The chat window header no longer shows the peer ID / group ID** (only the nickname/group name, private/group badge, and connection status remain)
- The group "Add members" candidate list includes the built-in instance friend of the group's own instance (selectable and addable to the group); built-in friends from other instances are hidden, while bot accounts/the user/existing members remain excluded

### Fixed

- The same instance could show different avatars/nicknames in the chat list and contact list (both now read the same friend record; the chat header and message bubbles follow)
- The group "Add members" candidate list did not show existing contacts correctly: it now reads the same contact data as the contact list; the group instance's built-in friend, manual friends and strangers can be selected, while bot accounts/the user/existing members are excluded

## [0.4.0] - 2026-11-28

### Added

- **Group chat enabled** (resolves the "group chat not yet usable" note in 0.3.0):
  - Group sessions join the list automatically by member count (shown with ≥2 non-self members; hidden below threshold with history preserved)
  - Group text send/receive loop (group messages reported to AstrBot, replies rendered in place)
  - Group avatar set/clear, group profile editing (name / avatar, group ID locked)
  - In-group `@` member mentions: typing `@` opens a member picker, messages carry at segments
- Group member protocol actions now include the self (virtual identity) entry — AstrBot group context and @ wake-up lookups depend on it

### Changed

- **Instances no longer appear automatically**: configuring an instance no longer adds entries to the friends list or message list; added contacts (friends) appear immediately, empty sessions included
- Group messages carry an implicit @ wake-up segment (matching AstrBot's group wake policy: `wake_prefix` empty requires @)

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

[0.4.2]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.4.2
[0.4.1-alpha]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.4.1-alpha
[0.2.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.2.0
[0.1.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.1.0
