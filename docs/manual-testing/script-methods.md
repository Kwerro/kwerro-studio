# Manual tests: script methods

CI runs a standalone `mongod` 8.2 and a single-node replica set. It covers every read method
and option of Script mode, chain endings, explain at each verbosity, information methods
(users and roles without credentials), the `runCommand` allowlist, cancelling and time
limits, change streams (events, options, Stop, limits, endings, the standalone refusal), and,
with command monitoring, that only reads reach the server. For writes it covers every write
method with its preview (no write sent), read-only refusals, single-use previews, name
confirmations, options, partial results, Stop and time limits (an index build held by a
failpoint, a query stopped by `killOp`), and `db.aggregate` writes. What CI cannot reach is
below: sharded clusters, Atlas Search, older servers, servers with users that have narrow
roles, long-running streams and writes, and each platform's editor. Run these before a release
that changes `packages/core/src/query/script*.ts`, `packages/core/src/query/completion.ts`,
`packages/core/src/query/explain.ts`, `apps/desktop/src/main/script`,
`apps/desktop/src/main/edit/script-writes.ts`, or the Script-mode UI, and record the result
(date, platform, build, server version and topology) in the release notes.

Use a packaged build (`pnpm package:dir`) where possible, since that is what users run.

## Sharded cluster

A cluster with two shards and a collection `orders` sharded on `{ region: 1 }`, with data on
both shards.

| #   | Step                                                                              | Expected                                                                                       |
| --- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| S1  | `db.orders.getShardDistribution()`                                                | One document per shard with its data size and document count.                                  |
| S2  | `db.orders.stats()`                                                               | One document per shard; no `indexDetails`. `db.orders.stats({ indexDetails: true })` has them. |
| S3  | `db.orders.find({ region: "eu" }).explain("executionStats")`                      | The plan view shows a stage tree per shard, or the merged plan, with totals.                   |
| S4  | `db.orders.aggregate([{ $group: { _id: "$region", n: { $sum: 1 } } }]).explain()` | The plan view shows the shards' part and the merge; Raw shows the full output.                 |
| S5  | `db.orders.watch()`, then insert into `orders` from mongosh.                      | The event appears within about a second.                                                       |
| S6  | `db.adminCommand("hostInfo")`, `db.serverStatus()`                                | Shown in the document view (answered by `mongos`).                                             |

## Atlas Search

An Atlas cluster (or a local Atlas deployment) with a search index `default` on `movies`.

| #   | Step                                       | Expected                                                  |
| --- | ------------------------------------------ | --------------------------------------------------------- |
| A1  | `db.movies.getSearchIndexes()`             | The index, with its status and definition.                |
| A2  | `db.movies.getSearchIndexes("default")`    | Only that index.                                          |
| A3  | The same on a server without Atlas Search. | The server's explanation, shortened; nothing else breaks. |

## Other servers and users with narrow roles

| #   | Step                                                                               | Expected                                                                                 |
| --- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| O1  | On a 6.0 or 7.0 server: `db.users.find({}).explain("allPlansExecution")`.          | The plan view shows the winning plan and the rejected plans.                             |
| O2  | On a server using the slot-based engine (a `$group` pipeline on 7.0+), explain it. | The plan view shows the tree and totals; per-stage counts may be missing, as documented. |
| O3  | As a user with only `read` on one database: `db.currentOp()`, `db.getUsers()`.     | The server's explanation (not authorized), shortened; nothing is logged.                 |
| O4  | As that user: `db.getCollectionNames()`, `db.users.getIndexes()`.                  | Work for what the user may read.                                                         |
| O5  | `db.getUsers({ showCredentials: true })`.                                          | Refused as a syntax error: `showCredentials` is not an option.                           |
| O6  | As an admin: `db.getUser("<a SCRAM user>")`.                                       | The user and roles; no `credentials`, no stored keys or salts.                           |

## Change streams over time

On a replica set.

| #   | Step                                                                       | Expected                                                                              |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| W1  | Run `db.people.watch()` and insert 5,000 documents in a loop from mongosh. | The list keeps the newest 1,000; "dropped" counts the rest; the app stays responsive. |
| W2  | Insert one document larger than 1 MB.                                      | The event arrives shortened, with a note that only what changed and where is shown.   |
| W3  | Run four streams on one connection, then a fifth.                          | The fifth fails, saying at most four can be open.                                     |
| W4  | Leave a stream open for an hour (or longer, with the Mac awake).           | It ends with "time limit"; Restart opens it again.                                    |
| W5  | Stop the replica set's primary while a stream is live.                     | It recovers after the election, or ends with the server's explanation; nothing hangs. |
| W6  | Disconnect the connection while a stream is live.                          | The status says the connection closed.                                                |
| W7  | Start a stream, then reload the window (Ctrl/⌘+R in a development build).  | After the reload, `db.currentOp()` shows no change stream cursor left from it.        |

## Everyday checks on each platform

| #   | Step                                                                                          | Expected                                                                                      |
| --- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| E1  | Type `db.` and pick `getUser` from the list.                                                  | `db.getUser("")` with the cursor in the quotes; the list showed its signature.                |
| E2  | Type `db.users.find().readPref(`.                                                             | The argument hint `readPref(mode, tagSets?)` appears; Ctrl+Space offers the five modes.       |
| E3  | Hover `maxTimeMS` in `db.users.find({}, {}, { maxTimeMS: 5 })`, and `$in` in a Fields filter. | Help for the option (a whole number) and the operator.                                        |
| E4  | `db.users.count({})`.                                                                         | `count` is struck through with an explanation on hover; it runs, with a notice.               |
| E5  | `db.users.find({}).batchSize(10)`.                                                            | `batchSize` is faded, explained on hover; the find runs and pages.                            |
| E6  | `db.users.find({}).hint({ _id: 1 }).limit(5)`, then sort by a header, then Export.            | Pages use the hint and limit; the export holds the same documents.                            |
| E7  | `db.runCommand({ dropDatabase: 1 })` on a writable connection.                                | Refused before anything is sent, with the list of allowed commands; the database is intact.   |
| E8  | `db.users.aggregate([{ $out: "copy" }])` on a read-only connection.                           | The write dialog refuses with READ_ONLY; nothing is written.                                  |
| E9  | A slow `db.users.find({ $where: "sleep(100) \|\| true" }).itcount()`, then Stop.              | The result stops; `db.currentOp()` shows the operation gone.                                  |
| E10 | Check the log file after these steps.                                                         | Only operation names, codes and counts; no statement text, values, events or server messages. |

## Writes

Use a scratch database. On a sharded cluster, run W5 and W6 there too.

| #   | Step                                                                                                    | Expected                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| X1  | `db.scratch.insertMany([{ _id: 1 }, { _id: 2 }])`, Cancel; run again, confirm.                          | Cancel inserts nothing; the run shows "Inserted 2" with both ids.                                                            |
| X2  | `db.scratch.insertMany([{ _id: 3 }, { _id: 1 }, { _id: 4 }])`, then again with `{ ordered: false }`.    | "Inserted 1 of 3 … stopped at an error"; then "Inserted 1 of 3; 2 could not be inserted" (3 and 1 exist by then; 4 goes in). |
| X3  | `db.scratch.updateMany({}, { $set: { all: true } })`.                                                   | Run is off until `scratch` is typed; then matched and changed are counted.                                                   |
| X4  | `db.scratch.findOneAndUpdate({ _id: 1 }, { $inc: { n: 1 } }, { returnDocument: "after" })`.             | The summary shows the document after the change, with its types.                                                             |
| X5  | On a large collection, `db.big.updateMany({}, { $set: { x: 1 } })`, type the name, then Stop.           | "Stopped. What it did before then stays done"; `db.currentOp()` shows nothing left.                                          |
| X6  | On a large collection, `db.big.createIndex({ x: 1 })`, then Stop while it builds.                       | Stopped; `getIndexes()` has no `x_1`.                                                                                        |
| X7  | `db.scratch.dropIndex("nope")`; `db.scratch.dropIndexes()` on a collection with indexes.                | The first is refused at once; the second lists every index but `_id` before running.                                         |
| X8  | `db.scratch.renameCollection("existing", true)` where `existing` holds documents.                       | The preview says `existing` is dropped first and asks for its name.                                                          |
| X9  | `db.setProfilingLevel(1, 50)`, then `db.setProfilingLevel(0)`.                                          | The preview shows the level now and the new one; the summary says what it was.                                               |
| X10 | Start a slow query in mongosh; `db.killOp(<its opid>)`.                                                 | The preview names the operation (`query on …`); mongosh's query fails as interrupted.                                        |
| X11 | `db.scratch.drop()` and `db.dropDatabase()`.                                                            | Each needs its name typed; a wrong name keeps Run off.                                                                       |
| X12 | Turn on Read-only, run `db.scratch.deleteMany({})`.                                                     | The dialog says the connection is read-only; nothing is deleted.                                                             |
| X13 | On Atlas: `db.movies.createSearchIndex("s1", { mappings: { dynamic: true } })`, then `dropSearchIndex`. | Created and dropped; the dialog notes Atlas builds them in the background.                                                   |
| X14 | Check the log file after these steps.                                                                   | Operation names, codes and counts only; no statements, values, names or operations described by killOp.                      |
