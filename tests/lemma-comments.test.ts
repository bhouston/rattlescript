import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

// A function with `@lemma` states a lemma in a TypeScript or JavaScript file, and `@lemma name(a, b)` before a
// statement uses it there.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-lemma-comments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, ext = 'ts', options: Options = {}, others: Record<string, string> = {}) {
  const folder = join(dir, 'case' + ++id);
  mkdirSync(folder);
  for (const [name, content] of Object.entries(others)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  const file = join(folder, 'main.' + ext);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  return { file, verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
}

const sorted = (xs: string) => `forall(0, ${xs}.length - 1, (k) => ${xs}[k] <= ${xs}[k + 1])`;
// Neighbours in order give any two elements in order. The proof is an induction on the distance.
const ordered = (requires = '0 <= i && i <= j && j < a.length', ensures = 'a[i] <= a[j]') => `/**
 * @lemma
 * @requires ${requires}
 * @requires ${sorted('a')}
 * @ensures ${ensures}
 * @decreases j - i
 */
function ordered(a: readonly bigint[], i: int, j: int): void {
  if (i < j) ordered(a, i, j - 1);
}
`;
const int = "import type { int } from '@verifyscript/core';\n";
/** The lemma is on lines 2 to 11, the comment of `spread` starts on line 12 and its body on line 17. */
const spread = (use: string, lemma = ordered(), requires = `xs.length > 0 && ${sorted('xs')}`) => `${int}${lemma}/**
 * @requires ${requires}
 * @ensures result >= 0n
 */
export function spread(xs: readonly bigint[]): bigint {
  ${use}
  return xs[xs.length - 1]! - xs[0]!;
}
`;
const use = '/** @lemma ordered(xs, 0, xs.length - 1) */';

const javascript = `/**
 * @lemma
 * @param {readonly bigint[]} a
 * @param {bigint} i
 * @param {bigint} j
 * @returns {void}
 * @requires 0n <= i && i <= j && j < BigInt(a.length)
 * @requires forall(0, a.length - 1, (k) => a[k] <= a[k + 1])
 * @ensures a[Number(i)] <= a[Number(j)]
 * @decreases j - i
 */
function ordered(a, i, j) {
  if (i < j) ordered(a, i, j - 1n);
}

/**
 * @param {readonly bigint[]} xs
 * @returns {bigint}
 * @requires xs.length > 0 && forall(0, xs.length - 1, (k) => xs[k] <= xs[k + 1])
 * @ensures result >= 0n
 */
export function spread(xs) {
  USE
  return xs[xs.length - 1] - xs[0];
}
`;

test('a lemma proves what the solver does not find alone', async () => {
  expect(await check(spread(use))).toMatchObject({ verified: ['ordered', 'spread'], problems: [] });
  const alone = await check(spread(''));
  expect(alone.verified).toEqual(['ordered']);
  expect(alone.problems.join()).toMatch(/^14:13 Inconclusive solver result for unproved postcondition/);
}, 120_000);

test('a JavaScript file states and uses a lemma', async () => {
  const text = javascript.replace('USE', '/** @lemma ordered(xs, 0n, BigInt(xs.length) - 1n) */');
  expect(await check(text, 'js')).toMatchObject({ verified: ['ordered', 'spread'], problems: [] });
  expect((await check(javascript.replace('USE', ''), 'js')).verified).toEqual(['ordered']);
}, 120_000);

test.each([
  ['with an assertion in the same comment', `/** @assert xs.length > 0\n   * @lemma ordered(xs, 0, xs.length - 1) */`],
  ['over several lines', `/**\n   * @lemma ordered(\n   *   xs, 0,\n   *   xs.length - 1);\n   */`],
  ['twice in separate comments', `/** @lemma ordered(xs, 0, 0) */\n  /** @lemma ordered(xs, 0, xs.length - 1) */`],
  ['twice', `/** @lemma ordered(xs, 0, 0)\n   * @lemma ordered(xs, 0, xs.length - 1) */`],
])(
  'a use %s verifies',
  async (_, comment) => {
    expect(await check(spread(comment))).toMatchObject({ verified: ['ordered', 'spread'], problems: [] });
  },
  120_000,
);

// The use of a lemma before a branch without braces holds in that branch, and one at the end of a case after it.
const last = 'return xs[xs.length - 1]! - xs[0]!;';
test.each([
  [
    'before a branch without braces',
    `let d = 0n;\n  if (xs.length > 1)\n    USE\n    d = xs[xs.length - 1]! - xs[0]!;\n  return d;`,
    20,
  ],
  ['at the end of a case', `let d = 0n;\n  switch (d) {\n    case 0n:\n      d = 1n;\n      USE\n  }\n  ${last}`, 22],
])(
  'a use %s is read',
  async (_, body, line) => {
    const run = (comment: string) => check(spread('').replace(last, body.replace('USE', comment)));
    expect(await run(use)).toMatchObject({ verified: ['ordered', 'spread'], problems: [] });
    expect((await run('')).verified).toEqual(['ordered']);
    const outside = await run('/** @lemma ordered(xs, 0, xs.length) */');
    expect(outside.verified).toEqual(['ordered']);
    expect(outside.problems.join()).toMatch(new RegExp(`^${line}:\\d+ Precondition failed`));
  },
  120_000,
);

test('the use of a lemma has to prove its preconditions', async () => {
  // Nothing says that the array is in order, so the program is wrong.
  const wrong = await check(spread(use, ordered(), 'xs.length > 0'));
  expect(wrong.verified).toEqual(['ordered']);
  expect(wrong.problems.join()).toMatch(/^17:\d+ Precondition failed/);
  // An index outside the array.
  const outside = await check(spread('/** @lemma ordered(xs, 0, xs.length) */'));
  expect(outside.verified).toEqual(['ordered']);
  expect(outside.problems.join()).toMatch(/^17:\d+ Precondition failed/);
  // The contract of the wrong program breaks in Node.
  const compiled = join(dir, 'spread.mjs');
  writeFileSync(compiled, 'export function spread(xs) { return xs[xs.length - 1] - xs[0]; }');
  const { spread: run } = (await import(pathToFileURL(compiled).href)) as { spread: (xs: bigint[]) => bigint };
  expect(run([2n, 1n]) >= 0n).toBe(false);
}, 120_000);

test('a false lemma fails its own proof and proves nothing for its user', async () => {
  // Elements in ascending order are not in descending order.
  const result = await check(spread(use, ordered(undefined, 'a[i] >= a[j] && i === j')));
  expect(result.verified).not.toContain('ordered');
  expect(result.verified).not.toContain('spread');
  expect(result.problems.join()).toMatch(/Postcondition failed/);
}, 120_000);

test.each([
  ['a guarantee of false', 'function absurd(n: bigint): void {\n  if (n > 0n) absurd(n);\n}', '@decreases n'],
  ['a recursion without a measure', 'function absurd(n: bigint): void {\n  absurd(n);\n}', ''],
  ['a measure that stays', 'function absurd(n: bigint): void {\n  absurd(n);\n}', '@decreases n'],
  ['a use of itself in a comment', 'function absurd(n: bigint): void {\n  /** @lemma absurd(n) */\n  return;\n}', ''],
])(
  'a lemma with %s cannot be used',
  async (_, body, measure) => {
    const result = await check(`/**
 * @lemma
 * @requires n >= 0n
 * @ensures false
 * ${measure}
 */
${body}

/** @ensures result === 1n */
export function zero(): bigint {
  /** @lemma absurd(0n) */
  return 0n;
}
`);
    expect(result.verified).toEqual([]);
    expect(result.problems.length).toBeGreaterThan(0);
  },
  120_000,
);

test.each([
  ['an unknown name', '/** @lemma missing(xs, 0, 0) */', /Cannot find name 'missing'/],
  ['too few arguments', '/** @lemma ordered(xs, 0) */', /Expected 3 arguments, but got 2/],
  ['too many arguments', '/** @lemma ordered(xs, 0, 0, 0) */', /Expected 3 arguments, but got 4/],
  ['an argument of the wrong type', '/** @lemma ordered(0, xs, 0) */', /not assignable to parameter/],
  ['a function that is no lemma', '/** @lemma spread(xs) */', /Expected the call of one lemma after @lemma/],
  ['no call', '/** @lemma xs.length > 0 */', /Expected the call of one lemma after @lemma/],
  ['two calls', '/** @lemma ordered(xs, 0, 0), ordered(xs, 0, 0) */', /Expected the call of one lemma after @lemma/],
  ['a fact after the call', '/** @lemma ordered(xs, 0, 0) && false */', /cannot be tested for truthiness/],
  ['no expression', '/** @lemma */', /Expected the call of one lemma after @lemma/],
  ['an argument with an effect', 'let n: int = 0;\n  /** @lemma ordered(xs, 0, n++) */', /Unsupported \+\+ as a value/],
  ['a call that runs', 'ordered(xs, 0, xs.length - 1);', /Use a lemma in a comment before a statement/],
  ['a lemma as a value', 'const proof = ordered;', /Unknown or unsupported variable 'ordered'/],
  ['a use as a value', 'const proof = ordered(xs, 0, 0);', /Call a lemma only as a standalone proof statement/],
  ['an ordinary comment', '/* @lemma ordered(xs, 0, xs.length - 1) */', /@lemma is ignored in an ordinary comment/],
  ['a misspelled tag', '/** @lema ordered(xs, 0, xs.length - 1) */', /Unknown contract tag @lema. Did you mean @lemma/],
])(
  '%s is rejected',
  async (_, comment, message) => {
    const result = await check(spread(comment));
    expect(result.verified).not.toContain('spread');
    expect(result.problems.join('\n')).toMatch(message);
  },
  120_000,
);

test.each([
  [
    'a use after the return',
    spread('').replace(/\n}\n$/, '\n  /** @lemma ordered(xs, 0, 0) */\n}\n'),
    /Nothing gets to this @lemma, because the statement before it leaves the block/,
  ],
  [
    'a use before a function',
    spread('').replace('/**\n * @requires xs', '/**\n * @lemma ordered(xs, 0, 0)\n * @requires xs'),
    /Expected @lemma alone/,
  ],
  [
    'a lemma that is an arrow function',
    `/** @lemma\n * @ensures true */\nconst f = (): void => {};\n`,
    /Expected @lemma alone/,
  ],
  [
    'a lemma with a result',
    `/** @lemma\n * @ensures result === 1n */\nfunction f(): bigint { return 1n; }\n`,
    /Expected a lemma with scalar or array parameters and a void return type/,
  ],
  [
    'a lemma without a guarantee',
    `/** @lemma\n * @requires n > 0n */\nfunction f(n: bigint): void {}\n`,
    /Lemmas require a guarantee/,
  ],
  [
    'a lemma that throws',
    `/** @lemma\n * @ensures n > 0n */\nfunction f(n: bigint): void { if (n <= 0n) throw new Error('no'); }\n`,
    /A lemma cannot throw/,
  ],
  [
    'a lemma that is trusted',
    `/** @lemma\n * @trusted\n * @ensures false */\nfunction f(): void {}\n`,
    /A lemma cannot have @trusted/,
  ],
  [
    'a lemma that writes',
    `/** @lemma\n * @ensures a.length >= 0 */\nfunction f(a: bigint[]): void { a[0] = 1n; }\n`,
    /Array parameter a is changed here/,
  ],
  [
    'a lemma that calls a function',
    `/** @ensures result === 1n */\nfunction one(): bigint { return 1n; }\n/** @lemma\n * @ensures true */\nfunction f(): void { one(); }\n`,
    /Calls inside contracts are unsupported/,
  ],
])(
  '%s is rejected',
  async (_, text, message) => {
    const result = await check(text);
    expect(result.verified.filter((name) => name !== 'one')).toEqual([]);
    expect(result.problems.join('\n')).toMatch(message);
  },
  120_000,
);

test('a callback uses a lemma under the condition that reaches it', async () => {
  const code = `/**
 * @lemma
 * @requires n >= 0n
 * @ensures n*n >= n
 */
function grows(n:bigint):void {}
/** @ensures result */
export function check(xs:readonly bigint[]): boolean {
 return xs.every(x=>{
   if(x<0n) return true;
   const v=x;
   /** @lemma grows(v) */
   return v*v>=v;
 });
}`;
  expect(await check(code)).toMatchObject({ verified: ['grows', 'check'], problems: [] });
  const wrong = await check(code.replace('if(x<0n) return true;', ''));
  expect(wrong.verified).toEqual(['grows']);
  expect(wrong.problems.join()).toMatch(/Precondition failed calling grows/);
  const bad = await check(code.replace('n*n >= n', 'n*n > n'));
  expect(bad.verified).toEqual([]);
  expect(bad.problems.join()).toMatch(/Postcondition failed/);
}, 120_000);

test('lemma facts hold at each callback index', async () => {
  const code =
    int +
    ordered() +
    `/**
 * @requires xs.length > 0 && ${sorted('xs')}
 * @ensures result
 */
export function first(xs:readonly bigint[]):boolean {
 return xs.every((x,i)=>{
   /** @lemma ordered(xs, 0, i) */
   return xs[0]! <= x;
 });
}`;
  expect(await check(code)).toMatchObject({ verified: ['ordered', 'first'], problems: [] });
  expect((await check(code.replace('xs[0]! <= x', 'xs[0]! < x'))).verified).toEqual(['ordered']);
}, 120_000);

const inClass = `/** @lemma\n * @requires n > 0n\n * @ensures n >= 1n */\nfunction positive(n: bigint): void {}
export class Counter {
  n: int = 1;
  /** @ensures result >= 1 */
  get(): int {
    /** @lemma positive(1n) */
    return this.n > 0 ? this.n : 1;
  }
}
`;
test('a method uses a lemma directly or through a helper', async () => {
  const method = await check(int + inClass);
  expect(method.problems).toEqual([]);
  expect(method.verified).toEqual(['positive', 'Counter.get']);
  const caller = `${javascript.replace('USE', '/** @lemma ordered(xs, 0n, BigInt(xs.length) - 1n) */')}
export class Box {
  /**
   * @param {readonly bigint[]} xs
   * @returns {bigint}
   * @requires xs.length > 0 && forall(0, xs.length - 1, (k) => xs[k] <= xs[k + 1])
   * @ensures result >= 0n
   */
  width(xs) {
    return spread(xs);
  }
}
`;
  const called = await check(caller, 'js');
  expect(called.problems).toEqual([]);
  expect(called.verified).toEqual(['ordered', 'spread', 'Box.width']);
  const direct = caller.replace(
    'return spread(xs);',
    '/** @lemma ordered(xs, 0n, BigInt(xs.length) - 1n) */\n    return xs[xs.length - 1] - xs[0];',
  );
  const projected = await check(direct, 'js', { isolated: true });
  expect(projected.problems).toEqual([]);
  expect(projected.verified).toEqual(['ordered', 'spread', 'Box.width']);
  const outside = await check(caller.replace('BigInt(xs.length) - 1n)', 'BigInt(xs.length))'), 'js');
  expect(outside.verified).toEqual(['ordered']);
  expect(outside.problems.join()).toMatch(/Precondition failed calling ordered/);
}, 120_000);

test('a lemma cannot establish a method fact unless the proof and preconditions hold', async () => {
  const wrong = await check(int + inClass.replace('positive(1n)', 'positive(0n)'));
  expect(wrong.verified).toEqual(['positive']);
  expect(wrong.problems.join()).toMatch(/Precondition failed calling positive/);
  const bad = await check(int + inClass.replace('n >= 1n', 'n > 1n'));
  expect(bad.verified).toEqual([]);
  expect(bad.problems.join()).toMatch(/Postcondition failed/);
  const shadow = await check(int + inClass.replace('get(): int', 'get(positive: bigint): int'));
  expect(shadow.verified).not.toContain('Counter.get');
  expect(shadow.problems.join()).toMatch(/name of a lemma/);
}, 120_000);

// With --isolated, a top-level function uses a lemma of its file, which is checked with it.
const isolated = (text: string) => check(text, 'js', { isolated: true });
test('an isolated function uses a lemma', async () => {
  const good = '/** @lemma ordered(xs, 0n, BigInt(xs.length) - 1n) */';
  expect(await isolated(javascript.replace('USE', good))).toMatchObject({
    verified: ['ordered', 'spread'],
    problems: [],
  });
  expect((await isolated(javascript.replace('USE', ''))).verified).toEqual(['ordered']);
  // An index outside the array.
  const outside = await isolated(javascript.replace('USE', '/** @lemma ordered(xs, 0n, BigInt(xs.length)) */'));
  expect(outside.verified).toEqual(['ordered']);
  expect(outside.problems.join()).toMatch(/^23:\d+ Precondition failed calling ordered/);
  // Nothing says that the array is in order, and `spread([2n, 1n])` is -1n.
  const unordered = javascript.replace('USE', good).replace(/(@requires xs.length > 0) && forall.*/, '$1');
  const wrong = await isolated(unordered);
  expect(wrong.verified).toEqual(['ordered']);
  expect(wrong.problems.join()).toMatch(/^23:\d+ Precondition failed calling ordered/);
  // A false lemma proves nothing.
  const lemma = javascript.replace('USE', good).replace('a[Number(i)] <= a[Number(j)]', 'a[Number(i)] < a[Number(j)]');
  const unproved = await isolated(lemma);
  expect(unproved.verified).toEqual([]);
  expect(unproved.problems.join('\n')).toMatch(/Postcondition failed\n.*Unverified callee ordered/);
}, 120_000);

test.each([
  ['a guarantee of false', 'function absurd(n) {}', ''],
  ['a recursion without a measure', 'function absurd(n) {\n  absurd(n);\n}', ''],
  ['a measure that stays', 'function absurd(n) {\n  if (n > 0n) absurd(n);\n}', '@decreases n'],
  ['a use of itself in a comment', 'function absurd(n) {\n  /** @lemma absurd(n) */\n  return;\n}', ''],
  ['@trusted', 'function absurd(n) {}', '@trusted'],
  ['a body that throws', "function absurd(n) {\n  throw new Error('no');\n}", ''],
])(
  'an isolated lemma with %s cannot be used',
  async (_, body, tag) => {
    // `zero()` is 0n, so its guarantee is false.
    const result = await isolated(`/**
 * @lemma
 * @param {bigint} n
 * @returns {void}
 * @requires n >= 0n
 * @ensures false
 * ${tag}
 */
${body}

/**
 * @returns {bigint}
 * @ensures result === 1n
 */
export function zero() {
  /** @lemma absurd(0n) */
  return 0n;
}
`);
    expect(result.verified).toEqual([]);
    expect(result.problems.length).toBeGreaterThan(0);
  },
  120_000,
);

test('an isolated function can use an imported lemma and a method needs a readonly array parameter', async () => {
  const good = '/** @lemma ordered(xs, 0n, BigInt(xs.length) - 1n) */';
  const [lemma, user] = javascript.replace('USE', good).split(/\n(?=\/\*\*\n \* @param \{readonly bigint\[\]\} xs)/);
  const imported = await check(
    `import { ordered } from './lemmas.js';\n${user}`,
    'js',
    { isolated: true },
    {
      'lemmas.js': lemma!.replace('function ordered', 'export function ordered'),
    },
  );
  expect(imported.problems).toEqual([]);
  expect(imported.verified).toEqual(['ordered', 'spread']);
  const exported = lemma!.replace('function ordered', 'export function ordered');
  const fromFile = (text: string, body = user!) =>
    check(
      `import { ordered as sorted } from './lemmas.js';\n${body.replace('@lemma ordered(', '@lemma sorted(')}`,
      'js',
      { isolated: true },
      { 'lemmas.js': text },
    );
  expect((await fromFile(exported)).verified).toEqual(['ordered', 'spread']);
  const wrong = await fromFile(exported.replace('a[Number(i)] <= a[Number(j)]', 'a[Number(i)] < a[Number(j)]'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.problems.join()).toMatch(/Postcondition failed/);
  const outside = await fromFile(exported, user!.replace('BigInt(xs.length) - 1n)', 'BigInt(xs.length))'));
  expect(outside.verified).toEqual(['ordered']);
  expect(outside.problems.join()).toMatch(/Precondition failed/);
  const ordinary = await fromFile(exported.replace('@lemma', ''));
  expect(ordinary.verified).not.toContain('spread');
  expect(ordinary.problems.join()).toMatch(/sorted is imported/);
  const method = `export class Box {
  /**
   * @returns {bigint}
   * @ensures result === 1n
   */
  one() {
    /** @lemma ordered([1n], 0n, 0n) */
    return 1n;
  }
}
`;
  const inMethod = await isolated(javascript.replace('USE', good) + method);
  expect(inMethod.verified).toEqual(['ordered', 'spread']);
  expect(inMethod.problems.join()).toMatch(/Pass a readonly array parameter/);
}, 120_000);

// A use before a `case` is at the end of the case above it. It holds where that case falls through.
const cases = (above: string, comment: string) => `/**
 * @lemma
 * @requires n >= 0n
 * @ensures n * n >= n
 */
function grows(n: bigint): void {}

/** @ensures result >= 0n */
export function f(n: bigint): bigint {
  let r = 0n;
  switch (n) {
    case 5n:${above}
    ${comment}
    case -2n:
      /** @assert n * n >= n */
      r = n * n - n;
  }
  return r;
}
`;
test('a use before a case holds only where the case above falls through', async () => {
  // The solver knows `n` in each case and needs no lemma here. The wrong uses below are what this test is about.
  expect(await check(cases('', '/** @lemma grows(n) */'))).toMatchObject({ verified: ['grows', 'f'], problems: [] });
  // The jump to the second case does not pass the use, so its precondition is asked only for 5n.
  const other = await check(cases('', '/** @lemma grows(n - 6n) */'));
  expect(other.verified).toEqual(['grows']);
  expect(other.problems.join()).toMatch(/^13:\d+ Precondition failed calling grows/);
  const left = await check(cases('\n      break;', '/** @lemma grows(n) */'));
  expect(left.verified).toEqual([]);
  expect(left.problems.join()).toMatch(/Nothing gets to this @lemma, because the statement before it leaves the block/);
  const first = await check(cases('', '').replace('    case 5n:', '    /** @lemma grows(n) */\n    case 5n:'));
  expect(first.verified).toEqual([]);
  expect(first.problems.join()).toMatch(/Expected @lemma alone on its line/);
}, 120_000);

test('a function beside a class uses a lemma', async () => {
  const text = inClass.replace('/** @lemma positive(1n) */', '') + spread(use).replace(int, '');
  const result = await check(int + text);
  expect(result.problems).toEqual([]);
  expect(result.verified).toEqual(expect.arrayContaining(['positive', 'ordered', 'spread']));
}, 120_000);

test('a lemma of another file is used through an import', async () => {
  const lemmas = int + ordered().replace('function ordered', 'export function ordered');
  const main = spread(use, "import { ordered } from './lemmas.js';\n");
  const result = await check(main, 'ts', {}, { 'lemmas.ts': lemmas });
  expect(result).toMatchObject({ verified: ['ordered', 'spread'], problems: [] });
  // The imported lemma is false, so its file has a problem and the user is not verified.
  const wrong = await check(main, 'ts', {}, { 'lemmas.ts': lemmas.replace('a[i] <= a[j]', 'a[i] < a[j]') });
  expect(wrong.verified).toEqual([]);
  expect(wrong.problems.join()).toMatch(/Postcondition failed/);
}, 120_000);

test('a function of a declaration file is no lemma', async () => {
  const declared = `/**\n * @lemma\n * @requires n >= 0n\n * @ensures false\n */\nexport declare function absurd(n: bigint): void;\n`;
  const main = `import { absurd } from 'facts';\n/** @ensures result === 1n */\nexport function zero(): bigint {\n  /** @lemma absurd(0n) */\n  return 0n;\n}\n`;
  const result = await check(
    main,
    'ts',
    {},
    {
      'node_modules/facts/package.json':
        '{ "name": "facts", "version": "1.0.0", "type": "module", "types": "index.d.ts", "main": "index.js" }',
      'node_modules/facts/index.d.ts': declared,
      'node_modules/facts/index.js': 'export function absurd(n) {}\n',
    },
  );
  expect(result.verified).toEqual([]);
  expect(result.problems.join()).toMatch(/Expected the call of one lemma after @lemma/);
}, 120_000);

test('a checked export of a lemma runs its proof and has no result to check', async () => {
  const file = join(dir, 'gap.ts');
  writeFileSync(
    file,
    `/**
 * @lemma
 * @requires 0n <= i && i <= j
 * @ensures i * (i + 1n) <= j * (j + 1n)
 * @decreases j
 */
export function monotone(i: bigint, j: bigint): void {
  if (i < j) monotone(i, j - 1n);
}

/**
 * @requires 0n <= a && a <= b
 * @ensures result >= 0n
 */
export function gap(a: bigint, b: bigint): bigint {
  /** @lemma monotone(a, b) */
  return b * (b + 1n) - a * (a + 1n);
}
`,
  );
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const built = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(built.monotone(1n, 3n)).toBe(undefined);
  expect(built.gap(1n, 3n)).toBe(10n);
  expect(() => built.monotone(3n, 1n)).toThrow('precondition failed');
}, 120_000);

test.each([true, false])(
  'successive lemma comments and loop clauses are all checked (isolated %s)',
  async (isolated) => {
    const checkUses = (x: string) =>
      check(
        `/**
 * @lemma
 * @param {bigint} n
 * @requires n > 0n
 * @ensures n >= 1n
 */
function positive(n) {}
/** @returns {bigint}
 * @ensures result === 1n */
export function one() {
  let i = 0n;
  /** @lemma positive(${x}) */
  /** @lemma positive(1n) */
  /** @invariant 0n <= i && i <= 1n
   * @decreases 1n - i */
  while (i < 1n) { i++; }
  return i;
}`,
        'js',
        { isolated },
      );
    expect(await checkUses('1n')).toMatchObject({ verified: ['positive', 'one'], problems: [] });
    const bad = await checkUses('0n');
    expect(bad.verified).toEqual(['positive']);
    expect(bad.problems.join()).toContain('Precondition failed');
  },
);

test.each(['ts', 'js'])('specification functions in %s are definitions in proofs', async (ext) => {
  const ts = ext === 'ts';
  const code = (claim: string) => `/**
 * @spec
 * @param {bigint} x
 * @returns {boolean}
 */
 function nonnegative(x${ts ? ': bigint' : ''})${ts ? ': boolean' : ''} { return x >= 0n; }
 /**
 * @lemma
 * @param {bigint} n
 * @ensures nonnegative(${claim})
 */
 function square(n${ts ? ': bigint' : ''}) { }
 /**
 * @param {bigint} n
 * @ensures nonnegative(result)
 */
 export function f(n${ts ? ': bigint' : ''}) {
   /** @lemma square(n) */
   return n*n;
 }`;
  if (!ts) {
    const good = await check(code('n*n'), ext, { isolated: true });
    expect(good.problems).toEqual([]);
    expect(good.verified).toContain('f');
    expect((await check(code('n'), ext, { isolated: true })).problems.join(' ')).toContain('Postcondition failed');
    const shadow = code('n*n').replace('function f(n)', 'function f(n, nonnegative)');
    expect((await check(shadow, ext, { isolated: true })).problems.join(' ')).toContain(
      'Contracts cannot call nonnegative',
    );
  }
  expect((await check(code('n*n'), ext)).problems).toEqual([]);
  expect((await check(code('n'), ext)).problems.join(' ')).toContain('Postcondition failed');
});

test.each([
  'export function f(x: bigint) { return valid(x); }',
  '/** @spec */ function broken(x: bigint) { return 1n / x; }',
  '/** @spec */ function loop(x: bigint): boolean { return loop(x); }',
  '/** @spec */ class C {}',
])('rejects unsafe specification use %s', async (body) => {
  const report = await check('/** @spec */ function valid(x: bigint) { return x >= 0n; }\n' + body);
  expect(report.problems.length).toBeGreaterThan(0);
});

test.each(['ts', 'js'])(
  'erase module-local lemmas in %s',
  async (ext) => {
    const file = join(dir, 'local.' + ext);
    writeFileSync(
      file,
      `/**
 * @lemma
 * @returns {void}
 * @ensures true
 */
function fact()${ext === 'ts' ? ': void' : ''} {}
/**
 * @returns {bigint}
 * @ensures result === 1n
 */
export function one()${ext === 'ts' ? ': bigint' : ''} {
 /** @lemma fact() */
 return 1n;
}`,
    );
    const { diagnostics, outputs } = await compile([file], {
      checkedExports: true,
      compilerOptions: { noUnusedLocals: true },
    });
    expect(diagnostics).toEqual([]);
    expect(outputs[0]!.javascript).not.toContain('function fact');
    const built = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
    expect(built.one()).toBe(1n);
  },
  120_000,
);
