# Manual tests: editing documents

CI runs a standalone `mongod` 8.2 and a replica set. It covers every write against them:
in-place and whole-document edits with every BSON type, conflicts, `_id` changes (standalone
and in a transaction), insert, clone and delete, bulk changes with cancel and time limits,
undo, and read-only connections sending nothing. What CI cannot reach is below: sharded
clusters, servers older than 5.0, and how other server versions treat time-series and capped
collections. Run these before a release that changes the write service (`main/edit`) or the
edit UI, and record the result (date, platform, build, server versions) in the release notes.

Use a packaged build (`pnpm package:dir`) where possible, since that is what users run.

## Sharded cluster

A small cluster is enough: `mlaunch init --sharded 2 --replicaset --nodes 1` (from
`mtools`), or an Atlas M30. Shard `shop.orders` on `{ region: 1 }` and insert a few documents
with `region` set.

| #   | Step                                                                            | Expected                                                                                       |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| S1  | Open `orders`, right-click the `region` row of a document.                      | Edit value, Rename and Remove are off: "This field is part of the shard key…".                 |
| S2  | Edit another field in place and save.                                           | "Document saved."; the field changed on the cluster.                                           |
| S3  | Edit document…, change `region` in the text, save.                              | Refused with a message about the shard key (or saved, on servers that allow it in a write).    |
| S4  | Connect as a user without read access to `config`.                              | In-place edits of `region` are allowed in the UI; saving it gives the server's explanation.    |
| S5  | Bulk update `{ $set: { checked: true } }` on a filter, then Stop on a slow one. | Counts reported; Stop ends the operation on every shard (`db.currentOp()` shows nothing).      |
| S6  | Change an `_id`.                                                                | Done in a transaction; or refused with the server's explanation when the shard key forbids it. |

## Servers older than 5.0

A MongoDB 4.4 server (`docker run -p 27044:27017 mongo:4.4`).

| #   | Step                                       | Expected                                                                        |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| O1  | Open a collection and right-click a value. | Edit value and Edit document… are off: "Editing documents in place needs 5.0…". |
| O2  | Insert, clone and delete a document.       | All work.                                                                       |
| O3  | Bulk update and bulk delete with a filter. | Both work, with the preview.                                                    |
| O4  | Undo the delete from Changes.              | The document is back.                                                           |

## Time-series and capped collections, other server versions

On 6.0, 7.0 and 8.0 (`docker run mongo:<version>`): create
`db.createCollection("readings", { timeseries: { timeField: "at", metaField: "sensor" } })`
and `db.createCollection("log", { capped: true, size: 4096 })`, with a few documents each.

| #   | Step                                                        | Expected                                                                                             |
| --- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| T1  | `readings`: insert, then edit a measurement field and save. | Insert works. The edit saves where the server allows it, else its explanation is shown.              |
| T2  | `readings`: delete one document; bulk delete by `sensor`.   | Works on 7.0 and later; on 6.0, a delete not by `sensor` shows the server's explanation.             |
| T3  | `log`: edit a string to a longer one and save.              | On servers that keep capped documents' size: "Documents in a capped collection cannot change size…". |
| T4  | `log`: delete a document.                                   | Deleted, or the server's explanation where capped deletes are not allowed.                           |

## Everyday checks on each platform

On macOS, Windows and Linux, against any writable server.

| #   | Step                                                                                  | Expected                                                                     |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| E1  | Tree view: F2 on a value, change type to Int64, Enter; Ctrl/⌘+S.                      | Saved; mongosh shows a `Long`.                                               |
| E2  | Shift+F10 (and the Menu key on Windows and Linux) on a tree row.                      | The context menu opens next to the row.                                      |
| E3  | Turn on Read-only in the connection's settings while its tab is open.                 | Edit actions disappear; nothing can be saved (main refuses with READ_ONLY).  |
| E4  | Delete a document, disconnect, connect again, open Changes.                           | "Nothing to undo on this connection yet."                                    |
| E5  | Close a tab with an unsaved in-place change.                                          | "Close … with unsaved changes?"                                              |
| E6  | Start Burrowly from a terminal, make every kind of change, and read its log (stderr). | Only codes and counts: no field values, filters, updates or server messages. |
| E7  | Screen reader (VoiceOver, NVDA or Orca): edit a value in the tree, then undo it.      | The editor's fields, errors and the "Document saved." notice are announced.  |
