# Security Policy (English version of [SECURITY.md](SECURITY.md))

## Supported versions

AstrLink is in early development (0.x). Security fixes are only provided for the latest release.

| Version | Support status |
| --- | --- |
| Latest release | ✅ Security fixes supported |
| Older versions | ❌ Please upgrade to the latest version |

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub Issues** — publishing vulnerability details before a fix is available exposes real users to risk.

Email vulnerability reports to: **cutatyfly@163.com**

Including the following information helps a lot:

- Vulnerability type and impact (data leak / RCE / privilege escalation / DoS, etc.)
- Reproduction steps (config, message samples, version); a minimal repro or screenshots are even better
- Affected components (e.g. WS transport, media parsing, SQL persistence, plugin HTTP)
- Your assessment: preconditions and severity

## Handling process

1. **Acknowledgement**: we reply to confirm receipt as soon as possible (target: within 72 hours).
2. **Assessment**: triage severity and agree on a fix plan.
3. **Fix & release**: the fix ships with the next release; reporters are credited in the release notes (unless you prefer to stay anonymous).
4. **Disclosure**: details are published once a patch is available.

## Security design baseline (for contributors)

New features must respect the existing security constraints in [ARCHITECTURE.md](ARCHITECTURE.md), including but not limited to:

- access_token is stored in SQLite and never echoed back in plain text in the UI (ADR D7); logs go through redaction.
- Non-local instances (including LAN) require an access_token; public addresses (non-loopback / non-private-LAN) are recommended to use encrypted wss://. When ws:// is used, the instance form shows a non-blocking risk warning (users may continue) (SPEC §3.1).
- OneBot ID parameters are validated with `^\d{1,20}$` before entering any persistence or call chain.
- Media sources accept only `http/https/base64/file` (ADR D10); non-whitelisted protocols render a placeholder.
- Avatars accept only raster data URLs or same-origin static paths; uploads use a MIME allow-list (PNG/JPG/WebP/GIF/AVIF) and reject SVG.
- Production builds enable the CSP and least-privilege capabilities (filesystem limited to `$APPCONFIG` mkdir) and expose no debug globals; CQ/WS inputs are bounded by length, segment count, nesting depth and frame size, with prototype-key filtering.
- Update packages are downloaded from GitHub Releases by Rust only, with a `github.com` URL allow-list, installer file-name allow-list, and a required asset `sha256` digest; the hash is verified again before installation, and `update_install` only executes a backend-recorded file (ADR D11).
- SQL always uses parameter binding (`$N`); string concatenation is forbidden.
