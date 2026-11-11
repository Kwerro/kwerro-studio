# Manual tests: sessions and basic data compare

CI runs the app on macOS, Windows and Linux runners. For sessions and compare it covers:

- the session store: one file per session (0600, folder 0700), atomic writes, damaged files moved
  aside and counted, limits, names, sessions kept off, a deleted connection's tabs removed, tabs
  of unknown connections never written, and no name or text in the logs
- the snapshot of every tab kind and its restore, with no results, runs or open previews; autosave
  timing, saving on blur and on close, and a failed save shown
- E2E with restarts (`e2e/sessions.spec.ts`): the first run without a picker, autosave across a
  restart, the picker by the keyboard connecting only what is ticked, rename, new, open and delete
  from the palette, reopening the last session with only an offer to connect, a password typed in
  the tab and used once, a deleted connection's tabs removed, and the accessibility checks on the
  picker and the rename dialog in both themes

- compare: Burrowly's BSON order against a table and a property test, field diffs; against real
  servers a brute-force diff over 25 kinds of `_id`, queries and pipelines, refusals, two
  connections, a non-simple collation, 100,000 documents a side within a heap budget sending only
  reads, Stop with no cursor left, and the export; in E2E a compare set up, read, filtered and
  exported by the keyboard, with nothing written

What CI cannot reach is below: real quits and crashes, screen readers, and long use. Run these
before a release that changes `apps/desktop/src/renderer/src/sessions`,
`apps/desktop/src/main/sessions` `packages/shared/src/sessions`, `apps/desktop/src/renderer/src/compare`,
`apps/desktop/src/main/compare` or `packages/core/src/compare`, and record the result (date,
platform, build) in the release notes.

Use a packaged build (`pnpm package:dir`). Have two saved connections, one of them with a
password that is not saved.

## Sessions

| #   | Step                                                                                                                 | Expected                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| N1  | First start with no sessions folder.                                                                                 | The welcome page; the sidebar says "Session Unnamed-1"; no `sessions/` file until a tab opens.                                 |
| N2  | Open two collections and a shell; type a filter, a script and a shell input; wait two seconds; quit with Cmd/Ctrl+Q. | On the next start the picker lists Unnamed-1 with 3 tabs and both connections ticked.                                          |
| N3  | Untick one connection and press Open.                                                                                | The tabs are back with what was typed; nothing ran; the unticked connection's tabs show Connect; its shell says it is waiting. |
| N4  | Press Connect in a waiting tab of the connection whose password is not saved.                                        | The tab asks for the password; after it, the tab shows its editor; the password is not saved unless ticked.                    |
| N5  | Type in a filter and end Burrowly from the system's task manager within a second.                                    | On the next start the session holds what was typed up to about a second before.                                                |
| N6  | Settings › Sessions: "Reopen the last session"; restart.                                                             | No picker; the tabs are back; a bar names the connections and offers Connect; nothing connects until it is pressed.            |
| N7  | File › Rename session…, give a name another session has (another case).                                              | Refused with "Another session already has this name."                                                                          |
| N8  | Open session…, select a session, press Delete, then Enter.                                                           | Cancel is focused; Enter keeps the session. Tab to Delete and press it: the session and its file go.                           |
| N9  | Edit a document without saving, then New session.                                                                    | Asks first whether to discard the unsaved changes.                                                                             |
| N10 | Delete a connection used by a session.                                                                               | The dialog says how many tabs in saved sessions use it; afterwards the picker shows the session without them.                  |
| N11 | Settings › Sessions: turn "Keep sessions" off.                                                                       | Offers to delete the sessions kept; the sidebar says "Not kept"; no file changes while typing.                                 |
| N12 | Put a file that is not JSON in `sessions/` named like `<a uuid>.json`; start.                                        | The picker says one session file could not be read; the file is renamed `….corrupt-…`, not deleted.                            |

## Compare

Use two connections with copies of a collection that differ (a few documents added, removed and
edited), and one large collection (a million documents).

| #   | Step                                                                                                      | Expected                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| D1  | From the tree, "Compare with…" on a collection; choose the copy on the other connection.                  | The counts match what you changed; the list shows each `_id` once, changed ones with their fields.                 |
| D2  | Choose a changed document; edit it on one side in a shell; choose it again.                               | Both documents side by side; after the edit, "changed since the compare ran" and the documents as they are now.    |
| D3  | Turn "Number types" off and compare a collection holding 1 and 1.0 on each side.                          | Not a difference; with it on, "another number type, same value".                                                   |
| D4  | Compare the large collection with itself and press Stop.                                                  | "Stopped" with the counts so far; `db.aggregate([{ $currentOp: { idleCursors: true } }])` shows no compare cursor. |
| D5  | Open a collection, type a filter in Fields mode, and compare "Its tab's query" with the whole collection. | Only the documents outside the filter are "Only right".                                                            |
| D6  | Use a pipeline with `$out` as a side.                                                                     | Refused before anything runs; no collection is written.                                                            |
| D7  | Export differences… to a file; open it.                                                                   | One record per difference with `left`, `right` and `changes`; the file is readable by you only.                    |
| D8  | Start a long compare and reload the window (development build).                                           | The compare goes on in the sidebar; its tab opens again from there.                                                |

## Screen readers

| #   | Task                                                      | Expected                                                                                                   |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| R1  | Start with sessions kept; move through the picker's list. | "Sessions" dialog, then the list; each option reads its name, number of tabs, when last used, connections. |
| R2  | Tab to the connection boxes and the buttons.              | Each box reads its connection's name and state; "Open" and "New session" are read.                         |
| R3  | Press F2 in the list.                                     | "Rename session" dialog; the name field is read with its text selected.                                    |
