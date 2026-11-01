# Manual tests: aggregation

CI runs a standalone `mongod` 8.2 and a replica set. It covers previews, runs, paging and
counts, refusing stages that write in previews and runs, `$out` and `$merge` with
confirmation, Stop and time limits, read-only connections sending nothing, export to code
(Node.js run against the app's driver, every language checked against goldens), and pipeline
history. What CI cannot reach is below: compiling the Python, Java and C# output against real
drivers, sharded clusters, Atlas-only stages, and older servers. Run these before a release
that changes `packages/core/src/aggregate`, `main/aggregate`, the pipeline write path in
`main/edit`, or the aggregation UI, and record the result (date, platform, build, server and
driver versions) in the release notes.

Use a packaged build (`pnpm package:dir`) where possible, since that is what users run.

## Exported code

Build this pipeline in raw mode on any collection (it holds every type the generators write;
the second stage is off), then export it in each language. Save each file into its own empty
folder.

```js
[
  {
    $match: {
      i: 1,
      l: NumberLong('9007199254740993'),
      d: Double(1),
      z: -0.0,
      nan: NaN,
      dec: NumberDecimal('1.10'),
      at: ISODate('2024-05-01T10:30:00.123Z'),
      old: new Date(-62167219200000),
      id: ObjectId('64b7f0f0f0f0f0f0f0f0f0f0'),
      uuid: UUID('0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a'),
      bin: BinData(128, 'AQL/'),
      re: { $regularExpression: { pattern: '^a/b', options: 'imsux' } },
      ts: Timestamp(4294967295, 1),
      min: MinKey(),
      max: MaxKey(),
      'b c': [1, { y: [] }],
    },
  },
  // { $limit: 5 },
  {
    $addFields: {
      f: { $function: { body: Code('function (a) { return a; }'), args: ['$i'], lang: 'js' } },
    },
  },
];
```

Set `MONGODB_URI` to the server. Each program should run and print nothing (no document
matches) without an error. Then export `[ { $limit: 2 } ]` and check it prints two documents.

| #   | Language | Set up and run                                                                                                               | Expected                                                            |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| C1  | Node.js  | `npm init -y && npm install mongodb`, then `node pipeline.mjs`                                                               | Runs; the comment names stage 2 as left out.                        |
| C2  | Python   | `python3 -m venv .venv && .venv/bin/pip install pymongo`, then `.venv/bin/python pipeline.py`                                | Runs. `DatetimeMS` is used for the year-0 date.                     |
| C3  | Java     | A Maven or Gradle project with `org.mongodb:mongodb-driver-sync` (5.x); put `Pipeline.java` in `src/main/java` and run it.   | Compiles without warnings about the generated code, and runs.       |
| C4  | C#       | `dotnet new console`, `dotnet add package MongoDB.Driver` (3.x), replace `Program.cs` with `Pipeline.cs`, then `dotnet run`. | Compiles and runs.                                                  |
| C5  | Any      | Export a pipeline holding `{ $symbol: "s" }`.                                                                                | Copy and Save are off, with "This pipeline holds a Symbol, …".      |
| C6  | Any      | Copy, paste into an editor; Save… and cancel the dialog.                                                                     | The pasted code is what the dialog shows; cancelling saves nothing. |

## Sharded cluster

`mlaunch init --sharded 2 --replicaset --nodes 1` (from `mtools`), or an Atlas M30. Shard
`shop.orders` on `{ region: 1 }` with a few hundred documents.

| #   | Step                                                                                                                                               | Expected                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| S1  | Builder: `$match`, `$group` by `region`, `$sort`. Watch each stage's preview; Run.                                                                 | Previews and the run match mongosh's output; paging and the count work.                                |
| S2  | Add `$merge: { into: "totals", on: "_id" }` (an unsharded target); Run and confirm.                                                                | The dialog names `totals`; "Done. totals now holds N documents."                                       |
| S3  | `$merge` into a sharded collection on its shard key.                                                                                               | Runs, or shows the server's explanation (for example a missing unique index).                          |
| S4  | A slow `$merge` (add `{ $match: { $expr: { $function: { body: "function(){ sleep(50); return true; }", args: [], lang: "js" } } } }` first); Stop. | "Stopped. Documents written to … before then stay there"; `db.currentOp()` shows nothing on any shard. |
| S5  | `$out` into a new collection.                                                                                                                      | Done, or the server's explanation on versions that refuse `$out` from a sharded input.                 |

## Atlas-only stages

An Atlas cluster (M0 is enough for `$search`) with a search index `default` on a collection.

| #   | Step                                                           | Expected                                                                      |
| --- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A1  | First stage `$search: { text: { query: "a", path: "name" } }`. | The preview shows matches; the "first 1,000 documents" switch keeps it first. |
| A2  | `$vectorSearch` with a vector index, `limit: 5`.               | Five documents, or the server's explanation if the index does not exist.      |
| A3  | `$searchMeta` on a local `mongod`.                             | The server's explanation that it needs Atlas Search; nothing else breaks.     |

## Older servers

A MongoDB 4.4 server (`docker run -p 27044:27017 mongo:4.4`).

| #   | Step                                                           | Expected                                                                |
| --- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| O1  | `$setWindowFields` (5.0+).                                     | The server's explanation that the stage is unknown, on that stage only. |
| O2  | `$merge` into another database; `$out` replacing a collection. | Both work, with the confirmation; the replace needs the name typed.     |

## Everyday checks on each platform

On macOS, Windows and Linux, against any writable server.

| #   | Step                                                                       | Expected                                                                   |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| E1  | Alt+Up/Down on a stage's controls; Ctrl/⌘+Enter in a stage editor.         | The stage moves; the whole pipeline runs.                                  |
| E2  | Export to code → Copy, then paste into another app.                        | The code arrives as shown (the clipboard is written by main).              |
| E3  | Save… for Java.                                                            | The dialog suggests `Pipeline.java`; no `.partial` file is left beside it. |
| E4  | Run a pipeline, then turn off "Remember query history" for the connection. | Its pipeline history is empty; saved pipelines stay.                       |
| E5  | Turn on Read-only, then Run a pipeline ending in `$out`.                   | "This connection is read-only…"; nothing reaches the server.               |
