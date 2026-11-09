# Manual tests: analysis and ops

CI runs a standalone `mongod` 8.2 (with users, and with test commands for failpoints), a
single-node replica set, and the real data host as a utility process in E2E. It covers:

- explain output recorded from 7.0.30, 8.2.6 and an 8.2.6 cluster of two shards, read into the
  plan graph (classic and slot-based engines, pipelines, sharded finds and pipelines,
  rejected plans and every plan tried), the marks, the layout and the keyboard moves
- Explain from Fields mode by the keyboard, Script mode, and the Aggregation section; comparing
  two plans
- index builds of every kind and option, drops by typed name, hide and show, TTL changes and
  additions, read-only refusals, views refused, a build held by a failpoint and stopped,
  and progress found by request id
- current operations with filters, a user who sees only their own, another client's
  `updateUser` caught while its password is hashed and found in no response, the password
  gate, and killOp refusing an operation that ended or changed
- server status, users and roles across databases and one by one (no credentials, no custom
  data), and roles with privileges and built-in ones marked
- schema analysis of every type, nested fields and arrays, a filter, the memory budget
- GridFS uploads and downloads byte for byte (also of files the driver wrote), Stop and
  read-only leaving no chunks and no partial files, damaged files refused, previews, deletes,
  and the leak suite
- the server tab, the Indexes, Schema and Files sections by the keyboard

What CI cannot reach is below: real servers of other versions and topologies, large and busy
deployments, Atlas, sharded clusters through the app, slow builds you can watch, users with
narrow roles, each platform's dialogs, and images. Run these before a release that changes
`packages/core/src/query/explain-*`, `packages/core/src/ops`, `apps/desktop/src/main/ops`,
`main/edit/index-writes.ts`, `main/query/schema-analysis.ts`, `main/transfer/gridfs-service.ts`,
`data-host/gridfs-task.ts` or their UI, and record the result (date, platform, build, server
version and topology) in the release notes.

Use a packaged build (`pnpm package:dir`).

## Explain plans

| #   | Step                                                                                                         | Expected                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| E1  | On MongoDB 7.0, explain a find with a sort on an unindexed field and a `$group` pipeline, "With statistics". | The graph shows each stage with returned, keys, documents and time; "Sorts in memory" and the collection scan are marked. |
| E2  | The same on MongoDB 8.0 or later, where the pipeline runs in the slot-based engine.                          | "Slot-based engine" shows; each stage still has its numbers (joined by `planNodeId`).                                     |
| E3  | On a sharded cluster, explain a find and a pipeline on a sharded collection.                                 | Each shard's plan sits under the merge; the pipeline's merging stages are above it; totals add up across shards.          |
| E4  | Explain with "Every plan tried" a find with two candidate indexes.                                           | "Other plans" lists each plan tried with its score and trial numbers; the chosen one is marked.                           |
| E5  | Explain the same find before and after creating an index, then Compare with the earlier one.                 | The totals show how much fewer documents were read; "No longer: Reads the whole collection."                              |
| E6  | Walk a large plan (an `$or` of many branches) with the arrow keys, and open a "+N more" box with Enter.      | Focus moves stage by stage; the details pane follows; the folded inputs appear and take focus.                            |
| E7  | Explain from the Shell (`db.c.find().explain("executionStats")`).                                            | The same graph inside the output.                                                                                         |

## Indexes

| #   | Step                                                                                                                    | Expected                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| I1  | Build an index on a collection of a few million documents and watch the Indexes section.                                | "Being built" shows the phase and a progress bar moving; when it ends, the index is listed.           |
| I2  | Start that build again (after dropping the index), then press Stop in the dialog.                                       | The build is aborted; no index is left. The same with Stop in "Being built" after closing the dialog. |
| I3  | Start a build from mongosh, then Stop it from Burrowly's "Being built".                                                 | It asks first, saying it was started elsewhere; the build is aborted.                                 |
| I4  | Build each kind: text with weights, 2dsphere, hashed, wildcard with a projection, a TTL, a partial filter, a collation. | Each is listed with its properties; a refused option shows the server's reason.                       |
| I5  | On a time-series collection, build an index on its meta field; try a unique one.                                        | The first is built; the server's refusal of the second is shown.                                      |
| I6  | On a sharded collection, build a unique index without the shard key as its prefix.                                      | The server's refusal is shown.                                                                        |
| I7  | Add a TTL to a plain date index on MongoDB 5.0, then on 5.1 or later.                                                   | 5.0 refuses it with the server's reason; 5.1 adds it.                                                 |
| I8  | Turn on read-only.                                                                                                      | New index and every action are off, saying why.                                                       |

## Server status, operations, users and roles

| #   | Step                                                                                            | Expected                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| S1  | Open Server status on a replica set under load; leave it polling every 2 s for ten minutes.     | Rates per second move; the replica set card names this member and the primary. The window stays responsive. |
| S2  | Minimise the window for a minute, then bring it back.                                           | No polls while hidden; the first one after shows rates again after the next refresh.                        |
| S3  | Open it on mongos.                                                                              | The note says it is the router's own status.                                                                |
| S4  | In Operations, find a slow query by namespace and minimum time; show its values; kill it.       | It asks first; the query ends with "operation was interrupted" in its client; the list no longer shows it.  |
| S5  | Kill another user's operation, and a server task (`none`, no client).                           | The confirmation says whose it is, or that it is the server's own.                                          |
| S6  | Sign in as a user with only `readWrite` on one database; open Operations and Users and roles.   | "Only yours are listed"; users: the databases that could not be read are named.                             |
| S7  | While another client runs `db.changeUserPassword(...)` in a loop, refresh Operations every 2 s. | Its command is shown as "may hold a password", never its text.                                              |
| S8  | Through mongos, list operations.                                                                | Shards' operations show with their shard; Kill works with the `shard:opid` id.                              |
| S9  | Open Users and roles from a database's menu; select a user with roles inherited three deep.     | Inherited roles and every privilege are listed; no password, hash or custom data anywhere.                  |
| S10 | Search the app's log after S1 to S9.                                                            | No namespace, command, user name or value: only operation names, codes and counts.                          |

## Schema analysis

| #   | Step                                                                                    | Expected                                                                                                 |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A1  | Analyse 10,000 documents of a large, varied collection.                                 | Done within seconds; presence, types, top values, ranges and lengths shown; the window stays responsive. |
| A2  | Analyse a collection whose documents hold hundreds of fields with long, unique strings. | It finishes; it may say value counting stopped for memory, and types are still counted.                  |
| A3  | Run a query with a filter, then analyse with "Only what the query's filter matches".    | Only matching documents are described.                                                                   |
| A4  | Press Stop while a 10,000-document analysis of a large collection runs.                 | It stops; no result is shown; the server's operation is gone.                                            |

## GridFS

| #   | Step                                                                                          | Expected                                                                                              |
| --- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| G1  | Upload a 2 GB file, then Save it elsewhere; compare the two (`shasum`, `certutil -hashfile`). | Identical. Progress moves during both; memory stays flat.                                             |
| G2  | Press Stop during the upload, and during the save.                                            | The bucket holds no chunks of the stopped upload; no `.partial` file is left.                         |
| G3  | Turn on read-only during a long upload.                                                       | It stops at its next batch; no chunks are left.                                                       |
| G4  | Preview a PNG, a JPEG, a WebP, a text file with accents, an SVG and a PDF.                    | The images show; the text shows; the SVG shows as text, never drawn; the PDF says it cannot be shown. |
| G5  | Save a file whose stored name holds a folder (`a/b/c.txt`) or characters Windows refuses.     | The Save dialog offers only its last part, made safe.                                                 |
| G6  | Select three files and delete them.                                                           | It asks for the bucket's name typed; their documents and chunks are gone.                             |
| G7  | Open a bucket written by mongofiles or another driver.                                        | Its files list, preview and save byte for byte.                                                       |
| G8  | Search the app's log after G1 to G7.                                                          | No file name, path or content.                                                                        |
