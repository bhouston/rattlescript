import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

// `@invariant` and `@decreases` before a loop, and `@assert` before a statement or the closing brace of a block.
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
const closing = `${own} a statement or the closing brace of a block of a checked function`;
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
  [
    'a call that is not at the start of the body',
    helpers + count(proof, 'while (i !== n) { i++; invariant(k === i - 1n); k++; }'),
    '9:26 Unsupported statement: ExpressionStatement. Put invariant first in the body of a loop',
  ],
  [
    'a no-break space after the tag',
    count('/** @invariant\u00a00n <= i */'),
    '6:7 Expected one expression after @invariant',
  ],
  ['a form feed after the tag', count('/** @decreases\fn - i */'), '6:7 Expected one expression after @decreases'],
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
    'export function f(n: bigint): bigint {\n  const g = () => {\n    /** @invariant n < 0n */\n    while (true) {}\n  };\n  return n;\n}',
    '3:9 Nothing calls the function that this comment is in, so nothing checks it',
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
    `15:7 Expected @assert ${closing}`,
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
  [
    'with a no-break space after the tag',
    '/** @assert\u00a0n === n */\n  return n;',
    '3:7 Expected one expression after @assert',
  ],
  [
    'with a form feed after the tag',
    '/** @assert\fn === n */\n  return n;',
    '3:7 Expected one expression after @assert',
  ],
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

// The last thing in a block has no statement after it, so the comment stands before the closing brace.
const last = `const LIMIT = 10n;
/** @requires 0n <= n && n <= LIMIT
 * @ensures result === n */
export function count(n: bigint): bigint {
  let i = 0n;
  let k = 0n;
  /** @invariant 0n <= i && i <= n && k === i
   * @decreases n - i */
  while (i !== n) {
    i += 1n;
    k += 1n;
    /** @assert k === i && k <= LIMIT */
  }
  if (k > 5n) {
    /** @assert n > 5n */
  } else {
    k = n;
    /**
     * @assert k
     *   <= 5n
     */
  }
  {
    const LIMIT = k;
    /** @assert LIMIT === n */
  }
  return k;
}
/** @requires n > 0 */
export function nothing(n: number): void {
  const m = n + 1;
  /** @assert m >= 1 */
}
/** @requires n > 0 */
export const arrow = (n: number): void => {
  /** @assert n > 0 */
};`;
test('an assertion before the closing brace of a block is checked there', async () => {
  expect(await check(last)).toEqual({ verified: ['count', 'nothing', 'arrow'], problems: [] });
  const broken = async (from: string, to: string) => {
    const { verified, problems } = await check(last.replace(from, to));
    return [verified.join(' '), ...problems];
  };
  // After the step, before the test of the loop.
  expect(await broken('@assert k === i &&', '@assert k === i - 1n &&')).toEqual([
    'nothing arrow',
    '12:17 Assertion failed',
  ]);
  expect(await broken('k <= LIMIT */', 'k < LIMIT */')).toEqual(['nothing arrow', '12:17 Assertion failed']);
  expect(await broken('@assert n > 5n', '@assert n > 6n')).toEqual(['nothing arrow', '15:17 Assertion failed']);
  expect(await broken('*   <= 5n', '*   < 5n')).toEqual(['nothing arrow', '19:16 Assertion failed']);
  // The local of the block, not the constant of the module.
  expect(await broken('@assert LIMIT === n', '@assert LIMIT === 10n')).toEqual([
    'nothing arrow',
    '25:17 Assertion failed',
  ]);
  expect(await broken('@assert m >= 1', '@assert m > 1')).toEqual(['count arrow', '32:15 Assertion failed']);
  expect(await broken('@assert n > 0 */\n};', '@assert n > 1 */\n};')).toEqual([
    'count nothing',
    '36:15 Assertion failed',
  ]);
});

// Without the lemma the check is inconclusive. A use at the end of a block holds after the block.
const lastLemma = (block: string) => `import type { int } from '@rattlescript/core';
/**
 * @lemma
 * @requires 0 <= i && i <= j && j < a.length
 * @requires forall(0, a.length - 1, (k) => a[k] <= a[k + 1])
 * @ensures a[i] <= a[j]
 * @decreases j - i
 */
function ordered(a: readonly bigint[], i: int, j: int): void {
  if (i < j) ordered(a, i, j - 1);
}
/**
 * @requires xs.length > 0 && forall(0, xs.length - 1, (k) => xs[k] <= xs[k + 1])
 * @ensures result >= 0n
 */
export function spread(xs: readonly bigint[]): bigint {
  ${block}
  return xs[xs.length - 1]! - xs[0]!;
}`;
test('a lemma before the closing brace of a block is used there', async () => {
  const use = '@lemma ordered(xs, 0, xs.length - 1)';
  expect((await check(lastLemma(`{\n    /** ${use} */\n  }`))).verified).toEqual(['ordered', 'spread']);
  const without = await check(lastLemma('{\n  }'));
  expect(without.verified).toEqual(['ordered']);
  expect(without.problems.join('\n')).toContain('Postcondition');
  // Its precondition is proved at the brace.
  const early = await check(lastLemma(`{\n    /** ${use.replace('0,', '1,')} */\n  }`));
  expect(early.verified).toEqual(['ordered']);
  expect(early.problems.join('\n')).toContain('18:16 Precondition failed calling ordered');
});

test.each([
  ['after a statement on its line', 'const a = n; /** @assert a > 4n */\n  return a;', '3:20 Expected @assert'],
  ['after a statement on the line of the brace', '{\n    const a = n; /** @assert a > 4n */ }\n  return n;', '4:22'],
  ['in a block of one line', '{ /** @assert n > 4n */ }\n  return n;', '3:9 Expected @assert'],
  ['before a line comment', '{\n    /** @assert n > 4n */\n    // The end.\n  }\n  return n;', '4:9 Expected'],
  ['before another comment', '{\n    /** @assert n > 4n */\n    /** Notes. */\n  }\n  return n;', '4:9 Expected'],
  ['before else', 'if (n > 4n) {\n  }\n  /** @assert n > 4n */\n  else {\n  }\n  return n;', '5:7 Expected @assert'],
  [
    'at the end of an object',
    'const o = {\n    a: n,\n    /** @assert n > 4n */\n  };\n  return o.a;',
    '5:9 Expected @assert',
  ],
  [
    'at the end of a switch',
    'switch (n) {\n    case 1n:\n      break;\n    /** @assert n > 4n */\n  }\n  return n;',
    '6:9 Expected @assert',
  ],
  [
    'at the end of a function inside the function',
    'const g = () => {\n    /** @assert n > 4n */\n  };\n  return n;',
    '4:9 Nothing calls the function that this comment is in, so nothing checks it',
  ],
  [
    'at the end of a callback',
    '[1n].forEach((x) => {\n    /** @assert n > 4n */\n  });\n  return n;',
    'Unsupported statement: ExpressionStatement',
  ],
  ['with an invariant', '{\n    /** @invariant n > 4n */\n  }\n  return n;', '4:9 Expected @invariant'],
  ['with a precondition', '{\n    /** @requires n > 4n */\n  }\n  return n;', '4:9 @requires has no meaning'],
  ['with prose', '{\n    /** @assert n is big */\n  }\n  return n;', '4:9 Expected one expression after @assert'],
  ['without an expression', '{\n    /** @assert */\n  }\n  return n;', '4:9 Expected one expression after @assert'],
  ['with a typo', '{\n    /** @asert n > 4n */\n  }\n  return n;', '4:9 Unknown contract tag @asert'],
  ['in an ordinary comment', '{\n    /* @assert n > 4n */\n  }\n  return n;', '4:8 Contract tag @assert is ignored'],
  [
    'about a local of an inner block',
    '{\n    {\n      const a = n;\n    }\n    /** @assert a === n */\n  }\n  return n;',
    "Cannot find name 'a'",
  ],
])('a comment at the end of a block is never ignored %s', async (_name, body, message) => {
  const { verified, problems } = await check(identity(body));
  expect(verified).toEqual([]);
  expect(problems.join('\n')).toContain(message);
});

test('an assertion before a statement after a case is checked there', async () => {
  const text = identity(
    'switch (n) {\n    case 1n:\n      /** @assert n === 1n */\n      return 1n;\n    default:\n      /** @assert n !== 1n */\n      return n;\n  }',
  );
  expect(await check(text)).toEqual({ verified: ['f'], problems: [] });
  expect((await check(text.replace('@assert n === 1n', '@assert n > 1n'))).problems).toEqual(['5:19 Assertion failed']);
  expect((await check(text.replace('@assert n !== 1n', '@assert n !== 2n'))).problems).toEqual([
    '8:19 Assertion failed',
  ]);
  // Before a case, the comment is before no statement.
  expect((await check(text.replace('    default:', '    /** @assert n === 1n */\n    default:'))).problems).toEqual([
    `7:9 Expected @assert ${closing}`,
  ]);
});

// The clauses of the contract go before braces that are added around the body. The assertion stays inside them.
const hiding = `const LIMIT = 10n;
/** @requires 0n <= n && n <= LIMIT */
export function f(n: bigint): void {
  const LIMIT = n + 1n;
  let i = 0n;
  /** @invariant 0n <= i && i <= n
   * @decreases n - i */
  while (i < n) {
    const n = i;
    i += 1n;
    /** @assert n === i - 1n */
  }
  /** @assert LIMIT > n */
}`;
test('an assertion at the end of a body means the local that hides a name of the contract', async () => {
  expect(await check(hiding)).toEqual({ verified: ['f'], problems: [] });
  // The constant of the module is 10n, and n can be 10n.
  expect((await check(hiding.replace('const LIMIT = n + 1n', 'const M = n + 1n'))).problems).toEqual([
    '13:15 Assertion failed',
  ]);
  expect((await check(hiding.replace('@assert n === i - 1n', '@assert n === i'))).problems).toEqual([
    '11:17 Assertion failed',
  ]);
});

const lastInClass = `export class Counter {
  /** @type {int} */
  total = 0;
  /** @param {int} n
   * @returns {void}
   * @requires n >= 0 && n <= 100 && this.total >= 0 && this.total <= 1000
   * @ensures this.total === old(this.total) + n */
  add(n) {
    const start = this.total;
    if (n > 0) {
      this.total += n;
      /** @assert this.total > start */
    }
    /** @assert this.total >= start */
  }
}
/** @param {int} n
 * @returns {void}
 * @requires 0 < n && n < 100 */
export function f(n) {
  const m = n + 1;
  /** @assert m > 1 */
}`;
test.each([{}, { isolated: true }])(
  'an assertion before a closing brace works in a class and with %o',
  async (options) => {
    const run = async (from = '', to = '') => {
      const { verified, problems } = await check(lastInClass.replace(from, to), 'js', options);
      return [
        verified
          .filter((name) => name !== 'Counter.constructor')
          .toSorted()
          .join(' '),
        ...problems,
      ];
    };
    expect(await run()).toEqual(['Counter.add f']);
    expect(await run('this.total > start */', 'this.total > start + 1 */')).toEqual(['f', '12:19 Assertion failed']);
    expect(await run('this.total >= start */', 'this.total > start */')).toEqual(['f', '14:17 Assertion failed']);
    expect(await run('@assert m > 1', '@assert m > 2')).toEqual(['Counter.add', '22:15 Assertion failed']);
  },
);

test('only the last comment before the brace is read, and an earlier one is an error', async () => {
  const body = '{\n    /** @assert n > 4n */\n    /** @assert n === n */\n  }\n  return n;';
  expect(await check(identity(body))).toEqual({ verified: [], problems: [`4:9 Expected @assert ${closing}`] });
});

test('a comment at the end of a class or of a module is an error', async () => {
  const cls = await check(
    'export class A {\n  /** @ensures result === 1 */\n  m(): number {\n    return 1;\n  }\n  /** @assert 1 > 2 */\n}',
  );
  expect(cls.problems.join('\n')).toContain('6:7 Expected @assert');
  const mod = await check(identity('return n;') + '\n/** @assert 1 > 2 */\n');
  expect(mod).toEqual({ verified: [], problems: [`5:5 Expected @assert ${closing}`] });
});

test.each([
  ['return n;', 'return n;'],
  ['throw new RangeError();', 'return n;'],
  ['while (true) {\n    break;', '}\n  return n;'],
  ['while (true) {\n    continue;', '}\n  return n;'],
])('an assertion after %s is refused, because nothing gets to it', async (before, after) => {
  const { verified, problems } = await check(
    identity(`${before}\n  /** @assert n > 4n */\n${after === 'return n;' ? '' : after}`),
  );
  expect(verified).toEqual([]);
  expect(problems.join('\n')).toContain(
    'Nothing gets to this @assert, because the statement before it leaves the block. Put the comment before that statement',
  );
});

test('an assertion on a declaration is an error', async () => {
  const { problems } = await check('/** @assert true */\nexport function f(n: bigint): bigint { return n; }');
  expect(problems).toEqual([`1:5 Expected @assert ${closing}`]);
});

// The byte order mark is no character of the first line.
test.each([{}, { isolated: true }])(
  'a file with a byte order mark is read like one without with %o',
  async (options) => {
    const text = `/** @param {bigint} n @returns {bigint} @requires n >= 0n @ensures result === n */ export function f(n) { let i = 0n;
  /** @invariant i <= n
   * @decreases n - i */
  while (i < n) i++;
  /** @assert i === n */
  return i;
}`;
    for (const mark of ['', '\ufeff']) {
      const run = async (from = '', to = '') => (await check(mark + text.replace(from, to), 'js', options)).problems;
      expect(await check(mark + text, 'js', options)).toEqual({ verified: ['f'], problems: [] });
      expect(await run('@invariant i <= n', '@invariant i < n')).toEqual(['2:18 Loop invariant failed on entry']);
      expect(await run('@assert i === n', '@assert i > n')).toEqual(['5:15 Assertion failed']);
      expect(await run('@ensures result === n', '@ensures result > n')).toEqual(['1:68 Postcondition failed']);
    }
  },
);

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
