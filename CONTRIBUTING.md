# Contributing to Burrowly

Thanks for your interest in Burrowly. This guide covers how to set up, what we expect in a
pull request, and the legal terms for contributions.

## Before you start

- For anything larger than a small fix, **open an issue first** so we can agree on the approach.
- Read the [project brief](BURROWLY_PROJECT_BRIEF.md): it is the source of truth for goals,
  architecture, coding standards and the roadmap.
- Read the [feature policy](FEATURE_POLICY.md). Features a single developer needs day to day
  belong in the free core.
- Be kind. Everyone participating follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

```sh
corepack enable
pnpm install
pnpm dev
```

Burrowly bundles every dependency except the native `kerberos` module. `pnpm install` fetches
its prebuilt binary for your platform. Where there is none, it is compiled, which needs a C++
toolchain and Python for node-gyp, plus the Kerberos headers on Linux (`libkrb5-dev` on Debian
and Ubuntu, `krb5-devel` on Fedora). A failed build only disables Kerberos.
`pnpm package` and `pnpm package:dir` stage the module for each target architecture first
(`scripts/native-modules.mjs`).

Before pushing, run the same checks CI runs:

```sh
pnpm check                      # format, lint (incl. SPDX headers), typecheck, unit tests, licenses
pnpm test:integration           # services against a real mongod and SSH server
pnpm build && pnpm test:e2e     # end-to-end tests against the built Electron app
```

## Pull request checklist

1. Compiles with `tsc --noEmit`; lint and format are clean.
2. Tests are written and passing: unit tests for services, and an E2E test where behavior is
   user-visible.
3. No new dependency with a disallowed license (see below).
4. No secrets, connection strings, document contents, query text or file paths in logs. Use
   the main-process logger, which redacts metadata, and log only error codes and counts.
5. Works on macOS, Windows and Linux, or is clearly flagged as platform-specific.
6. Destructive operations are confirmed and cancellable.
7. Docs and [CHANGELOG.md](CHANGELOG.md) are updated.

## Code rules

- TypeScript strict mode everywhere. No `any` without a justifying comment; prefer `unknown`
  and narrowing.
- Every source file starts with `// SPDX-License-Identifier: GPL-3.0-or-later` (CSS uses a
  block comment). `pnpm lint` checks this.
- File names are `kebab-case`; components and types `PascalCase`; variables and functions
  `camelCase`.
- User-facing strings go through the i18n layer (`t()`), never inline.
- **Security-sensitive areas** (IPC contract and handlers, preload, CSP, credential storage)
  need an explicit note in the PR description and a maintainer review.
- **Commands and keys.** A command is declared once in `packages/shared/src/app/commands.ts`
  (category, scope, keys per platform, menu place) with its title in `command-text.ts`; a
  component runs it with `useCommand`. The menu, the palette and the shortcut sheet follow.
  `commands.test.ts` fails on a key given twice, or one the system, the menu's roles or Monaco
  take: pick another key rather than changing the lists.
- **Accessibility.** Every control needs a name, every widget follows its WAI-ARIA pattern
  (tree, grid, tabs, combobox), and every focusable element shows a focus ring. The E2E test
  "passes the accessibility checks in every view and both themes" checks names, ARIA
  references, landmarks and focus rings; add a new view to it. The shared helpers
  (`auditAccessibility`, `focusStopsWithoutRing`, editor and tree helpers) live in
  `apps/desktop/e2e/helpers.ts`. Tests that must restart the app go in their own spec file with
  their own user data folder, as `e2e/sessions.spec.ts` does. Colours come from the tokens,
  whose contrast `token-contrast.test.ts` checks: a new token pair goes into that test.
- **Sessions.** A tab kind's state that a session keeps is listed in
  `packages/shared/src/sessions/session.ts` (strict schemas) and copied in
  `renderer/src/sessions/session-snapshot.ts`. Keep only what the user typed or chose: never
  results, documents, output or anything read from a server, and never connect or run on restore.
- **Compare.** Order and equality live in `packages/core/src/compare`. `compareBson` must keep
  matching the server's sort order: the integration test "matches a brute-force diff over every
  kind of _id" fails when it does not, and the compare itself stops with `OUT_OF_ORDER` rather
  than report wrong differences. Compare reads only through `aggregateRead`.
- **New IPC channels** are added to `packages/shared/src/ipc/contract.ts` with Zod schemas for
  request and response, then implemented in `apps/desktop/src/main/ipc/handlers.ts` and exposed
  as a named function in the preload API. Never expose `ipcRenderer` itself.
- The renderer must never import `electron`, `node:*` modules or the MongoDB driver.
- Nothing a user types is evaluated as JavaScript, except in the Shell's sandbox. Query text
  goes through the parser in `packages/core` and is parsed again in main; `eval` and
  `new Function` are lint errors.
- Every change to data goes through `WriteService` in `apps/desktop/src/main/edit`, which
  checks read-only first. A lint rule forbids the driver's write methods (and write commands
  in `db.command`) elsewhere in main; tests may seed data directly.
- Aggregation pipelines from the user run as reads only through `aggregateRead` in
  `apps/desktop/src/main/aggregate/read-pipeline.ts`, which refuses stages that write; pipelines
  that write go through `WriteService`. A lint rule forbids `.aggregate()` with a pipeline that
  is not an array written out in the code anywhere else in main outside `main/edit`.
- Script methods live in one table, `packages/core/src/query/script-methods.ts`, read by the
  parser, autocomplete and hover help. A new method is added there, then to the switch in
  `apps/desktop/src/main/script/script-runner.ts` that maps each operation to one fixed
  function. Never look a method up by name from the user's text.
- A write method goes in the same table, marked `write: true`, and gets a case in both
  switches of `apps/desktop/src/main/edit/script-writes.ts`: what its preview says (reading
  only) and how it runs. Commands it sends are written out in the code and carry the run's
  `comment`, so Stop can find them; add an integration test showing the preview sends no
  write command and read-only connections send nothing.
- `db.runCommand`/`adminCommand` run only through the allowlist in
  `apps/desktop/src/main/script/run-command.ts`; a new command needs a rule for each of its
  fields and an integration test showing it only reads. Change streams open only in
  `watch-service.ts`. Lint rules forbid `.command()` and `.watch()` with values not written
  out in the code anywhere else in main.
- **The Shell.** User JavaScript runs only in QuickJS, in the utility process of
  `apps/desktop/src/shell-host`; main treats that process as untrusted. The shell's API inside
  QuickJS (the prelude) is in `packages/shell/src/prelude`: it can reach a server only by
  sending one of the operations of `ShellOperationSchema` in
  `packages/shared/src/shell/protocol.ts`. To add a method:
  - write it in the prelude, sending an existing operation where one fits;
  - if it needs a new operation, add it to the schema and give it a case in the switch of
    `apps/desktop/src/main/shell/shell-reads.ts`, running with the shell's comment and a time
    limit of at most 30 s (writes go through `shell-writes.ts` and `WriteService`);
  - a command goes in the shell's table, `apps/desktop/src/main/shell/shell-commands.ts`, as a
    read or a write, with a rule for each of its fields;
  - add an entry to the help tables in `packages/shell/src/prelude/help.ts` (a unit test fails
    without it), and an integration test with command monitoring showing what is sent and
    that read-only connections send no write.

  Never log what the shell sends or prints. The prelude runs without Node.js: keep it free of
  dependencies, and of `@burrowly/shared` beyond its `shell` subpath, so the host stays small.

- Exported code is written from parsed values by the generators in
  `packages/core/src/aggregate/export-code.ts`, with no code-generation dependency. A change to
  how a type is written updates every language's goldens; CI runs the Node.js output, and the
  Python, Java and C# output is compiled by hand with
  [docs/manual-testing/aggregation.md](docs/manual-testing/aggregation.md).
- Edits are sent as text and parsed in main. Prefer writing only what changed, with a
  compare-and-set on the old values, over replacing documents.
- The renderer never names a file to write: main shows the Save or Open dialog and works only
  with the path the user chose there.
- Explain output is read by `readExplain` in `packages/core/src/query/explain-plan.ts`, tested
  on fixtures recorded from real servers in `explain-fixtures/` (loaded as text with `?raw`).
  A new shape gets a recorded fixture, with `serverInfo`, `serverParameters`, `command`,
  `host` and the cluster's time removed, never a hand-written one alone.
- Anything that reads `$currentOp` goes through `ReadOperations.passwordGate`, and anything
  that shows an operation's command goes through `toOperation` in
  `apps/desktop/src/main/ops/ops-service.ts`, which drops commands that may hold a password.
- GridFS bytes cross the data host only as `{ n, data }` pieces (`gridfs-pieces.ts` in core);
  chunks are checked in main. Changes there run the leak suite and the manual checklist
  [docs/manual-testing/analysis-ops.md](docs/manual-testing/analysis-ops.md).

## Releases

Releases are drafted by `.github/workflows/release.yml` and published by a maintainer; see
[docs/releasing.md](docs/releasing.md). Its scripts (`scripts/release-files.mjs`,
`store-manifests.mjs`, `update-signing.mjs`) have tests in `scripts/*.test.mjs`. Never commit a
certificate, key, password or signing secret: they belong in the `release` environment only.
The update signature's format is in two places, `scripts/update-signing.mjs` and
`apps/desktop/src/main/updates/update-signature.ts`; a test signs with the one and checks with
the other.

## Dependencies

Ask in an issue before adding a dependency. Prefer well-maintained, widely used libraries.

Allowed licenses: MIT, BSD, ISC, Apache-2.0, MPL-2.0 (with care), LGPL (dynamic linking only),
and similar permissive licenses. **Not allowed:** GPLv2-only, AGPL, SSPL, BSL, proprietary or
"source-available" licenses. `pnpm licenses:check` enforces this in CI.

Runtime libraries that ship in the app go in `apps/desktop` `dependencies` (they are bundled
by electron-vite); build tools go in `devDependencies`. A native module needs more: list it in
`NATIVE_MODULES` in `electron.vite.config.ts`, stage it in `scripts/native-modules.mjs` with
pinned checksums, and keep the app working when it cannot load. After changing runtime dependencies, run
`pnpm licenses:notices` and commit the updated `THIRD_PARTY_NOTICES.md`.

## Commits

- Follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`,
  `docs:`, `chore:`, `refactor:`, `test:`, `ci:`.
- Sign off every commit (`git commit -s`) to certify the
  [Developer Certificate of Origin](https://developercertificate.org/).

## Contributor License Agreement

Before we can merge your first pull request you need to sign the [CLA](CLA.md). The CLA
Assistant bot comments on your PR with instructions; signing takes one comment and covers all
future contributions.

**Why a CLA?** Burrowly's core is GPL-3.0-or-later and always will be. The CLA lets the
maintainers also offer an optional commercial edition with enhanced features (see
[FEATURE_POLICY.md](FEATURE_POLICY.md)), which funds development. It does not let anyone take
away the GPL license on code you contributed.

## Plugins and licensing

Burrowly has a plugin API (`packages/plugin-api`). The policy on which licenses third-party
plugins may use relative to the GPL core is **still being drafted** and will be reviewed by a
lawyer before 1.0. Until it is published here, please ask in an issue before building a plugin
under a non-GPL license.
