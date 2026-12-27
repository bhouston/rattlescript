import * as crypto from 'node:crypto';
import { createSocket } from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import { createReadStream, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, get, type ServerResponse } from 'node:http';
import { SocketAddress, type AddressInfo } from 'node:net';
import * as os from 'node:os';
import path, { join } from 'node:path';
import { createHistogram, monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { Duplex, Readable, Writable } from 'node:stream';
import { WriteStream } from 'node:tty';
import { getHeapSpaceStatistics, getHeapStatistics } from 'node:v8';
import { constants as zlib } from 'node:zlib';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import type { Expr } from '../packages/core/src/ir.js';
import { contractFiles, loadLibraries } from '../packages/core/src/library.js';
import { compile, verify } from '../packages/core/src/verify.js';
import { node, platform } from './platforms.js';

const pack = { compilerOptions: node };
const dir = mkdtempSync(join(os.tmpdir(), 'rattlescript-node-pack-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(code: string) {
  const path = join(dir, 'pack.rts');
  writeFileSync(path, code);
  return path;
}

const libs = loadLibraries(
  contractFiles('node').map((path) => ts.createSourceFile(path, ts.sys.readFile(path)!, ts.ScriptTarget.ES2022, true)),
);

const safe = Number.MAX_SAFE_INTEGER;
const port = 65535;
const u32 = 4294967295;
// Every integer field and the whole range that the pack claims for it.
const integers: [type: string, fields: string, min: number, max: number][] = [
  ['Buffer', 'length', 0, safe],
  ['SocketAddress', 'port', 0, port],
  ['AddressInfo', 'port', 0, port],
  [
    'Socket',
    'bytesRead bytesWritten readableLength readableHighWaterMark writableLength writableHighWaterMark',
    0,
    safe,
  ],
  ['RemoteInfo', 'port', 0, port],
  ['RemoteInfo', 'size', 0, safe],
  ['MxRecord', 'priority', 0, port],
  ['SrvRecord', 'priority weight port', 0, port],
  ['Readable', 'readableLength readableHighWaterMark', 0, safe],
  ['Writable', 'writableLength writableHighWaterMark writableCorked', 0, safe],
  ['Duplex', 'readableLength readableHighWaterMark writableLength writableHighWaterMark writableCorked', 0, safe],
  ['ServerResponse', 'writableLength writableHighWaterMark', 0, safe],
  ['Stats', 'mode', 0, u32],
  ['Stats', 'nlink uid gid size blksize blocks', 0, safe],
  ['ReadStream', 'bytesRead readableLength readableHighWaterMark', 0, safe],
  ['Process', 'pid', 1, u32],
  ['MemoryUsage', 'rss heapTotal heapUsed external arrayBuffers', 0, safe],
  ['CpuUsage', 'user system', 0, safe],
  [
    'ResourceUsage',
    'userCPUTime systemCPUTime maxRSS minorPageFault majorPageFault fsRead fsWrite ' +
      'voluntaryContextSwitches involuntaryContextSwitches',
    0,
    safe,
  ],
  ['Histogram', 'count exceeds', 0, safe],
  ['WriteStream', 'columns rows', 0, safe],
  [
    'HeapInfo',
    'total_heap_size total_heap_size_executable total_physical_size total_available_size used_heap_size ' +
      'heap_size_limit malloced_memory peak_malloced_memory number_of_native_contexts number_of_detached_contexts ' +
      'total_global_handles_size used_global_handles_size external_memory',
    0,
    safe,
  ],
  ['HeapInfo', 'does_zap_garbage', 0, 1],
  ['HeapSpaceInfo', 'space_size space_used_size space_available_size physical_space_size', 0, safe],
  ['SignalConstants', 'SIGHUP', 1, 1],
  ['SignalConstants', 'SIGINT', 2, 2],
  ['SignalConstants', 'SIGKILL', 9, 9],
  ['SignalConstants', 'SIGTERM', 15, 15],
  ['ZlibConstants', 'Z_NO_COMPRESSION', 0, 0],
  ['ZlibConstants', 'Z_BEST_SPEED', 1, 1],
  ['ZlibConstants', 'Z_BEST_COMPRESSION', 9, 9],
  ['ZlibConstants', 'Z_DEFAULT_COMPRESSION', -1, -1],
];
const cases = integers.flatMap(([type, fields, min, max]) =>
  fields.split(' ').map((field) => ({ type, field, min, max })),
);

test('the range table lists every integer field in the pack', () => {
  const declared = [...libs].flatMap(([type, lib]) =>
    [...lib.fields].filter(([, info]) => info.sort === 'number').map(([field]) => type + '.' + field),
  );
  expect(cases.map((c) => c.type + '.' + c.field).toSorted()).toEqual(declared.toSorted());
});

test('integer fields keep exactly their declared range', async () => {
  const name = (c: (typeof cases)[number]) => c.type + '_' + c.field;
  const source = cases
    .map(
      (c) => `
    export function ${name(c)}(x: ${c.type}): int
      ensures ${c.min} <= result && result <= ${c.max};
    { return x.${c.field}; }
    export function low_${name(c)}(x: ${c.type}): int
      ensures result > ${c.min};
    { return x.${c.field}; }
    export function high_${name(c)}(x: ${c.type}): int
      ensures result < ${c.max};
    { return x.${c.field}; }`,
    )
    .join('\n');
  const report = await verify([fixture(source)], { ...pack, numericMode: 'mixed' });
  expect(report.verified).toEqual(cases.map(name));
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(2 * cases.length).fill('Postcondition failed'));
}, 60_000);

const valid = `
  function free(o: NodeOS): int ensures result >= 0; { return o.freemem(); }
  function total(o: NodeOS): int ensures result >= 0; { return o.totalmem(); }
  function uptime(p: Process): float64 ensures Number.isFinite(result) && result >= 0; { return p.uptime(); }
  function constrained(p: Process): float64 ensures Number.isFinite(result) && result >= 0; { return p.constrainedMemory(); }
  function available(p: Process): float64 ensures Number.isFinite(result) && result >= 0; { return p.availableMemory(); }
  function clock(t: HRTime): bigint ensures result >= 0n; { return t.bigint(); }
  function newer(a: Stats, b: Stats): boolean ensures !result || a.mtimeMs > b.mtimeMs; { return a.mtimeMs > b.mtimeMs; }
  function times(s: Stats): boolean
    ensures result;
  {
    return Number.isFinite(s.dev) && Number.isFinite(s.ino) && Number.isFinite(s.atimeMs) &&
      Number.isFinite(s.ctimeMs) && Number.isFinite(s.birthtimeMs);
  }
  function fileSize(s: Stats): int ensures result >= -1; { if (s.isFile()) return s.size; return -1; }
  function kind(s: Stats): int
    ensures 0 <= result && result <= 2;
  {
    if (s.isDirectory()) return 1;
    if (s.isSymbolicLink()) return 2;
    return 0;
  }
  function failed(r: ServerResponse): boolean ensures result === (r.statusCode >= 500); { return r.statusCode >= 500; }
  function spread(h: Histogram): boolean
    ensures !result || h.max > h.min;
  { return h.max > h.min && h.mean >= h.min && h.stddev >= 0; }
  function p99(h: Histogram): boolean ensures !result || h.count > 0; { return h.count > 0 && h.percentile(99) > 1000000; }
  function depth(w: WriteStream): int ensures 1 <= result && result <= 24; { return w.getColorDepth(); }
  function two(w: WriteStream): boolean ensures result; { return w.hasColors(2); }
  function sixteen(w: WriteStream): boolean { return w.hasColors(); }
  function script(p: NodePath, file: string): int ensures result >= 0;
  { return file.length - p.basename(file, ".js").length; }
  function find(b: Buffer): int ensures result === -1 || b.length > 0; { return b.indexOf(0, 4); }
  function many(w: WriteStream): boolean ensures !result; { return w.hasColors(16777217); }
  function floats(b: Buffer): boolean
    requires b.length >= 8;
    ensures !result || b.length >= 8;
  {
    return b.readFloatLE(b.length - 4) >= 0 && b.readFloatBE(0) >= 0 &&
      b.readDoubleLE(b.length - 8) >= 0 && b.readDoubleBE(0) >= 0;
  }
`;
test('methods and floating fields give callers their documented guarantees', async () => {
  const report = await verify([fixture(valid)], pack);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(20);
}, 30_000);

// Every boolean field, which can be true or false.
const booleans: Record<string, string> = {
  Readable: 'readable readableAborted readableDidRead readableEnded readableObjectMode destroyed closed',
  Writable:
    'writable writableEnded writableFinished writableNeedDrain writableObjectMode writableAborted destroyed closed',
  Duplex:
    'readable readableAborted readableDidRead readableEnded readableObjectMode writable writableEnded writableFinished ' +
    'writableNeedDrain writableObjectMode destroyed closed allowHalfOpen',
  ReadStream: 'readable readableAborted readableDidRead readableEnded readableObjectMode destroyed closed pending',
  Socket:
    'readable readableAborted readableDidRead readableEnded readableObjectMode writable writableEnded writableFinished ' +
    'writableNeedDrain writableObjectMode destroyed closed allowHalfOpen connecting pending',
  ServerResponse: 'headersSent sendDate strictContentLength writableEnded writableFinished',
  WriteStream: 'isTTY',
};
test('boolean fields can have either value', async () => {
  const flags = Object.entries(booleans).flatMap(([type, names]) => names.split(' ').map((name) => [type, name]));
  const declared = [...libs].flatMap(([type, lib]) =>
    [...lib.fields].filter(([, info]) => info.sort === 'boolean' && !info.nullable).map(([name]) => type + '.' + name),
  );
  expect(flags.map((f) => f.join('.')).toSorted()).toEqual(declared.toSorted());
  const source = flags.flatMap(([type, name], i) => [
    `function good${i}(x: ${type}): int ensures (result === 1) === x.${name}; { return x.${name} ? 1 : 0; }`,
    `function yes${i}(x: ${type}): boolean ensures result; { return x.${name}; }`,
    `function no${i}(x: ${type}): boolean ensures !result; { return x.${name}; }`,
  ]);
  const report = await verify([fixture(source.join('\n'))], pack);
  expect(report.verified).toEqual(flags.map((_, i) => 'good' + i));
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(2 * flags.length).fill('Postcondition failed'));
}, 60_000);

// Every string field, with no fact about its text.
const strings: Record<string, string> = {
  SocketAddress: 'address family',
  AddressInfo: 'address family',
  RemoteInfo: 'address family',
  MxRecord: 'exchange',
  SrvRecord: 'name',
  Process: 'arch argv0 execPath platform version',
  HeapSpaceInfo: 'space_name',
  NodeOS: 'EOL devNull',
  NodePath: 'delimiter sep',
};
test('string fields can have any text', async () => {
  const texts = Object.entries(strings).flatMap(([type, names]) => names.split(' ').map((name) => [type, name]));
  const declared = [...libs].flatMap(([type, lib]) =>
    [...lib.fields].filter(([, info]) => info.sort === 'string' && !info.nullable).map(([name]) => type + '.' + name),
  );
  expect(texts.map((t) => t.join('.')).toSorted()).toEqual(declared.toSorted());
  const source = texts.flatMap(([type, name], i) => [
    `function good${i}(x: ${type}): string ensures result === x.${name}; { return x.${name}; }`,
    `function some${i}(x: ${type}): string ensures result.length > 0; { return x.${name}; }`,
    `function none${i}(x: ${type}): string ensures result === ""; { return x.${name}; }`,
  ]);
  const report = await verify([fixture(source.join('\n'))], pack);
  expect(report.verified).toEqual(texts.map((_, i) => 'good' + i));
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(2 * texts.length).fill('Postcondition failed'));
}, 60_000);

// Every field that can be null, with the type of its other values.
const nullable = {
  Readable: 'readableEncoding: string, readableFlowing: boolean',
  Duplex: 'readableEncoding: string, readableFlowing: boolean',
  ReadStream: 'readableEncoding: string, readableFlowing: boolean',
  Socket: 'readableEncoding: string, readableFlowing: boolean',
  ServerResponse: 'socket: Socket',
};
test('nullable fields can be null or any other value', async () => {
  const all = Object.entries(nullable).flatMap(([type, list]) =>
    list.split(', ').map((item) => [type, ...item.split(': ')] as const),
  );
  const declared = [...libs].flatMap(([type, lib]) => [
    ...[...lib.fields].filter(([, f]) => f.nullable).map(([name, f]) => `${type}.${name}: ${f.sort}`),
    ...[...lib.objects].filter(([, f]) => f.nullable).map(([name, f]) => `${type}.${name}: ${f.type}`),
  ]);
  expect(all.map(([type, name, kind]) => `${type}.${name}: ${kind}`).toSorted()).toEqual(declared.toSorted());
  const source = all.flatMap(([type, name], i) => [
    `function good${i}(x: ${type}): int ensures (result === 1) === (x.${name} === null); { return x.${name} === null ? 1 : 0; }`,
    `function yes${i}(x: ${type}): boolean ensures result; { return x.${name} === null; }`,
    `function no${i}(x: ${type}): boolean ensures result; { return x.${name} !== null; }`,
  ]);
  const report = await verify([fixture(source.join('\n'))], pack);
  expect(report.verified).toEqual(all.map((_, i) => 'good' + i));
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(2 * all.length).fill('Postcondition failed'));
}, 60_000);

test('path methods bound the length of their result, also through a nested object', async () => {
  const report = await verify(
    [
      fixture(`
    function stem(p: NodePath, file: string): int ensures result >= 0;
    { return file.length - p.basename(file).length; }
    function parent(p: NodePath, file: string): string ensures result.length > 0; { return p.dirname(file); }
    function ext(p: NodePath, file: string): boolean
      requires file.length > 0; ensures result;
    { return p.extname(file).length < file.length; }
    function empty(p: NodePath): boolean ensures !result; { return p.isAbsolute(""); }
    function whole(p: NodePath, a: string, b: string): boolean ensures result;
    { return p.join(a, b).length > 0 && p.normalize(a).length > 0; }
    function temp(o: NodeOS): string ensures result.length > 0; { return o.tmpdir(); }
    function clock(p: Process): bigint ensures result >= 0n; { return p.hrtime.bigint(); }
    function windows(p: NodePath): string ensures result.length > 0; { return p.win32.dirname(p.posix.sep); }
    function size(o: NodeOS): int ensures result <= Number.MAX_SAFE_INTEGER; { return o.hostname().length; }`),
    ],
    pack,
  );
  expect(report).toMatchObject({
    verified: ['stem', 'parent', 'ext', 'empty', 'whole', 'temp', 'clock', 'windows', 'size'],
    diagnostics: [],
  });
});

// Each claim goes one step beyond the pack.
const strong = [
  ['o: NodeOS', 'int', 'result > 0', 'o.freemem()'],
  ['o: NodeOS', 'int', 'result > 0', 'o.totalmem()'],
  ['o: NodeOS', 'boolean', 'result', 'o.freemem() <= o.totalmem()'],
  ['p: Process', 'float64', 'result > 0', 'p.uptime()'],
  ['p: Process', 'float64', 'result > 0', 'p.constrainedMemory()'],
  ['p: Process', 'float64', 'result > 0', 'p.availableMemory()'],
  ['t: HRTime', 'bigint', 'result > 0n', 't.bigint()'],
  ['t: HRTime', 'boolean', 'result', 't.bigint() === t.bigint()'],
  ...['dev', 'ino', 'atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs'].map((f) => [
    's: Stats',
    'float64',
    'result >= 0',
    's.' + f,
  ]),
  ['s: Stats', 'boolean', 'result', 's.isFile() || s.isDirectory() || s.isSymbolicLink()'],
  ['r: ServerResponse', 'float64', 'Number.isFinite(result)', 'r.statusCode'],
  ...['min', 'max', 'mean', 'stddev', 'percentile(50)'].map((f) => [
    'h: Histogram',
    'float64',
    '!Number.isNaN(result)',
    'h.' + f,
  ]),
  ['w: WriteStream', 'int', 'result < 24', 'w.getColorDepth()'],
  ['w: WriteStream', 'boolean', 'result', 'w.hasColors(3)'],
  ['w: WriteStream', 'boolean', '!result', 'w.hasColors(16777216)'],
  ['w: WriteStream', 'boolean', 'result', 'w.hasColors()'],
  ['w: WriteStream', 'boolean', '!result', 'w.hasColors()'],
  ['p: NodePath', 'string', 'result.length > 0', 'p.basename("a")'],
  ['p: NodePath', 'string', 'result.length < 1', 'p.basename("a")'],
  ['p: NodePath', 'string', 'result.length <= 0', 'p.dirname("")'],
  ['p: NodePath', 'string', 'result.length > 0', 'p.extname("a.b")'],
  ['p: NodePath', 'string', 'result.length <= 1', 'p.extname("a.b")'],
  ['p: NodePath', 'boolean', '!result', 'p.isAbsolute("/")'],
  ['p: NodePath', 'string', 'result.length > 1', 'p.normalize("a")'],
  ['p: NodePath', 'string', 'result.length > 1', 'p.join("a", "b")'],
  ...['arch', 'hostname', 'machine', 'release', 'type', 'version'].map((f) => [
    'o: NodeOS',
    'string',
    'result.length > 0',
    'o.' + f + '()',
  ]),
  ['o: NodeOS', 'string', 'result.length > 1', 'o.tmpdir()'],
] as const;
test('claims one step beyond the pack are rejected', async () => {
  const source = strong.map(
    ([param, type, claim, value], i) => `
    function f${i}(${param}): ${type} ensures ${claim}; { return ${value}; }`,
  );
  const reads = ['readFloatLE', 'readFloatBE', 'readDoubleLE', 'readDoubleBE'].map(
    (read) => `
    function ${read}(b: Buffer): float64 requires b.length === 8; ensures Number.isFinite(result); { return b.${read}(0); }`,
  );
  const report = await verify([fixture([...source, ...reads].join('\n'))], pack);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    Array(strong.length + reads.length).fill('Postcondition failed'),
  );
}, 60_000);

test('an argument that only the pack requires cannot be omitted', async () => {
  const report = await verify([fixture('function first(b: Buffer): float64 { return b.readFloatLE(); }')], pack);
  expect(report).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Invalid argument count for Buffer.readFloatLE' }],
  });
});

test('rejects float offsets, percentiles and color counts outside their domain', async () => {
  const report = await verify(
    [
      fixture(`
    function float(b: Buffer): float64 requires b.length === 3; { return b.readFloatLE(0); }
    function floatBE(b: Buffer): float64 requires b.length === 3; { return b.readFloatBE(0); }
    function double(b: Buffer): float64 requires b.length === 8; { return b.readDoubleLE(1); }
    function doubleBE(b: Buffer): float64 requires b.length === 7; { return b.readDoubleBE(0); }
    function zero(h: Histogram): float64 { return h.percentile(0); }
    function above(h: Histogram): float64 { return h.percentile(100.5); }
    function one(w: WriteStream): boolean { return w.hasColors(1); }`),
    ],
    pack,
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    [
      'Buffer.readFloatLE',
      'Buffer.readFloatBE',
      'Buffer.readDoubleLE',
      'Buffer.readDoubleBE',
      'Histogram.percentile',
      'Histogram.percentile',
      'WriteStream.hasColors',
    ].map((name) => 'Precondition failed calling ' + name),
  );
});

test('a type that the module declares keeps its own meaning', async () => {
  const file = join(dir, 'own.ts');
  writeFileSync(
    file,
    `import { ensures } from '@rattlescript/core';
    interface Stats { readonly size: number }
    export function size(s: Stats): number { ensures((result: number) => result >= 0); return s.size; }`,
  );
  expect((await verify([file], pack)).verified).toEqual([]);
});

test('all bundled packs load together', async () => {
  const report = await verify(['examples/platform/progress.rts'], { compilerOptions: platform });
  expect(report).toEqual({ verified: ['filledColumns'], diagnostics: [] });
});

test('the progress example fills the bar from real stream and terminal values', async () => {
  const report = await compile(['examples/platform/progress.rts'], pack);
  const { filledColumns } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript)
  );
  const bar = (bytesRead: number, size: number) => filledColumns({ columns: 80 }, { bytesRead }, { size });
  expect([bar(0, 0), bar(0, 10), bar(5, 10), bar(10, 10), bar(12, 10)]).toEqual([80, 0, 40, 80, 80]);
});

// Evaluate the pack's own clauses, so that the comparison cannot drift from the declarations.
function evaluate(e: Expr, env: Record<string, unknown>): unknown {
  if (e.kind === 'literal') return e.value;
  if (e.kind === 'var') return env[e.name];
  if (e.kind === 'convert') return evaluate(e.operand, env);
  if (e.kind === 'math' && e.method === 'isFinite') return Number.isFinite(evaluate(e.args[0]!, env));
  if (e.kind === 'string' && e.method === 'length') return (evaluate(e.args[0]!, env) as string).length;
  if (e.kind === 'unary') {
    const value = evaluate(e.operand, env);
    return e.op === '!' ? !value : -(value as number);
  }
  if (e.kind !== 'binary') throw new Error('Unexpected clause ' + e.kind);
  const a = evaluate(e.left, env) as number;
  if (e.op === '&&') return a && evaluate(e.right, env);
  if (e.op === '||') return a || evaluate(e.right, env);
  const b = evaluate(e.right, env) as number;
  if (e.op === '<') return a < b;
  if (e.op === '<=') return a <= b;
  if (e.op === '>') return a > b;
  if (e.op === '>=') return a >= b;
  if (e.op === '===') return a === b;
  if (e.op === '!==') return a !== b;
  if (e.op === '-') return a - b;
  throw new Error('Unexpected operator ' + e.op);
}

function conforms(type: string, object: unknown) {
  const members = object as Record<string, number>;
  const methods = object as Record<string, (...args: unknown[]) => unknown>;
  const lib = libs.get(type)!;
  const n = members.length ?? 0;
  const env: Record<string, unknown> = {};
  for (const [field, { sort, range, refinement, nullable }] of lib.fields) {
    if (nullable && members[field] === null) continue;
    const value = (env['this.' + field] = members[field]!);
    const label = type + '.' + field + ' = ' + value;
    expect(typeof value, label).toBe(sort === 'boolean' || sort === 'string' ? sort : 'number');
    if (refinement === 'FiniteNumber') expect(Number.isFinite(value), label).toBe(true);
    if (sort === 'number')
      expect(Number.isSafeInteger(value) && value >= range!.min && value <= range!.max, label).toBe(true);
  }
  // process.hrtime is a function with methods.
  for (const [name, { nullable }] of lib.objects)
    if (!nullable || members[name] !== null)
      expect(['object', 'function'], type + '.' + name).toContain(typeof members[name]);
  for (const [name, spec] of lib.methods)
    for (let offset = 0; offset <= n - spec.width; offset++) {
      const value = methods[name]!(offset) as number;
      expect(Number.isInteger(value) && value >= spec.min && value <= spec.max, name + '(' + offset + ')').toBe(true);
    }
  const ints = [0, 1, 2, 3, 6, 7, 8, 255, 256, 2 ** 24, 2 ** 24 + 1, 2 ** 48 - 1, 2 ** 48, safe];
  const numbers = [...new Set([...ints, ...ints.map((x) => -x), n, -n, n - 1, n - 4, n - 6, n - 8])];
  const floats = [NaN, -1, 0, Number.MIN_VALUE, 0.5, 50, 99.9, 100, 100.0001, Infinity];
  const texts = [
    '',
    '.',
    '..',
    '/',
    '//',
    '\\',
    'a',
    '/a',
    'a/',
    '.a',
    'a.b',
    'a.',
    '../a/..',
    'C:',
    'C:\\a\\',
    '\\\\h\\s\\',
  ];
  for (const [name, spec] of lib.external) {
    let calls = 0;
    const visit = (args: unknown[], omitted = false) => {
      if (args.length < spec.params.length && !omitted) {
        if (spec.params[args.length]!.optional) visit(args, true);
        const pool = { number: numbers, string: texts }[spec.params[args.length]!.sort as string] ?? floats;
        for (const value of pool) visit([...args, value]);
        return;
      }
      const scope: Record<string, unknown> = { ...env };
      spec.params.forEach((p, i) => {
        scope[p.name] = args[i];
        scope[p.name + ' !== undefined'] = i < args.length;
      });
      if (!spec.requires.every((e) => evaluate(e, scope))) return;
      calls++;
      const label = `${type}.${name}(${args.join(', ')})`;
      const result = methods[name]!(...args);
      const types = { number: 'number', float32: 'number', float64: 'number' } as Record<string, string>;
      expect(typeof result, label).toBe(types[spec.sort as string] ?? spec.sort);
      if (spec.sort === 'number') expect(Number.isSafeInteger(result), label).toBe(true);
      expect(
        spec.ensures.every((e) => evaluate(e, { ...scope, result })),
        label + ' = ' + result,
      ).toBe(true);
    };
    visit([]);
    // A short buffer can rule out every offset.
    if (type !== 'Buffer' || n >= 8) expect(calls, type + '.' + name).toBeGreaterThan(0);
  }
}

test('real Node objects satisfy every declaration', async () => {
  const seen = new Set<string>();
  const check = (type: string, object: unknown) => {
    seen.add(type);
    conforms(type, object);
  };

  // A fixed linear congruential generator keeps failures reproducible.
  let seed = 20261222;
  const byte = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
  const patterns = [0, 0x7f, 0x80, 0xff].map((value) => Buffer.alloc(24, value));
  for (let i = 0; i < 40; i++) patterns.push(Buffer.from(Array.from({ length: i % 25 }, byte)));
  for (const bytes of patterns) check('Buffer', bytes);

  const file = join(dir, 'data.bin');
  writeFileSync(file, Buffer.alloc(100_000));
  check('Stats', statSync(file));
  check('Stats', statSync(dir));
  const input = createReadStream(file);
  check('ReadStream', input);
  input.setEncoding('utf8');
  check('ReadStream', input);
  for await (const chunk of input) if (chunk.length) check('ReadStream', input);

  check('NodeCrypto', crypto);
  check('NodeOS', os);
  check('NodePath', path.posix);
  check('NodePath', path.win32);
  check('SignalConstants', os.constants.signals);
  check('ZlibConstants', zlib);
  check('Process', process);
  check('HRTime', process.hrtime);
  check('MemoryUsage', process.memoryUsage());
  check('CpuUsage', process.cpuUsage());
  check('ResourceUsage', process.resourceUsage());
  check('HeapInfo', getHeapStatistics());
  for (const space of getHeapSpaceStatistics()) check('HeapSpaceInfo', space);
  check('NodePerformance', performance);
  check('Histogram', monitorEventLoopDelay());
  const histogram = createHistogram();
  check('Histogram', histogram);
  histogram.record(1);
  histogram.record(safe);
  check('Histogram', histogram);
  // Tests have no terminal, so only the methods are real here.
  check('WriteStream', Object.assign(Object.create(WriteStream.prototype), { columns: 80, rows: 0 }));

  const readable = Readable.from(['a', 'b']);
  check('Readable', readable);
  for await (const _ of readable) check('Readable', readable);
  check('Readable', readable);
  const writable = new Writable({ write() {}, highWaterMark: 0 });
  writable.cork();
  writable.write('abc');
  check('Writable', writable);
  writable.destroy();
  check('Writable', writable);
  for (const options of [{ readable: false }, { writable: false }]) check('Duplex', new Duplex(options as object));
  check('Duplex', new Duplex({ objectMode: true, read() {}, write() {} }));
  for (const value of [0, port]) check('SocketAddress', new SocketAddress({ port: value }));

  let response: ServerResponse | undefined;
  const server = createServer((request, reply) => {
    response = reply;
    check('Socket', request.socket);
    reply.write('partial');
    check('ServerResponse', reply);
    reply.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address() as AddressInfo;
  check('AddressInfo', address);
  await new Promise<void>((done, fail) => {
    get({ port: address.port, host: '127.0.0.1', agent: false }, (reply) => {
      check('Socket', reply.socket);
      reply.resume().on('end', done);
    }).on('error', fail);
  });
  check('ServerResponse', response);
  server.close();

  // Answer DNS queries with the largest wire values.
  const udp = createSocket('udp4', (query, info) => {
    check('RemoteInfo', info);
    const end = query.indexOf(0, 12) + 5;
    const srv = query.readUInt16BE(end - 4) === 33;
    const data = Buffer.from([...Array(srv ? 6 : 2).fill(255), 1, 120, 0]);
    const answer = Buffer.from([0xc0, 12, 0, srv ? 33 : 15, 0, 1, 0, 0, 0, 60, 0, data.length]);
    const header = Buffer.from([query[0]!, query[1]!, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]);
    udp.send(Buffer.concat([header, query.subarray(12, end), answer, data]), info.port, info.address);
  });
  await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
  const resolver = new Resolver();
  resolver.setServers(['127.0.0.1:' + udp.address().port]);
  const [srv] = await resolver.resolveSrv('a.test');
  const [mx] = await resolver.resolveMx('a.test');
  udp.close();
  expect([srv!.priority, srv!.weight, srv!.port, mx!.priority]).toEqual([port, port, port, port]);
  check('SrvRecord', srv);
  check('MxRecord', mx);

  expect([...seen].toSorted()).toEqual([...libs.keys()].toSorted());
}, 60_000);
