# Changelog

All notable changes to this project are documented here. Versioning follows [SemVer 2.0](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Chinese version: [CHANGELOG.md](CHANGELOG.md).

## [0.5.5-rc] - 2026-12-27

> Release candidate: local dynamic feed (M5), background tray mode, UI and brand polish, and stability fixes.

### Added

- **Dynamic feed (M5)**: local feed where the user and each AstrBot instance can publish, edit, delete, like, comment and reply; a mixed public timeline, instance profile with local and QZone tabs, and local media storage for feed images.
- **AstrLink dynamic feed plugin**: `astrbot_plugin_astrlink_zone` connects to AstrLink's local dynamic service using the instance token and JSON heartbeat, exposing 8 LLM tools (view/publish/edit/delete posts, like, comment, delete comment).
- **Background mode**: closing the main window hides it to the system tray while messages keep arriving; the tray menu offers show/exit.

### Changed

- **Navigation and UI**: renamed and reordered navigation entries, unified nav icon slots and spacing, refined contacts title/row width/dynamic naming, and updated the in-app logo and brand font.
- **App icons**: refreshed Windows app icons, installer icons and related brand assets.
- **Stability hardening**: hardened persistence, updater, dynamic feed and chat state handling.

### Fixed

- **Dynamic feed**: plugin `target=self` now uses the server token-resolved instance identity; deleting a post also cleans up its comments and likes; the visible feed page checks for new posts every 30 seconds and refreshes when needed.

### Notes

- Database upgrades to V11 (new `feed_posts`, `feed_comments`, `feed_likes`, `feed_sources`, `feed_plugin_clients` tables) and migrates automatically on startup.
- This is a release candidate.

## [0.5.4] - 2026-12-21

> Stable release: cumulative changes since v0.5.2-rc — images, voice and quoted messages (M2), fullscreen image viewer with progressive loading, drag-in/drag-out chat media, context menus, composer draft persistence, contact tombstones (V10), group ID and member count display, application-wide native context menu suppression, and various fixes.

### Added

- **Image send and receive**: the receive side resolves base64, http(s) and file sources (remote instances through the `/api/file/<accessToken>` proxy; local instances read files directly) into a content-addressed cache in the app cache directory. The send side adds an image picker (raster PNG, JPG, WebP, GIF, AVIF only, ≤ 1.5MB) and sends inline base64 on the wire; frames containing media omit raw_message to avoid doubling frame size.
- **Voice receive playback**: record segments can be played (MP3/WAV directly; silk decoded to WAV on the TS side via silk-wasm), with play/pause, a progress bar and time display; resolution/decode failures show a "Voice cannot be played" placeholder. This release does not add a voice send entry.
- **Quoted messages**: sending prepends a reply segment and persists reply_to. The receive quote bar resolves the quoted message locally or across instances and shows "sender: preview", with unavailable and recalled placeholders; get_msg resolves across instances, and get_image handles AstrBot candidate keys via local images and the media cache.
- **Image viewer and progressive loading**: clicking a chat image opens an in-app fullscreen viewer (based on yet-another-react-lightbox with zoom, rotate and counter plugins); images load in three stages (placeholder → thumbnail → full), only the current slide and ±2 neighbours subscribe (only the current slide requests the full image), and decode failures show a retry button; bubbles now render thumbnails with progress and retry.
- **Resumable image downloads**: media downloads support HTTP Range resume with partial files stored at `astrlink-media/partial/<sha256>.part` and `media://progress` events rate-limited to 150ms; 206/200/416 responses resume, restart, or retry without Range accordingly.
- **Drag-in/drag-out chat media (desktop)**: dropping local images/audio (PNG/JPG/WebP/GIF/AVIF/MP3/WAV/SILK, ≤ 1.5 MiB each, up to 9 items) stages them as attachments combined with the text into one message; image bubbles and voice players can be dragged out to the desktop/Explorer with a scaled thumbnail as the drag preview.
- **Context menus**:
  - Message rows: a right-click Quote action replaces the inline quote button; images add "Save image as…" (native save dialog defaulting to the Pictures folder, desktop only).
  - Group bot avatar: "@mention" inserts a mention and "Open private chat" opens the instance bot conversation.
  - Session list: "Remove from this page" hides only the list row, leaving history and contacts intact; reopening from contacts/instances restores it, and group details gain an "Open group chat" entry.
  - Contact rows: "Delete friend" for friends/strangers and "Disband group" for regular groups (reusing the existing confirmation dialog); built-in instance friends and mirror groups are excluded.
- **Composer draft persistence**: input text, @-mention mappings and the active quote are persisted per session in localStorage (`astrlink.chatDrafts`) and restored across page switches; pending attachments stay in memory only.
- **Contact and group deletion persistence (V10)**: a new `contact_tombstones` table records friend deletions and group disbands; auto-registration of strangers and mirror-group creation skip tombstoned targets, re-adding a same-named friend/group clears its tombstone, and clearing contacts or deleting an instance cleans them up.
- **Group ID on contact rows and member count in chat header**: group rows in Contacts show `ID:<group id>` as their secondary line; the chat window header shows the member count in parentheses after the group name (e.g. `Group (3)`).
- **New app icon**: the executable, Start Menu/desktop shortcuts and installer icon all use the new AstrLink icon (the in-app logo in the title bar is unchanged).
- **Shared source-instance badge**: extracted into a shared component (7 characters max including the ellipsis, fixed width, full name in the tooltip) used by group-member candidates.
- **Mock demo seeds**: private chat seeds now include a bot image (1×1 raster), a silent WAV voice message and a quoted-message demo; fake bot replies answer images/voice and quote candidates with matching text and reply segments; the viewer demo adds multi-image messages, a broken source and a source that fails once and succeeds on retry.

### Security

- **WS single-frame limit raised to 16 MiB**: inline base64 media frames share the limit; oversized frames are still dropped.
- **CSP gains media-src**: `media-src 'self' data: blob:;` (media elements from self and data/blob only); http/fs stay closed.
- **Media cache and credential redaction**: media files are cached under the app cache directory `astrlink-media/` (never in the user data root) and can be cleared from Data management; remote file:// proxy tokens never reach logs, error text or media_cache.source (redacted to `/api/file/******`).

### Changed

- **Transparent bubbles for image-only messages**: messages whose segments contain only an image (optionally with a quote segment) now render without the bubble background or padding, so the image stands on its own; text, mixed text+image and voice messages keep their previous styling; quote bars inside transparent bubbles switch to the muted tone for readable contrast.
- **Staged image sending (attach first, then send)**: the composer image button now stages a pending attachment instead of sending immediately — a preview strip above the input shows a thumbnail, the file name and a remove button, and re-picking replaces it; Send or Enter combines the text segments followed by the image segment into one message (image-only when there is no text), and quoted sending still composes with the image.
- **Unified bot display names**: built-in bot names now follow remark > nickname > instance name across the session list, chat header, message bubbles, contact rows, member candidates and bot chat entry points; instance names are capped at 20 characters.
- **Simpler contact and session lists**: friend rows in Contacts drop the source-instance badge (built-in bot rows show only the single-line nickname vertically centred against the avatar) and the session list drops its source-instance badge (the connection dot tooltip still shows the instance name); the native WebView2 context menu is suppressed application-wide so only in-app shadcn context menus can open.
- **Dependencies**: added `silk-wasm 3.7.1`, `yet-another-react-lightbox 3.33.2` and `tauri-plugin-drag 2.1.1`; pinned `drag` to 2.1.1 to keep the Tauri 2.12 toolchain stable.

### Fixed

- **Fallback data flow for the data root**: while in fallback state the migration source is the independent fallback database (`astrlink-fallback.db`), targets that already contain `astrlink.db` are rejected, and "Restore default path" promotes the fallback data into the default database and removes the pointer; the settings page explains the fallback state and shows matching confirmation copy.
- **Disbanding a group has a tighter scope (service layer as the single source of truth)**: disbanding now destroys only the target instance's and mirror instances' contacts, members, conversations and chat history, no longer deleting independent groups with the same group ID on other instances; the service returns the affected instances and deleted session IDs, the store clears caches precisely and reloads those instances, and the leave request sends the raw group ID string (preserving leading zeros and precision).
- **Mirror group members read from the source group**: mirror groups (`origin='mirror'`) resolve member lists, member counts and member lookups from the source group's instance, falling back to local rows when no source exists; AstrBot group queries on mirror instances see the real members and counts and follow source renames in real time.
- **Quote re-picked during an in-flight send being cleared**: the send completion callback now clears the quote only when it still points at the message used for that send.
- **Drag-out affordances hidden in browser mock**: the voice drag handle and image drag-out hint are hidden where system drag-out is unavailable, and pointer drag gestures are enabled in the desktop runtime only.

### Notes

- The database upgrades to V10 (new `contact_tombstones` table) automatically on startup; this stable release includes all changes since v0.5.2-rc.

## [0.5.4-beta] - 2026-12-20

> Pre-release (Beta): transparent bubbles for image-only messages and staged image sending.

### Changed

- **Transparent bubbles for image-only messages**: messages whose segements contain only an image (optionally with a quote segement) now render without the bubble background or padding, so the image stands on its own; text, mixed text+image and voice messages keep their previous styling; quote bars inside transparent bubbles switch to the muted tone for readable contrast.
- **Staged image sending (attach first, then send)**: the composer image button now stages a pending attachment instead of sending immediately — a preview strip above the input shows a thumbnail, the file name and a remove button, and re-picking replaces it; Send or Enter combines the text segements followed by the image segement into one message (image-only when there is no text), and quoted sending still composes with the image.

## [0.5.3-beta] - 2026-12-20

> Pre-release (Beta): the M2 batch — image send/receive, voice receive playback and quoted messages.

### Added

- **Image send and receive**: the receive side resolves base64, http(s) and file sources (remote instances through the `/api/file/<accessToken>` proxy; local instances read files directly) into a content-addressed cache in the app cache directory. The send side adds an image picker (raster PNG, JPG, WebP, GIF, AVIF only, ≤ 1.5MB) and sends inline base64 on the wire; frames containing media omit raw_message to avoid doubling frame size.
- **Voice receive playback**: record segments can be played (MP3/WAV directly; silk decoded to WAV on the TS side via silk-wasm), with play/pause, a progress bar and time display; resolution/decode failures show a "Voice cannot be played" placeholder. This batch does not add a voice send entry.
- **Quoted messages**: message rows gain a "Quote" action; sending prepends a reply segment and persists reply_to. The receive quote bar resolves the quoted message locally or across instances and shows "sender: preview", with unavailable and recalled placeholders; get_msg resolves across instances, and get_image handles AstrBot candidate keys via local images and the media cache.
- **Mock demo seeds**: private chat seeds now include a bot image (1×1 raster), a silent WAV voice message and a quoted-message demo; fake bot replies answer images/voice and quote candidates with matching text and reply segments.

### Security

- **WS single-frame limit raised to 16 MiB**: inline base64 media frames share the limit; oversized frames are still dropped.
- **CSP gains media-src**: `media-src 'self' data: blob:;` (media elements from self and data/blob only); http/fs stay closed.
- **Media cache and credential redaction**: media files are cached under the app cache directory `astrlink-media/` (never in the user data root) and can be cleared from Data management; remote file:// proxy tokens never reach logs, error text or media_cache.source (redacted to `/api/file/******`).

## [0.5.2-rc] - 2026-12-20

> Pre-release (RC): optional user-data removal during uninstall; security hardening and bug fixes.

### Added

- **Ask whether to delete user data when uninstalling**: starting the uninstaller prompts whether user data (chat history, cache and settings, including a custom data root directory) should be removed as well. Choosing "No" uninstalls the app only and keeps the data; "Yes" removes it too. A custom data root is resolved from the pointer file and only deleted when it is a valid directory containing `astrlink.db`; a broken pointer or non-matching conditions keep the data rather than risking deletion. Silent uninstall keeps the data by default; the hidden installer flag `/DELETEDATA=1` forces deletion for automated acceptance.
- **Install directory page restored**: the installer wizard offers the install directory page again (defaults to `%LOCALAPPDATA%\AstrLink`, upgrades reuse the previous directory).

### Security

- **Feedback channel no longer carries personal credentials**: the feedback group entry in Settings → About no longer hard-codes an invite share link containing personal account parameters and share tokens in the source or build artefacts; clicking the group number now copies it to the clipboard with a notice (falling back to opening the public Issues feedback page in the system browser when copying fails).
- **Data root hardening**: the system directory blocklist covers slashes, `\\?\` prefixes, `..` traversal and system directories on any drive; symlinks / directory joins are rejected as a data root; nested paths with the current data root are rejected; database copies are staged into temporary files, verified (size and SQLite header) and then placed atomically, rolling back existing target backups on failure; when the custom directory is unavailable an **independent fallback database** is used instead of opening the old database backup in the default directory.
- **Release script tightens the WebView2 download**: download URLs are restricted to an allowlist of hosts with per-hop redirect validation, and signature validation matches Microsoft Corporation exactly.
- **Security audits added to CI**: `npm audit` for the front end; Rust gains `cargo test`, `cargo clippy --all-targets -- -D warnings` and `cargo audit`.

### Fixed

- **Disbanding a group has a tighter scope**: disbanding now destroys contacts, members, conversations and chat history only of the target instance and mirror instances of the group, no longer deleting independent groups with the same group ID on other instances; the local cleanup drops transactions spanning executes (plugin-sql connection-pool constraint) and its deletion order is replayable.
- **Message de-duplication in the aggregated group view**: messages of multiple instances in one group are de-duplicated by (session, message ID), so identical numeric message IDs across instances do not swallow each other's messages; group messages of a newly joined instance are merged into an open aggregated view immediately and treated as read.
- **Updater Rust lint warnings fixed**: two existing `clippy -D warnings` warnings fixed (`select_latest` lifetime elision, `content_length` nested if merge).

### Branding and docs

- **README revamped (Chinese and English)**: the first screen is reordered to LOGO → language switch → shields → introduction → screenshots; platform positioning is generalised to "visual conversation UI for chatbot platforms" with a new "Platform integration" chapter; the development note now reads "uses AI-assisted generation"; review revisions cover group chat, credential-store hosting, contacts wording, chapter order, installer name placeholder and disclaimer, and the contributing chapter adds the public feedback group ID.
- **Repository cleanup**: internal specification documents moved out of the repository; internal collaboration tooling wording removed from public docs and comments; README images moved to a CDN and pinned to the full SHA of the LOGO commit (avoiding the unreachable raw domain and CDN branch caching on restricted networks).

## [0.5.1-rc] - 2026-12-14

> Pre-release (RC): disbanding a group also clears it from the message list; wording switched to "disband".

### Changed

- **Group actions on the Contacts page are now "Disband group"**: the row action, dialog title and buttons read "Disband {name} / Disband group / Confirm disband / Disbanding…", synchronised across Simplified Chinese, Traditional Chinese and English. Friends still use "Delete", with unchanged semantics.

### Fixed

- **Disbanding a group now removes it from the message list**: previously deleting a group on the Contacts page only removed the group and its members, leaving the group conversation in the message list. Disbanding now destroys the conversation and chat history (session row, messages, message_id mapping) for that group ID across **all instances**; the message list updates immediately and an open view of that group closes.
- **A leave-group request is sent to connected instances**: for every connected instance a OneBot `set_group_leave` request is issued, best-effort per instance. A protocol failure is only reported as a notice and does not block the local disband.

## [0.5.7-beta] - 2026-12-14

> Pre-release: custom data root directory.

### Added

- **Data root directory (Settings → Data)**: a new module above "Data management" shows the current data location (the system app config directory by default) and lets you move it to any user directory, or restore the default. After the change, **all local data** (chat history, contacts, instance settings — i.e. `astrlink.db`) lives in the new directory; all future data is written there too.
  - Migration **copies rather than moves**: existing data is copied to the new directory and verified first; data in the original directory is kept as a backup and can be deleted manually. If the target directory already contains data files with the same names, they are renamed to timestamped backups — no path ever loses data.
  - The app **restarts automatically** after a successful change (the database connection is closed first so the WAL side files are copied consistently). If migration fails, data is untouched in the original directory (the pointer file is written atomically and stays unchanged on failure); the error is reported and the app restarts to recover.
  - If the custom directory becomes unavailable at startup (e.g. a removable drive is unplugged), the app falls back to the default directory and shows a warning in Settings instead of silently losing data.

## [0.5.6-beta] - 2026-12-14

> Pre-release: a feedback channel entry in Settings → About.

### Added

- **Feedback channel (Settings → About)**: shows "QQ群:1097711732"; clicking the group number opens the invite link in the **system browser**. The URL lives in a backend constant (`support::open_support_group`) and the command takes no URL argument, so the opener plugin's scope stays limited to GitHub Releases — the WebView still cannot open arbitrary links. The browser mock/dev build falls back to a new tab. A unit test compares the frontend and Rust constants to prevent drift.

## [0.5.5-beta] - 2026-12-14

> Pre-release: group wake now requires a manual @, plus multi-bot group conversations.

### Changed

- **No more automatic @ in group messages**: every outgoing group message used to be prefixed with `at(this instance's bot)`, so the group's own instance always saw "@ me" and answered every message regardless of who the user actually mentioned (verified in real logs: plain text arrived at AstrBot with `[At:...]` prepended). Wire segments now match exactly what the user typed; waking is decided solely by the manual @.
- **Multi-bot group conversations (full fan-out + merged view)**: a group message is now delivered to every connected instance that participates in that group (each copy carries that instance's bot id as `self_id`, at-segments untouched). **@ an instance's bot and that instance answers**, while the others only observe the message as context.
  - Adding another instance's bot to a group automatically creates a mirrored same-id group (`origin='mirror'`, hidden from the Contacts page) for that instance, needed for fan-out and for its `send_group_msg` replies; renamed/deleted groups and removed bots keep the mirror in sync.
  - The conversation list merges same-group sessions into one row (with an instance-count badge); the chat window interleaves every instance's messages for that group by time, sums unread, marks all read on open, and pages older history per instance before merging.

## [0.5.4-beta] - 2026-12-14

> Pre-release: connection workflow tweaks on the Instances page.

### Added

- **Connect all**: a new "Connect all" button sits left of "New instance"; it connects every configured and enabled instance in one go, skipping instances that are already connected/connecting/reconnecting, reports "No enabled instances" when everything is disabled, and stays disabled while no instance is configured. The final toast summarises how many connected and how many failed. The decision logic is the pure helper `planConnectAll` (`lib/connect-all`), shared by the page and the tests.

### Changed

- **No automatic navigation after connecting**: connecting from an instance card now keeps you on the Instances page (previously it opened that instance's AstrBot chat and jumped to Messages); use the card's "Chat" button when you actually want to open the conversation.

## [0.5.3-beta] - 2026-12-14

> Pre-release: fixes two group usability defects (missing invite candidates, groups not listed in Messages).

### Fixed

- **Invite members now lists every instance's bot**: since V9 each instance's built-in contact id is that instance's derived bot id (unique per instance), so the old restriction "only the group's own instance bot can be invited" is obsolete and made it nearly impossible to gather members. All instances' built-in contacts now appear as candidates with a source-instance badge; bot accounts mistakenly added as regular friends, yourself and existing members are still excluded.
- **Group sessions are listed in Messages**: the previous gate required "non-self member count > 1", so a group holding just you plus one bot/friend was hidden entirely — the group could not be opened at all. The rule is now: visible when the non-self member count is at least 1, or the group already has history, or it is the active session; empty groups (you only, or members not loaded and no history) still do not take a slot. The decision lives in the pure helper `isGroupSessionVisible` (`lib/session-visibility`), shared by the list and the tests.

## [0.5.2-beta] - 2026-12-14

> Pre-release: fixes bot identity collisions when several instances are configured.

### Fixed

- **Per-instance bot identity (V9)**: every instance's built-in contact row used the fixed persona reserved id `10000`, so with multiple instances the contacts page and group member lists showed the same bot account for every instance and the source instance could not be told apart. Adding the built-in contact to a group also produced two bot identities (the stored `10000` row plus the protocol-synthesized derived id). The built-in contact id is now the instance's derived bot id (`deriveBotSelfId(instanceId)`), shared with `X-Self-ID` / `lifecycle self_id` / `get_login_info` / synthesized group members — **one bot identity per instance, never shared across instances**.
- **Migration V9 (automatic, idempotent)**: on upgrade each stored built-in row is rekeyed from `10000` to the derived id, keeping custom nickname/avatar/remark (`dirty=1` still stops following the instance profile), and bot rows inside groups are rekeyed as well. Historical message sender ids are left untouched and still render correctly.
- **Single source of truth for the built-in entry**: it is now identified by `origin='instance'` instead of a fixed account id, so contact-to-session mapping, group member candidates, sender avatar/name resolution, built-in edit/delete protection and stranger registration all follow the same rule. Group bot messages (derived id) and legacy `10000` messages both resolve to the instance profile.
- **Safer instance save path**: the "bot account cannot be a friend" cleanup no longer deletes the built-in entry, and legacy `10000` built-in rows are rekeyed in place on save — no need to reset the database.

## [0.5.1-beta] - 2026-12-14

> Pre-release: security and update-pipeline hardening. No new features.

### Security

- **Instance `access_token` moved into the system credential store**: `instances.access_token` no longer stores plaintext. Credentials are held by Windows Credential Manager / macOS Keychain / Linux Secret Service, and the database only keeps the `__keyring__` sentinel. Existing plaintext tokens are migrated and erased on first read; resetting the app and deleting an instance clear the matching credentials.
- **Update source and integrity tightened**: downloads are limited to this repository's `releases/download/` path; redirects are capped at 5 hops and must stay on GitHub asset hosts; the installer name must exactly match `AstrLink_<version>_x64-setup.exe`; streaming download enforces a 256 MiB ceiling, writes to `.part`, and only renames atomically after SHA-256 and exact byte-size verification.
- **Restart recovery no longer trusts the frontend**: pending installs are tracked by the backend-owned `pending.json` (version / channel / file name / size / digest). `update_adopt` validates only against that manifest and the local file, and invalidates anything that does not match instead of accepting frontend-supplied versions or hashes.
- **Installer legacy migration hardened**: MSI removal only recognizes product keys with valid GUID names; a legacy NSIS uninstaller is executed silently only when it lives in the managed install directory and is named `uninstall.exe`. Skip reasons are written to the installer log (visible with `/LOG`).
- **Release script verifies the WebView2 bootstrapper signature**: it must carry a valid Microsoft Authenticode signature; cached copies are re-verified, and a failure deletes the file and aborts the build.

### Branding and docs

- **New logo everywhere**: application icons (ico / icns / PNG / Square sets), the installer icon and the custom titlebar now use the new double-ring mark. Icons are regenerated from a content-trimmed master so they no longer look washed out at 32px, and the titlebar logo grew from 20px to 32px.
- **Installer branding**: the Inno wizard now shows the vertical lockup on its left panel (164×314, transparent PNG, sits on the light wizard surface).
- **Docs and screenshots**: both READMEs now open with the horizontal logo; all three `docs/screenshots` images were re-shot against the current UI (light theme, three-column settings dialog, new icon avatars).

### Changed

- Update failures now surface structured error codes (`RATE_LIMITED` / `HASH_MISMATCH` / `SIZE_EXCEEDED`, etc.) localized to the current UI language (Simplified Chinese / Traditional Chinese / English).
- The stable channel now queries GitHub `/releases/latest`, so pre-releases can no longer displace the latest stable release.
- Cancelling a download enters a new "cancelling" state; if the backend does not signal completion within 10 seconds, a watchdog returns the UI to the downloadable state instead of hanging.
- The local SQLite connection pool is closed gracefully before launching the installer so WAL contents are flushed.
- Switching update channels now clears pending installers downloaded for the other channel; failing to open the release page in-app no longer falls back to `window.open`, so the opener allowlist cannot be bypassed.
- Dependencies: dropped the unused `@tauri-apps/plugin-http`, added `keyring 3` (platform features: windows-native / apple-native / secret-service), bumped `shadcn` to 4.24.1, and pinned `cross-spawn ^7.1.2` / `minimatch ^11.0.8` via overrides.

### Important

- **Since 0.5.1-beta, tokens live in the system credential store. Downgrading to 0.5.0 or earlier breaks authentication for existing instances** (older builds send the `__keyring__` sentinel as the access token). If you must downgrade, re-enter the access token in the instance form first.

## [0.5.0] - 2026-12-13

### Added

- **Settings and profile**: settings is now a three-tab modal (General / Data / About); the avatar opens a separate profile dialog where only nickname / avatar can be edited, and the account ID is immutable after first setup (enforced in the service layer)
- **Output mode** (Settings → General): Default / Streaming. Streaming reveals newly arrived incoming messages with a per-message typewriter effect (about 0.8–1.2s, scaled by character count and capped); history, your own messages, and messages after switching sessions are not replayed. Each message stays in its own bubble; streamed chunks are not merged
- Communication transport is displayed as a read-only row: WebSocket (OneBot v11 reverse WS, the only transport)
- **Single-instance window**: relaunching AstrLink no longer opens a second window; the existing window is restored and focused
- **Three-language UI**: added Simplified Chinese / Traditional Chinese / English, defaulting to the system language and switchable in Settings → General → Language; the choice is persisted and resetting the app returns to System

### Changed

- Settings is no longer a main navigation view: the gear opens the settings modal and closing it returns to the previous page; virtual identity editing moved from Settings to the profile dialog opened from the avatar
- The former "Streaming output mode" (Typewriter / Segmented) is renamed to "Output mode" (Default / Streaming); legacy preference values fall back to Default
- The appearance and output-mode segmented controls now use a 240ms horizontal sliding capsule animation (independent per group)
- Instance connection policy: removed the hard requirement that public addresses must use wss://. When ws:// is used for a public address, the instance form shows a non-blocking risk warning (recommending wss:// to prevent credential and chat content exposure); users can still save and connect. The access_token requirement for non-local instances is unchanged.
- **Divider-free, softer palette**: removed structural dividers between the navigation rail, session list, chat header, composer, settings sidebar and dialog footer; separation now uses three tonal layers (rail / list / main). Light mode uses a warm off-white and dark mode a deep charcoal gray instead of near-black, with softer primary and status colors.
- **Simplified About page**: removed protocol, tech-stack and adapter details; the About card now shows only the introduction, the AGPL-3.0 notice and the version number. The in-app update section is kept.
- **Language setting**: Settings → General → Language is now a four-way selector (System / Simplified Chinese / Traditional Chinese / English) and the choice is persisted; resetting the app clears the language preference.
- **Full UI localization**: navigation, pages, settings, chat, contacts, identity, instances, data management, updates, errors/toasts, dates and relative times, and session preview placeholders follow the selected language. Traditional Chinese uses Taiwan/Hong Kong terminology.

### Fixed

- **Dark mode polish**: `color-scheme` now covers native WebView2 scrollbars and input controls; empty-state contrast is improved; the desktop shell no longer creates a page-level scrollbar
- OneBot v11 compatibility for AstrBot 4.30.4: `get_msg` returns a complete message object (`message_type` / `real_id` / `self_id` / `user_id` / `group_id` / `font`, etc.), fixing failed quoted-message lookups; group message events include `sender.role` (defaults to `member`, omitted for private chats); `heartbeat.status` matches `get_status`; AstrBot-specific segments (`button` / `inline_keyboard`) continue to fall back to unknown segments. Silent fallback, retcode values and the int64-as-string policy are unchanged
- The "Last checked" timestamp in the update section now follows the app language instead of the host locale.
- Session-list placeholders for images, voice, forwarded chats, unknown messages and emoji now follow the app language.

## [0.4.3] - 2026-12-12

### Added

- **In-app updates**: manual "Check for updates" in Settings plus a silent check 5 seconds after startup (at most once per 6 hours); a red dot appears on the Settings entry when an update is available
- **Stable / beta channels**: optional "Receive beta updates" switch (stable-only by default), with full SemVer comparison including pre-releases and no downgrades
- **Download and install flow**: update dialog shows release notes as plain text; download progress with cancel; when finished, choose "Restart and install now" or "Later"; a verified installer is kept across restarts and can be installed from Settings later
- **Inno Setup installer**: Windows packaging switches from NSIS/MSI to a single Inno Setup package (Simplified Chinese installer UI, built with Inno Setup 7); bundles the WebView2 bootstrapper, silently removes legacy NSIS/MSI installs while preserving user data, and relaunches the app after installation
- **Release script**: `npm run release:win` verifies version consistency across package.json / tauri.conf.json / Cargo.toml, builds the exe, compiles the Inno installer, and prints its SHA-256

### Changed

- Instance connection policy: public addresses must use encrypted wss://; loopback and private LAN addresses (RFC1918, link-local, CGNAT, IPv6 ULA, `.local`) may use ws://; non-local instances still require an access_token (the token rule is unchanged for LAN)
- Avatar uploads are limited to PNG / JPG / WebP / GIF / AVIF raster images (SVG and other vector formats are rejected); avatar sources are restricted to raster data URLs or same-origin static paths

### Fixed

- Editing an existing remote/LAN instance with an empty token field could be wrongly rejected as "access_token not configured" on save or "Test connection" (the stored token is now backfilled before validation; found during real-machine acceptance)
- The production build still showed the mock-only connection-flap debug hint on the Instances page (now environment-gated)

### Security

- Update checks and downloads run entirely in Rust; the frontend never receives download URLs or install paths, and the CSP is not widened to allow GitHub
- Download URLs are restricted to `github.com`; installer file names are allow-listed; the GitHub Release asset `sha256` digest is required and missing digests fail closed
- The local file's SHA-256 is recomputed before installation; `update_install` only executes a backend-recorded and verified file
- Enabled the production CSP (inline scripts and cross-origin resources denied by default; only Tauri IPC and raster data URLs are allowed); removed the default opener/http/fs capabilities, keeping only `$APPCONFIG` mkdir
- access_token is masked end-to-end for display and write-back (mock and Tauri adapters aligned); WS error text redacts Bearer/access_token; SQLite `secure_delete` enabled
- OneBot CQ parsing now caps input length (200k chars), segment count (500) and node nesting depth (8), and filters `__proto__/constructor/prototype` parameters; WS frames are capped at 2MB with a bounded pre-attach buffer
- Stranger contacts are capped at 2000 per instance; production builds no longer expose the `window.__astrlinkDemo` debug hook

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

[0.4.3]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.4.3
[0.4.2]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.4.2
[0.4.1-alpha]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.4.1-alpha
[0.2.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.2.0
[0.1.0]: https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.1.0
