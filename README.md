# Kwerro Studio

**Kwerro Studio: a free, open-source GUI for MongoDB.**

Kwerro Studio (Kwerro for short) is a cross-platform desktop client (macOS, Windows and Linux) for working with MongoDB
databases: browse, query, aggregate, edit, import/export and analyze, with no artificial
restrictions on everyday features. See [FEATURE_POLICY.md](FEATURE_POLICY.md) for what is free
forever.

**[kwerro.com](https://kwerro.com)** · [Download](https://kwerro.com/download) · [Releases](https://github.com/Kwerro/kwerro-studio/releases) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/main-dark.png">
  <img alt="Kwerro Studio: connections in folders, a session named Order audit, tabs grouped into Shop and Analytics, and open orders filtered in a table." src="docs/images/main-light.png">
</picture>

> **Status:** early development. Milestones 0 (foundation), 1 (connect), 2 (browse), 3
> (enterprise authentication), 4 (query), 5 (edit), 6 (aggregation), 6.5 (script methods),
> 7 (shell), 7.5 (shell users and roles), 8 (data movement) and 9 (analysis and ops) are
> complete, as are Milestones 10 (polish and release), 10.5 (sessions and data compare) and 10.6
> (visual fixes, duplicate tabs, copy menus, connection files). You
> can save, test and open
> connections, with TLS, SSH tunnels, AWS IAM, Kerberos and credentials kept in the OS
> keychain. You can then browse databases and collections, page through documents as a tree, a
> table or Extended JSON, and see a collection's statistics, indexes and validation rules. You
> can query collections in a fields editor or as shell-style scripts with autocomplete, keep a
> history of queries and save them, and export results to JSON or CSV. You can edit documents
> in place or as text, insert, clone and delete them, update or delete what a query selects
> after a preview, and undo single-document changes; read-only connections stay read-only. You
> can build aggregation pipelines stage by stage with live previews or as raw text, run them
> (pipelines that write only after a confirmation), save them, and export them to Node.js,
> Python, Java or C# code. Scripts also count, explain, watch changes live, read indexes,
> statistics, server status and read-only commands, and write (inserts, updates, deletes,
> indexes, collections) after a preview and a confirmation. A Shell tab runs JavaScript, as in
> mongosh: variables, loops, cursors, writes, change streams, transactions and help, with
> completion as you type, sandboxed in its own process and asking before anything destructive.
> It manages users and roles too, taking passwords in a window of their own, so they stay out
> of the shell's text and history. You can import JSON, CSV and BSON files with field mapping,
> a preview and a check, export to JSON, CSV or BSON, and dump and restore databases and
> collections in forms `mongodump` and `mongorestore` read, with no MongoDB tools installed.
> Explain plans are drawn as a graph of stages, with collection scans, sorts in memory and hot
> stages marked, and two plans can be compared. Indexes of every kind can be built (with
> progress and Stop), hidden, given a TTL and dropped. A collection's schema can be analysed
> from a sample, values included. A server tab shows status, current operations (with kill)
> and users and roles, and GridFS buckets can be browsed, previewed, uploaded to and saved from.
> Everything can be reached by the keyboard: a command palette (Ctrl/Cmd+Shift+P), Go to
> (Ctrl/Cmd+P), a menu for each platform and a shortcut sheet (F1). Light, dark and the
> system's theme meet WCAG AA contrast and follow high contrast and reduced motion. Updates are
> opt-in and signed; crashes stay on your computer. Your tabs and what you typed in them are
> kept as named sessions as you work; start-up offers them back and connects only what you tick.
> Two collections or query results, on one connection or two, can be compared by `_id`, with
> what is only on one side and which fields changed, and the differences exported. Tabs can be
> duplicated, any field copied from a right-click menu, and connections exported and imported as
> Kwerro or MongoDB Compass files or connection strings.
> See the roadmap in
> [KWERRO_PROJECT_BRIEF.md](KWERRO_PROJECT_BRIEF.md#6-feature-roadmap-build-order).

Kwerro is an independent project and is not affiliated with or endorsed by MongoDB, Inc.
"MongoDB" is a trademark of MongoDB, Inc. and is used here only to describe compatibility.

## Highlights

### Unlimited connections, kept in order

Save as many connections as you like: there is no limit. Sort them into folders, give each a
colour, and mark production read-only so Kwerro refuses every write to it. Import connections from
MongoDB Compass, connection strings or a Kwerro file, and export them again (passwords only if you
choose).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/connections-dark.png">
  <img alt="The connections sidebar: Production and Pre-production folders, coloured connections, and read-only production connections." src="docs/images/connections-light.png" width="260">
</picture>

### Sessions that bring your work back

Kwerro saves your open tabs as you work: filters, scripts, pipelines, shell input and tab groups,
never results. At start-up it offers your sessions back and reconnects only what you tick. Keep a
named session per task and switch between them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sessions-dark.png">
  <img alt="At start-up, Kwerro lists the saved sessions, Order audit with 5 tabs and Analytics review with 1, and asks which connections to reconnect." src="docs/images/sessions-light.png" width="640">
</picture>

### Tab groups and duplicate tabs

Group tabs under a name and one of nine colours, fold a group away when you are done, and
duplicate a tab to try a variation of a query. Groups come back with your session.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tabs-dark.png">
  <img alt="The tab strip with a blue Shop group holding orders, customers and products, and a purple Analytics group holding events." src="docs/images/tabs-light.png" width="640">
</picture>

### Aggregation, stage by stage

Every stage previews what comes out of it. Switch between the builder and raw text, turn stages
off, explain the plan as a graph, and export the pipeline as Node.js, Python, Java or C# code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/aggregation-dark.png">
  <img alt="An aggregation of orders: a $match stage, a $group by region with order counts and revenue previewed, and a $sort stage." src="docs/images/aggregation-light.png" width="720">
</picture>

### A shell you can trust

mongosh-style JavaScript with completion as you type, sandboxed in its own process, asking before
anything destructive. Results show as a tree, a table or JSON.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/shell-dark.png">
  <img alt="The shell: use shop, a count of open orders, and three VIP customers shown as a tree, with completions for db.orders." src="docs/images/shell-light.png" width="720">
</picture>

The screenshots are taken from the built app with sample data by
`pnpm --filter @kwerro/desktop screenshots` (see `apps/desktop/screens/`).

## Getting started

Requirements: **Node.js 22.12+** (24 LTS recommended, see `.nvmrc`) and **pnpm 9**
(`corepack enable` picks up the pinned version).

```sh
make install   # or: pnpm install
make dev       # run the app with hot reload
```

Run `make help` to list all targets. Every target maps to a `pnpm` script, so Windows users
without `make` can run e.g. `pnpm dev`, `pnpm check` directly.

| Task                                                        | make                    | pnpm                          |
| ----------------------------------------------------------- | ----------------------- | ----------------------------- |
| Run in development                                          | `make dev`              | `pnpm dev`                    |
| Build bundles                                               | `make build`            | `pnpm build`                  |
| Format, lint, typecheck, unit tests, license check          | `make check`            | `pnpm check`                  |
| Unit tests (Vitest)                                         | `make test`             | `pnpm test`                   |
| Integration tests against a real `mongod`                   | `make test-integration` | `pnpm test:integration`       |
| E2E tests (Playwright + Electron)                           | `make e2e`              | `pnpm build && pnpm test:e2e` |
| Installers for the current OS (`apps/desktop/release`)      | `make package`          | `pnpm package`                |
| Unpacked app, quick smoke test                              | `make package-dir`      | `pnpm package:dir`            |
| Regenerate [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | `make notices`          | `pnpm licenses:notices`       |

Integration and E2E tests start real MongoDB servers with `mongodb-memory-server`, which
downloads a `mongod` binary (about 100 MB) the first time.

### Installing a release

Download the installer for your system from the
[latest release](https://github.com/Kwerro/kwerro-studio/releases/latest):

- **macOS** (Apple silicon and Intel): `Kwerro-Studio-<version>-mac-universal.dmg`. Signed and
  notarized by Apple.
- **Windows**: [Kwerro in the Microsoft Store](https://apps.microsoft.com/detail/9NL66F8WF7MZ)
  (x64 and Arm), signed by Microsoft and kept up to date by the Store. Or the installer,
  `Kwerro-Studio-<version>-win-setup.exe`, which is not code signed yet: if SmartScreen says
  "Windows protected your PC", choose More info, then Run anyway.
- **Linux**: the `.AppImage` (any distribution), `.deb` (Debian, Ubuntu) or `.rpm` (Fedora,
  RHEL), for x86_64 and arm64.

Or install with a package manager, which also keeps Kwerro up to date:

```sh
# macOS, Homebrew
brew install --cask kwerro/tap/kwerro-studio

# Windows, winget (installs the Microsoft Store version)
winget install --source msstore 9NL66F8WF7MZ

# Windows, Scoop
scoop bucket add kwerro https://github.com/Kwerro/scoop-bucket
scoop install kwerro/kwerro-studio

# Linux: the .deb or .rpm your distribution takes, otherwise the AppImage
wget -qO- https://kwerro.com/install.sh | sh
```

The Linux script ([install.sh](install.sh)) checks the download against the signed checksums and
installs the libraries Kwerro needs; `sh -s -- --help` lists its options. Step-by-step commands
for each distribution are on the [download page](https://kwerro.com/download#linux-install).

A winget package of the installer itself follows once it is code signed.

Each release has a `SHA256SUMS` file and its GPG signature. The release key is [docs/release-key.asc](docs/release-key.asc), fingerprint
`116F 9133 8F2A DBDD 04BD  B228 89F3 F0FA 47AF A80B`. Import it with
`gpg --import release-key.asc`, then check a download with
`gpg --verify SHA256SUMS.asc SHA256SUMS` and `sha256sum -c SHA256SUMS --ignore-missing`
(`shasum -a 256 -c` on macOS). Updates are off until
you turn them on in Settings, and every update is checked against Kwerro's signing key before
it installs. How releases are made: [docs/releasing.md](docs/releasing.md).

### Where Kwerro keeps your data

Saved connections live in the app's user data folder: `connections.json` holds the profiles
and `secrets.json` the encrypted passwords. `queries.json` holds query history and saved
queries, `pipelines.json` pipeline history and saved pipelines, and `shell-history.json` the
inputs run in shells; all are readable by your user only, and each connection's "Remember query
history" setting turns history off for all three. `settings.json` holds your settings and
`crashes.json` the crashes kept on this computer (Settings > Crashes); `sessions/` holds one
file per named session (its tabs and what is typed in them, never results or passwords;
Settings > Sessions turns them off). Kwerro sends none of these, see [PRIVACY.md](PRIVACY.md).
The folder is `~/Library/Application Support/Kwerro Studio` on macOS, `%APPDATA%\Kwerro Studio`
on Windows and `~/.config/Kwerro Studio` on Linux. Passwords are encrypted with the OS keychain
(Electron `safeStorage`) and never written in plain text. On Linux without a keyring, Kwerro
warns that protection is weak.

### Kerberos

Kerberos sign-in uses the system's Kerberos library. macOS and Windows include it. On Linux,
install MIT Kerberos if it is missing (`sudo apt install libgssapi-krb5-2` on Debian and
Ubuntu; Fedora and RHEL always have `krb5-libs`). Without it Kwerro still runs, and only
Kerberos connections say what to install.

On macOS and Linux, get a ticket with `kinit` before connecting; on Windows, Kwerro uses
your domain sign-in or a principal's password. To try Kerberos without a corporate realm, see
[tools/kerberos-lab](tools/kerberos-lab/README.md).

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
    connections/       saved connections, encrypted secrets, MongoDB sessions, SSH tunnels
    shell/             the shell's processes, and its reads, writes and commands in main
    transfer/          import, dump and restore jobs, and the data hosts that run them
  src/shell-host/      the shell's sandbox: a utility process running QuickJS in a worker
  src/data-host/       reads and writes files for jobs, in a utility process per job
  src/preload/         contextBridge API (window.kwerro)
  src/renderer/        React UI
  e2e/                 Playwright tests against the built app
packages/
  shared/              IPC contract (Zod schemas), shared types
  core/                pure TypeScript: connection strings, secrets, redaction, BSON, file formats
  plugin-api/          public plugin interfaces and manifest schema
  shell/               the shell's API inside QuickJS (db, cursors, BSON values, help)
  ui/                  shared React components and design tokens
scripts/               license and SPDX header checks, native module staging
tools/kerberos-lab/    Docker Kerberos realm and MongoDB Enterprise for manual tests
docs/manual-testing/   checklists for what CI cannot test
```

## Architecture in brief

- The **renderer** (React) has no Node.js access and never talks to MongoDB. It calls a narrow,
  typed API exposed by the **preload** script as `window.kwerro`.
- Every IPC channel is declared once in [`packages/shared`](packages/shared/src/ipc/contract.ts)
  with Zod schemas for its request and response. The **main** process checks the sender,
  validates the request, runs the handler and validates the response before replying.
- Renderers run with `contextIsolation`, `sandbox` and no `nodeIntegration`, under a strict
  Content-Security-Policy. Navigation, new windows, webviews and permission requests are blocked.
- MongoDB clients and SSH tunnels live only in the main process (`ConnectionService`), and so
  do AWS credential lookups and the native `kerberos` module, which is loaded only when a
  Kerberos connection needs it. The
  renderer sees connection states and error codes, never a password: it only learns whether one
  is saved. Live state changes are pushed over a validated event channel.
- Reading data happens in the main process too (`BrowseService`). Documents reach the renderer
  one page at a time, as canonical Extended JSON so every BSON type survives, and every read
  has a time limit and can be cancelled. Long lists are virtualized.
- Every change to data goes through one `WriteService` in main, which refuses read-only
  connections before anything is sent. The renderer sends documents and updates as text; main
  parses them again and writes only what changed, checking that nobody changed it meanwhile.
- Script methods are text, read by Kwerro's parser and again in main, which maps each one to
  a fixed operation. `runCommand` takes only an allowlist of read-only commands, checked in main.
  Script writes run through the same `WriteService`, after a preview and a confirmation.
- The **shell** runs user JavaScript in QuickJS (WebAssembly) in a worker of a separate
  utility process, one per shell tab, with a memory cap and a time limit. It has no Node.js,
  no network and no credentials: every database call goes to main as one of a fixed list of
  operations, checked there like a renderer request. Reads, writes and commands then follow
  the same rules as Script mode: an allowlist of commands, read-only enforced in main, writes
  through `WriteService`, destructive ones confirmed by the user.
- **Imports, exports, dumps and restores** run as jobs. A **data host**, a utility process per
  job with no driver, network or credentials, reads and writes the files. Main keeps the driver
  and exchanges documents with the host as checked batches of BSON, so memory stays flat
  whatever the file's size. Every batch written goes through `WriteService`, and jobs go on
  through a window reload. GridFS uploads and saves use the same host, with each chunk checked
  in main.
- **Analysis and ops** read the server in main: explain plans (drawn from Kwerro's own
  reader), `$currentOp` (through a gate that never overlaps a command holding a password, and
  with any other client's user commands left out), `serverStatus`, users and roles (never
  their credentials) and schema samples. Index changes and `killOp` go through `WriteService`,
  previewed or read again first.

Details: [KWERRO_PROJECT_BRIEF.md](KWERRO_PROJECT_BRIEF.md#5-architecture).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). First-time contributors will be asked to sign the
[CLA](CLA.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

Kwerro is licensed under the [GNU General Public License v3.0 or later](LICENSE)
(`GPL-3.0-or-later`). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Kwerro name and logo are covered by
[TRADEMARK.md](TRADEMARK.md).
