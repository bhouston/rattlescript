import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import * as markers from '../packages/core/src/annotations.js';
import { contexts, getContext } from '../packages/ir/src/engine.js';
import { verify, type Options } from '../packages/core/src/verify.js';
import { sharedContext } from '../packages/ir/tests/shared-context.js';

// Compare the meaning of every built-in operation with Node. Each case pins the
// inputs, evaluates the body in Node, then asks for two proofs: that the result
// is Node's value, which must verify, and that it is not, which must never.
type Value = number | bigint | string | boolean | number[];
type Row = [params: string, inputs: Value[][], bodies: string[]];

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-js-semantics-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function save(code: string) {
  const path = join(dir, ++index + '.js');
  writeFileSync(path, code);
  return path;
}

function literal(value: Value): string {
  if (typeof value === 'bigint') return value + 'n';
  if (typeof value === 'string')
    return '"' + value.replace(/[^]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '"';
  return Object.is(value, -0) ? '-0' : String(value);
}
function equals(term: string, value: Value, strict: boolean) {
  return typeof value === 'number' && !strict
    ? `Object.is(${term}, ${literal(value)})`
    : `${term} === ${literal(value)}`;
}
function pin(name: string, value: Value, strict: boolean): string[] {
  if (!Array.isArray(value)) return [equals(name, value, strict)];
  return [`${name}.length === ${value.length}`, ...value.map((x, i) => equals(`${name}[${i}]`, x, strict))];
}

/** `strict` compares with ===, for the safe-integer mode without Object.is. */
async function compare(rows: Row[], options: Options = {}, strict = false) {
  let code = '';
  const cases = new Map<string, { text: string; wrong: boolean }>();
  for (const [params, inputs, bodies] of rows) {
    const names = params.split(', ').map((p) => p.split(': ') as [string, string]);
    for (const [b, text] of bodies.entries()) {
      const body = text.includes('return ') ? text : `return ${text};`;
      const run = new Function(...names.map(([name]) => name), body);
      for (const [i, args] of inputs.entries()) {
        const value = run(...args) as Value;
        const claim = equals('result', value, strict);
        // Every input gets a wrong claim for half of the bodies, to save time.
        for (const wrong of (b + i) % 2 ? [false] : [false, true]) {
          const name = `f${cases.size}`;
          cases.set(name, { text: `${text} (${args.map(literal).join(', ')}) = ${literal(value)}`, wrong });
          code += `/**
${names.map(([p, type]) => ` * @param {${type}} ${p}\n`).join('')} * @returns {${typeof value}}
 * @requires ${names.flatMap(([p], k) => pin(p, args[k]!, strict)).join(' && ')}
 * @ensures ${wrong ? `!(${claim})` : claim}
 */
export function ${name}(${names.map(([p]) => p).join(', ')}) {
${body}
}
`;
        }
      }
    }
  }
  const { verified } = await verify([save(code)], options);
  const passed = new Set(verified);
  const list = (wrong: boolean, verifies: boolean) =>
    [...cases].filter(([name, c]) => c.wrong === wrong && passed.has(name) === verifies).map(([, c]) => c.text);
  expect({ falseProofs: list(true, true), unproved: list(false, false) }).toEqual({ falseProofs: [], unproved: [] });
}

const max = Number.MAX_SAFE_INTEGER;
const one = <T extends Value>(values: T[]) => values.map((x) => [x]);
const floats = one([0, -0, NaN, Infinity, -Infinity, 5e-324, -0.5, 2.5, -2.5, 0.49999999999999994, 2 ** 53, 16777217]);
const floatPairs = [
  [0, -0],
  [-0, 0],
  [-0, -0],
  [NaN, 1],
  [1, NaN],
  [Infinity, -Infinity],
  [Infinity, 0],
  [1, -0],
  [0.1, 0.2],
  [2 ** 53, 1],
  [-5e-324, 0.5],
  [1e308, 1e308],
];
const integers = one([0, -0, 1, -3, 31, 2 ** 31, -(2 ** 31) - 1, 2 ** 32 + 1, max, -max]);
const integerPairs = [
  [0, 1],
  [-0, 1],
  [0, -5],
  [-0, -1],
  [7, 2],
  [-7, 2],
  [7, -2],
  [-1, 3],
  [max, -1],
  [max - 1, max],
  [1, max],
  [5, 5],
];
const number: Row[] = [
  [
    'x: number',
    floats,
    [
      '-x',
      'x === 0',
      'x !== 0',
      'x == 1',
      'x || 5.5',
      'x * x',
      'x * 0',
      'x + 0',
      '0 - x',
      'x / 1',
      '1 - x',
      'x * 0.5',
      'x % 1',
      'x % 1 === 0',
      'x - x',
      'x / x',
      'Math.abs(x)',
      'Math.sign(x)',
      'Math.floor(x)',
      'Math.ceil(x)',
      'Math.trunc(x)',
      'Math.round(x)',
      'Math.fround(x)',
      'Number.isNaN(x)',
      'Number.isFinite(x)',
      'Number.isInteger(x)',
      'Number.isSafeInteger(x)',
      // The engine answers these from facts it tracks about the term.
      'x * x >= 0',
      'x * x <= 1',
      '1 - Math.min(x, 1) >= 0',
      'Math.abs(Math.min(Math.max(x, -1), 1)) <= 1',
      'Number.isNaN(x * x + x * x)',
      'Number.isNaN(x / Infinity)',
      'Number.isNaN(x - Infinity)',
      'x !== 0 || Object.is(x * -3, 0)',
      'x === 0 && Object.is(1 - x, 1)',
      'x * (x > 0 ? 3 : 1)',
      'let y = x; y++; y *= 3; y -= 0.1; y /= 7; return y;',
    ],
  ],
  [
    'x: number, y: number',
    floatPairs,
    [
      'x + y',
      'x - y',
      'x * y',
      'x / y',
      'x < y',
      'x <= y',
      'x > y',
      'x >= y',
      'x === y',
      'x !== y',
      'Object.is(x, y)',
      'Math.min(x, y)',
      'Math.max(x, y)',
      'Number.isNaN(x / y)',
      'Number.isNaN(x - y)',
      'Math.round(x / y)',
    ],
  ],
];
const integer: Row[] = [
  [
    'x: int',
    integers,
    [
      '-x',
      'x - 0',
      'x * 0',
      'x >> 0',
      'x >> 1',
      'x >> 33',
      'x >>> 0',
      'x >>> 31',
      'x & 5',
      'x & 2147483647',
      'x % 3',
      'x % 4294967296',
      'x / 3',
      'x * 0.5',
      'x / 4 * 4',
      'x * 0.25 < 1',
      'Object.is(x / 2, -0)',
      'Number.isInteger(x / 2)',
      'Number.isSafeInteger(x * 4.0)',
      'Math.abs(x)',
      'Math.sign(x)',
      'Math.round(x)',
      'Math.fround(x)',
      'Math.min(x, 0)',
      'Math.max(x, -0)',
      'Math.min(x, 0.5)',
      'Math.floor(x / 3)',
      'Math.ceil(x / 7)',
      'Math.trunc(x / 2)',
      'Math.round(x / 2)',
      'Math.round(x / 4294967296)',
    ],
  ],
  [
    'x: int, y: int',
    integerPairs,
    [
      'x % y',
      'x / y',
      'x < y',
      'x >= y',
      'x === y',
      'Object.is(x, y)',
      'Math.min(x, y)',
      'Math.max(x, y)',
      'Math.floor(x / y)',
      'Math.ceil(x / y)',
      'Math.trunc(x / y)',
      'x > y ? x : y',
    ],
  ],
  ['x: int, y: int', integerPairs.slice(0, 8), ['x + y', 'x - y', 'x * y']],
  [
    'x: int, y: number',
    [
      [0, -0],
      [max, 2 ** 53],
      [1, NaN],
      [-0, 0.5],
    ],
    ['x + y', 'x < y', 'x === y', 'Math.max(x, y)', 'x === 0 ? y : x'],
  ],
];

test.each<[string, Options]>([
  ['mixed', {}],
  ['float64', { numericMode: 'float64' }],
  ['isolated', { isolated: true }],
])('number operations match Node (%s)', { timeout: 120000 }, async (mode, options) => {
  // The other modes share the engine and differ only in lowering.
  const every = mode === 'mixed' ? 1 : 4;
  const sample = (rows: Row[]) =>
    rows.map(([params, inputs, bodies]): Row => [params, inputs.filter((_, i) => i % every === 0), bodies]);
  await compare(sample([...number, ...integer]), options);
});

test('subtracting a comparison on either side matches Node', async () => {
  await compare([
    [
      'x: number, y: number',
      [
        [2, 1],
        [1, 2],
        [-0, 0],
      ],
      ['x - (x > y)', '(x === y) - x'],
    ],
  ]);
});

test('safe-integer, bigint and boolean operations match Node', { timeout: 120000 }, async () => {
  const bigints = [
    [7n, 2n],
    [-7n, 2n],
    [7n, -2n],
    [-7n, -2n],
    [0n, 5n],
    [2n ** 64n, 3n],
  ];
  const booleans = [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ];
  const other: Row[] = [
    ['x: bigint, y: bigint', bigints, ['-x', 'x + y', 'x - y', 'x * y', 'x / y', 'x % y', 'x < y', 'x === y']],
    ['x: boolean, y: boolean', booleans, ['!x', 'x && y', 'x || y', 'x === y', 'x !== y', 'x ? y : !y']],
  ];
  await compare(other);
  const [[, , unary], [, , binary], [, , arithmetic]] = integer as [Row, Row, Row];
  const exact = (bodies: string[]) =>
    bodies.filter((b) => !/Object|Number|\.\d|\bround\(x\)|fround|^x \/|x \/ 4 /.test(b));
  await compare(
    [
      ...other,
      ['x: number', integers, exact(unary)],
      ['x: number, y: number', integerPairs, exact(binary)],
      ['x: number, y: number', integerPairs.slice(0, 8), arithmetic],
    ],
    { numericMode: 'safe-integer' },
    true,
  );
});

test('string operations match Node', { timeout: 120000 }, async () => {
  const pairs = [
    ['', ''],
    ['a', ''],
    ['', 'a'],
    ['abab', 'ab'],
    ['aaa', 'aa'],
    ['Z', 'a'],
    ['10', '9'],
    ['a', 'ab'],
    ['\u{1f600}', '\uffff'],
    ['\u{1f600}', '\ude00'],
    ['e\u0301', '\u00e9'],
    ['a\0', 'a'],
    ['\\u0041', 'A'],
  ];
  const positions = [-0, 1, -1, 4, -5, 2 ** 32].flatMap((i) => [
    ['abcd', i],
    ['a\u{1f600}b', i],
  ]);
  await compare([
    ['x: string', one(['', 'a', '\u{1f600}', '\ud83d', '\n', '\\', '"']), ['x.length', 'x + "\\ude00"', '`<${x}>`']],
    ['x: int', one([0, -0, -12]), ['String(x)', 'x + "a"']],
    ['x: bigint', one([0n, -1n, 12n]), ['`${x}`']],
    [
      'x: string, y: string',
      pairs,
      [
        'x + y',
        'x === y',
        'x < y',
        'x <= y',
        'x > y',
        'x >= y',
        'x.indexOf(y)',
        'x.indexOf(y, 1)',
        'x.indexOf(y, 99)',
        'x.includes(y)',
        'x.includes(y, 1)',
        'x.startsWith(y)',
        'x.startsWith(y, 1)',
        'x.endsWith(y)',
        'x.endsWith(y, 1)',
        'x.replace(y, "-")',
      ],
    ],
    [
      'x: string, i: int',
      positions,
      [
        'x.charAt(i)',
        'x.slice(i)',
        'x.slice(i, -1)',
        'x.slice(-2, i)',
        'x.substring(i)',
        'x.substring(1, i)',
        'x.indexOf("", i)',
        'x.includes("b", i)',
        'x.startsWith("b", i)',
        'x.endsWith("b", i)',
      ],
    ],
    [
      'x: string, i: int',
      [
        ['a\ud83d', 0],
        ['a\ud83d', 1],
        ['a', -0],
      ],
      ['x[i]', 'x.charCodeAt(i)'],
    ],
  ]);
});

test('regular expressions match Node', { timeout: 120000 }, async () => {
  const subjects = one([
    '',
    'a',
    'b\na',
    'K',
    '\u212a',
    '\u017f',
    '\ud83d',
    '\u{1f600}',
    '\ufeff',
    '\u2028',
    '-',
    'aab',
  ]);
  await compare([
    [
      'x: string',
      subjects,
      [
        '/a/',
        '/^a$/',
        '/^$/',
        '/^a|b$/',
        '/^.$/',
        '/^.$/s',
        '/^a$/m',
        '/^$/m',
        '/^k$/i',
        '/^s$/i',
        '/^\\w$/i',
        '/^\\W$/i',
        '/^[^k]$/i',
        '/^\\s$/',
        '/^\\S$/',
        '/^\\D$/',
        '/^[^]$/',
        '/[]/',
        '/^[a-]$/',
        '/^[\\ud83d\\ude00]+$/',
        '/^\u{1f600}$/',
        '/^a{2}/',
        '/^a{0}$/',
        '/^(?:a?){2,3}$/',
        '/^(a|b)*?$/',
      ].map((regex) => regex + '.test(x)'),
    ],
  ]);
});

test('arrays, Map and Set match Node', { timeout: 120000 }, async () => {
  const set = '/** @type {Set<number>} */ const s = new Set();\n';
  const map = '/** @type {Map<number, number>} */ const m = new Map();\n';
  await compare([
    [
      'a: readonly number[]',
      one([[], [-0], [NaN], [NaN, 1, -2]]),
      [
        'a.length',
        'a.every((v) => v > 0)',
        'a.some((v) => Object.is(v, -0))',
        'a.findIndex((v) => v === 0)',
        'a.findIndex((v, i) => i === 1)',
        'const b = a.map((v) => v * 2); return b.length > 0 ? b[b.length - 1] : 7;',
        'const b = a.filter((v) => v > 0); return b.length > 0 ? b[0] : 7;',
      ],
    ],
    [
      'x: number, y: number',
      [
        [0, -0],
        [-0, 0],
        [NaN, NaN],
        [1, 2],
      ],
      [
        'const a = [x, y]; a[0] = y; return a[0];',
        'const a = [x]; a.push(y, x); return a[2];',
        set + 's.add(x); return s.has(y);',
        set + 's.add(x); s.add(y); return s.size;',
        set + 's.add(x); s.delete(y); return s.size;',
        set + 's.add(x); s.clear(); return s.has(x);',
        map + 'm.set(x, 1); m.set(y, 2); return m.get(x) ?? 9;',
        map + 'm.set(x, x); return m.get(y) ?? 9;',
        map + 'm.set(x, y); m.delete(y); return m.size;',
      ],
    ],
  ]);
});

// Node returns undefined, NaN or a rounded value here, so nothing may verify.
test('quantifiers and error budgets match their runtime versions', { timeout: 120000 }, async () => {
  const names = ['exists', 'forall', 'withinAbsolute', 'withinMidpoint', 'withinRelative', 'withinUlps'] as const;
  const at = (kind: string, lo: string, hi: string, body: string) => `${kind}(${lo}, ${hi}, (i) => ${body})`;
  const claims = [
    ...['forall', 'exists'].flatMap((kind) => [
      at(kind, '1', '1', 'i === 5'),
      at(kind, '2', '0', 'i === 5'),
      at(kind, '-0', '1', 'Object.is(i, -0)'),
      at(kind, '-0', '1', 'Object.is(i, 0)'),
      at(kind, '0', '3', 'i < 2'),
      at(kind, '0', '3', 'i <= 3'),
      at(kind, '0', '3', 'i === 3'),
    ]),
    'withinUlps(0, -0, 1)',
    'withinUlps(1, 1.0000000000000002, 1)',
    'withinUlps(1, 1.0000000000000004, 1)',
    'withinUlps(5e-324, -5e-324, 1)',
    'withinUlps(Infinity, 1.7976931348623157e308, 1)',
    'withinUlps(NaN, NaN, 1)',
    'withinAbsolute(0.3, 0.2, 0.1)',
    'withinAbsolute(1.7e308, -1.7e308, 1e308)',
    'withinRelative(1.1, 1, 0.1)',
    'withinRelative(0, 0, 0.1)',
    'withinMidpoint(0.5, 0, 1, 0)',
    'withinMidpoint(Infinity, 1.7e308, 1.7e308, 1)',
    'withinMidpoint(0, 5e-324, 0, 5e-324)',
  ];
  // oxlint-disable-next-line import/namespace -- markers are picked by name
  const truth = claims.map((claim) => new Function(...names, `return ${claim}`)(...names.map((n) => markers[n])));
  const code = claims.flatMap((claim, i) =>
    [claim, `!${claim}`].map(
      (c, k) => `/** @returns {number}\n * @ensures ${c} */\nexport function f${i}_${k}() { return 0; }\n`,
    ),
  );
  const { verified } = await verify([
    save(`import { ${names.join(', ')} } from '@verifyscript/core';\n${code.join('')}`),
  ]);
  expect(verified.toSorted()).toEqual(truth.map((value, i) => `f${i}_${value ? 0 : 1}`).toSorted());
});

test('operations outside the model never verify', async () => {
  const calls: [params: string, facts: string, body: string][] = [
    ['x: string, i: int', 'x === "ab" && i === 2', 'x.charCodeAt(i)'],
    ['x: string, i: int', 'x === "ab" && i === -1', 'x[i]'],
    ['a: readonly number[], i: int', 'a.length === 2 && i === 2', 'a[i]'],
    ['a: readonly number[], i: number', 'a.length === 2 && i === 0.5', 'a[i]'],
    ['x: int', 'x === 9007199254740991', 'x + 1'],
    ['x: int', 'x === 4503599627370497', 'x * 2'],
    ['x: number', 'x === 0.5', 'x.toString()'],
    ['x: number', 'x === 9007199254740992', 'x.toString()'],
    ['x: string, i: number', 'x === "ab" && i === 0.5', 'x.charAt(i)'],
    ['x: int, y: int', 'x === 1 && y === 0', 'x % y'],
    ['x: int, y: int', 'x === 1 && y === 0', 'Math.floor(x / y)'],
    ['x: bigint, y: bigint', 'x === 1n && y === 0n', 'x / y'],
    ...['g', 'y', 'd'].map((flag): [string, string, string] => ['x: string', 'x === "a"', `/a/${flag}.test(x)`]),
    ...['/(?:a\\b)*/', '/a(?<=ba)/', '/(?<n>a)/', '/\\cJ/', '/[\\d-z]/', '/(?:^a)*/'].map(
      (regex): [string, string, string] => ['x: string', 'x === "a"', regex + '.test(x)'],
    ),
  ];
  const type = (body: string) =>
    body.includes('.test(')
      ? 'boolean'
      : /charAt|x\[|String/.test(body)
        ? 'string'
        : body === 'x / y'
          ? 'bigint'
          : 'number';
  const code = calls.map(([params, facts, body], i) => {
    const names = params.split(', ').map((p) => p.split(': '));
    return `/**
${names.map(([p, t]) => ` * @param {${t}} ${p}\n`).join('')} * @returns {${type(body)}}
 * @requires ${facts}
 * @ensures true
 */
export function f${i}(${names.map(([p]) => p).join(', ')}) { return ${body}; }
`;
  });
  const { verified, diagnostics } = await verify([save(code.join(''))]);
  expect(verified).toEqual([]);
  expect(diagnostics).toHaveLength(calls.length);
});

// 9006548569292648 / 4294967297 is just below 2097000.5, but binary64 rounds the
// quotient up to it. Bitwise power-of-two tests see only the low 32 bits.
test('rounds only quotients by a power of two exactly', async () => {
  const x = 9006548569292648;
  expect(Math.round(x / 4294967297)).toBe(2097001);
  const source = (divisor: string, value: number) => `/** @param {int} x
 * @returns {number}
 * @requires x === ${x}
 * @ensures result === ${value} */
export function f(x) { return Math.round(x / ${divisor}); }
`;
  for (const divisor of ['4294967297', '12884901888'])
    expect((await verify([save(source(divisor, 2097000))])).verified).toEqual([]);
  for (const divisor of ['4294967296', '4503599627370496', '3'])
    expect((await verify([save(source(divisor, Math.round(x / Number(divisor))))])).verified).toEqual(['f']);
});

const sum = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `/** @param {number} x
 * @param {number} y
 * @returns {number}
 * @requires x >= ${i} && x <= ${i + 9} && y >= 0 && y <= 1
 * @ensures result ${i % 2 ? '<' : '<='} ${i + 10} */
export function f${i}(x, y) { return x + y; }
`,
  ).join('');

// Z3 is not thread safe. Overlapping runs used to corrupt its memory.
test('concurrent runs do not share solver state', { timeout: 120000 }, async () => {
  const files = [1, 2, 3].map(() => save(sum(4)));
  const reports = await Promise.all(files.map((file) => verify([file])));
  for (const report of reports) expect(report.verified).toEqual(['f0', 'f2']);
});

test('an unexpected solver error rejects the run and discards the solver', async () => {
  const file = save(sum(2));
  const before = await getContext();
  vi.spyOn(contexts, 'create').mockResolvedValueOnce(before);
  const failure = vi
    .spyOn(before.Solver.prototype, 'check')
    .mockRejectedValueOnce(new Error('Unexpected solver state'));
  const [first, second] = await Promise.allSettled([verify([file]), verify([file])]);
  failure.mockRestore();
  expect(first).toMatchObject({ status: 'rejected', reason: new Error('Unexpected solver state') });
  expect(second).toMatchObject({ status: 'fulfilled', value: { verified: ['f0'] } });
  expect(await getContext()).not.toBe(before);
});

test('a retried proof does not leave its solver to the next query', async () => {
  const file = save(`/** @param {number} x
 * @returns {number}
 * @ensures result === x || x !== x
 * @ensures result > 5 */
export function f(x) { return x; }
`);
  const { Solver } = await sharedContext();
  const once = vi.spyOn(Solver.prototype, 'check').mockResolvedValueOnce('unsat').mockResolvedValueOnce('unknown');
  const { verified, diagnostics } = await verify([file]);
  once.mockRestore();
  expect(verified).toEqual([]);
  expect(diagnostics[0]).toMatchObject({ message: 'Postcondition failed', counterexample: { x: expect.any(String) } });
});
