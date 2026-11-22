# Contributing to AstrLink

Thanks for your interest in AstrLink! Contributions are welcome via Issues and Pull Requests. (Chinese version: [CONTRIBUTING.md](CONTRIBUTING.md).)

## Development environment

| Dependency | Notes |
| --- | --- |
| Node.js ≥ 22 | Frontend toolchain (author develops on Node 26) |
| Rust stable + MSVC | Windows desktop build (required by Tauri 2) |
| Visual Studio Build Tools | MSVC workload |

```bash
npm install          # install dependencies (.npmrc sets legacy-peer-deps, no extra flags needed)
npm run tauri dev    # desktop dev mode
npm run dev          # browser-only dev mode (falls back to MockAdapter, no AstrBot needed)
npm test             # Vitest unit/integration tests
npm run build        # frontend build only (tsc + vite)
cargo check          # Rust-side check (run inside src-tauri/)
```

> Mock mode: when no Tauri runtime is detected or `VITE_MOCK=1` is set, the app uses an in-memory mock adapter so frontend and protocol logic can be developed in parallel (see ARCHITECTURE.md, ADR D4).

## Collaboration rules

The multi-agent dispatch protocol, module ownership and protected boundaries are documented in [ARCHITECTURE.md](ARCHITECTURE.md):

- **§3 Module ownership & protected boundaries** — every module (types / services / stores / components / pages / src-tauri / tests) has a clear owner and a list of off-limits areas; changes in the wrong place are treated as defects. Check the ownership table before you start.
- **§7 Multi-agent collaboration (dispatch protocol)** — interface contract changes follow: propose → arbitration approval → notify affected roles → implement against the new contract. Human contributors should follow the same principle: **discuss interface contracts in an Issue first, then write code**.

Core constraints in short:

1. Contracts first: `src/types` and `src/services` interfaces are the single source of truth; discuss contract changes before implementing.
2. No second component library; the styling of `src/components/ui` (shadcn generated files) is off-limits.
3. Always use parameter binding for SQL; every OneBot ID must pass the `^\d{1,20}$` validation before entering persistence or call chains (see the security baseline in [SECURITY.md](SECURITY.md)).
4. Milestone planning and progress logs live in maintainer-internal documents and are not published in this repository. If you make an architecture decision worth recording, describe it in your PR and the maintainer will write it into ARCHITECTURE.md as an ADR.

## Submitting a Pull Request

1. Branch from `main` (suggested names: `feat/xxx`, `fix/xxx`).
2. Make sure `npm test` is green, `npm run build` passes, and `cargo check` is warning-free for Rust changes.
3. Use Conventional Commits style messages (`feat:` / `fix:` / `docs:` / `test:` / `chore:`).
4. Describe in the PR: what changed, why, and how it was verified; attach screenshots for UI changes.
5. Review the security baseline in [SECURITY.md](SECURITY.md) before submitting.

## Reporting bugs

Use the Issue template (Bug Report) for regular bugs. **Do not open public issues for security vulnerabilities** — report them by email per [SECURITY.md](SECURITY.md).

## Code of conduct

Be friendly and stay on topic. Respect community members and contributors of the upstream ecosystem (AstrBot, OneBot v11, NapCat and related projects).
