# Manual tests: visual fixes, duplicate tabs, copy menus, connection files

CI covers (`e2e/polish.spec.ts` and unit tests): the drop-down chevron's style, the add-index
field and kind side by side, the Options toggle under the filter, the history clock, Duplicate
tab by the keyboard and its session title, every Copy item in the tree, table and JSON views
(read back from the clipboard), Add field next to a value, the export dialog's accessibility,
Compass and connection-string exports with and without passwords (0600), and importing
connection strings with a report.

What CI cannot reach is below. Run it before a release that changes these areas, and record the
result (date, platform, build) in the release notes. Use a packaged build (`pnpm package:dir`).

| #   | Do                                                                                                         | Expect                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| P1  | Look at Per page, the explain verbosity and the add-index kind in light, dark and Windows contrast themes. | A clear chevron with room to the border; in contrast themes the system arrow. |
| P2  | Export to Compass JSON, then in MongoDB Compass: Saved connections → ⋯ → Import.                           | Compass lists and imports every connection by name.                           |
| P3  | In Compass export with and without a passphrase; import both in Burrowly.                                  | Both import; the encrypted one says its passwords were left out.              |
| P4  | Import a connection-string list exported by Burrowly into mongosh (`mongosh "<line>"`).                    | mongosh connects (with the password when it was included).                    |
| P5  | Copy value, field and document; paste into another app and a text editor.                                  | The text arrives as shown in the menu's description.                          |
| P6  | With a screen reader: open a tab's menu with Shift+F10, duplicate; copy from the tree.                     | The menu, its groups and "Copied to the clipboard" are announced.             |
