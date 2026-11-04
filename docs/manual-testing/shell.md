# Manual tests: the Shell

CI runs a standalone `mongod` 8.2 and a single-node replica set, with the real QuickJS engine
in a worker thread. It covers:

- variables across inputs, top-level `await`, printed output and its limits, and every BSON
  type kept exactly
- every read and write with command monitoring, read-only refusals with nothing sent, the
  command table field by field, and confirmations (nothing destructive sent without one)
- Stop on busy code and on server operations (`killOp`, cursors closed, an index build held by
  a failpoint), the time limit, the memory cap and a crashed host
- change streams, sessions and transactions, bulk builders, explain, `rs` reads and help
- completion, syntax marks, history, Clear and Restart, in the packaged-like build
- user and role commands, `passwordPrompt()` in its real window, sign-in with the password,
  and a search of logs, host messages, events, history and the data directory for it

What CI cannot reach is below: sharded clusters, Atlas, users with narrow roles, very large
outputs, long runs, and each platform's process sandbox. Run these before a release that
changes `apps/desktop/src/shell-host`, `apps/desktop/src/main/shell`, `packages/shell`,
`packages/shared/src/shell` or the Shell UI, and record the result (date, platform, build,
server version and topology) in the release notes.

Use a packaged build (`pnpm package:dir`); `node scripts/check-packaged-native.mjs
apps/desktop/release/<version>/<platform>` must print "shell engine evaluated 1 + 1 = 2".

## Every platform (macOS, Windows, Linux)

| #   | Step                                                                                   | Expected                                                                                            |
| --- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| P1  | Open a shell from a database's context menu; run `1 + 1`, then `let a = 1`, then `a`.  | `2` (Int32), then `1`: variables are kept.                                                          |
| P2  | Run `typeof require`, `typeof process`, `typeof fetch`, `typeof setTimeout`.           | `undefined` each time: no Node.js, network or timers.                                               |
| P3  | Run `while (true) {}` and press Stop.                                                  | "Stopped." within a second; `a` is still `1`.                                                       |
| P4  | Run `const big = []; while (true) big.push("x".repeat(1e6))`.                          | Stops with the memory message; the shell starts again, variables gone; the app stays responsive.    |
| P5  | Open 8 shells, then try a 9th.                                                         | The 9th is refused, saying at most 8 can be open. Task manager shows one utility process per shell. |
| P6  | Kill one shell's utility process from the OS (Activity Monitor, Task Manager, `kill`). | That tab says the shell stopped working, with Restart; the others keep working.                     |
| P7  | Disconnect the connection.                                                             | Its shells say they were closed; Restart works after reconnecting.                                  |
| P8  | Type `db.` and pick a collection; type `db.c.find().`; type `let x = ;` and pause.     | Collections then methods; only cursor methods; `let x = ;` underlined, with the error on hover.     |
| P9  | Run `for (let i = 0; i < 20000; i++) print(i)`.                                        | The output keeps the last 10,000 lines and says how many were dropped; the UI stays responsive.     |
| P10 | Turn off "Remember query history" for the connection, run an input, restart the app.   | The input is not in the history picker.                                                             |

## Users and passwords

CI proves these on all three platforms' runners, but not how the prompt window looks and
behaves on each desktop. Run them on a server with authentication on, as a user with
`userAdmin` on the database.

| #   | Step                                                                                                            | Expected                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| U1  | `db.createUser({ user: "bob", pwd: passwordPrompt(), roles: ["read"] })`, and type a password.                  | A window above the main one, focused, titled with the connection; `{ ok: 1 }`; `bob` can sign in. |
| U2  | Run `passwordPrompt()`, then press Stop in the main window.                                                     | The window closes; "Stopped."                                                                     |
| U3  | Run `passwordPrompt()`, then Escape; again, then close the window with the OS's control.                        | "Stopped." each time.                                                                             |
| U4  | Open a prompt, then switch windows, move the main window and minimise it.                                       | The prompt stays reachable, and stays above the main window where the OS allows it.               |
| U5  | Open a prompt, then reload the main window (development build).                                                 | The prompt closes.                                                                                |
| U6  | Answer a prompt, then search the data directory and the app's log for the password.                             | Not found.                                                                                        |
| U7  | `db.dropUser("bob")`.                                                                                           | Asks for the name; drops after it is typed.                                                       |
| U8  | Sign in as a user with no `userAdmin` and run `db.createUser({ user: "x", pwd: passwordPrompt(), roles: [] })`. | The server's refusal, shown without the password.                                                 |
| U9  | On a read-only connection, run `passwordPrompt()`.                                                              | Refused at once, with no window.                                                                  |

## Sharded cluster

A cluster with two shards and a collection `orders` sharded on `{ region: 1 }`.

| #   | Step                                                                       | Expected                                                                                     |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| S1  | `sh.status()`                                                              | The shards, the balancer's mode, and the sharded databases and collections.                  |
| S2  | `sh.getBalancerState()`, `sh.isBalancerRunning()`, `sh.listShards()`       | `true`/`false` and the shards.                                                               |
| S3  | `sh.shardCollection("app.x", { _id: 1 })`                                  | Refused: it changes the deployment. Nothing is sent (check the server log).                  |
| S4  | `db.orders.getShardDistribution()`, `db.orders.find().explain()`           | Per-shard sizes; the plan view shows the shards' plans.                                      |
| S5  | `db.orders.watch().next()`, then insert into `orders` from another client. | The event is returned; Stop during the wait ends it.                                         |
| S6  | A `withTransaction` writing to `orders` on two shards.                     | Both writes land together; throwing inside leaves none.                                      |
| S7  | `db.orders.find({ $where: "sleep(100) \|\| true" }).toArray()`, then Stop. | "Stopped."; `db.currentOp()` on `mongos` and each shard shows no operation with the comment. |

## Atlas

An Atlas cluster with a database user whose role is `readWrite` on one database only.

| #   | Step                                                                 | Expected                                                                                    |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A1  | `show dbs`, `db.getCollectionNames()`                                | Only what the user may see.                                                                 |
| A2  | `db.getSiblingDB("admin").runCommand({ serverStatus: 1 })`           | The server's refusal, shown with its code name; not logged.                                 |
| A3  | A long read, then Stop.                                              | Stopped; the user's own operation is killed (users may kill their own), no privilege error. |
| A4  | `db.movies.getSearchIndexes()`, `db.movies.createSearchIndex({ … })` | The indexes; the create asks nothing and runs, as a non-destructive write.                  |
| A5  | `rs.status()`                                                        | The server's refusal for a user without `replSetGetStatus`, shown, not logged.              |

## Large outputs and long runs

| #   | Step                                                                                    | Expected                                                                           |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| L1  | `db.big.find().toArray()` on a collection of 1 GB.                                      | Stops with a clear message (too large to show, or memory); the shell stays usable. |
| L2  | `db.big.find()` then `it` many times.                                                   | 20 documents each time, quickly; memory of the app stays flat.                     |
| L3  | Leave `db.c.watch().next()` waiting for 10 minutes.                                     | Stopped at the time limit, with its message; the stream is closed on the server.   |
| L4  | Leave a session with an open transaction for over a minute, then `commitTransaction()`. | The server's own refusal (the transaction expired), shown.                         |
