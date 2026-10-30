# Instructions for AI coding assistants

The source of truth for this project is [BURROWLY_PROJECT_BRIEF.md](BURROWLY_PROJECT_BRIEF.md).
Read it before making changes: it covers goals, tech stack, license rules, the open/Pro
boundary, architecture, the milestone roadmap, coding standards and the definition of done.

Quick reference:

- Run `pnpm check` (format, lint, typecheck, unit tests, licenses) and
  `pnpm build && pnpm test:e2e` before declaring work done.
- New IPC channels: add to `packages/shared/src/ipc/contract.ts` (Zod request and response),
  implement in `apps/desktop/src/main/ipc/handlers.ts`, expose a named function in
  `apps/desktop/src/preload/index.ts`. Never expose `ipcRenderer`.
- Every source file starts with `// SPDX-License-Identifier: GPL-3.0-or-later`.
- Ask before adding dependencies or touching security-sensitive code (IPC, credentials, CSP).
- Mark finished roadmap items as done in the brief and update `CHANGELOG.md`.
