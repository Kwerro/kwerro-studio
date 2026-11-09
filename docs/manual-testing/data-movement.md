# Manual tests: data movement

CI runs a standalone `mongod` 8.2 and a single-node replica set, with the real data host as a
utility process in E2E and the same tasks in process in integration tests. It covers:

- import of JSON (array and lines), CSV, TSV, UTF-16 and BSON files, every conflict mode, type
  inference and mapping, faults by place, checks, read-only stops and cancel with the server
  operation gone
- export to JSON in each mode, CSV and BSON, with field mapping, and no file left after a
  cancel or failure
- dumps and restores in each form, staged Replace and its failures, leftovers, system targets
  refused, and Linux runs of the real `mongodump` and `mongorestore` 100.14.1 in both
  directions
- a leak suite searching logs, the console, events, IPC results and files for document
  values, field names, paths, file names, collection names and server messages
- the import, dump and restore dialogs by the keyboard, and jobs found again after a reload

What CI cannot reach is below: each platform's file dialogs and file names, the real tools on
macOS and Windows, very large files, sleep, quitting, sharded clusters, Atlas, and users with
narrow roles. Run these before a release that changes `apps/desktop/src/data-host`,
`apps/desktop/src/main/transfer`, `packages/core/src/transfer`, `packages/core/src/bson`,
`packages/shared/src/transfer` or the transfer UI, and record the result (date, platform,
build, server version and topology) in the release notes.

Use a packaged build (`pnpm package:dir`), so the data host runs from the packaged bundle.

## Every platform (macOS, Windows, Linux)

| #   | Step                                                                                                                | Expected                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| P1  | Export a collection to JSON, CSV and BSON; open each file.                                                          | The files are there, readable by your user only, with no `.partial` beside them.                                |
| P2  | Import each of those files into a new collection (a database's menu, **Import into a new collection…**), with Skip. | The same documents and types; the BSON import with no mapping is byte for byte (compare with `$bsonSize`).      |
| P3  | Start an export of a large collection, then press Cancel.                                                           | "The export was cancelled. No file was written." Nothing is left in the folder.                                 |
| P4  | Dump a database as a folder and as a gzip archive; restore each into a new database.                                | The collections, indexes, options and views come back. The dump folder must be new: an existing one is refused. |
| P5  | Start a long import, then kill its utility process from the OS (Activity Monitor, Task Manager, `kill`).            | That job ends with a failure, and its report says what was written; the app and other jobs keep working.        |
| P6  | Start a long dump, then quit the app.                                                                               | The app quits; the dump is cancelled and its `.partial` folder or file is removed.                              |
| P7  | Start a long import, then turn on read-only for the connection.                                                     | The import stops at its next batch, saying what stayed written.                                                 |
| P8  | Start a long import, sleep the computer for two minutes, then wake it.                                              | The import goes on; it is not ended as a silent host.                                                           |
| P9  | Import a file whose name and folder hold accents, spaces and emoji.                                                 | It imports; the dialog shows the file's name, never its folder.                                                 |
| P10 | Run an import, a dump and a restore, then search the app's log for a value, field or file name used.                | Not found: only operation names, codes and counts.                                                              |

## Windows file names

| #   | Step                                                                                     | Expected                                                                                                           |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| W1  | Dump, as a folder, a database with collections `con`, `aux.x`, `a:b` and `A` beside `a`. | The case clash is refused, suggesting an archive. Without `A`, the folder is written and restores with every name. |
| W2  | Dump the same database as an archive.                                                    | Written; it restores every collection, `A` and `a` included.                                                       |
| W3  | Choose a dump folder in a long path (over 260 characters), and restore it.               | It restores, or fails with a message saying the file could not be read; nothing is half done.                      |

## The real tools (macOS and Windows)

CI runs these on Linux only. Install MongoDB Database Tools 100.x.

| #   | Step                                                                                    | Expected                                                                                           |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| T1  | Dump a database from Burrowly as a gzip archive; run `mongorestore --gzip --archive=…`. | Every collection, index and view restored; no warnings about the archive.                          |
| T2  | Dump a database from Burrowly as a folder; run `mongorestore --dir=…`.                  | The same.                                                                                          |
| T3  | `mongodump --gzip --archive=…` and `mongodump --out=…`; restore each in Burrowly.       | The same collections and indexes; the preview lists `system.*` and `oplog.bson` as never restored. |

## Large files

| #   | Step                                                     | Expected                                                                                               |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| L1  | Import a 5 GB JSON lines file.                           | Progress moves steadily; the data host's memory stays under about 200 MB and the app stays responsive. |
| L2  | Import a CSV file with 1,000 columns and 1 million rows. | The mapping list stays usable; the import finishes.                                                    |
| L3  | Dump and restore a 10 GB collection as a gzip archive.   | Both finish; restore with Replace swaps the collection in only at the end.                             |
| L4  | Import a CSV file with a broken quote 100 MB in.         | The report gives the problem's line; documents before it are written.                                  |

## Sharded cluster

A cluster with two shards and a collection `orders` sharded on `{ region: 1 }`.

| #   | Step                                                               | Expected                                                                        |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| S1  | Export `orders`, then import the file into a new collection.       | The same documents.                                                             |
| S2  | Dump the database, then restore it with Add into a new database.   | Collections created and filled, unsharded.                                      |
| S3  | Restore the dump with "Replace collections that exist".            | Refused at the preview, suggesting a new database or adding to the collections. |
| S4  | Import into `orders` with Merge, from a file of `_id`s that exist. | The stored documents gain the file's fields.                                    |

## Atlas and narrow roles

An Atlas cluster with a database user whose role is `readWrite` on one database only.

| #   | Step                                                     | Expected                                                                         |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A1  | Import with "Skip the collection's validation rules" on. | The server's refusal, as a failure with its code; nothing written.               |
| A2  | Restore a dump of that database with Replace.            | Restored; no staging collection is left.                                         |
| A3  | Restore a dump holding a database the user cannot write. | The server's refusal, by code; the target stays as it was.                       |
| A4  | Dump the database while another client inserts into it.  | The dump finishes. It may or may not hold the new documents, as the dialog says. |
