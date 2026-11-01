// SPDX-License-Identifier: GPL-3.0-or-later

import type { CodeLanguage } from '@burrowly/shared';
import { base64ToBytes } from '../ejson/base64';
import { uuidText } from '../ejson/format';
import type { BsonDocument, BsonType, BsonValue } from '../ejson/value';
import { doubleText } from '../query/scalars';

/*
 * A pipeline as a program for each language's official MongoDB driver.
 * The code is written from parsed values, never from the text the user
 * typed, so every value keeps its BSON type: an Int64 stays an Int64, a
 * whole-number Double stays a Double, a regex keeps every flag. The
 * connection string is read from MONGODB_URI, never written into the code.
 */

/** A stage of the pipeline to write; stages that are off are left out, with a comment. */
export interface CodeStage {
  document: BsonDocument;
  enabled: boolean;
}

export interface PipelineCodeInput {
  database: string;
  collection: string;
  stages: readonly CodeStage[];
}

/** The program in three parts: imports, the `pipeline` variable, and running it. */
export interface PipelineCodeParts {
  imports: string;
  pipeline: string;
  run: string;
}

export type PipelineCodeResult =
  | { ok: true; code: string; parts: PipelineCodeParts }
  /** A value the language's driver cannot hold, such as a deprecated Symbol. */
  | { ok: false; unsupported: BsonType };

/** Lines past this width are broken up. */
const WIDTH = 80;
/** JavaScript dates cover ±100,000,000 days around the epoch; BSON dates reach further. */
const MAX_DATE_MS = 8.64e15;
const INT32_MAX = 0x7fffffff;

const quote = (text: string): string => JSON.stringify(text);

class Unsupported extends Error {
  constructor(readonly type: BsonType) {
    super(type);
  }
}

type Scalar = Exclude<BsonValue, { type: 'document' | 'array' }>;

/** How one language writes values; `use` records what the code must import. */
interface Language {
  indent: string;
  /** Characters around a key before its value: `"key": ` is the key and 4. */
  keyExtra: number;
  comment: string;
  scalar(value: Scalar, use: (name: string) => void, write: (value: BsonValue) => string): string;
  /** A document of fields already written, at `depth`. */
  /** `lead` is how many characters come before the value on its first line. */
  document(
    fields: [string, string][],
    depth: number,
    use: (name: string) => void,
    lead: number,
  ): string;
  array(items: string[], depth: number, use: (name: string) => void, lead: number): string;
}

/** Whether text written at `depth` fits on one line. */
function fits(text: string, depth: number, indent: string, lead: number): boolean {
  return !text.includes('\n') && indent.length * depth + lead + text.length <= WIDTH;
}

/** Items one per line between `open` and `close`, each at `depth + 1`. */
function block(
  open: string,
  items: string[],
  close: string,
  depth: number,
  indent: string,
  trailingComma: boolean,
): string {
  const inner = indent.repeat(depth + 1);
  const lines = items.map(
    (item, index) => `${inner}${item}${trailingComma || index < items.length - 1 ? ',' : ''}`,
  );
  return `${open}\n${lines.join('\n')}\n${indent.repeat(depth)}${close}`;
}

function hex(base64: string): string {
  return base64ToBytes(base64)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** A UUID's text when a binary is a well-formed subtype 4 UUID. */
function uuidOf(value: Extract<BsonValue, { type: 'binary' }>): string | undefined {
  return value.subType === '04' ? uuidText(value.base64) : undefined;
}

/** A timestamp as the signed 64-bit number Java and C# take: seconds high, increment low. */
function timestampLong({ t, i }: { t: number; i: number }): string {
  return BigInt.asIntN(64, (BigInt(t) << 32n) | BigInt(i)).toString();
}

/** Keys JavaScript reads without quotes. */
const JS_IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function jsKey(key: string): string {
  // `__proto__:` in an object literal sets the prototype instead of a field.
  if (key === '__proto__') return `[${quote(key)}]`;
  return JS_IDENTIFIER.test(key) ? key : quote(key);
}

const node: Language = {
  keyExtra: 4,
  indent: '  ',
  comment: '//',
  scalar(value, use, write) {
    const make = (name: string, args: string) => {
      use(name);
      return `new ${name}(${args})`;
    };
    switch (value.type) {
      case 'string':
        return quote(value.value);
      case 'boolean':
        return String(value.value);
      case 'null':
        return 'null';
      case 'objectId':
        return make('ObjectId', quote(value.hex));
      // The driver sends a whole number that fits 32 bits as an Int32.
      case 'int32':
        return value.value;
      case 'int64':
        use('Long');
        return `Long.fromString(${quote(value.value)})`;
      case 'double': {
        const number = Number(value.value);
        // A plain whole number would be sent as an Int32.
        return Number.isInteger(number)
          ? make('Double', Object.is(number, -0) ? '-0' : String(number))
          : String(number);
      }
      case 'decimal128':
        use('Decimal128');
        return `Decimal128.fromString(${quote(value.value)})`;
      case 'date': {
        const ms = Number(value.ms);
        if (Math.abs(ms) > MAX_DATE_MS) throw new Unsupported('date');
        return `new Date(${quote(new Date(ms).toISOString())})`;
      }
      case 'binary': {
        const uuid = uuidOf(value);
        if (uuid) return make('UUID', quote(uuid));
        use('Binary');
        return `Binary.createFromBase64(${quote(value.base64)}, ${parseInt(value.subType, 16)})`;
      }
      case 'regex':
        return make('BSONRegExp', `${quote(value.pattern)}, ${quote(value.options)}`);
      case 'timestamp':
        return make('Timestamp', `{ t: ${value.t}, i: ${value.i} }`);
      case 'minKey':
        return make('MinKey', '');
      case 'maxKey':
        return make('MaxKey', '');
      case 'code':
        return make(
          'Code',
          value.scope ? `${quote(value.code)}, ${write(value.scope)}` : quote(value.code),
        );
      case 'undefined':
      case 'symbol':
      case 'dbPointer':
        throw new Unsupported(value.type);
    }
  },
  document(fields, depth, _use, lead) {
    if (fields.length === 0) return '{}';
    const items = fields.map(([key, value]) => `${jsKey(key)}: ${value}`);
    const inline = `{ ${items.join(', ')} }`;
    return fits(inline, depth, this.indent, lead)
      ? inline
      : block('{', items, '}', depth, this.indent, true);
  },
  array(items, depth, _use, lead) {
    const inline = `[${items.join(', ')}]`;
    return items.length === 0 || fits(inline, depth, this.indent, lead)
      ? inline
      : block('[', items, ']', depth, this.indent, true);
  },
};

/** Python's datetime covers years 1 to 9999. */
function pythonDate(ms: string, use: (name: string) => void): string {
  const value = Number(ms);
  const date = Math.abs(value) <= MAX_DATE_MS ? new Date(value) : undefined;
  const year = date?.getUTCFullYear();
  if (!date || year === undefined || year < 1 || year > 9999) {
    use('bson:DatetimeMS');
    return `DatetimeMS(${ms})`;
  }
  use('datetime');
  const parts = [
    year,
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
  ];
  const micros = date.getUTCMilliseconds() * 1000;
  if (micros !== 0) parts.push(micros);
  return `datetime(${parts.join(', ')}, tzinfo=timezone.utc)`;
}

const python: Language = {
  keyExtra: 4,
  indent: '    ',
  comment: '#',
  scalar(value, use, write) {
    const make = (name: string, args: string) => {
      use(`bson:${name}`);
      return `${name}(${args})`;
    };
    switch (value.type) {
      case 'string':
        return quote(value.value);
      case 'boolean':
        return value.value ? 'True' : 'False';
      case 'null':
        return 'None';
      case 'objectId':
        return make('ObjectId', quote(value.hex));
      // PyMongo sends an int that fits 32 bits as an Int32.
      case 'int32':
        return value.value;
      case 'int64':
        return make('Int64', value.value);
      case 'double': {
        const text = doubleText(Number(value.value));
        if (text === 'NaN') return 'float("nan")';
        if (text === 'Infinity') return 'float("inf")';
        if (text === '-Infinity') return 'float("-inf")';
        return text;
      }
      case 'decimal128':
        return make('Decimal128', quote(value.value));
      case 'date':
        return pythonDate(value.ms, use);
      case 'binary': {
        const uuid = uuidOf(value);
        if (uuid) {
          use('uuid');
          use('bson:Binary');
          return `Binary.from_uuid(UUID(${quote(uuid)}))`;
        }
        return make(
          'Binary',
          `bytes.fromhex(${quote(hex(value.base64))}), ${parseInt(value.subType, 16)}`,
        );
      }
      case 'regex':
        return make('Regex', `${quote(value.pattern)}, ${quote(value.options)}`);
      case 'timestamp':
        return make('Timestamp', `${value.t}, ${value.i}`);
      case 'minKey':
        return make('MinKey', '');
      case 'maxKey':
        return make('MaxKey', '');
      case 'code':
        return make(
          'Code',
          value.scope ? `${quote(value.code)}, ${write(value.scope)}` : quote(value.code),
        );
      case 'undefined':
      case 'symbol':
      case 'dbPointer':
        throw new Unsupported(value.type);
    }
  },
  document(fields, depth, _use, lead) {
    if (fields.length === 0) return '{}';
    const items = fields.map(([key, value]) => `${quote(key)}: ${value}`);
    const inline = `{${items.join(', ')}}`;
    return fits(inline, depth, this.indent, lead)
      ? inline
      : block('{', items, '}', depth, this.indent, true);
  },
  array(items, depth, _use, lead) {
    const inline = `[${items.join(', ')}]`;
    return items.length === 0 || fits(inline, depth, this.indent, lead)
      ? inline
      : block('[', items, ']', depth, this.indent, true);
  },
};

/** A double as Java and C# write it; `names` are their NaN and infinities. */
function cDouble(value: string, names: [string, string, string]): string {
  const text = doubleText(Number(value));
  if (text === 'NaN') return names[0];
  if (text === 'Infinity') return names[1];
  if (text === '-Infinity') return names[2];
  return text;
}

const java: Language = {
  keyExtra: 12,
  indent: '    ',
  comment: '//',
  scalar(value, use, write) {
    const make = (name: string, args: string) => {
      use(name);
      return `new ${name}(${args})`;
    };
    switch (value.type) {
      case 'string':
        return quote(value.value);
      case 'boolean':
        return String(value.value);
      case 'null':
        return 'null';
      case 'objectId':
        return make('ObjectId', quote(value.hex));
      case 'int32':
        return value.value;
      case 'int64':
        return `${value.value}L`;
      case 'double':
        return cDouble(value.value, [
          'Double.NaN',
          'Double.POSITIVE_INFINITY',
          'Double.NEGATIVE_INFINITY',
        ]);
      case 'decimal128':
        use('Decimal128');
        return `Decimal128.parse(${quote(value.value)})`;
      // A Date holds any BSON date exactly.
      case 'date':
        return make('Date', `${value.ms}L`);
      case 'binary': {
        const uuid = uuidOf(value);
        if (uuid) {
          use('UUID');
          return make('BsonBinary', `UUID.fromString(${quote(uuid)})`);
        }
        use('Base64');
        return make(
          'Binary',
          `(byte) ${parseInt(value.subType, 16)}, Base64.getDecoder().decode(${quote(value.base64)})`,
        );
      }
      case 'regex':
        return make('BsonRegularExpression', `${quote(value.pattern)}, ${quote(value.options)}`);
      case 'timestamp':
        // Seconds past 2^31 do not fit Java's int.
        return value.t > INT32_MAX || value.i > INT32_MAX
          ? make('BsonTimestamp', `${timestampLong(value)}L`)
          : make('BsonTimestamp', `${value.t}, ${value.i}`);
      case 'minKey':
        return make('MinKey', '');
      case 'maxKey':
        return make('MaxKey', '');
      case 'code':
        return value.scope
          ? make('CodeWithScope', `${quote(value.code)}, ${write(value.scope)}`)
          : make('Code', quote(value.code));
      case 'undefined':
      case 'symbol':
      case 'dbPointer':
        throw new Unsupported(value.type);
    }
  },
  document(fields, depth, use, lead) {
    use('Document');
    const [first, ...rest] = fields;
    if (!first) return 'new Document()';
    const head = `new Document(${quote(first[0])}, ${first[1]})`;
    const appends = rest.map(([key, value]) => `.append(${quote(key)}, ${value})`);
    const inline = head + appends.join('');
    if (fits(inline, depth, this.indent, lead)) return inline;
    const inner = this.indent.repeat(depth + 1);
    return [head, ...appends.map((append) => inner + append)].join('\n');
  },
  array(items, depth, use, lead) {
    use('Arrays');
    const inline = `Arrays.asList(${items.join(', ')})`;
    return items.length === 0 || fits(inline, depth, this.indent, lead)
      ? inline
      : block('Arrays.asList(', items, ')', depth, this.indent, false);
  },
};

const csharp: Language = {
  keyExtra: 6,
  indent: '    ',
  comment: '//',
  scalar(value, _use, write) {
    switch (value.type) {
      case 'string':
        return quote(value.value);
      case 'boolean':
        return String(value.value);
      case 'null':
        return 'BsonNull.Value';
      case 'objectId':
        return `new ObjectId(${quote(value.hex)})`;
      case 'int32':
        return value.value;
      case 'int64':
        return `new BsonInt64(${value.value})`;
      case 'double':
        return cDouble(value.value, [
          'double.NaN',
          'double.PositiveInfinity',
          'double.NegativeInfinity',
        ]);
      case 'decimal128':
        return `Decimal128.Parse(${quote(value.value)})`;
      // From milliseconds, so dates outside DateTime's range stay exact.
      case 'date':
        return `new BsonDateTime(${value.ms})`;
      case 'binary': {
        const uuid = uuidOf(value);
        if (uuid)
          return `new BsonBinaryData(Guid.Parse(${quote(uuid)}), GuidRepresentation.Standard)`;
        return `new BsonBinaryData(Convert.FromBase64String(${quote(value.base64)}), (BsonBinarySubType)${parseInt(value.subType, 16)})`;
      }
      case 'regex':
        return `new BsonRegularExpression(${quote(value.pattern)}, ${quote(value.options)})`;
      case 'timestamp':
        return value.t > INT32_MAX || value.i > INT32_MAX
          ? `new BsonTimestamp(${timestampLong(value)})`
          : `new BsonTimestamp(${value.t}, ${value.i})`;
      case 'minKey':
        return 'BsonMinKey.Value';
      case 'maxKey':
        return 'BsonMaxKey.Value';
      case 'code':
        return value.scope
          ? `new BsonJavaScriptWithScope(${quote(value.code)}, ${write(value.scope)})`
          : `new BsonJavaScript(${quote(value.code)})`;
      case 'undefined':
      case 'symbol':
      case 'dbPointer':
        throw new Unsupported(value.type);
    }
  },
  document(fields, depth, _use, lead) {
    const [first, ...rest] = fields;
    if (!first) return 'new BsonDocument()';
    if (rest.length === 0) return `new BsonDocument(${quote(first[0])}, ${first[1]})`;
    const items = fields.map(([key, value]) => `{ ${quote(key)}, ${value} }`);
    const inline = `new BsonDocument { ${items.join(', ')} }`;
    if (fits(inline, depth, this.indent, lead)) return inline;
    return `new BsonDocument\n${block(`${this.indent.repeat(depth)}{`, items, '}', depth, this.indent, true)}`;
  },
  array(items, depth, _use, lead) {
    if (items.length === 0) return 'new BsonArray()';
    const inline = `new BsonArray { ${items.join(', ')} }`;
    if (fits(inline, depth, this.indent, lead)) return inline;
    return `new BsonArray\n${block(`${this.indent.repeat(depth)}{`, items, '}', depth, this.indent, true)}`;
  },
};

const LANGUAGES: Record<CodeLanguage, Language> = { node, python, java, csharp };

function writer(language: Language, use: (name: string) => void) {
  const write = (value: BsonValue, depth: number, lead = 0): string => {
    if (value.type === 'document') {
      return language.document(
        value.fields.map(([key, field]) => [
          key,
          write(field, depth + 1, key.length + language.keyExtra),
        ]),
        depth,
        use,
        lead,
      );
    }
    if (value.type === 'array') {
      return language.array(
        value.items.map((item) => write(item, depth + 1)),
        depth,
        use,
        lead,
      );
    }
    return language.scalar(value, use, (inner) => write(inner, depth + 1));
  };
  return write;
}

/** The comment saying which stages were left out, by their place in the pipeline. */
function leftOut(stages: readonly CodeStage[], comment: string): string | undefined {
  const off = stages.flatMap((stage, index) => (stage.enabled ? [] : [index + 1]));
  if (off.length === 0) return undefined;
  return off.length === 1
    ? `${comment} Stage ${off[0]} is off in Burrowly, so it is left out.`
    : `${comment} Stages ${off.join(', ')} are off in Burrowly, so they are left out.`;
}

function header(language: CodeLanguage, input: PipelineCodeInput, comment: string): string {
  const install = {
    node: 'npm install mongodb',
    python: 'pip install pymongo',
    java: 'the org.mongodb:mongodb-driver-sync package',
    csharp: 'dotnet add package MongoDB.Driver',
  }[language];
  return [
    `${comment} Runs an aggregation pipeline exported from Burrowly on ${input.database}.${input.collection}.`,
    `${comment} Needs the MongoDB driver (${install}). Set MONGODB_URI to your connection string.`,
  ].join('\n');
}

const NODE_IMPORT_ORDER = [
  'ObjectId',
  'Long',
  'Double',
  'Decimal128',
  'UUID',
  'Binary',
  'BSONRegExp',
  'Timestamp',
  'MinKey',
  'MaxKey',
  'Code',
];

function nodeParts(
  input: PipelineCodeInput,
  stages: string[],
  used: Set<string>,
): PipelineCodeParts {
  const names = ['MongoClient', ...NODE_IMPORT_ORDER.filter((name) => used.has(name))];
  const imports = [
    header('node', input, '//'),
    `import { ${names.join(', ')} } from "mongodb";`,
  ].join('\n');
  const pipeline = `const pipeline = ${stages.length === 0 ? '[]' : block('[', stages, ']', 0, '  ', true)};`;
  const run = [
    'const client = new MongoClient(process.env.MONGODB_URI ?? "mongodb://localhost:27017");',
    'try {',
    `  const collection = client.db(${quote(input.database)}).collection(${quote(input.collection)});`,
    '  for await (const document of collection.aggregate(pipeline)) {',
    '    console.log(document);',
    '  }',
    '} finally {',
    '  await client.close();',
    '}',
  ].join('\n');
  return { imports, pipeline, run };
}

const PYTHON_BSON_ORDER = [
  'Binary',
  'Code',
  'DatetimeMS',
  'Decimal128',
  'Int64',
  'MaxKey',
  'MinKey',
  'ObjectId',
  'Regex',
  'Timestamp',
];

function pythonParts(
  input: PipelineCodeInput,
  stages: string[],
  used: Set<string>,
): PipelineCodeParts {
  const bson = PYTHON_BSON_ORDER.filter((name) => used.has(`bson:${name}`));
  const imports = [
    header('python', input, '#'),
    'import os',
    ...(used.has('datetime') ? ['from datetime import datetime, timezone'] : []),
    ...(used.has('uuid') ? ['from uuid import UUID'] : []),
    '',
    ...(bson.length > 0 ? [`from bson import ${bson.join(', ')}`] : []),
    'from pymongo import MongoClient',
  ].join('\n');
  const pipeline = `pipeline = ${stages.length === 0 ? '[]' : block('[', stages, ']', 0, '    ', true)}`;
  const run = [
    'client = MongoClient(os.environ.get("MONGODB_URI", "mongodb://localhost:27017"))',
    'try:',
    `    collection = client[${quote(input.database)}][${quote(input.collection)}]`,
    '    for document in collection.aggregate(pipeline):',
    '        print(document)',
    'finally:',
    '    client.close()',
  ].join('\n');
  return { imports, pipeline, run };
}

const JAVA_IMPORTS: Record<string, string> = {
  Arrays: 'java.util.Arrays',
  Base64: 'java.util.Base64',
  Date: 'java.util.Date',
  UUID: 'java.util.UUID',
  BsonBinary: 'org.bson.BsonBinary',
  BsonRegularExpression: 'org.bson.BsonRegularExpression',
  BsonTimestamp: 'org.bson.BsonTimestamp',
  Binary: 'org.bson.types.Binary',
  Code: 'org.bson.types.Code',
  CodeWithScope: 'org.bson.types.CodeWithScope',
  Decimal128: 'org.bson.types.Decimal128',
  MaxKey: 'org.bson.types.MaxKey',
  MinKey: 'org.bson.types.MinKey',
  ObjectId: 'org.bson.types.ObjectId',
};

function javaParts(
  input: PipelineCodeInput,
  stages: string[],
  used: Set<string>,
): PipelineCodeParts {
  const imports = [
    'com.mongodb.client.MongoClient',
    'com.mongodb.client.MongoClients',
    'com.mongodb.client.MongoCollection',
    'java.util.Arrays',
    'java.util.List',
    'org.bson.Document',
    ...Object.entries(JAVA_IMPORTS).flatMap(([name, path]) => (used.has(name) ? [path] : [])),
  ];
  const sorted = [...new Set(imports)].sort();
  // The pipeline sits in main(), two levels in.
  const body =
    stages.length === 0
      ? 'Arrays.asList()'
      : block('Arrays.asList(', stages, ')', 2, '    ', false);
  const pipeline = `        List<Document> pipeline = ${body};`;
  const run = [
    '        String uri = System.getenv().getOrDefault("MONGODB_URI", "mongodb://localhost:27017");',
    '        try (MongoClient client = MongoClients.create(uri)) {',
    '            MongoCollection<Document> collection =',
    `                client.getDatabase(${quote(input.database)}).getCollection(${quote(input.collection)});`,
    '            for (Document document : collection.aggregate(pipeline)) {',
    '                System.out.println(document.toJson());',
    '            }',
    '        }',
    '    }',
    '}',
  ].join('\n');
  return {
    imports: [
      header('java', input, '//'),
      ...sorted.map((path) => `import ${path};`),
      '',
      'public class Pipeline {',
      '    public static void main(String[] args) {',
    ].join('\n'),
    pipeline,
    run,
  };
}

function csharpParts(input: PipelineCodeInput, stages: string[]): PipelineCodeParts {
  const imports = [
    header('csharp', input, '//'),
    'using System;',
    'using MongoDB.Bson;',
    'using MongoDB.Driver;',
  ].join('\n');
  const pipeline =
    stages.length === 0
      ? 'var pipeline = new BsonDocument[] { };'
      : `var pipeline = new BsonDocument[]\n${block('{', stages, '};', 0, '    ', true)}`;
  const run = [
    'var uri = Environment.GetEnvironmentVariable("MONGODB_URI") ?? "mongodb://localhost:27017";',
    'var client = new MongoClient(uri);',
    `var collection = client.GetDatabase(${quote(input.database)}).GetCollection<BsonDocument>(${quote(input.collection)});`,
    'foreach (var document in collection.Aggregate<BsonDocument>(pipeline).ToEnumerable())',
    '{',
    '    Console.WriteLine(document);',
    '}',
  ].join('\n');
  return { imports, pipeline, run };
}

/**
 * The pipeline's stages that are on, as a program that runs them with the
 * language's driver and prints what they output. Values are written so the
 * driver sends exactly the BSON types the pipeline holds.
 */
export function pipelineCode(language: CodeLanguage, input: PipelineCodeInput): PipelineCodeResult {
  const spec = LANGUAGES[language];
  const used = new Set<string>();
  const write = writer(spec, (name) => used.add(name));
  // Stages sit one level into the pipeline's list; Java's two more, inside main().
  const depth = language === 'java' ? 3 : 1;
  let stages: string[];
  try {
    stages = input.stages
      .filter((stage) => stage.enabled)
      .map((stage) => write(stage.document, depth));
  } catch (error: unknown) {
    if (error instanceof Unsupported) return { ok: false, unsupported: error.type };
    throw error;
  }
  const parts =
    language === 'node'
      ? nodeParts(input, stages, used)
      : language === 'python'
        ? pythonParts(input, stages, used)
        : language === 'java'
          ? javaParts(input, stages, used)
          : csharpParts(input, stages);
  const note = leftOut(input.stages, spec.comment);
  if (note) {
    const indent = language === 'java' ? '        ' : '';
    parts.pipeline = `${indent}${note}\n${parts.pipeline}`;
  }
  // Java's pipeline opens main(), which its imports part ends with.
  const gap = language === 'java' ? '\n' : '\n\n';
  return { ok: true, code: `${parts.imports}${gap}${parts.pipeline}\n\n${parts.run}\n`, parts };
}

/** One value as a language writes it, on one line where it fits; undefined when it cannot. */
export function valueCode(language: CodeLanguage, value: BsonValue): string | undefined {
  try {
    return writer(LANGUAGES[language], () => undefined)(value, 0);
  } catch (error: unknown) {
    if (error instanceof Unsupported) return undefined;
    throw error;
  }
}
