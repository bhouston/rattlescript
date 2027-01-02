import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Each body runs as a function, an object writer and a class method, under a true
// contract and a false one. `gap` is part of the message that rejects the
// method today. A gap that closes fails the test, so the list only shrinks.
interface Row {
  name: string;
  /** JSDoc types by parameter. A key can carry a default, as in `step = 1`. */
  params: Record<string, string>;
  returns: string;
  requires?: string;
  ensures: string;
  /** A postcondition that `body` breaks. */
  wrong: string;
  body: string;
  /** Declarations above the function or class. */
  before?: string;
  gap?: string;
}
interface MethodRow extends Row {
  /** The class invariant and fields. */
  invariant?: string;
  fields: string;
}

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-parity-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(source: string, extension = 'js') {
  const file = join(dir, `case${count++}.${extension}`);
  writeFileSync(file, `import { decreases, invariant } from '@verifyscript/core';\n${source}`);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
function declaration(prefix: string, row: Row, ensures: string) {
  const params = Object.entries(row.params).map(([key, type]) => `@param {${type}} ${key.split(' ')[0]}`);
  const requires = row.requires ? [`@requires ${row.requires}`] : [];
  const tags = [...params, `@returns {${row.returns}}`, ...requires, `@ensures ${ensures}`];
  return `/**\n * ${tags.join('\n * ')}\n */\n${prefix}f(${Object.keys(row.params).join(', ')}) {\n${row.body}\n}`;
}
const asFunction = (row: Row, ensures: string) =>
  check(`${row.before ?? ''}\n${declaration('export function ', row, ensures)}`);
const asMethod = (row: Row & Partial<MethodRow>, ensures: string) =>
  check(`${row.before ?? ''}
${row.invariant ? `/** @invariant ${row.invariant} */` : ''}
export class C {
${row.fields ?? ''}
${declaration('', row, ensures)}
}`);

async function checkMethod(row: Row) {
  const right = await asMethod(row, row.ensures);
  const wrong = await asMethod(row, row.wrong);
  expect(wrong.verified, 'false proof: the method verified a wrong contract').not.toContain('C.f');
  expect(wrong.messages).not.toEqual([]);
  if (row.gap === undefined) {
    expect(right.messages).toEqual([]);
    expect(right.verified).toContain('C.f');
    expect(wrong.messages.join('\n')).toContain('Postcondition failed');
  } else {
    expect(right.verified, `The method verifies now. Remove the gap from "${row.name}" in the table.`).not.toContain(
      'C.f',
    );
    expect(right.messages.join('\n')).toContain(row.gap);
  }
}

const rows: Row[] = [
  {
    name: 'switch on a local',
    params: { x: 'bigint' },
    returns: 'bigint',
    ensures: 'result === (x % 2n === 0n ? 1n : 2n)',
    wrong: 'result === 1n',
    body: 'const k = x % 2n; switch (k) { case 0n: return 1n; default: return 2n; }',
  },
  {
    name: 'switch with fallthrough and break',
    params: { x: 'bigint' },
    returns: 'bigint',
    ensures: 'result === (x === 0n ? 3n : x === 1n ? 2n : 0n)',
    wrong: 'result !== 3n',
    body: 'let v = 0n; switch (x) { case 0n: v++; case 1n: v += 2n; break; default: v = 0n; } return v;',
  },
  {
    name: 'scalars as conditions',
    params: { s: 'string', n: 'number' },
    returns: 'number',
    ensures: "Object.is(result, s === '' ? 3 : n === 0 || Number.isNaN(n) ? 5 : n)",
    wrong: "Object.is(result, s === '' ? 3 : n === 0 ? 5 : n)",
    body: 'if (!s) return 3; return n || 5;',
  },
  {
    name: 'number arithmetic',
    params: { x: 'number' },
    returns: 'number',
    requires: '0 <= x && x <= 100',
    ensures: 'result >= 1',
    wrong: 'result >= 2',
    body: 'return x * 2 + 1;',
  },
  {
    name: 'int arithmetic',
    params: { a: 'int', b: 'int' },
    returns: 'int',
    requires: '0 <= a && a <= 100 && 0 <= b && b <= 100',
    ensures: 'result === b + 3 * a',
    wrong: 'result === b + 2 * a',
    body: 'return a * 3 + b;',
  },
  {
    name: 'let and const locals',
    params: { a: 'int' },
    returns: 'int',
    requires: '0 <= a && a <= 100',
    ensures: 'result === 2 * a + 1',
    wrong: 'result === 2 * a',
    body: 'const twice = a + a; let r = twice; r += 1; return r;',
  },
  {
    name: 'if and else',
    params: { a: 'int', b: 'int' },
    returns: 'int',
    ensures: 'result >= a && result >= b',
    wrong: 'result > a',
    body: 'let r = 0; if (a > b) { r = a; } else { r = b; } return r;',
  },
  {
    name: 'early return',
    params: { a: 'int' },
    returns: 'int',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'if (a < 0) return 0; return a;',
  },
  {
    name: 'conditional expression',
    params: { a: 'int' },
    returns: 'int',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'return a < 0 ? -a : a;',
  },
  {
    name: 'Math functions',
    params: { a: 'int' },
    returns: 'int',
    ensures: '0 <= result && result <= 10',
    wrong: '0 < result',
    body: 'return Math.min(10, Math.max(0, Math.abs(a)));',
  },
  {
    name: 'Math.floor of a quotient',
    params: { a: 'int' },
    returns: 'int',
    requires: 'a >= 0',
    ensures: '2 * result <= a',
    wrong: '2 * result < a',
    body: 'return Math.floor(a / 2);',
  },
  {
    name: 'counted for with a written invariant',
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'result === 2 * n',
    wrong: 'result === n',
    body: 'let r = 0; for (let i = 0; i < n; i++) { invariant(0 <= i && i <= n && r === 2 * i); r += 2; } return r;',
  },
  {
    name: 'counted for with an inferred invariant',
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'let r = 0; for (let i = 0; i < n; i++) { r += 2; } return r;',
  },
  {
    name: 'while',
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'result === n',
    wrong: 'result < n',
    body: 'let i = 0; while (i < n) { invariant(0 <= i && i <= n); decreases(n - i); i++; } return i;',
  },
  {
    name: 'for...of over an array',
    params: { xs: 'readonly bigint[]' },
    returns: 'bigint',
    ensures: 'result >= 0n',
    wrong: 'result > 0n',
    body: 'let r = 0n; for (const x of xs) { invariant(r >= 0n); if (x > 0n) r += x; } return r;',
  },
  {
    name: 'break',
    params: { xs: 'readonly int[]' },
    returns: 'int',
    ensures: 'result === -1 || xs[result] === 0',
    wrong: 'result === -1 || xs[result] === 1',
    body: `let r = -1;
for (let i = 0; i < xs.length; i++) { invariant(0 <= i && r === -1); if (xs[i] === 0) { r = i; break; } }
return r;`,
  },
  {
    name: 'continue',
    params: { xs: 'readonly int[]' },
    returns: 'int',
    ensures: '0 <= result && result <= xs.length',
    wrong: 'result === xs.length',
    body: `let r = 0;
for (let i = 0; i < xs.length; i++) { invariant(0 <= r && r <= i && i <= xs.length); if (xs[i] === 0) continue; r++; }
return r;`,
  },
  {
    name: 'nested loops',
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'result === 3 * n',
    wrong: 'result === 2 * n',
    body: `let r = 0;
for (let i = 0; i < n; i++) {
  invariant(0 <= i && i <= n && r === 3 * i);
  for (let j = 0; j < 3; j++) { invariant(0 <= j && j <= 3 && r === 3 * i + j); r++; }
}
return r;`,
  },
  {
    name: 'startsWith',
    params: { s: 'string' },
    returns: 'boolean',
    ensures: "!result || s !== ''",
    wrong: "!result || s === 'a'",
    body: "return s.startsWith('a');",
  },
  {
    name: 'toString() of an integer',
    params: { n: 'int' },
    returns: 'string',
    requires: '0 <= n && n < 10',
    ensures: 'result === String(n) && result.length === 1',
    wrong: "result === ''",
    body: 'return n.toString();',
  },
  {
    name: 'string length',
    params: { s: 'string' },
    returns: 'int',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'return s.length;',
  },
  {
    name: 'string slice',
    params: { s: 'string' },
    returns: 'string',
    ensures: "s !== '' || result === ''",
    wrong: "result === ''",
    body: 'return s.slice(1);',
  },
  {
    name: 'trim and toLowerCase',
    params: { s: 'string' },
    returns: 'string',
    ensures: 'result === result.toLowerCase()',
    wrong: 'result === s',
    body: 'return s.trim().toLowerCase();',
  },
  {
    name: 'replaceAll',
    params: { s: 'string' },
    returns: 'string',
    ensures: "!result.includes('_')",
    wrong: "!result.includes('-')",
    body: "return s.replaceAll('_', '-');",
  },
  {
    name: 'split',
    params: { s: 'string' },
    returns: 'string',
    ensures: "!result.includes('?')",
    wrong: 'result === s',
    body: "return s.split('?')[0];",
  },
  {
    name: 'padStart',
    params: { s: 'string' },
    returns: 'string',
    ensures: 'result.length >= 2',
    wrong: 'result.length === 2',
    body: "return s.padStart(2, '0');",
  },
  {
    name: 'string equality',
    params: { s: 'string', t: 'string' },
    returns: 'boolean',
    ensures: 'result === !(s !== t)',
    wrong: 'result',
    body: 'return s === t;',
  },
  {
    name: 'every',
    params: { xs: 'readonly int[]' },
    returns: 'boolean',
    ensures: '!result || xs.length === 0 || xs[0] > 0',
    wrong: '!result || xs.length === 0 || xs[0] > 1',
    body: 'return xs.every((x) => x > 0);',
  },
  {
    name: 'some',
    params: { xs: 'readonly int[]' },
    returns: 'boolean',
    ensures: '!result || xs.length > 0',
    wrong: '!result || xs.length > 1',
    body: 'return xs.some((x) => x === 0);',
  },
  {
    name: 'findIndex',
    params: { xs: 'readonly int[]' },
    returns: 'int',
    ensures: '-1 <= result && result < xs.length',
    wrong: '0 <= result',
    body: 'return xs.findIndex((x) => x < 0);',
  },
  {
    name: 'reduce',
    params: { xs: 'readonly bigint[]' },
    returns: 'bigint',
    ensures: 'result >= 0n',
    wrong: 'result > 0n',
    body: 'return xs.reduce((sum, x) => { invariant(sum >= 0n); return x > 0n ? sum + x : sum; }, 0n);',
  },
  {
    name: 'map',
    params: { xs: 'readonly bigint[]' },
    returns: 'readonly bigint[]',
    ensures: 'result.length === xs.length',
    wrong: 'result.length > xs.length',
    body: 'return xs.map((x) => x + 1n);',
  },
  {
    name: 'includes',
    params: { xs: 'readonly number[]', n: 'number' },
    returns: 'boolean',
    ensures: '!Number.isNaN(n) || result === xs.some((x) => Number.isNaN(x))',
    wrong: 'result === xs.some((x) => x === n)',
    body: 'return xs.includes(n);',
  },
  {
    name: 'indexOf',
    params: { xs: 'readonly int[]', n: 'int' },
    returns: 'int',
    ensures: 'result === -1 || xs[result] === n',
    wrong: 'result === -1 || xs[result] > n',
    body: 'return xs.indexOf(n);',
  },
  {
    name: 'array slice',
    params: { xs: 'readonly bigint[]' },
    returns: 'readonly bigint[]',
    ensures: 'result.length <= 2',
    wrong: 'result.length === 2',
    body: 'return xs.slice(-2);',
  },
  {
    name: 'array spread',
    params: { xs: 'readonly bigint[]', x: 'bigint' },
    returns: 'readonly bigint[]',
    ensures: 'result.length === xs.length + 1 && result[xs.length] === x',
    wrong: 'result[0] === x',
    body: 'return [...xs, x];',
  },
  {
    name: 'local array push',
    params: { a: 'int' },
    returns: 'int',
    ensures: 'result === a',
    wrong: 'result === 0',
    body: '/** @type {int[]} */\nconst r = [];\nr.push(a);\nreturn r[0];',
  },
  {
    name: 'Map local',
    params: { k: 'string', v: 'int' },
    returns: 'int',
    ensures: 'result === v',
    wrong: 'result === 0',
    body: '/** @type {Map<string, int>} */\nconst m = new Map();\nm.set(k, v);\nreturn m.get(k) ?? 0;',
  },
  {
    name: 'Set local',
    params: { a: 'int', b: 'int' },
    returns: 'int',
    ensures: 'result === (a === b ? 1 : 2)',
    wrong: 'result === 2',
    body: '/** @type {Set<int>} */\nconst s = new Set();\ns.add(a);\ns.add(b);\nreturn s.size;',
  },
  {
    name: 'one bitwise operator',
    params: { a: 'number' },
    returns: 'number',
    ensures: '(result & 4) !== 0',
    wrong: '(result & 2) !== 0',
    body: 'return a | 4;',
  },
  {
    name: 'combined bitwise operators',
    params: { a: 'number', b: 'number' },
    returns: 'number',
    ensures: '(result & b) === 0',
    wrong: '(result & a) === 0',
    body: 'return (a | 4) & ~b;',
  },
  {
    name: 'bitwise operator with a local',
    params: { a: 'number' },
    returns: 'number',
    ensures: '(result & 4) !== 0',
    wrong: '(result & 2) !== 0',
    body: 'const y = a | 4; return y;',
  },
  {
    name: 'bitwise operator on an int',
    params: { a: 'int' },
    returns: 'int',
    ensures: '(result & 4) !== 0',
    wrong: '(result & 2) !== 0',
    body: 'return a | 4;',
  },
  {
    name: 'template string',
    params: { s: 'string' },
    returns: 'string',
    ensures: "result === '#' + s",
    wrong: 'result === s',
    body: 'return `#${s}`;',
  },
  {
    name: 'bigint',
    params: { a: 'bigint', b: 'bigint' },
    returns: 'bigint',
    requires: 'a >= 0n && b >= 0n',
    ensures: 'result >= a',
    wrong: 'result > a',
    body: 'return a + b * 2n;',
  },
  {
    name: 'bigint shift',
    params: { a: 'bigint' },
    returns: 'bigint',
    ensures: 'result * 4n <= a',
    wrong: 'result === a / 4n',
    body: 'return a >> 2n;',
  },
  {
    name: 'Number of a bigint',
    params: { a: 'bigint' },
    returns: 'number',
    requires: '0n <= a && a <= 9n',
    ensures: 'result <= 9',
    wrong: 'result < 9',
    body: 'return Number(a);',
  },
  {
    name: 'BigInt of a number',
    params: { a: 'number' },
    returns: 'bigint',
    requires: 'Number.isSafeInteger(a) && a >= 0',
    ensures: 'result >= 0n',
    wrong: 'result > 0n',
    body: 'return BigInt(a);',
  },
  {
    name: 'parameter default',
    params: { a: 'int', 'step = 1': 'int' },
    returns: 'int',
    requires: '0 <= a && a <= 100 && 0 <= step && step <= 100',
    ensures: 'result === a + step',
    wrong: 'result > a',
    body: 'return a + step;',
  },
  {
    name: 'nullable parameter',
    params: { x: 'int | null' },
    returns: 'int',
    ensures: 'result === (x === null ? 0 : x)',
    wrong: 'result === x',
    body: 'return x ?? 0;',
  },
  {
    name: 'call of a verified function',
    before: `/**
 * @param {int} n
 * @returns {int}
 * @ensures result >= 0 && result >= n
 */
export function clamp(n) { return Math.max(n, 0); }`,
    params: { a: 'int' },
    returns: 'int',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'return clamp(a);',
  },
  {
    name: 'call of a verified function with two returns',
    before: `/**
 * @param {int} n
 * @returns {int}
 * @ensures result >= 0 && result >= n
 */
export function clamp(n) { if (n < 0) return 0; return n; }`,
    params: { a: 'int' },
    returns: 'int',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'return clamp(a);',
  },
  {
    name: 'array index under a bound',
    params: { xs: 'readonly int[]', i: 'int' },
    returns: 'int',
    requires: '0 <= i && i < xs.length && xs[i] > 0',
    ensures: 'result > 0',
    wrong: 'result > 1',
    body: 'return xs[i];',
  },
];

test.each(rows)('$name', async (row) => {
  const right = await asFunction(row, row.ensures);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  const wrong = await asFunction(row, row.wrong);
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages.join('\n')).toContain('Postcondition failed');
  await checkMethod(row);
  await checkWriter(row);
});

async function checkWriter(row: Row & Partial<MethodRow>) {
  const rewrite = (text: string) => text.replaceAll('this.', 'state.');
  const requires = [row.requires, row.invariant].filter(Boolean).join(' && ');
  const writer = {
    ...row,
    params: { state: row.fields ? '{touched: boolean, total: int}' : '{touched: boolean}', ...row.params },
    requires: rewrite(requires),
    body: 'state.touched = true;\n' + rewrite(row.body),
  };
  const written = await asFunction(writer, rewrite(row.ensures));
  expect(written.messages).toEqual([]);
  expect(written.verified).toContain('f');
  const negative = await asFunction(writer, rewrite(row.wrong));
  expect(negative.verified).not.toContain('f');
  expect(negative.messages.join('\n')).toContain('Postcondition failed');
}

const total = '/** @type {int} */\ntotal = 0;';
const methodRows: MethodRow[] = [
  {
    name: 'toString() of a field',
    fields: total,
    params: {},
    returns: 'string',
    requires: 'this.total === -5',
    ensures: "result === '-5'",
    wrong: "result === '5'",
    body: 'return this.total.toString();',
  },
  {
    name: 'loop result stored in a field',
    fields: total,
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'this.total >= 0',
    wrong: 'this.total > 0',
    body: 'let r = 0; for (let i = 0; i < n; i++) { r += 2; } this.total = r; return r;',
  },
  {
    name: 'loop over a field with a written invariant',
    fields: total,
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'this.total === 2 * n && result === n',
    wrong: 'this.total === n',
    body: `this.total = 0; let i = 0;
while (i < n) { invariant(0 <= i && i <= n && this.total === 2 * i); decreases(n - i); this.total += 2; i++; }
return i;`,
  },
  {
    name: 'for...of over an array that updates a field',
    fields: total,
    params: { xs: 'readonly int[]' },
    returns: 'int',
    ensures: '0 <= this.total && this.total <= xs.length',
    wrong: 'this.total === xs.length',
    body: `this.total = 0;
for (const [i, x] of xs.entries()) { invariant(0 <= this.total && this.total <= i); if (x > 0) this.total += 1; }
return this.total;`,
  },
  {
    name: 'loop in a class with an unrelated invariant',
    invariant: 'this.total >= 0',
    fields: total,
    params: { n: 'int' },
    returns: 'int',
    requires: '0 <= n && n <= 100',
    ensures: 'result >= 0',
    wrong: 'result > 0',
    body: 'let r = 0; for (let i = 0; i < n; i++) { r += 2; } return r;',
  },
  {
    name: 'bitwise operator and a local in a class with an invariant',
    invariant: 'this.total >= 0',
    fields: total,
    params: { a: 'number' },
    returns: 'number',
    ensures: '(result & 4) !== 0',
    wrong: '(result & 2) !== 0',
    body: 'const y = a | 4; return y;',
  },
  {
    name: 'string comparison and a field write',
    fields: total,
    params: { s: 'string' },
    returns: 'int',
    ensures: "this.total === (s === 'a' ? 1 : 0)",
    wrong: 'this.total === 1',
    body: "this.total = s === 'a' ? 1 : 0; return this.total;",
  },
];

test.each(methodRows)('with fields: $name', async (row) => {
  await checkMethod(row);
  await checkWriter(row);
});

const operations = [
  ['increment', 'o.n++;', 'o.n === old(o.n) + 1n', 'o.n === old(o.n)'],
  ['compare with null', 'o.m = null;', 'o.m === null', 'o.m !== null'],
  ['compare a payload', 'o.m = o.n;', 'o.m === o.n', 'o.m !== o.n'],
  ['decrement', '--o.n;', 'o.n === old(o.n) - 1n', 'o.n === old(o.n)'],
  ['nullish assignment', 'o.m ??= 1n;', 'o.m !== null', 'o.m === 1n'],
  ['nullish value', 'o.m = null; o.m ??= 1n;', 'o.m === 1n', 'o.m === null'],
  ['present value', 'o.m = 3n; o.m ??= 1n;', 'o.m === 3n', 'o.m === 1n'],
  ['chained assignment', 'o.n = o.k = o.k + 1n;', 'o.n === old(o.k) + 1n && o.k === o.n', 'o.k === old(o.k)'],
  ['renamed binding', 'const { n: v } = o; o.n = 2n; o.k = v;', 'o.k === old(o.n)', 'o.k === o.n'],
  ['compound assignment', 'o.n += o.k;', 'o.n === old(o.n) + o.k', 'o.n === old(o.n)'],
  ['parallel stores', '[o.n, o.k] = [1n, 2n];', 'o.n === 1n && o.k === 2n', 'o.n === 2n'],
  ['swap', '[o.n, o.k] = [o.k, o.n];', 'o.n === old(o.k) && o.k === old(o.n)', 'o.k === old(o.k)'],
  ['literal key', "o['n'] = 1n;", 'o.n === 1n', 'o.n === 0n'],
  ['destructuring', 'const { n } = o; o.n = n + 1n;', 'o.n === old(o.n) + 1n', 'o.n === old(o.n)'],
  ['counted loop', 'o.n = 0n; for (let i = 0; i < 3; i++) { o.n = 1n; }', 'o.n >= 0n', 'o.n === 0n'],
] as const;

test.each(operations)('field operation %s', async (_, body, ensures, wrong) => {
  for (const method of [true, false]) {
    const run = (clause: string) =>
      check(
        method
          ? `export class C {
      n: bigint = 0n; k: bigint = 0n; m: bigint | null = null;
      /** @ensures ${clause} */
      f(): void { ${body} }
    }`.replace(/\bo\b/g, 'this')
          : `interface P { n: bigint; k: bigint; m: bigint | null }
    /** @ensures ${clause} */
    export function f(o: P): void { ${body} }`,
        'ts',
      );
    const right = await run(ensures);
    expect(right.messages, method ? 'method' : 'function').toEqual([]);
    expect(right.verified).toContain(method ? 'C.f' : 'f');
    const negative = await run(wrong);
    expect(negative.verified).not.toContain(method ? 'C.f' : 'f');
    expect(negative.messages.join('\n')).toContain('Postcondition failed');
  }
});

test.each(['method', 'writer'])('push then pop on an array field in a %s', async (form) => {
  const run = (value: bigint) => {
    const body = `/** @requires o.xs.length === 0
      * @ensures o.xs.length === 1 && o.xs[0] === ${value}n */
      ${form === 'method' ? 'f()' : 'export function f(o: { xs: bigint[] })'}: void {
        o.xs.push(42n, 11n);
        o.xs.pop();
      }`;
    return check(
      form === 'method' ? `export class C { xs: bigint[] = [];\n${body.replaceAll('o.', 'this.')} }` : body,
      'ts',
    );
  };
  const right = await run(42n);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain(form === 'method' ? 'C.f' : 'f');
  const negative = await run(11n);
  expect(negative.messages).toEqual(['Postcondition failed']);
});

test.each(['method', 'writer'])('null and undefined stay distinct before ??= in a %s', async (form) => {
  const run = (test: string) => {
    const body = `/** @ensures result === ${test} && o.n === 1n && o.m === 1n */
      ${form === 'method' ? 'f()' : 'export function f(o: { n: bigint | null | undefined; m: bigint | null | undefined })'}: boolean {
        o.n = null;
        o.m = undefined;
        const equal = o.n === o.m;
        o.n ??= 1n;
        o.m ??= 1n;
        return equal;
      }`;
    return check(
      form === 'method'
        ? `export class C { n: bigint | null | undefined = null; m: bigint | null | undefined = null;\n${body.replaceAll('o.', 'this.')} }`
        : body,
      'ts',
    );
  };
  const right = await run('false');
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain(form === 'method' ? 'C.f' : 'f');
  expect((await run('true')).messages).toEqual(['Postcondition failed']);
});
