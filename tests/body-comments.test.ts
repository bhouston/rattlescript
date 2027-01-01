import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';

// `@invariant` and `@decreases` before a loop, and `@assert` before a statement or the closing brace of a block.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-body-comments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, ext = 'ts', options: Options = {}) {
  const file = join(dir, 'case' + ++id + '.' + ext);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
}
const helpers = "import { assert, decreases, invariant, requires } from '@verifyscript/core';\n";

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
  // For n = 0n the first pass goes past the limit.
  ['a do loop', count(proof, 'do { i++; k++; } while (i !== n);'), '6:18 Loop invariant not preserved'],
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
const lastLemma = (block: string) => `import type { int } from '@verifyscript/core';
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
  expect(without.problems.join('\n')).toMatch(
    /14:13 (?:Postcondition failed|Inconclusive solver result for unproved postcondition)/,
  );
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
    '6:9 Nothing gets to this @assert',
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
  // Before a case, the comment is at the end of the case above it, which the return leaves.
  expect(
    (await check(text.replace('    default:', '    /** @assert n === 1n */\n    default:'))).problems.join('\n'),
  ).toContain('7:9 Nothing gets to this @assert');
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

const counter = `import type { int } from '@verifyscript/core';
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

// A comment before the whole branch of an `if` or the whole body of a loop, and one after the last statement of a
// `case`. Each means the call in the braces that could stand there. Node runs the call to say which program is wrong.
const places: [name: string, comment: string, call: string, wrong: [from: string, to: string][]][] = [
  [
    'the branch of an if',
    'if (n > 3n)\n    /** @assert n > 3n */\n    r = n;',
    'if (n > 3n) { assert(n > 3n); r = n; }',
    [
      ['assert n > 3n', 'assert n > 4n'],
      // The statement stays in the branch.
      ['@ensures true', '@ensures result === n'],
    ],
  ],
  [
    'both branches of an if',
    'if (n > 3n)\n    /** @assert n > 3n */\n    r = 1n;\n  else\n    /** @assert n <= 3n */\n    r = 2n;',
    'if (n > 3n) { assert(n > 3n); r = 1n; } else { assert(n <= 3n); r = 2n; }',
    [
      ['assert n <= 3n', 'assert n < 3n'],
      ['assert n > 3n', 'assert n > 4n'],
      ['@ensures true', '@ensures result === 2n'],
    ],
  ],
  [
    'an if that is the branch of an else',
    'if (n > 3n) r = 1n;\n  else\n    /** @assert n <= 3n */\n    if (n > 1n) r = 2n;\n    else r = 3n;',
    'if (n > 3n) r = 1n; else { assert(n <= 3n); if (n > 1n) r = 2n; else r = 3n; }',
    [
      ['assert n <= 3n', 'assert n > 1n'],
      ['@ensures true', '@ensures result !== 3n'],
    ],
  ],
  [
    'an if with an else that is the branch of an if',
    'if (n > 0n)\n    /** @assert n > 0n */\n    if (n > 3n)\n      /** @assert n > 3n */\n      r = 1n;\n    else\n      /** @assert 0n < n && n <= 3n */\n      r = 2n;',
    'if (n > 0n) { assert(n > 0n); if (n > 3n) { assert(n > 3n); r = 1n; } else { assert(0n < n && n <= 3n); r = 2n; } }',
    [
      ['assert n > 0n', 'assert n > 1n'],
      ['assert 0n < n && n <= 3n', 'assert 1n < n && n <= 3n'],
      ['@ensures true', '@ensures result !== 0n'],
    ],
  ],
  [
    'the body of a while',
    'let i = 0n;\n  /** @invariant 0n <= i\n   * @decreases n - i */\n  while (i < n)\n    /** @assert i < n && r === 0n */\n    i++;',
    'let i = 0n;\n  while (i < n) { invariant(0n <= i); decreases(n - i); assert(i < n && r === 0n); i++; }',
    [
      ['assert i < n && r === 0n', 'assert i + 1n < n'],
      // The assertion runs in each turn, and not once before the loop.
      ['assert i < n && r === 0n', 'assert i === 0n'],
    ],
  ],
  [
    'the body of a for',
    'for (let i = 0n; i < 3n; i++)\n    /** @assert r === i */\n    r++;',
    'for (let i = 0n; i < 3n; i++) { assert(r === i); r++; }',
    [['assert r === i', 'assert r === 0n']],
  ],
  [
    'the body of a for of',
    'const xs = [1n, 2n];\n  for (const x of xs)\n    /** @assert x >= 1n && r >= 0n */\n    r += x;',
    'const xs = [1n, 2n];\n  for (const x of xs) { assert(x >= 1n && r >= 0n); r += x; }',
    [['assert x >= 1n && r >= 0n', 'assert x === 1n']],
  ],
  [
    'a loop that is the branch of an if',
    'let i = 0n;\n  if (n > 0n)\n    /** @assert n > 0n\n     * @invariant 0n <= i && i <= n\n     * @decreases n - i */\n    while (i < n)\n      /** @assert i < n */\n      i++;\n  r = i;',
    'let i = 0n;\n  if (n > 0n) { assert(n > 0n); while (i < n) { invariant(0n <= i && i <= n); decreases(n - i); assert(i < n); i++; } }\n  r = i;',
    [
      ['assert n > 0n', 'assert n > 1n'],
      ['assert i < n', 'assert i + 1n < n'],
      ['@ensures true', '@ensures result === n'],
    ],
  ],
  [
    'a var that is the branch of an if',
    'if (n > 3n)\n    /** @assert n > 3n */\n    var x = n;',
    'if (n > 3n) { assert(n > 3n); var x = n; }',
    [['assert n > 3n', 'assert n > 4n']],
  ],
  [
    'the end of a default',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      break;\n    default:\n      r = 2n;\n      /** @assert r === 2n && n !== 1n */\n  }',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      break;\n    default:\n      r = 2n;\n      assert(r === 2n && n !== 1n);\n  }',
    [['assert r === 2n && n !== 1n', 'assert r === 2n && n > 1n']],
  ],
  [
    'the end of a case that falls through',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      /** @assert r === 1n && n === 1n */\n    case 2n:\n      r += 1n;\n      /** @assert (n === 1n && r === 2n) || (n === 2n && r === 1n) */\n    default:\n      r += 10n;\n      /** @assert r >= 10n */\n  }',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      assert(r === 1n && n === 1n);\n    case 2n:\n      r += 1n;\n      assert((n === 1n && r === 2n) || (n === 2n && r === 1n));\n    default:\n      r += 10n;\n      assert(r >= 10n);\n  }',
    [
      // The end of a case is reached from the case above it too.
      ['assert (n === 1n && r === 2n) || (n === 2n && r === 1n)', 'assert n === 2n && r === 1n'],
      ['assert (n === 1n && r === 2n) || (n === 2n && r === 1n)', 'assert n === 1n && r === 2n'],
      ['assert r >= 10n', 'assert r === 10n'],
      // It is not the start of the next case.
      ['assert r === 1n && n === 1n', 'assert n === 2n'],
    ],
  ],
  [
    'the end of a default in the middle',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      break;\n    default:\n      r = 5n;\n      /** @assert n !== 1n && n !== 2n */\n    case 2n:\n      r += 1n;\n      /** @assert r === 6n || n === 2n */\n  }',
    'switch (n) {\n    case 1n:\n      r = 1n;\n      break;\n    default:\n      r = 5n;\n      assert(n !== 1n && n !== 2n);\n    case 2n:\n      r += 1n;\n      assert(r === 6n || n === 2n);\n  }',
    [
      ['assert r === 6n || n === 2n', 'assert r === 6n'],
      ['assert n !== 1n && n !== 2n', 'assert n > 2n'],
    ],
  ],
  [
    'the end of a case without statements',
    'switch (n) {\n    case 1n:\n    /** @assert n === 1n */\n    case 2n:\n      r = 2n;\n  }',
    'switch (n) {\n    case 1n:\n      assert(n === 1n);\n    case 2n:\n      r = 2n;\n  }',
    [['assert n === 1n', 'assert n === 2n']],
  ],
  [
    'the end of a case after a block, and in a switch in a switch',
    'switch (n) {\n    case 1n: {\n      r = 1n;\n    }\n    /** @assert r === 1n */\n    default:\n      switch (r) {\n        case 0n:\n          r = 7n;\n          /** @assert n !== 1n */\n      }\n      /** @assert r === 1n || r === 7n */\n  }',
    'switch (n) {\n    case 1n: {\n      r = 1n;\n    }\n    assert(r === 1n);\n    default:\n      switch (r) {\n        case 0n:\n          r = 7n;\n          assert(n !== 1n);\n      }\n      assert(r === 1n || r === 7n);\n  }',
    [
      ['assert n !== 1n', 'assert n > 1n'],
      ['assert r === 1n || r === 7n', 'assert r === 7n'],
    ],
  ],
  [
    'a function in a function',
    'const g = (/** @type {bigint} */ a) => {\n    let s = 0n;\n    if (a > 3n)\n      /** @assert a > 3n */\n      s = a;\n    switch (s) {\n      case 0n:\n        s = 1n;\n        /** @assert a <= 3n */\n    }\n    return s;\n  };\n  r = g(n);',
    'const g = (/** @type {bigint} */ a) => {\n    let s = 0n;\n    if (a > 3n) { assert(a > 3n); s = a; }\n    switch (s) {\n      case 0n:\n        s = 1n;\n        assert(a <= 3n);\n    }\n    return s;\n  };\n  r = g(n);',
    [
      ['assert a > 3n', 'assert a > 4n'],
      ['assert a <= 3n', 'assert a < 3n'],
      ['assert b > 3n', 'assert b > 4n'],
      ['assert b <= 3n', 'assert b < 3n'],
    ],
  ],
];
const method = (inner: string) => `export class A {
  /** @param {bigint} b
   * @returns {bigint}
   * @ensures result > 0n */
  m(b) {
    let s = 0n;
    ${inner}
    return s;
  }
}`;
const place = (
  body: string,
  call: boolean,
) => `${call ? "import { assert, decreases, invariant } from '@verifyscript/core';\n" : ''}${method(
  call
    ? 'if (b > 3n) { assert(b > 3n); s = b; } else { assert(b <= 3n); s = 1n; }'
    : 'if (b > 3n)\n      /** @assert b > 3n */\n      s = b;\n    else\n      /** @assert b <= 3n */\n      s = 1n;',
)}
/** @param {bigint} n
 * @returns {bigint}
 * @ensures true */
export function f(n) {
  let r = 0n;
  ${body}
  return r;
}`;
/** Whether Node runs the function and the method with calls for each input without a failed assertion or postcondition. */
function runs(text: string): boolean {
  const ensures = /@ensures (.*) \*\/\nexport function f/.exec(text)![1]!;
  const stubs =
    'const assert = (c) => { if (!c) throw new Error("assert"); };\nconst invariant = assert;\nconst decreases = () => {};\n';
  const { f, A } = evaluate(stubs + text.replace(/^import .*\n/, ''), 'f', 'A');
  const holds = new Function('result', 'n', 'return ' + ensures) as (result: bigint, n: bigint) => boolean;
  try {
    for (let n = -3n; n <= 8n; n++) if (!holds(f(n), n) || new A().m(n) <= 0n) return false;
    return true;
  } catch {
    return false;
  }
}
// An isolated check takes no function in a function.
const placeModes = (name: string): Options[] =>
  name.includes('function in a function') ? [{}] : [{}, { isolated: true }];
test.each(places.flatMap((row) => placeModes(row[0]).map((options) => [...row, options] as const)))(
  'a comment at %s means the call there',
  async (_name, comment, call, wrong, options) => {
    const verdict = async (text: string) => {
      const { verified, problems } = await check(text, 'js', options);
      return problems.length ? problems : verified.includes('f') && verified.includes('A.m');
    };
    const [commented, called] = [place(comment, false), place(call, true)];
    expect(runs(called)).toBe(true);
    expect(await verdict(commented)).toBe(true);
    // An isolated check takes no import, and so no call of assert.
    if (!options.isolated) expect(await verdict(called)).toBe(true);
    for (const [from, to] of wrong) {
      // The same change in both forms: to the expression of one assertion, or to the postcondition.
      const change = (text: string, call: boolean) => {
        const [a, b] =
          call && from.startsWith('assert ') ? [`assert(${from.slice(7)})`, `assert(${to.slice(7)})`] : [from, to];
        expect(text).toContain(a);
        return text.replace(a, b);
      };
      expect(runs(change(called, true)), to).toBe(false);
      expect(await verdict(change(commented, false)), to).not.toBe(true);
      if (!options.isolated) expect(await verdict(change(called, true)), to).not.toBe(true);
    }
  },
  120_000,
);

test('a failed assertion in a branch without braces and at the end of a case is reported at its tag', async () => {
  const text = identity(
    'if (n > 3n)\n    /** @assert n > 4n */\n    n = n;\n  switch (n) {\n    case 1n:\n      n = 1n;\n      /** @assert n === 2n */\n    default:\n  }\n  return n;',
  );
  expect((await check(text)).problems).toEqual(['4:17 Assertion failed']);
  expect((await check(text.replace('n > 4n', 'n > 3n'))).problems).toEqual(['9:19 Assertion failed']);
  // A type error after the added braces is at its own place.
  expect((await check(text.replace('return n;', 'return n + 1;'))).problems.join('\n')).toContain('12:10 TS2365');
});

test.each([
  ['a let', 'if (n > 3n)\n    /** @assert n > 3n */\n    let x = n;\n  return n;', '4:9 Expected @assert'],
  ['a function', 'if (n > 3n)\n    /** @assert n > 3n */\n    function g() {}\n  return n;', '4:9 Expected @assert'],
  ['a class', 'if (n > 3n)\n    /** @assert n > 3n */\n    class C {}\n  return n;', '4:9 Expected @assert'],
  [
    'a let with a label',
    'if (n > 3n)\n    /** @assert n > 3n */\n    a: let x = n;\n  return n;',
    '4:9 Expected @assert',
  ],
  [
    'the statement of a label',
    'a:\n    /** @assert n > 3n */\n    while (n > 3n) break a;\n  return n;',
    '4:9 Expected @assert',
  ],
  ['the line of the test', 'if (n > 3n) /** @assert n > 3n */\n    n = n;\n  return n;', '3:19 Expected @assert'],
  ['before else', 'if (n > 3n) n = n;\n  /** @assert n > 3n */\n  else n = n;\n  return n;', '4:7 Expected @assert'],
  [
    'before the first case',
    'switch (n) {\n    /** @assert n > 3n */\n    case 1n:\n      n = 1n;\n  }\n  return n;',
    '4:9 Expected @assert',
  ],
  [
    'before a case, after a line comment',
    'switch (n) {\n    case 1n:\n      n = 1n;\n    /** @assert n > 3n */\n    // Notes.\n    default:\n  }\n  return n;',
    '6:9 Expected @assert',
  ],
  ...['break;', 'return n;', 'throw new RangeError();', 'continue;', '{ n = 0n; break; }', '{ { return n; } }'].flatMap(
    (last) =>
      ['default:\n  ', ''].map((next): [string, string, string] => [
        `after ${last} before ${next ? 'a default' : 'the brace of a switch'}`,
        `while (n > 3n) {\n    switch (n) {\n      case 1n:\n        ${last}\n      /** @assert n > 3n */\n      ${next}  }\n    n -= 1n;\n  }\n  return n;`,
        '7:11 Nothing gets to this @assert, because the statement before it leaves the block',
      ]),
  ),
])('a comment for a branch without braces or the end of a case is never ignored: %s', async (_name, body, message) => {
  const { verified, problems } = await check(identity(body));
  expect(verified).toEqual([]);
  expect(problems.join('\n')).toContain(message);
  expect(problems.length).toBeGreaterThan(0);
});

// #1069: the place of the fact is HERE. The body starts on line 6.
const withFact = (body: string, fact: string) => `import { assert, decreases, invariant } from '@verifyscript/core';
/** @lemma
 * @ensures n === n */
export function known(n: bigint): void {}
export function f(n: bigint, a: boolean): bigint {
  ${body.replace('HERE', fact)}
}`;
const stated = [
  ['@assert', '/** @assert n === n */'],
  ['assert', 'assert(n === n);'],
  ['@lemma', '/** @lemma known(n) */'],
  ['@invariant', '/** @invariant true\n   * @decreases 0n */\n  while (false) {}'],
  ['invariant', 'while (false) {\n    invariant(true);\n    decreases(0n);\n  }'],
] as const;
const eachFact = (list: [string, string][]) =>
  list.flatMap(([name, body]) =>
    stated.map(([fact, text]): [string, string, string, string] => [fact, name, body, text]),
  );

test.each(
  eachFact([
    ['after an if whose two branches return', 'if (a) return 1n;\n  else return 2n;\n  HERE\n  return n;'],
    [
      'after a switch that always returns',
      'switch (n) {\n    case 1n:\n      return 1n;\n    default:\n      return 2n;\n  }\n  HERE\n  return n;',
    ],
    ['after a try that always returns', 'try {\n    return 1n;\n  } catch {\n    return 2n;\n  }\n  HERE\n  return n;'],
    [
      'in a case whose statements before it all leave',
      'switch (n) {\n    case 1n:\n      if (a) return 1n;\n      else return 2n;\n      HERE\n      return 3n;\n    default:\n      return n;\n  }',
    ],
    [
      'in a block after code that always leaves',
      'if (a) return 1n;\n  else return 2n;\n  if (n > 0n) {\n    HERE\n    return 3n;\n  }\n  return n;',
    ],
  ]),
)('%s gets a message %s', async (fact, _name, body, text) => {
  const { verified, problems } = await check(withFact(body, text));
  expect(verified).not.toContain('f');
  expect(problems.join('\n')).toContain(`Nothing gets to this ${fact}, because the code before it always leaves`);
});

test.each([
  ['after an if whose two branches return', 'if (a) return 1n;\n  else return 2n;\n  HERE'],
  [
    'at the end of a case',
    'switch (n) {\n    case 1n:\n      if (a) return 1n;\n      else return 2n;\n    HERE\n    default:\n      return n;\n  }',
  ],
])('an assertion before a brace or a case %s gets a message', async (_name, body) => {
  for (const fact of ['@assert n === n', '@lemma known(n)']) {
    const { verified, problems } = await check(withFact(body, `/** ${fact} */`));
    expect(verified).not.toContain('f');
    expect(problems.join('\n')).toContain(`Nothing gets to this ${fact.split(' ')[0]}, because the code before it`);
  }
});

test.each(
  eachFact([
    ['after an if with one branch that returns', 'if (a) return 1n;\n  HERE\n  return n;'],
    [
      'in a case that a path gets through',
      'switch (n) {\n    case 1n:\n      if (a) return 1n;\n      HERE\n      return 3n;\n    default:\n      return n;\n  }',
    ],
    ['after a try whose catch does not return', 'try {\n    return 1n;\n  } catch {\n  }\n  HERE\n  return n;'],
    [
      'after a switch with a break',
      'switch (n) {\n    case 1n:\n      break;\n    default:\n      return 2n;\n  }\n  HERE\n  return n;',
    ],
    ['in a function declared after a return', 'return g();\n  function g(): bigint {\n    HERE\n    return n;\n  }'],
  ]),
)('%s is checked %s', async (_fact, _name, body, text) => {
  expect(await check(withFact(body, text))).toEqual({ verified: ['known', 'f'], problems: [] });
});

test('a .vts file rejects an assertion in a comment', async () => {
  const { problems } = await check(
    'function f(n: int): int\n  ensures result === n;\n{\n  /** @assert n > 1 */\n  return n;\n}',
    'vts',
  );
  expect(problems[0]).toContain('JSDoc contract tags are not checked in .vts files');
});

// With --isolated, a name of a comment or of a clause means the constant of the module wherever no local hides it, and
// the local where one does. Each wrong program states a fact that holds for the other of the two.
const isolatedCheck = async (text: string) => {
  const { verified, problems } = await check(text, 'js', { isolated: true });
  return [verified.join(' '), ...problems.map((problem) => problem.replace(/^\d+:\d+ /, ''))];
};

const beforeLoop = `const LIMIT = 10;
/** @param {int} n
 * @returns {void}
 * @requires 0 < n && n <= 10 */
export function f(n) {
  let i = 0;
  /** @invariant 0 <= i && i <= n && n <= LIMIT
   * @decreases n - i */
  while (i < n) {
    const LIMIT = i;
    i++;
    /** @assert LIMIT === i - 1 */
  }
}`;
test('an isolated invariant means the constant that a local of the loop body hides', async () => {
  expect(await isolatedCheck(beforeLoop)).toEqual(['f']);
  // The constant is 10, and n can be 11.
  expect(await isolatedCheck(beforeLoop.replace('n <= 10 */', 'n <= 11 */'))).toEqual([
    '',
    'Loop invariant failed on entry',
  ]);
  // The local of the body is i - 1, and only the constant is 10.
  expect(await isolatedCheck(beforeLoop.replace('@assert LIMIT === i - 1', '@assert LIMIT === 10'))).toEqual([
    '',
    'Assertion failed',
  ]);
});

const beforeBlock = `const LIMIT = 10;
/** @param {int} n
 * @returns {void}
 * @requires 0 < n && n <= 10 */
export function f(n) {
  /** @assert LIMIT === 10 */
  {
    const LIMIT = n + 1;
    /** @assert LIMIT === n + 1 */
  }
}`;
test('an isolated assertion before a block means the constant that a local of the block hides', async () => {
  expect(await isolatedCheck(beforeBlock)).toEqual(['f']);
  // Before the block the name is the constant, which is not n + 1 for n = 1.
  expect(await isolatedCheck(beforeBlock.replace('@assert LIMIT === 10', '@assert LIMIT === n + 1'))).toEqual([
    '',
    'Assertion failed',
  ]);
  // In the block it is the local, which is not 10 for n = 1.
  expect(await isolatedCheck(beforeBlock.replace('@assert LIMIT === n + 1', '@assert LIMIT === 10'))).toEqual([
    '',
    'Assertion failed',
  ]);
});

const afterLoop = `const X = 10;
/** @param {int} n
 * @returns {int}
 * @requires 0 < n && n < 10
 * @ensures result === n */
export function f(n) {
  let s = 0;
  /** @invariant 0 <= X && X <= n && s === X
   * @decreases n - X */
  for (let X = 0; X < n; X++) s++;
  /** @assert X === 10 */
  return s;
}`;
test('an isolated assertion after a loop means the constant that the variable of the loop hides', async () => {
  expect(await isolatedCheck(afterLoop)).toEqual(['f']);
  // The variable of the loop ends at n. After the loop the name is the constant, and n is less than 10.
  expect(await isolatedCheck(afterLoop.replace('@assert X === 10', '@assert X === n'))).toEqual([
    '',
    'Assertion failed',
  ]);
  // In the invariant it is the variable of the loop, which starts at 0.
  expect(await isolatedCheck(afterLoop.replace('s === X\n', 's === X && X === 10\n'))).toEqual([
    '',
    'Loop invariant failed on entry',
  ]);
});

const nestedLocal = `const LIMIT = 10;
/** @param {int} n
 * @returns {int}
 * @requires 0 <= n
 * @ensures 0 <= result && result <= 10 */
export function f(n) {
  let i = 0;
  /** @invariant 0 <= i && i <= 10
   * @decreases 10 - i */
  while (i < LIMIT && i < n) {
    {
      const LIMIT = i;
      /** @assert LIMIT === i */
    }
    i++;
  }
  return i;
}`;
test('isolated code means the constant where a nested block has a local of that name', async () => {
  expect(await isolatedCheck(nestedLocal)).toEqual(['f']);
  // The test of the loop reads the constant: with 11, i reaches 11.
  const wrong = nestedLocal.replace('const LIMIT = 10;', 'const LIMIT = 11;');
  expect(await isolatedCheck(wrong)).toEqual(['', 'Loop invariant not preserved']);
  expect(evaluate(wrong, 'f').f(20)).toBe(11);
  // In the nested block the name is the local, which is 0 in the first round.
  expect(await isolatedCheck(nestedLocal.replace('@assert LIMIT === i', '@assert LIMIT === 10'))).toEqual([
    '',
    'Assertion failed',
  ]);
});

const inContract = `const LIMIT = 10;
/** @param {int} n
 * @returns {int}
 * @requires n <= LIMIT
 * @ensures result <= 10 */
export function f(n) {
  return n;
}`;
test('an isolated contract means the constant of the module', async () => {
  expect(await isolatedCheck(inContract)).toEqual(['f']);
  const wrong = inContract.replace('const LIMIT = 10;', 'const LIMIT = 11;');
  expect(await isolatedCheck(wrong)).toEqual(['', 'Postcondition failed']);
  expect(evaluate(wrong, 'f').f(11)).toBe(11);
  // The clauses of the contract stand before the locals of the body, as without --isolated.
  const local = hiding
    .replace('/** @requires', '/** @param {bigint} n\n * @returns {void}\n * @requires')
    .replace('f(n: bigint): void', 'f(n)');
  expect(await isolatedCheck(local)).toEqual(['f']);
  // The constant of the module is 10n, and n can be 10n.
  expect(await isolatedCheck(local.replace('const LIMIT = n + 1n', 'const M = n + 1n'))).toEqual([
    '',
    'Assertion failed',
  ]);
  // A parameter hides the constant in the contract too: the name is the argument, which can be 11.
  const parameter = inContract.replace(
    '@requires n <= LIMIT',
    '@requires n <= LIMIT && LIMIT <= 11\n * @param {int} LIMIT',
  );
  const hidden = parameter.replace('f(n)', 'f(n, LIMIT)');
  expect(await isolatedCheck(hidden)).toEqual(['', 'Postcondition failed']);
  expect(evaluate(hidden, 'f').f(11, 11)).toBe(11);
});

const bigintConstant = `const K = 3n;
/**
 * @param {bigint} x
 * @returns {bigint}
 * @requires x <= K
 * @ensures result === 1n
 */
export function user(x) {
  /** @assert x <= K */
  return x <= 3n ? 1n : 0n;
}`;
test('an isolated function uses a bigint constant of the module', async () => {
  expect(await isolatedCheck(bigintConstant)).toEqual(['user']);
  // With 4n the function returns 0n for x = 4n.
  const wrong = bigintConstant.replace('const K = 3n;', 'const K = 4n;');
  expect(await isolatedCheck(wrong)).toEqual(['', 'Postcondition failed']);
  expect(evaluate(wrong, 'user').user(4n)).toBe(0n);
  // The comment alone names the constant: x can be 3n, which is more than 2n.
  expect(
    await isolatedCheck(
      bigintConstant.replace('const K = 3n;', 'const K = 2n;').replace('@requires x <= K', '@requires x <= 3n'),
    ),
  ).toEqual(['', 'Assertion failed']);
  // A local hides it: the assertion is about the local, which is x - 1n.
  expect(
    await isolatedCheck(
      bigintConstant.replace('  /** @assert x <= K */', '  const K = x - 1n;\n  /** @assert x <= K */'),
    ),
  ).toEqual(['', 'Assertion failed']);
  // A lemma used in a comment takes the constant as an argument.
  const lemma = `/** @lemma
 * @param {bigint} a
 * @param {bigint} b
 * @returns {void}
 * @requires a <= b
 * @ensures a < b + 1n */
function atMost(a, b) {}
`;
  const used = lemma + bigintConstant.replace('@assert x <= K', '@lemma atMost(x, K)');
  expect(await isolatedCheck(used)).toEqual(['atMost user']);
  // The precondition of the lemma fails for the constant 2n and x = 3n.
  const unmet = used.replace('const K = 3n;', 'const K = 2n;').replace('@requires x <= K', '@requires x <= 3n');
  expect((await isolatedCheck(unmet))[0]).toBe('atMost');
  // A negative constant keeps its sign.
  const negative = bigintConstant.replace('const K = 3n;', 'const K = -3n;').replace('x <= 3n ?', 'x <= -3n ?');
  expect(await isolatedCheck(negative)).toEqual(['user']);
  expect(await isolatedCheck(negative.replace('x <= -3n ?', 'x < -3n ?'))).toEqual(['', 'Postcondition failed']);
});

test('with --isolated, a word in the text of @param is no use of a module constant', async () => {
  expect(
    await isolatedCheck(`const limit = [Math.random()];
/**
 * @param {int} n the limit
 * @returns {int}
 * @requires 0 <= n && n <= 100
 * @ensures result === n + 3
 */
export function f(n) {
  return n + 3;
}
`),
  ).toEqual(['f']);
});

test.each(stated)('reports %s inside a function called only after a return', async (_, fact) => {
  const body = `function inner(): bigint {
    HERE
    return n;
  }
  function via(): bigint { return inner(); }
  return n;
  via();`;
  const dead = await check(withFact(body, fact));
  expect(dead.verified).not.toContain('f');
  expect(dead.problems.join()).toMatch(/Nothing calls|No reachable call/);
  const live = await check(withFact(body.replace('return n;\n  via();', 'return via();'), fact));
  expect(live.problems).toEqual([]);
  expect(live.verified).toContain('f');
});

const quotes = `/** @ensures target: result >= 0 */
export const subject = (text: string): number => {
  let count = 0
  /** @invariant 0 <= i && i <= text.length + 1
   * @invariant 0 <= count
   * @decreases text.length + 1 - i */
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      i++
      /** @snapshot start = i
       * @invariant start <= i && i <= text.length
       * @decreases text.length - i */
      for (; i < text.length; i++) {
        if (text[i] === '"') {
          break
        }
      }
    }
  }
  return count
}`;

test('a loop snapshot remembers the shared index on entry to a nested loop', async () => {
  await expectProofPair({
    source: quotes,
    property: 'result >= 0',
    replacement: 'result > 0',
    witness: { $result: '0' },
  });
});

test('the snapshot is fixed across the iterations of the inner loop', async () => {
  const { problems } = await check(quotes.replace('start <= i', 'start === i'));
  expect(problems).toEqual(['11:21 Loop invariant not preserved']);
});

test.each([
  ['a computed value', quotes.replace('start = i', 'start = i + 1'), /loop snapshot needs/],
  ['a read from the body', quotes.replace('break', 'return start'), /Only the loop invariants/],
  [
    'a handwritten clause',
    helpers +
      quotes
        .replace(' * @decreases text.length - i', '')
        .replace('i++) {\n        if', 'i++) {\n        invariant(start <= i); if'),
    /Only the loop invariants/,
  ],
])('rejects %s with a loop snapshot', async (_, source, message) => {
  const { problems } = await check(source);
  expect(problems.join()).toMatch(message);
});
