import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

// `@invariant` directly before the callback of a reduce means what `invariant(...)` at the start of its body means.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-reduce-comments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, ext = 'ts', options: Options = {}) {
  const file = join(dir, 'case' + ++id + '.' + ext);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`), diagnostics };
}
const messages = async (text: string, ext = 'ts', options: Options = {}) =>
  (await check(text, ext, options)).diagnostics.map((d) => d.message);
const helper = "import { invariant } from '@verifyscript/core';\n";

// The first argument of reduce starts on line 7 in both languages.
const total = (ext: string, callback: string, ensures = 'result >= 0n', rest = ', 0n') =>
  ext === 'ts'
    ? `/**
 *
 *
 * @requires cents.every((c) => c >= 0n)
 * @ensures ${ensures} */
export function total(cents: readonly bigint[], floor: bigint = 0n): bigint {
  return cents.reduce(${callback}${rest});
}`
    : `/** @param {readonly bigint[]} cents
 * @param {bigint} [floor]
 * @returns {bigint}
 * @requires cents.every((c) => c >= 0n)
 * @ensures ${ensures} */
export function total(cents, floor = 0n) {
  return cents.reduce(${callback}${rest});
}`;
const call = (invariant = 'sum >= 0n', step = 'sum + c') =>
  `(sum, c) => {\n    invariant(${invariant});\n    return ${step};\n  }`;
const block = (invariant = 'sum >= 0n', step = 'sum + c') =>
  `\n    /** @invariant ${invariant} */\n    (sum, c) => {\n    return ${step};\n  }`;
const concise = (invariant = 'sum >= 0n', step = 'sum + c') => `/** @invariant ${invariant} */ (sum, c) => ${step}`;
const comments = [
  ['a block body', block],
  ['an expression body', concise],
] as const;
const good = { verified: ['total'], problems: [] };
const languages: [ext: string, options: Options][] = [
  ['ts', {}],
  ['js', {}],
  ['js', { isolated: true }],
];

test.each(languages.flatMap(([ext, options]) => comments.map(([name, form]) => [name, ext, options, form] as const)))(
  'a comment before a callback with %s is checked like the call in .%s with %o',
  async (_name, ext, options, form) => {
    const run = async (...parts: [invariant?: string, step?: string]) => ({
      comment: await messages(total(ext, form(...parts)), ext, options),
      // An isolated function cannot import the call.
      call: options.isolated ? undefined : await messages(helper + total(ext, call(...parts)), ext),
    });
    const same = (found: Awaited<ReturnType<typeof run>>, expected: string[]) => {
      expect(found.comment).toEqual(expected);
      if (found.call) expect(found.call).toEqual(expected);
    };
    same(await run(), []);
    same(await run('sum >= 1n'), ['Reduce invariant failed on entry']);
    same(await run('sum >= 0n', 'sum - c'), ['Reduce invariant not preserved']);
    // The invariant is all that the function knows about the result.
    same(await run('sum >= -1n'), ['Postcondition failed']);
    same(await run('true'), ['Postcondition failed']);
    // Without one it knows nothing, and says so.
    expect(await messages(total(ext, '(sum, c) => sum + c'), ext, options)).toEqual([
      'Postcondition failed. Nothing is known about sum until the reduce callback has an invariant',
    ]);
  },
  120_000,
);

test('a failure is reported at the clause in the comment', async () => {
  expect((await check(total('ts', block('sum >= 1n')))).problems).toEqual(['8:20 Reduce invariant failed on entry']);
  expect((await check(total('js', concise('sum >= 1n')), 'js')).problems).toEqual([
    '7:38 Reduce invariant failed on entry',
  ]);
});

// The module has no import, so Node runs it as it is.
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
test.each([
  ['a step that subtracts', 'result >= 0n', 'sum - c', 'Reduce invariant not preserved', [1n]],
  ['a claim that an empty array breaks', 'result > 0n', 'sum + c', 'Postcondition failed', []],
  [
    'a claim about the last element only',
    'result === 0n || result === cents[cents.length - 1]',
    'sum + c',
    'Postcondition failed',
    [1n, 1n],
  ],
] as const)(
  'a wrong program with %s fails with a counterexample and breaks in Node',
  async (_name, ensures, step, message, cents) => {
    const promise = new Function('cents', 'result', `return ${ensures};`);
    const wrong = total('js', concise('sum >= 0n', step), ensures);
    const report = await check(wrong, 'js');
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
    expect(report.diagnostics[0]!.counterexample).toBeDefined();
    const broken = await load(wrong);
    expect(promise(cents, broken.total(cents))).toBe(false);
    // The correct twin keeps its promise for the same array.
    const right = total('js', concise());
    expect(await check(right, 'js')).toMatchObject(good);
    const kept = await load(right);
    expect(kept.total(cents) >= 0n).toBe(true);
  },
  60_000,
);

test.each([
  [
    'several tags over several lines',
    total(
      'ts',
      '\n/**\n * Notes.\n * @invariant sum\n *   >= 0n\n * @invariant sum >= floor || floor > 0n;\n */\n(sum, c) => sum + c',
    ),
  ],
  ['a third parameter', total('ts', '/** @invariant sum >= 0n && i >= 0 */ (sum, c, i) => sum + c')],
  ['a comment and a call', helper + total('ts', '/** @invariant sum >= 0n */ ' + call('sum >= -1n'))],
  [
    'a local of the body',
    total('ts', '/** @invariant sum >= 0n */ (sum, c) => { const next = sum + c; return next; }'),
  ],
  [
    'a function without a contract',
    'export function total(cents: readonly bigint[]): bigint {\n  return cents.reduce(/** @invariant sum >= 0n */ (sum, c) => (c > 0n ? sum + c : sum), 0n);\n}',
  ],
  [
    'an arrow function',
    '/** @ensures result >= 0n */\nexport const total = (cents: readonly bigint[]): bigint =>\n  cents.reduce(/** @invariant sum >= 0n */ (sum, c) => (c > 0n ? sum + c : sum), 0n);',
  ],
  [
    'a callback in the head of a loop that has a comment',
    `/** @requires cents.every((c) => c >= 0n)
 * @ensures result >= 0n */
export function total(cents: readonly bigint[]): bigint {
  let k = 0n;
  /** @invariant k >= 0n && i >= 0n
   * @decreases i < 3n ? 3n - i : 0n */
  for (let i = cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n); i < 3n; i++) k += i;
  return k;
}`,
  ],
  [
    'a name that a local of the callback hides',
    total(
      'ts',
      '/** @invariant sum >= floor */ (sum, c) => { const floor = c; return sum + floor; }',
      'result >= floor',
      ', floor',
    ),
  ],
])('a callback comment verifies with %s', async (_name, text) => {
  expect(await check(text)).toMatchObject(good);
});

test('a callback in the condition of a do loop leaves the text in order', async () => {
  const { verified, problems } = await check(`export function total(cents: readonly bigint[]): bigint {
  let k = 0n;
  /** @invariant k >= 0n
   * @decreases 3n - k */
  do {
    k++;
  } while (cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n) > k);
  return k;
}`);
  expect(verified).toEqual([]);
  // An element can be negative.
  expect(problems).toEqual(['7:40 Reduce invariant not preserved']);
});

test('a comment and a call are both invariants', async () => {
  const both = (comment: string, called: string) =>
    helper + total('ts', `/** @invariant ${comment} */ ` + call(called));
  expect((await check(both('sum >= 1n', 'sum >= 0n'))).problems).toEqual(['8:38 Reduce invariant failed on entry']);
  expect((await check(both('sum >= 0n', 'sum >= 1n'))).problems).toEqual(['9:15 Reduce invariant failed on entry']);
});

const method = (invariant: string) => `export class Till {
  /** @param {readonly bigint[]} cents
   * @returns {bigint}
   * @requires cents.every((c) => c >= 0n)
   * @ensures result >= 0n */
  total(cents) {
    return cents.reduce(/** @invariant ${invariant} */ (sum, c) => sum + c, 0n);
  }
}`;
test.each([{}, { isolated: true }])('a callback comment works in a method with %o', async (options) => {
  expect(await check(method('sum >= 0n'), 'js', options)).toMatchObject({ verified: ['Till.total'], problems: [] });
  const wrong = await check(method('sum > 0n'), 'js', options);
  expect(wrong.verified).not.toContain('Till.total');
  expect(wrong.problems).toEqual(['7:40 Reduce invariant failed on entry']);
});

const place =
  'Expected @invariant on its own line directly before a loop of a checked function, or before the callback';
test.each([
  [
    'in the body of the callback',
    '(sum, c) => {\n    /** @invariant sum >= 0n */\n    return sum + c;\n  }',
    '8:9 ' + place,
  ],
  ['before the initial value', '(sum, c) => sum + c, /** @invariant sum >= 0n */ 0n', '7:48 ' + place, ''],
  ['after the parameters', '(sum, c) => /** @invariant sum >= 0n */ sum + c', '7:39 ' + place],
  [
    'before a function expression',
    '/** @invariant sum >= 0n */ function (sum, c) { return sum + c; }',
    '7:27 ' + place,
  ],
  ['before a callback in parentheses', '/** @invariant sum >= 0n */ ((sum, c) => sum + c)', '7:27 ' + place],
  ['two comments', '/** @invariant sum >= 0n */ /** @invariant sum >= -1n */ (sum, c) => sum + c', '7:27 ' + place],
  [
    'a measure',
    '/** @invariant sum >= 0n\n * @decreases 1n */ (sum, c) => sum + c',
    '8:4 Expected @decreases on its own line directly before a loop',
  ],
  ['an assertion', '/** @assert sum >= 0n */ (sum, c) => sum + c', '7:27 Expected @assert'],
  [
    'a precondition',
    '/** @requires sum >= 0n */ (sum, c) => sum + c',
    '7:27 @requires has no meaning inside a function body',
  ],
  [
    'prose',
    '/** @invariant sum is never negative */ (sum, c) => sum + c',
    '7:27 Expected one expression after @invariant',
  ],
  ['no expression', '/** @invariant */ (sum, c) => sum + c', '7:27 Expected one expression after @invariant'],
  [
    'a typo',
    '/** @invarient sum >= 0n */ (sum, c) => sum + c',
    '7:27 Unknown contract tag @invarient. Did you mean @invariant?',
  ],
  ['an ordinary comment', '/* @invariant sum >= 0n */ (sum, c) => sum + c', '7:26 Contract tag @invariant is ignored'],
  [
    'a line comment',
    '\n    // @invariant sum >= 0n\n    (sum, c) => sum + c',
    '8:8 Contract tag @invariant is ignored',
  ],
  ['the current element', '/** @invariant c >= 0n */ (sum, c) => sum + c', "Unknown or unsupported variable 'c'"],
  ['a side effect', '/** @invariant floor++ >= 0n */ (sum, c) => sum + c', 'Unsupported ++'],
  [
    'a callback of another method',
    '(sum, c) => sum + c, 0n) + BigInt(cents.filter(/** @invariant c >= 0n */ (c) => c > 0n).length',
    '7:74 ' + place,
    '',
  ],
  [
    'a reduce in a function inside the function',
    '(sum, c) => sum + c, 0n);\n  const g = () => cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n',
    '8:36 Nothing calls the function that this comment is in, so nothing checks it',
    '',
  ],
  [
    'a reduce in a callback',
    '(sum, c) => sum + [c].reduce(/** @invariant a >= 0n */ (a, b) => a + b, 0n)',
    'Unsupported expression: CallExpression',
  ],
  [
    'an expression that does not parse',
    '/** @invariant sum >= */ (sum, c) => sum + c',
    'Expected one expression after @invariant',
  ],
  [
    'an unbalanced expression',
    '/** @invariant (sum >= 0n */ (sum, c) => sum + c',
    'Expected one expression after @invariant',
  ],
  [
    'two expressions',
    '/** @invariant sum >= 0n, true */ (sum, c) => sum + c',
    'Expected one expression after @invariant',
  ],
  [
    'a misspelled tag in capitals',
    '/** @Invariant sum >= 0n */ (sum, c) => sum + c',
    'Unknown contract tag @Invariant. Did you mean @invariant?',
  ],
  [
    'a tag with a missing letter',
    '/** @invariat sum >= 0n */ (sum, c) => sum + c',
    'Unknown contract tag @invariat. Did you mean @invariant?',
  ],
  ['a comment between the parameters', '(sum, /** @invariant sum >= 0n */ c) => sum + c', place],
  ['a comment before the arrow', '(sum, c) /** @invariant sum >= 0n */ => sum + c', place],
  ['a comment between the callback and the comma', '(sum, c) => sum + c /** @invariant sum >= 0n */', place],
  [
    'a comment before the name of the method',
    '(sum, c) => sum + c, 0n) + cents./** @invariant sum >= 0n */ reduce((sum, c) => sum + c',
    place,
  ],
  ['a callback that is a name', '/** @invariant sum >= 0n */ add', place],
  ['an async callback', '/** @invariant sum >= 0n */ async (sum, c) => sum + c', ''],
  ['a callback with a type parameter', '/** @invariant sum >= 0n */ <T,>(sum: bigint, c: bigint) => sum + c', ''],
  [
    'a callback without an initial value',
    '/** @invariant sum >= 0n */ (sum, c) => sum + c',
    'Expected reduce((acc, x) => e, init) with an explicit initial value',
    '',
  ],
] as const)('a callback comment is rejected with %s', async (_name, callback, message, rest?: string) => {
  for (const ext of ['ts', 'js']) {
    const { verified, problems } = await check(total(ext, callback, 'result >= 0n', rest), ext);
    expect(verified).toEqual([]);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toContain(message);
  }
});

test.each([
  [
    'something that is no array',
    '/** @ensures result >= 0n */\nexport function f(box: { reduce(f: (sum: bigint, c: bigint) => bigint, first: bigint): bigint }): bigint {\n  return box.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n}',
    '3:10 box.reduce is a function of an object parameter, whose behavior is unknown',
  ],
  [
    'a function with @trusted',
    '/** @trusted\n * @ensures result >= 0n */\nexport function f(cents: readonly bigint[]): bigint {\n  return cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n}',
    '4:27 The body of a function with @trusted is not checked, so @invariant has no effect here',
  ],
  [
    'a method that is not checked',
    'export class A {\n  f(cents: readonly bigint[]): bigint {\n    return cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n  }\n}',
    '3:29 ' + place + '',
  ],
  [
    'a field of a class',
    'export class A {\n  f = (cents: readonly bigint[]): bigint =>\n    cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n}',
    '3:22 Expected a contract on a function or instance method',
  ],
  [
    'a statement of the module',
    'const cents = [1n];\nexport const sum = cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n/** @ensures result === n */\nexport function f(n: bigint): bigint { return n; }',
    '2:37 Expected a contract tag on a top-level function or const arrow function',
  ],
])('a callback comment on a reduce of %s is an error', async (_name, text, message) => {
  const { verified, problems } = await check(text);
  expect(verified).not.toContain('f');
  expect(verified).not.toContain('A.f');
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain(message);
});

test('a component is not checked, so a callback comment in it is an error', async () => {
  const { problems } = await check(
    'export function F(cents: readonly bigint[]) {\n  const sum = cents.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n  return <div>{String(sum)}</div>;\n}',
    'tsx',
  );
  expect(problems[0]).toContain('2:32 ' + place);
});

test('a .vts file rejects a callback comment', async () => {
  const { problems } = await check(
    'function f(xs: readonly bigint[]): bigint\n  ensures result >= 0n;\n{\n  return xs.reduce(/** @invariant sum >= 0n */ (sum, c) => sum + c, 0n);\n}',
    'vts',
  );
  expect(problems[0]).toContain('JSDoc contract tags are not checked in .vts files');
});

test('a clause keeps the outer meaning of a name that a local of the callback hides', async () => {
  const hidden = (body: string) =>
    total('js', `/** @invariant sum >= floor */ (sum, c) => { ${body} }`, 'result >= floor', ', floor');
  // With the local, the step would keep `sum - 1n >= sum - 1n`.
  const wrong = hidden('const floor = sum - 1n; return floor;');
  expect((await check(wrong, 'js')).problems).toEqual(['7:38 Reduce invariant not preserved']);
  expect((await load(wrong)).total([1n]) >= 0n).toBe(false);
  const right = hidden('const floor = c; return sum + floor;');
  expect(await check(right, 'js')).toMatchObject(good);
  expect((await load(right)).total([1n]) >= 0n).toBe(true);
});

// The copy of a module constant goes to the start of the function, and the local of the callback hides it there only.
test.each([{}, { isolated: true }])(
  'a clause names a module constant that a local of the callback hides with %o',
  async (options) => {
    const hidden = (limit: string) => `const LIMIT = ${limit};
/** @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.every((c) => 0 <= c && c <= 1)
 * @ensures result >= 0 */
export function total(xs) {
  return xs.reduce(/** @invariant sum >= LIMIT */ (sum, c) => { const LIMIT = c; return sum + LIMIT; }, 0);
}`;
    expect(await check(hidden('0'), 'js', options)).toMatchObject(good);
    expect((await check(hidden('1'), 'js', options)).problems).toEqual(['7:35 Reduce invariant failed on entry']);
  },
);

test('a call of invariant behind a comment and a hiding local says where invariants go', async () => {
  const text =
    helper +
    total(
      'ts',
      '/** @invariant sum >= floor */ (sum, c) => { invariant(sum >= 0n); const floor = c; return sum + floor; }',
    );
  const { verified, problems } = await check(text);
  expect(verified).toEqual([]);
  expect(problems).toEqual([
    '8:68 Unsupported statement or write in array callback: invariant(sum >= 0n). Put invariant first in the body of a loop or of the callback of a reduce. Where a local of that body has a name that an @invariant comment uses, state every invariant in the comment',
  ]);
});

test('each of two comments in one statement belongs to its own callback', async () => {
  const two = (first: string, second: string, ensures: string) =>
    total(
      'js',
      `/** @invariant a >= ${first} */ (a, c) => a + c, 0n) + cents.reduce(/** @invariant b >= ${second} */ (b, c) => b + c`,
      ensures,
      ', -7n',
    );
  const wrong = two('0n', '-7n', 'result >= 0n');
  expect((await check(wrong, 'js')).problems).toEqual(['5:13 Postcondition failed']);
  expect((await load(wrong)).total([]) >= 0n).toBe(false);
  const right = two('0n', '-7n', 'result >= -7n');
  expect(await check(right, 'js')).toMatchObject(good);
  expect((await load(right)).total([]) >= -7n).toBe(true);
  // The invariant of the first callback does not hold for the second.
  const swapped = two('-7n', '0n', 'result >= -7n');
  const column = swapped.split('\n')[6]!.indexOf('b >= 0n') + 1;
  expect((await check(swapped, 'js')).problems).toEqual([`7:${column} Reduce invariant failed on entry`]);
});

test('a function whose only clause is a callback comment is checked with contractsOnly', async () => {
  const only = (invariant: string) =>
    `export function total(cents: readonly bigint[]): bigint {\n  return cents.reduce(/** @invariant ${invariant} */ (sum, c) => (c > 0n ? sum + c : sum), 0n);\n}`;
  expect(await check(only('sum >= 0n'), 'ts', { contractsOnly: true })).toMatchObject(good);
  expect((await check(only('sum >= 1n'), 'ts', { contractsOnly: true })).problems).toEqual([
    '2:38 Reduce invariant failed on entry',
  ]);
});
