# Analysis and ops (Milestone 9): research

Status: **plan approved 2026-11-08**. This note records what the plan rests on: what servers
write, measured where it could be, and what each decision costs. Sections are filled as the
slices that need them are built.

Date: 2026-11-08. MongoDB 7.0.30 and 8.2.6 (standalone), and an 8.2.6 sharded cluster of two
one-node shards; `mongodb` driver 7.8, Electron 45.

## How this was checked

- **Explain output** was recorded from real servers, not copied from documentation: a probe
  inserted 20,000 documents with three indexes, then explained finds, pipelines, counts and
  distincts at each verbosity. The output, with host names, server parameters and the command
  taken out, is in `packages/core/src/query/explain-fixtures/` and drives the unit tests.
- **Sharded output** came from a cluster started by hand from the official 8.2.6 archive
  (checked against its published SHA-256), because `mongodb-memory-server` cannot run `mongos`.
  The archive was used for probing only and is not part of the repository or the app.
- **Public documentation** for the rest:
  [explain results](https://www.mongodb.com/docs/manual/reference/explain-results/),
  [`$currentOp`](https://www.mongodb.com/docs/manual/reference/command/currentop/),
  [`collMod`](https://www.mongodb.com/docs/manual/reference/command/collmod/) and
  [TTL indexes](https://www.mongodb.com/docs/manual/core/index-ttl/). No code from Compass,
  mongosh or other tools was read or used.

## 1. Explain plans

### 1.1 The shapes servers write

| Case                                   | 7.0.30                             | 8.2.6                                    |
| -------------------------------------- | ---------------------------------- | ---------------------------------------- |
| `find`, `count`, `distinct`            | classic                            | classic                                  |
| `$match` + `$group`                    | classic: `$cursor`, then `$group`  | slot-based (`explainVersion` "2"), whole |
| `$match` + `$lookup`                   | classic: `$cursor`, then `$lookup` | slot-based: `EQ_LOOKUP` in the plan      |
| `$sort`, `$skip`, `$limit`, `$project` | pushed into the plan               | pushed into the plan (`SORT`, `SKIP`, …) |
| `$unwind`, `$facet`                    | classic stages after `$cursor`     | classic stages after `$cursor`           |

- **Classic plans:** `executionStats.executionStages` mirrors `queryPlanner.winningPlan`, with
  numbers on every stage. `executionTimeMillisEstimate` includes the stages below.
- **Slot-based plans:** `winningPlan.queryPlan` is readable (`GROUP`, `EQ_LOOKUP`, `IXSCAN`)
  but has no numbers. `executionStats.executionStages` is the engine's own tree (`project`,
  `group`, `nlj`, `ixseek`, `seek`), often ten times larger.
  - **The documentation does not say how they relate. The probe showed both carry
    `planNodeId`.** So each readable node takes:
    - rows returned and time from the topmost engine stage with its id;
    - keys read, summed from every engine stage with its id;
    - documents read, summed from the `numReads` of its `seek` and `scan` stages.

    On the `$lookup` probe this gives 200 + 200 documents, matching the server's
    `totalDocsExamined` of 400.

  - A readable node no engine stage names (here `PROJECTION_COVERED`) keeps no numbers.
  - `group` stages report `usedDisk` and `spills`.
  - `EQ_LOOKUP` reports its `strategy`. `IndexedLoopJoin` uses an index; `NestedLoopJoin` and
    `HashJoin` read the other collection whole.
- **Classic pipelines:**
  - `$group` reports `usedDisk`, `spills` and memory.
  - `$lookup` reports `indexesUsed`, `collectionScans` and the keys and documents read.
- **`allPlansExecution`:** `executionStats.allPlansExecution` lists every plan tried, the winner
  included, each with its trial numbers, a `score` and a full stage tree. The winner has the
  best score; the order is not documented, so the score decides.
- **Sharded finds:** `winningPlan` is `SHARD_MERGE`, `SHARD_MERGE_SORT` or `SINGLE_SHARD`, with
  `shards: [{ shardName, winningPlan, rejectedPlans }]`. `executionStages.shards` has each
  shard's `executionStages`, matched by `shardName`.
  - Each shard can use either engine, so a shard is read like a whole plan.
  - The namespace is on the shards, not on the router's `queryPlanner`.
- **Sharded pipelines:** there is no top-level plan. The output has:
  - `shards: { <name>: <that shard's explain> }`;
  - `splitPipeline: { shardsPart, mergerPart }`;
  - `mergeType` (`router`, `specificShard`, …) and `mergeShardId`.

  The merging part has no numbers, and starts with an internal `$mergeCursors`.

### 1.2 What the viewer marks

| Mark                            | Rule                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collection scan                 | `COLLSCAN`; a `$lookup` with `collectionScans` above 0; an `EQ_LOOKUP` by `NestedLoopJoin` or `HashJoin`.                                                                                                                                                                                               |
| Many read per document returned | Per query plan (each shard's on its own): more than 1,000 keys or documents read, and more than 10 per document returned. "Returned" is counted below any `GROUP`, `COUNT`, `COUNT_SCAN` or `DISTINCT_SCAN`, which return fewer than they read by design. The mark goes on the node that read the most. |
| Sort in memory                  | `SORT` in the plan, or a `$sort` stage.                                                                                                                                                                                                                                                                 |
| Spilled to disk                 | `usedDisk`, or `spills` above 0.                                                                                                                                                                                                                                                                        |
| Hot stage                       | Its own time (its estimate less its inputs') is at least 5 ms and at least 25% of the whole. Shards run side by side, so neither shards nor merges get their own time.                                                                                                                                  |

These thresholds are Burrowly's, chosen so that a well-indexed query on the probe's data has
no marks, and a scan or a sort on an unindexed field has them.

### 1.3 Drawing without a library

Plans are trees, never general graphs, so a top-down tidy layout is enough:

- each subtree is as wide as its inputs side by side;
- a parent is centred above its inputs;
- more than 12 inputs fold into one "more" box that can be expanded.

It is about 100 lines in `packages/core/src/query/explain-layout.ts`, tested without a
browser, and drawn as SVG. The candidates considered and not needed:

- `d3-hierarchy` (ISC), the same layout, as a package;
- `dagre` (MIT), unmaintained;
- `elkjs` (EPL-2.0), not on the license allowlist.

A plan is cut at 2,000 nodes (an `$or` with very many branches) and says so.

## Appendix: reproducing the explain fixtures

1. Start a server with `mongodb-memory-server` for each version (7.0.30, 8.2.6).
2. Insert 20,000 documents `{ _id: i, a: i % 100, b: i % 7, c: "s" + (i % 50), tags: [i % 3, i % 5], cust: i % 300 }`, and 300 into `custs`.
3. Create the indexes `{ a: 1 }`, `{ b: 1 }` and `{ a: 1, b: 1 }`.
4. Explain at each verbosity:
   - `find({ c: "s3" })`
   - `find({ a: { $gt: 50 } }).sort({ b: 1 }).limit(10)`
   - `find({ a: 5, b: 3 })`
   - `find({ $or: [{ a: 5 }, { b: 3 }] })`
   - the pipelines in the table above
   - `count` and `distinct` through the `explain` command
5. For the sharded cluster:
   - start one config server and two shards, each a one-node replica set, and a `mongos`, from
     the official archive;
   - shard `probe.orders` on `{ _id: "hashed" }`;
   - repeat the same statements.
6. Before saving, remove `serverInfo`, `serverParameters`, `command`, `$clusterTime`,
   `operationTime`, `queryShapeHash`, `host` and `connectionString`, so no machine names are
   kept.
