# Security policy

Burrowly handles database credentials and data, so we take security reports seriously.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/Burrowly-DB/burrowly/security/advisories/new)
("Report a vulnerability" on the repository's **Security** tab).

Please include:

- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- the Burrowly version and operating system,
- any suggested fix.

We aim to acknowledge reports within **3 working days** and to agree on a fix and disclosure
timeline with you. We are happy to credit reporters in the release notes unless you prefer to
stay anonymous.

## Supported versions

Burrowly is pre-release. Until 1.0, only the latest release (and `main`) receive security
fixes.

## Scope

Examples of issues we especially want to hear about:

- ways for renderer content to reach Node.js, Electron internals or arbitrary IPC channels,
- bypasses of the Content-Security-Policy, navigation or `window.open` restrictions,
- credentials, connection strings or document contents written to logs or disk in plain text,
- remote code execution through crafted documents, imports, dumps or plugin manifests,
- ways for a crafted import file or dump to reach outside the data host, make main read or
  write a file the user did not choose, write to a system collection, or write on a read-only
  connection,
- ways for code run in the Shell to leave its sandbox: to reach Node.js, Electron, the file
  system, the network or credentials, to send a database operation main does not list, to
  write on a read-only connection, or to skip a confirmation.

Vulnerabilities in MongoDB itself, or in third-party dependencies with no Burrowly-specific
impact, should be reported to those projects.

## Our security baseline

- Renderers run with `contextIsolation`, `sandbox` and without `nodeIntegration`.
- A strict Content-Security-Policy forbids remote code and `eval`.
- The preload exposes only named, typed functions; every IPC message is validated with Zod in
  the main process, and the sender is checked.
- Credentials are encrypted with Electron `safeStorage` (OS keychain) and kept apart from
  connection profiles; the renderer never receives them. On Linux without a keyring the UI warns
  that protection is weak, and passwords can always be left unsaved.
- SSH tunnels pin the server's host key on first use and refuse a changed key until the user
  trusts it. The local SOCKS5 proxy behind each tunnel listens on loopback only, with random
  credentials.
- Connection errors shown to users and written to logs are redacted and never include
  connection strings, AWS access key IDs or session tokens.
- AWS credentials never go into connection strings. Saved AWS secret keys and Kerberos
  passwords are stored like any other password. Burrowly reads AWS profiles and Kerberos
  tickets from the system where they already are; it never copies or stores them.
- The native `kerberos` module is downloaded at build time from its GitHub release, checked
  against pinned SHA-256 sums, and loaded only when a Kerberos connection needs it.
- Database reads run only in the main process. Their errors are reported by code: server
  messages, which can quote document values, are never shown or logged, and document contents
  are never written to logs.
- Queries are parsed by Burrowly's own parser; nothing typed in a query, a pipeline or a script
  is evaluated as JavaScript, in the renderer or in main. The renderer sends query text, and
  main parses it again. Queries and exports only read. The Shell (below) is the one place that
  runs JavaScript, and it runs it in a sandbox outside main and the renderer.
- The one exception to never showing server messages: when the server refuses a query
  (unknown operator, invalid regex), its message is shown to the user, shortened. It is never
  logged.
- Query and pipeline text, document values, exported code and file paths are never logged;
  only error codes and counts. Query history and saved queries are kept in `queries.json`, readable by the user
  only, and history can be turned off per connection.
- Every write goes through one service in the main process, which re-reads the connection's
  profile and refuses read-only connections before anything reaches the server; a lint rule
  forbids write calls anywhere else in main. Edited documents, values and updates cross IPC as
  text and are parsed again in main, never evaluated.
- Single-document saves and undo are compare-and-set: they write only if what they change is
  still as the user saw it. Destructive actions are confirmed; bulk changes show a preview,
  need the collection's name to reach every document, have a server-side time limit and can
  be stopped.
- As with refused queries, the server's message for a refused write (duplicate key,
  validation rules) is shown to the user, shortened, and never logged. Logs of writes keep
  only operation names, error codes and counts.
- Aggregation pipelines are text, parsed by Burrowly's parser in the renderer and again in
  main; `$function`, `$accumulator` and `$where` bodies are passed to the server unchanged and
  never run by Burrowly. Pipelines from the user reach the driver as reads only through one
  guarded function that refuses `$out`, `$merge` (even nested) and `$changeStream` before
  anything is sent; a lint rule forbids other `.aggregate()` calls with such pipelines in
  main outside the write service. Previews never write.
- Pipelines that write go through the write service like any other change: refused on
  read-only connections, previewed without changing anything, confirmed (by the collection's
  name when `$out` replaces one), limited to 5 minutes on the server and stoppable.
- Script-mode statements (`findOne`, `distinct`, `explain`, `watch`, `runCommand` and the
  others) cross IPC as text. Main parses them again and maps each one to a fixed operation; no
  method is looked up by name from what the user typed. Every method has a server-side time
  limit and can be cancelled.
- `db.runCommand` and `db.adminCommand` run only an allowlist of read-only commands, checked in
  main by name and by every field, so an option cannot make a listed command write. Anything
  else is refused before it is sent. A lint rule keeps command documents not written out in
  the code in that one module.
- Users and roles are never read with their credentials: `showCredentials` is not an option,
  and credentials a server returns anyway are removed in main. Server status, host info and
  current operations are shown, never logged.
- Script-mode writes go through the write service like every other change: refused on
  read-only connections before anything is sent, previewed without writing, run once from a
  single-use preview, confirmed by name for drops and changes to every document, limited in
  time on the server and stoppable with `killOp`. A write never sends the statement's own
  comment, so Stop always finds it. Drops of indexes remove only those the preview found.
- Change streams are bounded (streams per connection, events kept, event size, running time)
  and close on Stop, on closing their tab, on reload and on disconnect. Events are never
  logged.
- Connection files (Export and Import connections…) are written and read by main, at paths main
  asks for in its own dialogs; the renderer never names a path. An export holds no password,
  passphrase or key unless the user ticks "Include passwords", which warns that they are then in
  plain text; the file is made readable by its owner only (0600), also when it replaces one.
  Imports are checked entry by entry as the connection editor checks them, never replace a
  saved connection (a taken name gets a number), skip Compass entries with an SSH tunnel or
  proxy rather than connect without them, and read at most 4 MB and 1,000 connections.
  Secrets are never logged; logs keep the format and counts.
- Copy (the field menus) goes through main: the renderer has no clipboard permission, and main
  writes only plain text, at most 16 MiB, from the `app:copy-text` channel.
- Exported code is written by main from the parsed pipeline, never taken from the renderer,
  and never contains a connection string. Pipeline history and saved pipelines are kept in
  `pipelines.json`, readable by the user only, under the same history setting as queries.
- Undo keeps before-images of documents in memory only, never on disk, and forgets them when
  the connection disconnects.
- Exports are written only to a file the user picks in a dialog shown by main; the renderer
  never names a path. Exported files are readable by the user only, and a cancelled or failed
  export leaves no file behind.
- **The Shell's boundary.** JavaScript typed in a Shell tab runs in QuickJS compiled to
  WebAssembly, in a worker thread of a separate Electron utility process, one per tab:
  - It has no Node.js, `require`, file system, network or timers, only the shell's own
    functions. Its memory is capped at 256 MB by a bounded WebAssembly memory, and each input
    stops after 10 minutes; Stop interrupts busy code from another thread.
  - The process holds no connection and no credential. Its environment holds one variable of
    Burrowly's, none of main's, and its output is discarded. Every database call goes to main
    as one of a fixed list of operations; main treats the process as untrusted, checks every
    message with Zod, and ends the process for one that does not fit. Nothing is looked up by
    a name the shell sends.
  - Main runs the calls with the same rules as Script mode. Commands go through the shell's
    command table, which checks each command's name and every field. Read-only connections get
    only reads, refused before anything is sent, and commands not in the table are refused on
    every connection. Writes go through the write
    service; destructive ones (drops, changes to every document, dropping every index) wait for
    the user to confirm, by name where Script mode asks for it.
  - Every operation has a server-side limit of at most 30 s and carries the comment
    `burrowly-shell:<input id>`. Stop, the time limit, running out of memory and a crash end
    the input's server operations with `killOp` and close its cursors and change streams.
  - Editor help asks the process for its global names and whether the input compiles; the
    process only compiles, runs nothing, and answers only between inputs.
  - Inputs, printed output, values and server messages are never logged; only operation names,
    error codes and counts. Inputs are kept in `shell-history.json`, readable by the user only,
    under the same history setting as queries.
- **Passwords in the Shell.** User commands take a password only from `passwordPrompt()`:
  - It asks in a window main owns: sandboxed, with the same CSP as the main window. The answer
    goes to main on a channel that only that window may use, and the main window's preload does
    not offer it. Neither the main renderer nor the shell's process ever receives it.
  - The shell gets a stand-in holding a random id. Main swaps the password in as the last step
    before sending, and forgets it when the input ends. The stand-in is not data, so it cannot
    be inserted or sent to any other command.
  - A `pwd` written in the input is refused on every connection. An input that may hold a
    password is not kept in history, and one found in `shell-history.json` is removed. The
    input itself still appears in the tab's output, as the user typed it there.
  - A server refusal that quotes the password is replaced whole. Passwords and user names are
    never logged.
  - While the server hashes a password it shows the whole command, password included, in
    `$currentOp`, and users can always list their own operations. So main never lets a password
    command overlap anything of Burrowly's that can list current operations: shell reads, Script
    mode's reads, and pipelines that write, which could copy them into a collection. The
    Aggregation tab runs on a collection, where the server refuses `$currentOp`.
  - What this does not cover:
    - Other users on the server with the `inprog` privilege can read the password in
      `$currentOp` for those few milliseconds. That is how MongoDB behaves with any client.
    - Reading `admin.system.users` returns the stored SCRAM hashes to a user allowed to read
      it. Burrowly does not filter them, as the server does not.
    - Changing your own password does not update the password saved on the connection.
- **Imports, exports, dumps and restores.** Files are read and written by a data host:
  - It is a separate Electron utility process, one per job, with no driver, network or
    credentials; a lint rule keeps `mongodb` and `net` out of its code. Its environment holds
    one variable of Burrowly's, none of main's, and its output is discarded.
  - Main keeps the driver and treats the host as untrusted. Every message is checked with
    Zod, and a batch that is too large, out of order, of the wrong length or sent without
    credit ends the job. A host that crashes or goes silent ends only its own job.
  - Files are chosen in dialogs main shows, and the renderer never names a path. For a file
    to import or a dump to restore, it gets only an id and the name, never the folder. For an
    export or dump it is told the path the user chose, to say where it went. Dumps go only
    into a new folder or file, and a stopped or failed dump or export leaves nothing behind.
  - File contents are untrusted. The JSON reader takes no comments, helpers or shell syntax,
    and refuses values BSON cannot hold rather than changing them. Every BSON length is
    checked before use, and depth and sizes are limited. In dump folders, links are skipped,
    and paths are checked again in the host before opening.
  - Every import and restore batch goes through the write service, which reads the saved
    profile again for each batch, so read-only connections are refused with nothing sent.
    `_id`s from a file reach filters only through `$eq`, and merged fields through `$literal`,
    so a file cannot inject an operator.
  - Restore never writes to `admin`, `config`, `local` or a `system.*` collection, except a
    time-series collection's own buckets. Collection options and index fields pass an
    allowlist, and JavaScript in validators and views is shown in the preview before
    anything runs. Replacing stored data needs its name typed.
  - Document values, field names, file and folder names, collection names and server
    messages are never logged or sent in progress events; only operation names, error codes
    and counts are. Problems are reported by code and place in the file. A leak suite checks
    this for every job.
- **Analysis and ops.** The server tab, explain plans, index management, schema analysis and
  GridFS read and write only in main:
  - **Current operations** are read through the password gate, so none overlaps one of
    Burrowly's own commands holding a password. Another client's `createUser` or `updateUser`
    shows its password in `$currentOp` while the server hashes it, so the whole command of
    any user command, or of anything holding a `pwd` or `digestPassword` field at any depth,
    is dropped in main before anything leaves it. Other commands keep their values, which
    the UI masks until asked; they are never logged.
  - **killOp** goes through the write service, refused on read-only connections. The
    operation is read again first, and refused when it ended or is no longer the kind and
    namespace the user saw.
  - **Users and roles** are read without credentials: `showCredentials` is never sent, each
    entry is rebuilt field by field, so a `credentials` field the server sends anyway cannot
    pass, and custom data is not asked for.
  - **Index changes** are previewed and run once, through the write service, refused on
    read-only connections; a drop needs the index's name typed. A build carries its own
    comment, so Stop finds and aborts it.
  - **GridFS** uses the data host for its files, with the same rules as above. Every chunk
    is checked in main against its place, the file's chunk size and length, so a damaged
    file saves nothing. A download is written to a `.partial` file, renamed only once
    whole; an upload that fails or is stopped removes the chunks it wrote (the one write
    allowed on a connection that turned read-only, as it only takes back its own). Previews
    show images only for PNG, JPEG, GIF and WebP known by their first bytes, never SVG, as
    data URLs the Content-Security-Policy already allowed; it is unchanged.
  - Schema analysis returns sampled values to the renderer and never logs them. Explain
    output, server status and operations are shown and never logged.
- **Menus, settings and crashes** (Milestone 10):
  - Burrowly installs its own application menu. Packaged builds offer no Reload and no
    developer tools; menu items only send a command's name to the renderer (the
    `app:menu-command` event, one of a fixed list checked with Zod), and keys stay with the page.
  - Settings live in `settings.json`, owned by main, readable by the user only, and changed
    through a strict schema: an unknown setting is refused, an invalid value read from the
    file falls back to its default.
  - Electron's crash reporter is never started, so no minidump (a copy of a process's memory,
    which can hold documents, passwords and connection strings) is written or sent. Burrowly
    keeps a list of crashes in `crashes.json`, readable by the user only: which process ended,
    Electron's reason, the exit code, the versions and, for main's own errors, the error's name,
    code and stack frames without paths, never its message. The app never sends it; "Report
    on GitHub" opens a filled-in issue in the browser for the user to send. E2E proves no dump
    is written (and fails when the reporter is started).
- **Sessions** (Milestone 10.5):
  - Each named session is one file, `sessions/<id>.json`, in a folder readable by the user only
    (0700, files 0600), written atomically. Files are named by a random id: a session's name never
    reaches the file system or the logs, which hold only counts.
  - A session holds the open tabs and what was typed in them (query text, scripts, pipelines,
    shell inputs) as written, like query history. It never holds results, documents, output,
    connection strings or passwords: tabs name a saved connection by id, and main checks every
    snapshot against a strict schema (4 MB and 100 tabs at most) and drops tabs of connections
    that no longer exist. Deleting a connection removes its tabs from every session.
  - Opening a session never runs anything and never connects by itself: the user ticks the
    connections to open in the picker, or presses Connect. A password that is not saved is asked
    for in the tab and used once unless the user saves it.
  - A session file that cannot be read is moved aside (never deleted) and counted in the picker.
    Settings → Sessions turns writing off and offers to delete the files kept.
- **Data compare** (Milestone 10.5):
  - Compare only reads. Both sides run as aggregations through `aggregateRead`, which refuses
    `$out`, `$merge` and `$changeStream`; a side's pipeline is checked before anything is sent. An
    integration test counts the commands a 100,000-document compare sends: aggregate, getMore and
    killCursors only.
  - Main keeps the first differences' `_id`s and changed field paths, never document values;
    documents reach the window only when the user opens a difference. Logs hold states and counts.
  - Stopping kills both cursors on the server. An export of differences is written by the data
    host (canonical Extended JSON, readable by the user only, as `.partial` until complete) to a
    file main asks for; the renderer never names a path.
- **Updates** (Milestone 10), off until the user turns them on:
  - Checks go to GitHub Releases over HTTPS, daily when on or when the user asks. Nothing
    downloads or installs without a click; electron-updater never downloads, installs on quit
    or downgrades by itself.
  - A download installs only if its SHA-512 is one the release lists and an Ed25519 signature
    over its published name and that hash verifies with the public key built into the app. The
    private key exists only in the release environment's secrets; CI signs with it. This holds
    even where the platform's own check is weak (an AppImage has none), and a download that
    fails it is deleted. Windows and macOS also check the code signature.
  - Only packaged builds of the release workflow's tags, with the key, update themselves.
    electron-updater's own logger is off; logs hold states and error codes.
- **Releases** are built by `.github/workflows/release.yml` with secrets held in the `release`
  environment, never in the repository: passed through environment variables, written to files
  only under `umask 077` and removed, never echoed. Pull requests never run the workflow. A tag
  fails without every signing secret. Each release carries `SHA256SUMS` signed with GPG, an
  SBOM and provenance attestations; drafts are published by hand.
- Logs are structured and redacted. Burrowly has no telemetry; see [PRIVACY.md](PRIVACY.md).
