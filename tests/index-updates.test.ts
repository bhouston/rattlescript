import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-index-updates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = false) {
  const path = join(dir, `case${++index}.js`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}
const f = (body: string, ensures: string, requires = 'xs.length >= 3') => `/** @param {readonly number[]} xs
 * @returns {number}
 * @requires ${requires}
 * @ensures ${ensures} */
export function f(xs) {
  let i = 0;
  let j = 2;
  ${body}
}
`;

test.each([
  ['a postfix update', 'const a = xs[i++]; return i === 1 ? a : 9;', 'Object.is(result, xs[0])'],
  ['a prefix update', 'const a = xs[++i]; return i === 1 ? a : 9;', 'Object.is(result, xs[1])'],
  ['a postfix decrement', 'const a = xs[j--]; return j === 1 ? a : 9;', 'Object.is(result, xs[2])'],
  ['a prefix decrement', 'const a = xs[--j]; return j === 1 ? a : 9;', 'Object.is(result, xs[1])'],
  ['a return', 'return xs[i++];', 'Object.is(result, xs[0])'],
  ['two updates', 'const a = xs[i++] + xs[--j]; return i + j === 2 ? a : 9;', 'Object.is(result, xs[0] + xs[1])'],
  ['an assignment', 'let a = xs[2]; a = xs[++i]; return a;', 'Object.is(result, xs[1])'],
  ['a condition', 'const a = xs[i++] > 0 ? 1 : 2; return a;', 'result === (xs[0] > 0 ? 1 : 2)'],
])('checks %s in an index', async (_, body, ensures) => {
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(f(body, ensures))}`);
  const xs = [5, 7, 11];
  expect(new Function('xs', 'result', `return ${ensures}`)(xs, run(xs))).toBe(true);
  for (const isolated of [false, true]) {
    expect(await check(f(body, ensures), isolated)).toEqual({ verified: ['f'], messages: '' });
    // The same code with the claim of the other order.
    const wrong = ensures.replace(/xs\[(\d)\]/, (__, at) => `xs[${(Number(at) + 1) % 3}]`);
    expect((await check(f(body, wrong), isolated)).verified).toEqual([]);
  }
});

test.each([
  ['the variable twice', 'const a = xs[i++] + i; return a;'],
  ['the assigned variable', 'i = xs[i++]; return i;'],
  ['two updates of a variable', 'const a = xs[i++] - xs[i++]; return a;'],
  ['a right operand', 'const a = j === 2 && xs[i++] > 0; return a ? 1 : 0;'],
  ['a branch', 'const a = j === 2 ? xs[i++] : 0; return a;'],
  ['a test of if', 'if (xs[i++] > 0) return 1; return 0;'],
  ['an argument', 'const a = Math.abs(xs[i++]); return a;'],
  ['a try block', 'try { const a = xs[i++]; return a; } catch { return i; }'],
])('refuses an update with %s', async (_, body) => {
  const { verified, messages } = await check(f(body, 'true'));
  expect(verified).toEqual([]);
  expect(messages).toMatch(/Unsupported (?:\+\+ as a value|statement)/);
});

// A default runs only for undefined, so the update may not run.
test.each([
  ['a default', "const [a = xs[i++]] = 'x'.split(',');", 0],
  ['a default with a prefix update', "const [a = xs[++i]] = 'x'.split(',');", 0],
  ['a default that runs', "const [, a = xs[i++]] = 'x'.split(',');", 1],
  ['a default inside a template', "const [a = `${xs[i++]}`] = 'x'.split(',');", 0],
  ['a default of a let', "let [a = xs[i++]] = 'x'.split(',');", 0],
  ['a default in a second declaration', "const b = 1, [a = xs[i++]] = 'x'.split(',');", 0],
  ['a default of a named split', "const parts = 'x'.split(','); const [a = xs[i++]] = parts;", 0],
  ['a default in an object pattern', "const { a = xs[i++] } = { a: 'x' };", 0],
  ['a default with a prefix update in an object pattern', "const { a = xs[++i] } = { a: 'x' };", 0],
  ['a default of a renamed field', "const { a: b = xs[i++] } = { a: 'x' };", 0],
  ['a default in a nested object pattern', "const { n: { a = xs[i++] } } = { n: { a: 'x' } };", 0],
  ['a default of a nested pattern', "const { n: { a } = { a: xs[++i] } } = { n: { a: 'x' } };", 0],
  ['a default in a nested array pattern', "const [[a = xs[i++]]] = ['x'.split(',')];", 0],
  ['a default after a computed key', "const { ['a']: a = xs[i++] } = { a: 'x' };", 0],
  ['a default in an array assignment', "let a = 'k'; [a = xs[i++]] = 'x'.split(',');", 0],
  ['a default in an object assignment', "let a = 'k'; ({ a = xs[i++] } = { a: 'x' });", 0],
  ['a default of a renamed field in an assignment', "let a = 'k'; ({ a: a = xs[i++] } = { a: 'x' });", 0],
  ['a member of an object', 'const o = { get a() { return xs[i++]; } };', 0],
  ['a field of a class', 'const C = class { a = xs[i++]; };', 0],
  ['a method of a class', 'const C = class { a() { return xs[i++]; } };', 0],
])('refuses an update in %s', async (_, body, value) => {
  const code = (ensures: string) =>
    f(`${body} return i;`, ensures).replace('{readonly number[]}', '{readonly string[]}');
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(code('true'))}`);
  expect(run(['p', 'q', 'r'])).toBe(value);
  for (const ensures of ['result === 0', 'result === 1'])
    expect(await check(code(ensures))).toEqual({ verified: [], messages: expect.stringMatching(/./) });
});

test.each([
  ['an array', 'const a = [xs[i++]]; return i + a.length;', 2],
  ['a spread', 'const a = [...xs, xs[++i]]; return i + a.length;', 5],
  ['an object', 'const a = { b: xs[i++] }; return i;', 1],
  ['a template', 'const a = `a${xs[i++] > 0 ? 1 : 2}`; return i;', 1],
  ['typeof', 'const a = typeof xs[i++]; return i;', 1],
  ['an operand of !', 'const a = !(xs[i++] > 0); return i;', 1],
  ['a left operand of &&', 'const a = xs[i++] > 9 && j === 2; return i;', 1],
  ['a second declaration', 'const a = 1, b = xs[i++]; return i;', 1],
  ['a pattern without a default', 'const { b } = { b: xs[++i] }; return i;', 1],
])('checks an update in %s', async (_, body, value) => {
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(f(body, 'true'))}`);
  const requires = 'xs.length === 3';
  expect(run([5, 7, 11])).toBe(value);
  expect(await check(f(body, `result === ${value}`, requires))).toEqual({ verified: ['f'], messages: '' });
  expect((await check(f(body, `result === ${value - 1}`, requires))).messages).toContain('Postcondition failed');
});

// The array is [0, 0, 0], so the result is what the closure reads.
test.each([
  ['an arrow function', 'const g = () => i; return xs[i++] + g();', 1],
  ['an arrow function before a prefix update', 'const g = () => i; return g() + xs[++i];', 0],
  ['an arrow function in an array', 'const g = () => i; const p = [xs[i++], g()]; return p[1];', 1],
  ['an arrow function before it in an array', 'const g = () => i; const p = [g(), xs[++i]]; return p[0];', 0],
  ['an arrow function with statements', 'const g = () => { const t = i; return t; }; return xs[i++] + g();', 1],
  ['an arrow function that another one calls', 'const g = () => i; const h = () => g(); return xs[i++] + h();', 1],
  ['a stored value', 'const g = () => i; const r = [7, 7]; r[i++] = g(); return r[0];', 1],
  ['a function expression', 'const g = function () { return i; }; return xs[i++] + g();', 1],
  ['a function declaration', 'function g() { return i; } return xs[i++] + g();', 1],
  ['a function declared later', 'return xs[i++] + g(); function g() { return i; }', 1],
  ['a method of an object', 'const o = { g() { return i; } }; return xs[i++] + o.g();', 1],
  ['a getter of an object', 'const o = { get g() { return i; } }; return xs[i++] + o.g;', 1],
])('refuses an update of a variable that is read in %s', async (_, body, value) => {
  const code = (ensures: string) => f(body, ensures, 'xs.length === 3 && forall(0, 3, (k) => xs[k] === 0)');
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(code('true'))}`);
  expect(run([0, 0, 0])).toBe(value);
  for (const ensures of ['result === 0', 'result === 1'])
    expect(await check(code(ensures))).toEqual({
      verified: [],
      messages: expect.stringMatching(/Unsupported \+\+ as a value|Expected a named data field/),
    });
});

test('a closure that does not use the variable does not matter', async () => {
  for (const g of ['() => j', '() => { const i = 2; return i; }', '() => ((i) => i + 2)(1)']) {
    const code = (order: string) =>
      f(`const g = ${g}; const a = xs[i++] + g(); return i;`, `result ${order} 1`, 'xs.length === 3');
    expect(await check(code('==='))).toEqual({ verified: ['f'], messages: '' });
    expect((await check(code('!=='))).messages).toContain('Postcondition failed');
  }
  // A callback of a contract does not run.
  const invariant = '@invariant forall(0, count, (k) => result[k] > 0)';
  expect(positives('', 'true')).toContain(invariant);
  const code = positives('result[count++] = value;', 'forall(0, result.length, (k) => result[k] > 0)').replace(
    invariant,
    '@invariant forall(0, result.length, (k) => k < count && result[k] > 0)',
  );
  expect(await check(code)).toEqual({ verified: ['positives'], messages: '' });
});

test('finds an index out of bounds', async () => {
  expect((await check(f('return xs[i++];', 'true', 'xs.length >= 0'))).messages).toBe('Array index out of bounds');
  expect((await check(f('return xs[--i];', 'true'))).messages).toBe('Array index out of bounds');
});

const positives = (store: string, ensures: string) => `/** @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures ${ensures} */
export function positives(xs) {
  let index = -1, count = 0;
  /** @type {number[]} */
  const result = [];
  /** @invariant index >= 0 && index <= xs.length && count === result.length && count <= index
   * @invariant forall(0, count, (k) => result[k] > 0)
   * @decreases xs.length - index */
  while (++index < xs.length) {
    const value = xs[index];
    if (value > 0) {
      ${store}
    }
  }
  return result;
}
`;
test.each([false, true])('adds elements at the end of an array, isolated: %s', async (isolated) => {
  const all = 'result.length <= xs.length && forall(0, result.length, (k) => result[k] > 0)';
  expect(await check(positives('result[count++] = value;', all), isolated)).toEqual({
    verified: ['positives'],
    messages: '',
  });
  const atLength = positives('result[result.length] = value; count++;', all);
  expect(await check(atLength, isolated)).toEqual({ verified: ['positives'], messages: '' });
  expect(
    (await check(positives('result[count++] = value;', 'result.length === xs.length'), isolated)).verified,
  ).toEqual([]);
  // The element after the end would leave a hole.
  expect((await check(positives('result[++count] = value;', 'true'), isolated)).messages).toContain(
    'Array index out of bounds',
  );
});

test('a store in the array keeps its length', async () => {
  const code = (length: number) => `/** @returns {readonly number[]}
 * @ensures result.length === ${length} && result[0] === 9 */
export function g() {
  let i = 0;
  /** @type {number[]} */
  const r = [1, 2];
  r[i++] = 9;
  return r;
}
`;
  expect(await check(code(2))).toEqual({ verified: ['g'], messages: '' });
  expect((await check(code(3))).verified).toEqual([]);
});

// A loop without invariants that fills the result.
const filling = (loop: string, ensures: string) => `/** @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @requires xs.length <= 1000
 * @ensures ${ensures} */
export function fill(xs) {
  let k = 0;
  /** @type {number[]} */
  const r = [];
  ${loop}
  return r;
}
`;
const each = (body: string) => `for (let i = 0; i < xs.length; i++) { ${body} }`;
const positive = 'forall(0, result.length, (k) => result[k] > 0)';
const same = 'result.length === xs.length && forall(0, xs.length, (k) => Object.is(result[k], xs[k]))';

test.each([
  ['a fixed length', 'while (k < 3) { r[k++] = 7; }', 'result.length === 3', 'result.length === 4'],
  ['a copy', each('r[k++] = xs[i];'), same, 'result.length === xs.length + 1'],
  ['a copy with for...of', 'for (const x of xs) r[k++] = x;', same, 'result.length < xs.length'],
  [
    'a filter',
    each('if (xs[i] > 0) r[k++] = xs[i];'),
    `result.length <= xs.length && ${positive}`,
    'result.length === xs.length',
  ],
  ['a filter with push', 'for (const x of xs) if (x > 0) r.push(x);', positive, 'result.length === xs.length'],
  [
    'a loop that pushes two values',
    'for (const x of xs) { r.push(x); if (x > 0) r.push(1); }',
    'result.length <= 2 * xs.length',
    'result.length <= xs.length',
  ],
  [
    'a loop with other invariants',
    `let i = 0;
  /** @invariant 0 <= i && i <= xs.length && k <= i
   * @decreases xs.length - i */
  while (i < xs.length) {
    if (xs[i] > 0) r[k++] = xs[i];
    i++;
  }`,
    'result.length <= xs.length',
    'result.length === xs.length',
  ],
])('infers the invariant of %s', async (_, loop, holds, fails) => {
  const { fill } = await import(`data:text/javascript,${encodeURIComponent(filling(loop, holds))}`);
  const forall = (from: number, to: number, test: (k: number) => boolean) =>
    Array.from({ length: to - from }, (__, k) => from + k).every(test);
  const xs = [5, -7, 11, 0];
  const holdsFor = (ensures: string) =>
    new Function('xs', 'result', 'forall', `return ${ensures}`)(xs, fill(xs), forall);
  expect([holdsFor(holds), holdsFor(fails)]).toEqual([true, false]);
  expect(await check(filling(loop, holds))).toEqual({ verified: ['fill'], messages: '' });
  expect((await check(filling(loop, fails))).verified).toEqual([]);
});

test.each([
  ['a counter that starts after the end', 'k = 1; while (k < 3) { r[k++] = 7; }'],
  ['a counter that skips an index', 'while (k < 9) { r[k++] = 7; k++; }'],
])('rejects %s', async (_, loop) => {
  expect((await check(filling(loop, 'true'))).verified).toEqual([]);
});

test('infers the invariant of a local with the name of the result', async () => {
  const named = (ensures: string) =>
    filling('for (const x of xs) if (x > 0) r.push(x);', ensures).replaceAll(/\br\b/g, 'result');
  expect(await check(named(positive))).toEqual({ verified: ['fill'], messages: '' });
  expect((await check(named('result.length === xs.length'))).verified).toEqual([]);
  const all = (test: string) => `/** @param {readonly number[]} xs
 * @returns {boolean}
 * @ensures result === forall(0, xs.length, (k) => xs[k] > 0) */
export function all(xs) {
  let result = true;
  for (let i = 0; i < xs.length; i++) if (${test}) result = false;
  return result;
}
`;
  expect(await check(all('!(xs[i] > 0)'))).toEqual({ verified: ['all'], messages: '' });
  expect((await check(all('xs[i] < 0'))).verified).toEqual([]);
});

test('a guess about a loop gets a small part of the steps that a proof can take', async () => {
  const path = join(dir, 'steps.ts');
  writeFileSync(
    path,
    `import { forall, type int } from '@verifyscript/core';
/** @requires xs.length <= 1000
 * @ensures result.length === xs.length && forall(0, xs.length, (k) => result[k] === xs[k]) */
export function f(xs: readonly int[]): readonly int[] {
  const r: int[] = []; for (const x of xs) r.push(x, x); return r;
}
`,
  );
  const steps: number[] = [];
  const { verified } = await verify([path], {
    onQuery: ({ message, resources }) => message.startsWith('Loop invariant') && steps.push(resources),
  });
  expect(verified).toEqual([]);
  // Z3 stops soon after a limit, not exactly at it.
  expect(Math.max(...steps)).toBeLessThan(1_500_000);
});

test('only a loop without an invariant of its own is named in a failure', async () => {
  const loop = (invariant: string) => `/** @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length === xs.length + 1 */
export function f(xs) {
  /** @type {number[]} */
  const r = [];
  let k = 0;
  ${invariant}
  for (let i = 0; i < xs.length; i++) { r[k++] = 1; if (xs[i] > 1) k = 0; }
  return r;
}
`;
  expect((await check(loop(''))).messages).toContain('No inferred invariant proves it');
  const own = await check(
    loop(
      '/** @invariant 0 <= i && i <= xs.length && 0 <= k && k <= i && k <= r.length\n   * @decreases xs.length - i */',
    ),
  );
  expect(own.verified).toEqual([]);
  expect(own.messages).toContain('Postcondition failed');
  expect(own.messages).not.toContain('No inferred invariant proves it');
});

test('many guesses do not displace the ones that prove a contract', async () => {
  const path = join(dir, 'many.ts');
  const code = (highest: string) => `import { forall, type int } from '@verifyscript/core';
/** @requires xs.length <= 1000
 * @ensures forall(0, xs.length, (k) => xs[k]! <= result) */
export function largest(xs: readonly int[]): int {
  let result: int = 0; let m: int = 0;
  for (const x of xs) { if (x > ${highest}) m = x; if (x < result) result = x; }
  return m;
}
/** @requires xs.length <= 1000
 * @ensures result.length === xs.length && forall(0, xs.length, (k) => result[k] === xs[k])
 * @ensures forall(0, result.length, (k) => result[k] === xs[k]) */
export function copy(xs: readonly int[]): readonly int[] {
  const r: int[] = []; const s: int[] = []; const t: int[] = []; let c: int = 0;
  for (const x of xs) { s.push(x); t.push(1); r.push(x); if (x > 0) c++; }
  const one: int[] = [1];
  return one[c > xs.length ? 1 : 0]! === 1 ? r : s;
}
`;
  const names = async (highest: string) => (writeFileSync(path, code(highest)), (await verify([path])).verified);
  expect(await names('m')).toEqual(['largest', 'copy']);
  expect(await names('m + 1')).not.toContain('largest');
});
