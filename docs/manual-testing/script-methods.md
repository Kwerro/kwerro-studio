# Manual tests: script methods

CI runs a standalone `mongod` 8.2 and a single-node replica set. It covers every read method
and option of Script mode, chain endings, explain at each verbosity, information methods
(users and roles without credentials), the `runCommand` allowlist, cancelling and time
limits, change streams (events, options, Stop, limits, endings, the standalone refusal), and,
with command monitoring, that only reads reach the server. What CI cannot reach is below:
sharded clusters, Atlas Search, older servers, servers with users that have narrow roles,
long-running streams, and each platform's editor. Run these before a release that changes
`packages/core/src/query/script*.ts`, `packages/core/src/query/completion.ts`,
`packages/core/src/query/explain.ts`, `apps/desktop/src/main/script`, or the Script-mode UI,
and record the result (date, platform, build, server version and topology) in the release
notes.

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
