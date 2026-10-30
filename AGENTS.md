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

## Knowledge graph (graphify)

This project keeps a [graphify](https://github.com/safishamsi/graphify) knowledge graph of
the code and docs in `graphify-out/` (git-ignored, local to each checkout).

- Before exploring the codebase or answering architecture questions, read
  `graphify-out/GRAPH_REPORT.md` (god nodes, communities, surprising connections). If
  `graphify-out/wiki/index.md` exists, navigate it instead of reading raw files.
- For targeted questions, query the graph instead of grepping widely:
  `graphify query "how does a renderer request reach an IPC handler?"`
  (add `--dfs` to trace a specific path).
- After modifying code files, rebuild the graph (AST only, no LLM cost):

  ```sh
  GRAPHIFY_PYTHON="$(cat graphify-out/.graphify_python 2>/dev/null || command -v python3)" && "$GRAPHIFY_PYTHON" -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"
  ```

- After changing docs (`*.md`), run `/graphify . --update` in Claude Code to re-extract them.
- If `graphify-out/` is missing, build it with `/graphify .` (install with
  `pip install graphifyy`). Paths in `.graphifyignore` are excluded.
