# Changelog

All notable changes to Kwerro are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Kwerro is in the Microsoft Store:** [apps.microsoft.com/detail/9NL66F8WF7MZ](https://apps.microsoft.com/detail/9NL66F8WF7MZ),
  or `winget install --source msstore 9NL66F8WF7MZ`. Signed by Microsoft, so no SmartScreen
  warning, and updated by the Store. Releases list the steps to update it in
  `docs/releasing.md`.
- **A Linux install script:** `wget -qO- https://kwerro.com/install.sh | sh` (or with
  `curl -fsSL`) installs the .deb on Debian, Ubuntu and their relatives, the .rpm on Fedora, RHEL
  and openSUSE, and elsewhere the AppImage for your user with a menu entry. It checks the
  download against `SHA256SUMS` and, with gpg, `SHA256SUMS` against the release key, and installs
  the libraries Kwerro needs (FUSE 2 for the AppImage). `--appimage` and `--version` choose
  otherwise. A weekly CI job installs with it on Ubuntu, Debian, Fedora, openSUSE and Arch.

### Fixed

- The .deb and .rpm now depend on ALSA and GBM, which Electron needs: on a minimal install
  (openSUSE, Ubuntu Server, WSL) Kwerro did not start for lack of `libasound.so.2` or
  `libgbm.so.1`.

## [0.1.1] - 2026-12-02

Installs from Homebrew, Scoop and (soon) the Microsoft Store, and a layout fix.

### Fixed

- The Aggregation section's intro line ("Each stage previews what comes out of the pipeline up to
  it.") was squeezed into a narrow column, a word to a line, beside the toolbar; it now has a line
  of its own below it.

### Added

- **A Microsoft Store package.** Windows releases include
  `Kwerro-Studio-<version>-win-<arch>-store.appx` for the Microsoft Store, which signs it. Store
  installs are updated by the Store, and Settings says so instead of offering Kwerro's own update
  check.
- **Homebrew and Scoop:** install with `brew install --cask kwerro/tap/kwerro-studio` on macOS,
  or from the `Kwerro/scoop-bucket` Scoop bucket on Windows (see the README). Both follow new
  releases by themselves.
- Screenshots in the README, taken from the built app with sample data by
  `pnpm --filter @kwerro/desktop screenshots`, in light and dark.

## [0.1.0] - 2026-12-02

The first public release: a free, open-source GUI for MongoDB for macOS, Windows and Linux.
Connect (including SSH tunnels, Kerberos, LDAP, AWS IAM and X.509), browse and edit documents,
write queries and aggregations, run the built-in shell, import and export, dump and restore,
compare collections, look at indexes, schemas and server stats, and keep work in sessions.
The macOS build is signed and notarized; the Windows build is not signed yet, so SmartScreen
asks once. Everything below is what went into it.

### Removed

- **The IPC round trip panel** (and its `system:ping` channel) from the home screen. It was
  Milestone 0's demonstration that the bridge works; every feature uses the bridge now. The
  build details it sat beside moved to About.

### Fixed

- An in-place value or field-name editor now closes on a click elsewhere: a changed value is kept
  (as Enter keeps it), an unchanged one is left as it was, and a value that does not read stays
  open with the reason.

### Changed

- **Renamed from Burrowly to Kwerro Studio** (Kwerro for short). The app, its packages
  (`@kwerro/*`), its app ID (`com.kwerro.studio`), installers (`Kwerro-Studio-<version>-...`; the deb and rpm packages are `kwerro-studio`),
  environment variables (`KWERRO_*`) and the repository (`Kwerro/kwerro-studio`) all take the
  new name. The user data folder is now `Kwerro Studio`, so a build from before the rename
  starts with no saved connections: export them first (Export connections… in the connections sidebar, with passwords if
  wanted) and import the file afterwards. Connection files exported under the old name still
  import.
- **Releases can ship unsigned** while the code signing certificates are not set up: the
  repository variable `ALLOW_UNSIGNED_RELEASE` lets a tag build macOS and Windows unsigned
  (see [docs/releasing.md](docs/releasing.md)).

### Added

- **A home screen to start from.** Welcome to Kwerro now lists the connections used last (the
  first saved ones before any was used), each with a Connect button that connects and shows it
  in one click. It lists recent sessions with their tabs, connections and when they were last
  used, and Open brings them back and connects what their tabs use. Import connections… sits
  beside New connection, for files from MongoDB Compass, Kwerro or a list of connection strings.
  Links open the keyboard shortcuts, Report a problem… and About. The list of recent connections
  is kept on this computer only (ids and times, never exported).
- **About Kwerro Studio** is now a dialog with the version, platform, Electron, Chromium and
  Node.js versions and the third-party notices. On macOS it is the app menu's first item; on
  Windows and Linux it is the last item in Help, which had no About before.
- **Release keys.** Release builds now carry the public half of Kwerro's update signing key
  (Ed25519), so they can update themselves. The GPG key that signs `SHA256SUMS` is in
  [docs/release-key.asc](docs/release-key.asc) (fingerprint
  `116F 9133 8F2A DBDD 04BD B228 89F3 F0FA 47AF A80B`).
- **An app icon**, replacing the placeholder: a K with a coral prompt cursor on an indigo square.
  `node scripts/render-icon.mjs` remakes `icon.png` from `icon.svg`.

- **Tab groups.** Right-click a tab for Add tab to new group… (a name, optional, and one of nine
  colours), Add to group: <name>, or Remove from group. A group's tabs sit together behind a
  coloured chip, and a line of its colour runs under each. Clicking the chip (or Enter on it)
  folds the group away or opens it; folding the group of the tab shown moves to the nearest tab
  outside it, and showing a tab of a folded group opens it. The chip's menu folds, edits or
  ungroups; a group goes when its last tab leaves or closes. A session keeps its groups (name,
  colour, folded or open) with its tabs, and opens them again.
- **Delete selected documents.** The tree and table views have a tick box on each document
  (Shift-click ticks a range; the table's header box ticks the whole page; Space on a row number,
  or Shift+Space on a document in the tree, ticks it). Delete selected (N)… previews and deletes
  just those documents by `_id`, through the bulk delete dialog. A new page clears the ticks.
- **Edit an index.** Edit… in an index's actions opens the new-index form filled in as the index
  is, with a warning that saving drops it and builds a new one. Saving asks for its name typed,
  drops it, then builds the new one; if that build fails or is stopped, the index is built again
  as it was, and the dialog says so. The `_id` index, text indexes and indexes with options the
  form cannot hold are not edited here.
- **Copy name** in the menu of every row of the connections tree: folders, connections,
  databases and collections.

- **Sidebar width.** Drag the sidebar's right edge to make it wider or narrower (200 px up to
  60% of the window), or focus it and use the arrow keys, Home and End. A double-click puts it
  back. The width is kept while the app runs.
- **Braces in empty JSON fields.** Entering an empty filter, projection, sort, bulk update,
  document to insert or document stage body puts in `{}` with the cursor between. Left with
  nothing added, the field is empty again and shows its hint.

- **Search the connections tree.** A box above the tree finds databases and collections by name,
  ignoring case, on every connected connection (expanded or not). The tree shows the matches and
  the way to them: a database with matching collections opens on just those. Escape clears it,
  Down moves into the tree and Enter opens the first collection found.
- **Open shell from a tab's menu.** Right-click any tab (or Shift+F10 on it) for Open shell on
  its database; a server tab without one opens on the shell's default.
- **Script editor height.** In Script mode a bar under the editor sets its height: drag it, or
  use the arrow keys, Page Up and Down, Home and End. A double-click fits it to the script again.
  The height is the same in every tab while the app runs.
- **`make dmg-arm64`** builds an Apple Silicon DMG to try on this Mac: signed ad hoc, not
  notarized, in `apps/desktop/release`.

- **Search in document editors.** Ctrl/Cmd+F opens a search bar in View document, Edit document
  and Insert document, the script editor, the raw pipeline and the bulk update editor (with
  replace where the text can be changed). Escape closes the bar and leaves the dialog open. The
  one-line filter, projection and sort fields have no room for it, so the keys do nothing there.
- **Columns menu in the table view.** A Columns drop-down above the table has a checkbox per
  field, Show all, Hide all and, for long lists, a box to find a field by name. Hidden columns
  stay hidden on the tab's other pages and views until shown again; a session does not keep them.

- **Export aggregation results.** Export… in the results of a pipeline (built, raw or a
  Script-mode `aggregate(…)`) writes everything the pipeline outputs, not only the page, to JSON,
  CSV or BSON. Choose fields offers the fields of the output shown. `export:start` takes an
  optional `pipeline`, parsed again in main as for a run: `$out`, `$merge` and `$changeStream` are
  refused, and a pipeline naming `$currentOp` waits for a password asked, as a run does.
- **Copy buttons.** Hovering over a document in the tree or JSON view shows a Copy button that
  puts the whole document on the clipboard, as Copy document in its menu does. Copy all, beside
  the views in the results toolbar (and in aggregation results), copies every document shown as
  one JSON array, in the tab's JSON mode; over 16 MB, it suggests Export instead.

### Fixed

- **Rows open and close while searching the connections tree.** A search opens the way to
  each match; a row closed during the search now stays closed until opened again or the search
  changes.
- **No scroll bar on one-line fields.** Every editor was 2 px shorter than its text, so the
  filter, projection and sort showed a grey scroll bar on hover that did nothing.
- **Scripts are coloured as code.** `db`, the collection and the methods of a chain such as
  `db.orders.find(…).limit(2)` were red and underlined, like a mistake; `db` and the methods
  now have colours of their own. A stray word in a filter is still marked.

- **A tree row opens and closes when its arrow is clicked**, or its key or value. Only a click on
  the row's bare background used to toggle it.
- **Each view keeps where it was scrolled.** A click on empty space in the table no longer
  scrolls back to the first cell: focus goes to a cell in view. Switching from one view to another
  and back (Tree, Table, JSON) finds each one where it was left, sideways too, and the tree with
  the same rows expanded. Pipeline results keep theirs the same way.

### Changed

- **Fields and Script keep their own query.** Switching between them is never refused: a script
  Fields cannot hold (several queries, other methods or collections, or one that does not parse)
  stays as typed in Script, and Fields shows its own query. A script of one plain find on the
  tab's collection still carries across both ways, as before.

### Fixed

- **A tab is as you left it.** Coming back to a tab no longer reads its results again or jumps
  to the top: open tabs stay loaded once shown, with their scroll position, expanded rows and
  results. Refresh still reads them again. A hidden server tab stops polling until shown.

### Added

- **View document…** in a document's right-click menu, beside Edit document…: the whole document
  (read again by its `_id`, so a projected result shows in full) in a read-only editor that can be
  searched and selected. Offered on read-only connections and views too.
- **Milestone 10.6: visual fixes, duplicate tabs, copy menus, connection files.**
  - **Duplicate tab:** right-click a collection or shell tab (or Shift+F10 on it, or the
    Duplicate tab command) to open a copy right after it, named "orders (duplicate)", then
    "(duplicate 2)". A collection copy keeps the editors, query, page and view (not the results);
    a shell copy keeps the input. Sessions keep and restore duplicates.
  - **Copy menus:** right-click any field or value in the tree, table or JSON view (Shift+F10 in
    the tree and table): Copy value, Copy value as JSON (in the view's Extended JSON mode), Copy
    field (`"name": value`), Copy key, Copy path (`address.city`), and Copy document, then the
    edit actions and the document's actions, grouped with dividers. **Add field…** is always
    offered: on a value that holds no fields it adds next to it. Results, shells and pipelines get
    the Copy items too. "Copied to the clipboard" says it worked.
  - **Connection files:** Export connections… and Import connections… (the ⋯ menu beside Refresh
    in the sidebar, the palette and the File menu) as Kwerro JSON (everything: folders, colours,
    read-only, SSH tunnels), MongoDB Compass JSON ("Compass Connections", which Compass imports),
    or connection strings one per line (mongosh and clients that import from a URI). Passwords go
    in a file only when "Include passwords" is ticked, with a warning that they are then plain
    text. Import tells the format by the content, never replaces a connection (a taken name gets
    a number) and reports what it left out.
  - **History button** (a clock) at the left of the filter, opening the same history as History.
  - New IPC: `app:copy-text`, `connections:export`, `connections:import`; session tabs gain an
    optional `title`. New commands: Duplicate tab, Import connections…, Export connections….

### Fixed

- Drop-downs (Per page and every other) draw their arrow clear of the right border.
- Add index: the kind drop-down no longer covers the field box (a set width lost to `w-full`).
- Fields mode: the Options toggle sits right under the filter, at text size, with the options it
  opens, instead of beside the mode switch.

- **Milestone 10.5, part 2: basic data compare.**
  - **Compare collections…** (File menu, palette) or **Compare with…** on a collection in the
    tree: two sides, each a collection, its tab's Fields query or its pipeline, on the same
    connection or two. Documents are matched by `_id`.
  - A compare tab shows the counts as it runs (with Stop), then what is only on the left, only on
    the right, and changed, as a list worked by the keyboard. Choosing one reads both documents
    again, side by side, with the fields that differ and whether they changed since.
  - Number types count by default (1 and 1.0 differ, marked "another number type, same
    value"); field order does not. Both are switches.
  - **Export differences…** writes every difference with both documents as canonical Extended
    JSON, to a file you choose.
  - Compare only reads, streams both sides sorted by `_id` with no document limit (100,000
    documents a side in about 0.4 s), runs as a job in the sidebar, and stops with no cursor left
    on the server.
  - New IPC: `compare:start`, `compare:result`, `compare:documents`, `compare:export`; push event
    `compare:progress`; the job kind `compare`.
- **Milestone 10.5, part 1: named sessions.**
  - **Sessions** keep the open tabs and what is typed in them (Fields queries, scripts,
    pipelines, shell inputs, sections and views; never results) as you work: about a second
    after typing stops, at least every 5 seconds while typing, and at once when the window loses
    focus or closes. New sessions are called `Unnamed-1`, `Unnamed-2`, … and can be renamed.
    Each is a file in `sessions/`, readable by you only.
  - **Start-up** shows your sessions when any are kept (the first run shows the welcome page as
    before), or reopens the last one, or starts a new one (Settings › Sessions). The picker is
    a list worked by the keyboard: Enter opens, F2 renames, Delete deletes.
  - **Reconnecting:** the picker lists the session's connections, ticked; nothing connects until
    you press Open. Reopening the last session at start-up only offers to connect. A connection
    whose password is not saved asks for it in its tabs; server tabs and shells wait for their
    connection too.
  - **Commands:** New session, Open session…, Rename session… and Delete session… in the File
    menu and the command palette. The sidebar names the session open, and says when it is not
    saved.
  - Deleting a connection says how many tabs in saved sessions use it, and removes them.
  - New IPC: `sessions:list`, `sessions:create`, `sessions:open`, `sessions:save`,
    `sessions:rename`, `sessions:delete`. Settings gain `sessions.keep` and `sessions.startup`.
- **Milestone 10, part 2: updates and releases.**
  - **Opt-in updates** (Settings > Updates, off by default): a daily check of GitHub Releases
    when turned on, or Check now. Nothing downloads or installs without a click; each download
    must carry Kwerro's Ed25519 signature (made in CI), on top of electron-updater's hash and
    the platform's code signature, before it may install on restart or quit. Never downgrades.
    Restart now waits for running jobs, shell inputs and change streams, or stops them if you
    choose. deb and rpm installs are pointed at the release page. Development builds and forks
    say they do not update and ask GitHub nothing.
  - **A release workflow** (`.github/workflows/release.yml`): on a version tag it builds
    macOS (universal dmg and zip, hardened runtime, notarized), Windows (x64 and arm64 installers
    and zips) and Linux (AppImage, deb, rpm; x64 and arm64), signs what the release environment
    has credentials for, checks the packaged native modules and shell in each (both halves of the
    macOS app), and drafts a GitHub release with `SHA256SUMS` signed with GPG, update signatures,
    an SPDX SBOM, provenance attestations, and Homebrew, Scoop and winget manifests. Drafts are
    published by hand. See [docs/releasing.md](docs/releasing.md).
  - A placeholder app icon for test builds, until the visual identity is settled.
- **Milestone 10, part 1: polish.**
  - **Settings** (Ctrl/Cmd+, or the app or File menu): the theme (same as the system, light or
    dark), how a click on a collection opens it (fields or its query script; Milestone 4's
    carried-over setting), the keyboard shortcuts, the crash list and the privacy policy. Kept
    in `settings.json`, which main owns.
  - **Themes** follow the choice in every window, the password prompt included, through
    Electron's `nativeTheme`, without a white flash on a dark start. Monaco's editors follow,
    and switch to its high-contrast themes under Windows contrast themes.
  - **Keyboard:** one list of commands and their keys per platform, for the keyboard, the menu,
    the palette and the shortcut sheet. New keys: Ctrl/Cmd+N new connection, Ctrl/Cmd+W (and
    Ctrl+F4 on Windows) close the tab, Ctrl+Tab and Ctrl+Shift+Tab (and Shift+Cmd+] and [ on
    macOS) move between tabs, Ctrl/Cmd+1 to 9 show a tab, F6 and Shift+F6 move between the
    sidebar, the tab strip and the content, F5 (Cmd+R on macOS) refreshes. Keys never take
    one an editor handled, and wait while a dialog or menu is open.
  - **An application menu** for each platform: the macOS app menu, Window and Help; File (with
    Settings and Exit), Edit, View and Help on Windows and Linux. Command items show their key
    without taking it. Help > Report a problem opens a new GitHub issue in the browser.
  - **A command palette** (Ctrl/Cmd+Shift+P) and **Go to** (Ctrl/Cmd+P), matching as you type:
    every command with its key, greyed out when it cannot run; open tabs, collections the
    sidebar has listed, and connections. Combobox pattern, so screen readers follow it.
  - **A keyboard shortcut sheet** (F1, Help > Keyboard shortcuts), searchable by what a key
    does.
  - **Crashes kept on this machine** (Settings > Crashes): which part stopped and why, the
    time and the versions, for main's errors the error's name and code and where in the code,
    never a message, data or path. No minidump is written. Nothing is sent: "Report on GitHub"
    opens a filled-in issue for you to read and send. The list can be turned off and deleted.
  - **[PRIVACY.md](PRIVACY.md):** no telemetry; update checks only if you turn them on; crash
    notes stay on your computer.
- **Import into a new collection** (Milestone 8's known limitation): a database's menu in the
  tree offers "Import into a new collection…", which asks for the name, checks it as the server
  would (no `$` or null character, no `system.` names, the namespace at most 255 bytes), and
  opens the collection's tab with the import dialog. The import's first write creates the
  collection, and the tree lists it once the import ends. Off on read-only connections and
  system databases. The import preview in main refuses the same names.
- **Milestone 9: Analysis and ops.**
  - **Explain plans** drawn as a graph of stages, top down, each with what it returned, read
    and took, walked by the keyboard, with a details pane. Collection scans, many documents
    read per document returned, sorts in memory, spills to disk and hot stages are marked.
    "Other plans" shows the plans the server set aside, or every plan tried with its trial
    numbers. Two explains of a tab can be compared. Reads classic and slot-based plans (with
    numbers per stage), pipelines, sharded finds and sharded pipelines. Explain is now a
    button (and Ctrl/Cmd+Shift+E) in the query bar and the Aggregation section, as well as in
    Script mode and the Shell.
  - **Index management** in the Indexes section: new indexes of every kind (ascending,
    descending, text, 2dsphere, 2d, hashed, wildcard; compound, multikey) with unique, sparse,
    hidden, TTL, partial filter, collation, wildcard projection and text options, checked as
    typed and shown as Script mode writes them; hide, show, add or change a TTL, and drop with
    the name typed. Builds show their phase and progress, Kwerro's and other clients', with
    Stop.
  - **Schema analysis** in a new Schema section: a sample of 100, 1,000 or 10,000 documents
    (or of what the query's filter matches) described path by path: presence, types, the most
    common values, distinct counts, number and date ranges with histograms, and string and
    array lengths.
  - **A server tab** per connection: server status (readable, polled at a chosen interval,
    with rates per second and the raw reply), current operations (filtered, with values
    masked until shown, and Kill after a confirmation), and users and roles (across databases
    or one, with inherited roles and privileges, built-in roles marked, never credentials).
  - **A GridFS browser** in a new Files section of `<bucket>.files`: list, filter and page
    files; preview text and images; save and upload as jobs with progress and Stop, leaving
    no partial file on disk or in the bucket; delete, several with the bucket's name typed.
- **Milestone 8: Data movement.** Import, export, dump and restore, with Kwerro's own
  readers and writers. No MongoDB tool is needed, and dumps work with `mongodump` and
  `mongorestore` both ways.
  - **Export:** JSON in Relaxed, Extended (every type kept, plain where it can be) or
    Canonical mode, CSV, and BSON byte for byte. Fields can be renamed, skipped and reordered.
  - **Import:** JSON (an array or one document per line), CSV and TSV (UTF-8 or UTF-16), and
    BSON, into the open collection.
    - A preview shows the first documents as they would be written.
    - CSV columns get types that change no value, and can be renamed, skipped, reordered and
      retyped.
    - "Check whole file" reads it all and writes nothing.
    - When an `_id` exists, the import stops, skips (the default), replaces or merges.
      Replacing and merging need the collection's name typed.
    - The report counts what was written, skipped and failed, and says where in the file each
      problem is.
  - **Dump:** a database or a collection, from the tree, as a folder or one archive, with gzip
    or without, including indexes, options and views.
  - **Restore:** an archive or folder from Kwerro or `mongodump`, into a connection, a
    database or a collection.
    - A preview says what happens to each collection and what is never restored, such as
      system collections and the oplog.
    - Replace builds each collection beside the old one and swaps it in only when it is
      complete, so a failure or Stop leaves the old one as it was. Replacing needs the name
      typed.
  - **Jobs:** each runs in a separate process that reads and writes files, with no network
    or credentials, and memory that stays flat however large the file. Jobs keep running
    through a window reload and can be found again, stopped or hidden. Dumps and restores are
    listed at the foot of the sidebar.
  - Read-only connections can export and dump, never import or restore; turning read-only on
    stops a running import at its next batch.
  - A manual test checklist: [docs/manual-testing/data-movement.md](docs/manual-testing/data-movement.md).

- **Milestone 7.5: Shell user and role management.** The Shell manages users and roles, and
  a password never passes through its text, output or history.
  - **`passwordPrompt()`:** asks in a window of its own. The shell gets a stand-in that prints
    `[password]`, works once, and only in the input that asked for it.
  - **Users:** `db.createUser`, `updateUser`, `changeUserPassword`, `dropUser`,
    `grantRolesToUser` and `revokeRolesFromUser`.
  - **Roles:** `db.createRole`, `updateRole`, `dropRole`, `grantPrivilegesToRole`,
    `revokePrivilegesFromRole`, `grantRolesToRole` and `revokeRolesFromRole`.
  - **Confirmations:** drops ask for the name; revoking, and replacing roles or privileges, ask
    yes or no. Read-only connections refuse them all, with nothing sent.
  - **Typed passwords:** a `pwd` written in the input is refused on every connection, and the
    input is left out of history. Any already in `shell-history.json` are removed.
  - **Security:** while the server hashes a password it shows it in `$currentOp`, so Kwerro
    holds back anything that can list current operations, in the Shell and in Script mode, until
    a password command has finished. Server refusals that quote a password are not shown.

- **Milestone 7: Shell.** A Shell tab that runs JavaScript against the connection, as mongosh
  does, with Kwerro's own evaluator: QuickJS in a sandboxed process of its own, one per tab.
  - **JavaScript:** variables that last from one input to the next, functions, loops, top-level
    `await`, `print` and `printjson`, and the BSON helpers (`ObjectId`, `ISODate`, `NumberLong`,
    `NumberDecimal`, `UUID` and the rest), every type kept exactly.
  - **Reads:** `db.<collection>`, `getSiblingDB`, `use`, `show dbs`/`collections`/`users`/
    `roles`/`profile`, every read method, and cursors with `next`, `toArray`, `forEach`, `map`
    and `it` for 20 more.
  - **Writes:** every write method, the deprecated forms, write commands and pipelines that
    write. Destructive ones (drops, changes to every document, dropping every index) ask first,
    by name where needed; Cancel stops the input. Read-only connections run reads only.
  - **Commands:** `db.runCommand` and `db.adminCommand` for a table of commands checked field by
    field; anything else is refused.
  - **More:** change streams (`watch()`), sessions and transactions (`withTransaction`), bulk
    builders, `explain()` in the plan view, `rs` and `sh` read helpers, and `help` on every
    object and method.
  - **Stop and limits:** Stop ends busy code and what the input runs on the server, keeping the
    shell's variables. Each input may run 10 minutes and use 256 MB.
  - **The tab:** an editor that runs a complete input on Enter, with completion of collections,
    methods and variables, hover help, argument hints and syntax errors marked as you type;
    history per connection and database, with a picker; Clear, `cls`, Restart and Stop.
  - **Security:** the shell's process has no Node.js, network or credentials; every database
    call goes to main as one of a fixed list of operations and is checked there. Nothing typed
    or printed is logged.
  - Third-party notices now include every package's license text, and the About panel links
    to them.
  - A manual test checklist for sharded clusters, Atlas, large outputs and each platform:
    [docs/manual-testing/shell.md](docs/manual-testing/shell.md).

- **Milestone 6.5: Script methods (writes).** Script mode changes data too, always after a
  preview and a confirmation, and never on a read-only connection.
  - **Document writes:** `insertOne`, `insertMany`, `updateOne`, `updateMany`, `replaceOne`,
    `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndReplace`, `findOneAndDelete` and
    `bulkWrite`. The deprecated `insert`, `update`, `remove`, `save` and `findAndModify` run as
    their modern equivalents, marked as deprecated in the editor.
  - **Index writes:** `createIndex`, `createIndexes`, `dropIndex`, `dropIndexes`, `hideIndex`,
    `unhideIndex`, and the Atlas Search `createSearchIndex`, `updateSearchIndex` and
    `dropSearchIndex`.
  - **Collections and databases:** `db.createCollection` (capped, time-series, clustered,
    validation), `db.createView`, `renameCollection`, `validate`, `drop`, `db.setProfilingLevel`,
    `db.killOp` and `db.dropDatabase`; and `db.aggregate` pipelines ending in `$out` or `$merge`.
  - **A preview before anything runs:** how many documents match (with a few of them), what is
    inserted, which index or collection changes, what a drop loses, the operation `killOp`
    stops. Dropping, and changes to every document, need the name typed.
  - Every write has a server-side time limit (an hour for index builds) and can be stopped; a
    write stopped part way, or that failed part way, says what it did.
  - What a write did opens as a result tab: counts, ids, the document a `findOneAnd…` returned,
    the indexes and collections changed, `validate`'s report.
  - **Editor help** inside write arguments: update operators, then fields; index keys; a
    `bulkWrite`'s operations and their fields.

- **Milestone 6.5: Script methods (reads).** Script mode runs much more than `find`, still
  without evaluating any JavaScript: every argument is a literal, and main reads each statement
  again.
  - **Collection reads:** `findOne`, `countDocuments`, `estimatedDocumentCount`, `distinct`,
    `aggregate`, and the deprecated `count`, which runs as `countDocuments` with a notice.
  - **`find` options**, in the chain or as `find(filter, projection, options)`: `hint`,
    `collation`, `comment`, `maxTimeMS`, `min`, `max`, `returnKey`, `showRecordId`,
    `allowDiskUse`, `readPref`, `readConcern`, and (accepted, with no effect on pages)
    `batchSize`, `noCursorTimeout` and `tailable`. Chains can end in `count()`, `size()` or
    `itcount()`. Paging, sorting and export keep the options.
  - **Explain** at all three verbosities on `find`, `aggregate`, `count` and `distinct`, in a
    plan view with the stage tree, totals, a warning on collection scans and the raw output.
  - **Change streams:** `db.coll.watch(…)` and `db.watch(…)` as a live list with Stop, Restart
    and Clear, on replica sets and sharded clusters.
  - **Information:** indexes, sizes, statistics, latency and shard distribution of a collection;
    collection names and infos, statistics, version, server status, host info, profiling level,
    current operations, users and roles of a database (never with credentials);
    `db.aggregate` for stages such as `$documents` and `$currentOp`.
  - **Commands:** `db.runCommand` and `db.adminCommand` for a list of read-only commands; any
    other command is refused before anything is sent.
  - Each result opens in the view that fits it: a number, a document, a list of documents or
    values, a plan or a live stream. Every method has a server-side time limit and can be
    stopped. A pipeline ending in `$out` or `$merge` opens the same confirmation as in the
    pipeline builder.
  - **Editor help:** autocomplete for every method, option and fixed value in the place it may
    appear, argument hints as you type, hover help for methods, options and operators, and
    warnings on deprecated calls and on calls that have no effect here.
  - A manual test checklist for sharded clusters, Atlas Search and other servers
    (`docs/manual-testing/script-methods.md`).

- **Milestone 6: Aggregation.**
  - An **Aggregation** section on every collection tab (also in the sidebar's context menu).
    Build a pipeline stage by stage: add, remove, move (Alt+Up/Down) and switch stages off,
    each with an operator picker and an editor with autocomplete for fields and operators.
  - **Live previews** of what each stage outputs, as you type. Previews only read, can be
    limited to the first 1,000 documents of a large collection, and show the server's
    explanation when it refuses a stage.
  - **Raw mode** shows the whole pipeline as one text; stages that are off are commented out.
    Switch back to the builder at any time while the text is valid.
  - **Run** the whole pipeline and page through its output in the tree, table or JSON view,
    with a count.
  - **Pipelines that write** (`$out`, `$merge`) run only after a confirmation that says where
    they write and how much. Replacing a collection needs its name typed. A running write can
    be stopped, and the message says what was kept. Read-only connections refuse them.
  - **Export to code** for Node.js, Python, Java and C#, keeping every BSON type, copied to the
    clipboard or saved to a file. The code reads the connection string from `MONGODB_URI`.
  - **History** of the pipelines run on each collection, and **saved pipelines** by name, kept
    in a new `pipelines.json`. "Remember query history" covers them too.
  - A `Code("…")` helper for `$function` and `$accumulator` bodies.
  - A manual test checklist for compiling exported code, sharded clusters and Atlas-only
    stages (`docs/manual-testing/aggregation.md`).

- **Milestone 5: Edit.**
  - **Edit document…** opens a whole document in the editor, in shell syntax that keeps every
    type (`5` is an Int32, `5.0` a Double, `NumberLong("5")` an Int64). Saving writes only the
    fields you changed, and only if nobody changed them since you opened the document:
    otherwise nothing is overwritten and you can reload. Changing `_id` asks first.
  - **Edit in place** in the tree and table views: change a value and its type, rename,
    add and remove fields and array items, from the mouse, the keyboard (F2, Enter, Delete,
    Shift+F10) or the context menu. Changes are staged per document, highlighted, and saved
    with Ctrl/Cmd+S or Save all.
  - **Insert**, **clone** and **delete** single documents. A document without an `_id` gets a
    new ObjectId. Deleting asks for confirmation.
  - **Bulk update and delete** of what the current query selects: a preview shows how many
    documents match and a few of them before anything runs. A change to every document needs
    the collection's name typed. A running change can be stopped on the server, and the
    result reports how many documents matched and changed.
  - **Undo** for single-document changes during the session, from the notice after each change
    or the Changes list, unless the document changed since. Bulk changes cannot be undone.
  - **Read-only connections are enforced** by the main process: no write reaches the server,
    and every edit action is hidden. Views are read-only too.
  - Clear messages for duplicate keys, validation rules, views, capped and time-series
    collections and shard keys, with the server's own explanation.
  - A manual test checklist for sharded clusters and older servers
    (`docs/manual-testing/edit.md`).

- **Milestone 4: Query.**
  - A query bar on every collection tab, edited in Monaco, in two modes:
    - **Fields** (the default) has a filter, plus projection, sort, skip and limit in a
      foldable Options row.
    - **Script** is a multi-line editor of shell-style queries such as
      `db.users.find({ age: { $gte: 30 } }).sort({ age: -1 }).limit(50)`.
    - A Fields | Script toggle switches between them, and "Open with query script" in the
      sidebar's context menu opens a tab in Script mode.
  - Shell syntax without running any JavaScript: unquoted keys, single quotes, comments,
    regex literals, Extended JSON and helpers such as `ObjectId("…")` and `ISODate("…")`.
    Mistakes are underlined as you type. A query the server refuses shows the server's
    explanation.
  - Scripts hold several queries, on any collection of the database. Ctrl/Cmd+Enter runs the
    query at the cursor or the selected ones; **Run All** runs them all. Each result opens in
    its own tab, named after its query, with its own paging and sort.
  - Autocomplete for field names (from a sample of the collection, never its values),
    operators, BSON helpers, `$type` names, collection names and chain methods.
  - **History** of the queries run on each collection, and **saved queries** by name. Picking
    one puts it in the editor without running it. A new connection setting, "Remember query
    history", is on by default; turning it off forgets that connection's history.
  - **Export** of every document a query selects to JSON (relaxed or canonical Extended JSON)
    or CSV (nested fields as columns, protection against spreadsheet formulas on by
    default), with progress and cancel. A cancelled or failed export leaves no file.
  - Every query has a server-side time limit and stops when you leave the page, press Stop
    or run another query. Queries and exports only read; read-only connections stay
    read-only.
  - Tested against real `mongod`: every BSON type in filters and exports, cancellation, time
    limits, and exports of 100,000 documents with bounded memory.

- **Milestone 3: Enterprise authentication.**
  - **AWS IAM** (`MONGODB-AWS`) with credentials from the AWS SDK default chain (environment,
    SSO, `~/.aws` files, EC2 and ECS roles), a named profile (including SSO and assume-role
    profiles) or access keys with an optional session token. Missing credentials and expired
    SSO sessions are reported before contacting the server, with the command to fix them.
  - **Kerberos** (`GSSAPI`) with a ticket from `kinit` or the Windows sign-in, and the service
    name, realm, host and host name canonicalization. Password sign-in is offered on Windows,
    where the Kerberos library supports it.
  - The native `kerberos` module is packaged for every platform and architecture, including
    the universal macOS build. Where it cannot load, the app still runs and only Kerberos
    connections explain why and how to fix it. The `.deb` recommends `libgssapi-krb5-2`.
  - Clear messages for a server that does not offer the chosen method, missing AWS
    credentials, AWS SSO sign-in, and Kerberos failures.
  - AWS access key IDs and session tokens are redacted from error details and logs.
  - A Kerberos lab (`tools/kerberos-lab`) for testing real sign-in with Docker, and a manual
    test checklist (`docs/manual-testing/enterprise-auth.md`).

- **Milestone 2: Browse.**
  - Sidebar tree of connections, databases (with sizes) and collections, views and time-series
    collections, loaded as nodes are expanded. Expanding a closed connection connects it.
    The tree is keyboard navigable and virtualized.
  - Collection tabs with a tab strip. Each tab shows a page of documents as a **tree** (key,
    value and type), a **table** (one column per field, sortable by clicking headers) or
    **JSON** (relaxed or canonical Extended JSON).
  - Pages of 25 to 1,000 documents with first, previous and next, the total ("1–50 of about
    120,345"), a sort chip and refresh. Leaving a page cancels its query on the server.
  - Every BSON type is shown exactly as stored, including Int64 beyond 2^53, Decimal128,
    UUIDs, binary subtypes, regex flags and dates outside JavaScript's range.
  - Statistics, Indexes and Validation sections for each collection: storage statistics (per
    shard for sharded collections), indexes with keys, properties, TTL, partial filters, size
    and usage, and validation rules with their level and action. Views show their definition.
  - Tested against real `mongod` with 100,000 documents, and with an E2E performance budget.

- **Milestone 1: Connect.**
  - Connection manager: a sidebar of saved connections in nested folders with colors and live
    status; a details view to connect, disconnect, edit, duplicate and delete (with
    confirmation).
  - Connection editor with form mode (general, authentication, TLS, SSH tunnel, advanced URI
    options) and connection-string mode over the same settings, field-level validation and a
    cancellable connection test.
  - Authentication with SCRAM (SHA-1/SHA-256), X.509 and LDAP (PLAIN); TLS with CA and client
    certificate files, certificate key passwords and opt-in insecure modes.
  - SSH tunnels with password, encrypted private key or agent authentication, through a local
    SOCKS5 proxy so replica sets, sharded clusters and `mongodb+srv` work. The host key is pinned
    on first use, and a changed key must be trusted explicitly.
  - Credentials encrypted with Electron `safeStorage`, never in profiles or logs. There is a
    warning on Linux without a keyring, and passwords can be left unsaved and entered when
    connecting.
  - Connection status pushed live to the UI, automatic reconnection, and a clear message and
    suggested fix for each kind of failure (authentication, DNS, refused, timeout, TLS, SSH,
    missing password and others).
  - Integration tests against real `mongod` (`pnpm test:integration`, also in CI) and E2E tests
    for the full connection flow.

- **Milestone 0: Foundation.**
  - pnpm monorepo (`apps/desktop`, `packages/{shared,core,plugin-api,ui}`) with TypeScript
    strict mode, ESLint (type-aware), Prettier and Vitest.
  - Electron app (electron-vite, React) with a hardened setup: context isolation, sandboxed
    renderer, no Node integration, strict Content-Security-Policy, blocked navigation, new
    windows, webviews and permission requests, external links limited to `https:`/`mailto:`,
    single-instance lock.
  - Typed IPC contract with Zod validation of requests and responses, sender checks and a
    result envelope, with `app:get-info` and `system:ping` as the example round trip.
  - Structured main-process logger that redacts credentials and connection strings.
  - First draft of the plugin manifest schema and plugin interfaces.
  - Playwright E2E tests for boot, the IPC round trip, renderer isolation and CSP.
  - GitHub Actions CI on macOS, Windows and Linux; CLA Assistant workflow; Dependabot.
  - License policy check and generated `THIRD_PARTY_NOTICES.md`; SPDX header check.
  - Project documents: LICENSE (GPL-3.0), README, CONTRIBUTING, FEATURE_POLICY, SECURITY,
    CODE_OF_CONDUCT, CLA (draft), TRADEMARK, Makefile.

### Changed

- **Contrast meets WCAG 2.2 AA in both themes, measured:** light red, amber and green text
  reach 4.5:1 on every background, numbers and code keywords use a darker accent, and
  inputs, selects, editors and toggle groups have edges of at least 3:1. macOS "Increase
  contrast" firms up edges and muted text; Windows contrast themes mark the selected and
  current item with the system's highlight; "Reduce motion" turns off transitions and
  animations.
- **The table of documents is a grid used by the keyboard** (Milestone 5's known limitation):
  arrow keys, Home, End and Page Up and Down move between cells, Enter or F2 edits a value,
  Shift+F10 or the Menu key opens the row's menu, Enter on a header sorts.
- **Accessibility fixes** found by Kwerro's new checks: tab panels show their focus ring, the
  connection editor's tabs are named, a finished dump or restore is announced.
- **Packaged builds no longer offer Reload or the developer tools** in a menu: Kwerro has its
  own menu, and they appear only in development.

### Fixed

- The Shell's process inherited main's whole environment, which may hold secrets such as a
  `MONGODB_URI` or AWS keys, because Electron reads an empty `env` as none given. It now gets
  only a marker variable, as the data host does.
- The Shell's worker thread now has an explicit 8 MB stack. QuickJS's own 256 KB limit needs
  up to 2 MB of it once V8 has optimized the engine, so runaway recursion is always reported
  as a `stack overflow` error rather than relying on Node's default. The unit test that failed
  under load ran on a thread with about 1 MB and now uses a smaller limit; a new integration
  test checks the real worker with optimized code.
- Exports keep fields in their stored order, even keys that look like numbers. Relaxed JSON
  and CSV array cells no longer round Int64 values above 2^53.
- An IPC handler that failed unexpectedly logged the error's message, which could quote a file
  path, a document value or the server's words. It now logs only the error's kind and code.
- Pressing Enter on an item of a sidebar row's menu also collapsed the row.
- The Shell runs `await (x)` and `await (x)()`, which it read as a call of a function named
  `await`.
- The Shell's time limit is reported reliably when an input is waiting on main.
- Cancelling an export right after it started could leave a `.partial` file behind.
- Query editors could drop characters typed faster than the window redrew.
- Closing a dialog opened from a menu or a key left keyboard focus on the page body; it now
  returns to where it was.
- Time-outs while browsing were reported as a database error instead of a time-out.

[Unreleased]: https://github.com/Kwerro/kwerro-studio/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/Kwerro/kwerro-studio/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Kwerro/kwerro-studio/releases/tag/v0.1.0
