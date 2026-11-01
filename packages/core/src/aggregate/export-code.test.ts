// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { CodeLanguage } from '@burrowly/shared';
import type { BsonValue } from '../ejson/value';
import { parseQueryValue } from '../query/parse';
import { pipelineCode, valueCode, type PipelineCodeInput } from './export-code';
import { parsePipeline } from './pipeline';

function value(text: string): BsonValue {
  const parsed = parseQueryValue(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

function input(text: string): PipelineCodeInput {
  const parsed = parsePipeline(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return { database: 'shop', collection: 'orders', stages: parsed.value.stages };
}

function code(language: CodeLanguage, text: string): string {
  const result = pipelineCode(language, input(text));
  if (!result.ok) throw new Error(result.unsupported);
  return result.code;
}

describe('valueCode', () => {
  // [query text, Node.js, Python, Java, C#]
  it.each<[string, string, string, string, string]>([
    ['"a\\"b\\n"', '"a\\"b\\n"', '"a\\"b\\n"', '"a\\"b\\n"', '"a\\"b\\n"'],
    ['true', 'true', 'True', 'true', 'true'],
    ['null', 'null', 'None', 'null', 'BsonNull.Value'],
    [
      'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
      'new ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
      'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
      'new ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
      'new ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
    ],
    ['-2147483648', '-2147483648', '-2147483648', '-2147483648', '-2147483648'],
    [
      'NumberLong("-9223372036854775808")',
      'Long.fromString("-9223372036854775808")',
      'Int64(-9223372036854775808)',
      '-9223372036854775808L',
      'new BsonInt64(-9223372036854775808)',
    ],
    ['NumberLong(5)', 'Long.fromString("5")', 'Int64(5)', '5L', 'new BsonInt64(5)'],
    ['Double(1)', 'new Double(1)', '1.0', '1.0', '1.0'],
    ['-0.0', 'new Double(-0)', '-0.0', '-0.0', '-0.0'],
    ['1e21', 'new Double(1e+21)', '1e+21', '1e+21', '1e+21'],
    ['1.5', '1.5', '1.5', '1.5', '1.5'],
    ['0.1', '0.1', '0.1', '0.1', '0.1'],
    ['NaN', 'NaN', 'float("nan")', 'Double.NaN', 'double.NaN'],
    [
      '-Infinity',
      '-Infinity',
      'float("-inf")',
      'Double.NEGATIVE_INFINITY',
      'double.NegativeInfinity',
    ],
    [
      'NumberDecimal("1.10")',
      'Decimal128.fromString("1.10")',
      'Decimal128("1.10")',
      'Decimal128.parse("1.10")',
      'Decimal128.Parse("1.10")',
    ],
    [
      'ISODate("2024-05-01T10:30:00.123Z")',
      'new Date("2024-05-01T10:30:00.123Z")',
      'datetime(2024, 5, 1, 10, 30, 0, 123000, tzinfo=timezone.utc)',
      'new Date(1714559400123L)',
      'new BsonDateTime(1714559400123)',
    ],
    [
      'ISODate("2024-05-01T00:00:00Z")',
      'new Date("2024-05-01T00:00:00.000Z")',
      'datetime(2024, 5, 1, 0, 0, 0, tzinfo=timezone.utc)',
      'new Date(1714521600000L)',
      'new BsonDateTime(1714521600000)',
    ],
    // Year 0 is outside Python's datetime.
    [
      'new Date(-62167219200000)',
      'new Date("0000-01-01T00:00:00.000Z")',
      'DatetimeMS(-62167219200000)',
      'new Date(-62167219200000L)',
      'new BsonDateTime(-62167219200000)',
    ],
    [
      'UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")',
      'new UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")',
      'Binary.from_uuid(UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a"))',
      'new BsonBinary(UUID.fromString("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a"))',
      'new BsonBinaryData(Guid.Parse("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a"), GuidRepresentation.Standard)',
    ],
    [
      'BinData(128, "AQL/")',
      'Binary.createFromBase64("AQL/", 128)',
      'Binary(bytes.fromhex("0102ff"), 128)',
      'new Binary((byte) 128, Base64.getDecoder().decode("AQL/"))',
      'new BsonBinaryData(Convert.FromBase64String("AQL/"), (BsonBinarySubType)128)',
    ],
    // A subtype 4 that is not 16 bytes is written as the bytes it holds.
    [
      'BinData(4, "AQI=")',
      'Binary.createFromBase64("AQI=", 4)',
      'Binary(bytes.fromhex("0102"), 4)',
      'new Binary((byte) 4, Base64.getDecoder().decode("AQI="))',
      'new BsonBinaryData(Convert.FromBase64String("AQI="), (BsonBinarySubType)4)',
    ],
    [
      '{ $regularExpression: { pattern: "^a/b", options: "imsux" } }',
      'new BSONRegExp("^a/b", "imsux")',
      'Regex("^a/b", "imsux")',
      'new BsonRegularExpression("^a/b", "imsux")',
      'new BsonRegularExpression("^a/b", "imsux")',
    ],
    [
      'Timestamp(1700000000, 3)',
      'new Timestamp({ t: 1700000000, i: 3 })',
      'Timestamp(1700000000, 3)',
      'new BsonTimestamp(1700000000, 3)',
      'new BsonTimestamp(1700000000, 3)',
    ],
    // Seconds past 2^31 do not fit Java's or C#'s int.
    [
      'Timestamp(4294967295, 1)',
      'new Timestamp({ t: 4294967295, i: 1 })',
      'Timestamp(4294967295, 1)',
      'new BsonTimestamp(-4294967295L)',
      'new BsonTimestamp(-4294967295)',
    ],
    ['MinKey()', 'new MinKey()', 'MinKey()', 'new MinKey()', 'BsonMinKey.Value'],
    ['MaxKey()', 'new MaxKey()', 'MaxKey()', 'new MaxKey()', 'BsonMaxKey.Value'],
    [
      'Code("function () { return 1; }")',
      'new Code("function () { return 1; }")',
      'Code("function () { return 1; }")',
      'new Code("function () { return 1; }")',
      'new BsonJavaScript("function () { return 1; }")',
    ],
    [
      '{ $code: "f(x)", $scope: { x: 1 } }',
      'new Code("f(x)", { x: 1 })',
      'Code("f(x)", {"x": 1})',
      'new CodeWithScope("f(x)", new Document("x", 1))',
      'new BsonJavaScriptWithScope("f(x)", new BsonDocument("x", 1))',
    ],
    [
      '{ a: 1, "b c": [1, "x"], __proto__: {} }',
      '{ a: 1, "b c": [1, "x"], ["__proto__"]: {} }',
      '{"a": 1, "b c": [1, "x"], "__proto__": {}}',
      'new Document("a", 1)\n    .append("b c", Arrays.asList(1, "x"))\n    .append("__proto__", new Document())',
      'new BsonDocument\n{\n    { "a", 1 },\n    { "b c", new BsonArray { 1, "x" } },\n    { "__proto__", new BsonDocument() },\n}',
    ],
    ['[]', '[]', '[]', 'Arrays.asList()', 'new BsonArray()'],
  ])('%s', (text, nodeCode, pythonCode, javaCode, csharpCode) => {
    const parsed = value(text);
    expect({
      node: valueCode('node', parsed),
      python: valueCode('python', parsed),
      java: valueCode('java', parsed),
      csharp: valueCode('csharp', parsed),
    }).toEqual({ node: nodeCode, python: pythonCode, java: javaCode, csharp: csharpCode });
  });

  it('writes a $function body as the text it is, never run', () => {
    const body = 'function (a) { return a; }';
    expect(
      valueCode('node', value(`{ $function: { body: "${body}", args: ["$a"], lang: "js" } }`)),
    ).toBe(`{ $function: { body: "${body}", args: ["$a"], lang: "js" } }`);
  });

  it('refuses the deprecated types no driver writes', () => {
    for (const text of [
      '{ $symbol: "s" }',
      '{ $dbPointer: { $ref: "c", $id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0") } }',
    ]) {
      for (const language of ['node', 'python', 'java', 'csharp'] as const) {
        expect(valueCode(language, value(text))).toBeUndefined();
      }
    }
  });

  it('refuses in Node.js a date JavaScript cannot hold, which the others write exactly', () => {
    const far = value('{ $date: { $numberLong: "9000000000000000" } }');
    expect(valueCode('node', far)).toBeUndefined();
    expect(valueCode('python', far)).toBe('DatetimeMS(9000000000000000)');
    expect(valueCode('java', far)).toBe('new Date(9000000000000000L)');
    expect(valueCode('csharp', far)).toBe('new BsonDateTime(9000000000000000)');
  });

  it('breaks lines past 80 characters', () => {
    const long = value(`{ first: "${'a'.repeat(40)}", second: "${'b'.repeat(40)}" }`);
    expect(valueCode('node', long)).toBe(
      `{\n  first: "${'a'.repeat(40)}",\n  second: "${'b'.repeat(40)}",\n}`,
    );
    expect(valueCode('java', long)).toBe(
      `new Document("first", "${'a'.repeat(40)}")\n    .append("second", "${'b'.repeat(40)}")`,
    );
  });
});

describe('pipelineCode', () => {
  const PIPELINE = `[
    { $match: { status: "A", qty: { $gt: NumberLong(5) }, at: { $gte: ISODate("2024-05-01T00:00:00Z") } } },
    // { $limit: 5 },
    { $group: { _id: "$status", total: { $sum: Double(1) }, ids: { $push: "$_id" } } },
    { $sort: { total: -1 } },
  ]`;

  it('reports a value the language cannot write', () => {
    expect(pipelineCode('python', input('[{ $match: { s: { $symbol: "s" } } }]'))).toEqual({
      ok: false,
      unsupported: 'symbol',
    });
  });

  it('writes an empty pipeline', () => {
    for (const language of ['node', 'python', 'java', 'csharp'] as const) {
      expect(pipelineCode(language, input('[]')).ok).toBe(true);
    }
    expect(code('csharp', '[]')).toContain('var pipeline = new BsonDocument[] { };');
  });

  it('names stages that are off, never their contents', () => {
    const text = code(
      'node',
      '[\n  // { $match: { secret: 1 } },\n  { $limit: 1 },\n  // { $skip: 2 },\n]',
    );
    expect(text).toContain('// Stages 1, 3 are off in Burrowly, so they are left out.');
    expect(text).not.toContain('secret');
  });

  it('never writes a connection string', () => {
    for (const language of ['node', 'python', 'java', 'csharp'] as const) {
      expect(code(language, PIPELINE)).toContain('MONGODB_URI');
    }
  });

  it('writes Node.js', () => {
    expect(code('node', PIPELINE)).toMatchInlineSnapshot(`
      "// Runs an aggregation pipeline exported from Burrowly on shop.orders.
      // Needs the MongoDB driver (npm install mongodb). Set MONGODB_URI to your connection string.
      import { MongoClient, Long, Double } from "mongodb";

      // Stage 2 is off in Burrowly, so it is left out.
      const pipeline = [
        {
          $match: {
            status: "A",
            qty: { $gt: Long.fromString("5") },
            at: { $gte: new Date("2024-05-01T00:00:00.000Z") },
          },
        },
        {
          $group: {
            _id: "$status",
            total: { $sum: new Double(1) },
            ids: { $push: "$_id" },
          },
        },
        { $sort: { total: -1 } },
      ];

      const client = new MongoClient(process.env.MONGODB_URI ?? "mongodb://localhost:27017");
      try {
        const collection = client.db("shop").collection("orders");
        for await (const document of collection.aggregate(pipeline)) {
          console.log(document);
        }
      } finally {
        await client.close();
      }
      "
    `);
  });

  it('writes Python', () => {
    expect(code('python', PIPELINE)).toMatchInlineSnapshot(`
      "# Runs an aggregation pipeline exported from Burrowly on shop.orders.
      # Needs the MongoDB driver (pip install pymongo). Set MONGODB_URI to your connection string.
      import os
      from datetime import datetime, timezone

      from bson import Int64
      from pymongo import MongoClient

      # Stage 2 is off in Burrowly, so it is left out.
      pipeline = [
          {
              "$match": {
                  "status": "A",
                  "qty": {"$gt": Int64(5)},
                  "at": {"$gte": datetime(2024, 5, 1, 0, 0, 0, tzinfo=timezone.utc)},
              },
          },
          {
              "$group": {
                  "_id": "$status",
                  "total": {"$sum": 1.0},
                  "ids": {"$push": "$_id"},
              },
          },
          {"$sort": {"total": -1}},
      ]

      client = MongoClient(os.environ.get("MONGODB_URI", "mongodb://localhost:27017"))
      try:
          collection = client["shop"]["orders"]
          for document in collection.aggregate(pipeline):
              print(document)
      finally:
          client.close()
      "
    `);
  });

  it('writes Java', () => {
    expect(code('java', PIPELINE)).toMatchInlineSnapshot(`
      "// Runs an aggregation pipeline exported from Burrowly on shop.orders.
      // Needs the MongoDB driver (the org.mongodb:mongodb-driver-sync package). Set MONGODB_URI to your connection string.
      import com.mongodb.client.MongoClient;
      import com.mongodb.client.MongoClients;
      import com.mongodb.client.MongoCollection;
      import java.util.Arrays;
      import java.util.Date;
      import java.util.List;
      import org.bson.Document;

      public class Pipeline {
          public static void main(String[] args) {
              // Stage 2 is off in Burrowly, so it is left out.
              List<Document> pipeline = Arrays.asList(
                  new Document("$match", new Document("status", "A")
                          .append("qty", new Document("$gt", 5L))
                          .append("at", new Document("$gte", new Date(1714521600000L)))),
                  new Document("$group", new Document("_id", "$status")
                          .append("total", new Document("$sum", 1.0))
                          .append("ids", new Document("$push", "$_id"))),
                  new Document("$sort", new Document("total", -1))
              );

              String uri = System.getenv().getOrDefault("MONGODB_URI", "mongodb://localhost:27017");
              try (MongoClient client = MongoClients.create(uri)) {
                  MongoCollection<Document> collection =
                      client.getDatabase("shop").getCollection("orders");
                  for (Document document : collection.aggregate(pipeline)) {
                      System.out.println(document.toJson());
                  }
              }
          }
      }
      "
    `);
  });

  it('writes C#', () => {
    expect(code('csharp', PIPELINE)).toMatchInlineSnapshot(`
      "// Runs an aggregation pipeline exported from Burrowly on shop.orders.
      // Needs the MongoDB driver (dotnet add package MongoDB.Driver). Set MONGODB_URI to your connection string.
      using System;
      using MongoDB.Bson;
      using MongoDB.Driver;

      // Stage 2 is off in Burrowly, so it is left out.
      var pipeline = new BsonDocument[]
      {
          new BsonDocument("$match", new BsonDocument
              {
                  { "status", "A" },
                  { "qty", new BsonDocument("$gt", new BsonInt64(5)) },
                  { "at", new BsonDocument("$gte", new BsonDateTime(1714521600000)) },
              }),
          new BsonDocument("$group", new BsonDocument
              {
                  { "_id", "$status" },
                  { "total", new BsonDocument("$sum", 1.0) },
                  { "ids", new BsonDocument("$push", "$_id") },
              }),
          new BsonDocument("$sort", new BsonDocument("total", -1)),
      };

      var uri = Environment.GetEnvironmentVariable("MONGODB_URI") ?? "mongodb://localhost:27017";
      var client = new MongoClient(uri);
      var collection = client.GetDatabase("shop").GetCollection<BsonDocument>("orders");
      foreach (var document in collection.Aggregate<BsonDocument>(pipeline).ToEnumerable())
      {
          Console.WriteLine(document);
      }
      "
    `);
  });
});
