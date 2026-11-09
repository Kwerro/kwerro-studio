# Manual tests: polish and release

CI runs the app on macOS, Windows and Linux runners. It covers:

- the theme switch through Settings and the API, kept across a reload, and the window's
  background in light and dark
- reduced motion and forced colours as Chromium emulates them
- every command's keys (none given twice, none the system, the menu or Monaco takes), the
  keys for tabs, areas and a new connection, and that keys wait while a dialog is open
- the application menu's items on each platform, and a menu click running its command
- the command palette and Go to by the keyboard, the settings dialog and the shortcut sheet
- Burrowly's own accessibility checks in every view and both themes: names, ARIA references,
  landmarks and a focus ring at every Tab stop
- the document table as a grid: arrows, Enter to edit and focus back, the row's menu
- a window's crash kept without a minidump, reported only by opening the browser, and nothing
  kept when the list is off

What CI cannot reach is below: real screen readers, each system's own contrast and motion
settings, real menus, and how things look. Run these before a release that changes
`packages/ui`, `apps/desktop/src/renderer/src/commands`, `palette`, `settings`, `app.css`,
`tokens.css`, `apps/desktop/src/main/menu` or `apps/desktop/src/main/crashes`, and record the
result (date, platform, build, screen reader and version) in the release notes.

Use a packaged build (`pnpm package:dir`). Have one connection with a few databases and
collections.

## Themes and contrast

| #   | Step                                                                                                                         | Expected                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Settings > Appearance: choose Dark, then Light, then "Same as the system"; change the system's appearance while on the last. | The window, the editors and the menus' content follow at once; the system's change is followed only on the last.                                                    |
| T2  | Choose Dark and quit; start again.                                                                                           | The window opens dark, without a white flash.                                                                                                                       |
| T3  | In a Shell, run `db.createUser({ user: 'x', pwd: passwordPrompt(), roles: [] })` in Dark, then in Light.                     | The password window follows the theme; its field and buttons show a focus ring when tabbed to. Cancel.                                                              |
| T4  | macOS: System Settings > Accessibility > Display > Increase contrast.                                                        | Borders and muted text become firmer; the editors stay readable.                                                                                                    |
| T5  | Windows: Settings > Accessibility > Contrast themes > Night sky (and Desert).                                                | Text and edges use the system's colours; the selected tree row, the current tab and the chosen segmented option are highlighted; editors use high-contrast colours. |
| T6  | Each system's "Reduce motion" (macOS Display, Windows Visual effects > Animation effects off, GNOME Reduce animation).       | Connecting shows no pulsing dot; tree arrows turn without animation.                                                                                                |
| T7  | Linux GNOME or KDE with a high-contrast theme.                                                                               | Known limitation: Burrowly keeps its own colours. Note how it looks.                                                                                                |

## Keyboard and menu

| #   | Step                                                                                                                      | Expected                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | macOS: open every menu.                                                                                                   | Burrowly (About, Settings…, Services, Hide, Quit), File, Edit, View, Window, Help; keys shown with ⌘ ⇧ ⌥ ⌃. No Reload or Developer tools. |
| K2  | Windows and Linux: open every menu, with Alt and the arrow keys.                                                          | File (New connection, Open a shell, Open server status, Close tab, Settings…, Exit), Edit, View, Help; keys shown as Ctrl+….              |
| K3  | Choose each command in the menus.                                                                                         | Each does what the palette's same command does; one that cannot run now does nothing.                                                     |
| K4  | In a query editor, press Ctrl/Cmd+Enter, Ctrl/Cmd+Shift+Enter, Ctrl/Cmd+Shift+E, Ctrl/Cmd+/.                              | The editor runs, runs all, explains, comments; no menu command fires instead.                                                             |
| K5  | Copy and paste with the keys in a connection form, a query editor and the palette's field (macOS especially).             | Copy, cut, paste, undo and select all work everywhere.                                                                                    |
| K6  | Ctrl+Tab, Ctrl+Shift+Tab, Ctrl/Cmd+1 to 9, Ctrl/Cmd+W (and Ctrl+F4 on Windows) with several tabs, one with unsaved edits. | Tabs move and close; the one with unsaved edits asks first.                                                                               |
| K7  | F6 and Shift+F6 from the tree, the tab strip and a query editor.                                                          | Focus moves sidebar → tab strip → content and back; it can leave the editor.                                                              |
| K8  | macOS: Cmd+W with tabs open, then Cmd+Shift+W.                                                                            | Cmd+W closes a tab; Cmd+Shift+W closes the window.                                                                                        |
| K9  | F1, then search "tab".                                                                                                    | The sheet lists the tab keys as this platform writes them.                                                                                |

## Screen readers

Do each task with VoiceOver (macOS, Safari-style navigation off: use Tab and the arrow keys),
NVDA (Windows, browse mode off where it switches on) and Orca (Linux, GNOME).

| #   | Task                                                                                   | Expected                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Start: Tab through the window.                                                         | "Burrowly" heading, "New connection" button, the Connections navigation and tree are announced by name and role.                                               |
| S2  | In the tree, connect and expand a database with the arrow keys.                        | Each item says its name, level and whether it is expanded; the connection's state is read ("Connected").                                                       |
| S3  | Open a collection, Tab to the documents tree, then switch to Table and walk cells.     | Tree items read field and value; in the grid each cell reads its column header and value; Enter edits, Escape cancels, focus returns to the cell.              |
| S4  | Ctrl/Cmd+Shift+P, type "close", arrow down, Escape.                                    | The field is announced as a combobox; the number of results is read; each option reads its title, group and key; "not available here" for one that cannot run. |
| S5  | Ctrl/Cmd+, and change the theme with the arrow keys.                                   | "Settings" dialog; the theme group and each option are read with their state.                                                                                  |
| S6  | Run a query and wait for its results; start a dump and close its dialog until it ends. | The result count, and the dump's end, are announced without moving focus.                                                                                      |
| S7  | Explain a query and walk the plan graph.                                               | Each stage reads its name, returned documents and time; the details pane follows.                                                                              |
| S8  | In a Shell, run `db.version()`.                                                        | The output is read once it arrives.                                                                                                                            |
| S9  | The password prompt (as in T3).                                                        | Its label and field are read; focus starts in the field.                                                                                                       |

## Crashes and privacy

| #   | Step                                                                                                                             | Expected                                                                                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| C1  | With Settings > Crashes on, end a shell's process with the system's task manager (Activity Monitor, Task Manager, `kill -SEGV`). | A SIGSEGV or "crashed" shows in Settings > Crashes as "A shell: crashed"; ending it with plain `kill` (killed) is not kept. |
| C2  | Open "What it holds" of an entry.                                                                                                | Versions, process, reason and exit code; no path, query, name of a database or message.                                     |
| C3  | Report on GitHub.                                                                                                                | The browser opens a new issue, filled in and not sent.                                                                      |
| C4  | Look in the user data folder's `Crashpad` folder and the system's crash folders.                                                 | No `.dmp` file from Burrowly (macOS may still write its own system report in Console > Crash Reports).                      |
| C5  | Turn the list off, crash again; Delete all crashes.                                                                              | Nothing new is kept; the list empties.                                                                                      |
