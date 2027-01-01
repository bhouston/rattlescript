import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { annotate, withoutExamples } from '../packages/core/src/jsdoc.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-jsdoc-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string) {
  const path = join(dir, 'case' + ++id + '.js');
  writeFileSync(path, code);
  return path;
}

test('comment-only contracts verify and execute as ordinary JavaScript', async () => {
  const file = 'examples/discount.js';
  expect(await verify([file])).toEqual({ verified: ['discount'], diagnostics: [] });
  const { discount } = await import('../' + file);
  expect(discount(120n, 150n)).toBe(0n);
  expect(discount(120n, 90n)).toBe(30n);
});

test('remaps an incorrect postcondition to its precise comment location', async () => {
  const path = fixture(`/**
 * @param {bigint} x
 * @returns {bigint}
 * @requires x >= 0n
 * @ensures result > x
 */
export function identity(x) { return x; }`);
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]).toMatchObject({ file: path, line: 5, column: 13, message: 'Postcondition failed' });
});

test('remaps executable expressions on the same line after injected contracts', async () => {
  const path = fixture(`/** @param {int} x
 * @ensures result > x
 */
export function next(x) { return x + 1; }`);
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]).toMatchObject({ file: path, line: 4, column: 34, message: 'Unsafe integer arithmetic' });
});

test('checks the contract of an imported JavaScript dependency', async () => {
  const lib = fixture(`/**
 * @param {bigint} x
 * @requires x > 0n
 */
export function positive(x) { return x; }`);
  const path = fixture(`import { positive } from './${basename(lib)}';
export function broken() { return positive(0n); }`);
  const report = await verify([path]);
  expect(report.verified).toEqual(['positive']);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2, message: 'Precondition failed calling positive' });
  writeFileSync(lib, '/** @param {bigint} x @requires */ export function positive(x) { return x; }');
  const invalid = await verify([path]);
  expect(invalid.verified).toEqual([]);
  expect(invalid.diagnostics[0]?.file).toBe(lib);
});

test('combines comments, helper imports and a recursive termination measure', async () => {
  const path = fixture(`import { requires as assume } from '@verifyscript/core';
/**
 * @param {bigint} x
 * @returns {bigint}
 * @ensures result === 0n;
 * @decreases x
 */
export function countdown(x) {
  assume(x >= 0n);
  return x === 0n ? 0n : countdown(x - 1n);
}`);
  expect(await verify([path])).toEqual({ verified: ['countdown'], diagnostics: [] });
});

test.each([
  '@requires',
  '@ensures result === 1n); return 1n; (true',
  '@ensures false; return 0n',
  '@requires true //',
  '@requires\n * true',
  '@decreases x\n * + 1n',
  '@ensures result === 0n ||\n * true; return 2n',
  '@requires (true',
])('rejects malformed or unsafe tag %s', async (tag) => {
  const path = fixture(`/**\n * ${tag}\n */\nexport function sample(){ return 0n; }`);
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2 });
});

test('does not silently drop a detached contract', async () => {
  const path = fixture('export function sample(){ return 0n; }\n/** @ensures false */');
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2 });
});

const isolated = { isolated: true, numericMode: 'float64' } as const;

test('isolated mode checks only annotated declarations and models stable numeric paths', async () => {
  const path = fixture(`import { ignored } from './missing.js';
/** @typedef {{ x: number }} Vector */
class Box {
  constructor() {
    /** @type {Vector} */
    this.min = ignored();
  }
  /** @param {Vector} p
   * @return {boolean}
   * @ensures !result || p.x >= this.min.x
   * @ensures !result || this.max.x >= p.x
   */
  contains(p) { return p.x >= this.min.x && p.x <= this.max.x; }
  /** @param {number} x
   * @requires !Number.isNaN(x)
   * @ensures result >= x
   */
  bound(x) { return Math.abs(x); }
}
/** @ensures result === 0 */
function zero() { return 0; }
export { Box, zero };`);
  expect(await verify([path], isolated)).toEqual({ verified: ['Box.contains', 'Box.bound', 'zero'], diagnostics: [] });
  expect((await verify([path])).diagnostics.length).toBeGreaterThan(0);
});

test('isolated failures identify the original method contract and field values', async () => {
  const path = fixture(`class Point {
  /** @requires this.x === -1
   * @ensures result >= 0
   */
  bad() { return this.x; }
}`);
  const report = await verify([path], isolated);
  expect(report.diagnostics[0]).toMatchObject({
    file: path,
    line: 3,
    column: 15,
    message: 'Postcondition failed',
    counterexample: { 'this.x': expect.any(String) },
  });
});

test('isolated checks verify static methods and report a false contract at its JSDoc location', async () => {
  const code = 'class C {\n/** @ensures true */ static f() { return 1; } }';
  expect(await verify([fixture(code)], isolated)).toEqual({ verified: ['C.f'], diagnostics: [] });
  const path = fixture(code.replace('true', 'result === 2'));
  const report = await verify([path], isolated);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2, column: 14, message: 'Postcondition failed' });
});

test.each([
  'class C { /** @ensures true */ f() { return this?.x; } }',
  'class C { /** @ensures true */ static f() { return 1; } static f() { return 2; } }',
  'class C { /** @ensures true */ f() { return 1; } f() { return 2; } }',
  'class C { /** @ensures true */ f() { return this.x + this$x; } }',
  'class C { /** @ensures true */ f() { return this.x + missing; } }',
  'class C { /** @ensures true */ f() { return this.x; } } /** @requires false */',
  'const Math = {}; /** @ensures true */ function f(){ return Math.abs(1); }',
  'class C {}',
])('isolated checks fail closed for %s', async (code) => {
  const report = await verify([fixture(code.replaceAll('/**', '\n/**'))], isolated);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('finds method tags after template expressions and regular expressions', async () => {
  const path = fixture(
    [
      'function format(x) { return `value=${x}`; }',
      'const pattern = /[/*]/;',
      'class Point {',
      '  /** @ensures result === (this.x === 0) */',
      '  atOrigin() { return this.x === 0; }',
      '}',
    ].join('\n'),
  );
  expect(await verify([path], isolated)).toEqual({ verified: ['Point.atOrigin'], diagnostics: [] });
});

test.each(['@ensures', '@requires true; return 1', '@ensures (this.x', '@ensures result ===\n * this.x'])(
  'rejects malformed method contracts %s',
  async (tag) => {
    const path = fixture(`class C {
      /** ${tag} */
      f(){ return this.x; }
    }`);
    const report = await verify([path], isolated);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2 });
  },
);

test('isolated scalar returns can read closed numeric constants with parameter shadowing', async () => {
  const path = fixture(`
    const turn = Math.PI * 2;
    throw new Error('never load the host module');
    /** @param {number} x
     * @ensures Object.is(result, x * (Math.PI * 2))
     */
    function radians(x) { return x * turn; }
    /** @param {number} turn
     * @ensures Object.is(result, turn)
     */
    function shadow(turn) { return turn; }
  `);
  const options = { isolated: true, numericMode: 'float64' } as const;
  expect((await verify([path], options)).verified).toEqual(['radians', 'shadow']);
  for (const declaration of ['let factor = 2;', 'const factor = external();']) {
    const invalid = fixture(declaration + '\n/** @ensures result === 2 */\nfunction read(){return factor;}');
    expect((await verify([invalid], options)).verified).toEqual([]);
  }
});

test('a unit witness proves only satisfiability and does not restrict postconditions', async () => {
  const path = fixture(`
    /** @param {number} a
     * @param {number} b
     * @param {number} c
     * @param {number} d
     * @requires a >= 1 && b >= 1 && c >= 1 && d >= 1
     * @ensures result === 1
     */
    function first(a,b,c,d){return a;}
  `);
  const report = await verify([path], { isolated: true, numericMode: 'float64' });
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('named limits keep integer widths and bigint precision', async () => {
  const path =
    fixture(`/** @ensures result === Uint32.MAX_VALUE && Int8.MIN_VALUE === -128 && Int16.MAX_VALUE === 32767 */
function word(){return 4294967295;}
/** @ensures result === Uint64.MAX_VALUE && Int64.MIN_VALUE === -9223372036854775808n && Int64.MAX_VALUE === 9223372036854775807n */
function wide(){return 18446744073709551615n;}`);
  expect(await verify([path])).toEqual({ verified: ['word', 'wide'], diagnostics: [] });
});

test('floating limits distinguish the least positive value from the lower finite bound', async () => {
  const path =
    fixture(`/** @ensures result === -Float64.MAX_VALUE && Float16.MAX_VALUE === 65504 && Float32.MAX_VALUE === 3.4028234663852886e38
 * @ensures Float16.MIN_VALUE === 5.960464477539063e-8 && Float32.MIN_VALUE === 1.401298464324817e-45 && Float64.MIN_VALUE === 5e-324
 */
function low(){return -1.7976931348623157e308;}`);
  expect(await verify([path], { numericMode: 'float64' })).toEqual({ verified: ['low'], diagnostics: [] });
});

test.each(['Uint24.MAX_VALUE', 'Uint32.MAX_VAL', 'other.Uint32.MAX_VALUE', 'Uint64.MAX_VALUE'])(
  'rejects unknown, nested or incompatible number limit %s',
  async (limit) => {
    const path = fixture(`/** @ensures result <= ${limit} */
function word(){return 1;}`);
    expect((await verify([path])).diagnostics.length).toBeGreaterThan(0);
  },
);

test('checks TypeScript contracts and rejects ignored native tags', async () => {
  const body = `/**
 * @requires min <= max && !Number.isNaN(value)
 * @ensures result >= min && result <= max
 */
export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return value;
  return value;
}
`;
  const ts = join(dir, 'clamp.ts');
  writeFileSync(ts, body);
  expect((await verify([ts])).diagnostics).toEqual([
    expect.objectContaining({ file: ts, line: 3, column: 13, message: 'Postcondition failed' }),
  ]);
  writeFileSync(ts, body.replace('> max) return value', '> max) return max'));
  expect(await verify([ts])).toEqual({ verified: ['clamp'], diagnostics: [] });
  const path = join(dir, 'ignored.vts');
  writeFileSync(path, body);
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      file: path,
      line: 2,
      column: 4,
      message: expect.stringMatching(/^JSDoc contract tags are not checked/),
    }),
  ]);
});

test('checks imported TypeScript preconditions and recursive contracts alongside helpers', async () => {
  const lib = join(dir, 'countdown.ts');
  writeFileSync(
    lib,
    `import { requires } from '@verifyscript/core';
/**
 * @requires x >= 0n
 * @ensures result === 0n
 * @decreases x
 */
export function countdown(x: bigint): bigint {
  requires(x <= 100n);
  return x === 0n ? 0n : countdown(x - 1n);
}`,
  );
  const caller = join(dir, 'caller.ts');
  writeFileSync(
    caller,
    `import { countdown } from './countdown.js';
export function broken() { return countdown(-1n); }`,
  );
  const report = await verify([caller]);
  expect(report.verified).toEqual(['countdown']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file: caller, line: 2, message: 'Precondition failed calling countdown' }),
  ]);
});

test('reports TypeScript errors in named contracts at the original expression', async () => {
  const file = join(dir, 'typed.ts');
  writeFileSync(
    file,
    `/** @ensures balance: result >= missing */
export function identity(x: bigint): bigint { return x; }`,
  );
  expect((await verify([file])).diagnostics).toEqual([
    expect.objectContaining({
      file,
      line: 1,
      column: 33,
      clause: 'balance',
      message: expect.stringContaining('missing'),
    }),
  ]);
});

test('still verifies TypeScript that uses helpers and plain JSDoc', async () => {
  const path = join(dir, 'helpers' + ++id + '.ts');
  writeFileSync(
    path,
    `import { requires } from '@verifyscript/core';
/** Clamp a value. @param value the input */
export function clamp(value: number, min: number, max: number): number {
  requires(min <= max);
  return value < min ? min : value > max ? max : value;
}
`,
  );
  expect(await verify([path])).toEqual({ verified: ['clamp'], diagnostics: [] });
});

test('a misspelled guarantee fails before verification and correcting it exposes the bug', async () => {
  const source = `/**
 * @param {bigint} x
 * @returns {bigint}
 * @requires x >= 0n
 * @ensure result >= 0n
 */
export function negate(x) { return -x; }`;
  const path = fixture(source);
  expect(await verify([path])).toEqual({
    verified: [],
    unchecked: 1,
    diagnostics: [{ file: path, line: 5, column: 4, message: 'Unknown contract tag @ensure. Did you mean @ensures?' }],
  });
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', path], {
    encoding: 'utf8',
  });
  expect(cli.status).toBe(1);
  expect(cli.stderr).toContain('Did you mean @ensures?');
  expect(cli.stdout).toContain('1 not checked');
  writeFileSync(path, source.replace('@ensure', '@ensures'));
  const corrected = await verify([path]);
  expect(corrected.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(corrected.unchecked).toBeUndefined();
});

test.each([
  ['ensure', 'ensures'],
  ['ensuers', 'ensures'],
  ['Ensurez', 'ensures'],
  ['require', 'requires'],
  ['decrease', 'decreases'],
  ['invariants', 'invariant'],
])('diagnoses @%s without another contract', async (name, suggestion) => {
  const path = fixture(`/** @${name} false */ export function sample(){ return true; }`);
  expect((await verify([path])).diagnostics[0]).toMatchObject({
    line: 1,
    column: 5,
    message: expect.stringContaining('@' + suggestion + '?'),
  });
});

test('ignores unrelated custom tags, prose, and string contents', async () => {
  expect(annotate('strings.js', `const text = '/** @ensure false */';`)).toBeUndefined();
  const path = fixture(`/**
 * Use @ensure as an example of a typo.
 * @required by the caller
 * @trustee of the estate
 * @ensure-safe custom metadata
 */
export function identity(){ return true; }`);
  expect(await verify([path])).toEqual({ verified: ['identity'], diagnostics: [] });
});

test.each([
  ['/** @ensures result */\nexport const flag = true;', 'Expected a contract tag'],
  ['/** @ensure result */\nexport function flag(): boolean { return true; }', 'Unknown contract tag'],
  ['/** @requires */\nexport function flag(): boolean { return true; }', 'Expected one expression after @requires'],
])('rejects misplaced or malformed TypeScript contracts in %s', async (source, message) => {
  const file = join(dir, 'invalid' + ++id + '.ts');
  writeFileSync(file, source);
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file, line: 1, message: expect.stringContaining(message) }),
  ]);
});

describe.each([false, true])('a comment replaces the types of an earlier one, isolated: %s', (isolated) => {
  const check = async (code: string) => {
    const { verified, diagnostics } = await verify([fixture(code)], { isolated });
    return { verified, problems: diagnostics.map((d) => `${d.line} ${d.message}`) };
  };
  const docs = '/** @param {Array} xs\n * @returns {Array} */\n';
  const contract = (type: string, ensures: string) =>
    `/** @param {${type}} xs\n * @returns {boolean}\n * @ensures ${ensures} */\n`;
  const right = 'result === (xs.length === 0)';
  const wrong = 'result === (xs.length === 1)';
  const fn = 'export function empty(xs) { return xs.length === 0; }\n';
  const method = (comments: string) => `export class A {\n${comments}empty(xs) { return xs.length === 0; }\n}\n`;

  test('checks a function, an arrow function and a method with the type of the last comment', async () => {
    const own = contract('readonly number[]', right);
    expect(await check(docs + own + fn)).toEqual({ verified: ['empty'], problems: [] });
    const arrow = 'export const empty = (xs) => xs.length === 0;\n';
    expect(await check(docs + own + arrow)).toEqual({ verified: ['empty'], problems: [] });
    expect(await check(method(docs + own))).toEqual({ verified: ['A.empty'], problems: [] });
    // Names that TypeScript does not know.
    const names = '/** @param {Foo | THREE.Bar | Generator} xs */\n';
    expect(await check(names + docs + own + fn)).toEqual({ verified: ['empty'], problems: [] });
  });

  test('rejects a wrong contract after such a comment', async () => {
    const own = docs + contract('readonly number[]', wrong);
    expect(await check(own + fn)).toEqual({ verified: [], problems: ['5 Postcondition failed'] });
    expect(await check(method(own))).toEqual({ verified: [], problems: ['6 Postcondition failed'] });
  });

  test('checks calls and results with the type of the last comment', async () => {
    const first =
      '/** @param {Array} xs\n * @returns {Array} */\n' +
      '/** @param {readonly bigint[]} xs\n * @returns {bigint}\n * @requires xs.length > 0\n * @ensures result === xs[0] */\n' +
      'export function first(xs) { return xs[0]; }\n';
    const call = (type: string) =>
      `/** @param {Array} xs */\n/** @param {${type}} xs\n * @returns {bigint}\n * @ensures true */\n` +
      'export function call(xs) { return first(xs); }\n';
    expect(await check(first + call('readonly bigint[]'))).toEqual({
      verified: ['first'],
      problems: ['12 Precondition failed calling first'],
    });
    const { verified, problems } = await check(first + call('readonly string[]'));
    // An isolated run leaves out only the function with the type error.
    expect(verified).toEqual(isolated ? ['first'] : []);
    expect(problems).toEqual([expect.stringMatching(/^12 TS2345 /)]);
  });

  test('reports a bare generic type that is used, except {Array}', async () => {
    const bare = "TS2314 Generic type 'Promise<T>' requires 1 type argument(s).";
    const docs = '/** @param {Promise} xs\n * @returns {Promise} */\n';
    const used = contract('Promise', 'true');
    expect(await check(used + fn)).toEqual({ verified: [], problems: expect.arrayContaining([`1 ${bare}`]) });
    // The same type in an earlier comment does not hide it.
    expect(await check(docs + used + fn)).toEqual({ verified: [], problems: expect.arrayContaining([`3 ${bare}`]) });
    // TypeScript reads overloads and type definitions from every comment.
    const own = contract('readonly number[]', right);
    const overload = '/** @overload\n * @param {Promise} xs\n * @returns {boolean} */\n';
    expect((await check(overload + own + fn)).problems).toContain(`2 ${bare}`);
    // `{Array}` is an array of any.
    expect(await check(contract('Array', right) + fn)).toEqual({ verified: ['empty'], problems: [] });
    expect(await check(docs + contract('Array', wrong) + fn)).toEqual({
      verified: [],
      problems: ['5 Postcondition failed'],
    });
    // A last comment without the parameter leaves it without a type.
    const { verified, problems } = await check(docs + `/** @returns {boolean}\n * @ensures ${right} */\n` + fn);
    expect(verified).toEqual([]);
    expect(problems).toEqual([expect.stringMatching(/^5 TS7006 /)]);
  });
});

test('reports a bare generic type that a method uses', async () => {
  const path = fixture(
    'export class A {\n/** @param {Array} xs\n * @returns {boolean}\n * @ensures result === (xs.length === 0) */\n' +
      'empty(xs) { return xs.length === 0; }\n}\n',
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics).toEqual([expect.objectContaining({ line: 2, message: expect.stringContaining('TS2314') })]);
});

describe.each([false, true])('a clause can use contract functions without an import, isolated: %s', (isolatedMode) => {
  const run = async (clause: string, before = '', body = 'return xs.every((x) => x > 0);') => {
    const text = `${before}/** @param {readonly number[]} xs
 * @returns {boolean}
 * ${clause} */
export function f(xs) { ${body} }
`;
    const { verified, diagnostics } = await verify([fixture(text)], { isolated: isolatedMode });
    expect(verified.includes('f'), text).toBe(!diagnostics.length);
    return diagnostics.map((d) => d.message);
  };
  const positive = '@ensures implies(result, forall(0, xs.length, (i) => xs[i] > 0))';

  test.each([
    ['forall', positive],
    ['exists', '@ensures !result === exists(0, xs.length, (i) => !(xs[i] > 0))'],
    ['nested quantifiers', positive.replace('xs[i] > 0', 'exists(i, xs.length, (j) => xs[j] > 0)')],
    ['a precondition', '@requires forall(0, xs.length, (i) => xs[i] > 1)\n * @ensures result'],
    ['a limit', '@ensures forall(0, xs.length, (i) => i <= Uint32.MAX_VALUE)'],
    [
      'the array functions',
      '@requires noNaN(xs) && validCapacity(xs.length)\n * @ensures !someAtLeast(xs, 1) || xs.length > 0',
    ],
    ['an import', positive, "import { forall } from '@verifyscript/core';\n"],
    ['a local of the body', positive, '', 'const forall = 1; return xs.every((x) => x > 0) && forall === 1;'],
  ])('%s', async (_name, clause, before = '', body?: string) => {
    expect(await run(clause, before, body)).toEqual([]);
  });

  test('a false clause is rejected', async () => {
    expect(await run(positive.replace('> 0)', '> 1)'))).toEqual(['Postcondition failed']);
    expect(await run('@ensures exists(0, xs.length, (i) => xs[i] > 0)')).toEqual(['Postcondition failed']);
  });

  test.each([
    'function forall() { return true; }\n',
    'const forall = (a, b, c) => true;\n',
    '/** @param {number} a\n * @param {number} b\n * @param {(i: number) => boolean} c\n * @returns {boolean} */\nfunction forall(a, b, c) { return true; }\n',
  ])('a function of the program is no quantifier: %s', async (own) => {
    expect((await run(positive, own)).length).toBeGreaterThan(0);
  });

  test('a parameter in the clause is no quantifier', async () => {
    const clause = '@ensures xs.every((forall) => forall(0, 1, (i) => true))';
    expect((await run(clause))[0]).toContain('not callable');
  });
});

describe('contract tags that a comment only shows', () => {
  const contract = '/** @param {boolean} x\n * @returns {boolean}\n * @ensures result === x\n */\n';
  const identity = contract + 'export function identity(x) { return x; }\n';
  const shown = [
    ['a code span', '/** A `@lemma name(a, b)` comment stands for this call. */'],
    ['a code span with double backticks', '/** Write ``@ensures result === `a` `` or `` `@lemma` `` there. */'],
    ['a tag in the middle of a code span', '/** Write `/** @requires x > 0` first. */'],
    [
      'a code span in the text of a tag',
      '/**\n * @returns {void} nothing\n * @remarks Use `@ensures result > 0`.\n */',
    ],
    ['a fenced ordinary block', '/*\n * @example\n * ~~~js\n * @ensures false\n * ~~~\n */'],
    ['fenced line comments', '// @example\r\n  // ~~~\r\n  // @ensures false\r\n  // ~~~'],
    ['a fenced example', '/**\n * Use a lemma:\n * ```js\n * @lemma\n * @ensures result > 0\n * ```\n */'],
    ['a fence of tildes', '/**\n * @example\n * ~~~~\n * ~~~\n * @lemma name(a, b)\n * ~~~~\n */'],
    ['a misspelled tag', '/**\n * ```\n * @ensure result > 0\n * ```\n */'],
  ];
  const modes = [{}, { isolated: true }, { numericMode: 'mixed' }] as const;

  test.each(shown)('%s is no contract', async (_, comment) => {
    const before = comment + '\nexport function example() {}\n';
    const path = fixture(before + identity);
    for (const mode of modes) {
      const result = await verify([path], mode);
      expect(result.diagnostics).toEqual([]);
      expect(result.verified).toContain('identity');
    }
    // The documentation hides no failure after it, and moves none.
    const wrong = fixture(before + identity.replace('return x', 'return !x'));
    for (const mode of modes)
      expect((await verify([wrong], mode)).diagnostics).toMatchObject([
        { message: 'Postcondition failed', line: before.split('\n').length + 2, column: 13 },
      ]);
  });

  const body = '\nexport function f(x) { return !x; }\n';
  const failing = '\n * @param {boolean} x\n * @returns {boolean}\n * @ensures result === x\n */' + body;
  test.each([
    ['one backtick on a line before', '/**\n * Split at ` only.' + failing],
    ['one backtick on each side', '/**\n * Split at `' + failing.replace(' */', ' * and at `\n */')],
    ['an odd number of backticks', '/** Not ` but `@ensures` or `x`.' + failing],
    [
      'a line fence interrupted by code',
      '// ~~~\nconst x1 = true;\n// @ensures false\n// ~~~\n/**' + failing.replace('return !x', 'return x'),
    ],
    [
      'a line fence interrupted by a blank',
      '// ~~~\n\n// @ensures false\n// ~~~\n/**' + failing.replace('return !x', 'return x'),
    ],
    ['a fence that never closes', '/**\n * ```js\n * f(true)' + failing],
    [
      'a second fence that opens in the first',
      '/**\n * ```js\n * f(true)' + failing.replace(' */', ' * ```js\n * f()\n * ```\n */'),
    ],
    ['three fences', '/**\n * ```' + failing.replace(' */', ' * ```\n * f(true)\n * ```\n */')],
    ['an escaped backtick', '/** \\`' + failing.replace(' */', ' * \\`@ensures`\n */')],
    ['a fenced example before', '/**\n * ```js\n * @ensures result\n * ```' + failing],
    ['a code span before', '/**\n * As `@ensures result` says.' + failing],
  ])('%s hides no real contract', async (_, code) => {
    const { verified, diagnostics } = await verify([fixture(code)]);
    expect(verified).toEqual([]);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  test.each([
    ['` @ensures result === x`', 'a space inside'],
    ["` @ensures result === (x || '`' === '')", 'a quoted backtick'],
  ])('keeps a tag between two backticks with %s', async (text) => {
    const { verified } = await verify([
      fixture('/** @param {boolean} x\n * @returns {boolean} */\n/** Split at ' + text + ' */' + body),
    ]);
    expect(verified).toEqual([]);
  });

  test('never changes the text of a clause or a type', () => {
    for (const comment of [
      '/** @ensures result === `a@lemma` */',
      '/** Text @ensures result === `a@lemma` */',
      '/** @ensures true\n * result === `@example` || result === `@lemma` */',
      '/** @type {`a@lemma`} */',
      '/** @param x {`a@lemma`} */',
      '/** @param x\n * {`a@lemma`} */',
      '/** @typedef {`a@lemma`} T */',
      '/** @satisfies `a@lemma` */',
    ]) {
      const source = ts.createSourceFile('f.js', comment + '\nfunction f(x) {}', ts.ScriptTarget.ES2022, true);
      expect(withoutExamples(source), comment).toBeUndefined();
    }
  });

  test('leaves strings, templates and JSX text as they are', () => {
    const text = 'const s = "/** `@lemma` */"; const t = `/** \\`@lemma\\` */`; const j = <p>/** `@lemma` */</p>;';
    const source = ts.createSourceFile('f.jsx', text, ts.ScriptTarget.ES2022, true);
    expect(withoutExamples(source)).toBeUndefined();
  });

  test('reports a misplaced tag after an example where it is', async () => {
    const path = fixture(
      '/**\n * ```js\n * @lemma name(a, b)\n * ```\n * @lemma name(a, b)\n */\nexport function f() {}\n',
    );
    const { diagnostics } = await verify([path]);
    expect(diagnostics).toMatchObject([
      { line: 5, column: 4, message: expect.stringContaining('Expected @lemma alone') },
    ]);
  });

  test('a real lemma beside an example still checks its preconditions', async () => {
    const code = (use: string) => `/**
 * Call it as \`@lemma positive(x)\`.
 * @param {bigint} x
 * @requires x > 1n
 * @ensures x > 0n
 * @lemma
 */
function positive(x) {}
/** @param {bigint} x
 * @returns {bigint}
 * @requires x > 1n
 * @ensures result > 0n
 */
export function f(x) {
  /** @lemma positive(${use}) */
  return x;
}
`;
    expect((await verify([fixture(code('x'))])).diagnostics).toEqual([]);
    expect((await verify([fixture(code('x - 5n'))])).diagnostics[0]).toMatchObject({ line: 15 });
  });

  test('a caller in another file does not rely on a tag in an example', async () => {
    const lib = fixture(
      '/** Not `x @ensures result > 5n` here.\n * @param {bigint} x\n * @returns {bigint}\n * @ensures result === x\n */\nexport function same(x) { return x; }\n',
    );
    const main = fixture(
      `import { same } from './${basename(lib)}';\n/** @param {bigint} x\n * @returns {bigint}\n * @ensures result > 5n\n */\nexport function f(x) { return same(x); }\n`,
    );
    const result = await verify([lib, main]);
    expect(result.verified).toEqual(['same']);
    expect(result.diagnostics).toMatchObject([{ file: main, line: 4, message: 'Postcondition failed' }]);
  });
});
