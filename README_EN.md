<p align="center">
  <img src="https://testingcf.jsdelivr.net/gh/ChuQing-debug/AstrLink@edeb41926c38976d89114cd6e756f92b7d2713b4/docs/assets/logo-horizontal.png" alt="AstrLink" width="420">
</p>

<p align="center">
  English | <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/ChuQing-debug/AstrLink/releases"><img src="https://img.shields.io/github/v/release/ChuQing-debug/AstrLink?include_prereleases&amp;label=release&amp;color=2563eb" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-0078D4?logo=windows&amp;logoColor=white" alt="Windows 10 | 11 x64">
  <img src="https://img.shields.io/badge/WebView2-runtime-5C2D91?logo=microsoftedge&amp;logoColor=white" alt="WebView2 runtime">
  <img src="https://img.shields.io/badge/AstrBot-4.x-2563eb" alt="AstrBot 4.x">
</p>

**AstrLink** is a Windows desktop client that provides a visual chat interface for chatbot platforms. It acts as a OneBot v11 protocol endpoint (same role as NapCat / SnowLuma) and connects to the platform's reverse WebSocket server as a WS **client** — to the platform, AstrLink is just an ordinary instant-messaging protocol endpoint, so it can inherit most of the plugin ecosystem designed by messaging platforms for the OneBot standard.

<p align="center">
  <img src="https://testingcf.jsdelivr.net/gh/ChuQing-debug/AstrLink@edeb41926c38976d89114cd6e756f92b7d2713b4/docs/screenshots/chat.png" alt="AstrLink chat view" width="880">
</p>

## Features

- **OneBot v11 reverse WS client**: handshake carries `X-Self-ID` / `X-Client-Role` headers, verified against the aiocqhttp reverse WS server
- **Visual chat UI**: three-column layout (session list + chat window), bidirectional message bubbles, message recall display, failed-message resend with full content (including @ mentions), built on the official shadcn/ui chat components
- **Group chat**: in-group send/receive and @ member mentions; messages for the same group are fanned out across participating instances and aggregated into one conversation by group ID, so @-mentioning an instance's bot makes that instance reply
- **Multi-instance, parallel**: connect to several AstrBot instances at once with an aggregated session list (inline connection status); group-member candidates show a source-instance badge; duplicate instances (same host + port) are rejected
- **Per-instance identity**: custom display name / avatar per instance, used as the built-in instance friend's default profile; the chat list and contacts list read the same record, and custom edits take precedence
- **Contacts management**: Friends / Groups tabs with unknown peers auto-registered as strangers; built-in instance friends, groups and group members are persisted locally; built-in and existing friends support setting / replacing / clearing avatars; group member candidates share the contacts data and the member list includes yourself
- **Dynamic feed & companion plugin (M5)**: built-in local dynamic feed supporting publishing, editing, deleting, liking, commenting, and replying for both the user and AstrBot instances (images stored locally); the companion plugin [`astrbot_plugin_astrlink_zone`](astrbot_plugin_astrlink_zone/README.md) connects via per-instance token and heartbeat and exposes 8 LLM tools
- **Images, voice & replies (M2)**: image send/receive with progressive loading and lightbox viewer, voice playback, quoted replies, and drag-and-drop attachments
- **Background tray mode**: optionally hide to the system tray when closing the main window to keep receiving messages with toast notifications
- **Virtual identity**: configure nickname / account ID / avatar on first run as AstrBot's view of the user; afterwards only nickname / avatar can be edited, and the account ID is immutable (enforced in the service layer); the bot identity is derived automatically from the instance internal id, no configuration needed
- **Instance management**: multi-instance config (name, WS URL — path optional, `/ws` auto-appended — token, heartbeat interval); remote instances require an access token; connection dial-test included
- **Settings and profile**: three-tab settings modal (General / Data / About); the avatar opens a separate profile dialog where only nickname / avatar can be edited
- **Three languages**: Simplified Chinese / Traditional Chinese / English, defaulting to the system language, switchable in Settings → General → Language and persisted; navigation, pages, chat, settings, error messages, dates and session previews all follow the selected language
- **Output mode**: Default / Streaming; Streaming reveals newly arrived incoming messages with a per-message typewriter effect, while history and your own messages are not replayed
- **Reliability**: auto-reconnect with exponential backoff, heartbeat keep-alive, local SQLite persistence (history survives restarts); send status reflects actual delivery (failed messages are resendable), in-flight requests are cancelled on disconnect, and history loading is deduplicated; instance access tokens are held in the system credential store (Windows Credential Manager) and never stored in plaintext in the database
- **UI polish**: Motion transitions, a custom frameless titlebar that blends into the UI, and a soft warm-white / deep-charcoal theme that separates modules with three tonal layers instead of dividers (dark mode is no longer near-black); light/dark follows the system or can be switched manually; single-instance window (relaunching focuses the existing window)
- **Mock mode**: falls back to an in-memory mock adapter in plain browsers — develop and try the app without AstrBot

## Getting started

### Download

Grab the Windows installer (Inno Setup, `AstrLink_<version>_x64-setup.exe`) from [GitHub Releases](https://github.com/ChuQing-debug/AstrLink/releases), or build from source as described below ("Build from source"). In-app update checks are available in Settings, with stable and beta channels.

> When upgrading from a legacy NSIS/MSI install, the installer tries to remove the old version silently while preserving user data. If the old install was machine-wide (requires administrator rights), automatic removal may fail; uninstall it from "Apps & features" first, then install the new package.

### Prerequisites

| Dependency | Notes |
| --- | --- |
| Windows 10 / 11 x64 | x64 installer only; Windows 10 minimum |
| WebView2 Runtime | required for UI rendering; included with Windows 11 and most Windows 10 installs, and the installer bundles an offline bootstrapper that installs it automatically when missing |
| Network | access to the WebSocket service of the platform you connect to; use an encrypted connection (wss://) over public networks |
| Privileges | per-user install under `%LOCALAPPDATA%\AstrLink`, normally no administrator rights; a system authorization prompt may appear only when the bundled runtime is installed |

No Node.js, Rust, or Visual Studio build tools are required to run AstrLink — they are only needed to build from source.

## Platform integration

In theory, AstrLink can connect to any platform that supports OneBot v11 over WebSocket.

### Connect to AstrBot

1. In AstrBot, enable the **aiocqhttp** platform adapter (reverse WS server) and note the address (default `ws://127.0.0.1:6199/ws` — the path is optional, AstrLink auto-appends `/ws`).
2. Launch AstrLink → complete the first-run wizard (virtual identity) → create an instance on the **Instances** page with the WS URL and access token (optionally set a display name / avatar for the instance).
3. Click connect. Public addresses are recommended to use encrypted wss://; when ws:// is used, the app warns about data exposure but still allows you to save and connect. Loopback and private LAN addresses may use ws://. Non-local addresses (including LAN) require an access_token. Multiple instances can be connected at the same time; sessions are shown in one aggregated list.

## Build from source

Build dependencies:

| Dependency | Notes |
| --- | --- |
| Node.js ≥ 22 | Frontend toolchain |
| Rust stable (MSVC) | Tauri 2 desktop build |
| Visual Studio Build Tools | MSVC workload |
| Inno Setup 7 | Optional — only needed to produce the Windows installer (`npm run release:win`, Simplified Chinese installer UI) |

```bash
git clone https://github.com/ChuQing-debug/AstrLink.git
cd AstrLink
npm install          # install dependencies (.npmrc sets legacy-peer-deps)

npm run dev          # frontend only (browser Mock mode, no AstrBot needed)
npm run tauri dev    # desktop dev mode
npm test             # Vitest unit/integration tests
npm run build        # frontend build only (tsc + vite)
npm run release:win  # Windows exe + Inno Setup installer (requires Inno Setup 7)
```

> Developer tip: run `npm run dev` without any instance configured to enter the Mock environment in a browser (two demo instances, fake friends, fake group, seed messages included).

## How it works

```
AstrBot (aiocqhttp reverse WS server)
        ▲
        │ WebSocket (OneBot v11: events / action responses)
        │
AstrLink desktop client (OneBot v11 protocol endpoint)
```

AstrLink connects to AstrBot as a OneBot v11 protocol endpoint: messages sent in AstrLink are reported to AstrBot as OneBot events, while AstrBot's replies and proactive messages (including those from its plugin ecosystem) come back through the action channel and are rendered in AstrLink.

## Documentation

| Document | Content |
| --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | Release notes (Chinese; English version [CHANGELOG_EN.md](CHANGELOG_EN.md)) |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Tech stack, ADRs (D1-D13), module boundaries, data flow & model (Chinese) |
| [astrbot_plugin_astrlink_zone/README.md](astrbot_plugin_astrlink_zone/README.md) | Companion AstrBot dynamic-feed plugin setup, LLM tools & security boundaries (Chinese) |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Dev setup, collaboration rules, PR guide (English version [CONTRIBUTING_EN.md](CONTRIBUTING_EN.md)) |
| [SECURITY.md](SECURITY.md) | Vulnerability reporting channel & security baseline (English version [SECURITY_EN.md](SECURITY_EN.md)) |

## Roadmap

- [x] **M0** — docs + project skeleton (Tauri 2 + React 18 + TS + Tailwind 4 + shadcn/ui)
- [x] **M1** — connection + single-instance text chat (v0.1.0)
- [x] **M4** — multi-instance (pulled forward: aggregated session list, parallel connections, duplicate check, per-instance identity, shipped in v0.2.0)
- [x] **M3a** — contacts base (friends / groups / strangers groups, virtual friends, group data layer and protocol query actions, shipped in v0.3.0)
- [x] **M3b** — group chat enabled (gated group sessions, in-group send/receive, group avatar / profile editing, @ member mentions, shipped in v0.4.0); notice relays and group-admin surroundings to follow
- [x] **M2** — image send/receive, voice playback, replies (shipped in v0.5.x)
- [x] **M5** — dynamic feed + companion plugin (shipped in v0.5.5-rc)
- [ ] **M6** — polish (CSP hardening, performance, UX)

Tech stack: Tauri 2 · React 18 · TypeScript · Tailwind CSS v4 · shadcn/ui (official chat components) · Zustand · SQLite.

## Development Note

This project used AI-assisted generation during development; all generated content has been human-reviewed and tested.

## Acknowledgements & Disclaimer

- [AstrBot](https://github.com/AstrBotDevs/AstrBot) — the LLM chatbot platform this project connects to
- [OneBot v11](https://github.com/botuniverse/onebot-11) — the bot protocol standard
- [NapCat](https://github.com/NapNeko/NapCatQQ), [Tauri](https://tauri.app), [shadcn/ui](https://ui.shadcn.com) and other great open-source projects

**Disclaimer**: AstrLink is an unofficial third-party client for AstrBot and other OneBot v11 chatbot platforms, and is not affiliated with or endorsed by the AstrBot team or the NapCat / SnowLuma projects. Please comply with the terms of service of the platforms involved; use at your own risk.

## Contributing

Issues and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For feedback and discussion, join the QQ group **1097711732**. Do not open public issues for security vulnerabilities; report them by email per [SECURITY.md](SECURITY.md).

## License

This project is licensed under [AGPL-3.0](LICENSE).
