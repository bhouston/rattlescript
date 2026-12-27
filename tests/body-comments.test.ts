import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

// `@invariant` and `@decreases` before a loop, and `@assert` before a statement.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-body-comments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, ext = 'ts', options: Options = {}) {
  const file = join(dir, 'case' + ++id + '.' + ext);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
}
const helpers = "import { assert, decreases, invariant, requires } from '@rattlescript/core';\n";

// The comment starts on line 6.
const count = (comment: string, loop = 'while (i !== n) { i += 1n; k += 1n; }') => `/** @requires n >= 0n
 * @ensures result === n */
export function count(n: bigint): bigint {
  let i = 0n;
  let k = 0n;
  ${comment}
  ${loop}
  return k;
}`;
const proof = '/** @invariant 0n <= i && i <= n && k === i\n   * @decreases n - i */';

test.each([
  ['one line for each tag', count(proof)],
  ['a measure before the invariant', count('/** @decreases n - i\n * @invariant 0n <= i && i <= n && k === i */')],
  [
    'several tags over several lines',
    count(
      '/**\n * Notes.\n * @invariant 0n <= i\n *   && i <= n\n * @invariant k\n *   === i;\n * @decreases\n *   n - i\n */',
    ),
  ],
  ['no annotation, with the inferred relation between the counters', count('')],
  ['a body without braces', count(proof.replace('k === i', 'k === 0n'), 'while (i !== n) i++;\n  k = i;')],
  [
    'a body with a local that has a name of the clause',
    count(proof, 'while (i !== n) { const n = 1n; i += n; k += n; }'),
  ],
  [
    'an invariant from a comment and one from a call',
    helpers +
      count(
        '/** @invariant k === i */',
        'while (i !== n) { invariant(0n <= i && i <= n); decreases(n - i); i++; k++; }',
      ),
  ],
  ['an assertion and an invariant in one comment', count(proof.replace('/**', '/** @assert k === 0n\n *'))],
  [
    'nested loops without braces',
    `/** @ensures 0n <= result */
export function count(n: bigint): bigint {
  let i = 0n;
  let k = 0n;
  /** @invariant 0n <= k
   * @decreases i < n ? n - i : 0n */
  while (i < n)
    /** @invariant 0n <= k
     * @decreases i < n ? n - i : 0n */
    for (; i < n; i++) k++;
  return k;
}`,
  ],
  [
    'the counter of a for loop and the index of a for...of loop',
    `/** @ensures 0 <= result && result <= xs.length */
export function count(xs: readonly number[]): number {
  let a = 0;
  /** @invariant 0 <= a && a <= i */
  for (let i = 0; i < xs.length; i++) if (xs[i] > 0) a++;
  let b = 0;
  /** @invariant 0 <= b && b <= i */
  for (const [i, x] of xs.entries()) if (x > 0) b++;
  return b;
}`,
  ],
])('a loop comment verifies with %s', async (_name, text) => {
  expect(await check(text)).toEqual({ verified: ['count'], problems: [] });
});

const own = 'on its own line directly before';
test.each([
  [
    'a false invariant, at its line',
    count('/**\n * @invariant 0n <= i\n *   && i <= n\n * @invariant k ===\n *   i + 1n\n * @decreases n - i\n */'),
    '9:15 Loop invariant failed on entry',
  ],
  ['an invariant that the body breaks', count(proof, 'while (i !== n) i++;'), '6:18 Loop invariant not preserved'],
  ['a measure that grows', count(proof.replace('n - i', 'i')), '7:17 Loop measure did not strictly decrease'],
  [
    'a second measure',
    count(proof.replace(' */', '\n * @decreases n */')),
    '8:4 Expected one @decreases before a loop',
  ],
  [
    'a measure in a comment and in a call',
    helpers + count(proof, 'while (i !== n) { decreases(n - i); i++; k++; }'),
    'Unsupported statement',
  ],
  [
    'an invariant in a call after a measure in a comment',
    helpers + count('/** @decreases n - i */', 'while (i !== n) { invariant(k === i); i++; k++; }'),
    'Unsupported loop. Put invariants before decreases',
  ],
  [
    'a call that a hidden name moves into its own block',
    helpers + count(proof, 'while (i !== n) { invariant(k === 7n); const n = 1n; i += n; k += n; }'),
    'Unsupported statement',
  ],
  [
    'no annotation and a step that changes',
    count('', 'while (i !== n) { i += 1n; k += i; }'),
    '2:13 Postcondition failed. No inferred invariant proves it. Write an invariant for the loop at line 7',
  ],
  ['a precondition', count('/** @requires n > 0n */'), '6:7 @requires belongs to a function. Use @invariant'],
  ['prose', count('/** @invariant i is small */'), '6:7 Expected one expression after @invariant'],
  ['a typo', count('/** @invarient 0n <= i */'), '6:7 Unknown contract tag @invarient. Did you mean @invariant?'],
  ['an ordinary comment', count('// @invariant 0n <= i'), '6:6 Contract tag @invariant is ignored'],
  ['another statement', count('/** @invariant k === 0n */\n  k = 0n;'), `6:7 Expected @invariant ${own} a loop`],
  ['two comments', count('/** @invariant 0n <= i */\n' + proof), `6:7 Expected @invariant ${own} a loop`],
  ['a label', count(proof + ' outer:'), `6:7 Expected @invariant ${own} a loop`],
  ['a do loop', count(proof, 'do { i++; k++; } while (i !== n);'), 'Unsupported statement: DoStatement'],
  [
    'a side effect',
    count('/** @invariant i++ >= 0n */'),
    'Unsupported ++ as a value, except at the start of a while condition or in an index. Update i in its own statement',
  ],
  [
    'the element of a for...of loop',
    'export function f(xs: readonly number[]): number {\n  /** @invariant x === x */\n  for (const x of xs) {}\n  return 0;\n}',
    "2:18 Unknown or unsupported variable 'x'",
  ],
  [
    'a function inside a function',
    `export function f(n: bigint): bigint {\n  const g = () => {\n    ${proof}\n    while (true) {}\n  };\n  return n;\n}`,
    `3:9 Expected @invariant ${own} a loop of a checked function`,
  ],
  [
    'a class without contracts',
    'export class A {\n  m(n: number) {\n    /** @decreases n */\n    while (n > 0) n--;\n  }\n}',
    `3:9 Expected @decreases ${own} a loop of a checked function`,
  ],
  [
    'a program function with the name of a contract function',
    count('/** @invariant implies(true, k === i) */') + '\nexport function implies(): boolean { return true; }',
    '6:7 Contracts cannot call implies',
  ],
])('a loop comment is rejected with %s', async (_name, text, message) => {
  const { verified, problems } = await check(text);
  expect(verified).not.toContain('count');
  expect(problems.join('\n')).toContain(message);
});

test('a component is not checked, so a comment in it is an error', async () => {
  const { problems } = await check(
    'export function F(n: number) {\n  /** @assert n > 0 */\n  let i = 0;\n  /** @invariant i > 0 */\n  while (i < n) i++;\n  return <div />;\n}',
    'tsx',
  );
  expect(problems[0]).toContain('2:7 Expected @assert');
});

// The example of issue #230. The scan runs from the end, and the invariant describes the suffix it has seen.
const scan = `/**
 * @param {readonly float64[]} array
 * @returns {boolean}
 * @ensures result === array.some(value => value >= 65535)
 */
export function needsUint32(array) {
  /**
   * @invariant -1 <= i && i < array.length
   * @invariant forall(i + 1, array.length, j => !(array[j] >= 65535))
   * @decreases i + 1
   */
  for (let i = array.length - 1; i >= 0; --i) {
    if (array[i] >= 65535) return true;
  }
  return false;
}`;
test.each([{ isolated: true }, {}])('a reverse scan with an early return is checked with %o', async (options) => {
  const run = async (from = '', to = '') => check(scan.replace(from, to), 'js', options);
  expect(await run()).toEqual({ verified: ['needsUint32'], problems: [] });
  // Every other element, the last element and the threshold.
  expect((await run('--i', 'i -= 2')).problems).toEqual(['8:17 Loop invariant not preserved']);
  expect((await run('length - 1; i', 'length - 2; i')).problems).toEqual(['8:17 Loop invariant failed on entry']);
  expect((await run('[i] >= 65535', '[i] >= 65536')).problems).toEqual(['9:17 Loop invariant not preserved']);
  // An empty array has no element that reaches the limit.
  expect((await run('return false', 'return array.length === 0')).problems).toEqual(['4:13 Postcondition failed']);
});

test('an isolated comment can use constants and quantifiers of its own only', async () => {
  const text = `const LIMIT = 3;
/** @param {int} n
 * @returns {int}
 * @requires 0 <= n && n < LIMIT_
 * @ensures result === n */
export function f(n) {
  let i = 0;
  /** @invariant 0 <= i && i <= n && i < LIMIT */
  while (i !== n) i++;
  /** @assert exists(0, 3, (k) => k === i) */
  return i;
}
`.replace('LIMIT_', '3');
  const isolated = (code: string) => check(code, 'js', { isolated: true });
  expect(await isolated(text.replace(' */\n  while', '\n   * @decreases n - i */\n  while'))).toEqual({
    verified: ['f'],
    problems: [],
  });
  const measured = text.replace(' */\n  while', '\n   * @decreases n - i */\n  while');
  expect((await isolated(measured + 'function exists() { return true; }')).problems[0]).toContain(
    'Contracts cannot call exists',
  );
  // Code cannot use the quantifier of the comment.
  expect(
    (await isolated(measured.replace('return i;', 'return forall(0, 1, (k) => true) ? i : i;'))).problems[0],
  ).toContain("Cannot find name 'forall'");
  expect((await isolated(measured + 'function g(n) {\n  /** @assert n > 1 */\n  return n;\n}')).problems).toEqual([
    `15:7 Expected @assert ${own} a statement in a block of a checked function`,
  ]);
});

const identity = (body: string) => `/** @ensures result === n */
export function f(n: bigint): bigint {
  ${body}
}`;

test('an assertion in a comment is checked, and later code can use it', async () => {
  expect((await check(identity('/** @assert n > 100n */\n  const a = n;\n  return a;'))).problems).toEqual([
    '3:15 Assertion failed',
  ]);
  const branch =
    'if (n > 5n) {\n    /** @assert n > 4n\n     *   && n > 3n\n     * @assert n > 5n */\n    return n;\n  }\n  return n;';
  expect(await check(identity(branch))).toEqual({ verified: ['f'], problems: [] });
  expect((await check(identity(branch.replace('n > 5n */', 'n > 6n */')))).problems).toEqual(['6:16 Assertion failed']);
});

test.each([
  ['at the end of a block', '{\n    /** @assert n > 4n */\n  }\n  return n;', `4:9 Expected @assert ${own}`],
  [
    'before a branch without braces',
    'if (n > 5n)\n    /** @assert n > 4n */\n    return n;\n  return n;',
    '4:9 Expected',
  ],
  ['before an expression', 'return /** @assert n > 4n */ n;', '3:14 Expected @assert'],
  ['with prose', '/** @assert n is big */\n  return n;', '3:7 Expected one expression after @assert'],
  [
    'with a template of several lines',
    '/** @assert `a\n   * b` === `a      b` */\n  return n;',
    '3:7 Expected one expression after @assert',
  ],
  [
    'with a string of several lines',
    '/** @assert "a\n b" === "a  b" */\n  return n;',
    '3:7 Expected one expression after @assert',
  ],
  [
    'with a template of several lines and a substitution',
    '/** @assert `${n}\r\n b` === `${n}  b` */\n  return n;',
    '3:7 Expected one expression after @assert',
  ],
  ['with a link', '/** @assert n === {@link n} */\n  return n;', '3:7 Expected one expression after @assert'],
  ['with a typo', '/** @asert n > 4n */\n  return n;', '3:7 Unknown contract tag @asert. Did you mean @assert?'],
  ['in an ordinary comment', '// @assert n > 4n\n  return n;', '3:6 Contract tag @assert is ignored'],
  ['about a later local', '/** @assert a === n */\n  const a = n;\n  return a;', "'a' used before its declaration"],
  ['before a precondition', '/** @assert n > 0n */\n  requires(n > 0n);\n  return n;', 'Unsupported statement'],
  ['as a permission', '/** @reads none */\n  return n;', '3:7 @reads has no meaning inside a function body'],
  ['as a numeric mode', '/** @numeric float64 */\n  return n;', '3:7 @numeric has no meaning inside a function body'],
])('a comment in a body is never ignored %s', async (_name, body, message) => {
  const { verified, problems } = await check(identity(body) + (body.includes('requires') ? '\n' + helpers : ''));
  expect(verified).toEqual([]);
  expect(problems.join('\n')).toContain(message);
});

test('an assertion on a declaration is an error', async () => {
  const { problems } = await check('/** @assert true */\nexport function f(n: bigint): bigint { return n; }');
  expect(problems).toEqual([`1:5 Expected @assert ${own} a statement in a block of a checked function`]);
});

test('an assertion does not narrow a type', async () => {
  const { problems } = await check(
    "/** @requires s === 'a' */\nexport function f(s: 'a' | 'b'): number {\n  /** @assert s === 'a' */\n  const t: 'a' = s;\n  return 0;\n}",
  );
  expect(problems[0]).toContain('4:9 TS2322');
});

const counter = `import type { int } from '@rattlescript/core';
/** @invariant this.total >= 0 */
export class Counter {
  total: int = 0;
  /** @requires n >= 0 && this.total <= 100 && n <= 100
   * @ensures result === n && this.total === old(this.total) + n */
  add(n: int): int {
    const start = this.total;
    let i = 0;
    /**
     * @invariant 0 <= i && i <= n
     * @invariant this.total
     *   === start + i
     * @decreases n - i
     */
    while (i < n) {
      this.total += 1;
      i++;
    }
    /** @assert this.total >= start && implies(n > 3, i > 2) */
    return i;
  }
  /** @ensures result === this.total */
  get now(): int {
    /** @assert this.total >= 0 */
    return this.total;
  }
}`;
const modes: Options[] = [{}, { numericMode: 'safe-integer' }];
test.each(modes)('comments work in the methods and accessors of a TypeScript class with %o', async (options) => {
  expect(await check(counter, 'ts', options)).toEqual({
    verified: ['Counter.constructor', 'Counter.add', 'Counter.get.now'],
    problems: [],
  });
  const broken = async (from: string, to: string) => (await check(counter.replace(from, to), 'ts', options)).problems;
  expect(await broken('=== start + i\n', '=== start + i + 1\n')).toEqual(['12:19 Loop invariant failed on entry']);
  expect(await broken('@decreases n - i', '@decreases i + 1')).toEqual([
    '14:19 Loop measure did not strictly decrease',
  ]);
  expect(await broken('i > 2) */', 'i > 4) */')).toEqual(['20:17 Assertion failed']);
  expect(await broken('@assert this.total >= 0', '@assert this.total > 0')).toEqual(['25:17 Assertion failed']);
  // The comment runs nothing, so it cannot call a method that writes.
  expect((await broken('implies(n > 3, i > 2)', 'this.add(0) === 0'))[0]).toContain('outside executable code');
});

// A call of a method runs its body in the caller, with the comments in it.
const caller = `export class Counter {
  /** @type {int} */
  total = 0;
  /** @param {int} n
   * @returns {int}
   * @requires n >= 0 && n <= 100 && this.total >= 0 && this.total <= 1000
   * @ensures this.total === old(this.total) + n */
  add(n) {
    const start = this.total;
    let i = 0;
    /** @invariant 0 <= i && i <= n && this.total === start + i
     * @decreases n - i */
    while (i < n) {
      this.total += 1;
      i++;
    }
    /** @assert i === n */
    return i;
  }
  /** @returns {int}
   * @requires this.total === 0
   * @ensures result === 5 && this.total === 5 */
  five() {
    const a = this.add(2);
    const b = this.add(3);
    return a + b;
  }
}`;
test.each(modes.flatMap((mode) => [mode, { ...mode, isolated: true }]))(
  'a caller runs a method that has comments in its body with %o',
  async (options) => {
    const run = (from = '', to = '') => check(caller.replace(from, to), 'js', options);
    const { verified, problems } = await run();
    expect(problems).toEqual([]);
    expect(verified).toEqual(expect.arrayContaining(['Counter.add', 'Counter.five']));
    const wrong = await run('result === 5 &&', 'result === 6 &&');
    expect(wrong.verified).not.toContain('Counter.five');
    expect(wrong.problems).toEqual(['22:15 Postcondition failed']);
    // The caller knows only what the invariant says about the field.
    const weak = await run(' && this.total === start + i', '');
    expect(weak.verified).not.toContain('Counter.add');
    expect(weak.verified).not.toContain('Counter.five');
    const failing = await run('@assert i === n', '@assert i > 2');
    expect(failing.verified).not.toContain('Counter.add');
    expect(failing.verified).not.toContain('Counter.five');
  },
);

test('a method without a contract rejects the comments in its body', async () => {
  // With a class invariant, the method would be checked.
  const unchecked = counter.replace(/ {2}\/\*\* @requires[^/]*\*\/\n/, '').replace(/.*@invariant this.*>= 0.*\n/, '');
  expect((await check(unchecked)).problems.join('\n')).toContain('8:8 Expected @invariant');
});

test.each(
  ['js', 'ts'].flatMap((extension) =>
    ['constructor', 'method', 'getter'].flatMap((place) =>
      ['@assert false', '@decreases -1'].map((tag) => [tag, place, extension] as const),
    ),
  ),
)('%s in the comment of a %s is an error in .%s', async (tag, place, extension) => {
  const at = (name: string) => (name === place ? '\n   * ' + tag : '');
  const source = `export class A {
  /** @ensures this.x === 0${at('constructor')} */
  constructor() { this.x = 0; }
  /** @param {number} n
   * @returns {number}
   * @requires n > 0${at('method')}
   * @ensures result === n */
  m(n) { return n; }
  /** @returns {number}
   * @ensures Object.is(result, this.x)${at('getter')} */
  get g() { return this.x; }
}`;
  const typed = source.replace('class A {', 'class A {\n  x: number;').replace('m(n)', 'm(n: number): number');
  const text = extension === 'ts' ? typed.replace('get g()', 'get g(): number') : source;
  const name = { constructor: 'A.constructor', method: 'A.m', getter: 'A.get.g' }[place]!;
  for (const isolated of extension === 'ts' ? [false] : [false, true]) {
    const all = await check(text.replaceAll('\n   * ' + tag, ''), extension, { isolated });
    expect(all).toEqual({ verified: ['A.constructor', 'A.m', 'A.get.g'], problems: [] });
    const { verified, problems } = await check(text, extension, { isolated });
    expect(verified).not.toContain(name);
    expect(problems.join('\n')).toContain(tag.split(' ')[0]);
  }
});

test('a .rts file rejects an assertion in a comment', async () => {
  const { problems } = await check(
    'function f(n: int): int\n  ensures result === n;\n{\n  /** @assert n > 1 */\n  return n;\n}',
    'rts',
  );
  expect(problems[0]).toContain('JSDoc contract tags are not checked in .rts files');
});
