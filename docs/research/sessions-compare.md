# Sessions and basic data compare (Milestone 10.5): research

Status: **built 2026-11-11** (Milestone 10.5): named sessions (part 1) and basic data compare
(part 2). This note
records what the plan rested on: what the code already had, the choices and their costs, and
what was decided. Each decision was approved one at a time on 2026-11-11.

## How this was checked

- **The code** was read for how tabs, editors, shells and pipelines keep their state
  (`renderer/src/browse/store.ts`, `query/query-state.ts`, `shell/shell-store.ts`,
  `aggregate/pipeline-state.ts`), how main keeps files (`connections/json-file.ts`,
  `settings/settings-store.ts`, `query/text-store.ts`), how connecting asks for a missing
  password (`connections/connection-service.ts`, `connection-details.tsx`), and how jobs,
  raw BSON reads and the BSON decoder work (Milestone 8, `packages/core/src/bson`).
- Nothing from another product was used: no other tool's session format, layout or compare
  algorithm.

## Part 1: named sessions

### 1.1 What a session holds

Tab state lived only in the renderer's stores and was lost on quit. A session keeps what the
user **typed or chose**, and nothing a server returned:

| Tab        | Kept                                                                                                                                                                                 | Never kept                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Collection | connection id, database, collection, its kind, editor mode, Fields draft, script, options row, section, view, JSON mode, page size, pipeline (mode, stages, raw text, sample switch) | results, result tabs, pages, counts, runs, previews |
| Shell      | connection id, database, the input as typed                                                                                                                                          | output, variables, history (kept by main already)   |
| Server     | connection id, section, database                                                                                                                                                     | status, operations, users                           |

Result tabs are not restored (decision 2): a restored result tab would either show stale data
or run a query by itself, and a script may hold writes. Nothing runs on opening; the user
presses Run.

### 1.2 Format and place

- **One file per session** (decision 1), `userData/sessions/<id>.json`, version 1, written with
  the existing atomic write (temporary file, then rename) at mode 0600 in a 0700 folder. One file
  for all sessions would rewrite every session at each autosave, and one damaged file would lose
  them all. The listing reads every file's header; at the limit of 200 sessions this takes
  milliseconds.
- File names are a random id. The session's name lives inside the file, so a name never reaches
  a path, a log or an error.
- A file that cannot be read (not JSON, invalid, too large, or holding another id) is renamed
  `<id>.json.corrupt-<time>` and counted; the picker says so. Nothing is deleted.
- Limits: 200 sessions, 100 tabs, 4 MB a file (refused with a message; the bar in the sidebar
  says "Not saved").

### 1.3 Autosave and crashes

- The renderer saves the snapshot 1 s after changes pause, at most every 5 s while typing,
  and at once on `blur` and `pagehide`. Saves run one at a time and only when the JSON changed.
- A crash of main or the renderer loses at most the last second or so of typing: the file on
  disk is always a whole one. Main does not reload a crashed renderer (Milestone 10), so the next
  start shows the picker with the session as last saved.
- A new session is written only once it has a tab or a chosen name, and an unnamed one is
  removed when its last tab closes, so empty `Unnamed-N` sessions do not pile up. New names
  take the lowest free number.

### 1.4 Privacy (decisions 3 and 4)

- Query text is kept **as written**, like `queries.json` already keeps history: a filter can hold
  values (an email, an id). Settings › Sessions has "Keep sessions on this computer", on by
  default; turning it off stops writing and offers to delete the files kept.
  - Rejected: following each connection's "Remember query history" switch, which would change
    that switch's meaning; encrypting with `safeStorage`, which adds keychain prompts on Linux
    without a keyring while `queries.json` holds the same text in the clear.
- Tabs name connections **by id only**; main's strict schema refuses anything else (a URI, a
  result list). Deleting a connection removes its tabs from every session, as it already forgets
  its history; the delete dialog says how many tabs in how many sessions. Main also drops, on
  every save, tabs whose connection no longer exists, which closes a race between an autosave
  and a deletion.

### 1.5 Start-up and reconnecting (decisions 5 and 6)

- **Start-up:** the picker when sessions exist; the first run shows the welcome page as before.
  Settings › Sessions offers "Reopen the last session" and "Start a new session" too.
- **Never connect without a visible choice:**
  - The picker lists the chosen session's connections as ticked checkboxes; Open connects the
    ticked ones. Unticked ones leave their tabs with a Connect button.
  - Reopening the last session at start-up connects nothing: a bar names the connections and
    offers Connect.
  - A connection whose password is not saved shows the password prompt **in its tabs** (no
    stacked dialogs); the password is used once unless the user saves it. Kerberos uses the ticket
    cache on macOS and Linux, so it does not prompt there.
  - Shells restored from a session wait ("Waiting for the connection") and start once their
    connection is connected; server tabs show the same Connect panel as collection tabs.
- A window reload (development builds only) starts a new session without asking; the session it
  showed stays kept.
- Changing session while a tab holds unsaved document edits asks first, since those tabs close.

### 1.6 Keyboard and screen readers

- The picker is a WAI-ARIA listbox (`aria-activedescendant`): arrows, Home and End move, Enter
  opens, F2 renames, Delete deletes (confirmed, Cancel focused). Focus moves to the list once it
  loads.
- Commands, in the File menu and the palette, without default keys: New session, Open
  session…, Rename session…, Delete session….
- The sidebar shows the session's name as a button that opens the picker, and a status when the
  session is not saved.

### 1.7 IPC

| Channel           | Request                      | Response                                                          |
| ----------------- | ---------------------------- | ----------------------------------------------------------------- |
| `sessions:list`   | none                         | `{ sessions: SessionSummary[] (≤200), lastOpenedId, unreadable }` |
| `sessions:create` | none                         | `{ id, name }`                                                    |
| `sessions:open`   | `{ id }`                     | `{ session }`                                                     |
| `sessions:save`   | `{ id, snapshot }` (strict)  | `{ updatedAt }` (null when nothing was written)                   |
| `sessions:rename` | `{ id, name }` (1–100 chars) | `{ name }`                                                        |
| `sessions:delete` | `{ id }`                     | `{ deleted }`                                                     |

A summary carries the name, times, tab count and `{ connectionId, tabs }` per connection, never
what was typed. No push events: there is one window, so nothing else changes the files. Settings
gain `sessions.keep` and `sessions.startup` through the existing `settings:set`.

### 1.8 Dependencies

None.

## Part 2: basic data compare

### 2.1 Matching at any size (decision 7)

Three ways were weighed:

| Way                                        | Memory                    | Cost                                                                  |
| ------------------------------------------ | ------------------------- | --------------------------------------------------------------------- |
| **Sorted `_id` merge in main** (chosen)    | one batch a side          | needs Burrowly's BSON order to match the server's, checked as it goes |
| The same merge in the data host            | one batch a side          | twice the bytes between processes; the host would follow two cursors  |
| One side in a hash map, the other streamed | grows with the collection | a cap (say 200,000 documents); breaks "stream, don't load"            |

- Each side runs as an aggregation ending in `$sort: { _id: 1 }` with `collation: { locale:
'simple' }` and `allowDiskUse`. A collection whose default collation is not simple would
  otherwise sort string `_id`s its own way (`B` before `a` in English, but not in BSON). The
  `_id` index serves the sort when the collation matches.
- Main reads raw BSON in batches of 1,000 and decodes each document exactly (core's decoder).
  Documents with the same bytes are the same; only the others are diffed.
- **The order guard:** each side's `_id` must be greater than the one before, by Burrowly's
  order. Equal means the same `_id` twice (`DUPLICATE_ID`, possible in a pipeline); smaller means
  the server and Burrowly disagree (`OUT_OF_ORDER`), and the compare stops instead of reporting
  wrong differences.
- **Measured** (macOS arm64, local mongod): 100,000 documents a side, 100 changed, about 0.4 s,
  heap +10 to +22 MB.

### 2.2 BSON order

`compareBson` in core follows the server's canonical type order: MinKey, undefined, null,
numbers, strings and symbols, documents, arrays, binary, ObjectId, booleans, dates, timestamps,
regular expressions, DBPointer, code, code with scope, MaxKey. Within a type:

- **Numbers** are exact rationals in BigInt: a Double is its exact binary value, a Decimal128
  its digits and exponent. So Int32 1, Int64 1, Double 1.0 and Decimal 1.00 are equal, Double 0.1
  is above Decimal 0.1, and an Int64 above 2^53 is not rounded. NaN is below every number.
- **Strings** compare by UTF-8 bytes, which is code point order. JavaScript's `<` compares UTF-16
  units and puts U+1F600 before U+FF5E; the server does the opposite.
- **Binary** compares length, then subtype, then bytes. **Documents** compare field by field:
  the value's type, then the name, then the value.

The integration test inserts 25 kinds of `_id` and checks the compare against a brute-force diff:
it would stop with `OUT_OF_ORDER` if the orders differed.

### 2.3 What counts as a difference (decision 8)

| Case                      | Default                                                          | Switch                      |
| ------------------------- | ---------------------------------------------------------------- | --------------------------- |
| Int32 1 and Double 1.0    | different, marked "another number type, same value"              | "Number types" off: same    |
| `{ a, b }` and `{ b, a }` | the same                                                         | "Field order" on: different |
| NaN and NaN               | the same                                                         |                             |
| Dates                     | by millisecond                                                   |                             |
| Binary                    | by subtype and bytes                                             |                             |
| Regular expressions       | by pattern and flags, in any order                               |                             |
| Strings                   | by code units, no collation, no Unicode normalisation            |                             |
| Arrays                    | position by position (a moved item is a change at each position) |                             |

Field changes are listed by path (`address.city`, `tags.1`), at most 50 a document and a count
of the rest: added, removed, another value, another type, another number type, field order.

### 2.4 What is kept, and export (decision 9)

- Main keeps the counts and the first 10,000 differences as `_id` (canonical Extended JSON, at
  most 16 KB) and changed paths: about 10 MB at most, and never a document value. The five most
  recent finished compares are kept for their tabs.
- Opening a difference reads both documents again by `_id`, through the side's own stages, so a
  pipeline's output is found too. The view says when they no longer differ as they did.
- **Export** runs the compare again and writes every difference as `{ _id, status, left, right,
changes }` through the data host's existing export task (canonical Extended JSON, one record
  per line in an array). No document values are spooled to a temporary file during a compare.
  Rejected: spooling every difference to a file in user data while comparing, which keeps values
  on disk until the tab closes, or after a crash.

### 2.5 Jobs, cancelling and connections (decisions 10 and 11)

- A compare is a job of the new kind `compare`: it outlives a window reload (the renderer finds
  its compares again from `sessionStorage` and asks main for their summaries), at most two run
  at once, and quitting stops them. Counts reach the window on `compare:progress`, at most every
  250 ms and when it ends.
- **Stop** goes through `jobs:cancel`. After an abort the driver resets a cursor's id to 0
  without telling the server (seen in testing: one cursor stayed open), so Burrowly keeps each
  cursor's id from its first batch and sends `killCursors` for it.
- A side can be on any connected connection: two clients, each side's own.
- A side is a collection, its open tab's Fields query (filter, projection, sort, skip and limit,
  as a `$match`, `$sort`, `$skip`, `$limit` and `$project`), or its pipeline (read-only).

### 2.6 IPC

| Channel             | Request                                        | Response                                            |
| ------------------- | ---------------------------------------------- | --------------------------------------------------- |
| `compare:start`     | `{ compareId, left, right, options }`          | `{ jobId }`                                         |
| `compare:result`    | `{ compareId, status?, offset, limit ≤ 500 }`  | `{ summary, entries, total }`                       |
| `compare:documents` | `{ compareId, id }` (canonical Extended JSON)  | `{ left, right, changes, more, changedSince }`      |
| `compare:export`    | `{ compareId }`                                | `{ jobId }`, null when the Save dialog is cancelled |
| `compare:progress`  | push: the summary (state, counts, kept, error) |                                                     |

A side is `{ connectionId, database, collection, query? | pipeline? }`, never both.

### 2.7 Dependencies (decision 6)

None. A diff library such as `jsondiffpatch` works on plain JSON: it would lose BSON types or
need a wrapper for them anyway, and its array matching (longest common subsequence) costs more
than a basic compare needs.
