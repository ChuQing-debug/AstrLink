# Astrlink

English | [简体中文](README.md)

**Astrlink** is a Windows desktop client that provides a visual chat interface for [AstrBot](https://github.com/AstrBotDevs/AstrBot). It acts as a OneBot v11 protocol endpoint (same role as NapCat / SnowLuma) and connects to AstrBot's reverse WebSocket server as a WS **client** — to AstrBot, Astrlink is just an ordinary instant-messaging protocol endpoint, so it fully inherits AstrBot's messaging plugin ecosystem.

<p align="center">
  <img src="docs/screenshots/chat.png" alt="Astrlink chat view" width="880">
</p>

<p align="center">
  <img src="docs/screenshots/instances.png" alt="Instance management" width="430">&nbsp;
  <img src="docs/screenshots/settings.png" alt="Settings" width="430">
</p>

## Features

- **OneBot v11 reverse WS client**: handshake carries `X-Self-ID` / `X-Client-Role` headers, verified against the aiocqhttp reverse WS server
- **Visual chat UI**: three-column layout (session list + chat window), bidirectional message bubbles, failed-message resend, built on the official shadcn/ui chat components
- **Virtual identity**: custom nickname / account ID / avatar used as AstrBot's view of `self_id`
- **Instance management**: multi-instance config (name, WS URL, token, heartbeat interval); remote instances require an access token
- **Reliability**: auto-reconnect with exponential backoff, heartbeat keep-alive, local SQLite persistence (history survives restarts)
- **Dark / light theme**: follows the system or manual switch, takes effect instantly
- **Mock mode**: falls back to an in-memory mock adapter in plain browsers — develop and try the app without AstrBot

## How it works

```
AstrBot (aiocqhttp reverse WS server)
        ▲
        │ WebSocket (OneBot v11: events / action responses)
        │
Astrlink desktop client (OneBot v11 protocol endpoint)
```

Astrlink connects to AstrBot as a OneBot v11 protocol endpoint: messages sent in Astrlink are reported to AstrBot as OneBot events, while AstrBot's replies and proactive messages (including those from its plugin ecosystem) come back through the action channel and are rendered in Astrlink. Protocol compatibility specs: [SPEC.md](SPEC.md) (Chinese).

## Getting started

### Prerequisites

| Dependency | Notes |
| --- | --- |
| Windows 10/11 | Windows only for now |
| Node.js ≥ 22 | Frontend toolchain |
| Rust stable (MSVC) | Tauri 2 desktop build |
| Visual Studio Build Tools | MSVC workload |

### Build from source

```bash
git clone https://github.com/ChuQing-debug/AstrLink.git
cd AstrLink
npm install          # install dependencies (.npmrc sets legacy-peer-deps)

npm run dev          # frontend only (browser Mock mode, no AstrBot needed)
npm run tauri dev    # desktop dev mode
npm test             # Vitest unit/integration tests
npm run build        # frontend build only (tsc + vite)
```

### Connect to AstrBot

1. In AstrBot, enable the **aiocqhttp** platform adapter (reverse WS server) and note the address (default `ws://127.0.0.1:6199/ws`, port/path configurable).
2. Launch Astrlink → complete the first-run wizard (virtual identity) → create an instance on the **Instances** page with the WS URL and access token.
3. Click connect. Remote addresses (host other than localhost) require an access token.

> Developer tip: run `npm run dev` without any instance configured to enter the Mock environment in a browser (fake friends, fake group, seed messages included).

## Documentation

| Document | Content |
| --- | --- |
| [SPEC.md](SPEC.md) | Product positioning, mechanism, protocol compatibility rules, security specs (Chinese) |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Tech stack, ADRs (D1-D10), module ownership, data flow & model (Chinese) |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Dev setup, collaboration rules, PR guide |
| [SECURITY.md](SECURITY.md) | Vulnerability reporting channel & security baseline |

## Roadmap

- [x] **M0** — docs + project skeleton (Tauri 2 + React 18 + TS + Tailwind 4 + shadcn/ui)
- [x] **M1** — connection + single-instance text chat (current: dev/tests/real-device acceptance done)
- [ ] **M2** — image send/receive, voice playback, replies, emoji, merged-forward rendering
- [ ] **M3** — group chat
- [ ] **M4** — multi-instance
- [ ] **M5** — moments feed + companion plugin + group admin (mute/unban)
- [ ] **M6** — polish (CSP hardening, performance, UX)

Tech stack: Tauri 2 · React 18 · TypeScript · Tailwind CSS v4 · shadcn/ui (official chat components) · Zustand · SQLite.

## Development Note

Most of this project was generated with the assistance of AI agents (ZCode) during development; all generated content has been human-reviewed and tested.

## Acknowledgements & Disclaimer

- [AstrBot](https://github.com/AstrBotDevs/AstrBot) — the LLM chatbot platform this project connects to
- [OneBot v11](https://github.com/botuniverse/onebot-11) — the bot protocol standard
- [NapCat](https://github.com/NapNeko/NapCatQQ), [Tauri](https://tauri.app), [shadcn/ui](https://ui.shadcn.com) and other great open-source projects

**Disclaimer**: Astrlink is an unofficial third-party client for AstrBot, and is not affiliated with or endorsed by the AstrBot team or the NapCat / SnowLuma projects. Please comply with the terms of service of the platforms involved; use at your own risk.

## Contributing

Issues and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Do not open public issues for security vulnerabilities; report them by email per [SECURITY.md](SECURITY.md).

## License

This project is licensed under [AGPL-3.0](LICENSE).
