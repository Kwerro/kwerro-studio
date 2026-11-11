# Manual tests: sessions and basic data compare

CI runs the app on macOS, Windows and Linux runners. For sessions it covers:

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

What CI cannot reach is below: real quits and crashes, screen readers, and long use. Run these
before a release that changes `apps/desktop/src/renderer/src/sessions`,
`apps/desktop/src/main/sessions` or `packages/shared/src/sessions`, and record the result (date,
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

## Screen readers

| #   | Task                                                      | Expected                                                                                                   |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| R1  | Start with sessions kept; move through the picker's list. | "Sessions" dialog, then the list; each option reads its name, number of tabs, when last used, connections. |
| R2  | Tab to the connection boxes and the buttons.              | Each box reads its connection's name and state; "Open" and "New session" are read.                         |
| R3  | Press F2 in the list.                                     | "Rename session" dialog; the name field is read with its text selected.                                    |
