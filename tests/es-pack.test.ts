/// <reference lib="esnext.temporal" />
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { contractFiles } from '../packages/core/src/library.js';
import { expandLimits } from '../packages/core/src/numeric-limits.js';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-es-pack-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Each row: parameters, precondition, result type, expression, a guarantee that holds, one that is too strong.
type Row = [string, string, string, string, string, string];

const math: Row[] = [
  ['x: float64', 'x > 0', 'float64', 'Math.atan2(0, x)', 'result === 0', 'result > 0'],
  ['x: float64', 'x < 0', 'float64', 'Math.atan2(0, x)', 'Number.isFinite(result)', 'result === 0'],
  [
    'x: float64',
    '1 <= x && x <= 16384',
    'float64',
    'Math.log2(x)',
    'implies(x === 1024, 9 < result && result < 11)',
    'result < 10',
  ],
  ['x: float64', 'x === 0.75', 'float64', 'Math.log2(x)', '-1 < result && result < 1', 'result >= 0'],
  ['x: float64', 'x === 1e150', 'float64', 'Math.pow(x, 3)', 'result >= 0', 'Number.isFinite(result)'],
  ['x: float64', 'x > 0', 'float64', 'Math.sinh(x)', 'result >= 0', 'result > x'],
  ['x: float64', '-709 <= x && x <= 709', 'float64', 'Math.sinh(x)', 'Number.isFinite(result)', 'result >= 0'],
  ['x: float64', '-5 <= x && x <= 5', 'float64', 'Math.cosh(x)', 'Number.isFinite(result) && result > 0', 'result > 1'],
  ['x: float64', 'x < 0', 'float64', 'Math.tanh(x)', '-1 <= result && result <= 0', '-1 < result'],
  ['x: float64', '0 <= x && x <= 9', 'float64', 'Math.asinh(x)', '0 <= result && result < 1000', 'result > 0'],
  ['x: float64', 'x === 1', 'float64', 'Math.acosh(x)', 'result === 0', 'result > 0'],
  ['x: float64', '-1 < x && x < 1', 'float64', 'Math.atanh(x)', 'Number.isFinite(result)', 'result < 1'],
  ['x: float64', 'x === 1', 'float64', 'Math.atanh(x)', 'result >= 0', 'Number.isFinite(result)'],
  ['x: float64', 'x <= 0', 'float64', 'Math.expm1(x)', '-1 <= result && result <= 0', '-1 < result'],
  ['x: float64', '0 <= x && x <= 9', 'float64', 'Math.log1p(x)', '0 <= result && result < 1000', 'result <= x'],
  ['x: float64', 'x === -1', 'float64', 'Math.log1p(x)', 'result === -Infinity', 'Number.isFinite(result)'],
  ['x: float64', 'x === 0', 'float64', 'Math.log(x)', 'result === -Infinity', 'Number.isFinite(result)'],
  ['x: float64', 'x === 0', 'float64', 'Math.log2(x)', 'result === -Infinity', 'Number.isFinite(result)'],
  ['x: float64', 'x === 0', 'float64', 'Math.log10(x)', 'result === -Infinity', 'Number.isFinite(result)'],
  ['', '', 'float64', 'Math.random()', '0 <= result && result < 1', 'result > 0'],
  ['', '', 'boolean', 'Math.random() < 1', 'result', '!result'],
  ['c: float64', '0 <= c && c <= 1', 'float64', 'Math.pow(c, 2.2)', '0 <= result && result <= 1', 'result < 1'],
  ['x: float64', 'x >= 0', 'float64', 'Math.pow(x, -1)', '(x !== 0 && result >= 0) || x === 0', 'result >= 0'],
  ['n: int', '0 <= n && n <= 300', 'float64', 'Math.pow(2, n)', '0.5 < result && result < 1e301', 'result >= 2'],
  ['x: float64', '', 'float64', 'Math.pow(x, 0)', 'result === 1', 'result > 1'],
  ['x: float64', 'x === x', 'float64', 'Math.pow(x, 1)', 'result === x', 'result !== 0'],
  ['x: float64', 'Number.isFinite(x)', 'float64', 'Math.pow(1, x)', 'result === 1', 'result === x'],
  ['x: float64', 'Number.isFinite(x)', 'float64', 'Math.pow(-1, x)', 'true', 'result === 1'],
  ['x: float64', '0 < x && x <= 9', 'float64', 'Math.log10(x)', 'Number.isFinite(result)', 'result >= 0'],
  ['x: float64', '0 <= x && x <= 9', 'float64', 'Math.log(x)', 'result <= 1000', 'Number.isFinite(result)'],
  [
    'x: float64',
    '0 <= x && x <= 700',
    'float64',
    'Math.exp(x)',
    'Number.isFinite(result) && result > 0',
    'result >= 1',
  ],
  ['x: float64', '-9 <= x && x <= 9', 'float64', 'Math.hypot(x, 3)', '0 <= result && result < 2e150', 'result >= 3'],
  ['y: float64', 'y > 0', 'float64', 'Math.atan2(y, 1)', '0 <= result && result < 2', 'result > 0'],
  ['x: float64', '0 <= x && x <= 1', 'float64', 'Math.acos(x)', '0 <= result && result < 2', 'result < 1.6'],
  ['x: float64', 'Number.isFinite(x)', 'float64', 'Math.tan(x)', 'Number.isFinite(result)', 'result < 1e16'],
  ['x: float64', '0 <= x && x <= 1.57', 'float64', 'Math.tan(x)', 'result >= 0', 'result > 0'],
  ['x: float64', '-1.57 <= x && x <= 0', 'float64', 'Math.tan(x)', 'result <= 0', 'result < 0'],
  ['x: float64', '-9 <= x && x <= 9', 'float64', 'Math.pow(x, 2)', 'result >= 0', 'result > 0'],
  ['x: float64', '-9 <= x && x <= 9', 'float64', 'Math.pow(x, 3)', 'Number.isFinite(result)', 'result >= 0'],
];

const buffers: Row[] = [
  ['v: DataView', 'v.byteLength >= 4', 'float32', 'v.getFloat32(v.byteLength - 4, true)', 'true', 'result >= 0'],
  ['v: DataView', 'v.byteLength >= 8', 'float64', 'v.getFloat64(0, false)', 'true', 'Number.isFinite(result)'],
  [
    'v: DataView',
    'v.byteLength >= 8',
    'bigint',
    'v.getBigInt64(0, true)',
    'result <= 9223372036854775807n',
    'result >= 0n',
  ],
  [
    'v: DataView',
    'v.byteLength >= 8',
    'bigint',
    'v.getBigUint64(0, true)',
    'result >= 0n',
    'result < 18446744073709551615n',
  ],
  ['b: SharedArrayBuffer', '', 'int', 'b.byteLength', 'result >= 0', 'result > 0'],
  ['b: ArrayBufferView', '', 'int', 'b.byteLength', 'result >= 0', 'result === b.byteOffset'],
  ['b: ArrayBufferView', '', 'int', 'b.buffer.byteLength', 'result >= 0', 'result === b.byteLength'],
  ['v: DataView', '', 'int', 'v.buffer.byteLength', 'result === v.buffer.byteLength', 'result >= v.byteLength'],
  ['m: RegExpExecArray', '', 'int', 'm.index', 'result >= 0', 'result > 0'],
  ['m: RegExpExecArray', '', 'string', 'm.input', 'result === m.input', 'result !== ""'],
];

for (const [type, sort, key, bytes, max] of [
  ['Float32Array', 'float32', 'float64', 4, 2251799813685247],
  ['Float64Array', 'float64', 'float64', 8, 1125899906842623],
  ['BigInt64Array', 'bigint', 'bigint', 8, 1125899906842623],
  ['BigUint64Array', 'bigint', 'bigint', 8, 1125899906842623],
] as const) {
  const a = `a: ${type}`;
  const search = `${a}, x: ${key}`;
  const weak = sort === 'bigint' ? 'result <= 18446744073709551615n' : 'true';
  const missing = key === 'bigint' ? 'x === 18446744073709551616n' : 'Number.isNaN(x)';
  buffers.push(
    [a, 'a.length > 0', sort, 'a.at(-1)', weak, `result === ${key === 'bigint' ? '0n' : '0'}`],
    [a, '', 'int', 'a.length * a.BYTES_PER_ELEMENT', `result <= ${max * bytes}`, 'result === a.byteLength'],
    [search, 'a.length === 0', 'boolean', 'a.includes(x)', '!result', 'result'],
    [search, missing, 'int', 'a.indexOf(x)', 'result === -1', 'result === 0'],
    [search, '', 'int', 'a.lastIndexOf(x)', '-1 <= result && result < a.length', 'result >= 0'],
  );
}

const dates: Row[] = [];
for (const zone of ['', 'UTC'])
  for (const [part, min, max] of [
    ['FullYear', -271821, 275760],
    ['Month', 0, 11],
    ['Date', 1, 31],
    ['Day', 0, 6],
    ['Hours', 0, 23],
    ['Minutes', 0, 59],
    ['Seconds', 0, 59],
    ['Milliseconds', 0, 999],
  ] as const) {
    const range = (low: number) => `Number.isNaN(result) || (${low} <= result && result <= ${max})`;
    dates.push(['d: Date', '', 'float64', `d.get${zone}${part}()`, range(min), range(min + 1)]);
  }
for (const [method, max] of [
  ['getTime', 8.64e15],
  ['valueOf', 8.64e15],
  ['getTimezoneOffset', 1560],
] as const)
  dates.push([
    'd: Date',
    '',
    'float64',
    `d.${method}()`,
    `Number.isNaN(result) || (-${max} <= result && result <= ${max})`,
    'result === result',
  ]);

// A text gives any number: NaN for '' or 'x', an infinity for 'Infinity', a negative zero for '-0', and digits past the
// safe integers.
const anyNumber = 'Number.isNaN(result) || (-Infinity <= result && result <= Infinity)';
const parsed: Row[] = [
  ['s: string', '', 'float64', 'parseFloat(s)', anyNumber, 'Number.isNaN(result) || Number.isFinite(result)'],
  ['s: string', '', 'float64', 'Number.parseFloat(s)', anyNumber, 'result === result'],
  ['s: string', '', 'float64', 'parseInt(s)', anyNumber, 'result === result'],
  ['s: string', '', 'float64', 'parseInt(s, 10)', anyNumber, 'Number.isNaN(result) || Number.isSafeInteger(result)'],
  ['s: string', '', 'float64', 'Number.parseInt(s, 16)', anyNumber, 'Number.isNaN(result) || result >= 0'],
  ['s: string', '', 'float64', 'parseFloat(s) - parseFloat(s)', 'true', 'result === 0'],
  ['s: string', 's === "1"', 'float64', 'parseFloat(s)', anyNumber, 'result === 1'],
  ['s: string', '', 'float64', 'Number(s)', anyNumber, 'result !== 0'],
  ['s: string', '', 'float64', 'Number(s)', anyNumber, 'Number.isNaN(result) || Number.isInteger(result)'],
  ['s: string', '', 'boolean', 'Number(s) === Number(s)', 'result || !result', 'result'],
];

function declare(name: string, [params, requires, sort, call]: Row, ensures: string) {
  return `function ${name}(${params}): ${sort}\n${requires && `  requires ${requires};\n`}  ensures ${ensures};\n{ return ${call}; }\n`;
}

test.each([
  ['Math', math],
  ['buffers and searches', buffers],
  ['Date', dates],
  ['parseFloat, parseInt and Number of a string', parsed],
])('%s contracts prove what they say and no more', async (_area, rows) => {
  const file = join(dir, 'rows.vts');
  writeFileSync(
    file,
    rows.map((row, i) => declare('good' + i, row, row[4]) + declare('bad' + i, row, row[5])).join(''),
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(rows.map((_, i) => 'good' + i));
  expect(report.diagnostics.map((d) => d.message)).toEqual(rows.map(() => 'Postcondition failed'));
});

test('rejects calls outside the domain, past the end or without a byte order', async () => {
  const file = join(dir, 'domain.vts');
  const calls = {
    'Math.acosh(0.5)': 'Precondition failed calling Math.acosh',
    'Math.atanh(1.5)': 'Precondition failed calling Math.atanh',
    'Math.log1p(-2)': 'Precondition failed calling Math.log1p',
    'Math.pow(1, Infinity)': 'Precondition failed calling Math.pow',
    'Math.pow(1, NaN)': 'Precondition failed calling Math.pow',
    'Math.pow(NaN, 2)': 'Precondition failed calling Math.pow',
    'Math.pow(NaN, 1)': 'Precondition failed calling Math.pow',
    'v.getFloat32(v.byteLength - 3, true)': 'Precondition failed calling DataView.getFloat32',
    'v.getFloat64(v.byteLength - 7, true)': 'Precondition failed calling DataView.getFloat64',
    'v.getFloat64(-1, true)': 'Precondition failed calling DataView.getFloat64',
    'a.at(a.length)': 'Precondition failed calling Float64Array.at',
  };
  const source = Object.keys(calls).map(
    (call, i) =>
      `function f${i}(v: DataView, a: Float64Array): float64\n  requires v.byteLength >= 8;\n{ return ${call}; }`,
  );
  writeFileSync(file, source.join('\n'));
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Object.values(calls));

  writeFileSync(file, 'function big(v: DataView): float64\n  requires v.byteLength >= 8;\n{ return v.getFloat64(0); }');
  expect((await verify([file])).diagnostics[0]?.message).toBe('Invalid argument count for DataView.getFloat64');
});

test('reads a string as a number only in code, from a string, with the global functions', async () => {
  const file = join(dir, 'parsed.ts');
  const check = async (source: string) => {
    writeFileSync(file, source);
    const report = await verify([file]);
    return { ...report, messages: report.diagnostics.map((d) => d.message) };
  };
  const body = (contract: string, code: string, params = 's: string') =>
    `/** ${contract} */\nexport function f(${params}): number {\n  ${code}\n}\n`;

  const plain = await check(
    body('@ensures result >= 0', 'const n = Number(s);\n  return n >= 0 ? parseInt(s, 10) >= 0 ? n : 0 : 0;'),
  );
  expect(plain.messages).toEqual([]);
  expect(plain.verified).toEqual(['f']);
  // A string runs no code in a conversion, so nothing throws.
  expect(plain.mayThrow ?? []).toEqual([]);

  // A contract has no name for the number that a text gives.
  for (const call of ['parseFloat(s)', 'parseInt(s, 10)', 'Number.parseFloat(s)', 'Number(s)']) {
    const report = await check(body(`@ensures result === ${call} || result !== result`, `return ${call};`));
    expect(report.verified, call).toEqual([]);
    expect(report.messages, call).toHaveLength(1);
  }

  // Anything but a string has its own text first, and an object runs code for it.
  for (const [params, code] of [
    ['s: unknown', 'return parseFloat(s as string);'],
    ['s: string | undefined', 'return parseFloat(s as string);'],
    ['s: string, r: string', 'return parseInt(s, r as unknown as number);'],
  ] as const) {
    const report = await check(body('@ensures true', code, params));
    expect(report.verified, code).toEqual([]);
    expect(report.messages, code).not.toEqual([]);
  }

  // A string that can be missing converts as in JavaScript: null gives 0 and undefined gives NaN.
  for (const [type, claim, wrong] of [
    ['string | null', 's !== null || result === 0', 's !== null || result !== 0'],
    ['string | undefined', 's !== undefined || result !== result', 's !== undefined || result === 0'],
  ] as const) {
    expect((await check(body('@ensures ' + claim, 'return Number(s);', 's: ' + type))).verified, type).toEqual(['f']);
    const bad = await check(body('@ensures ' + wrong, 'return Number(s);', 's: ' + type));
    expect(bad.verified, type).toEqual([]);
    expect(bad.messages, type).toEqual(['Postcondition failed']);
  }

  // Another function of the same name is that function, with its own result.
  const local = 'const parseInt = (x: string): number => (x === "" ? 1 : 1);\n  return parseInt(s);';
  expect((await check(body('@ensures result === 1', local))).verified).toEqual(['f']);
  const alias = await check(
    'const parseFloat = Math.max;\n' + body('@ensures result === 2', 'return parseFloat(1, 2);', ''),
  );
  expect(alias.verified).toEqual(['f']);

  // A constant for the global function is that function: any number, and a new one for each call.
  for (const name of ['parseFloat', 'parseInt', 'Number.parseFloat']) {
    const good = await check(
      `const p = ${name};\n` + body('@ensures result >= 0', 'const n = p(s);\n  return n >= 0 ? n : 0;'),
    );
    expect(good.messages, name).toEqual([]);
    expect(good.verified, name).toEqual(['f']);
    // '-1' breaks the first claim and 'x' the second. Two calls give unrelated values in a proof.
    for (const [claim, code] of [
      ['result >= 0', 'return p(s);'],
      ['result === result', 'return p(s);'],
      ['result === 0', 'return p(s) - p(s);'],
    ] as const) {
      const bad = await check(`const p = ${name};\n` + body('@ensures ' + claim, code));
      expect(bad.verified, name + claim).toEqual([]);
      expect(bad.messages, name + claim).toEqual(['Postcondition failed']);
    }
    const patched = await check(
      `globalThis.${name.replace('Number.', '')} = () => 1;\nconst p = ${name};\n` +
        body('@ensures true', 'return p(s);'),
    );
    expect(patched.verified, name).toEqual([]);
    expect(patched.messages.join(' '), name).toMatch(/may be replaced/);
  }
  // A local function of that name is not the global one.
  const shadow = await check(
    'const parseFloat = (x: string): number => (x === "" ? 1 : 1);\nconst p = parseFloat;\n' +
      body('@ensures true', 'return p(s);'),
  );
  expect(shadow.verified).toEqual(['parseFloat']);
  expect(shadow.messages).not.toEqual([]);

  // Code that replaces the global function leaves no meaning for the call.
  for (const patch of ['globalThis.parseFloat = () => 1;', 'Number.parseFloat = () => 1;']) {
    const report = await check(patch + '\n' + body('@ensures true', 'return parseFloat(s);'));
    expect(report.verified, patch).toEqual([]);
    expect(report.messages.join(' '), patch).toMatch(/may be replaced/);
  }
});

test('never assumes that two reads of a changing value agree', async () => {
  const file = join(dir, 'reads.vts');
  const pairs = ['Math.random() === Math.random()', 'd.getHours() === d.getHours()'];
  writeFileSync(
    file,
    pairs.map((e, i) => `function f${i}(d: Date): boolean\n  ensures result;\n{ return ${e}; }`).join('\n'),
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(pairs.length);
});

test('emits a weekday column for valid and invalid dates', async () => {
  const { outputs, diagnostics } = await compile(['examples/platform/dates.vts']);
  expect(diagnostics).toEqual([]);
  const { weekdayColumn } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect([4, 5, 11].map((day) => weekdayColumn(new Date(2026, 0, day)))).toEqual([6, 0, 6]);
  expect(weekdayColumn(new Date(NaN))).toBe(-1);
});

// Run every declared method and field against this engine. This can only find
// a wrong contract. The guarantees themselves come from the specification.
test('contracts hold for the host on boundary and random inputs', () => {
  let seed = 20240607;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const bytes = new Uint8Array(64).map(() => random() * 256);
  const { buffer } = bytes;
  const typed = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array];
  const floats = [Float32Array, Float64Array, BigInt64Array, BigUint64Array];
  const receivers: Record<string, unknown[]> = {
    Math: [Math],
    NumberConstructor: [Number],
    DateConstructor: [Date],
    TemporalZonedDateTime: Array.from(
      { length: 7 },
      (_, day) => new Temporal.ZonedDateTime(BigInt(day) * 86400000000000n, 'UTC'),
    ),
    ArrayBuffer: [buffer, new ArrayBuffer(0)],
    SharedArrayBuffer: [new SharedArrayBuffer(8), new SharedArrayBuffer(0)],
    ArrayBufferView: [new DataView(buffer, 3), bytes],
    DataView: [new DataView(buffer), new DataView(buffer, 5, 8), new DataView(buffer, 64)],
    RegExpExecArray: [/b/.exec('ab')!, /^/.exec('')!],
    Date: [NaN, 0, -1, 8.64e15, -8.64e15, 951782400000, 1e12, -62198755200000].map((t) => new Date(t)),
  };
  for (let i = 0; i < 200; i++) receivers.Date!.push(new Date((random() - 0.5) * 2 * 8.64e15));
  for (const type of [...typed, ...floats])
    receivers[type.name] = [new type(buffer), new type(buffer, 8, 2), new type()];
  (receivers.Float64Array![0] as Float64Array).set([NaN, -0, Infinity, 1.5]);

  const integers = [0, -0, 1, -1, 2, 7, 8, 56, 60, 63, 64, 255, 256, 2 ** 31, 2 ** 32, -(2 ** 53) + 1, 2 ** 53 - 1];
  const reals = [
    ...integers,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    1 - 2 ** -53,
    1 + 2 ** -52,
    -1 + 2 ** -53,
    2 ** -1022,
    Math.PI / 2,
    Math.PI,
    709,
    -709,
    710,
    -700,
    1e150,
    300,
    1.5,
    0.5,
    -0.5,
    3,
    10,
    1e100,
    -1e150,
    1e-8,
    -1e-8,
    -1 - 2 ** -52,
  ];
  const sample = (type: string): unknown => {
    if (type === 'boolean') return random() < 0.5;
    if (type === 'string')
      return ['', 'x', '-0', 'Infinity', '0x1f', ' 12px', '1e400', '9007199254740993', '-.5e-3'][
        Math.floor(random() * 9)
      ];
    if (type === 'bigint')
      return [0n, -1n, 2n ** 63n, 2n ** 64n, 2n ** 64n - 1n, -(2n ** 63n), 5n][Math.floor(random() * 7)];
    const pool = /^(int|uint|NonNeg)/.test(type) ? integers : reals;
    if (random() < 0.7) return pool[Math.floor(random() * pool.length)];
    if (pool === integers) return Math.floor(random() * 80) - 40;
    return (random() - 0.5) * 10 ** (random() * 8 - 4);
  };
  const domains: Record<string, (x: number) => boolean> = {
    int: Number.isSafeInteger,
    NonNegativeInteger: (x) => Number.isSafeInteger(x) && x >= 0,
    uint8: (x) => Number.isInteger(x) && x >= 0 && x <= 255,
    uint32: (x) => Number.isInteger(x) && x >= 0 && x <= 4294967295,
    float32: (x) => Object.is(Math.fround(x), x),
    float64: (x) => typeof x === 'number',
    FiniteNumber: Number.isFinite,
    boolean: (x: unknown) => typeof x === 'boolean',
    bigint: (x: unknown) => typeof x === 'bigint',
    string: (x: unknown) => typeof x === 'string',
    ArrayBuffer: (x: unknown) => x instanceof ArrayBuffer || x instanceof SharedArrayBuffer,
  };
  const checked: string[] = [];
  for (const file of contractFiles('es')) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    for (const node of source.statements.filter(ts.isInterfaceDeclaration))
      for (const member of node.members) {
        const tags = ts.getJSDocTags(member);
        if (tags.some((t) => /^(intrinsic|reads)$/.test(t.tagName.text)) || !member.name) continue;
        const key = member.name.getText();
        const name = node.name.text + '.' + key;
        const params = ts.isMethodSignature(member) ? member.parameters : [];
        const names = params.map((p) => p.name.getText());
        const types = params.map((p) => p.type!.getText());
        const required = params.filter((p) => !p.questionToken).length;
        const result = domains[(member as ts.PropertySignature).type!.getText()]!;
        expect(result, name).toBeDefined();
        const clauses = (kind: string) =>
          tags
            .filter((t) => t.tagName.text === kind)
            .map((t) => new Function(...names, 'result', 'return ' + expandLimits(String(t.comment))));
        const requires = clauses('requires');
        const ensures = clauses('ensures');
        const range = tags.find((t) => t.tagName.text === 'range')?.comment;
        const [min, max] = range ? String(range).split(' ').map(Number) : [-Infinity, Infinity];
        let calls = 0;
        for (const receiver of receivers[node.name.text]! as Record<string, (...args: unknown[]) => number>[])
          for (let i = 0; i < (node.name.text === 'Date' ? 1 : params.length ? 3000 : 50); i++) {
            const args = types.map(sample).slice(0, i % 2 ? required : undefined);
            if (!args.every((x, j) => domains[types[j]!]!(x as number))) continue;
            if (!requires.every((clause) => clause.apply(receiver, args))) continue;
            calls++;
            const value = ts.isMethodSignature(member) ? receiver[key]!(...args) : (receiver[key] as unknown as number);
            const holds =
              result(value) &&
              ensures.every((clause) =>
                clause.apply(receiver, [...args, ...Array(params.length - args.length), value]),
              );
            if (!holds || (range && !(min! <= value && value <= max!)))
              throw new Error(`${name}(${args.join(', ')}) returned ${value}`);
          }
        expect(calls, name).toBeGreaterThan(10 * Number(params.length > 0));
        checked.push(name);
      }
  }
  expect(checked).toContain('Math.pow');
  expect(new Set(checked).size).toBe(checked.length);
});

test('an integer guard and bounds narrow a calculated number to a byte', async () => {
  const file = join(dir, 'parsed-byte.ts');
  const guard = '!Number.isInteger(n) || n < 0 || n > 255';
  const check = async (condition: string, source = 'parseInt(s, 10)') => {
    writeFileSync(
      file,
      `import type { uint8 } from '@verifyscript/core';
      export function narrow(s: string): uint8 {
        const n = ${source};
        if (${condition}) return 0;
        const b: uint8 = n;
        return b;
      }`,
    );
    return verify([file]);
  };
  for (const source of ['parseInt(s, 10)', 'parseFloat(s)', 'Number(s)', 'Math.random() * 300']) {
    const report = await check(guard, source);
    expect(report.diagnostics, source).toEqual([]);
    expect(report.verified).toEqual(['narrow']);
  }
  for (const condition of ['n < 0 || n > 255', guard.replace('255', '256'), guard.replace('< 0', '< -1')]) {
    expect((await check(condition)).verified).toEqual([]);
  }
});

test('Number conversion of primitive unions cannot throw', async () => {
  const file = join(dir, 'union-number.ts');
  writeFileSync(
    file,
    ['number', 'boolean', 'bigint']
      .map(
        (type, i) =>
          `/** @ensures true */
    export function convert${i}(x: string | ${type}): number { return Number(x); }`,
      )
      .join('\n'),
  );
  const report = await verify([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.mayThrow ?? []).toEqual([]);
});

test('a saved typeof guard can prove Number cannot run user code or throw', async () => {
  const file = join(dir, 'guarded-number.ts');
  writeFileSync(
    file,
    `/** @ensures true */
    export function guarded(x: unknown): number {
      const t = typeof x;
      if (t === 'string') return Number(x);
      return 0;
    }
    /** @ensures true */
    export function other(x: unknown): number {
      const t = typeof x;
      return 'string' !== t ? 0 : Number(x);
    }`,
  );
  const report = await verify([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['guarded', 'other']);
  expect(report.mayThrow ?? []).toEqual([]);
  writeFileSync(
    file,
    `/** @ensures true */
    export function stale(x: unknown, y: unknown): number {
      const t = typeof x;
      x = y;
      if (t === 'string') return Number(x);
      return 0;
    }`,
  );
  expect((await verify([file])).verified).toEqual([]);
});
