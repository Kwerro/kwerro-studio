# Sessions and basic data compare (Milestone 10.5): research

Status: **sessions built 2026-11-11** (part 1); basic data compare follows in part 2. This note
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
