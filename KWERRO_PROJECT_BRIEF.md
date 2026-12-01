# Kwerro: Project Brief for AI-Assisted Development

> **How to use this file:** Give it to your AI coding assistant at the start of the project (paste it into the first message, or save it as `AGENTS.md` / `CLAUDE.md` in the repo root). It is the source of truth for goals, stack, architecture, rules and the build order. Update it as decisions change.

---

## 1. Project summary

**Kwerro Studio** (Kwerro for short) is a free, open-source, cross-platform desktop GUI client for MongoDB. It aims to offer the everyday power of commercial tools (browse, query, aggregate, edit, import/export, analyze) with **no artificial restrictions** on basic features.

- **Tagline:** *Kwerro Studio: a free, open-source GUI for MongoDB.*
- **Platforms:** macOS, Windows, Linux, from **one codebase**.
- **Business model:** open core. All basic features are free forever. A future **Pro** edition may add *enhanced* features only (see section 4).
- **Audience:** developers, DBAs, analysts and QA engineers who work with MongoDB daily.

---

## 2. Tech stack (decided)

| Layer | Choice | Notes |
|---|---|---|
| Shell | **Electron** | Consistent rendering on all three OSes |
| Language | **TypeScript** (strict mode) | Everywhere: main, preload, renderer |
| UI | **React** | Function components and hooks only |
| Build tooling | **Vite** (via `electron-vite` or Electron Forge's Vite template) | Fast dev and HMR |
| Packaging | **electron-builder** | `.dmg`, NSIS/MSI, AppImage, `.deb`, `.rpm`; Flatpak later |
| Package manager | **pnpm** | Workspaces for the monorepo |
| DB driver | Official **`mongodb` Node.js driver** | Runs in the **main process only** |
| BSON/JSON | `bson` package with **Extended JSON (EJSON)** | Preserve `ObjectId`, `Date`, `Decimal128`, etc. |
| Code editor | **Monaco Editor** | Query, shell and aggregation editing |
| State | **Zustand** (UI state) + **TanStack Query** (async data) | Keep it simple |
| UI components | **Radix UI** primitives + **Tailwind CSS** | Accessible, themeable (light/dark) |
| Tables/trees | **TanStack Table** + **react-virtuoso** or **react-window** | Virtualize large result sets |
| Validation | **Zod** | Validate all IPC payloads |
| Testing | **Vitest** (unit), **Playwright** (E2E with Electron) | Plus a local MongoDB for integration tests |
| Lint/format | **ESLint** + **Prettier** + `tsc --noEmit` in CI | |
| CI | **GitHub Actions** | Build and test on macOS, Windows and Linux runners |

Let the assistant propose current stable versions at scaffold time. Do not hard-pin versions from memory.

---

## 3. License and legal rules

### License
- **GPLv3** for the open-source core (`GPL-3.0-or-later` SPDX identifier).
- A **CLA** (Contributor License Agreement) is required for outside contributions so the maintainer can ship a proprietary Pro edition. **Set up the CLA bot before accepting the first external PR.**
- Every source file gets an SPDX header:

```ts
// SPDX-License-Identifier: GPL-3.0-or-later
```

### Hard rules for the AI assistant
1. **Never copy code, assets, icons, text or UI layouts from Studio 3T, Robo 3T, MongoDB Compass, NoSQLBooster, Navicat, DBeaver, TablePlus or any other product.** Features may inspire us. Implementations and visual design must be original.
2. **Do not use the names "Studio 3T", "Compass", "Robo" or "Mongo"/"MongoDB" as the start of any product name.** Use "for MongoDB" descriptively only.
3. **Do not use MongoDB's leaf logo or a green-and-brown palette.** Kwerro needs its own visual identity.
4. **Dependency licenses must be compatible with GPLv3 and the Pro plan.** Allowed: MIT, BSD, ISC, Apache-2.0, MPL-2.0 (with care), LGPL (dynamic linking only). **Not allowed:** GPLv2-only, AGPL, SSPL, BSL, proprietary or "source-available" licenses. Run `license-checker` (or similar) in CI and fail on disallowed licenses.
5. Keep a `THIRD_PARTY_NOTICES.md` generated from the dependency tree.

---

## 4. Open/Pro boundary (the feature policy)

Principle (publish as `FEATURE_POLICY.md` on day one):

> **Anything a single developer needs day to day is free forever.**

### Always free (community edition)
- Connections: URI, form-based, **TLS/SSL, SSH tunnel**, SRV, replica sets, auth mechanisms (SCRAM, X.509, LDAP, Kerberos, AWS IAM where the driver supports it), saved connections and folders
- Browse databases, collections, views, indexes, documents (tree, table and JSON views)
- Query: filter, projection, sort, skip/limit, JSON/shell editor, query history, many queries in the editior at the same time, each query can be run seperately and see results below in tab. 
- auto save the query window to session files, each session can be given a name and saved, upon opening the UI show all sessions to open from, auto save sessions with name Unnamed-1, 2 ...
- upon opening a session connect to the previously used connections based on the open tab.
- Visual query builder and **aggregation pipeline builder** (stage by stage, with live preview)
- Built-in **MongoDB shell** (mongosh-compatible behavior)
- CRUD: insert, edit, clone, delete documents, bulk operations
- Import/export: JSON, CSV, BSON; collection and database dump/restore
- Index management, **explain plans** (visual), schema analysis
- Data compare (basic), GridFS browser, user and role viewer
- Themes, keyboard shortcuts, tabs and workspaces on a single machine

### Candidate Pro features (enhanced only, never basics)
- Team sync of connections, queries and snippets; shared workspaces
- AI assistant and natural-language-to-query
- Data masking, advanced audit and compliance exports
- SSO and enterprise policy management
- Scheduled and automated tasks, CLI/CI automation
- Advanced data migration and cross-database sync
- Priority support

**Architecture consequence:** Pro must be a **separate, proprietary package** loaded through a **plugin API**. The core never contains Pro code, and the core never checks a license key to disable basic functionality.

---

## 5. Architecture

### Process model (security-critical)

```
┌───────────────────────────── Electron ─────────────────────────────┐
│  Renderer (React UI)          Preload (contextBridge)    Main      │
│  - no Node access      ◄───►  - typed, minimal API  ◄──► - MongoDB  │
│  - no direct DB access        - Zod-validated IPC        - keychain │
│                                                          - plugins  │
│                                                          - updater  │
│                                                              ▲      │
│                                    Zod-validated operations  │      │
│  Shell host (utilityProcess, one per shell tab)              │      │
│  - worker thread running QuickJS (WebAssembly)  ─────────────┘      │
│  - no Node access for user code, no DB, no credentials              │
└─────────────────────────────────────────────────────────────────────┘
```

**Electron hardening (mandatory):**
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` for renderers
- A strict **Content-Security-Policy**; no remote code loading; no `eval`
- Expose only a narrow, typed API from preload via `contextBridge`; **never** expose `ipcRenderer` directly
- Validate every IPC message in the main process with Zod
- Block navigation and `window.open` to untrusted origins; open external links via `shell.openExternal` with an allowlist of schemes
- Store credentials with Electron's **`safeStorage`** (OS keychain-backed). **Never** store passwords or URIs with credentials in plain text
- Never log connection strings, passwords or document contents
- Keep Electron up to date; treat security releases as high priority

### Repository layout (pnpm monorepo)

```
kwerro/
├─ apps/
│  └─ desktop/                  # Electron app
│     ├─ src/main/              # main process (windows, IPC handlers, services)
│     ├─ src/shell-host/        # the shell's sandbox: utility process + QuickJS worker
│     ├─ src/preload/           # contextBridge API
│     └─ src/renderer/          # React UI
├─ packages/
│  ├─ core/                     # pure TS: connection mgmt, query engine wrappers, EJSON utils
│  ├─ plugin-api/               # public plugin interfaces (stable, versioned)
│  ├─ shell/                    # the shell's API inside QuickJS (the prelude)
│  ├─ ui/                       # shared React components + design tokens
│  └─ shared/                   # types, Zod schemas, IPC contracts
├─ docs/
├─ scripts/
├─ .github/workflows/
├─ LICENSE                      # GPL-3.0
├─ CLA.md
├─ CONTRIBUTING.md
├─ FEATURE_POLICY.md
├─ TRADEMARK.md
├─ THIRD_PARTY_NOTICES.md
├─ CODE_OF_CONDUCT.md
├─ SECURITY.md
└─ AGENTS.md                    # this file (or a copy)
```

### Key design rules
1. **Typed IPC contract in `packages/shared`** is the single source of truth. Renderer and main both import it.
2. **The renderer never touches MongoDB.** All DB work is in main-process services behind IPC.
3. **Stream, don't load.** Use cursors with batching and pagination; virtualize UI lists; never pull a whole collection into memory.
4. **Long-running operations** (import, export, dump, index builds) run as cancellable jobs with progress events, off the UI thread (worker threads or utility processes).
5. **Preserve BSON types** end to end. Use EJSON (relaxed vs canonical modes) when moving data across IPC. Never round-trip through plain `JSON.stringify`.
6. **Destructive actions** (drop, delete many, update many) require explicit confirmation, show an affected-count preview where possible, and support a **read-only connection mode**.
7. **Everything is cancellable** and has timeouts. Network failures must surface clear, actionable errors.

### Plugin architecture (build it from the start)
- `packages/plugin-api` defines extension points: **sidebar panels, tab types, toolbar and context-menu commands, importers/exporters, theme packs, and background tasks**.
- Plugins are loaded by the main process from a plugins directory and register contributions through a versioned manifest (`plugin.json`).
- The core app itself is built on this same API where practical (dogfooding), which keeps the boundary honest.
- Document a clear **plugin license policy** in `CONTRIBUTING.md` (what may link against the GPL core), and have a lawyer review it before launch.

---

## 6. Feature roadmap (build order)

Work in small vertical slices. After each milestone the app must run, be tested, and be committed.

### Milestone 0: Foundation ✅ (completed 2026-10-30)
- [x] Monorepo scaffold, TypeScript strict, ESLint, Prettier, Vitest
- [x] Electron app boots with a hardened main/preload/renderer setup
- [x] Typed IPC with Zod validation, with an example round trip (the example, `system:ping`, was removed on 2026-12-01: every feature uses the bridge now)
- [x] CI builds on macOS, Windows and Linux
- [x] Repo hygiene files create/fill/update: LICENSE, CLA bot, CONTRIBUTING, FEATURE_POLICY, SECURITY, .gitignore, README.md, Makefile for building and running project.

> Milestone 0 notes: TypeScript is pinned to 6.0.x because typescript-eslint does not yet support TS 7; Vitest is on 4.x because Vitest 5 does not support odd-numbered Node releases. Tailwind, Radix, Zustand, TanStack and Monaco will be added with the milestones that first need them. The CLA text (`CLA.md`) is a draft pending legal review, and the CLA bot needs a `cla-signatures` branch before the first external PR.

### Milestone 1: Connect ✅ (completed 2026-10-30)
- [x] Connection manager UI: add, edit, delete, test, folders and colors
- [x] URI and form modes; TLS options; **SSH tunnel**
- [x] Credential storage with `safeStorage`
- [x] Connection status, auto-reconnect, clear error messages
- Auth mechanisms in this milestone: SCRAM, X.509 and LDAP (PLAIN). Kerberos and AWS IAM follow in Milestone 3.

> Milestone 1 notes:
> - **Storage.** Profiles live in `connections.json` and secrets in `secrets.json` (encrypted with `safeStorage`) in the app's user data folder. Listing connections reads only which secrets exist, so it never prompts the keychain.
> - **Linux without a keyring.** Electron falls back to a fixed key there (`basic_text`). Kwerro still saves secrets but shows a warning banner. If encryption is unavailable altogether, secrets are never saved and are asked for when connecting.
> - **Editing.** The form is the single source of truth; the connection-string mode is a view over it. Pasted credentials go to secure storage and are never shown again.
> - **SSH tunnels.** These use `ssh2` plus a local SOCKS5 proxy (loopback only, random credentials) that the driver dials every server through. That covers replica sets, sharded clusters and `mongodb+srv`, which a single port forward cannot. The `socks` package provides the driver's SOCKS5 support.
>   - The bastion's host key is pinned on first use, and a changed key must be trusted explicitly.
>   - A dropped SSH connection is re-opened on the driver's next attempt.
>   - ssh2's optional native addons are not built or bundled; it uses its pure-JS crypto.
> - **Errors and recovery.** Errors are classified into stable codes with a translated, actionable message each, and the technical detail is redacted. The driver reconnects by itself, and the UI shows `reconnecting` while no server is reachable.
> - **New dependencies:** `mongodb`, `mongodb-connection-string-url`, `ssh2`, `socks`, Tailwind CSS, Radix, TanStack Query, Zustand and (dev only) `mongodb-memory-server`.
> - **New IPC.** The `connections:*` channels, the `connections:state-changed` push event and `dialog:open-file`. The file dialog is shown by main, and only the chosen path is returned.
> - **Tests.** Unit tests (Vitest), integration tests against real `mongod` and an in-process SSH server (`pnpm test:integration`), and Playwright E2E tests, including the full flow through the UI.
> - **Not in this milestone:**
>   - Enforcing read-only mode (the flag is stored and shown; enforcement arrived with Milestone 5).
>   - Kerberos and AWS IAM (Milestone 3).
>   - Component-level renderer tests (would need jsdom and Testing Library).
> - **Platforms.** Developed and verified on macOS. Windows and Linux rely on the CI matrix, and SSH agent auth via Pageant on Windows has not been tried by hand.

### Milestone 2: Browse ✅ (completed 2026-10-30)
- [x] Sidebar tree: connections → databases → collections/views
- [x] Collection tab: document list with **tree, table and JSON views**, pagination, virtualization
- [x] Collection stats, indexes list, validation rules view

> Milestone 2 notes:
> - **Main process.** A `BrowseService` reads through the live client that `ConnectionService` owns and never opens connections of its own. Every operation has a server-side time limit (30 s by default).
> - **Errors.** Driver errors map to stable codes (`NOT_CONNECTED`, `UNAUTHORIZED`, `TIMEOUT`, `CANCELLED`, `UNAVAILABLE`, `DATABASE_ERROR`). Only numeric codes are logged, never server messages, which can quote document values.
> - **Transport.** Each document crosses IPC as its own string of canonical Extended JSON, built with the `bson` that `mongodb` re-exports. Values are not promoted, so Int32, Int64, Double, Decimal128, binary subtypes and regex flags survive.
>   - The renderer reads these strings with a small value model in `packages/core` (`parseCanonical`, `leafText`, `toJsonLines`). It needs no `bson` and keeps numbers as exact text.
> - **Paging.** Pages use skip and limit, and fetch one extra document to know whether more follow.
>   - `_id` is always added as the last sort key, so documents with tied sort keys are never repeated or skipped across pages.
>   - Sort crosses IPC as ordered `[field, direction]` pairs, because JavaScript objects move integer-like keys first.
>   - A page stops early once its JSON passes about 16 MB, always sending at least one document. "Previous" returns to where the earlier page really started.
> - **Cancelling.** The renderer chooses a request ID for `find`, `count` and `collection-stats`. When TanStack Query abandons a query (the tab moved on or closed), the renderer calls `browse:cancel`, which aborts the operation through an AbortSignal (the driver marks this option experimental).
> - **Counts.** Collections use the metadata estimate, shown as "about". Views and time-series collections are counted exactly within 5 s, otherwise the total is left out.
> - **Sharing one page.** The tree, table and JSON views all render the same parsed page from TanStack Query, so switching views never refetches. Pages no longer shown are dropped from memory after 15 s.
> - **Virtualization.** Uses `@tanstack/react-virtual` (pinned to 3.14.20).
>   - The sidebar tree and the document tree are virtualized lists that follow the WAI-ARIA tree pattern, sharing a `useTreeNavigation` hook.
>   - The table is virtualized in both directions, with up to 500 columns.
>   - The JSON view is virtualized by line, so one huge document scrolls as smoothly as many small ones.
> - **Sorting.** Clicking a table header sorts by that field; Shift-click builds a multi-field sort.
> - **Collection details.**
>   - Statistics come from `$collStats` `storageStats`, summed per shard for sharded collections.
>   - Indexes come from `listIndexes`, plus usage from `$indexStats` when the user may read it.
>   - Validation rules, other options and view definitions come from `listCollections`.
>   - Each panel loads and fails on its own, so a missing privilege only affects that panel.
> - **Listing for limited users.** Databases are listed with `authorizedDatabases`, and collections with `nameOnly` plus `authorizedCollections`, so users with narrow roles still see what they may read. On a database where the user has no privileges at all, the server refuses to list collections, and the tree says so.
> - **New dependency:** `@tanstack/react-virtual` (MIT).
> - **New IPC:** `browse:list-databases`, `browse:list-collections`, `browse:find`, `browse:count`, `browse:cancel`, `browse:collection-stats`, `browse:list-indexes` and `browse:collection-options`. All are read-only request/response channels; there are no new push events.
> - **Tests.**
>   - Unit tests for the value model, paging and sort state, tree and table models, and the conversion of server answers.
>   - Integration tests against real `mongod`: every BSON type, paging through 100,000 documents with tied sort keys, page size limits, cancellation, users with limited roles, and stats, indexes and validation.
>   - Playwright E2E tests for the browse flow, keyboard navigation, all three views, the info panels, and a 100,000-document budget: first page within 3 s, and only a window of rows in the DOM in every view.
> - **Known limitations:**
>   - Field names that look like integers (such as `"2"`) are displayed before other fields. This happens because the driver turns each document into a JavaScript object in the main process. Values are not affected. Keeping exact order would mean walking the raw BSON; that is left for later.
>   - Very deep pages of very large collections are slow, because skip pagination scans past every skipped document. Keyset paging could follow with the query work in Milestone 4.
>   - Atlas Search indexes are not listed.
>   - Memory use is not yet tracked in CI.

### Milestone 3: Enterprise authentication ✅ (completed 2026-10-31)
- [x] **AWS IAM** (`MONGODB-AWS`): access keys, session tokens, AWS profiles/SSO and instance or task roles, via `@aws-sdk/credential-providers` (pure JS; mind the bundle size)
- [x] **Kerberos** (`GSSAPI`): service name, realm and canonicalization options, via the native `kerberos` module
- [x] Packaging support for native modules: rebuild for Electron's ABI on every platform and architecture (including the universal macOS build), externalize them from the Vite bundle and unpack them from the asar
- [x] Tests: option and URI building in CI; manual or nightly verification against an Atlas cluster with IAM and a MongoDB Enterprise server with a KDC, since neither runs in CI

> Split out of Milestone 1: both need infrastructure that the core connection work does not (a native module and a large SDK), and neither can be tested end to end against the community server used in CI.

> Milestone 3 notes:
> - **Profile model.** `auth.aws` holds the credential source (`default` chain, named `profile`, or `accessKeys`) and `auth.kerberos` holds how to get a ticket (`ticket` or `password`). Both are optional; when absent the defaults apply.
>   - The AWS access key ID is the `username`. The AWS secret key and the Kerberos password reuse the `password` secret; the session token stays the `awsSessionToken` secret. Nothing new is stored in plain text.
>   - A connection string cannot say where AWS credentials come from or that Kerberos uses a password. Pasting one with the same mechanism keeps these from the form.
> - **AWS IAM.** The mongodb 7 driver refuses AWS credentials in the URI, so they go in through `AWS_CREDENTIAL_PROVIDER`.
>   - Kwerro builds the provider per source: the SDK's default chain, `fromIni` for a named profile (so environment keys do not override the chosen profile), or the saved keys.
>   - Credentials are looked up once before connecting, so a missing profile or an expired SSO session is reported without contacting the server, and cached for the driver until 5 minutes before they expire.
>   - The SDK is bundled. Its SSO, STS and sign-in clients are lazy chunks (about 570 KB in `out/main/chunks`).
> - **Kerberos.** `kerberos` is an optional native module (Node-API, so no Electron rebuild).
>   - It is loaded only when a GSSAPI connection or the editor needs it. A build or platform where it cannot load still runs; only GSSAPI reports `KERBEROS_UNAVAILABLE`, with a fix for the cause (not in this build, missing system library on Linux, other).
>   - **Password sign-in is Windows-only.** The module reads a user and password only in its SSPI (Windows) build; on macOS and Linux it ignores them and uses the ticket cache. The editor offers the option only on Windows, and elsewhere a saved password mode gives `KERBEROS_PASSWORD_UNSUPPORTED` instead of signing in as whoever holds the cached ticket.
>   - The driver passes Kerberos library errors through as plain errors with only a GSSAPI message. Kwerro labels them `KERBEROS_FAILED`, only for GSSAPI and only from the connect step.
> - **Packaging.** `kerberos` is the only module left outside the Vite bundle.
>   - `scripts/native-modules.mjs stage` puts it in `apps/desktop/native/<platform>-<arch>/` for each packaged architecture, from the release prebuilds checked against pinned SHA-256 sums, or compiled with node-gyp where there is none (Windows on Arm). electron-builder copies it into the app and unpacks `*.node` from the asar.
>   - The macOS prebuild is already universal, so the universal build merges cleanly.
>   - CI stages with `--strict` and then runs `scripts/check-packaged-native.mjs`, which loads the module inside each packaged app.
>   - The `.deb` recommends `libgssapi-krb5-2`; Fedora and RHEL always have `krb5-libs`.
> - **New dependencies:** `kerberos` 7.0.0 (Apache-2.0, optional, native) and `@aws-sdk/credential-providers` 3.1152.0 (Apache-2.0, bundled), both pinned exactly.
> - **New IPC:** `connections:auth-support`, read-only: whether Kerberos can load here, why not, and whether password sign-in is offered.
> - **New error codes:** `AWS_CREDENTIALS_NOT_FOUND`, `AWS_SSO_LOGIN_REQUIRED`, `AUTH_MECHANISM_UNAVAILABLE`, `KERBEROS_UNAVAILABLE`, `KERBEROS_FAILED` and `KERBEROS_PASSWORD_UNSUPPORTED`, each with a translated message and fix.
> - **Redaction.** Error details and logs also strip AWS access key IDs and `AWS_SESSION_TOKEN` values. Tests check that no key, secret, token or principal password appears in any detail or log line.
> - **Tests.**
>   - Unit tests for the profile model, URI building, the credential providers (with the real SDK against temporary AWS config files), error classification, the module check and the editor model.
>   - Integration tests against real `mongod` with the real SDK and the real Kerberos library (empty ticket cache): what reaches the server, single credential lookups, every error code, and no secret in details or logs.
>   - E2E tests: the bundled SDK and the native module inside Electron, and setting up both methods in the editor.
>   - `tools/kerberos-lab`: a Docker realm (MIT KDC) and Kerberos-enabled MongoDB Enterprise for real sign-in by hand, plus an opt-in integration test (`KWERRO_KERBEROS_LAB=1`). Real sign-in verified on macOS: in development, in the built Electron app, in the packaged arm64 app, and in the universal app's x64 half under Rosetta.
>   - Checklist for what CI cannot cover: [docs/manual-testing/enterprise-auth.md](docs/manual-testing/enterprise-auth.md).
> - **Not verified yet:**
>   - AWS IAM against a real Atlas cluster (checklist A1–A10).
>   - Kerberos on Windows, including password sign-in, and on Linux packages (checklist K8–K11).
>   - Windows on Arm compiling `kerberos` in CI, and the packaged-module check on the Linux and Windows runners. If Windows on Arm cannot compile it, that build ships without Kerberos and says so.

### Milestone 4: Query ✅ (completed 2026-10-31)
- [x] Query editor on the collection tab with filter, projection, sort, skip and limit, edited in Monaco, with autocomplete (field names from a sampled schema). Two modes over the same query:
  - [x] **Fields mode** (default): one editor per part. The filter is always visible and grows to about 8 lines; projection, sort, skip and limit sit in a collapsible Options row with a one-line summary.
  - [x] **Script mode**: one multi-line editor for a shell-style chain, e.g. `db.users.find({…}, {…}).sort({…}).skip(0).limit(50)`. Only `find`, `projection`, `sort`, `skip` and `limit` are accepted, with literal arguments; anything else (`drop()`, `forEach(…)`) is a syntax error. Nothing is evaluated as JavaScript. Other methods come in Milestone 6.5.
  - [x] A Fields | Script toggle on each tab. Fields → Script writes the chain; Script → Fields parses it and is refused, with the error shown, if the script does not parse.
  - [x] Opening from the sidebar tree: click or Enter opens Fields mode; the context menu (right-click, Shift+F10 or the Menu key) offers "Open with query script". On a collection that is already open, it switches that tab to Script mode (one tab per collection).
  - [x] Several queries in one script, on any collection of the tab's database (`db.orders.find(…)`, `db.getCollection("…")`, `db["…"]`; a bare `find(…)` reads the tab's collection). Ctrl/Cmd+Enter runs the query at the cursor or every query a selection touches; **Run All** (Ctrl/Cmd+Shift+Enter) runs them all, up to 20.
  - [x] Results in tabs below the editor, one per query, named after the query, with the whole query on hover. Each keeps its own paging and sort, and can be closed.
- [x] Query history and saved queries
- [x] Result export (JSON/CSV) from a query

> Milestone 4 notes:
> - **Query syntax.** Our own recursive-descent parser in `packages/core`, with no dependency and no `eval`:
>   - JSON relaxed as typed in a shell: unquoted and dotted keys, single quotes, trailing commas, comments.
>   - Extended JSON wrappers, regex literals, and shell helpers such as `ObjectId("…")`, `ISODate("…")`, `NumberLong("…")` and `UUID("…")`, with literal arguments only.
>   - Numbers become Int32 when they fit, else Int64 from the exact text, else Double.
>   - The query text crosses IPC and main parses it again; it never takes a parsed query from the renderer. Nested documents with integer-like keys become a `Map` in main, so their key order is kept.
>   - ESLint now forbids `eval` and `new Function` everywhere.
> - **Errors.**
>   - Syntax errors are underlined as you type and give a line and column; a query with errors is not run.
>   - When the server refuses a query (codes 2, 9, 14, 139, 168 and `Location*`), the error is `INVALID_QUERY` with the server's own message, shortened to 300 characters. This is the one exception to "server messages are never shown". Query text and server messages are never logged.
>   - Fixed a Milestone 2 bug: with values not promoted, the driver reports error codes as Int32, so time-outs were reported as `DATABASE_ERROR`.
> - **Monaco** (`monaco-editor` 0.57.0, MIT, pinned exactly) is bundled, with no CDN, and loaded lazily as its own chunk.
>   - Its worker runs under the existing CSP (`worker-src 'self'`), so the CSP did not change.
>   - The suggestion list needs `editor/contrib/suggest/browser/suggestController` and snippets need `features/snippet/register`; `features/suggest/register` alone loads only inline completions.
>   - Each editor uses `addAction`, not `addCommand`, because commands are global and would run in the last editor made.
>   - Minification stays off for now, by decision, so the Monaco chunk is about 5.9 MB.
> - **Tab state.** The tab keeps:
>   - `draft`: the Fields text, typed but not yet run.
>   - `script`, `editorMode`, and the query run (`applied`, plus the sort as pairs).
>   - `results`: the script's result tabs, with `activeResult` and `resultSource` (the collection the shown result reads).
>   - `runId`, which is part of the cache keys, so running the same query again always fetches fresh results.
>   - Header clicks write the sort into the Fields draft, or into the script's `.sort(…)` when the script holds one query.
> - **Paging and counting.** Skip paging stays; keyset paging was rejected because of type bracketing, arrays and mixed `_id` types. The last page of 100,000 filtered documents loads in 17–38 ms.
>   - A query's skip and limit bound both the count and the pages.
>   - With a limit but no filter, the total is the collection estimate cut to the limit, shown as "of about N".
>   - Views and time-series collections queried from a script are recognised from the database's collection list, so they are counted exactly.
> - **Autocomplete.** Field names come from a `$sample` of 1,000 documents (5 s and 32 MB limits). The sample returns field paths and type counts only, never values.
>   - The sample is taken when an editor first gets focus, kept for 5 minutes, and taken again by Refresh; until then, the fields of the page on screen are used.
>   - Each script query completes the fields of the collection it names, sampled on first use.
>   - Autocomplete also offers query operators, BSON helpers, `$type` names, collection names after `db.`, and chain methods.
> - **History and saved queries.**
>   - Both live in `queries.json` (readable by the user only) in the user data folder, kept by a `QueryStore` in main that runs one operation at a time.
>   - **Recording.** A run's first page carries the query as written (`recordHistory` on `browse:find`), and main records it only once the page has been read. Empty Fields queries, refused queries and header re-sorts are not recorded.
>   - A script query is filed under the collection it reads.
>   - **History limits.** Newest first, and running a query again moves it to the top. 50 per collection and 1,000 in all; queries over 16 KB are not kept, and the oldest history goes first to keep the file under 8 MB.
>   - **Saved queries.** Kept by name, and saving a name again replaces it. 200 per collection; they are never dropped to make room.
>   - Save keeps the Fields query, or in Script mode the whole script (up to 64 KB).
>   - Picking a query never runs it. A Fields query, or a one-query script on the tab's collection, fills the fields; anything else is added below the script, with the cursor on it.
>   - **"Remember query history"** is a new connection setting, on by default (older profiles read as on). Turning it off forgets that connection's history; deleting a connection forgets its history and saved queries.
> - **Export.**
>   - Exports every document the shown query selects, not just the page, in its sort order. Main shows the Save dialog (starting in Downloads) and the renderer never names a path.
>   - **JSON** is an array with one document per line, as relaxed or canonical Extended JSON.
>   - **CSV** has one column per field path across all documents; arrays and other BSON types are written as relaxed Extended JSON. Formula protection is on by default. CSV is written in two passes through a temporary file, so memory holds only the column names.
>   - Streams with backpressure: 100,000 documents (a 200 MB file) export in about a second, with under 64 MB of heap growth.
>   - Files are written as `.partial` and renamed when complete, so cancelling or a failure leaves no file. Exported files are readable by the user only.
>   - 10-minute server-side time limit, at most two exports at once, with progress events.
>   - Exports run in the main process, not a worker or utility process (design rule 4), so they can reuse the connection's live client; they stream and never block on a whole result.
> - **New dependency:** `monaco-editor` 0.57.0 (MIT).
> - **New IPC:**
>   - `query:sample-schema`, `query:history-list`, `query:history-delete`, `query:saved-list`, `query:saved-save`, `query:saved-delete`, `export:start` and `export:cancel`.
>   - The push event `export:progress`.
>   - `browse:find` gains `query` and `recordHistory`; `browse:count` gains `query`.
>   - New error code `INVALID_QUERY`.
>   - Handlers now receive the parsed request, so schema defaults apply.
> - **New UI pieces:** `ContextMenu` and `Popover` in `@kwerro/ui`, built on the Radix package already in use.
> - **Tests.**
>   - Unit tests for the parser, script grammar, completion, query state, history store, export cells and handlers.
>   - Integration tests against real `mongod` for every BSON type in filters and exports, sampling, cancellation and time limits, refused queries, that only reads reach the server, and 100,000-document exports with bounded memory.
>   - Playwright E2E tests for both editor modes, the context menu, running at the cursor, autocomplete, cross-collection result tabs, history and saved queries, and export to temporary files. The E2E tests stub main's Save dialog through `app.evaluate`; there is no test backdoor in the app.
> - **Known limitations:**
>   - DBPointer cannot be used in a query: the driver's `bson` writes `$dbPointer` as a DBRef document, so main refuses it.
>   - Filters with `$where` have no count, because counting runs as an aggregation, where the server refuses `$where`.
>   - Field names that look like integers are still shown first (see Milestone 2).
>   - CSV uses CRLF line endings without a byte-order mark, so Excel may need the file imported as UTF-8.
>   - A setting for the default mode on click can come with Milestone 10.
>   - Not verified by hand on Windows and Linux; those rely on CI.
>   - Named query sessions that are saved and reopened (section 4) are not part of this milestone.

### Milestone 5: Edit ✅ (completed 2026-11-01)
- [x] Inline and form-based document editing with BSON type awareness
- [x] Insert, clone, delete; bulk update and delete with preview and confirmation
- [x] Undo support where possible (session-level)
- [x] Read-only connections enforced in the main process (deferred from Milestone 1)

> Milestone 5 notes:
> - **One write path.** A `WriteService` in `main/edit` makes every change. Before each write it reads the connection's saved profile again and refuses a read-only connection with `READ_ONLY`, before anything reaches the server, so switching a profile to read-only applies at once. An ESLint rule forbids the driver's write methods, and write commands passed to `db.command`, anywhere else in main. Milestone 6.5 reuses this service, the preview and confirmation flow, the cancel path and the error mapping.
> - **Text in, parsed in main.** The renderer sends documents, values and updates as text (shell syntax or Extended JSON). Main parses them again with the core parser and never evaluates them. A new literal writer in `packages/core` turns any value back into text that reads back to exactly the same type: `5` is an Int32, `5.0` a Double, Int64 is always `NumberLong("…")`.
> - **Saving an edit.**
>   - Main compares the document as the user read it with the edited version and writes only the paths that changed, with `$set` and `$unset`. Field names that dotted paths cannot reach (with a `.`, starting with `$`, or empty) are written whole at the top level by a pipeline with `$setField` and `$unsetField`. Nothing is replaced, so fields the user did not touch keep their exact bytes and order.
>   - Each changed path must still hold the value and type the user started from: a compare-and-set through `$getField`, `$literal` and `$type` in the update's filter. Changes others made to those paths are never overwritten; the outcome is `conflict` and the editor offers to reload. Changes to other fields are kept.
>   - A value holding a sub-document with integer-like field names cannot be compared exactly (see the Milestone 2 limitation), so replacing it whole is refused; fields inside it can still be edited.
>   - In-place edits need MongoDB 5.0 or later (`$getField`). Insert, delete and bulk changes work on older servers.
>   - A new `_id` needs its own confirmation. The edited document is inserted and the original deleted only while it is exactly as read: in one transaction on replica sets and sharded clusters; on a standalone server the copy is removed again if the original changed.
> - **Editing in the UI.**
>   - **Edit document…** opens the whole document, read again by `_id`, in Monaco. Ctrl/Cmd+S saves.
>   - In the tree: double-click, F2 or Enter on a value edits it in place with a type picker. Delete removes a field or item. The context menu (right-click, Shift+F10 or the Menu key) renames fields, adds fields and array items, saves or discards a document, edits, clones and deletes. In the table, double-click a top-level value.
>   - In-place changes are staged per document and saved together. Changed rows are highlighted, and a strip offers Save all and Discard all and explains conflicts. Closing a tab with unsaved changes asks first.
>   - `_id` and shard key fields are not edited in place. Projected results are edited only through Edit document…, which reads the full document.
>   - Read-only connections and views hide every edit action; other reasons (no `_id`, old server, a skip or limit for bulk changes) show the action disabled with the reason.
> - **Insert, clone and delete.** Insert writes the document as typed; one without an `_id` gets a new ObjectId as its first field. Clone opens a copy without `_id`. Delete asks for confirmation and removes the document by `_id` with `findOneAndDelete`, keeping what it deleted for undo.
> - **Bulk changes.**
>   - Update (operators or a pipeline) and delete act on the shown result's filter. They are off when the query has a skip or limit.
>   - `edit:bulk-preview` returns how many documents match (unknown after 5 s, or with `$where`), the collection's size and five samples, and changes nothing. Main keeps the parsed change for five minutes under a preview id, and `edit:bulk-run` takes only that id, so exactly what was previewed runs, once.
>   - No filter, a filter matching as many documents as the collection holds, or an unknown count needs the collection's name typed as confirmation.
>   - Each run is tagged with a comment. Stop finds it with `$currentOp` and ends it with `killOp` (users may kill their own operations). The server-side limit is 5 minutes. A stopped or timed-out change says that what it changed so far stays changed. Results report matched and changed counts.
> - **Undo.** Main keeps a journal of this session's single-document changes in memory only: 100 entries or 32 MB, oldest first, forgotten when the connection disconnects or is deleted. Undo goes through the same compare-and-set as any edit, so it never overwrites a newer change; the outcome says `changed`, `gone`, `exists` (a deleted document's `_id` was reused) or `expired`. An Undo button follows each change, and a Changes list holds the session's changes. Bulk changes cannot be undone, and both their dialog and the list say so.
> - **Errors.**
>   - Duplicate keys, validation rules, views, capped and time-series collections, and shard keys map to `WRITE_REFUSED` with an explanation of what to do, plus the server's message shortened to 300 characters. As with refused queries, it is shown to the user and never logged.
>   - Logs keep only operation names, error codes and counts. Conflicts and missing documents are outcomes, not errors, because the renderer cannot read error codes.
> - **New IPC:**
>   - `edit:target-info`, `edit:update-document`, `edit:insert-document`, `edit:delete-document`, `edit:bulk-preview`, `edit:bulk-run`, `edit:cancel`, `edit:undo-list` and `edit:undo`. There are no new push events.
>   - New error codes `READ_ONLY`, `CONFLICT` (reserved; conflicts are reported as outcomes) and `WRITE_REFUSED`.
> - **No new dependencies**, and no change to the CSP or credential handling.
> - **New UI pieces:** `MenuItem.hint` for the reason an item is off. `Dialog` and `ConfirmDialog` return focus to where it was when they opened.
> - **Fixes along the way:**
>   - Cancelling an export right after it started could leave a `.partial` file behind.
>   - The Monaco editor could drop keys typed faster than the page re-rendered.
>   - E2E start-up gives `mongod` 60 s, for Windows runners.
> - **Tests.**
>   - Unit tests for the literal writer (every BSON type reads back exactly), the diff, path operations, typed value input, the update plan, the bulk parser, error mapping, the undo journal and the edit rules.
>   - Integration tests against real `mongod` (standalone and replica set): every type kept through edits, inserts and undo; only changed paths written, and stored field order kept (checked in the raw bytes); conflicts, including a change of type alone; unusual field names; `_id` changes with and without a transaction; validation, duplicate keys, views, capped and time-series collections; bulk previews, confirmation, single use, expiry, Stop (checked with `$currentOp`) and time limits; undo outcomes; and read-only connections sending no write command.
>   - Playwright E2E tests for the read-only notice, the document editor (conflict, reload, `_id` change), in-place editing in the tree and table, insert, clone and delete, bulk update and delete with confirmation by name, undo, and closing a tab with unsaved changes.
> - **Known limitations:**
>   - Sharded clusters, servers older than 5.0, and time-series and capped behaviour on other server versions are not covered by CI; see `docs/manual-testing/edit.md`.
>   - Moving fields in the editor does not reorder them on the server. A renamed or added field goes to the end, as the server applies these changes.
>   - Undoing the delete of a document with integer-like field names restores those fields first (see Milestone 2).
>   - A single-document write cannot be stopped once sent; it has a 30-second server-side limit.
>   - Table cells are edited with the mouse; keyboard users edit through the tree, which has every action. The JSON view has no context menu.
>   - Bulk updates show no "after" preview.
>   - Not verified by hand on Windows and Linux; those rely on CI.

### Milestone 6: Aggregation ✅ (completed 2026-11-01)
- [x] Stage-by-stage pipeline builder with live preview per stage
- [x] Raw JSON mode, export pipeline to code (Node, Python, Java, C#)

> Milestone 6 notes:
> - **Pipelines are text, never evaluated.** The core parser reads a pipeline as an array of stages, each an operator and a body, and knows where each one sits in the text. As one text, a stage that is off is written commented out with `//`, so commenting out a stage in raw text turns it off. Main parses the text again whatever the renderer checked. `$function`, `$accumulator` and `$where` pass to the server unchanged; their bodies are strings or the new `Code("…")` helper, since the parser reads no JavaScript.
> - **Reads cannot write.** Pipelines from the user reach the driver as reads only through `aggregateRead` in `main/aggregate/read-pipeline.ts`, which refuses `$out`, `$merge` (also nested, such as inside `$facet` or `$lookup`) and `$changeStream` before anything is sent. A new ESLint rule forbids `.aggregate()` with a pipeline not written out in the code anywhere else in main outside `main/edit`.
> - **Builder.** An Aggregation section on each collection tab, also opened from the sidebar's context menu. Stages are added, removed, moved (buttons, or Alt+Up/Down) and switched off and on; each has an operator picker and a Monaco editor. Reordering uses buttons, not drag and drop, so no dependency was added.
> - **Previews.**
>   - Each stage previews the first 10 documents the pipeline outputs up to it, once typing has paused for 400 ms, at most four at a time. Previews no longer wanted are cancelled through `browse:cancel`.
>   - A preview reads the whole collection by default; a switch limits it to the first 1,000 input documents. Disk use is off, with a 10 s server limit and a 4 MB budget; a stage that needs disk says to run the whole pipeline.
>   - A stage that does not parse is marked and the stages after it wait. A stage the server refuses shows the server's message, shortened and never logged, as for queries. A stage that writes is previewed by its input and never run.
>   - Autocomplete: `$match` bodies read as filters, `$sort` as sorts, `$project` as projections; `"$…"` strings complete field paths that follow each stage's output; keys inside expressions offer aggregation operators. Raw text completes stage operators where a stage starts.
> - **Raw mode.** Builder | Raw switches between the two. The raw text stays as written, comments included, until a stage changes in the builder. Switching to the builder is refused while the text does not parse, and comments that are not stages are counted and the user told they will be hidden.
> - **Running the whole pipeline.** Run (or Ctrl/Cmd+Enter) shows what the stages that are on output, in the tree, table or JSON view, read-only and unsorted by headers. Each page runs the pipeline again with `$skip` and `$limit`, with disk use allowed, a 30 s server limit and a 16 MB page budget. The total gives up after 5 s and shows as unknown.
> - **Pipelines that write.** A pipeline ending in `$out` or `$merge` runs only through `WriteService`.
>   - `edit:pipeline-preview` checks read-only first, then says where the pipeline writes, whether that collection exists and how many documents it holds, and how many the pipeline outputs (unknown after 5 s). It changes nothing. Main keeps the parsed pipeline for five minutes under a single-use id that `edit:pipeline-run` takes.
>   - Replacing an existing collection with `$out` needs its name typed; a new collection or any `$merge` needs one click.
>   - Runs allow disk use and stop after 5 minutes. Stop finds the run by its comment with `$currentOp` and ends it with `killOp`. A stopped `$out` leaves its target as it was; a stopped `$merge` keeps what it wrote, and both messages say so.
>   - The write must be the last stage, at the top level, with its target named as text.
> - **Export to code.** Our own generators in `packages/core` write the stages that are on as a program for each language's official driver (Node.js, Python, Java, C#), from parsed values so every BSON type is kept. Stages that are off are named by number in a comment, never by content. The connection string is read from `MONGODB_URI`, never written. Copy and Save send the pipeline's text to main, which writes the code again itself and puts it on the clipboard (Electron's, so no renderer permission changed) or in the file picked in main's Save dialog, written as `.partial` and renamed. Symbol, DBPointer and `undefined` values, and (for Node.js) dates outside JavaScript's range, are refused with a message.
> - **History and saved pipelines.** Kept in `pipelines.json`, apart from `queries.json`, so they do not crowd out queries and an older Kwerro still reads `queries.json`. The same limits apply (50 runs per collection, 1,000 in all, 200 saved per collection). A run is recorded, as the raw text with stages that are off, once its first page is read. History follows "Remember query history", and deleting a connection forgets its pipelines. Opening one never runs it. The query store's logic moved into a generic `TextStore` used by both; the query store's API and file are unchanged.
> - **Logging.** Operation names, error codes, stage, document and output counts, the write operator, and the export language. Never pipeline text, stage bodies, target names, values, server messages, code or file paths.
> - **New IPC:**
>   - `aggregate:preview`, `aggregate:run` (optionally recording history), `aggregate:count`, `aggregate:export-code`, `aggregate:history-list`, `aggregate:history-delete`, `aggregate:saved-list`, `aggregate:saved-save` and `aggregate:saved-delete`.
>   - `edit:pipeline-preview` and `edit:pipeline-run`. Cancel reuses `browse:cancel` and `edit:cancel`. There are no new push events.
>   - New syntax error codes `notAPipeline` and `notAStage`.
> - **No new dependencies**, and no change to the CSP or credential handling.
> - **Tests.**
>   - Unit tests for the pipeline parser and model, write-stage detection, field inference, stage completion, the code generators (every type in every language, whole programs), the pipeline and text stores, and the builder's state.
>   - A Node.js round trip runs generated code with the app's driver and compares its canonical Extended JSON with what main sends.
>   - Integration tests against a real `mongod`: previews and runs with limits, budgets, sampling, cancel and time limits; refusals of writing stages; pipelines that write, with confirmation, single use, expiry, Stop (checked with `$currentOp`), `$out` leaving its target unchanged on a time-out, and `$merge` into another database; and read-only connections sending no command, checked with command monitoring.
>   - Playwright E2E tests for the builder and its previews, raw mode, paged runs in each view, pipelines that write, export to code (clipboard and file), and history and saved pipelines.
> - **Known limitations:**
>   - Pipelines that write are not kept in history.
>   - `$documents` and other database-level stages are not offered in the builder; Script mode runs them with `db.aggregate` (Milestone 6.5). Atlas-only stages (`$search`, `$vectorSearch`) and `$merge` on sharded clusters are not covered by CI; see `docs/manual-testing/aggregation.md`.
>   - The Python, Java and C# output is checked against goldens in CI, but compiled against real drivers only by hand (the manual guide).
>   - A tab's pipeline is not kept across restarts until sessions are built; save it to keep it.
>   - Not verified by hand on Windows and Linux; those rely on CI.

### Milestone 6.5: Script methods ✅ (completed 2026-11-03)
Script mode (Milestone 4) runs more than `find`. The rules stay the same: every argument is a literal, nothing is evaluated as JavaScript, and each statement is parsed again in main. Each method gets a server-side time limit and can be cancelled. Each result opens in its own result tab, using the view that fits it: documents, one document, a list of values, a number, a write summary, an explain plan or a live stream. Anything that needs real JavaScript (variables, loops, `forEach`, functions) stays in the Shell (Milestone 7). Numbered 6.5 so later milestones keep their numbers; it builds on Milestone 5 (write confirmation, read-only enforcement) and Milestone 6 (pipeline results). The read-only groups can be built first.

- [x] **Reads on a collection:** `findOne`, `countDocuments`, `estimatedDocumentCount`, `distinct`, `count` (deprecated; run as `countDocuments` with a hint), `aggregate` (the pipeline in Script form; results as in Milestone 6).
- [x] **More `find` cursor options:** `hint`, `collation`, `comment`, `maxTimeMS`, `min`, `max`, `returnKey`, `showRecordId`, `allowDiskUse`, `batchSize`, `readPref`, `readConcern`, `noCursorTimeout`, `tailable` (capped collections), and `find(filter, projection, options)`. Also `count()`/`size()`/`itcount()` at the end of a chain (a number), and `toArray()`/`pretty()` (accepted, changing nothing).
- [x] **Explain:** `.explain()` and `.explain("queryPlanner" | "executionStats" | "allPlansExecution")` on `find`, `aggregate`, `count` and `distinct`, also written `db.coll.explain(…).find(…)`. Shown in a minimal plan viewer until the visual one of Milestone 9.
- [x] **Change streams:** `db.coll.watch(pipeline?, options?)` and `db.watch(…)`, shown as a live list that stops when its tab closes or on Stop, with a cap on how many events are kept.
- [x] **Collection information:** `getIndexes`, `getIndexKeys`, `stats` (and `dataSize`, `storageSize`, `totalIndexSize`, `totalSize`), `isCapped`, `latencyStats`, `getShardDistribution`, `getSearchIndexes`.
- [x] **Database information:** `db.getCollectionNames`, `db.getCollectionInfos`, `db.stats`, `db.version`, `db.serverStatus`, `db.hostInfo`, `db.getProfilingStatus`, `db.currentOp`, `db.aggregate` (database-level stages such as `$documents`, `$currentOp`, `$listSessions`), `db.getUsers`, `db.getRoles`, `db.getUser`, `db.getRole`.
- [x] **Commands:** `db.runCommand({…})` and `db.adminCommand({…})` for an allowlist of read-only commands (e.g. `ping`, `buildInfo`, `listCollections`, `collStats`, `dbStats`, `serverStatus`, `hostInfo`, `connectionStatus`, `getParameter`, `explain`). Other commands are refused and pointed to the Shell.
- [x] **Writes**, refused on read-only connections. Before running they show how many documents would be affected, and ask for confirmation as in Milestone 5:
  - `insertOne`, `insertMany`
  - `updateOne`, `updateMany`, `replaceOne` (update documents and aggregation-pipeline updates)
  - `deleteOne`, `deleteMany`
  - `findOneAndUpdate`, `findOneAndReplace`, `findOneAndDelete`
  - `bulkWrite`
  - The deprecated `insert`, `update`, `remove`, `save` and `findAndModify` run as their modern equivalents, with a hint.
- [x] **Indexes** (writes, same rules): `createIndex`, `createIndexes`, `dropIndex`, `dropIndexes`, `hideIndex`, `unhideIndex`; Atlas Search: `createSearchIndex`, `updateSearchIndex`, `dropSearchIndex`.
- [x] **Collections and databases** (writes, same rules): `db.createCollection` (with validators, capped, time-series and clustered options), `db.createView`, `db.coll.renameCollection`, `db.coll.validate`, `db.setProfilingLevel`, `db.killOp`. The destructive `db.coll.drop()` and `db.dropDatabase()` ask you to type the name to confirm.
- [x] Autocomplete, syntax checks, argument hints and hover help for every read method and option above, including where each one can appear in a chain.
- [x] The same for the write methods, indexes, collections and databases, and inside their arguments (update operators, index keys, a bulkWrite's operations).

> Milestone 6.5 notes (reads, built 2026-11-02 on `feat/milestone-6.5-script-reads`, PR #16):
> - **One method table.** `packages/core/src/query/script-methods.ts` lists every method Script mode accepts. For each one it records:
>   - where it may be called (on a collection, on `db`, or later in a chain)
>   - what each argument must be
>   - which options it takes, and what may follow it
>
>   The parser, autocomplete, argument hints and hover help all read this table. `LEFT_TO_SHELL` lists the names that belong to the Shell; using one gives the syntax error `leftToShell`, which says so.
> - **Nothing is evaluated.**
>   - The parser reads each statement into a typed `ScriptStatement`, and every argument is a literal in the Fields-mode grammar.
>   - Only the statement's text crosses IPC. Main parses it again, then maps the operation to one fixed function through a switch that covers every operation. No method is looked up by name from the user's text.
>   - `$function`, `$accumulator` and `$where` pass to the server unchanged.
>   - New syntax error codes: `notInChain`, `invalidOption`, `invalidOptionValue`, `expectedArray`, `expectedString` and `leftToShell`.
> - **Limits and cancelling.**
>   - Every method has a 30 s server-side limit. A statement's own `maxTimeMS` may lower it, never raise it.
>   - Each run has a request id, and `browse:cancel` aborts it, as for finds.
>   - `distinct`, `estimatedDocumentCount` and `listIndexes` run as `db.command` literals, because the driver's helpers for them take no abort signal.
>   - Lists returned by `script:run` stop at 16 MB of Extended JSON, and the result says it was cut short.
>   - The driver silently ignores Int32 values for `skip`, `limit`, `batchSize` and `scale`, so main converts them to plain numbers.
> - **Result tabs.** Each statement's result opens in the view that fits it: a number or value, one document (or none), a list of documents or of values, an explain plan, or a live stream.
>   - A `find` with cursor options pages like any find (through the new `script` field of `browse:find`, `browse:count` and `export:start`), so paging, sorting by header and export all keep the options.
>   - An `aggregate` pages like a pipeline in Milestone 6 (`aggregate:run` and `aggregate:count`).
>   - Bulk update and delete are off for finds with cursor options, and `returnKey`/`showRecordId` count as projected for editing.
>   - Only a plain find can switch to Fields mode.
> - **Find chains.**
>   - `count()` ignores skip and limit unless written `count(true)`, as in the shell. `size()` applies them.
>   - `itcount()` counts on the server instead of reading every document.
>   - `toArray()` and `pretty()` are accepted and change nothing.
>   - `batchSize`, `noCursorTimeout` and `tailable` are accepted but have no effect, because pages are read with their own short cursors. The editor fades them and says why.
>   - A deprecated `count(…)` runs as `countDocuments`, is struck through in the editor, and its result carries a notice.
> - **Aggregate.**
>   - Script pipelines read only through `aggregateRead`, which now also takes a `Db` for `db.aggregate`.
>   - A pipeline ending in `$out` or `$merge` must be run on its own, and goes to Milestone 6's write dialog through `edit:pipeline-preview`'s new `script` field. That write path is unchanged: read-only refusal, preview, confirmation, time limit and Stop.
>   - A write run never sends the statement's own `comment`, because the run keeps its `kwerro-pipeline:` comment so that Stop can find it.
>   - `db.aggregate` writes were refused here; the writes below run them through the same dialog.
>   - **Different from mongosh:** a `db.aggregate` whose first stage is `$currentOp` runs on `admin`, where the server requires it.
>   - Stages written as separate arguments (`aggregate({…}, {…})`) are not accepted; the stages go in one array.
> - **Explain.**
>   - `find` and `aggregate` are explained through the cursor's `explain` with the verbosity and the time limit. `count` and `distinct` use the `explain` command, written out in the code.
>   - Explaining a pipeline that writes is refused, never run, and never sent to the write dialog.
>   - `explainSummary` in `packages/core` reads the plans of the classic engine, the slot-based engine (`explainVersion` "2"), sharded clusters and pipelines with a `$cursor` stage. The viewer shows the stage tree with counts and times, the totals, a warning on a collection scan and the rejected plans, with the raw output a click away. Milestone 9's visual viewer replaced it, with `readExplain`.
> - **Change streams.**
>   - A `WatchService` in main opens `watch(…)` and `db.watch(…)` and pushes events in batches through `script:watch-events`, at most every 250 ms and at most 4 MB each. Its limits:
>     - 4 streams per connection
>     - a 1 s server wait per batch request
>     - 1,000 events waiting in main, oldest dropped and counted
>     - events over 1 MB sent in short form (what changed and where)
>     - one hour of running, then the stream stops and Restart reopens it
>   - The renderer keeps the newest 1,000 events and 32 MB.
>   - A stream ends on Stop, when its result or tab closes, on a new run or Reset, on reload, on disconnect, when what it watches is dropped or renamed, or on a server error. The status says which.
>   - Pipelines that write are refused, and a standalone server gets a message saying a replica set is needed.
> - **Information.**
>   - `stats()` returns one document, or one per shard, without `indexDetails` unless asked.
>   - `getShardDistribution()` gives sizes and document counts per shard, without chunk counts.
>   - `serverStatus`, `hostInfo` and `currentOp` results are shown and never logged.
>   - `db.getUsers`/`getUser`/`getRoles`/`getRole` never ask for credentials: `showCredentials` is not an option, and a `credentials` field the server returns anyway is removed in main. A test checks that no hash reaches the renderer.
> - **Commands.**
>   - `db.runCommand` and `db.adminCommand` (on `admin`) take only these commands: `ping`, `hello`, `buildInfo`, `hostInfo`, `connectionStatus`, `serverStatus`, `getParameter`, `listCollections`, `listIndexes`, `collStats`, `dbStats` and `explain`.
>   - Main checks each command by its name and by every field it holds, with its own rule per field. A command only qualifies as `explain` if it wraps a `find`, `count`, `distinct` or `aggregate` with no stage that writes.
>   - `"ping"` stands for `{ ping: 1 }`.
>   - Kwerro sets `maxTimeMS` on the commands that take it.
>   - Anything else is refused before anything is sent and pointed to the Shell. Command names outside the allowlist are never logged.
>   - Autocomplete offers no command names, because the allowlist lives in main.
> - **Lint guards** (extended, none loosened). In main, outside their one module:
>   - a `.command()` whose document is not written out in the code, or starts with a spread, is a lint error; only `run-command.ts` (and `main/edit`) may do this
>   - `.watch()` with a pipeline not written out is a lint error; only `watch-service.ts` may do this
>
>   The list of write commands now also has `profile`, `collMod`, `killOp`, `setParameter`, and the user, role and search-index commands.
> - **Only reads, proven.** Integration tests record every command sent (command monitoring) and check that every method in this PR sends only allowlisted reads, on read-only and on writable connections. `profile` is allowed only with `-1`, which only reads the level.
> - **History.** Script statements are recorded in `queries.json` once they have run (a find's first page, a result, or a stream that opened). Each is filed under the collection it reads, and `db.*` statements under the tab's collection. Script pipelines that write are not recorded, as in Milestone 6.
> - **Editor help.**
>   - Completion knows what the statement is so far (`db`, a collection, an `explain(…)` prefix, or a call and its chain). It offers:
>     - the database's methods after `db.`
>     - every collection method and `explain` after a collection
>     - only explainable methods after `explain(…)`
>     - each operation's own chain, without methods already used
>     - option names in options documents
>     - fixed values: read preferences, verbosities, read concern levels, `fullDocument` modes, and true/false
>     - field names for `distinct`
>     - the pipeline completer inside `aggregate`/`watch`
>   - Argument hints use Monaco's own `parameterHints` feature, so nothing was added.
>   - Hover help explains methods, options and query operators.
>   - Deprecated and no-effect calls are warnings: struck through or faded, and they run.
> - **Logging.** Operation names, error codes, counts and stream endings. Never statement text, arguments, field values, server messages, events, user or role documents, or command names outside the allowlist.
> - **New IPC:**
>   - `script:run` (value, document, documents, values or explain, with notices), `script:watch-start` and `script:watch-stop`.
>   - The push event `script:watch-events`.
>   - A `script` field on `browse:find`, `browse:count`, `export:start`, `aggregate:run`, `aggregate:count` and `edit:pipeline-preview`.
> - **No new dependencies**, and no change to the CSP or credential handling.
> - **Tests.**
>   - Unit tests for the method table and grammar, every option and refusal, explain summaries (classic, SBE, sharded), completion, argument hints and hover, the command allowlist, result state and the live list.
>   - Integration tests against a real `mongod` and replica set: every read method and option, endings, explain at each verbosity, information methods (no credentials returned), the command allowlist, cancelling and time limits, change streams (events, options, Stop, limits, endings, short events, standalone refusal), only reads sent, and no values logged.
>   - Playwright E2E tests for counts, `findOne` and `distinct`; find options and `size()`; aggregate and its write dialog; information and commands; explain; editor help; and a live change stream on a replica set.
>   - Checklist for what CI cannot cover: [docs/manual-testing/script-methods.md](docs/manual-testing/script-methods.md).
> - **Known limitations:**
>   - `getSearchIndexes` needs Atlas or a server with Atlas Search, and `getShardDistribution` a sharded cluster; neither runs in CI.
>   - Plans from the slot-based engine have no per-stage counts or times; the viewer shows the totals.
>   - `tailable`, `batchSize` and `noCursorTimeout` have no effect on page reads; use `watch` for live changes.
>   - A change stream's events are not kept across reloads or restarts.
>   - Not verified by hand on Windows and Linux; those rely on CI.

> Milestone 6.5 notes (writes, built 2026-11-03 on `feat/milestone-6.5-script-writes`, PR #17):
> - **One write path.** Script writes run through `WriteService`. Each operation maps to one fixed function in `main/edit/script-writes.ts`, through a switch that covers every write. Nothing is looked up by name from the user's text. New IPC, which Stop shares through `edit:cancel`:
>   - `edit:script-preview` takes the statement and returns what it would do and how it must be confirmed.
>   - `edit:script-run` takes only the preview's id.
> - **Preview first.** In this order:
>   1. A read-only connection is refused with `READ_ONLY` before anything is sent.
>   2. Main parses the statement again.
>   3. The preview reads only, and says what the write would do:
>      - documents inserted
>      - how many the filter matches (with the statement's `collation` and `hint`; unknown after 5 s or with `$where`) and the first matching documents, in the statement's sort
>      - for one-document writes, only whether any document matches
>      - whether `upsert` may insert
>      - a `bulkWrite`'s operations by kind
>      - each index built, dropped, hidden or shown, and whether its name exists
>      - what a collection, view or database write creates or loses
>      - the profiler's level before and after
>      - the operation `killOp` stops (shown, never logged)
>   4. What main read is kept under a single-use preview id for five minutes. The run takes only that id and checks read-only again.
> - **Confirmation.** One click, except where the name must be typed:
>   - `drop` (the collection) and `dropDatabase` (the database)
>   - a rename with `dropTarget` onto an existing collection (that collection)
>   - any change that reaches every document: no filter, a match as large as the collection, an unknown count, or a `bulkWrite` with more than 20 writes to many documents to count
>
>   Main checks the name again; a missing or wrong name sends nothing.
> - **Time limits and Stop.**
>   - Limits: one-document writes 30 s; writes to many documents, `insertMany` and `bulkWrite` 5 minutes; index builds an hour. A `findOneAnd…`'s own `maxTimeMS` may lower its limit, never raise it.
>   - Each run is tagged `kwerro-script:<id>`. Stop finds it with `$currentOp` and ends it with `killOp`.
>   - The statement's own `comment` is never sent.
>   - Index builds are sent as a `createIndexes` command written out in the code, because the driver's helper sends no comment. `killOp` aborts the build and leaves no index; this was checked with a failpoint that holds a build.
>   - A stopped or timed-out write says that what it did before then stays done.
> - **Partial results.** An `insertMany` or `bulkWrite` that fails part way says what went in or was done before the error. In order, it stopped at that error; not in order, it carried on and says how many operations failed.
> - **Deprecated forms.** `insert`, `update`, `remove`, `save` and `findAndModify` are read in `packages/core` as the modern operation they run as, with their arguments and options moved across. For example, `save` with an `_id` becomes `replaceOne` with `upsert`, and `findAndModify`'s `new` becomes `returnDocument: "after"`. They are marked deprecated in the editor, with what they run as.
> - **Exactly what was previewed.** `dropIndexes()` and drops by key pattern remove the indexes the preview found, by name, never one made since. Dropping, hiding or showing an index that does not exist is refused before anything is sent.
> - **Results.** What a write did opens as a result tab that keeps main's summary and is never fetched again, so showing it never repeats the write. It holds:
>   - counts, and inserted or upserted ids (at most 100)
>   - the document a `findOneAnd…` returned, before or after the change
>   - each index, collection, view, database or operation changed
>   - `validate`'s report
>   - the profiler's level before and after
>
>   Open pages of the connection refresh. Script writes cannot be undone, and the dialog and summary say so.
> - **`db.aggregate` writes** go through Milestone 6's pipeline write dialog and run on the database itself. One starting with `$currentOp` runs on `admin`, where an unqualified `$out` then writes too, and the preview names that database.
> - **One at a time.** A write runs alone: Run All, or a selection that holds a write and anything else, is refused with a notice.
> - **History.** A write is recorded in `queries.json` only once it has run; failures are not recorded.
> - **Lint guard** (extended, none loosened): the write guard now also covers `rename`, `createSearchIndex(es)`, `updateSearchIndex`, `dropSearchIndex`, `setProfilingLevel`, `validateCollection` and `removeUser`, and the `validate`, `convertToCapped`, `compact` and `reIndex` commands.
> - **Logging.** Operation names, error codes and counts. Never statement text, values, filters, documents, index or collection names, or the operations `killOp` describes.
> - **Editor help.** Every write method has its signature, help, argument hints and a snippet. Inside the arguments:
>   - update documents complete update operators, then field names inside them
>   - an update written as a pipeline completes as a pipeline
>   - index keys complete fields and directions
>   - `partialFilterExpression`, `validator` and `findAndModify`'s `query` complete as filters
>   - a `bulkWrite` offers its six operations, then each one's fields
>
>   New syntax error codes: `expectedUpdate`, `expectedReplacement` and `invalidBulkOperation`.
> - **New IPC:** `edit:script-preview` and `edit:script-run`. No new push events and no new dependencies; no change to the CSP or credential handling.
> - **Built differently from the plan:**
>   - Creating a collection that already exists with the same options succeeds on current servers, so the preview says the server refuses only a different one.
>   - `validate` goes through `WriteService` (refused on read-only connections), because it can block the collection.
>   - A one-document write's preview says only whether any document matches, without counting them all.
> - **Tests.**
>   - Unit tests for every write's grammar, the deprecated forms, the write routing and summary, and completion inside write arguments.
>   - Integration tests against a real `mongod` (started with test commands for a failpoint) cover:
>     - every write method, with previews that send no write command
>     - read-only refusals, and single use and expiry
>     - name confirmations, with nothing sent without them
>     - every option sent with its type kept
>     - partial results, Stop and time limits, and `killOp` on a real query
>     - an index build aborted by Stop
>     - `db.aggregate` writes, and no values logged
>   - Playwright E2E tests: insert, update with the name typed, delete, `findOneAndUpdate`, `bulkWrite`, an index created and dropped, a collection dropped by name, Cancel writing nothing, the run-alone refusal, a refusal on a read-only connection, and update completion.
>   - Checklist for what CI cannot cover: [docs/manual-testing/script-methods.md](docs/manual-testing/script-methods.md).
> - **Known limitations:**
>   - Script writes cannot be undone; single-document undo stays with the document editor.
>   - Index builds show no progress here; Milestone 9's Indexes section shows it.
>   - Atlas Search index writes, writes on sharded clusters and servers before 6.0 are not covered by CI; see the manual checklist.
>   - A `comment` on writes, which Stop relies on, needs MongoDB 4.4 or later.
>   - `killOp` of another user's operation needs the right to see and kill it; otherwise the preview cannot describe it and the server refuses.
>   - Not verified by hand on Windows and Linux; those rely on CI.

> Left to the Shell (Milestone 7), not Script mode (user and role management then moved on to Milestone 7.5): user and role management (`createUser`, `updateUser`, `dropUser`, `grantRolesToUser`, `createRole` and the like), which handle passwords; replica set and sharding administration (`rs.*`, `sh.*`); `db.getSiblingDB` and `use` across databases; client-side field-level encryption; and anything with JavaScript functions, variables or loops.

### Milestone 7: Shell ✅ (completed 2026-11-04)
A Shell tab that runs JavaScript against the connection, as mongosh does, with Kwerro's own evaluator. The research ([docs/research/shell-strategy.md](docs/research/shell-strategy.md)) compared embedding mongosh's packages with a custom evaluator; the decision (§12 #3) was option B: QuickJS in a sandboxed process, every database call proxied to main.

- [x] **The sandbox:** QuickJS (WebAssembly, `quickjs-emscripten-core` 0.32.0 with the asyncify release build, MIT) in a worker thread of an Electron `utilityProcess`, one per shell tab (at most 8). No Node.js, no network, no credentials; 256 MB of memory, 10 minutes per input, Stop from another thread. Main treats the process as untrusted and checks every message with Zod.
- [x] **The Shell tab:** opened from a database's or connection's context menu or the tab strip; a Monaco input (Enter runs a complete input, Shift+Enter starts a line, Ctrl/Cmd+Enter always runs, Up and Down walk history); output as entries with the tree, table and JSON views; Clear, `cls`, Restart and Stop; history per connection and database in `shell-history.json`, with a picker.
- [x] **Values:** the BSON helpers (`ObjectId`, `ISODate`, `NumberInt`, `NumberLong`, `NumberDecimal`, `UUID`, `BinData`, `Timestamp`, `MinKey`, `MaxKey`, `Code`, `DBRef` and more), every type kept exactly through canonical Extended JSON; `print` and `printjson`; at most 10,000 lines or 8 MB printed per input.
- [x] **Reads through main:** `db.<coll>`, `getCollection`, `getSiblingDB`, `use`, `show dbs`/`collections`/`users`/`roles`/`profile`; every read of the 6.5 method table with real JavaScript arguments; cursors kept in main (32 per shell) with `next`, `hasNext`, `toArray`, `forEach`, `map`, `itcount` and `it` for 20 more.
- [x] **Commands:** the shell's command table in main (reads, writes, and everything else refused, on every connection), checked by name and every field; read-only connections run reads only.
- [x] **Writes** through `WriteService`: every 6.5 write method with real arguments, the deprecated forms, write commands, and `$out`/`$merge` pipelines. Destructive ones ask first (policy A), by name where Script mode asks for it; Cancel stops the input.
- [x] **Stop and limits:** Stop interrupts busy code and keeps variables, ends the input's server operations with `killOp` (found by the `kwerro-shell:<id>` comment) and closes its cursors. The time limit, the memory cap and a crash do the same.
- [x] **More:** `watch()` (through `WatchService`), sessions and transactions (`startSession`, `withTransaction`), bulk builders, `explain()` in the plan view, `rs`/`sh` read helpers, and `help` on everything.
- [x] **Editor help:** completion of collections, methods, globals and `show` words; hover help and argument hints; syntax errors marked as you type, from the shell compiling only.

> **Notes (2026-11-04):**
> - **Decisions.** D1 option B (QuickJS); D2 database calls proxied to main's client; D3 a read allowlist enforced in main; D9 one process per tab. Destructive policy A: only destructive calls ask. Commands not in the table are refused on writable connections too. User and role management moved to Milestone 7.5.
> - **New dependencies:** `quickjs-emscripten-core`, `@jitl/quickjs-wasmfile-release-asyncify` and `@jitl/quickjs-ffi-types`, all 0.32.0, MIT, about 1.1 MB, no transitive dependencies beyond each other. The worker bundle (prelude included) is about 190 KB.
> - **New IPC:** `shell:open`, `shell:evaluate`, `shell:stop`, `shell:restart`, `shell:close`, `shell:history-list`, `shell:history-delete`, `shell:confirm`, `shell:complete` and `shell:globals` (which also carries the syntax check). New push events: `shell:output` (at most every 250 ms and 4 MB), `shell:status` and `shell:confirm-request`. No change to the CSP or credential handling.
> - **The host protocol** (`packages/shared/src/shell/protocol.ts`) is a fixed list of operations (`find`, `aggregate`, cursor steps, `count`, `distinct`, `listIndexes`, `listCollections`, `write`, `runCommand`, `watch…`, `session…`, `transaction`), each with code written for it in `main/shell`. A message that does not fit ends the process; an operation that does not fit is answered with an error.
> - **Engine facts.**
>   - QuickJS's own `setMemoryLimit` does not hold in the asyncify build, so each session gets a bounded `WebAssembly.Memory`. Running out restarts the session.
>   - Asyncified host calls work only while the engine evaluates (at the top level and in callbacks), not from the job queue. So database methods return values directly, and promises after an `await`; the prelude writes each as a generator run either way.
>   - The runtime is never disposed (it aborts after an interrupted job); a session is dropped with its WebAssembly instance.
> - **Built differently from the plan:**
>   - Shell history is its own small store, not `TextStore`, which is keyed by collection.
>   - Writes reuse Script mode's parser: main writes each shell write as a Script statement (each argument re-serialized as exactly one JSON value) and runs it through `scriptPreview`/`scriptRun`. Every write is previewed first, which costs updates and deletes some extra reads.
>   - Main also enforces the time limit, because the engine's interrupt check does not run while an input waits on main.
>   - `explain` is sent as an `explain` command through the command table, so it adds no new path to the server.
>   - `rs` and `sh` helpers that change the deployment (`rs.add`, `rs.reconfig`, `sh.shardCollection` and the like) are refused: the command table's write list has no deployment commands.
>   - Script mode's editor providers are tied to its grammar; the shell has its own, from the help tables, sharing the operator docs.
> - **Tests.** Unit tests for the protocol, the prelude (BSON exactness, help tables against the methods), the command table, writes, sessions and editor help. Integration tests with the real engine against real servers (standalone and replica set), with command monitoring: every read and write, read-only refusals with nothing sent, confirmations, Stop and `killOp`, an index build aborted, the time limit, the memory cap, a crash, change streams, transactions and nothing logged. E2E: the tab, history, Clear, Restart, Stop on a busy loop and on a server read, writes with a confirmed drop and Cancel, completion, syntax marks, a transaction, explain and help. Manual checklist: [docs/manual-testing/shell.md](docs/manual-testing/shell.md).
> - **Known limitations:**
>   - `load()`, `require()`, files, snippets, `.mongoshrc.js`, `Mongo()`/`connect()`, client-side field-level encryption, `mapReduce` and `sp.*` are out of scope.
>   - Cursors and change streams close when the input that opened them ends (apart from the cursor `it` goes on with); sessions last until `endSession()` or Restart.
>   - `withTransaction` does not retry on transient errors.
>   - Several-index `createIndexes` commands, renames across databases and `collMod` other than hiding an index are refused, with the method to use.
>   - Completion knows `let`/`const` names from a scan of each input, which misses destructuring.
>   - Shell state is not kept across restarts.
>   - Not verified by hand on Windows and Linux, nor on sharded clusters or Atlas; see the manual checklist.

### Milestone 7.5: Shell user and role management ✅ (completed 2026-11-04)
The Shell's user and role commands, left out of Milestone 7 because they handle passwords.
- [x] `passwordPrompt()`, asking in a window main owns, so a password never passes through the shell's text, output or history. The shell gets a stand-in that prints `[password]`; main swaps the password in as the last step before sending
- [x] `db.createUser`, `db.updateUser`, `db.changeUserPassword`, `db.dropUser`, `db.grantRolesToUser`, `db.revokeRolesFromUser`, and the role commands (`createRole`, `updateRole`, `dropRole`, `grantPrivilegesToRole`, `revokePrivilegesFromRole`, `grantRolesToRole`, `revokeRolesFromRole`), in the command table as writes, destructive ones confirmed, refused on read-only connections, with help entries
- [x] History redaction: an input that may hold a password is not kept, one found in the file is removed, and one that turns out to hold a password at run time is taken back out
- [x] Tests showing passwords are never logged, kept in history, sent to the renderer or the shell's process, or echoed in errors

> **Notes (2026-11-04):**
> - **Decisions.**
>   - A `pwd` written in the input is refused on every connection; only a stand-in from `passwordPrompt()` is accepted.
>   - History drops such inputs rather than editing them. Only the safe forms (`pwd: passwordPrompt()`, `changeUserPassword(x, passwordPrompt())`) are kept.
>   - A stand-in works once, in the input that asked for it. It is not data, so it cannot be inserted or sent to any other command.
>   - The prompt is a window of its own, because Electron has no native text prompt. It is not modal, so Stop can still be pressed. Cancel stops the input, so a loop that catches errors cannot ask again.
>   - `dropUser` and `dropRole` ask for the name. `revoke…` commands, and `updateUser`/`updateRole` replacing roles, privileges or authentication restrictions, ask yes or no. Creating, granting and changing a password ask nothing.
>   - `dropAllUsersFromDatabase` and `dropAllRolesFromDatabase` stay refused. `digestPassword` is refused. User commands are refused in a session.
>   - `show users` and the read helpers are unchanged.
> - **New dependencies:** none.
> - **New IPC:** `shell-password:answer`, accepted only from the prompt window and not in the main preload. `shell:confirm-request` gains a `user` kind. No new push event. The host protocol gains the operation `passwordPrompt`. No change to the CSP, whose tag the prompt page also carries, or to credential handling.
> - **The window:** `main/index.ts` closed every shell when any web contents started loading and pushed events to every window, so both now apply to the main window only.
> - **Server facts** (probed on mongod 8.2.6).
>   - **`$currentOp` shows `pwd` in plain text while the server hashes the password:** 177,386 of 209,076 polls saw it across 3,008 `updateUser` calls, with no failpoint. A user can always list their own operations.
>   - It never reached `mongod.log` or the profiler, and no error quoted it.
>   - The driver blanks `createUser` and `updateUser` in command monitoring, so tests prove a password by signing in with it.
> - **Built differently from the plan:**
>   - **`PasswordGate` is new** (`main/shell/password-gate.ts`), because of the `$currentOp` finding. Across the app, a password command never overlaps a read that can list current operations: the shell's, Script mode's `db.currentOp()`, `db.aggregate` (a page, a count or `itcount()`), `explain` commands, and pipelines that write, which could copy operations into a collection. `ReadOperations` holds the one gate. Filtering replies would not work, since a pipeline can transform the value on the server.
>   - `WriteService.userCommand` takes no abort signal, so the gate stays shut until the server answers. Stop still ends the wait at once and kills the command on the server.
>   - The prompt is one at a time across the app, not per shell, because its answer carries no id.
>   - A refusal that quotes the password is replaced whole, checked on the server's raw text, so a shortened message cannot show part of it.
>   - Main's time limit now fires 250 ms after the host's, which fixed a race that reported the limit as an ordinary failure.
> - **Tests.** Unit tests for the history check, command table, gate, prompts, error mapping and trusted senders. Integration tests against a real server for every command, confirmations, read-only refusals, sign-in with the password, and Stop and the time limit during a command held by a failpoint. A leak suite records logs, the console, every host message, events, responses and files, and searches them for a marker password in each encoding; a canary proves the recorders work, and nine leaks injected by hand were all caught. E2E: the real prompt window, sign-in, a changed password, a refused typed password, and a search of the data directory, log, page and pushed events. Manual checklist: [docs/manual-testing/shell.md](docs/manual-testing/shell.md).
> - **Known limitations:**
>   - Other users on the server with the `inprog` privilege can see the password in `$currentOp` during those milliseconds. That is how MongoDB behaves with any client.
>   - `db.getSiblingDB("admin").system.users.find()` returns stored SCRAM hashes to a user allowed to read them, as the server does for any client.
>   - Changing your own password does not update the password saved on the connection.
>   - One prompt at a time across the app, and a stand-in does not last past its input.
>   - The history check is deliberately broad: `db.passwords.find()` and `pwd: await passwordPrompt()` are left out of history.
>   - When main takes an input out of history at run time, the tab's Up-arrow list keeps it in memory until the tab closes. It never reaches disk.
>   - The prompt window is not verified by hand on Windows and Linux; see the manual checklist.

### Milestone 8: Data movement ✅ (completed 2026-11-07)
Import, export, dump and restore, with Kwerro's own readers and writers on the driver. No MongoDB tool is shipped or run, and dumps stay compatible with `mongodump` and `mongorestore` in both directions.

- [x] **The data host:** file work runs in an Electron `utilityProcess`, one per job, with no driver, network or credentials. Main keeps the driver and treats the host as untrusted, checking every message with Zod. Documents cross as BSON bytes in batches of at most 1,000 documents or 4 MiB, under a credit window of 4, so memory does not grow with the file.
- [x] **Jobs:** exports, imports, checks, dumps and restores run as jobs that outlive a window reload. The UI finds them again through `jobs:list`; quitting cancels them. Progress arrives at most every 250 ms. A host silent for 30 s is killed, counted in timer ticks, so waking from sleep does not look like a stall.
- [x] **Export:** JSON in three modes (Relaxed; Extended, which keeps every type while staying plain where it can; Canonical), CSV and BSON, the last byte for byte. Fields can be renamed, skipped and reordered for every format. Field order and Int64s above 2^53 are now kept exactly, because exports decode raw BSON in `packages/core`.
- [x] **Import:** JSON (an array or one document per line), CSV and TSV (UTF-8 or UTF-16 with a mark, delimiter detected), and BSON. A preview shows the first documents as they would be written. CSV columns get types inferred so no value changes, and can be renamed, skipped, reordered and typed. A check reads the whole file and writes nothing. Conflicts on `_id` can stop, skip (the default), replace or merge; replace and merge need the collection's name typed. A report gives counts and up to 20 problems, each with its place in the file.
- [x] **Dump:** a database or a collection, as a folder or one archive, gzip or not, with indexes, options and views, in forms `mongorestore` reads. The folder must be new, and a stopped or failed dump leaves no files.
- [x] **Restore:** archives (gzip or not) and folders made by Kwerro or `mongodump`, into a connection, a database or a collection. A preview lists each collection's action (created, added to, replaced, kept), notes on what changes, and what is never restored. Replacing stored data needs the name typed. Replace writes each collection beside the one it replaces and swaps it in with `renameCollection` only once its documents and indexes are in.
- [x] **Writes:** every import and restore batch goes through `WriteService.writeBatch`, which reads the saved profile again, so turning on read-only stops a run at its next batch with nothing sent. Validation stays on, with a switch to bypass it.
- [x] **A leak suite** proving no document value, field name, path, file name, collection name or server message reaches the logs, the console or progress events.

> **Notes (2026-11-07):**
> - **Decisions.**
>   - Dump and restore are Kwerro's own, on the driver, compatible with the tools' folder, gzip and archive forms. Shipping the tools would add Go binaries per platform, and they could not use Kwerro's SOCKS5 tunnels or saved credentials without passing them on.
>   - A failure leaves written batches in place. There is no saved resume: the report says to fix the cause and run the file again with Skip.
>   - A clash on a unique index other than `_id` is a failure, never a skip. The check compares the whole start of the server's message, so a value in the file cannot pass for an `_id` clash.
>   - "Extended" JSON is Kwerro's lossless readable form (approved during planning): Int32 and fractions plain, Int64 always `$numberLong`, whole doubles wrapped, dates as ISO text while in range.
>   - Undefined and DBPointer cannot be written by the driver, so imports and restores count them as failed.
> - **New dependencies:** none. The approved `bson` 7.3.3 was not added. A small encoder in `packages/core` (`encodeBsonDocument`) writes BSON from Kwerro's exact value model, keeps deprecated types and refuses what BSON cannot hold. This also avoids a second copy of `bson` beside the one `mongodb` brings.
> - **New IPC:**
>   - Channels: `import:choose-file`, `import:inspect`, `import:preview`, `import:run`, `dump:start`, `restore:choose`, `restore:preview`, `restore:run`, `jobs:list`, `jobs:cancel` and `jobs:result`.
>   - Push event: `jobs:progress`.
>   - `export:start` gains BSON, the Extended mode and field mapping, all optional.
>   - `restore:choose` also returns the dump's restorable databases. This was added in slice 12, so a dump of several databases can be chosen from.
>   - No change to the CSP or credential handling.
> - **A logging fix in the IPC layer:** the leak suite found that `createIpcHandler` logged an unexpected error's message, which can quote a path, a document or the server. It now logs the error's name and a code (`ENOENT`-style or an integer) only.
> - **The host:**
>   - Its environment is exactly `{ KWERRO_DATA_HOST: '1' }`, and its stdio is ignored. Electron reads an empty `env` as not given, and the child then inherits all of main's environment; a unit test checks this.
>   - ESLint forbids `mongodb` and `net` in `apps/desktop/src/data-host`.
>   - Faults cross as codes and places, never as text from a file. A batch without credit, out of order, with wrong lengths or too large ends the job.
>   - Measured on macOS arm64: the host's peak was about 110 to 120 MB exporting 100,000 documents, dumping 200,000, and importing a 203 MB UTF-16 file of 300,000 documents (2.1 s).
> - **File facts.**
>   - JSON and BSON depth is limited to 200. A JSON document may be 48 MiB of text, and a CSV row 48 Mi characters; field paths are at most 1,024 characters.
>   - Inference is stricter than types chosen by hand: zoneless times, codes like `007`, doubles that would lose digits and `NaN` stay text.
>   - Exports to CSV protect against spreadsheet formulas. Importing with "This file is a Kwerro export" takes the apostrophe off again.
> - **Dump facts** (worked out from what `mongodump` 100.x writes, probed against `mongorestore`):
>   - An archive needs an empty section for each view, or `mongorestore` fails. A folder holds only metadata for a view.
>   - Escaped file names follow the tools, and Windows device names escape a letter. A folder cannot hold names too long for a file or names that differ only by case, so those dumps are refused and an archive is suggested; `mongodump`'s hashed short names are read back but not written.
>   - `system.*` collections are left out and counted. `admin`, `config` and `local` are refused.
>   - A dump is not a snapshot and has no `--oplog` equivalent; the dialog says so.
> - **Restore facts.**
>   - System databases and collections are never written, except a time-series collection's own buckets. What is left out, `oplog.bson` included, is listed in the preview.
>   - Collection options and index fields pass an allowlist. TTL indexes, JavaScript in validators and views, and options left out are noted before anything runs.
>   - Staging collections are named `kwerro-restore-<job>-<n>`. A failure, a bad checksum, a refused index or a cancel leaves the target as it was and drops the staging. Staging left by a crash is listed and can be removed on the next run.
>   - The server refuses a rename onto a view or a time-series collection (code 48), so those are dropped first, and the preview says so.
>   - Folders are listed, not followed: links are skipped, and paths are checked again in the host before opening.
> - **Built differently from the plan:**
>   - One host per job rather than one shared host: a crash ends one job, and there is no idle management.
>   - A new job kind, `check`, reads a whole import and writes nothing.
>   - Batches carry their place in the file, so a document the server refuses is reported by its place.
>   - Job reports gained per-collection outcomes for restores.
>   - Replace is refused on sharded clusters, where the plan said to drop and then write.
>   - At most 4 jobs run at once, 2 dumps and 1 restore among them.
> - **Tests.**
>   - Unit tests for the BSON decoder and encoder, the JSON, BSON and CSV readers, field mapping, archives, CRC-64, dump names, the host protocol, the job runner, the dump and restore plans, and the dialogs' models.
>   - Integration tests against real servers: every import format, conflict mode and fault, read-only stops, cancel with the operation gone from the server, dumps and restores in each form, staged Replace and its failures, and the real `mongodump` and `mongorestore` in both directions (CI installs them on Linux, pinned by checksum, and never ships them).
>   - The leak suite searches the debug log, the console, events, IPC results, reports and the files left behind for markers in values, field names, paths, file names, collection names and a server's refusal, matched as text and as hex, Base64 and bytes. A canary proves the recorders work, and 11 leaks injected by hand were all caught.
>   - E2E, with the real utility process:
>     - export to JSON and CSV;
>     - a large UTF-16 import;
>     - a CSV import by the keyboard, with mapping, preview, a check and a report by place;
>     - an import stopped, then found again after a reload;
>     - a dump from a read-only connection, found again after a reload;
>     - a restore by the keyboard: a new database, Replace with its name typed, and leftovers.
>   - Manual checklist: [docs/manual-testing/data-movement.md](docs/manual-testing/data-movement.md).
> - **Known limitations:**
>   - ~~Import writes only into the tab's collection.~~ Closed after Milestone 9: a database's menu offers "Import into a new collection…", which names it first.
>   - In Add mode, an archive section's documents are written before its checksum is checked at the end of the section.
>   - A folder dump's files changed after it was chosen are not detected; only the folder's own modification time is checked.
>   - Bytes that do not decode as UTF-16 or CSV fail the whole 256 KiB chunk. The report gives the first document not reached.
>   - Memory is bounded by design, not by a cap: Electron's heap flags do not limit a utility process.
>   - Not verified by hand on Windows and Linux, nor against sharded clusters or Atlas; see the manual checklist.

### Milestone 9: Analysis and ops ✅ (completed 2026-11-09)
Explain plans, index management, schema analysis, a server tab and a GridFS browser, all free (§4). The research and the shapes servers write are in [docs/research/analysis-ops.md](docs/research/analysis-ops.md).

- [x] **Visual explain plan viewer:** a graph of stages, top down, each with what it returned, read and took, walked by the keyboard, with a details pane; collection scans, many read per document returned, sorts in memory, spills and hot stages marked; the plans set aside, or every plan tried with its trial numbers; two plans compared. Classic and slot-based plans (with numbers per stage), pipelines, sharded finds and pipelines. Opened from Query, Aggregation, Script mode and the Shell.
- [x] **Index management:** create (single, compound, multikey, text, 2dsphere, 2d, hashed, wildcard; unique, sparse, partial, TTL, collation, hidden), drop with the name typed, hide, show, add or change a TTL; builds with progress and Stop.
- [x] **Schema analysis:** a sample described path by path: presence, types, most common values, distinct counts, ranges with histograms, and lengths.
- [x] **GridFS browser; users and roles viewer; server status and current ops:** a Files section for buckets (preview, save, upload, delete); a server tab with status, current operations (and Kill) and users and roles.

> **Notes (2026-11-09):**
> - **Decisions** (all approved in the plan).
>   - No layout or chart library: plans are trees, drawn by a tidy layout in core (`layoutPlan`) as HTML boxes over SVG edges; schema bars and histograms are CSS.
>   - Image previews use `data:` URLs, which the Content-Security-Policy already allowed, for PNG, JPEG, GIF and WebP known by their first bytes, never SVG. The CSP is unchanged.
>   - Dropping an index needs its name typed, more than Script mode's click, because a click in a list misfires more easily than a written statement.
>   - Current operations keep their commands' values (masked in the UI until shown, never logged); any command that may hold a password is dropped whole in main.
>   - The shell host's environment leak and the flaky recursion test were fixed first, on their own branch (PR #34).
> - **New dependencies:** none.
> - **New IPC:**
>   - `edit:index-preview` and `edit:index-run` (index changes; Stop is `edit:cancel`), `edit:kill-op`, `edit:gridfs-delete`.
>   - `ops:current`, `ops:server-status`, `access:users`, `access:roles`, `schema:analyze` (`query.analyzeSchema` in the preload).
>   - `gridfs:choose-file`, `gridfs:upload`, `gridfs:download`, `gridfs:preview`. New job kinds `gridfsUpload` and `gridfsDownload` on the existing `jobs:progress`; no new push event.
>   - Explain from Query and Aggregation uses the existing `script:run`.
>   - No change to the CSP or credential handling.
> - **Explain.**
>   - `readExplain` (core) replaces `explainSummary`. It reads classic plans, slot-based plans joined to the engine's own stages by `planNodeId` (found by probing 8.2; not documented), pipelines, sharded finds (`SHARD_MERGE` over each shard) and sharded pipelines (each shard's explain under the merge, then the merging part).
>   - "Many read per document returned" is judged per query plan, below grouping and counting stages, which read many by design; a stage is hot when its own time is at least 5 ms and a quarter of the whole.
>   - Fixtures are recorded from real 7.0.30 and 8.2.6 servers and an 8.2.6 cluster of two shards, without host names, and load as text: as JSON modules they made the type check take minutes.
> - **Indexes.**
>   - Specs are typed (`IndexSpecSchema`); their documents are literal text parsed again in main; `checkIndexSpec` refuses what no server builds. Keys go as a Map, so fields keep their order. TTL changes use `collMod` (adding one needs MongoDB 5.1). Index refusals show the server's reason.
>   - On 8.2.6 a build shows in `$currentOp` as the client's waiting command and the server's own build (`IndexBuildsCoordinatorMongod-N`), which copies the command and its comment and reports `progress` and a phase. `indexBuilds` joins them; Stop on Kwerro's own uses its request id, on another client's kills the waiting command after a confirmation.
> - **Server tab.**
>   - Status polls by hand or every 2 to 30 s, never while hidden; rates come from two polls of the same server, none across a restart. `process` is the binary's name, so mongos is recognised by its prefix.
>   - Operations come from `$currentOp` with `allUsers`, falling back to the user's own when refused; killOp reads the operation again and refuses one that ended or changed.
>   - `usersInfo` refuses privileges and authentication restrictions when listing many users, so those come one user at a time, in the details. Custom data is not asked for.
> - **Schema analysis** runs in main: 1,000 paths, 200 values counted and 1,000 told apart per path, 1,000 numbers kept per path for its histogram, values cut at 100 characters, and a 32 MB budget after which only types are counted. Measured: 10,000 documents of 100 fields of unique strings took about 13 MB of heap. `$sample`'s repeats are counted once.
> - **GridFS.** Chunks cross the data host as `{ n, data }` BSON pieces in a fixed layout; the host protocol is unchanged. Downloads check every chunk in main and write a `.partial` file renamed only once whole; uploads write chunks batch by batch, then the file's document, with the spec's two indexes first, and remove what they wrote if they fail or are stopped. Deleting several files needs the bucket's name typed.
> - **Built differently from the plan:**
>   - Users' authentication restrictions are shown in the details only (the server's limit above).
>   - Errors of damaged GridFS files use the existing `INVALID_RESPONSE` code rather than a new one, so the IPC error codes are unchanged.
>   - Cleaning up a failed upload's chunks is the one write not refused on a connection that turned read-only: it only takes back what the upload wrote.
> - **Tests.**
>   - Unit tests for the explain reader, layout, keyboard moves and comparison; index specs; build grouping; server status summaries and rates; masked commands; the schema analyzer; GridFS pieces; operation summaries and password detection.
>   - Integration tests against real servers (with users, and with test commands for failpoints): every index change, a held build stopped and found by request id, current operations with filters and a user who sees only their own, another client's `updateUser` caught and its password in no response, the gate, killOp, server status, users and roles without credentials, schema analysis, GridFS byte for byte (also files the driver wrote), damaged files, Stop and read-only leaving nothing, previews and deletes, and the leak suite.
>   - Break proofs: every safety guard was broken once and failed a test, after a passing baseline; three GridFS breaks first passed unnoticed and got tests of their own.
>   - E2E: explaining by the keyboard and comparing, a pipeline's plan, building, hiding, expiring and dropping an index, the server tab with a slow query killed, users and roles from a database's menu, a schema analysis, and a GridFS bucket by the keyboard.
>   - Checklist for what CI cannot cover: [docs/manual-testing/analysis-ops.md](docs/manual-testing/analysis-ops.md).
> - **Known limitations:**
>   - The status of each shard behind mongos needs a connection to that shard.
>   - A build's progress needs the right to list operations; without it, builds by others are not seen.
>   - Schema analysis describes a sample, not every document; `$sample` on a view or with a filter reads the matching documents in full first.
>   - GridFS files are not renamed and their metadata is not edited from the Files section (the documents can be edited in `<bucket>.files`); a bucket is not created empty.
>   - Image previews are limited to 4 MB, text previews to the first 256 KiB.
>   - Not verified by hand on Windows and Linux, nor on Atlas or a sharded cluster through the app; see the manual checklist.

### Milestone 10: Polish and release ✅ (completed 2026-11-10)
Themes, keyboard shortcuts, a command palette, an accessibility pass, opt-in updates, crash reporting without data, and a release workflow for signed installers, all free (§4). The research and the measurements are in [docs/research/polish-release.md](docs/research/polish-release.md); releasing is described in [docs/releasing.md](docs/releasing.md).

- [x] **Themes (light, dark, system), keyboard shortcuts, command palette:** Settings with the theme through `nativeTheme` for every window; one command list for the keyboard, a menu per platform, the palette and Go to, and a shortcut sheet.
- [x] **Accessibility pass:** measured WCAG 2.2 AA contrast in both themes, more contrast, forced colours and reduced motion; Kwerro's own checks of every view in E2E; the document table as a keyboard grid; announcements for finished jobs.
- [x] **Auto-update (opt-in), crash reporting (opt-in only, no data contents):** updates from GitHub Releases, off by default, each download checked against Kwerro's own Ed25519 signature before it may install; crashes kept on the machine without a minidump, sent only by the user.
- [x] **Signed and notarized installers for all platforms:** the release workflow signs, notarizes, checks and drafts every installer once the release environment holds the credentials ([docs/releasing.md](docs/releasing.md) lists them); without them it builds unsigned dry runs.
- [ ] ~~Documentation site and website~~ moved to Milestone 11 by decision on 2026-11-09.

> **Notes (2026-11-10):**
> - **Decisions** (all approved in the plan, one at a time):
>   - One new dependency, `electron-updater` 6.8.12 (MIT, exact pin; its `v26` line matches electron-builder 26). Kwerro's own accessibility checks instead of axe-core; the website and documentation site wait for Milestone 11.
>   - Updates are off until turned on, never download or install by themselves, never downgrade, and need an Ed25519 signature made in CI over each file's name and SHA-512, on top of electron-updater's hash and the platforms' code signatures. deb and rpm installs are pointed at the release page. Only tagged builds of the release workflow with the key update themselves.
>   - Crash reporting: Electron's crash reporter is never started, because a minidump copies memory, which can hold documents, passwords and connection strings. A list of crashes is kept on the machine instead (on by default, never sent by the app).
>   - §12 #5 (telemetry) resolved by [PRIVACY.md](PRIVACY.md). §12 #6: a placeholder icon for test builds. §12 #2: releases are drafted, never published, until the name is cleared.
>   - Windows signing: SignPath Foundation first, else Certum; the workflow takes any `signtool` command.
>   - Shortcuts can't be changed yet (after 1.0); the registry is built for it. Milestone 10.5 added for named sessions and basic data compare.
> - **New dependencies:** `electron-updater` (and `builder-util-runtime`, `js-yaml`, `lazy-val`, `tiny-typed-emitter`, MIT and ISC). No CSP change.
> - **New IPC:** `settings:get`, `settings:set`, `crashes:list`, `crashes:delete`, `updates:check`, `updates:download`, `updates:install`; push events `app:menu-command` and `updates:status`.
> - **Themes and contrast.** Measured: light danger, warning and success failed on `hover` (4.24–4.33:1), the accent as text failed (2.70–3.38:1), control edges were 1.09–1.47:1. New tokens `accent-text` and `control-border`; a test checks every pair in light, dark and both with more contrast. Linux high-contrast themes send Chromium no dependable signal.
> - **Keyboard and menus.** Commands are declared once in `packages/shared/src/app/commands.ts`; menu items show their key without taking it (`registerAccelerator: false`), so editors keep theirs; keys wait while a dialog or menu is open. A test refuses keys given twice or taken by the system, the menu's roles or Monaco. Packaged builds no longer offer Reload or the developer tools. The palette's matcher is Kwerro's own (`fuzzyMatch` in core); its items take the plugin API's new `CommandDescriptor` (API 0.1.1).
> - **Accessibility.** The E2E audit (`auditAccessibility`, `focusStopsWithoutRing`) found three problems: tab panels hid their focus ring, the connection editor's tabs had no name, and a hidden Files panel pointed at a missing tab. The document table is a WAI-ARIA grid (Milestone 5's limitation closed).
> - **Releases.** The universal macOS app is checked in both halves (x64 under Rosetta). Releases carry `SHA256SUMS` signed with GPG, update signatures, an SPDX SBOM, provenance attestations, and Homebrew, Scoop and winget manifests. Installers are not bit-for-bit reproducible.
> - **Built differently from the plan:**
>   - Settings is a dialog, not a tab: tabs everywhere assume a connection, and a dialog gives focus back.
>   - The Windows signing hook lives in `apps/desktop/build/`, because electron-builder refuses hooks outside the app's folder; Windows also gets zips, for Scoop.
>   - The initial update status reaches the window when it loads, on `updates:status`, rather than through another channel.
> - **Tests.**
>   - Unit: settings and their store, token contrast, the command list and keys, the menu per platform, the registry, fuzzy matching, grid moves, crash records and their store, update signatures (with the CI script), the update service with a fake updater, release checksums, staging and manifests.
>   - E2E (70): the theme, motion and forced colours, a menu command, tab and area keys, the palette, settings and the sheet, the accessibility checks in every view and both themes, the grid, crashes without a minidump, and a development build that does not update.
>   - Break proofs, each after a passing baseline: the strict settings schema, a contrast value, the dialog guard, `registerAccelerator`, disabled palette commands, the open-mode setting, the tab panels' focus ring, focus after a grid edit, the crash reporter started (first unnoticed, until the test also asked the reporter for its reports), the signature check, and installing on quit before the check.
> - **What the maintainer must provide** before a signed release: see [docs/releasing.md](docs/releasing.md) (Apple certificate and API key, a Windows signing service, the update key, a GPG key, a tap and a bucket).
> - **Known limitations:**
>   - No signed release has been made yet: the credentials are missing, and the release workflow's first dry run waits for this milestone to reach `main` (workflow_dispatch needs the file there).
>   - Linux high-contrast themes are not followed; shortcuts can't be changed; menu items stay enabled when their command can't run (the palette greys them).
>   - Not verified by hand with screen readers, nor on Windows and Linux; see [docs/manual-testing/polish-release.md](docs/manual-testing/polish-release.md).

### Milestone 10.5: Sessions and basic data compare ✅ (completed 2026-11-11)
Two free features of section 4 that no milestone built yet; added on 2026-11-09 so that a public 1.0 does not ship without them. The research and the decisions are in [docs/research/sessions-compare.md](docs/research/sessions-compare.md).

- [x] Named query sessions: query windows autosaved to session files (`Unnamed-1`, `Unnamed-2`, …), a name per session, a session picker on start-up, and reconnecting to the connections a session's tabs used
- [x] Basic data compare: two collections (or two query results), documents matched by `_id`, with what was added, removed and changed

> **Notes (2026-11-11):**
> - **Decisions** (all approved in the plan, one at a time):
>   - **Sessions:** one file per session, `sessions/<id>.json` (0600, folder 0700), holding the editors only, never results or result tabs; nothing runs or connects on opening. Query text is kept as written, like `queries.json`, under a new "Keep sessions" setting (on by default). Tabs name connections by id; deleting a connection removes its tabs. Start-up shows the picker (or, as Settings say, the last session or a new one); the picker's ticked connections connect on Open, and a password not saved is asked for in the tab.
>   - **Compare:** both sides read as aggregations sorted by `_id` (simple collation, `allowDiskUse`) and merged in main as they stream, with no document limit. Types count by default (Int32 1 and Double 1.0 differ, marked "type only"), field order does not; both can be switched. The first 10,000 differences are kept as ids and paths, never values; opening one reads both documents again. Export runs the compare again through the data host. Compares are jobs of the new kind `compare`. A side is a collection, its tab's Fields query or a read-only pipeline, on any connection.
> - **New dependencies:** none. No CSP or credential change.
> - **New IPC:** `sessions:list`, `sessions:create`, `sessions:open`, `sessions:save`, `sessions:rename`, `sessions:delete`, `compare:start`, `compare:result`, `compare:documents`, `compare:export`; push event `compare:progress`. Additive: the job kind `compare`, the settings `sessions.keep` and `sessions.startup`. New commands: New session, Open session…, Rename session…, Delete session…, Compare collections….
> - **Sessions facts.** Saved 1 s after typing stops, at most every 5 s while typing, and at once on blur and close; a crash loses about a second. An empty unnamed session is never written; new names take the lowest free number. A damaged file is moved aside and counted. Limits: 200 sessions, 100 tabs, 4 MB a file. Shells restored from a session wait for their connection; server tabs show the same Connect panel as collection tabs.
> - **Compare facts.**
>   - Kwerro's BSON order (`compareBson` in core) matches the server's for every type tried, numbers compared exactly across Int32, Int64, Double and Decimal128 (NaN lowest), strings by code point (UTF-8 order, not JavaScript's UTF-16 order), binary by length, then subtype, then bytes. Each side is checked against it as it streams: no `_id`, the same `_id` twice or one out of order stops the compare with a message instead of a wrong report.
>   - Measured on macOS arm64: 100,000 documents a side (100 changed) in about 0.4 s, heap +10 to +22 MB.
>   - Stopping kills both cursors on the server by id: after an abort the driver forgets a cursor's id without telling the server.
>   - Arrays are compared position by position: a moved item shows as changes at each position.
> - **Built differently from the plan:**
>   - A window reload (development builds only) starts a new session without asking, rather than reopening the one shown: the E2E suite relies on a clean reload, and main never reloads a crashed renderer.
>   - The session store's method is `setName`: the write guard rightly refuses any `.rename(…)` outside `main/edit`.
>   - Main also drops, on every save, tabs of connections that no longer exist, so an autosave on its way during a deletion cannot bring them back.
>   - `compare:export` answers `{ jobId: null }` when the Save dialog is cancelled; a compare's error is an IPC code or one of `NO_ID`, `DUPLICATE_ID`, `OUT_OF_ORDER`.
>   - The sidebar lists running compares only; a finished compare lives in its tab, and its end is announced.
>   - The E2E helpers moved to `apps/desktop/e2e/helpers.ts`; sessions have their own `e2e/sessions.spec.ts`, which restarts its own app.
> - **Tests.**
>   - Unit: the session store (modes, quarantine, limits, names, sessions off, a deleted connection, unknown connections, logs), snapshots and restore, autosave timing, the start-up choice, names; core's exact numbers, BSON order (a table of server orders and a seeded property test), field diffs; the compare side reader (no `_id`, duplicates, order, killing its cursor), side stages; the handlers.
>   - Integration against real servers: a brute-force diff over 25 kinds of `_id`, queries and pipelines (a pipeline that writes refused before anything runs), two connections, a collection with a non-simple default collation, documents read again with what changed since, 100,000 documents a side within a heap budget sending only reads, Stop with no cursor left on the server, and the export (records, 0600, no file after Stop).
>   - E2E (77): sessions across restarts (first run, autosave, the picker by the keyboard connecting only what is ticked, rename, new, open and delete, the last session only offering to connect, a password typed in the tab, a deleted connection's tabs), the accessibility checks on the picker and the rename dialog in both themes, and a compare set up, read, filtered and exported by the keyboard with nothing written.
>   - Break proofs, each after a passing baseline: 7 for the session store, 2 for the handlers, 6 for snapshots and autosave, 5 in E2E for start-up, reconnecting and the delete note; 4 for core compare, 4 for the merge (order guard, killing cursors, the simple collation, the byte shortcut), 1 for the IPC shape, 2 in E2E for the compare tab, 2 for the export. One break was first counted caught for the wrong reason (it did not compile) and was run again correctly.
> - **Releases and 1.0.** This milestone was the last feature gap before a public 1.0. 1.0 is now blocked only by §12 #2 (trademark clearance) and #6 (visual identity), and, for signed installers, by the credentials listed in [docs/releasing.md](docs/releasing.md).
> - **Known limitations:**
>   - Result tabs are not restored with a session: press Run again.
>   - Menu items stay enabled when their command cannot run (Milestone 10's limitation); Rename and Delete session then do nothing.
>   - Compare reads a view or a pipeline side in full on the server to sort it by `_id` (`allowDiskUse`); a view with its own collation may refuse the simple collation.
>   - An `_id` longer than 16 KB of Extended JSON is counted but not listed; it is in the export.
>   - Not verified by hand on Windows and Linux, nor with screen readers: see [docs/manual-testing/sessions-compare.md](docs/manual-testing/sessions-compare.md).

### Milestone 10.6: Visual fixes, duplicate tabs, copy menus, connection files ✅ (completed 2026-11-11)
Added on 2026-11-11 from a visual review of 10.5. Decisions approved on 2026-11-11: no new dependencies; new IPC `app:copy-text`, `connections:export`, `connections:import`; session tabs gain an optional `title`.

- [x] Drop-downs: the arrow keeps clear of the right border everywhere (one chevron drawn by the shared `Select`, padded on the right)
- [x] Add index: the field box and the kind drop-down sit side by side without the drop-down covering the field
- [x] Fields mode: the Options toggle sits right under the filter, at the size of the other controls, with the options it opens
- [x] A History button (clock icon) at the left of the filter, opening the same history as the History button below
- [x] Duplicate tab: right-click a collection or shell tab → Duplicate, named "<name> (duplicate)", kept and restored by sessions
- [x] Right-click on any field or value in the tree, table and JSON views: Copy value, Copy value as JSON, Copy field, Copy key, Copy path; Copy document; the edit actions with Add field; grouped with dividers
- [x] Connections: Export… and Import… in the sidebar menu, the command palette and the File menu, as Kwerro JSON (everything but secrets), MongoDB Compass JSON and a list of connection strings; passwords only when "Include passwords" is ticked, with a warning

> **Notes (2026-11-11):**
> - **Decisions** (asked before building): the Copy menu's groups as listed above (Copy value as JSON is Extended JSON in the view's mode, not shell syntax); passwords in an export only when ticked, in plain text with a warning (Compass's own choice); three formats, Kwerro, Compass and connection strings, because Studio 3T and NoSQLBooster do not document theirs (their "From URI" import reads the connection-string list); copying through main, since the renderer has no clipboard permission.
> - **New dependencies:** none. No CSP or credential-storage change.
> - **New IPC:** `app:copy-text` (text only, at most 16 MiB), `connections:export`, `connections:import` (main shows the Save and Open dialogs). Additive: the session tab field `title`. New commands: Duplicate tab, Import connections…, Export connections….
> - **Causes of the visual bugs.** The native select arrow sits on the border in Chromium; `Select` now draws its own chevron in the text colour (`.bw-select`) and keeps the system arrow in forced colours. The add-index overlap came from `cn`, which joins classes without merging: `w-full` beat the caller's `w-40`; controls now fill only when no width is given.
> - **Facts.**
>   - A collection's first tab keeps the id `collectionKey(…)`; a duplicate's id adds `#<uuid>`, and a session with the same collection twice opens both (it used to open one). The tree highlights the collection of whichever tab is active.
>   - JSON view lines now carry their field's path (core `toJsonLines`), so the JSON view has the same menu. Lines inside a `$code`/`$scope` wrapper have no path and no menu.
>   - Compass files are written as Compass writes them (`version: {"$numberInt": "1"}`, `lastUsed` as `$date`/`$numberLong`); colours are not mapped, since Compass does not document its colour names. Entries with an SSH tunnel or proxy in Compass's options are skipped, not imported without the tunnel.
>   - An export is 0600 even when it replaces a file (`writeFile`'s mode applies only to new files, so main also runs `chmod`).
> - **Tests.** Unit: copy texts for every kind of place, menu groups, JSON line paths, duplicate names and copies, session titles and two tabs of one collection, the three formats both ways (secrets only when asked, stale secrets never, Compass encrypted entries, tunnels skipped, broken and foreign files, the 1,000 limit), the export/import service (0600 also on a replaced file, cancel, unknown ids, names taken, 4 MB), `app:copy-text` within and over its limit. E2E (`e2e/polish.spec.ts`, 6 tests): every item above, the clipboard read back, the export dialog's accessibility. Break proofs after a passing baseline: the `chmod`, the session title, the copy action; each caught.
> - **Known limitations:**
>   - The JSON view's lines take no keyboard focus, so its menu opens with the mouse only (the tree and table open theirs with Shift+F10).
>   - Duplicated tabs cannot be renamed yet.
>   - Exports to Compass or connection strings leave out SSH tunnels and AWS keys (the dialog says how many); Kwerro's own format keeps everything but secrets unless asked.
>   - Not verified by hand on Windows and Linux, against a real Compass import, nor with screen readers: see [docs/manual-testing/polish-10-6.md](docs/manual-testing/polish-10-6.md).

### Milestone 11: Documentation site and website
Moved out of Milestone 10 on 2026-11-09. Needs §12 #2 (trademark) and #6 (visual identity) settled first.

- [ ] A documentation site, kept in step with the app (generated pages for the shortcuts and settings, screenshots made by a script from the app itself)
- [ ] A website, hosting chosen with the domain

---

## 7. Coding standards

- **TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, no `any` without a justifying comment. Prefer `unknown` plus narrowing.
- **React:** function components, hooks, small focused components; colocate styles and tests; avoid prop drilling (use context or Zustand where appropriate).
- **Naming:** `camelCase` for variables and functions, `PascalCase` for components and types, `kebab-case` for file names.
- **Errors:** return typed results or throw typed errors from services; surface user-friendly messages in the UI and keep technical details in logs.
- **Logging:** structured logging in main; **redact** secrets and document contents; configurable log level.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`...), with DCO sign-off (`git commit -s`) in addition to the CLA if desired.
- **Tests:** every service has unit tests; every milestone has at least one Playwright E2E test; integration tests run against a real `mongod` (via Docker or `mongodb-memory-server`).
- **Performance budgets:** UI stays responsive at 100k+ documents in a collection (virtualized); initial render of the main window under about 2 seconds on a typical laptop; memory use tracked in CI where feasible.
- **Accessibility and i18n:** all user-facing strings go through an i18n layer from the start (English first); keyboard-reachable everything.

---

## 8. Packaging and distribution

| Platform | Artifact | Notes |
|---|---|---|
| macOS | Notarized `.dmg` (universal: arm64 and x64) | Needs Apple Developer account |
| Windows | Signed installer (NSIS or MSI) | Needs a code-signing certificate |
| Linux | AppImage, `.deb`, `.rpm`; Flatpak and Snap later | Submit to Flathub |

Also plan: Homebrew cask, winget, and Scoop manifests; a GitHub Releases pipeline; signed checksums.

---

## 9. Definition of done (for every task)

1. Compiles with `tsc --noEmit`; lint and format clean.
2. Tests written and passing (unit and, where relevant, E2E).
3. No new disallowed dependency licenses.
4. No secrets or document contents in logs.
5. Works on macOS, Windows and Linux (or is explicitly flagged as platform-specific).
6. Destructive operations are confirmed and cancellable.
7. Docs and `CHANGELOG.md` updated.

---

## 10. Working agreement with the AI assistant

- **Work in small steps.** Propose a short plan, then implement one milestone item at a time.
- **Ask before** adding a new dependency, changing the architecture, or touching security-sensitive code (IPC, credentials, CSP).
- **Explain trade-offs** when several approaches exist; recommend one.
- **Never invent APIs.** If unsure about a library's current API, say so and check its documentation.
- **Keep Pro out of core.** If a feature seems "enhanced", route it through the plugin API and flag it for review.
- **Prefer boring, well-maintained libraries** over clever or abandoned ones.
- After each task, summarize: what changed, how to run it, how to test it, and what is next.

---

## 11. First prompts to give the AI

**Prompt 1: scaffold**

> Read `KWERRO_PROJECT_BRIEF.md`. Complete Milestone 0 only. Scaffold the pnpm monorepo with Electron, TypeScript (strict), React and Vite, following the repository layout and Electron hardening rules in the brief. Add ESLint, Prettier and Vitest, a GitHub Actions workflow that builds on macOS, Windows and Linux, and the repo hygiene files (GPL-3.0 LICENSE, CONTRIBUTING, FEATURE_POLICY, SECURITY, CODE_OF_CONDUCT, CLA.md placeholder). Implement one typed IPC round trip validated with Zod as a demonstration. Show me the plan first, then wait for my approval before writing code.

**Prompt 2: connections**

> Implement Milestone 1 (Connect). Build the connection manager UI and a main-process `ConnectionService` using the official `mongodb` driver. Support URI and form modes, TLS options and an SSH tunnel. Store credentials with Electron `safeStorage`. Include unit tests and one Playwright E2E test. Never log connection strings.

**Prompt 3: browse**

> Implement Milestone 2 (Browse): sidebar tree and a collection tab with virtualized tree, table and JSON document views, cursor-based pagination, and EJSON-preserving transport over IPC.

Continue milestone by milestone.

---

## 12. Open decisions to resolve early

1. **Final license wording and CLA text:** review with an open-source licensing attorney (about one hour).
2. **Trademark:** run clearance searches for "Kwerro" (IP India, WIPO, USPTO, EUIPO) and register it. **Name settled 2026-11-30:** renamed from Burrowly (burrowly.com and github.com/burrowly belong to others) to **Kwerro Studio**, "Kwerro" for short and as the mark; never "Studio" alone, to stay clear of Studio 3T. Secured: kwerro.com, the GitHub organization `Kwerro`, the npm scope `@kwerro`. Registration waits for traction or the Pro edition.
3. ~~**Shell strategy:** embed mongosh packages or write a custom evaluator (check license compatibility first).~~ **Resolved 2026-11-03:** a custom evaluator, QuickJS in a sandboxed utility process with database calls proxied to main (option B of [docs/research/shell-strategy.md](docs/research/shell-strategy.md)). mongosh's packages are Apache-2.0 apart from one PSF-2.0 dependency, but embedding them would have meant running user code in `node:vm` (escapable) and about 2–10 MB of bundle; no mongosh code is used.
4. **Plugin license policy:** what third-party plugins may do relative to the GPL core.
5. ~~**Telemetry policy:** default off; if ever added, opt-in and documented.~~ **Resolved 2026-11-09:** no telemetry; update checks only when the user turns them on; crash notes stay on the machine and are sent only by the user. Published as [PRIVACY.md](PRIVACY.md).
6. **Visual identity:** logo, palette and typography that do not resemble MongoDB or competitors. **Working identity 2026-12-01:** the icon is a K with a coral prompt cursor ("K_") on an indigo rounded square ([apps/desktop/build/icon.svg](apps/desktop/build/icon.svg)); the palette is the indigo and coral of `packages/ui/src/tokens.css`; type is the system font. Good enough for 0.x releases; revisit with a designer before 1.0.

---

*This brief is a planning document, not legal advice. Have the license, CLA and trademark plan reviewed by a qualified professional before a commercial launch.*
