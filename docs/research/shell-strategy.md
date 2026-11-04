# Shell strategy (Milestone 7): research

Status: **decided 2026-11-03: option B** (QuickJS in a utility process, proxying to main), built
in Milestone 7; see the brief. The text below is the research as it was written.
Date: 2026-11-03. Electron 45.1.0 (Node 24.22.1, V8 15.6, ABI 150), `mongodb` 7.7, pnpm 9.15.

This document answers brief §12 open decision #3 ("embed mongosh packages or write a custom
evaluator"). Section 1 covers embedding mongosh's open-source packages, section 2 a custom
evaluator, and section 3 the questions both share. Then come a comparison, a recommendation,
the decisions needed, and the dependencies each option would add.

## How this was checked

- Package metadata comes from the npm registry (`npm view <pkg>@<version>`), and licenses from
  each published `package.json` and the `LICENSE` file inside the published tarball.
- Throwaway installs were made outside the repo, in a scratch folder. They used
  `pnpm install --ignore-scripts`, so no install script ran. Install scripts were found by reading each
  package's `package.json` instead. Licenses were listed with `pnpm licenses list --json --prod`
  and checked against the `ALLOWED` set copied from `scripts/licenses.mjs`.
- Bundled sizes come from esbuild 0.25.10 (`--bundle --platform=node --minify`), with
  `mongodb`, `bson` and native modules left external, because the app already ships the first
  two.
- Three small probes were run:
  1. the bundled mongosh evaluator in `node:vm` with a stub service provider
  2. an Electron 45 `utilityProcess` from the app's own Electron binary
  3. QuickJS through `quickjs-emscripten-core`

  The results quoted below are what they printed.

- "At least two weeks old" means published on or before 2026-10-20. mongosh publishes all its
  packages together, so one release was picked as a coherent set: **mongosh 2.13.0, published
  2026-10-05** (29 days ago). The packages' `gitHead` is mongodb-js/mongosh commit `045a3da`
  ("chore(release): bump packages", 2026-10-05). The newer 2.14.x releases (2026-10-26 and
  2026-10-29) are too recent.

---

## 1. Embedding mongosh's open-source packages

### 1.1 The packages an embedded shell needs

The mongosh CLI (`@mongosh/cli-repl`) is not embeddable: it is a terminal REPL built on Node's
`repl` module, with telemetry, update checks, log files and snippets (see 1.6). An embedding
uses the layers below it. The smoke probe ran with only `shell-api` and `shell-evaluator`, plus
a 30-line host of our own: `ShellInstanceState` and `ShellEvaluator` in a `vm` context.

| Package                                                                                | Role                                                                                                                       | Candidate | Published  | `license` (package.json) | LICENSE file | Needed?                                                                               |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- | ------------------------ | ------------ | ------------------------------------------------------------------------------------- |
| `@mongosh/shell-api`                                                                   | `db`, collections, cursors, `rs`, `sh`, `help`, `print`, `it`, `use`, `show`, bulk, sessions, explain                      | 5.9.2     | 2026-10-05 | Apache-2.0               | Apache-2.0   | Yes                                                                                   |
| `@mongosh/shell-evaluator`                                                             | Rewrites and evaluates one input; handles `use`/`show`/`it` as commands                                                    | 5.9.2     | 2026-10-05 | Apache-2.0               | Apache-2.0   | Yes                                                                                   |
| `@mongosh/async-rewriter2`                                                             | Babel transform that adds implicit `await` (so `db.c.find().toArray()` works without `await`)                              | 2.6.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Yes (exact pin of shell-evaluator)                                                    |
| `@mongosh/service-provider-core`                                                       | The `ServiceProvider` interface the shell API calls for every server operation                                             | 5.6.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Yes (types and base classes)                                                          |
| `@mongosh/errors`                                                                      | Error classes and codes                                                                                                    | 2.6.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Yes                                                                                   |
| `@mongosh/i18n`                                                                        | English strings for `help` and errors                                                                                      | 2.26.0    | 2026-09-18 | Apache-2.0               | Apache-2.0   | Yes                                                                                   |
| `@mongosh/shell-bson`                                                                  | `ObjectId()`, `ISODate()`, `NumberLong()` and the other shell BSON helpers                                                 | 3.2.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Yes                                                                                   |
| `@mongosh/arg-parser`                                                                  | Connection-option parsing, used by shell-api                                                                               | 5.6.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Transitive                                                                            |
| `@mongosh/types`                                                                       | Shared types                                                                                                               | 5.4.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Transitive; see 1.4 for its heavy dependency                                          |
| `@mongosh/autocomplete`                                                                | Completion. The default "new" completer runs the TypeScript compiler (`@mongodb-js/mongodb-ts-autocomplete`, `typescript`) | 5.9.2     | 2026-10-05 | Apache-2.0               | Apache-2.0   | Optional; see 1.3                                                                     |
| `@mongosh/history`                                                                     | Removes sensitive commands (passwords, URIs) from history lines                                                            | 2.6.0     | 2026-09-18 | Apache-2.0               | Apache-2.0   | Optional (16 KB; we already store history ourselves)                                  |
| `@mongosh/browser-runtime-core`                                                        | `OpenContextRuntime`: a 50-line host that ties evaluator, state and autocompleter together                                 | 5.11.2    | 2026-10-05 | Apache-2.0               | Apache-2.0   | Optional (we would write our own host)                                                |
| `@mongosh/browser-runtime-electron`                                                    | Runs `browser-runtime-core` in an Electron renderer with `vm`                                                              | 5.11.2    | 2026-10-05 | Apache-2.0               | Apache-2.0   | **No**: it expects a renderer with Node access, which our hardening forbids           |
| `@mongosh/service-provider-node-driver`                                                | A `ServiceProvider` that owns its own `MongoClient`                                                                        | 5.6.2     | 2026-10-05 | Apache-2.0               | Apache-2.0   | Only with the "own client" design (3.1), which this document advises against          |
| `@mongosh/node-runtime-worker-thread`                                                  | Runs the shell in a worker thread with its own client; `interruptor` stops busy JavaScript                                 | 5.4.2     | 2026-10-05 | Apache-2.0               | —            | **No**: 15.5 MB prebundled, its own client, and `interruptor` is a native addon (1.4) |
| `@mongosh/cli-repl`, `@mongosh/logging`, `@mongosh/snippet-manager`, `@mongosh/editor` | The terminal shell, telemetry and log files, npm snippets, external editor                                                 | —         | —          | Apache-2.0               | —            | **Never**: these hold every phone-home feature (1.6)                                  |

Sources: `npm view @mongosh/<name>@<version> license repository.url gitHead`. Repository
license: <https://github.com/mongodb-js/mongosh/blob/main/LICENSE> (GitHub reports
Apache-2.0). Each published tarball carries the full Apache-2.0 text as `LICENSE`, and **none
carries a `NOTICE` file**.

### 1.2 Transitive dependencies and their licenses

Three sets were installed, each run through `pnpm licenses list --json --prod` and the
repo's `ALLOWED` set:

| Set                                                                                                       | Packages | Licenses found                                                                                                                                                              | Not on our allowlist       |
| --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **C, minimal:** shell-api, shell-evaluator, service-provider-core, errors, i18n, shell-bson               | 181      | MIT 153, Apache-2.0 16, ISC 9, BSD-2-Clause 1, CC-BY-4.0 1 (`caniuse-lite`), PSF-2.0 1                                                                                      | `argparse@3.0.4` (PSF-2.0) |
| **A, full UI layer:** C + autocomplete, browser-runtime-core, history, types, arg-parser, async-rewriter2 | 334      | MIT 266, Apache-2.0 36, ISC 15, BSD-3-Clause 5, BSD-2-Clause 5, CC-BY-4.0, BlueOak-1.0.0, 0BSD, Unlicense, `(MIT OR WTFPL)`, `(BSD-2-Clause OR MIT OR Apache-2.0)`, PSF-2.0 | `argparse@3.0.4` (PSF-2.0) |
| **B, own client:** A + service-provider-node-driver                                                       | 365      | as A, with Apache-2.0 63 (the AWS SDK, `gcp-metadata`)                                                                                                                      | `argparse@3.0.4` (PSF-2.0) |

- **No package is unlicensed, non-SPDX, SSPL, AGPL, BSL, proprietary or source-available.**
- **The one failure:** `argparse@3.0.4` is PSF-2.0. It comes from `@mongosh/shell-api` → `@mongodb-js/mongodb-schema@12.8.12` → `js-yaml@5.5.0` → `argparse`. Our allowlist has `Python-2.0`, the identifier `argparse@2` uses, but not `PSF-2.0`.
  - The PSF License 2.0 is permissive and the FSF lists it as GPL-compatible.
  - `argparse` is only `js-yaml`'s command-line parser, which a bundle would leave out if unused. pnpm's licence listing still counts it, so `pnpm check` would fail.
  - The fix is either a `REVIEWED` entry with a written reason, or adding `PSF-2.0` to `ALLOWED`: **decision D8**.
- **The repo already ships `@mongodb-js/saslprep` (MIT).** Every `@mongodb-js/*` package in these sets is Apache-2.0 or MIT. None of them is Compass, which is SSPL (see 1.9).

### 1.3 Size added to the app

For scale: today's main bundle (`apps/desktop/out/main/index.js`) is 3.0 MB, and `out/` is
12 MB.

| What                                                               | Installed (`node_modules`) | Bundled, minified | Gzipped | Main contributors                                                                                                                                                                                 |
| ------------------------------------------------------------------ | -------------------------- | ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set C (evaluator and shell API, no autocomplete)                   | 58 MB                      | **2.27 MB**       | 0.56 MB | Babel (parser, types, core, helpers, traverse, generator: about 1.0 MB), shell-api 285 KB, `tr46`/`whatwg-url` 280 KB (from `mongodb-connection-string-url`), async-rewriter2 118 KB, i18n 106 KB |
| Set A (with mongosh's autocomplete through `browser-runtime-core`) | 116 MB                     | **10.05 MB**      | 2.34 MB | `@mongodb-js/mongodb-ts-autocomplete` 3.6 MB (embedded `.d.ts` text), `typescript` 3.6 MB, then as C                                                                                              |
| Set B (own client)                                                 | 131 MB                     | not bundled       | —       | As A, plus the OIDC plugin, proxy support, AWS SDK and native modules                                                                                                                             |

Set A roughly doubles `out/`. mongosh's older completer (`completer()`, selected with
`USE_NEW_AUTOCOMPLETE=0`) avoids TypeScript, but it is the legacy path. Monaco completion
driven by our own method table (as in Script mode) costs nothing extra: **decision D6**.

### 1.4 Native modules and install scripts

| Package (version)                        | Reached through                                         | How it builds                                                    | Electron rebuild?                              | Status                                                                                   |
| ---------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `kerberos` 7.0.0                         | driver; devtools-connect                                | `install: prebuild-install --runtime napi \|\| node-gyp rebuild` | No (Node-API)                                  | Already shipped and staged by `scripts/native-modules.mjs`                               |
| `mongodb-client-encryption` 7.2.1        | `@mongodb-js/devtools-connect` (optional dependency)    | `install: prebuild-install --runtime napi \|\| node-gyp rebuild` | No (Node-API)                                  | **Must not ship** (1.7). Not installed in the repo today (the driver's peer is optional) |
| `os-dns-native` 2.1.3                    | devtools-connect                                        | `install: node-gyp rebuild`, no prebuilds                        | No (node-addon-api), but needs a C++ toolchain | Not needed                                                                               |
| `macos-export-certificate-and-key` 2.0.1 | devtools-connect → devtools-proxy-support → `system-ca` | `install: node-gyp rebuild`, no prebuilds                        | No (node-addon-api), but needs a toolchain     | Not needed                                                                               |
| `cpu-features` 0.0.10                    | `ssh2` (optional)                                       | `install: node buildcheck.js … && node-gyp rebuild`              | Yes (NAN)                                      | Already skipped by `skipOptionalNativeAddons` in `electron.vite.config.ts`               |
| `ssh2` 1.17.0                            | devtools-proxy-support                                  | `install: node install.js` (optional crypto addon)               | —                                              | Already a dependency; its addon is already skipped                                       |
| `interruptor` 2.0.0                      | `@mongosh/node-runtime-worker-thread`                   | `install: node-gyp rebuild`, no prebuilds                        | Must be built per target                       | Not needed (we would not use that package)                                               |

All of them except `interruptor` arrive through **`@mongosh/types` → `@mongodb-js/devtools-connect`**.

- `@mongosh/types` imports `devtools-connect` only for types (`import type { ConnectEventMap }`), yet lists it as a runtime dependency.
- Set C does not install `@mongosh/types` at all, so it has **no native modules and no install scripts**.
- Sets A and B install it. It does not reach a bundle, since type imports are erased, but it does fill `node_modules` and the license gate. The fix is a `pnpm.overrides` entry that drops it; that override needs testing before we rely on it.

### 1.5 Apache-2.0: obligations, patents, GPL and Pro

- **Notices (Apache-2.0 §4).** When we redistribute, we must:
  - include a copy of the license
  - keep the packages' copyright and license notices
  - mark any file we modify
  - pass on a `NOTICE` file's attributions if the work has one

  None of the published packages has a `NOTICE` file. `pnpm licenses:notices` already lists
  every production dependency with its license in `THIRD_PARTY_NOTICES.md`. Two changes would
  complete the job:
  1. ship the license texts, not only the names: the packaged app should carry the Apache-2.0
     text (once, since it is identical) and each MIT/BSD copyright line
  2. add a line on the About screen ("Includes open-source components; see Third-party
     notices") that opens the file

  Apache-2.0 does not require naming mongosh in the UI.

- **Patents (§3).** Each contributor grants a patent license for its contributions. That
  license ends for anyone who sues claiming the work infringes a patent. This is the usual
  Apache term, and it constrains only litigation.
- **GPL-3.0-or-later.** The FSF considers Apache-2.0 compatible with GPLv3, one way: Apache
  code may be combined into a GPLv3 work, and the combined app is distributed under GPLv3,
  with the Apache parts keeping their notices. (It is incompatible with GPLv2-only, which we
  do not use.)
- **A proprietary Pro plugin.** Apache-2.0 places no copyleft on anything, so these packages
  add no constraint beyond what the GPL core already imposes. If Pro called the shell through
  the plugin API, the question is the one open in §12 #4 (what may link against the GPL
  core), unchanged. A Pro package could also depend on these Apache packages directly, under
  Apache terms. Nothing here needs a lawyer that #4 does not already need.

### 1.6 Phone-home and runtime features to turn off or leave out

The evaluated code paths were checked by grepping every file that reaches the set-C bundle for
`fetch(`, `http(s)`, `net`, `tls`, `dns`, `child_process` and `fs`.

**Findings:**

- No network calls. The two `fetch(` hits are inside embedded TypeScript declaration strings
  (`shell-api/lib/api-export.js`, `mongodb-ts-autocomplete/dist/types`), not code.
- `fs` appears in Babel and browserslist (config lookup only). `async-rewriter2` calls Babel
  with `configFile: false`, `babelrc: false` and `browserslistConfigFile: false`, so nothing is
  read.

| Feature                                                                                       | Where it lives                                                                                                                           | In an embedding                                                                                                                                                 |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Telemetry (Segment), device and machine ids                                                   | `@mongosh/cli-repl` (`setup-analytics.js`, `device-id.js`), `@mongosh/logging`, `@mongodb-js/device-id`, `@mongodb-js/native-machine-id` | Not installed. `enableTelemetry()`/`disableTelemetry()` in shell-api only call our `setConfig` listener, so we answer "not available"                           |
| Update checks                                                                                 | `cli-repl` (`update-notification-manager.js`, `fetchUpdateMetadata`)                                                                     | Not installed                                                                                                                                                   |
| Log files (`~/.mongodb/mongosh`)                                                              | `cli-repl`, `mongodb-log-writer`                                                                                                         | Not used. `mongodb-log-writer` arrives only through `@mongosh/types`' type dependency                                                                           |
| Snippets (`snippet install`: npm packages fetched at run time)                                | `@mongosh/snippet-manager`                                                                                                               | Not installed                                                                                                                                                   |
| `load(file)`                                                                                  | shell-api calls our `onLoad` listener                                                                                                    | Throws `load is not currently implemented for this platform` (probe) unless we provide `onLoad`. We would not                                                   |
| `require()`, `process`, `fs` in user code                                                     | The CLI gives them; the embedding gives what the `vm` context holds                                                                      | Not in the context, but `node:vm` does not stop user code reaching them (3.1)                                                                                   |
| `Mongo()`, `connect()` (new connections, credentials)                                         | shell-api calls `assertCLI`                                                                                                              | With platform `Compass` or `Browser`: `new Mongo connections are not supported for current platform` (probe). Burrowly would report a platform other than `CLI` |
| `edit` (external editor)                                                                      | `@mongosh/editor`                                                                                                                        | Not installed                                                                                                                                                   |
| `passwordPrompt()`                                                                            | shell-api calls our `onPrompt`                                                                                                           | Our choice (decision D7)                                                                                                                                        |
| System CA store, PAC proxies, OIDC browser sign-in, cloud metadata (AWS IMDS, `gcp-metadata`) | devtools-connect and service-provider-node-driver                                                                                        | Only with the own-client design (set B), which would also open a local HTTP server for OIDC redirects                                                           |

### 1.7 Components never to bundle

- **Client-side field-level encryption.**
  - `mongodb-client-encryption` is Apache-2.0, but it is only useful with automatic encryption's query analysis.
  - That analysis needs **`mongo_crypt_shared`** (the `crypt_shared` library) or **`mongocryptd`**. Both are distributed by MongoDB under its Enterprise and Atlas terms, not an open-source license, and `cli-repl`'s `crypt-library-paths.js` looks for them on disk.
  - We would ship none of them. Shell-api's `ClientEncryption`, `KeyVault`, `getClientEncryption()` and `getKeyVault()` need a raw client, which our provider would not give. They would fail with a clear message.
- **Enterprise-only parts.** Nothing in set C is Enterprise-only. The Enterprise pieces are the encryption binaries above, and LDAP and Kerberos support on the server side. Kerberos on the client side we already ship.
- **Compass.** SSPL. It must not be used in any way (1.9).

### 1.8 Trademark

Brief §3 rule 2 and `TRADEMARK.md` allow "MongoDB" and "mongosh" only descriptively, never as
or at the start of our product or feature name.

- **Name:** the feature is called **Shell** (for example "Shell tab"), never "Mongo Shell",
  "mongosh" or "MongoDB Shell".
- **Acceptable descriptions:**
  - "accepts mongosh-compatible syntax"
  - "runs shell commands compatible with mongosh"
  - "built on the open-source mongosh packages (Apache-2.0)"
- **Notice:** keep `TRADEMARK.md`'s statement that MongoDB is a trademark of MongoDB, Inc.,
  and that Burrowly is not affiliated with or endorsed by it. Add "mongosh" to the names it
  mentions.
- **UI:** no MongoDB logo, and no mongosh prompt styling copied from the CLI. Our output views
  are our own.

### 1.9 Depending on a package versus copying code (for your decision)

Hard rule 1 says to never copy code, assets, text or UI from Compass, mongosh or Studio 3T.

- **Depending on a package** means installing the package unmodified from npm, at a pinned
  version, under its license, with its notices kept. We call its public API (here
  `ShellInstanceState`, `ShellEvaluator`, the `ServiceProvider` interface). Its code stays in
  its package. None of its source enters our repository. Upstream fixes arrive by bumping the
  version.
- **Copying** means taking its source (or its UI, text or layout) into our files, adapting it,
  or reproducing it closely. That is what rule 1 forbids, whatever the license.

Some cases sit near the line:

- **Text the package itself prints.** `db.help()`, `rs.help()` and error messages come from
  `@mongosh/i18n` and would appear in our UI. That is the package's own output, shown by the
  package, not text we copied. It is still mongosh's wording on our screen.
- **Our own host.** We would write our own glue code, of about the size of
  `browser-runtime-core`'s `OpenContextRuntime` (about 50 lines). It must be written from the
  packages' public types and documentation, not from that file.
- **Patches.** If we patched a package (`pnpm patch`), that would be modifying Apache code: it
  is allowed, with a change notice, but it moves toward "copying". The safer rule is to file
  bugs upstream and never patch.
- **Compass is different.** Its repository's `LICENSE` is the **Server Side Public License,
  version 1** (checked: <https://github.com/mongodb-js/compass/blob/main/LICENSE>). SSPL is
  disallowed by §3 rule 4. Compass must not be used, read for implementation or depended on.
  That includes its packages, its UI, and its `compass-shell` and `compass-editor` components.
  The `@mongodb-js/*` packages that sets A to C pull in are separate, Apache-2.0 or MIT
  libraries, not Compass.

**Decision D4:** does depending on unmodified, published mongosh packages satisfy hard rule
1, and is their own printed help and error text acceptable in our UI?

### 1.10 What the embedding probe showed

The bundled set-C evaluator, in `node:vm` with a stub service provider:

```text
"1 + 1"                                        => 2
"let n = 0; for (let i = 0; i < 4; i++) n += i; n"   => 6
"print('hi')"                                  => printed ["hi"]
"ObjectId(\"64b7f0000000000000000000\")"       => ObjectId
"db.getName()"                                 => "test"
"db.coll.find({a: 1}).toArray()"               => [] (one find call reached the provider)
"db.runCommand({ping: 1})"                     => runCommandWithCheck("test", ping)
"load('x.js')"                                 => MongoshUnimplementedError COMMON-90002
"new Mongo('mongodb://evil')"                  => MongoshUnimplementedError COMMON-90002
"const x = await Promise.resolve(2); x * 3"    => SyntaxError: 'await' is only allowed within async functions
```

**An explicit top-level `await` fails.** The evaluator only adds implicit awaits. The mongosh CLI
supports `await` at the top level through Node's own `repl` module (`repl.eval` in
`cli-repl/lib/mongosh-repl.js`), not through these packages. An embedding would need its own
handling. Implicit await, the usual mongosh style, works.

---

## 2. A custom evaluator

There are two separate choices: **where** JavaScript runs (a process or thread) and **what
runs it** (an engine). The rows below mix them, as the brief does, and each row says which
choice it is.

| Option                                                     | Kind   | License                                                     | Size                                                        | Native?                            | Security boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Top-level `await`                                                                                                                                                   | Cost of a mongosh-compatible API                                       |
| ---------------------------------------------------------- | ------ | ----------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Electron `utilityProcess`**                              | where  | MIT (Electron)                                              | none (part of Electron)                                     | no                                 | **Process isolation only.** A crash, hang or out-of-memory stays in that process, and it holds nothing we do not give it. It is a full Node environment: `utilityProcess.fork` has no sandbox option, and the probe showed `--permission` in `execArgv` is ignored                                                                                                                                                                                                                      | n/a                                                                                                                                                                 | n/a                                                                    |
| **Worker thread** (`node:worker_threads`)                  | where  | MIT (Node)                                                  | none                                                        | no                                 | A separate isolate, but **the same OS process**. In main this is ruled out. Inside the utility process it is useful as a thread that can be stopped (3.3)                                                                                                                                                                                                                                                                                                                               | n/a                                                                                                                                                                 | n/a                                                                    |
| **`node:vm`**                                              | engine | MIT (Node)                                                  | none                                                        | no                                 | **None.** Node's docs say it is not a security mechanism. Probe: one line, `this.constructor.constructor('return process')()`, gave the host `process`; `child_process`, `worker_threads` and raw sockets then worked                                                                                                                                                                                                                                                                   | Not on its own (mongosh's rewriter adds implicit await; explicit top-level await needs extra handling)                                                              | Low with mongosh's packages (this is what they use); high without them |
| **QuickJS** (`quickjs-emscripten-core` + one wasm variant) | engine | MIT (QuickJS © Bellard and Gordon; bindings © Teton-Landis) | 3 packages, 2.1 MB installed; ships 57 KB JS + 1.03 MB wasm | no (WebAssembly)                   | **Real.** A separate interpreter in wasm with no Node, `require`, `process` or `fetch` unless we expose them (probe: all `undefined`, also through `constructor.constructor`). A memory limit through a bounded `WebAssembly.Memory` (corrected in slice 1: QuickJS's own `setMemoryLimit` does not hold in this build, and the probe's `out of memory` came from the 2 GB WebAssembly cap). An interrupt handler (probe: `while (true) {}` stopped after 202 ms, context still usable) | Yes. ES2023 with module-mode top-level await (probe). Asyncified host functions let `db.c.find().toArray()` look synchronous, like mongosh's implicit await (probe) | **High.** We write the whole shell API (2.1)                           |
| **isolated-vm** 7.0.1 (ISC)                                | engine | ISC                                                         | 21 MB unpacked                                              | **yes** (V8 C++ API, not Node-API) | Strong: a separate V8 isolate, but its README warns that leaking any of its objects to user code is "trivial" to escalate from                                                                                                                                                                                                                                                                                                                                                          | Yes (V8)                                                                                                                                                            | High (as QuickJS)                                                      |

**isolated-vm is ruled out.**

- It is in "maintenance mode" (README).
- Each major version matches one Node line (7.x is for Node 26). Its prebuilds are for Node's
  ABI only.
- It would have to be compiled against Electron 45's V8 15.6, which differs from Node 24's.
  Electron is not a supported target.
- Every Electron upgrade would risk breaking it, which is against "keep Electron up to date".

### 2.1 What a custom evaluator must provide

A custom evaluator would be QuickJS inside a utility process (3.1). We would write:

- **Globals and BSON helpers inside QuickJS:**
  - `db`, `use`, `show dbs`/`collections`/`users`/`roles`/`profile`, `it`
  - `print`/`printjson`, `sleep`
  - `ObjectId`, `ISODate`/`Date`, `NumberInt`, `NumberLong`, `NumberDecimal`, `UUID`,
    `BinData`, `Timestamp`, `MinKey`/`MaxKey`, `Code`, `DBRef`, `RegExp`

  The BSON values cross into the host as canonical Extended JSON, never as plain JSON.

- **Database and collection objects with every method in `packages/core`'s method table.**
  - The method table already lists about 100 methods with their argument kinds, options and
    chains, and main already validates and runs them (Milestone 6.5).
  - In the shell, arguments are real values rather than literals. Main still checks each call
    against the same table before anything is sent.
- **Cursors:** `next`, `hasNext`, `tryNext`, `toArray`, `forEach`, `map`, `itcount`, `close`,
  the cursor modifiers, and `it` with batches of 20.
- **The rest:**
  - change streams
  - sessions and transactions
  - bulk builders (`initializeOrderedBulkOp`)
  - `rs.*` and `sh.*` as commands
  - `help`
  - shell-style error messages
- **Help and error text, written by us** (hard rule 1).

The effort is large: several weeks before it matches what users expect from mongosh. There will
be compatibility gaps at first: unusual helpers, exact output formatting, `help` coverage.
QuickJS is an interpreter, so CPU-heavy loops run far slower than in V8. Shell scripts are
mostly I/O-bound, so this rarely matters.

### 2.2 mongosh's packages inside QuickJS (considered, not tested)

A hybrid would run shell-api inside QuickJS. That would mean bundling about 2.3 MB of
JavaScript, including Babel (run on every input), plus shims for Node's `events`, `util` and
`buffer`, and implementing `ServiceProvider` as asyncified host calls. It would combine
QuickJS's boundary with mongosh's API. It was not measured. Babel's per-input cost in an
interpreter and the Node shims make it a research project of its own, so it is not proposed.

---

## 3. Questions shared by both strategies

### 3.1 Where user JavaScript runs, and how it reaches the database

- **Never in the renderer.** Its CSP has `script-src 'self'` and no `unsafe-eval`, and it has no
  Node access. This rules out `@mongosh/browser-runtime-electron`.
- **Never in main.** Main holds every `MongoClient`, the SSH tunnels, `safeStorage` and the
  IPC handlers. A worker thread there shares the process.
- **In one Electron `utilityProcess` per shell tab** (or per connection: a plan detail). It
  has no credentials, no Electron APIs, no IPC to the renderer, and one `MessagePort` to main.
  Main kills and respawns it as needed.

There are two ways it could reach the database.

#### (a) Proxy driver calls to main's existing client (recommended)

The shell's service provider (mongosh's `ServiceProvider`, or our own API's host functions)
turns each operation into a message to main. Main runs it on the connection's existing client.

- **Main stays the only owner** of clients, credentials, tunnels, Kerberos and AWS providers.
- **Every rule stays in main:** read-only, the write guard, `aggregateRead`, the command
  checks, logging. A call is mapped to a fixed function through an exhaustive switch over
  operation kinds, never looked up by name from the user's text (as in `script-writes.ts`).
- **Command documents** that are not written out in the code will need a sanctioned module,
  like `run-command.ts`, plus an ESLint exception for that one file. This adds an exception;
  it does not loosen a guard.
- **The cost:**
  - cursors, change streams and sessions become handles that main keeps, with ids, batches,
    limits and clean-up when the tab or process ends
  - mongosh's `ServiceProvider` has about 50 methods; cursors add about 30
  - `getRawClient()` returns nothing, which disables client-side encryption (1.7), as
    intended

#### (b) Its own client in the shell process (flagged, advised against)

The shell process would run `service-provider-node-driver` with a `MongoClient` of its own.

- **Credentials would have to reach that process:** the password or a URI carrying it, the
  Kerberos and AWS settings, X.509 files, and the SSH tunnel (through main's local SOCKS
  proxy). That changes credential handling.
- **Read-only could not be enforced.** User code escapes `node:vm` in one line (2), reaches
  the raw client, and writes. Read-only would become a polite request.
- **It brings set B:** OIDC browser sign-in with a local HTTP server, the system CA store, PAC
  proxies, cloud metadata calls, and native modules.

**Decision D2:** proxy (a), or own client (b), which touches credential handling.

**What holds even with (a):**

- **With `node:vm` (strategy A)**, escaped user code holds a Node process with the user's OS
  rights. It can read files and open sockets, as the mongosh CLI can (it hands users
  `require`). It holds no credentials, so it cannot authenticate to the server.
- **Unauthenticated servers.** On a server with no authentication (a local development
  server), escaped code could open its own socket and write, read-only or not.
  - With QuickJS (strategy B) there is no such escape.
  - With A, `SECURITY.md` would say plainly that read-only stops the app's own commands, and
    that the server's roles are the real control.
  - This matters for scripts pasted from untrusted sources, not for the user's own code,
    which already runs as the user.

### 3.2 Read-only connections

Options, with all checks in main and before anything is sent:

1. **Refuse the shell on read-only connections.** Simplest and safest, and the least useful.
2. **Enforce in main's proxy (recommended):**
   - every writing operation (insert, update, delete, `findOneAnd…`, bulk, index and
     collection writes, drops, renames) is refused with `READ_ONLY`
   - `aggregate` goes through `aggregateRead`, which refuses `$out` and `$merge`, nested ones
     included
   - `runCommand`/`adminCommand` are allowed only for an **allowlist** of read commands: the
     current `run-command.ts` list, extended for the shell with `listDatabases`,
     `replSetGetStatus`, `replSetGetConfig`, `getCmdLineOpts`, `usersInfo`, `rolesInfo`,
     `currentOp`, `top` and similar, each with field checks
   - any other command is refused. Shell helpers such as `db.createUser` or `rs.reconfig`
     arrive as their commands, so the allowlist covers them too
   - the `COMMAND_WRITES` list stays the lint guard. An allowlist, not a denylist, is what
     protects read-only, so new server commands are refused by default
3. **Intercept by name inside the shell process.** Unsafe with `node:vm`, because user code can
   replace or bypass anything in-process. It would be acceptable with QuickJS only as an early
   message, never as the enforcement.

Writable connections need the same main-side mapping for logging and the destructive-command
policy, which comes in Step 2 with the plan.

**Decision D3:** option 1 or 2.

### 3.3 Stop and time limits

- **Server operations.** Main tags every operation it runs for a shell evaluation with a
  comment, `burrowly-shell:<evaluationId>`. Stop finds those operations with `$currentOp` and
  ends them with `killOp`, as `WriteService.killOperations` does. Each operation also gets a
  server-side `maxTimeMS` (30 s for reads, as in Script mode; writes as in Milestone 6.5). A
  user's own `maxTimeMS` may lower it, never raise it.
  - **Cursors:** main closes the evaluation's cursors and change streams.
- **Busy JavaScript** (`while (true) {}`):
  - **QuickJS:** the interrupt handler stops it, and **the shell's variables survive**. The
    handler needs a flag that can change while JavaScript is running. QuickJS therefore runs
    in a worker thread inside the utility process, which sets a shared flag (`Atomics`) when
    Stop arrives. A deadline gives the evaluation's overall time limit.
  - **`node:vm`:** the `timeout` option covers only synchronous code, and rewritten mongosh
    code is asynchronous. mongosh uses the native `interruptor` addon, which we would not
    ship. The fallback is to kill and respawn the utility process after a grace period:
    **the shell's variables are lost**, and the tab says so (**decision D5**).
- **Memory:** QuickJS gets a hard limit from a bounded `WebAssembly.Memory` per session (its own `setMemoryLimit` does not hold in this build; found in slice 1). With `node:vm`, the limit is
  `--max-old-space-size` for the utility process (to be checked against Electron's
  `execArgv`, since `--permission` was ignored), or a crash and respawn.
- **Defaults to agree in the plan:** an overall time limit for each evaluation (for example
  10 minutes, with Stop always available), and a cap on queued output.

### 3.4 Output

- **Every BSON type kept.** Values leave the shell process as canonical Extended JSON
  (`EJSON.serialize(…, { relaxed: false })`, or our own for QuickJS values), never as plain
  JSON. The renderer shows them in the existing tree, table and JSON views.
- **Result kinds.** mongosh's evaluator returns a `type` and a `printable`, for example
  `Cursor`, `Document`, `ExplainOutput`, `Help`, `InsertOneResult` or `StatsResult`. Our own
  evaluator would return the same kinds of results.
- **Cursors and `it`.** An unconsumed cursor shows its first batch of 20, and `it` shows the
  next one. The cursor stays open in main until it ends, a new one replaces it, or the tab
  closes.
- **`print`, `printjson` and `console.log`** go to an output stream, ordered with results.
- **Budgets:** as in Script mode, 16 MB of Extended JSON per result, marked "cut short" when
  reached. Printed output is capped per evaluation (for example 10,000 lines or 8 MB), with
  the oldest output dropped and counted.
- **Never logged:** input, output, values, server messages, and command names outside the
  allowlist. Only operation kinds, error codes and counts.

### 3.5 What is left out, and why

- **`load()`, `require()` and file access.** They would read arbitrary files into a
  process that talks to the database. Scripts can be pasted or opened into the editor instead.
- **Snippets and package installs.** They fetch code from npm at run time.
- **`Mongo()`, `connect()` and `db.getMongo().…` new connections.** They need credentials in
  the shell. Connections are made in the connection manager.
- **Client-side field-level encryption** (1.7).
- **`edit`** (external editor), and **`exit`/`quit`** (or they close the tab: a plan detail).
- **Telemetry commands.** They answer that Burrowly has no telemetry.
- **`passwordPrompt()` and user or role management with passwords** (decision D7). Allowing
  them means a masked prompt in the renderer, the password passing through main to the
  server only in the command, never logged, and history lines removed or redacted (as
  `@mongosh/history` does).

---

## 4. Comparison

|                   | **A. mongosh packages** (set C, in a utilityProcess, `node:vm`, proxy to main)                                                                                                | **B. Custom evaluator** (QuickJS in a utilityProcess, proxy to main)                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Licenses          | Apache-2.0 packages; 181 transitive packages, all allowed except `argparse@3.0.4` (PSF-2.0, needs D8)                                                                         | MIT; 3 packages, all allowed                                                                                                                                     |
| Size added        | 2.27 MB minified (0.56 MB gzipped); +7.8 MB more with mongosh's TypeScript autocomplete                                                                                       | about 1.1 MB (57 KB JS + 1.03 MB wasm)                                                                                                                           |
| Native modules    | None in set C (5 if `@mongosh/types` is installed; avoidable)                                                                                                                 | None                                                                                                                                                             |
| Security boundary | Process only. `node:vm` escapes in one line, and user code holds Node with the user's rights. Safe only because the process holds no credentials and main enforces everything | Interpreter **and** process. No host access, memory limit, interrupts. Read-only is airtight as far as the shell is concerned                                    |
| Stop              | Server operations: `killOp` by comment. Busy JavaScript: kill and respawn, losing the shell's state                                                                           | Server operations: `killOp` by comment. Busy JavaScript: interrupted, state kept                                                                                 |
| Compatibility     | Highest: mongosh's own API, helpers, `help`, `rs`/`sh`, bulk, sessions, explain, implicit await. Gap: explicit top-level `await`                                              | Partial at first, growing from the method table. Top-level `await` and implicit await both work                                                                  |
| Effort            | Medium-large: the proxy `ServiceProvider` (about 80 methods with cursors), the host, output, UI. Upstream releases weekly to track                                            | Large: the whole shell API in QuickJS plus the same proxy, output and UI. Help and errors written by us                                                          |
| Policy            | Needs D4 (rule 1); mongosh's help text appears in our UI; never patch                                                                                                         | No question under rule 1. Fully our own                                                                                                                          |
| Main risks        | A large transitive tree (Babel, `mongodb-schema`, `whatwg-url`) to keep licensed and updated; `node:vm` escape for pasted scripts; state lost on Stop                         | Effort and compatibility gaps users will notice; QuickJS speed for CPU-heavy scripts; asyncify allows one suspended host call at a time, so calls are serialized |

## 5. Recommendation

**B: a custom evaluator in QuickJS, in an Electron utilityProcess, with every database
operation proxied to main.** The reasons, in order:

1. **Security is the project's first rule.** QuickJS is the only option tested that gives a
   real boundary at no native cost. It can be stopped without losing state, and it keeps
   read-only and every Milestone 5–6.5 guard enforceable for scripts the user did not write.
2. **The policy questions disappear.** Hard rule 1 needs no interpretation. No mongosh text
   appears in our UI. The license gate needs no change.
3. **It builds on what exists.** Milestone 6.5's method table, parser, completion, hover help,
   `WriteService` previews, `aggregateRead` and the command checks already describe and
   enforce nearly every method a shell calls. The shell adds real JavaScript around them.
4. **It is small:** about 1.1 MB, 3 MIT packages, no install scripts.

The cost is effort and compatibility. The plan should therefore start with the methods
Script mode already has, plus variables, loops, functions, cursors, `it`, `print`, `use` and
`show`. It should then grow `rs`/`sh`, sessions and bulk builders in later slices, each with
tests.

**If full mongosh compatibility on day one matters more than the stronger boundary, A is
viable**, with:

- set C only (no TypeScript autocomplete, no `@mongosh/types`)
- the proxy to main, and read-only enforced there
- our own Monaco completion
- the respawn-on-Stop behaviour
- the `node:vm` caveat documented in `SECURITY.md`

D4 and D8 must be settled first.

**In either case:** proxy to main (D2 (a)), enforce read-only in main (D3 option 2), never
ship anything from 1.7, and never use Compass.

## 6. Decisions needed

| #       | Decision                                                                                                                                                              | Recommendation                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **D1**  | Strategy: A (mongosh packages) or B (custom QuickJS evaluator)                                                                                                        | B                                                                   |
| **D2**  | Database access: proxy to main's client, or a client of its own in the shell process (**touches credential handling**)                                                | Proxy                                                               |
| **D3**  | Read-only: refuse the shell, or enforce in main with a command allowlist                                                                                              | Enforce in main                                                     |
| **D4**  | (A only) Does depending on unmodified, published mongosh packages satisfy hard rule 1? Is their printed help and error text acceptable in our UI? Never patch them?   | Your call. If yes: unmodified, pinned, never patched                |
| **D5**  | (A only) Stop on busy JavaScript kills the shell process and loses its variables: acceptable?                                                                         | Acceptable with a clear notice, if A                                |
| **D6**  | (A only) Autocomplete: mongosh's TypeScript completer (+7.8 MB), its legacy completer, or ours from the method table                                                  | Ours                                                                |
| **D7**  | `passwordPrompt()` and user or role management with passwords in the shell (masked prompt, never logged, redacted from history), or left out of this milestone        | Leave out of this milestone; revisit with Milestone 9's user viewer |
| **D8**  | (A only) `argparse@3.0.4` (PSF-2.0): a `REVIEWED` entry with a reason, or add `PSF-2.0` to `ALLOWED`                                                                  | A `REVIEWED` entry (narrower)                                       |
| **D9**  | One shell process per tab, or per connection                                                                                                                          | Per tab (state and Stop per tab); decided in the plan               |
| **D10** | The new boundary: a utility process with a `MessagePort` to main, plus new `shell:*` IPC channels and push events between renderer and main. Listed in full in Step 2 | Approve the shape now, the channels with the plan                   |

## 7. Dependencies each option would add

Nothing is added until you approve. Versions are exact and were published on or before
2026-10-20.

**Option B (recommended):**

| Package                                   | Version | Published  | License | Unpacked size         | Transitive dependencies                       |
| ----------------------------------------- | ------- | ---------- | ------- | --------------------- | --------------------------------------------- |
| `quickjs-emscripten-core`                 | 0.32.0  | 2026-02-16 | MIT     | 795 KB                | `@jitl/quickjs-ffi-types` 0.32.0 (MIT, 80 KB) |
| `@jitl/quickjs-wasmfile-release-asyncify` | 0.32.0  | 2026-02-16 | MIT     | 1.2 MB (1.03 MB wasm) | `@jitl/quickjs-ffi-types` 0.32.0              |

- The tree has 3 packages in all: no install scripts, no native code. The wasm must be
  copied into the packaged app next to the main bundle, which a build step handles.
- Not `quickjs-emscripten` (the umbrella package): it pulls in four variants (2.4 MB),
  including debug builds.

**Option A (if chosen):**

| Package                          | Version | Published  | License    | Unpacked size |
| -------------------------------- | ------- | ---------- | ---------- | ------------- |
| `@mongosh/shell-api`             | 5.9.2   | 2026-10-05 | Apache-2.0 | 2.2 MB        |
| `@mongosh/shell-evaluator`       | 5.9.2   | 2026-10-05 | Apache-2.0 | 24 KB         |
| `@mongosh/service-provider-core` | 5.6.0   | 2026-09-18 | Apache-2.0 | 92 KB         |
| `@mongosh/errors`                | 2.6.0   | 2026-09-18 | Apache-2.0 | 47 KB         |
| `@mongosh/i18n`                  | 2.26.0  | 2026-09-18 | Apache-2.0 | 239 KB        |
| `@mongosh/shell-bson`            | 3.2.0   | 2026-09-18 | Apache-2.0 | 135 KB        |

- **The tree:** 181 packages, 58 MB installed, 2.27 MB bundled. Among them:
  - `@mongosh/async-rewriter2` 2.6.0 and `@mongosh/arg-parser` 5.6.x
  - Babel 7.29
  - `@mongodb-js/mongodb-schema` 12.8.x with `js-yaml` 5.5.0 and `argparse` 3.0.4 (PSF-2.0, D8)
  - `mongodb-redact`, `mongodb-build-info`, `mongodb-connection-string-url` 7.x (with `whatwg-url` and `tr46`)
  - a second copy of `mongodb` and `bson` if the version ranges do not dedupe with ours: shell-api asks for `mongodb` ^7.5.0 and `bson` ^7.3.1; we have `mongodb` ^7.7.0
- **Flexible ranges:** several of these packages use caret ranges, so `pnpm-lock.yaml` pins
  the resolved versions. The tree would be checked again when added.

## Appendix: reproducing the measurements

Everything ran in a scratch folder outside the repo:

1. A `package.json` per set, with the versions above.
2. `pnpm install --ignore-scripts`, then `pnpm licenses list --json --prod`.
3. A copy of `ALLOWED` and `isAllowedExpression` from `scripts/licenses.mjs` to check the
   output.
4. `find node_modules/.pnpm -name binding.gyp -o -name '*.node'` for native code, and each
   `package.json`'s `preinstall`/`install`/`postinstall` for install scripts.
5. esbuild 0.25.10 with `--metafile` for bundled sizes per package.

The `utilityProcess` probe ran a 20-line `main.js` with the app's Electron 45.1.0 binary,
with `utilityProcess.fork` called with and without `execArgv: ['--permission']`.
