import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { init } from 'z3-solver';
import { floating } from '../packages/ir/src/float64.js';
import { equalsSource, fromBits, selectWord, toFloat, toWord } from '../packages/ir/src/int32.js';
import {
  generateLinearProof,
  verify,
  verifyWithEvidence,
  type Options,
  type QueryTiming,
} from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-int32-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function file(source: string, ext = 'js') {
  const path = join(dir, `int32${++id}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const check = (source: string, options: Options = {}) => verify([file(source)], { numericMode: 'mixed', ...options });
const messages = async (source: string, options?: Options) =>
  (await check(source, options)).diagnostics.map((d) => d.message);
/** A function of the parameters in `types` that returns `body` under `clauses`. */
function fn(name: string, types: Record<string, string>, clauses: string, body: string) {
  const params = Object.entries(types).map(([param, type]) => ` * @param {${type}} ${param}\n`);
  return `/**\n${params.join('')} * ${clauses}\n */
export function ${name}(${Object.keys(types).join(', ')}) { ${body} }\n`;
}

// An integer token must be exact in binary64, so large values have an exponent.
const show = (x: number) =>
  Object.is(x, -0) ? '-0' : Number.isInteger(x) && !Number.isSafeInteger(x) ? x.toExponential() : String(x);
const edges = [
  0,
  -0,
  1,
  -1,
  31,
  32,
  33,
  -31,
  -32,
  -33,
  255,
  0x55555555,
  ...[2 ** 31, 2 ** 32].flatMap((x) => [x - 1, x, x + 1, -x - 1, -x, -x + 1]),
  2 ** 53 - 1,
  -(2 ** 53 - 1),
];
const fractions = [
  0.5,
  -0.5,
  1.5,
  -1.5,
  0.9999999999999999,
  5e-324,
  2 ** 31 - 0.5,
  -(2 ** 31) - 0.5,
  2 ** 32 - 0.5,
  -(2 ** 32) - 0.5,
  NaN,
  Infinity,
  -Infinity,
  2 ** 53,
  2 ** 53 + 2,
  2 ** 83,
  2 ** 83 + 2 ** 31,
  2 ** 84,
  -(2 ** 84 - 2 ** 31),
  1e300,
  -Number.MAX_VALUE,
  3 * 2 ** 60,
];
const operators: Record<string, (a: number, b: number) => number> = {
  '&': (a, b) => a & b,
  '|': (a, b) => a | b,
  '^': (a, b) => a ^ b,
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '>>>': (a, b) => a >>> b,
};
let seed = 423;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
const randomInteger = () => Math.trunc((random() - 0.5) * 2 ** (1 + Math.floor(random() * 54)));
const randomFloat = () => (random() - 0.5) * 2 ** Math.floor(random() * 100 - 5);

// The parameters are pinned by a precondition, so the solver evaluates the symbolic encoding.
function rows(type: 'int' | 'float64', pairs: [number, number][]) {
  return pairs.map(([a, b], i) => {
    const results = Object.entries(operators).map(([op, run]) => `Object.is(a ${op} b, ${show(run(a, b))})`);
    results.push(`Object.is(~a, ${show(~a)})`, `Object.is(Math.imul(a, b), ${show(Math.imul(a, b))})`);
    return fn(
      'f' + i,
      { a: type, b: type },
      `@requires Object.is(a, ${show(a)}) && Object.is(b, ${show(b)})\n * @ensures result === true`,
      `return ${results.join(' && ')};`,
    );
  });
}
function mixed(values: number[], more: () => number) {
  const pairs = values.map((a, i): [number, number] => [a, values[(i * 7 + 3) % values.length]!]);
  for (let i = 0; i < 20; i++) pairs.push([more(), random() < 0.5 ? Math.floor(random() * 80 - 40) : more()]);
  return pairs;
}
test.each([
  ['int', 'mixed', mixed(edges, randomInteger)],
  ['float64', 'mixed', mixed([...edges, ...fractions], randomFloat)],
  ['float64', 'float64', mixed([...fractions, ...edges], randomFloat)],
] as const)(
  '%s operands in %s mode match JavaScript',
  async (type, numericMode, pairs) => {
    const report = await check(rows(type, [...pairs]).join('\n'), { numericMode });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toHaveLength(pairs.length);
  },
  120_000,
);

test('literal masks and counts match JavaScript', async () => {
  const source = [...edges, ...fractions].map((a, i) => {
    const type = Number.isSafeInteger(a) ? 'int' : 'float64';
    const results = Object.entries(operators).flatMap(([op, run]) =>
      [0, 1, 6, 31, 32, 37, 0x7fffffff, 0x80000000, 0xffffffff].map((b) => `(a ${op} ${b}) === ${run(a, b)}`),
    );
    results.push(
      ...[-1, -8, -33, -32768, -(2 ** 31), -(2 ** 32)].map(
        (b) => `(a & ${b}) === ${a & b} && (a >> ${b}) === ${a >> b}`,
      ),
    );
    results.push(...Object.entries(operators).map(([op, run]) => `(5 ${op} a) === ${run(5, a)}`));
    return fn(
      'f' + i,
      { a: type },
      `@requires Object.is(a, ${show(a)})\n * @ensures result === true`,
      `return ${results.join(' && ')};`,
    );
  });
  const report = await check(source.join('\n'));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(source.length);
}, 120_000);

const numbers = ['int', 'float64'];
test.each(numbers)(
  'proves identities of %s masks',
  async (type) => {
    const source =
      fn('set', { x: type, m: type }, '@ensures (result & m) === (m | 0)', 'return x | m;') +
      fn('bit', { x: type, k: type }, '@ensures (result & (1 << k)) !== 0', 'return x | (1 << k);') +
      fn('clear', { x: type, m: type }, '@ensures (result & m) === 0', 'return x & ~m;') +
      fn('others', { x: type, m: type }, '@ensures ((result ^ x) & ~m) === 0', 'return x | m;') +
      fn('deMorgan', { a: type, b: type }, '@ensures result === (~a | ~b)', 'return ~(a & b);') +
      fn('signed', { x: type }, '@ensures (result | 0) === (x | 0) && result >= 0', 'return x >>> 0;') +
      fn('choose', { x: type, m: type }, '@ensures (result & 1) === 1', 'return x > 0 ? x | 1 : 1;') +
      fn('masked', { x: type, m: type }, '@ensures (result >>> 0) <= (m >>> 0)', 'return x & m;');
    expect(await check(source)).toEqual({
      verified: ['set', 'bit', 'clear', 'others', 'deMorgan', 'signed', 'choose', 'masked'],
      diagnostics: [],
    });
  },
  120_000,
);

test.each(numbers)(
  'rejects wrong %s masks with a counterexample that fails in JavaScript',
  async (type) => {
    const wrong: [string, string, (x: number, m: number) => boolean][] = [
      // A wrong operator, a wrong mask and a signed result compared with an unsigned one.
      ['x ^ m', '(result & m) === (m | 0)', (x, m) => ((x ^ m) & m) === (m | 0)],
      ['x | (m << 1)', '(result & m) === (m | 0)', (x, m) => ((x | (m << 1)) & m) === (m | 0)],
      ['x & m', '(result & m) === 0', (x, m) => (x & m & m) === 0],
      ['x | m', 'result === ((x | m) >>> 0)', (x, m) => (x | m) === (x | m) >>> 0],
      ['x >> m', 'result === x >>> m', (x, m) => x >> m === x >>> m],
      ['~(x & m)', 'result === (~x & ~m)', (x, m) => ~(x & m) === (~x & ~m)],
      ['x << m', '(result >> m) === (x | 0)', (x, m) => (x << m) >> m === (x | 0)],
    ];
    for (const [body, claim, holds] of wrong) {
      const report = await check(fn('f', { x: type, m: type }, `@ensures ${claim}`, `return ${body};`));
      expect(report.verified, body).toEqual([]);
      expect(report.diagnostics[0]?.message, body).toBe('Postcondition failed');
      const { x, m, $result } = report.diagnostics[0]!.counterexample!;
      expect(holds(Number(x), Number(m)), `${body} ${x} ${m}`).toBe(false);
      // oxlint-disable-next-line no-new-func
      expect(Number($result), body).toBe(new Function('x', 'm', `return ${body}`)(Number(x), Number(m)));
    }
  },
  120_000,
);

test('keeps bytes apart when packing, and checks the declared type of the result', async () => {
  const bytes = { r: 'uint8', g: 'uint8', b: 'uint8', a: 'uint8' };
  const pack = '(a << 24) | (b << 16) | (g << 8) | r';
  const claim = '@returns {uint32}\n * @ensures ((result >>> 8) & 255) === g && result >>> 24 === a';
  expect(await messages(fn('f', bytes, claim, `return (${pack}) >>> 0;`))).toEqual([]);
  expect(await messages(fn('f', bytes, claim, `return (${pack.replace('g << 8', 'g << 7')}) >>> 0;`))).toEqual([
    'Postcondition failed',
  ]);
  expect(await messages(fn('f', bytes, claim, `return ${pack};`))).toHaveLength(1);
  expect(await messages(fn('f', bytes, '@returns {uint32}', `return ${pack};`))).toEqual([
    'Return type invariant failed: uint32',
  ]);
}, 60_000);

// Each row: the parameters with their largest value, the result, a claim that holds and one that does not.
test.each<[Record<string, number>, string, string, string]>([
  [{ a: 255, b: 255 }, 'a | (b << 8)', 'result === a + b * 256', 'result === a + b * 255'],
  [{ a: 255, b: 255 }, 'a ^ (b << 8)', 'result === a + b * 256', 'result === a - b * 256'],
  [{ a: 256, b: 255 }, 'a | (b << 8)', 'result <= 65535', 'result === a + b * 256'],
  [{ a: 255, b: 2 ** 23 }, 'a | (b << 8)', 'true', 'result === a + b * 256'],
  [{ a: 255, b: 255 }, '(a | (b << 24)) >>> 0', 'result === a + b * 16777216', 'result < 4278190080'],
  [{ a: 255, b: 255 }, 'a | (b << 24)', 'true', 'result === a + b * 16777216'],
  [{ size: 2 ** 31 - 1 }, 'size & -32768', 'size - 32768 < result && result <= size', 'result === size'],
  [{ size: 2 ** 32 }, 'size & -32768', 'result <= size', 'result >= 0'],
  [{ size: 2 ** 20 }, 'size & -32767', 'result <= size', 'result % 2 === 0'],
])('%o: %s as an integer', async (largest, body, right, wrong) => {
  const ranges = Object.entries(largest).map(([name, most]) => `0 <= ${name} && ${name} <= ${most}`);
  const types = Object.fromEntries(Object.keys(largest).map((name) => [name, 'int']));
  const source = (claim: string) =>
    fn('f', types, `@requires ${ranges.join(' && ')}\n * @ensures ${claim}`, `return ${body};`);
  expect((await check(source(right))).verified).toEqual(['f']);
  const { verified, diagnostics } = await check(source(wrong));
  expect(verified).toEqual([]);
  expect(diagnostics.map(({ message }) => message)).toEqual(['Postcondition failed']);
  const inputs = Object.keys(largest).map((name) => Number(diagnostics[0]!.counterexample![name]));
  // oxlint-disable-next-line no-new-func
  const run = new Function(...Object.keys(largest), `const result = ${body}; return ${wrong};`);
  expect(run(...inputs)).toBe(false);
});

test('adds the bytes of a checksum', async () => {
  const bytes = { a: 'uint8', b: 'uint8', c: 'uint8', d: 'uint8' };
  const total = (claim: string) => fn('f', bytes, `@ensures ${claim}`, 'return (a | (b << 8)) + (c | (d << 8));');
  expect(await messages(total('result === a + b * 256 + c + d * 256'))).toEqual([]);
  expect(await messages(total('result === a + b * 256 + c + d * 255'))).toEqual(['Postcondition failed']);
});

test('relates a word to the number that it came from', async () => {
  const source =
    fn('same', { x: 'uint32' }, '@ensures result === x', 'return x >>> 0;') +
    fn('low', { x: 'uint32' }, '@ensures result === x', 'return x | 0;') +
    fn(
      'whole',
      { x: 'float64' },
      '@ensures !result || (Number.isInteger(x) && x < 2147483648)',
      'return (x | 0) === x;',
    ) +
    fn('unsigned', { x: 'float64' }, '@ensures !result || x >= -1', 'return ~~x === x;') +
    fn('zero', { x: 'float64' }, '@ensures !result || !Object.is(x, -0)', 'return Object.is(x | 0, x);') +
    fn('sum', { x: 'int', y: 'int' }, '@ensures result <= 510', 'return (x & 255) + (y & 255);') +
    fn('times', { x: 'uint8' }, '@ensures result === x * 16', 'return x << 4;') +
    fn('add', { x: 'float64' }, '@ensures result === (x | 0) + 0.5', 'return (x | 0) + 0.5;');
  const report = await check(source);
  expect(report.verified.toSorted()).toEqual(['add', 'same', 'sum', 'times', 'whole', 'zero']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
}, 60_000);

test('finds that a masked hash is an index', async () => {
  const table = (requires: string, index: string) => `/**
 * @param {readonly int[]} xs
 * @param {int} h
 * @param {int} m
 * @requires ${requires}
 */
export function f(xs, h, m) { return xs[${index}]; }`;
  expect(await messages(table('xs.length === 256', '(h ^ m) & 255'))).toEqual([]);
  expect(await messages(table('m >= 0 && m < 65536 && xs.length === m + 1', 'h & m'))).toEqual([]);
  expect(await messages(table('m >= 0 && m < 65536 && xs.length === m', 'h & m'))).toEqual([
    'Array index out of bounds',
  ]);
  // Only a nonnegative mask bounds the result.
  expect(await messages(table('m >= -9 && m < 65536 && xs.length === 65536', 'h & m'))).toEqual([
    'Array index out of bounds',
  ]);
}, 60_000);

test('a fact about one operand holds only where the operator runs', async () => {
  // The conversion of x fails outside the branch, where nothing may follow from it.
  const source = fn(
    'f',
    { x: 'float64', h: 'int' },
    '@ensures result === 0',
    `let r = 0; if (Number.isSafeInteger(x)) {\n/** @type {int} */\nconst m = x; r = h & m & 0; } if (x > 1e300) r = 1; return r;`,
  );
  expect(await messages(source)).toEqual(['Postcondition failed']);
}, 60_000);

test.each(['js', 'ts'])(
  'compound assignments lower like the long form in %s',
  async (ext) => {
    const update = ['&', '|', '^', '<<', '>>', '>>>'];
    const typed = (name: string, body: string, claim: string) =>
      ext === 'js'
        ? fn(name, { x: 'number', y: 'number' }, `@ensures result === (${claim})`, body)
        : `export function ${name}(x: number, y: number): number { ensures((result: number) => result === (${claim})); ${body} }\n`;
    const source = update.flatMap((op, i) => [
      typed('ok' + i, `let t = x; t ${op}= y; return t;`, `x ${op} y`),
      typed('bad' + i, `let t = x; t ${op}= y; return t;`, `y ${op} x`),
    ]);
    const path = file((ext === 'ts' ? "import { ensures } from '@verifyscript/core';\n" : '') + source.join(''), ext);
    const report = await verify([path], { numericMode: 'float64' });
    // The first three are commutative.
    expect(report.verified.toSorted()).toEqual(['bad0', 'bad1', 'bad2', ...update.map((_, i) => 'ok' + i)]);
    expect(report.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
  },
  60_000,
);

test('infers that a hash stays in 32 bits', async () => {
  const hash = (step: string) =>
    `/** @param {string} s
 * @returns {number} */
export function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) { ${step} } return h; }`;
  for (const step of [
    'h = (h * 31 + s.charCodeAt(i)) | 0;',
    'h = ((h << 5) - h + s.charCodeAt(i)) | 0;',
    'h ^= s.charCodeAt(i); h = Math.imul(h, 16777619);',
  ])
    expect(await messages(hash(step)), step).toEqual([]);
  expect((await messages(hash('h = (h * 31 + 1) | 0; if (i === 3) h = 9007199254740991;')))[0]).toContain(
    'Unsafe integer arithmetic',
  );
}, 120_000);

test('rejects mixed BigInt, string and boolean operands', async () => {
  for (const type of ['bigint', 'string', 'boolean'])
    for (const body of [type === 'bigint' ? 'x | 1' : 'x | x', 'x >>> 0', '~x', 'x & 1'])
      // TypeScript also reports some of these.
      expect((await messages(fn('f', { x: type }, '@ensures true', `return ${body};`)))[0], type + body).toMatch(
        /^(?:Bitwise operators require number operands|TS)/,
      );
});

test('checks Math.imul of any numbers', async () => {
  const low = fn(
    'low',
    { binding: 'number', id: 'number' },
    '@ensures Number.isInteger(result) && result >= -2147483648 && result <= 2147483647',
    `let h = Math.imul(id + 0x9E3779B9, 0x85EBCA6B) ^ Math.imul(binding + 1, 0xC2B2AE35);
     h ^= h >>> 16; h = Math.imul(h, 0x7FEB352D); h ^= h >>> 15; h = Math.imul(h, 0x846CA68B);
     return h ^ (h >>> 16);`,
  );
  const high = fn(
    'high',
    { binding: 'number', id: 'number' },
    '@ensures Number.isInteger(result) && result >= -2147483648 && result <= 2147483647',
    `let h = Math.imul(id + 0x7F4A7C15, 0x27D4EB2F) ^ Math.imul(binding + 0x165667B1, 0x9E3779B1);
     h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D); h ^= h >>> 12; h = Math.imul(h, 0x297A2D39);
     return h ^ (h >>> 15);`,
  );
  const queries: QueryTiming[] = [];
  const report = await check(low + high, { onQuery: (q) => queries.push(q) });
  expect(report).toEqual({ verified: ['low', 'high'], diagnostics: [] });
  expect(queries.reduce((total, q) => total + q.resources, 0)).toBeLessThan(200_000);
  const cases: [string, number][] = [
    ['-1.9, 3', -3],
    ['NaN, 7', 0],
    ['0x80000000, 1', -2147483648],
    ['0xffffffff, 0xffffffff', 1],
    ['0x7fffffff, 2', -2],
    // The sum rounds to 2 ** 53 + 2 before the conversion.
    ['9007199254740991 + 2.5, 1', 2],
  ];
  const known = cases.map(([args, value], i) =>
    fn('f' + i, {}, `@ensures result === ${value}`, `return Math.imul(${args});`),
  );
  expect(await messages(known.join(''))).toEqual([]);
  expect(cases.map(([, value]) => value)).toEqual([
    Math.imul(-1.9, 3),
    Math.imul(NaN, 7),
    Math.imul(0x80000000, 1),
    Math.imul(0xffffffff, 0xffffffff),
    Math.imul(0x7fffffff, 2),
    Math.imul(9007199254740991 + 2.5, 1),
  ]);
  expect(await messages(fn('f', {}, '@ensures result === 4294967294', 'return Math.imul(0x7fffffff, 2);'))).toEqual([
    'Postcondition failed',
  ]);
  // The product of the numbers themselves loses low bits.
  const rounded = await check(
    fn('f', { x: 'number' }, '@ensures result === ((x * 0x7fffffff) | 0)', 'return Math.imul(x, 0x7fffffff);'),
  );
  expect(rounded.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  const x = Number(rounded.diagnostics[0]!.counterexample!.x);
  expect(Math.imul(x, 0x7fffffff)).not.toBe((x * 0x7fffffff) | 0);
  expect((await messages(fn('f', { x: 'bigint' }, '@ensures true', 'return Math.imul(x, 1.5);')))[0]).toMatch(
    /^TS|number/,
  );
}, 60_000);

test('evidence covers the operators, and linear certificates do not', async () => {
  const source = fn('set', { x: 'int', m: 'int' }, '@ensures (result & m) === (m | 0)', 'return x | m;');
  const path = file(source);
  const { evidence, diagnostics } = await verifyWithEvidence([path], { numericMode: 'mixed' });
  expect(diagnostics).toEqual([]);
  expect(evidence[0]?.goals.map((g) => [g.violation, g.result])).toContainEqual(['Postcondition failed', 'unsat']);
  const { proof, diagnostics: uncertified } = await generateLinearProof([path], { numericMode: 'mixed' });
  expect(proof).toBeUndefined();
  expect(uncertified[0]?.message).toContain('Unsupported linear proof step');
}, 60_000);

test('masks of float64 inputs stay cheap', async () => {
  const queries: QueryTiming[] = [];
  const source = fn('set', { x: 'float64', m: 'float64' }, '@ensures (result & m) === (m | 0)', 'return x | m;');
  await check(source, { onQuery: (q) => queries.push(q) });
  expect(queries.reduce((total, q) => total + q.resources, 0)).toBeLessThan(200_000);
});

test('a word is compared with its source only if it was made from that source', async () => {
  const { Context } = await init();
  const ctx = Context('main');
  const [x, y] = [ctx.Float.const('x', ctx.Float.sort64()), ctx.Float.const('y', ctx.Float.sort64())];
  const bits = toWord(floating(x));
  const value = (z: typeof bits) => ({
    ...floating(toFloat(fromBits(z, 'int32').word!)!),
    integer: fromBits(z, 'int32'),
  });
  expect(equalsSource('===', value(bits), floating(x))).toBeDefined();
  expect(equalsSource('===', value(bits), floating(y))).toBeUndefined();
  // Z3 can give the id of a freed term to another term.
  const other = ctx.BitVec.const('other', 32);
  Object.defineProperty(other, 'id', { value: () => bits.id() });
  expect(equalsSource('===', value(other), floating(x))).toBeUndefined();
});

test('a selected word that can be -0 is not converted from its bits', async () => {
  const { Context } = await init();
  const ctx = Context('main');
  const a = fromBits(ctx.BitVec.const('a', 32), 'int32');
  const zero = { sort: 'number' as const, z: ctx.Int.val(0) };
  const choice = ctx.Bool.const('choice');
  expect(selectWord(choice, a, zero)?.native).toBe(true);
  expect(selectWord(choice, a, { ...zero, negativeZero: ctx.Bool.val(true) })?.native).toBe(false);
});

test.each([false, true])('booleans compare as 0 and 1, isolated: %s', async (isolated) => {
  const types = { x: 'boolean', y: 'boolean' };
  const contract = (op: string, claim: string) =>
    fn('f', { ...types }, `@returns {boolean}\n * @ensures ${claim}`, `return x ${op} y;`);
  const claims = { '<': '!x && y', '<=': '!x || y', '>': 'x && !y', '>=': 'x || !y' };
  for (const [op, claim] of Object.entries(claims)) {
    for (const x of [false, true])
      for (const y of [false, true])
        expect(new Function('x', 'y', `return (x ${op} y) === (${claim})`)(x, y)).toBe(true);
    expect(await check(contract(op, `result === (${claim})`), { isolated })).toMatchObject({
      verified: ['f'],
      diagnostics: [],
    });
    const other = claims[op === '<' ? '<=' : op === '<=' ? '<' : op === '>' ? '>=' : '>'];
    expect(await messages(contract(op, `result === (${other})`), { isolated })).toEqual(['Postcondition failed']);
  }
  // Both sides are evaluated.
  const read =
    '/** @param {boolean[]} xs\n * @returns {boolean}\n * @ensures true */\nexport function g(xs) { return false > xs[0]; }';
  expect(await messages(read, { isolated })).toEqual(['Array index out of bounds']);
});

test('a 32-bit result divided by a power of two compares with a literal by its bits', async () => {
  const scramble = `let t = x;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;`;
  const f = (requires: string, claim: string, body: string) =>
    fn('f', { x: 'number', y: 'number' }, `@returns {number}\n * @requires ${requires}\n * @ensures ${claim}`, body);
  const signed = 'return (Math.imul(x, y) ^ y) / 4294967296;';
  for (const [requires, claim, body] of [
    ['Number.isSafeInteger(x)', 'result >= 0 && result < 1', scramble],
    ['true', 'result >= -0.5 && 0.5 > result && result !== 1', signed],
    // The literal is scaled, so its own bits say nothing.
    ['(x >>> 0) / 4 < (1 | 0)', 'result < 4', 'return x >>> 0;'],
  ] as const)
    expect(await check(f(requires, claim, body)), claim).toMatchObject({ verified: ['f'], diagnostics: [] });
  for (const [requires, claim, body] of [
    ['Number.isSafeInteger(x)', 'result < 0.75', scramble],
    ['Number.isSafeInteger(x)', 'result > 0', scramble],
    ['true', 'result > -0.5', signed],
    ['true', 'result >= 0', signed],
    ['(x >>> 0) / 4 < (1 | 0)', 'result < 3', 'return x >>> 0;'],
  ] as const)
    expect(await messages(f(requires, claim, body)), claim).toEqual(['Postcondition failed']);
});
