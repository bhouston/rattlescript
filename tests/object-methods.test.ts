import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

// Contracts on the methods of a constant object literal (#1841).
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-object-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(code: string, isolated = false, extension = 'js') {
  const file = join(dir, `f${++count}.${extension}`);
  writeFileSync(file, code);
  const { verified, diagnostics } = await verify([file], { isolated });
  for (const d of diagnostics) if (d.message === 'Postcondition failed') expect(d.counterexample).toBeDefined();
  return { verified: verified.toSorted(), found: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
}
const modes = [false, true];
const five = '/** @returns {number}\n * @ensures result === 5 */\n';
const object = (members: string, more = '') => `export const P = {\n${members}\n};\n${more}`;

const projection = (limit: number) => `const MAX = 85;
export const Projection = {
	MAX,
	/**
	 * @param {number} lat
	 * @returns {number}
	 * @requires !Number.isNaN(lat)
	 * @ensures low: -MAX <= result
	 * @ensures result <= ${limit}
	 */
	clamp(lat) {
		return Math.max(-MAX, Math.min(MAX, lat));
	},
	/** @returns {number} */
	max() { return this.MAX; },
};
`;
test.each(modes)('a method verifies like a function with the same body (isolated %s)', async (isolated) => {
  expect(await check(projection(85), isolated)).toEqual({ verified: ['Projection.clamp'], found: [] });
  expect(await check(projection(84), isolated)).toEqual({ verified: [], found: ['9:14 Postcondition failed'] });
});

test.each(modes)('function fields, loops, names and frozen objects (isolated %s)', async (isolated) => {
  const code = `export const P = Object.freeze({
${five}arrow: () => 5,
${five}expression: function () { return 5; },
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
calls(x) { return same(x); },
/** @param {readonly number[]} xs
 * @returns {boolean}
 * @ensures result === xs.some((x) => x < 0) */
negative(xs) {
  /** @invariant 0 <= i && i <= xs.length && forall(0, i, (k) => !(xs[k] < 0))
   * @decreases xs.length - i */
  for (let i = 0; i < xs.length; i++) if (xs[i] < 0) return true;
  return false;
},
/** @param {number} P
 * @returns {number}
 * @ensures Object.is(result, P) */
shadow(P) { return P; },
});
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
export function same(x) { return x; }
${five}export function arrow() { return 5; }
export class Q {
${five}arrow() { return 5; }
}
`;
  const verified = ['P.arrow', 'P.calls', 'P.expression', 'P.negative', 'P.shadow', 'Q.arrow', 'arrow', 'same'];
  expect(await check(code, isolated)).toEqual({ verified, found: [] });
  const wrong = await check(code.replaceAll('=> 5', '=> 6').replace('return true', 'return false'), isolated);
  expect(wrong.verified).toEqual(verified.filter((name) => name !== 'P.arrow' && name !== 'P.negative'));
});

// The copy of a function expression has another name, so a use of its own name must not reach the function `inner`.
test.each(modes)('a function expression with a name (isolated %s)', async (isolated) => {
  const code = (member: string, ensures = 'result === 5') => `${five}function inner() { return 5; }
export const P = {
  /** The function inner. Use this one.
   * @param {number} n
   * @returns {number}
   * @requires n > 0
   * @ensures ${ensures} */
  ${member},
};
`;
  const verified = ['P.inner', 'inner'];
  expect(await check(code('inner: function inner(n) { return 5; }'), isolated)).toEqual({ verified, found: [] });
  for (const wrong of [
    code('m: function inner(n) { return n > 0 ? inner(0) : 6; }'),
    code('m: function inner(n, k = inner(n, 5)) { return k; }'),
    code('m: function inner(n) { return 5; }', 'result === inner()'),
    code('m: function inner(n) { return 5; }', "'@' !== 'a' && result === inner()"),
  ]) {
    const { verified, found } = await check(wrong, isolated);
    expect(verified).toEqual([]);
    expect(found).toEqual([expect.stringContaining('P.m uses its own name inner')]);
  }
});

test('methods in TypeScript', async () => {
  const code = (value: number) => `export const P = {
  /** @ensures result === ${value} */
  two(): number { return 2; },
  /** @ensures Object.is(result, x) */
  same<T extends number>(x: T): T { return x; },
};
`;
  expect(await check(code(2), false, 'ts')).toEqual({ verified: ['P.same', 'P.two'], found: [] });
  expect(await check(code(3), false, 'ts')).toEqual({ verified: ['P.same'], found: ['2:16 Postcondition failed'] });
});

test.each<[string, string, string]>([
  ['this', object(`a: 5,\n${five}m() { return this.a; }`), 'P.m uses this'],
  ['this in an arrow function', object(`${five}m() { const f = () => this; return 5; }`), 'P.m uses this'],
  ['this in the contract', object(`a: 5,\n${five.replace('5', 'this.a')}m() { return 5; }`), 'P.m uses this'],
  [
    'this after an at sign in the contract',
    object(`a: 5,\n${five.replace('result === 5', "'@' !== 'a' && result === this.a")}m() { return 5; }`),
    'P.m uses this',
  ],
  ['super', object(`${five}m() { return super.a ?? 5; }`), 'P.m uses this'],
  ['let', object(`${five}m() { return 5; }`).replace('const', 'let'), 'Declare P with const'],
  ['a new method', object(`${five}m() { return 5; }`, 'P.m = () => 6;'), 'P.m may be replaced'],
  ['Object.assign', object(`${five}m() { return 5; }`, 'Object.assign(P, { m: () => 6 });'), 'P.m may be replaced'],
  [
    'Object.assign from a name',
    object(`${five}m() { return 5; }`, 'const o = { m: () => 6 };\nObject.assign(P, o);'),
    'P.m may be replaced',
  ],
  [
    'a calculated name',
    object(`${five}m() { return 5; }`, 'export function set(k, v) { P[k] = v; }'),
    'P.m may be replaced',
  ],
  [
    'defineProperty',
    object(`${five}m() { return 5; }`, "Object.defineProperty(P, 'm', { value: () => 6 });"),
    'P.m may be replaced',
  ],
  ['a second method', object(`${five}m() { return 5; },\nm() { return 6; }`), 'Another member of P may replace P.m'],
  [
    'a later spread',
    'const Q = { m() { return 6; } };\n' + object(`${five}m() { return 5; },\n...Q`),
    'Another member of P may replace P.m',
  ],
  ['a getter', object(`${five}get m() { return 5; }`), 'In an object, a contract works only'],
  ['a generator', object(`${five}*m() { yield 5; }`), 'In an object, a contract works only'],
  ['a calculated member', object(`${five}['m']() { return 5; }`), 'In an object, a contract works only'],
  ['@trusted', object(`${five.replace('@ensures', '@trusted\n * @ensures')}m() { return 6; }`), '@trusted works only'],
  ['eval', object(`${five}m() { return 5; }`, 'export const g = eval;'), 'eval is unsupported'],
])('a contract on a method is refused with %s', async (_, code, message) => {
  for (const isolated of modes) {
    const { verified, found } = await check(code, isolated);
    expect(verified).toEqual([]);
    expect(found.join('\n')).toContain(message);
    expect(found.join('\n')).not.toContain('Postcondition');
  }
});

test('an earlier spread and a tag in a string change nothing, and an error is reported once', async () => {
  const spread = 'const Q = { m() { return 6; } };\n' + object(`...Q,\na: 'see @requires',\n${five}m() { return 5; }`);
  expect(await check(spread)).toEqual({ verified: ['P.m'], found: [] });
  expect(await check(object(`${five}m() { return 'a'; }`))).toEqual({
    verified: [],
    found: ["4:7 TS2322 Type 'string' is not assignable to type 'number'."],
  });
});

test('a typed object supplies the parameter and result of its arrow field', async () => {
  const code = `const urls: Record<'main', (name: string) => string> = {
  /** @ensures result.endsWith(name) */
  main: name => \`https://main.example/\${name}\`,
};
export const all = [urls.main];`;
  expect(await check(code, false, 'ts')).toEqual({ verified: ['urls.main'], found: [] });
  expect(await check(code.replace('result.endsWith', '!result.endsWith'), false, 'ts')).toEqual({
    verified: [],
    found: ['2:16 Postcondition failed'],
  });
});

test.each(modes)('a contract on a nested field (isolated %s)', async (isolated) => {
  const code = `export const locale = {
    relativeTime: {
      /** @param {int} n
       * @returns {string}
       * @ensures kept: result === String(n) + ' perc' */
      mm: n => \`\${n} perc\`,
    },
  };`;
  expect(await check(code, isolated)).toEqual({ verified: ['locale.relativeTime.mm'], found: [] });
  expect(await check(code.replace('===', '!=='), isolated)).toEqual({
    verified: [],
    found: ['5:25 Postcondition failed'],
  });
  for (const path of ['locale.relativeTime', 'locale.relativeTime.mm']) {
    const replaced = await check(code + '\n' + path + ' = other;', isolated);
    expect(replaced.found[0]).toContain(path + ' may be replaced');
  }
});

test('a quoted key stays separate from a nested path and carries its type', async () => {
  const code = `export const texts: {
    'row.closed': (place: string) => string;
    row: { closed: (place: string) => string };
  } = {
    /** @ensures kept: result.startsWith(place) */
    'row.closed': place => place + ' is closed',
    row: {
      /** @ensures kept: result.endsWith(place) */
      closed: place => 'closed in ' + place,
    }
  };`;
  expect(await check(code, false, 'ts')).toEqual({ verified: ['texts.row.closed', 'texts["row.closed"]'], found: [] });
  expect(await check(code.replace('result.startsWith', '!result.startsWith'), false, 'ts')).toEqual({
    verified: ['texts.row.closed'],
    found: ['5:24 Postcondition failed'],
  });
});

test('a quoted key with a dot has its own proof and counterexample', async () => {
  await expectProofPair({
    source: `export const texts = {
      /** @ensures target: result.startsWith(place) */
      'row.closed': (place: string): string => place + ' is closed',
    };`,
    name: 'texts["row.closed"]',
    property: 'result.startsWith(place)',
    replacement: '!result.startsWith(place)',
    witness: { place: expect.any(String) },
  });
});
