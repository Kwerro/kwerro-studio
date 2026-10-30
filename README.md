# Burrowly

**Burrowly: a free, open-source GUI for MongoDB.**

Burrowly is a cross-platform desktop client (macOS, Windows and Linux) for working with MongoDB
databases: browse, query, aggregate, edit, import/export and analyze, with no artificial
restrictions on everyday features. See [FEATURE_POLICY.md](FEATURE_POLICY.md) for what is free
forever.

> **Status:** early development. Milestone 0 (foundation) is complete: the app boots with a
> hardened Electron setup and a typed, validated IPC bridge. Connecting to MongoDB arrives in
> Milestone 1. See the roadmap in [BURROWLY_PROJECT_BRIEF.md](BURROWLY_PROJECT_BRIEF.md#6-feature-roadmap-build-order).

Burrowly is an independent project and is not affiliated with or endorsed by MongoDB, Inc.
"MongoDB" is a trademark of MongoDB, Inc. and is used here only to describe compatibility.

## Getting started

Requirements: **Node.js 22.12+** (24 LTS recommended, see `.nvmrc`) and **pnpm 9**
(`corepack enable` picks up the pinned version).

```sh
make install   # or: pnpm install
make dev       # run the app with hot reload
```

Run `make help` to list all targets. Every target maps to a `pnpm` script, so Windows users
without `make` can run e.g. `pnpm dev`, `pnpm check` directly.

| Task                                                        | make               | pnpm                          |
| ----------------------------------------------------------- | ------------------ | ----------------------------- |
| Run in development                                          | `make dev`         | `pnpm dev`                    |
| Build bundles                                               | `make build`       | `pnpm build`                  |
| Format, lint, typecheck, unit tests, license check          | `make check`       | `pnpm check`                  |
| Unit tests (Vitest)                                         | `make test`        | `pnpm test`                   |
| E2E tests (Playwright + Electron)                           | `make e2e`         | `pnpm build && pnpm test:e2e` |
| Installers for the current OS (`apps/desktop/release`)      | `make package`     | `pnpm package`                |
| Unpacked app, quick smoke test                              | `make package-dir` | `pnpm package:dir`            |
| Regenerate [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | `make notices`     | `pnpm licenses:notices`       |

### Troubleshooting

- **Electron exits with `bad option: --remote-debugging-port` or `app` is undefined.** Your
  shell exports `ELECTRON_RUN_AS_NODE` (some editor-extension terminals do). The Makefile and the
  E2E tests unset it; for raw `pnpm` commands run `unset ELECTRON_RUN_AS_NODE` first.
- **`Electron failed to install correctly`.** The binary download was skipped. Run
  `node node_modules/electron/install.js` from `apps/desktop`, or reinstall with `pnpm install`.

## Repository layout

```
apps/desktop/          Electron app
  src/main/            main process: windows, IPC handlers, security, logging
  src/preload/         contextBridge API (window.burrowly)
  src/renderer/        React UI
  e2e/                 Playwright tests against the built app
packages/
  shared/              IPC contract (Zod schemas), shared types
  core/                pure TypeScript: utilities such as log redaction
  plugin-api/          public plugin interfaces and manifest schema
  ui/                  shared React components and design tokens
scripts/               license and SPDX header checks
```

## Architecture in brief

- The **renderer** (React) has no Node.js access and never talks to MongoDB. It calls a narrow,
  typed API exposed by the **preload** script as `window.burrowly`.
- Every IPC channel is declared once in [`packages/shared`](packages/shared/src/ipc/contract.ts)
  with Zod schemas for its request and response. The **main** process checks the sender,
  validates the request, runs the handler and validates the response before replying.
- Renderers run with `contextIsolation`, `sandbox` and no `nodeIntegration`, under a strict
  Content-Security-Policy. Navigation, new windows, webviews and permission requests are blocked.

Details: [BURROWLY_PROJECT_BRIEF.md](BURROWLY_PROJECT_BRIEF.md#5-architecture).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). First-time contributors will be asked to sign the
[CLA](CLA.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

Burrowly is licensed under the [GNU General Public License v3.0 or later](LICENSE)
(`GPL-3.0-or-later`). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Burrowly name and logo are covered by
[TRADEMARK.md](TRADEMARK.md).
