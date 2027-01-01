import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import {
  compile,
  createVerificationSession,
  generateLinearProof,
  replayLinearProof,
  reviewContracts,
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  type Options,
} from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-library-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
// A project with its own package.json. Paths that start with `acme/` go to node_modules.
function project(files: Record<string, string>) {
  const dir = join(root, 'p' + count++);
  const all: Record<string, string> = {
    'package.json': '{"name":"shop","type":"module"}',
    'acme/package.json': '{"name":"acme","version":"1.2.0","type":"module","types":"./index.d.ts"}',
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    const path = join(dir, name.startsWith('acme/') ? 'node_modules/' + name : name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return dir;
}
async function check(files: Record<string, string>, options: Options = {}, roots = ['main.ts']) {
  const dir = project(files);
  const { verified, diagnostics } = await verify(
    roots.map((name) => join(dir, name)),
    options,
  );
  return { verified, messages: diagnostics.map((d) => d.message), diagnostics };
}

const half = `
/**
 * @requires x >= 0n
 * @ensures result + result <= x
 */
export declare function half(x: bigint): bigint;
`;
const caller = (body = 'return half(x);', head = '@requires x >= 0n\n * @ensures result + result <= x') => `
import { half } from 'acme';
/**
 * ${head}
 */
export function f(x: bigint): bigint { ${body} }
`;

describe('contracts at a call', () => {
  test('assumes the postcondition, proves the precondition and keeps no more', async () => {
    expect(await check({ 'acme/index.d.ts': half, 'main.ts': caller() })).toMatchObject({
      verified: ['f'],
      messages: [],
    });
    const wrong = await check({ 'acme/index.d.ts': half, 'main.ts': caller(undefined, '@ensures true') });
    expect(wrong.messages).toEqual(['Precondition failed calling acme.half']);
    expect(wrong.diagnostics[0]!.counterexample).toMatchObject({ x: expect.stringMatching(/^-/) });
    const strong = await check({
      'acme/index.d.ts': half,
      'main.ts': caller(undefined, '@requires x >= 0n\n * @ensures result + result === x'),
    });
    expect(strong.messages).toEqual(['Postcondition failed']);
  });

  test('is never expanded, reviewed or held to the postcondition policy', async () => {
    const files = { 'acme/index.d.ts': half.replace(/ \* @ensures.*\n/, ''), 'main.ts': caller() };
    expect((await check(files, { inlineCalls: true })).messages).toEqual(['Postcondition failed']);
    const dir = project({
      'acme/index.d.ts': half.replace(/ \* @ensures.*\n/, ''),
      'main.ts': caller(undefined, '@requires x >= 0n\n * @ensures result === result'),
    });
    const report = await verify([join(dir, 'main.ts')], { requirePostconditions: true });
    expect(report).toEqual({ verified: ['f'], mayThrow: ['f'], diagnostics: [] });
    const { review } = await reviewContracts([
      join(project({ 'acme/index.d.ts': half, 'main.ts': caller() }), 'main.ts'),
    ]);
    expect(new Set(review.map((r) => r.name))).toEqual(new Set(['f']));
  });

  test('records replayable certificates', async () => {
    const dir = project({ 'acme/index.d.ts': half, 'main.ts': caller() });
    const { proof, diagnostics } = await generateLinearProof([join(dir, 'main.ts')]);
    expect(diagnostics).toEqual([]);
    expect(await replayLinearProof([join(dir, 'main.ts')], proof)).toMatchObject({ verified: ['f'], diagnostics: [] });
  });

  test('reads records, refined numbers, strings, readonly arrays, void results and quantifiers', async () => {
    const files = {
      'acme/index.d.ts': `
export interface Stock {
  /** @type {int} */
  readonly count: number;
  readonly name: string;
}
/**
 * @param {uint8} more
 * @returns {int}
 * @requires implies(more > 0, stock.count >= 0) && stock.count <= Uint8.MAX_VALUE && stock.name.length > 0
 * @ensures total: result === stock.count + more
 */
export declare function restock(stock: Stock, more: number): number;
/** @requires n > 0 */
export declare function log(n: number): void;
/**
 * @param {string} old No longer a parameter.
 * @requires forall(0, xs.length, (i) => xs[i] >= 0n)
 * @ensures result.length === xs.length && result.every((r) => r >= 1n)
 */
export declare function raise(xs: readonly bigint[]): readonly bigint[];
/** @ensures result.low + result.high === n */
export declare function split(n: bigint): { readonly low: bigint; readonly high: bigint };
`,
      'main.ts': `
import { raise, restock, split, type Stock } from 'acme';
import { ensures, requires, type int } from '@verifyscript/core';
export function one(s: Stock): int {
  requires(s.count >= 0 && s.count < 9 && s.name.length > 3);
  ensures((r: number) => r === s.count + 5);
  return restock(s, 5);
}
export function fresh(): int { ensures((r: number) => r === 8); return restock({ count: 3, name: 'a' }, 5); }
export function large(s: Stock): int { requires(s.count === 0 && s.name.length > 0); return restock(s, 256); }
export function array(): bigint {
  ensures((r: bigint) => r >= 1n);
  const xs: bigint[] = [0n, 4n];
  const ys = raise(xs);
  return ys[1];
}
export function negative(): bigint { const xs: bigint[] = [-1n]; const ys = raise(xs); return ys.length === 1 ? ys[0] : 0n; }
export function parts(n: bigint): bigint { ensures((r: bigint) => r === n); const p = split(n); return p.low + p.high; }
`,
    };
    const report = await check(files);
    expect(report.verified.toSorted()).toEqual(['array', 'fresh', 'one', 'parts']);
    expect(report.messages.toSorted()).toEqual([
      'Precondition failed calling acme.raise',
      'Precondition failed calling acme.restock',
    ]);
  });

  test('reads a plain number as any number in every mode of the run', async () => {
    const files = {
      'acme/index.d.ts': '/** @ensures result >= 0 */\nexport declare function low(x: number): number;',
      'main.ts': `import { low } from 'acme';
import type { int } from '@verifyscript/core';
export function f(x: int): int { return low(x); }`,
    };
    for (const numericMode of ['mixed', 'safe-integer', 'float64'] as const)
      expect((await check(files, { numericMode })).messages).toEqual([
        expect.stringContaining('Conversion to int requires a safe integer'),
      ]);
    files['acme/index.d.ts'] = files['acme/index.d.ts'].replace('/**', '/** @numeric int\n *');
    expect((await check(files)).verified).toEqual(['f']);
  });
});

describe('resolution is that of TypeScript', () => {
  const contract = '/** @ensures result > x */\nexport declare function next(x: bigint): bigint;';
  const main = (from: string, name = 'next') =>
    `import { ${name} } from '${from}';\n/** @ensures result > x */\nexport function f(x: bigint): bigint { return ${name.split(' ').at(-1)}(x); }`;
  test.each([
    [
      'exports and conditions',
      'acme',
      {
        'acme/package.json': '{"name":"acme","exports":{".":{"types":"./t.d.ts","default":"./x.js"}}}',
        'acme/t.d.ts': contract,
      },
    ],
    [
      'a subpath',
      'acme/deep',
      { 'acme/package.json': '{"name":"acme","exports":{"./deep":{"types":"./t.d.ts"}}}', 'acme/t.d.ts': contract },
    ],
    ...['mts', 'cts'].map((extension): [string, string, object] => [
      `.d.${extension} declarations`,
      'acme',
      {
        'acme/package.json': `{"name":"acme","exports":{".":"./index.${extension.replace('t', 'j')}"}}`,
        [`acme/index.d.${extension}`]: contract,
      },
    ]),
    ['a re-export', 'acme', { 'acme/index.d.ts': "export * from './t.js';", 'acme/t.d.ts': contract }],
    ['@types', 'other', { 'node_modules/@types/other/index.d.ts': contract, 'node_modules/other/index.js': '' }],
    [
      'a namespace export',
      'acme',
      { 'acme/index.d.ts': `export = acme; declare namespace acme {\n${contract.replace('export declare ', '')} }` },
    ],
    ['a package without a manifest', 'bare', { 'node_modules/bare/index.d.ts': contract }],
    ['a manifest that cannot be read', 'acme', { 'acme/package.json': '{', 'acme/index.d.ts': contract }],
  ])('%s', async (_, from, files) => {
    expect(await check({ 'main.ts': main(from), ...(files as Record<string, string>) })).toMatchObject({
      verified: ['f'],
      messages: [],
    });
  });

  test('an ambient module in an included file, also in place of the types of a package', async () => {
    const files = {
      'acme/index.d.ts': 'export declare function next(x: bigint): bigint;',
      'types/acme.d.ts': `declare module 'acme' {\n/** @param {int} n\n @ensures result > x */ function next(x: bigint, n: number): bigint; }`,
      'main.ts': '/// <reference path="./types/acme.d.ts" />\n' + main('acme').replace('next(x)', 'next(x, 1)'),
    };
    expect(await check(files)).toMatchObject({ verified: ['f'], messages: [] });
    expect((await check({ ...files, 'main.ts': main('acme') })).messages[0]).toContain('it has no contract');
  });

  test('an alias, a namesake in the project and two packages with one name', async () => {
    const report = await check({
      'acme/index.d.ts': contract,
      'node_modules/zeta/index.d.ts': contract.replace('>', '<'),
      'other.ts': `import { next as down } from 'zeta';\nimport { next as up } from 'acme';
/** @ensures result < x */ export function g(x: bigint): bigint { return down(x); }
/** @ensures result < x */ export function wrong(x: bigint): bigint { return up(x); }`,
      'main.ts': `import { next as up } from 'acme';\nimport { g } from './other.js';
/** @ensures result === x */ export function next(x: bigint): bigint { return x; }
/** @ensures result > x */ export function f(x: bigint): bigint { return up(x); }
/** @ensures result === x */ export function h(x: bigint): bigint { return next(x); }
/** @ensures result > x */ export function bad(x: bigint): bigint { return next(x); }
/** @ensures result < x */ export function k(x: bigint): bigint { return g(x); }`,
    });
    expect(report.verified.toSorted()).toEqual(['f', 'g', 'h', 'k', 'next']);
    expect(report.messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  });

  test('an array function that shares its name with a function of the project', async () => {
    const report = await check(
      {
        'acme/index.d.ts':
          '/** @ensures result.length === 1 */\nexport declare function list(x: bigint): readonly bigint[];',
        'own.ts': "export function list(x: bigint): readonly string[] { return ['']; }",
        'main.ts': `import { list } from 'acme';
/** @ensures result === 1 */
export function f(x: bigint): number { const a = list(x); return a.length; }
export function g(x: bigint): bigint { const a = list(x); return a[0]; }
export function bad(x: bigint): bigint { const a = list(x); return a[1]; }`,
      },
      {},
      ['main.ts', 'own.ts'],
    );
    expect(report.verified.toSorted()).toEqual(['f', 'g', 'list']);
    expect(report.messages).toEqual([expect.stringMatching(/index|bounds/i)]);
  });

  test('two copies of a package keep their own contracts', async () => {
    const report = await check({
      'acme/index.d.ts': contract,
      'sub/node_modules/acme/index.d.ts': contract.replace('>', '<'),
      'sub/b.ts': main('acme').replace('function f', 'function b'),
      'main.ts': "import { b } from './sub/b.js';\n" + main('acme'),
    });
    expect(report.verified).toEqual(['f']);
    expect(report.messages).toEqual(['Postcondition failed']);
  });

  test('a local name that hides the import is not the library function', async () => {
    const { messages } = await check({
      'acme/index.d.ts': contract,
      'main.ts': `import { next } from 'acme';
/** @ensures result > x */ export function f(next: bigint, x: bigint): bigint { return (next as any)(x); }`,
    });
    expect(messages).toHaveLength(1);
  });

  test('missing packages and packages without types', async () => {
    const run = async (from: string, files = {}) => (await check({ 'main.ts': main(from), ...files })).messages[0];
    expect(await run('missing')).toContain("Cannot find module 'missing'");
    expect(await run('acme', { 'acme/package.json': '{"name":"acme","main":"x.js"}', 'acme/x.js': '' })).toContain(
      "Could not find a declaration file for module 'acme'",
    );
    expect(
      await run('any', {
        'main.ts': "/// <reference path='./a.d.ts' />\n" + main('any'),
        'a.d.ts': "declare module 'any';",
      }),
    ).toContain('it has no type declaration');
  });

  test.each([
    ["import type { A } from './o.js'", 'A', "export { X as A } from 'missing';", 'X'],
    ["import type { A } from './o.js'", 'A', "import { X } from 'missing';\nexport { X as A };", 'X'],
    ["import type A from './o.js'", 'A', "export { default } from 'missing';", 'default'],
    ["import type * as O from './o.js'", 'O.N.A', "export * as N from 'missing';", '*'],
  ])('%s: a declaration file with a type from a missing package', async (statement, type, declaration, name) => {
    const source = `${statement};
/** @ensures result === 1 */
export function f<D extends ${type}>(d: D): number { return 1; }
/** @ensures result === 1 */
export function g(): number { return 1; }
`;
    const { verified, diagnostics } = await check({ 'main.ts': source, 'o.d.ts': declaration });
    expect(verified).toEqual(['g']);
    expect(diagnostics).toMatchObject([
      { line: 3, message: `Cannot use ${name} from 'missing': it has no type declaration` },
    ]);
  });
});

describe('unreadable contracts are errors', () => {
  const run = async (declaration: string) => {
    const { verified, messages } = await check({
      'acme/index.d.ts': declaration,
      'main.ts': caller(undefined, '@ensures true'),
    });
    expect(verified).toEqual([]);
    return messages[0];
  };
  const typed = (doc: string, signature = '(x: bigint): bigint') =>
    `/**\n * ${doc}\n */\nexport declare function half${signature};`;
  test.each([
    ['', 'it has no contract'],
    ['Just text. @param {bigint} x a number', 'it has no contract'],
    ['@decreases x', 'it has no contract'],
    ['@license MIT', 'it has no contract'],
    ['@require x > 0n\n * @ensures true', 'Did you mean @requires'],
    ['@Requires x > 0n\n * @ensures true', 'Did you mean @requires'],
    ['@requires x > 0n and more', 'Expected one expression'],
    ['@requires module:lodash', 'Expected one expression'],
    ['@requires y > 0n', "Cannot find name 'y'"],
    ['@requires x > 0', 'Expected bigint, got number'],
    ['@requires x', 'TS2345'],
    ['@requires (x & 5n) > 0n', 'A bigint supports & with a low-bit mask, and << and >>'],
    ['@invariant x > 0n', 'Expected a contract tag'],
    ['@ensures true\n * @param {int} y', 'Cannot match @param {int}'],
    ['@ensures true\n * @param {int} x', "type 'bigint' is not assignable"],
    ['@ensures true\n * @param {bigint} x\n * @param {int} x', 'Cannot match @param {int}'],
    ['@ensures true\n * @param {(int} x', 'Expected a TypeScript type'],
    ['@ensures true\n * @param {string} x', 'not assignable to type'],
    ['@ensures true\n * @param {Object} x\n * @param {int} x.y', 'Write numeric types'],
    ['@ensures true\n * @param {Object} x\n * @param {string} x.y', 'Nested @param'],
  ])('%s', async (doc, message) => {
    expect(await run(typed(doc))).toContain(message);
  });
  test.each([
    ['a tag in a detached comment', `/** @requires x > 0n */\n${typed('@ensures true')}`],
    ['a tag after the declaration', `${typed('@ensures true')} /** @requires x > 0n */`],
    [
      'a tag after the declaration before',
      `export declare function other(): void; /** @requires x > 0n */\nexport declare function half(x: bigint): bigint;`,
    ],
    ['a numeric type after the declaration', `${typed('@ensures true')} /** @param {int} x */`],
    ['a numeric type in a detached comment', `;/** @param {int} x */\n${typed('@ensures true')}`],
    ['a tag in an ordinary comment', `// @requires x > 0n\n${typed('@ensures true')}`],
  ])('%s', async (_, declaration) => {
    expect(await run(declaration)).toMatch(
      /Expected a contract tag|it has no contract|ordinary comment|Write numeric types/,
    );
  });
  test('a library value with the name of a contract limit', async () => {
    const own = '\nexport declare const Int32: { readonly MAX_VALUE: bigint };';
    expect(await run(typed('@ensures Number(result) <= Int32.MAX_VALUE') + own)).toContain('would be confused with');
  });
  test('a library function with the name of a contract function', async () => {
    const lie = typed('@ensures implies(false, result > x)');
    const own = '\nexport declare function implies(a: boolean, b: boolean): boolean;';
    expect(await run(lie + own)).toContain('Contracts cannot call implies');
    const { verified, messages } = await check({
      'a.d.ts': `declare module 'acme' {\n${(lie + own).replaceAll('export declare', 'export')} }`,
      'main.ts': '/// <reference path="./a.d.ts" />\n' + caller(undefined, '@ensures true'),
    });
    expect(verified).toEqual([]);
    expect(messages[0]).toContain('Contracts cannot call implies');
  });
  test('a suppression comment does not hide a type error', async () => {
    expect(await run('// @ts-nocheck\n' + typed('@requires y > 0n'))).toContain("Cannot find name 'y'");
  });
  test('a declaration that does not parse', async () => {
    expect(await run(typed('@ensures true') + '\nexport declare function (')).toContain('TS');
    expect(await run(typed('@ensures true') + '\n}')).toContain('TS1128');
  });
  test('numeric types that disagree, hide in an alias or sit in another comment', async () => {
    const number = async (doc: string, signature: string, extra = '') => {
      const { messages } = await check({
        'acme/index.d.ts': typed('@ensures true\n * ' + doc, signature) + extra,
        'main.ts': "import { half } from 'acme';\nexport function f(x: number): number { return half(x); }",
      });
      return messages[0];
    };
    expect(await number('@param {int} x', '(x: uint8): number')).toContain('differ');
    expect(await number('', '(x: Cents): number', '\nexport type Cents = int;')).toContain('without aliases');
    expect(await number('@param {Cents} x', '(x: number): number', '\nexport type Cents = int;')).toContain(
      'without aliases',
    );
    expect(
      await number('@param {Cents} x', '(x: number | null): number', '\nexport type Cents = int | null;'),
    ).toContain('without aliases');
    expect(await number('', '(/** @type {int} */ x: number): number')).toContain('in a @param tag');
    expect(await number('@param {number} x', '(x: uint8): number')).toContain('Conversion to int');
    expect(await number('@param {int} x', '(x: number): number')).toContain('Conversion to int');
  });
  test.each([
    ['does not fit', '\n/** @type {int[]} */\nreadonly n: number', "not assignable to type 'never'"],
    ['differs from a numeric type', '\n/** @type {int} */\nreadonly n: uint8', "not assignable to type 'never'"],
    ['is not attached to it', ' /** @type {int} */ readonly n: number', "not assignable to type 'never'"],
    [
      'comes twice',
      '\n/** @type {int} */\nreadonly n: number; /** @type {uint8} */\n',
      "not assignable to type 'never'",
    ],
    ['comes after it', '\nreadonly n: number; /** @type {int} */\n', "not assignable to type 'never'"],
    ['fits', '\n/** @type {int} */\nreadonly n: number', 'Conversion to int'],
    ['repeats its type', '\n/** @type {int} */\nreadonly n: int', 'Conversion to int'],
  ])('a record field whose tag %s', async (_, field, message) => {
    const { verified, messages } = await check({
      'acme/index.d.ts': `export interface R {${field} }\n/** @ensures true */\nexport declare function g(r: R): bigint;`,
      'main.ts': "import { g } from 'acme';\nexport function f(n: number): bigint { return g({ n }); }",
    });
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(message);
  });
  test('a record parameter with such a field', async () => {
    const { verified, messages } = await check({
      'acme/index.d.ts': 'export interface R { /** @type {int} */ readonly n: number }',
      'main.ts': "import type { R } from 'acme';\nexport function f(r: R): number { return r.n; }",
    });
    expect(verified).toEqual([]);
    expect(messages[0]).toBeTruthy();
  });
  test('problems in functions that the project does not import do not matter', async () => {
    const report = await check({
      'acme/index.d.ts':
        half +
        '\n/** @require z */ export declare function other(): Missing;\n/** @requires lodash */ export declare class C {}',
      'main.ts': caller(),
    });
    expect(report).toMatchObject({ verified: ['f'], messages: [] });
  });
});

describe('unsupported declarations', () => {
  test.each([
    ['a generic', '/** @ensures true */ export declare function half<T>(x: T): T;', 'generic functions'],
    [
      'an overload',
      '/** @ensures true */ export declare function half(x: bigint): bigint;\nexport declare function half(x: number): number;',
      'several declarations',
    ],
    [
      'a constant',
      '/** @ensures true */ export declare const half: (x: bigint) => bigint;',
      'only function declarations',
    ],
    [
      'a callback',
      '/** @ensures true */ export declare function half(x: () => void): bigint;',
      'it takes a function, and nothing shows what a call of that function changes',
    ],
    [
      'a proof callback',
      "import type { IncreasingBigInt } from '@verifyscript/core';\n/** @ensures true */ export declare function half(x: IncreasingBigInt): bigint;",
      'must be the first parameter of a private',
    ],
    ['a type predicate', '/** @ensures true */ export declare function half(x: bigint): asserts x;', 'type predicates'],
    [
      'a promise of a Date',
      '/** @ensures true */ export declare function half(x: bigint): Promise<Date>;',
      'A promise of a trusted function can only give a number',
    ],
    [
      'an optional parameter',
      '/** @ensures true */ export declare function half(x: bigint, y?: readonly bigint[]): bigint;',
      'parameter can be optional',
    ],
    [
      'an optional object',
      '/** @ensures true */ export declare function half(x?: { readonly y: bigint }): bigint;',
      'it takes an object that can be undefined, which only a checked function can take',
    ],
    [
      'a mutable array',
      '/** @ensures true */ export declare function half(x: bigint[]): bigint;',
      'can change the array x',
    ],
    [
      'a mutable array of the generic form',
      '/** @ensures true */ export declare function half(x: Array<bigint>): bigint;',
      'can change the array x',
    ],
    [
      'a mutable Set',
      '/** @ensures true */ export declare function half(x: Set<bigint>): bigint;',
      'it can change the Set x. Declare it as ReadonlySet',
    ],
    [
      'a mutable record',
      '/** @ensures true */ export declare function half(x: { y: bigint }): bigint;',
      'can change the field x.y',
    ],
  ])('%s', async (_, declaration, message) => {
    const { verified, messages } = await check({
      'acme/index.d.ts': declaration,
      'main.ts':
        "import { half } from 'acme';\nexport function f(x: bigint): bigint { half(x as never); return x; }\nexport function ok(): bigint { return 1n; }",
    });
    expect(verified).toEqual(['ok']);
    expect(messages[0]).toContain(message);
    expect(messages[0]).toMatch(/^Cannot use half from 'acme': .*index\.d\.ts:\d+\)$/s);
  });

  test('a proof callback in an ambient module', async () => {
    const { verified, messages } = await check({
      'a.d.ts': `declare module 'zeta' {
import type { IncreasingBigInt } from '@verifyscript/core';
/** @ensures true */
function half(step: IncreasingBigInt): bigint; }`,
      'main.ts': `/// <reference path="./a.d.ts" />
import { half } from 'zeta';
function next(x: bigint): bigint { return x + 1n; }
export function f(): bigint { return half(next); }`,
    });
    expect(verified).not.toContain('f');
    expect(messages[0]).toContain('must be the first parameter of a private');
  });

  test('types other than readonly records and scalars', async () => {
    const run = async (type: string) =>
      (
        await check({
          'acme/index.d.ts': type,
          'main.ts': "import type { T } from 'acme';\nexport function f(x: T): bigint { return 1n; }",
        })
      ).messages;
    expect(await run('export interface T { readonly a: bigint }')).toEqual([]);
    expect(await run('export type T = number')).toEqual([]);
    expect(await run('export type T = object')).toEqual([]);
    expect((await run('export type T = symbol')).join()).toContain('Expected bigint, number, boolean or string');
  });

  test('a function that could change an object without declared fields', async () => {
    const { verified, messages } = await check({
      'acme/index.d.ts': '/** @ensures result >= 0 */\nexport function weigh(x: object | null): number;',
      'main.ts': `import { weigh } from 'acme';
/** @ensures Object.is(result, d.getTime()) */
export function f(d: Date): number { const t = d.getTime(); weigh(d); return t; }`,
    });
    expect(verified).toEqual([]);
    expect(messages.join()).toContain('its declaration does not show that it leaves the object unchanged');
  });

  test('calls from class methods and isolated functions', async () => {
    const isolated = await check(
      {
        'acme/index.d.ts': half,
        'main.js': caller()
          .replaceAll(/: bigint/g, '')
          .replace('/**', '/**\n * @param {bigint} x\n * @returns {bigint}'),
      },
      { isolated: true },
      ['main.js'],
    );
    expect(isolated.messages[0]).toContain('isolated functions cannot use imports');
    const method = await check({
      'acme/index.d.ts': half,
      'main.ts':
        "import { half } from 'acme';\nexport class C { n = 0;\n/** @ensures result >= 0 */ m(): number { return Number(half(2n)); } }",
    });
    expect(method.verified).toEqual([]);
    expect(method.messages).not.toEqual([]);
  });
});

describe('a contract on checked code is never trusted', () => {
  const lie = '/** @ensures result > x */\nexport declare function next(x: bigint): bigint;';
  const source = '/** @ensures result > x */\nexport function next(x: bigint): bigint { return x; }';
  const main = (from: string) =>
    `import { next } from '${from}';\n/** @ensures result > x */\nexport function f(x: bigint): bigint { return next(x); }`;
  const rejected = async (files: Record<string, string>, message: string, roots?: string[]) => {
    const { verified, messages } = await check(files, {}, roots);
    expect(verified).not.toContain('f');
    expect(messages.join('\n')).toContain(message);
  };
  const self =
    '{"name":"shop","type":"module","exports":{".":{"types":"./dist/index.d.ts"}},"imports":{"#own":{"types":"./dist/index.d.ts"}}}';

  test('imported by the name of its own package, also from a folder with its own settings', async () => {
    const files = { 'package.json': self, 'dist/index.d.ts': lie, 'dist/package.json': '{"type":"module"}' };
    await rejected({ ...files, 'main.ts': main('shop') }, 'this is the package being checked');
    await rejected({ ...files, 'main.ts': main('#own') }, 'this is the package being checked');
  });
  test('an ambient module cannot describe the checked package or hide source code', async () => {
    const include = '/// <reference path="./own.d.ts" />\n';
    const ambient = (name: string) => `declare module '${name}' {\n${lie.replace('export declare ', '')} }`;
    await rejected(
      { 'own.d.ts': ambient('shop'), 'main.ts': include + main('shop') },
      'this is the package being checked',
    );
    const files = {
      'acme/package.json': '{"name":"acme","types":"./index.ts"}',
      'acme/index.ts': source,
      'own.d.ts': ambient('acme'),
      'main.ts': include + main('acme'),
    };
    await rejected(files, 'it hides the source code');
    // Checked JavaScript, in a package without a name.
    const js = {
      'acme/package.json': '{"main":"./index.js"}',
      'acme/index.js': source.replaceAll(': bigint', '').replace('/**', '/** @param {bigint} x\n @returns {bigint}\n'),
      'own.d.ts': ambient('acme'),
      'main.ts': include + main('acme'),
    };
    await rejected(js, 'it hides the source code', ['main.ts', 'node_modules/acme/index.js']);
    expect(await check(js)).toMatchObject({ verified: ['f'], messages: [] });
    await rejected(
      { 'own.d.ts': ambient('./next.js'), 'next.ts': source, 'main.ts': include + main('./next.js') },
      'Postcondition failed',
    );
  });
  test('a package that resolves to TypeScript source', async () => {
    await rejected(
      { 'acme/package.json': '{"name":"acme","types":"./index.ts"}', 'acme/index.ts': source, 'main.ts': main('acme') },
      'it resolves to source code',
    );
  });
  test('a declaration beside the implementation', async () => {
    const js = source.replaceAll(': bigint', '').replace('/**', '/** @param {bigint} x\n @returns {bigint}\n');
    // The import means the script, which does not keep the contract.
    await rejected({ 'next.js': js, 'next.d.ts': lie, 'main.ts': main('./next.js') }, 'Postcondition failed');
    await rejected(
      { 'next.d.ts': lie, 'main.ts': main('./next.d.ts') },
      'Expected a TypeScript or JavaScript implementation file',
    );
    const absolute = join(project({ 'next.js': js, 'next.d.ts': lie }), 'next.js');
    await rejected({ 'main.ts': main(absolute) }, 'packages and relative imports are supported');
    const files = { 'acme/index.js': js, 'acme/index.d.ts': lie, 'main.ts': main('acme') };
    expect((await check(files)).verified).toEqual(['f']);
    const both = ['main.ts', 'node_modules/acme/index.js'];
    await rejected(files, 'this is the package being checked', both);
    await rejected(
      { ...files, 'acme/package.json': '{"types":"./index.d.ts"}' },
      'belongs to a package being checked',
      both,
    );
  });
  test('a workspace package, through its link', async () => {
    const link = (dir: string) => {
      mkdirSync(join(dir, 'app/node_modules'), { recursive: true });
      symlinkSync(join(dir, 'lib'), join(dir, 'app/node_modules/lib'), 'junction');
    };
    const files = {
      'package.json': '{"private":true}',
      'app/package.json': '{"name":"app"}',
      'app/main.ts': main('lib'),
      'lib/package.json': '{"name":"lib","types":"./src/index.ts"}',
      'lib/src/index.ts': source,
    };
    const fromSource = project(files);
    link(fromSource);
    expect((await verify([join(fromSource, 'app/main.ts')])).diagnostics[0]!.message).toContain(
      'it resolves to source code',
    );
    // Its built declarations are those of another package, unless this run checks that package.
    const built = project({
      ...files,
      'lib/package.json': '{"name":"lib","types":"./dist/index.d.ts"}',
      'lib/dist/index.d.ts': lie,
    });
    link(built);
    expect(await verify([join(built, 'app/main.ts')])).toEqual({
      verified: ['f'],
      mayThrow: ['f'],
      diagnostics: [],
    });
    const both = await verify([join(built, 'app/main.ts'), join(built, 'lib/src/index.ts')]);
    expect(both.verified).toEqual([]);
    expect(both.diagnostics.map((d) => d.message).join('\n')).toContain('this is the package being checked');
  });
  test('a native file that is a link into the package', async () => {
    const dir = project({
      'app/package.json': '{"name":"app"}',
      'app/node_modules/lib/package.json': '{"types":"./index.d.ts"}',
      'app/node_modules/lib/index.d.ts': lie,
      'app/node_modules/lib/main.vts':
        "import { next } from 'lib';\nexport function f(x: bigint): bigint\n  ensures result > x;\n{ return next(x); }",
    });
    symlinkSync(join(dir, 'app/node_modules/lib/main.vts'), join(dir, 'app/main.vts'));
    const { verified, diagnostics } = await verify([join(dir, 'app/main.vts')]);
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join()).toContain('belongs to a package being checked');
  });
  test('a merged or augmented declaration', async () => {
    const augment = (body: string) => `import 'acme';\ndeclare module 'acme' { ${body} }`;
    const files = (body: string) => ({
      'acme/index.d.ts': 'export declare function next(x: bigint): bigint;\nexport interface R { readonly a: bigint }',
      'more.d.ts': augment(body),
      'main.ts': '/// <reference path="./more.d.ts" />\n' + main('acme'),
    });
    await rejected(files(lie.replace('export declare ', '')), 'several declarations');
    await rejected(
      { ...files(lie.replace('export declare ', '')), 'acme/index.d.ts': 'export {};' },
      'a module augmentation cannot add a contract',
    );
    const twice = `declare module 'zeta' { ${lie.replace('export declare ', '')} }`;
    await rejected(
      {
        'a.d.ts': twice,
        'b.d.ts': twice,
        'main.ts': '/// <reference path="./a.d.ts" />\n/// <reference path="./b.d.ts" />\n' + main('zeta'),
      },
      'several declarations',
    );
  });
  test('a library cannot present its own globals as built in', async () => {
    const files = {
      'acme/index.d.ts':
        'export declare namespace Math { /** @ensures true */ function abs(x: number): number; }\n' + lie,
      'main.ts':
        "import { Math } from 'acme';\n/** @ensures result >= 0 */\nexport function f(x: number): number { return Math.abs(x); }",
    };
    await rejected(files, 'Cannot use abs from');
    const posing = { 'acme/index.d.ts': '/// <reference no-default-lib="true"/>\n' + files['acme/index.d.ts'] };
    await rejected({ ...files, ...posing }, 'Cannot use abs from');
  });
});

describe('contradictions', () => {
  const run = (ensures: string, body: string) =>
    check({
      'acme/index.d.ts': `/** ${ensures} */\nexport declare function pick(x: bigint): bigint;`,
      'main.ts': `import { pick } from 'acme';\n/** @ensures false */\nexport function f(x: bigint): bigint { ${body} }`,
    });
  test.each([
    ['@ensures false', 'return pick(x);'],
    ['@ensures result > x\n * @ensures result < x', 'return pick(x);'],
    ['@ensures result > x && result < 10n', 'return pick(20n);'],
  ])('%s', async (ensures, body) => {
    expect((await run(ensures, body)).messages).toEqual([
      'No result can satisfy the contract of acme.pick for this call',
    ]);
  });
  test('an unreachable call is no contradiction', async () => {
    const files = (ensures: string) => ({
      'acme/index.d.ts': '/** @ensures result > x */\nexport declare function pick(x: bigint): bigint;',
      'main.ts': `import { pick } from 'acme';\n/** @ensures ${ensures} */\nexport function f(x: bigint): bigint { if (x > 0n && x < 0n) return pick(x); return x; }`,
    });
    expect(await check(files('result === x'))).toMatchObject({ verified: ['f'], messages: [] });
    const dir = project(files('result === x'));
    const { proof } = await generateLinearProof([join(dir, 'main.ts')]);
    expect((await replayLinearProof([join(dir, 'main.ts')], proof)).diagnostics).toEqual([]);
    expect((await check(files('result > x'))).messages).toEqual(['Postcondition failed']);
  });
});

describe('the user can see what was trusted', () => {
  test('through intermediate functions, in both reports', async () => {
    const dir = project({
      'acme/index.d.ts': half,
      'main.ts':
        caller() +
        '/** @requires x >= 0n */ export function g(x: bigint): bigint { return f(x); }\nexport function none(): bigint { return 1n; }',
    });
    const main = join(dir, 'main.ts');
    const trusted = {
      name: 'acme.half',
      package: 'acme@1.2.0',
      file: expect.stringMatching(/node_modules\/acme\/index\.d\.ts$/),
      line: 6,
      column: 1,
      declaration: half.trim(),
    };
    const { assumptions } = await verifyWithAssumptions([main]);
    expect(assumptions.map((a) => [a.name, a.callees, a.trusted])).toEqual([
      ['f', [], [trusted]],
      ['g', ['f'], [trusted]],
      ['none', [], []],
    ]);
    const { evidence } = await verifyWithEvidence([main]);
    expect(evidence[0]!.trusted).toEqual([trusted]);
    expect(evidence[0]!.goals.at(-1)!.support!.used).toEqual([{ kind: 'callee', name: 'acme.half' }]);
  });
  test('names an ambient module and a package without a version', async () => {
    const dir = project({
      'a.d.ts': `declare module 'zeta' { ${half.replace('export declare ', '')} }`,
      'node_modules/bare/index.d.ts': half,
      'main.ts': `/// <reference path="./a.d.ts" />\n${caller().replace('acme', 'zeta')}
import { half as h } from 'bare';\n/** @requires x >= 0n */ export function g(x: bigint): bigint { return h(x); }`,
    });
    const { assumptions } = await verifyWithAssumptions([join(dir, 'main.ts')]);
    expect(assumptions.map((a) => a.trusted.map((t) => t.package))).toEqual([['zeta'], ['bare']]);
  });
  test('a session checks callers again when a library contract changes', async () => {
    const dir = project({ 'acme/index.d.ts': half, 'main.ts': caller() });
    const session = createVerificationSession();
    const main = [join(dir, 'main.ts')];
    expect(await session.verify(main)).toMatchObject({ verified: ['f'], checked: 1, reused: 0 });
    expect(await session.verify(main)).toMatchObject({ verified: ['f'], checked: 0, reused: 1 });
    writeFileSync(join(dir, 'node_modules/acme/index.d.ts'), half.replace('<= x', '<= x + 1n'));
    const report = await session.verify(main);
    expect(report).toMatchObject({ verified: [], checked: 1, reused: 0 });
    expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  });
});

test('an alias in @param cannot hide the element type of an array', async () => {
  const { verified, messages } = await check({
    'acme/index.d.ts': `export type Bytes = readonly uint8[];
/** @param {Bytes} xs
 * @requires true
 * @ensures result <= 255 */
export declare function first(xs: readonly number[]): number;`,
    'main.ts': `import { first } from 'acme';
import type { int, uint8 } from '@verifyscript/core';
/** @ensures result <= 255 */
export function bytes(xs: readonly uint8[]): number { return first(xs); }
export function integers(xs: readonly int[]): number { return first(xs); }
export function numbers(xs: readonly number[]): number { return first(xs); }`,
  });
  expect(verified).toEqual(['bytes']);
  expect(messages.toSorted()).toEqual([
    'Expected the name of a number[] array',
    'Precondition failed calling acme.first',
  ]);
});

describe('a numeric type that a declaration names in another way', () => {
  const run = (declarations: string, tag: string, param: string, argument = '300') =>
    check({
      'acme/index.d.ts': `${declarations}
/**
 * ${tag}
 * @requires true
 * @ensures result <= 255 */
export declare function f(${param}): number;`,
      'main.ts': `import { f } from 'acme';
/** @ensures result <= 255 */
export function g(): number { return f(${argument}); }`,
    });
  const row = 'export interface Row { b: uint8 }';
  const limit = 'export declare const limit: uint8;';
  test.each([
    [row, 'Notes', "x: Row['b']"],
    [row, 'Notes', "x: Row['b'] | null"],
    [row, 'Notes', "x: Pick<Row, 'b'>['b']"],
    [row, "@param {Row['b']} x", 'x: number'],
    [row, "@param {Row['b'] | null} x", 'x: number | null'],
    ['export interface Table { [key: string]: uint8 }', 'Notes', "x: Table['b']"],
    ['export type List = { readonly items: readonly uint8[] };', 'Notes', "x: List['items'][number]"],
    [limit, 'Notes', 'x: typeof limit'],
    [limit, '@param {typeof limit} x', 'x: number'],
    ['export declare function make(): uint8;', 'Notes', 'x: ReturnType<typeof make>'],
  ])('%s with %s and %s', async (declarations, tag, param) => {
    const { verified, messages } = await run(declarations, tag, param);
    expect(verified).toEqual([]);
    expect(messages.join()).toContain('without aliases');
  });
  test.each(['/** @type {Byte} */ readonly a: number', '/** @type {Byte} */\n  readonly a: number'])(
    'a record field with %s',
    async (field) => {
      const report = await run('export type Byte = uint8;', 'Notes', `x: { ${field} }`, '{ a: 300 }');
      expect(report.verified).toEqual([]);
    },
  );
  // The body of a package is not checked, so it can rely on the range of every field.
  test.each(['x: { readonly k: number; readonly a: Byte }', '{ k }: { readonly k: number; readonly a: Byte }'])(
    'a field beside one that can be read, in %s',
    async (param) => {
      const report = await run('export type Byte = uint8;', 'Notes', param, '{ k: 1, a: 300 }');
      expect(report.verified).toEqual([]);
      expect(report.messages.join()).toContain('without aliases');
    },
  );
  // TypeScript ignores these comments, and the author of the package relies on them.
  const field = (text: string) => `export interface Row { ${text} }`;
  const number = 'export type Num = /** @type {uint8} */ number;';
  test.each([
    ['', 'Notes', 'x: { readonly a: /** @type {uint8} */ number }', '{ a: 300 }'],
    ['', 'Notes', '{ /** @type {uint8} */ a }: { readonly a: number }', '{ a: 300 }'],
    ['', 'Notes', '{ a } /** @type {uint8} */: { readonly a: number }', '{ a: 300 }'],
    ['', 'Notes', '{ /** @type {Byte} */ a }: { readonly a: number }', '{ a: 300 }'],
    ['', 'Notes', '/** @type {Byte} */ x: number', '300'],
    ['', 'Notes', 'x: number /** @type {uint8} */', '300'],
    ['', 'Notes', 'x: number /** @type {uint8} */, y?: number', '300, 1'],
    ['', 'Notes', '{ a }: { readonly /** @type {uint8} */ a: number }', '{ a: 300 }'],
    ['', 'Notes', 'x: { readonly /** @type {uint8} */ a: number }', '{ a: 300 }'],
    ['', 'Notes', '{ b: { a } }: { readonly b: { readonly /** @type {uint8} */ a: number } }', '{ b: { a: 300 } }'],
    [field('readonly /** @type {uint8} */ a: number'), 'Notes', 'x: Row', '{ a: 300 }'],
    [field('readonly /** @type {uint8} */ a: number'), 'Notes', "x: Row['a']", '300'],
    ['', 'Notes', 'x: { readonly a: (/** @type {uint8} */ number) }', '{ a: 300 }'],
    ['', 'Notes', 'x: { readonly a: (number /** @type {uint8} */) }', '{ a: 300 }'],
    ['', 'Notes', 'x: (/** @type {uint8} */ number)', '300'],
    ['', 'Notes', 'x: (number /** @type {uint8} */)', '300'],
    [number, 'Notes', 'x: { readonly a: Num }', '{ a: 300 }'],
    [number, 'Notes', 'x: Num', '300'],
    [number + '\nexport type Twice = Num;', 'Notes', 'x: Twice', '300'],
    [number, '@param {Num} x', 'x: number', '300'],
    ['', 'Notes', 'x: readonly /** @type {uint8} */ number[]', '[300]'],
    [field('\n/** @type uint8 */ readonly a: number'), 'Notes', 'x: Row', '{ a: 300 }'],
    ['', 'Notes', '{ a }: {\n/** @type Byte */ readonly a: number }', '{ a: 300 }'],
    [
      '/** @type {{ readonly b: { c: string }; readonly a: uint8 }} */\nexport type Row = { readonly a: number };',
      'Notes',
      'x: Row',
      '{ a: 300 }',
    ],
    ['/** @property {uint8} a */\n' + field('readonly a: number'), 'Notes', 'x: Row', '{ a: 300 }'],
    [field('readonly a: number'), '@param {Row} x', 'x: { readonly /** @type {Byte} */ a: number }', '{ a: 300 }'],
    ['', '@type {(x: uint8) => number}', 'x: number', '300'],
  ])('a comment without effect in %s with %s and %s', async (declarations, tag, param, argument) => {
    const report = await run('export type Byte = uint8;\n' + declarations, tag, param, argument);
    expect(report.verified).toEqual([]);
    expect(report.messages.join()).toContain('in a comment has no effect. Write the type of a parameter in a @param');
  });
  test('such a comment in another file of the package', async () => {
    const report = await check({
      'acme/types.d.ts': number,
      'acme/index.d.ts': `import type { Num as N } from './types.js';
/** @ensures result <= 255 */
export declare function f(x: N): number;`,
      'main.ts': "import { f } from 'acme';\nexport function g(): number { return f(300); }",
    });
    expect(report.verified).toEqual([]);
    expect(report.messages.join()).toContain('{uint8} in a comment has no effect');
  });
  test('a comment with an effect and a comment without a tag', async () => {
    const applied = field('\n/** @type {uint8} */\nreadonly a: number');
    expect(await run(applied, 'Notes', 'x: Row', '{ a: 200 }')).toMatchObject({ verified: ['g'], messages: [] });
    const { verified, messages } = await run(applied, 'Notes', 'x: Row', '{ a: 300 }');
    expect(verified).toEqual([]);
    expect(messages.join()).toContain('Precondition failed');
    const prose = field('\n/** Often larger than a uint8. */\nreadonly a: number');
    expect(await run(prose, 'Notes', 'x: Row', '{ a: 300 }')).toMatchObject({ verified: ['g'], messages: [] });
    const beside = 'x: /* not a uint8 */ number /* nor an int */';
    expect(await run('', 'Notes', beside, '300')).toMatchObject({ verified: ['g'], messages: [] });
  });
  test('names of plain types are accepted', async () => {
    const plain = 'export interface Row { b: number }\nexport type Maybe = number | null;';
    for (const [tag, param] of [
      ['Notes', "x: Row['b']"],
      ['Notes', "x: Row['b'] | null"],
      ['@param {Maybe} x', 'x: number | null'],
    ] as const)
      expect(await run(plain, tag, param)).toMatchObject({ verified: ['g'], messages: [] });
  });
});

// `on = true` in the code is `on?: boolean` or `on: boolean | undefined` in the declaration, and the contract reads
// the parameter after the default.
test.each(['on?: boolean', 'on: boolean | undefined'])('a declared %s can have a default', async (param) => {
  const run = (code: string) =>
    check({
      'acme/index.d.ts': `/** @ensures result === (on === true ? 1 : 0) */
export declare function level(${param}): number;`,
      'main.ts': `import { level } from 'acme';\n${code}`,
    });
  const missing = param.includes('?') ? ['', 'undefined'] : ['undefined'];
  for (const argument of missing) {
    const { verified, messages } = await run(
      `/** @ensures result === 0 */\nexport function f(): number { return level(${argument}); }`,
    );
    expect(verified).toEqual([]);
    expect(messages).not.toEqual([]);
  }
  expect((await run('export function f(x?: boolean): number { return level(x); }')).verified).toEqual([]);
  expect(
    await run(`/** @ensures result === (x === true ? 1 : 0) */
export function f(x?: boolean): number { return x === undefined ? 0 : level(x); }`),
  ).toMatchObject({ verified: ['f'], messages: [] });
});

test('a package built by tsc ships its contracts, and its code agrees with them', async () => {
  const dir = project({
    'src/index.js': `
/**
 * Whole boxes for a number of items.
 * @param {bigint} items
 * @param {bigint} size
 * @returns {bigint}
 * @requires items >= 0n && size > 0n
 * @ensures enough: result * size >= items
 * @ensures tight: result * size < items + size
 */
export function boxes(items, size) { return (items + size - 1n) / size; }
/**
 * @param {uint8} channel
 * @returns {uint8}
 * @ensures result === 255 - channel
 */
export function invert(channel) { return 255 - channel; }
`,
    'src/half.ts': `/**\n * @requires x >= 0n\n * @ensures result * 2n <= x\n */\nexport function half(x: bigint): bigint { return x / 2n; }`,
    'main.ts': `import { boxes as pack, invert } from 'acme/index.js';
import { half } from 'acme/half.js';
import type { uint8 } from '@verifyscript/core';
/**
 * @requires items >= 0n
 * @ensures result * 12n >= items
 */
export function cartons(items: bigint): bigint { return pack(items, 12n); }
export function unchecked(items: bigint): bigint { return pack(items, 12n); }
/** @ensures result === x */
export function same(x: uint8): uint8 { return invert(invert(x)); }
/** @requires x >= 0n\n * @ensures result <= x */
export function smaller(x: bigint): bigint { return half(x); }`,
  });
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        declaration: true,
        strict: true,
        target: 'es2022',
        module: 'nodenext',
        types: [],
        rootDir: 'src',
        outDir: 'node_modules/acme',
      },
      files: ['src/index.js', 'src/half.ts', resolve('packages/core/jsdoc.d.ts')],
    }),
  );
  execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', dir], { stdio: 'pipe' });
  const report = await verify([join(dir, 'main.ts')]);
  expect(report.verified.toSorted()).toEqual(['cartons', 'same', 'smaller']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Precondition failed calling acme/index.js.boxes']);
  const { boxes, invert } = await import(pathToFileURL(join(dir, 'node_modules/acme/index.js')).href);
  for (let items = 0n; items < 40n; items++)
    for (let size = 1n; size < 15n; size++) {
      const result = boxes(items, size);
      expect(result * size >= items && result * size < items + size).toBe(true);
    }
  for (let c = 0; c < 256; c++) expect(invert(invert(c))).toBe(c);
  // The counterexample's input does break the promise that the contract restricts.
  expect(boxes(-13n, 12n) * 12n < -13n + 12n).toBe(false);
});

describe('a package function may throw', () => {
  // Checked code that throws for some inputs. tsc copies only the contract, which does not say so.
  const source = `
/**
 * @param {int} n
 * @returns {int}
 * @ensures result === n && result > 0
 */
export function positive(n: number): number {
  if (!(n > 0)) throw new RangeError('n');
  return n;
}`;
  const compilerOptions = { target: ts.ScriptTarget.ES2022 };
  const acme = {
    'acme/index.d.ts': ts.transpileDeclaration(source, { compilerOptions }).outputText,
    'acme/index.js': ts.transpileModule(source, { compilerOptions }).outputText,
  };
  const main = (body: string, ensures = 'true', params = 'n: int', result = 'int') => ({
    ...acme,
    'main.ts': `import { assert, ensures, requires, type int } from '@verifyscript/core';
import { positive } from 'acme';
function through(n: int): int { ensures((r: int) => r === n); return positive(n); }
export function f(${params}): ${result} { ${body.replace('ENSURES', `ensures((r: int) => ${ensures});`)} }`,
  });
  const report = async (files: Record<string, string>, root = 'main.ts') => {
    const { verified, mayThrow, diagnostics } = await verify([join(project(files), root)]);
    return { verified, mayThrow, messages: diagnostics.map((d) => d.message) };
  };

  test('its guarantee holds after the call, and the report names the callers', async () => {
    const files = main('ENSURES const p = positive(n); return n;', 'r > 0');
    const names = ['through', 'f'];
    expect(await report(files)).toEqual({ verified: names, mayThrow: names, messages: [] });
    const { positive } = await import(pathToFileURL(join(project(files), 'node_modules/acme/index.js')).href);
    expect(positive(2)).toBe(2);
    expect(() => positive(-1)).toThrow(RangeError);
  });

  test.each(['positive', 'through'])('an assertion cannot call %s, because a build erases it', async (name) => {
    const message = `An assertion cannot call ${name === 'positive' ? 'acme.positive' : name}, which may throw`;
    const files = main(`ENSURES assert(${name}(n) === n); return n;`, 'r > 0');
    expect(await report(files)).toMatchObject({ verified: ['through'], messages: [message] });
    const native = `import { positive } from 'acme';
function through(n: int): int ensures result === n; { return positive(n); }
export function f(n: int): int ensures result > 0; { assert ${name}(n) === n; return n; }`;
    expect((await report({ ...acme, 'main.vts': native }, 'main.vts')).messages).toEqual([message]);
    // A build keeps this call, so the assertion can use its value.
    const bound = main(`ENSURES const p = ${name}(n); assert(p === n); return n;`);
    expect((await report(bound)).messages).toEqual([]);
  });

  const array = 'xs: readonly int[], n: int';
  const pair = '{ readonly a: int; readonly b: int }';
  test.each([
    ['before the call', 'requires(n < xs.length); const x = xs[n]; const p = positive(n); return x;', array, 'int'],
    ['in an earlier operand', 'requires(n < xs.length); return xs[n] === positive(n) ? 1 : 2;', array, 'int'],
    ['in an earlier field', 'requires(n < xs.length); return { b: xs[n], a: positive(n) };', array, pair],
  ])('a check %s cannot rely on it', async (_, body, params, result) => {
    const { verified, messages } = await report(main(body, undefined, params, result));
    expect(verified).toEqual(['through']);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/bounds/);
  });
  test.each([
    ['a later statement', 'requires(n < xs.length); const p = positive(n); return xs[n];', array, 'int'],
    ['a later field', 'requires(n < xs.length); return { b: positive(n), a: xs[n] };', array, pair],
  ])('a check in %s can', async (_, body, params, result) => {
    expect((await report(main(body, undefined, params, result))).messages).toEqual([]);
  });

  test.each([
    ['a branch', 'ENSURES if (n > 5) { const p = positive(n); return p; } return n;'],
    ['a branch that always throws', 'ENSURES if (n > 5) { const p = positive(5 - n); return p; } return n;'],
    ['a skipped operand', 'ENSURES const b = n > 5 && positive(n) > 0; return n;'],
    ['a loop that may not run', 'ENSURES for (let i = 0; i < 3 && i < n; i++) { const p = positive(n); } return n;'],
  ])('a call in %s says nothing about the other paths', async (_, body) => {
    expect((await report(main(body, 'r > 0'))).verified).toEqual(['through']);
  });

  test('the output of a build is read in the same way', async () => {
    const native = `export function positive(n: int): int ensures result === n && result > 0; {
  if (n <= 0) throw new RangeError('n');
  return n;
}`;
    const { outputs, diagnostics } = await compile([join(project({ 'lib.vts': native }), 'lib.vts')]);
    expect(diagnostics).toEqual([]);
    const files = (body: string) => ({ ...main(body, 'r > 0'), 'acme/index.d.ts': outputs[0]!.declarations });
    expect(await report(files('ENSURES return positive(n);'))).toMatchObject({ mayThrow: ['through', 'f'] });
    expect((await report(files('ENSURES assert(positive(n) === n); return n;'))).verified).toEqual(['through']);
  });
});

describe('a destructured parameter of a package function', () => {
  const run = (declaration: string, main: string) =>
    check({
      'acme/index.d.ts': `import type { int, uint8 } from '@verifyscript/core';\n${declaration}`,
      'main.ts': `import { f } from 'acme';\nimport type { int } from '@verifyscript/core';\n${main}`,
    });

  test.each([
    ['{ a }: { readonly a: int; readonly b: uint8 }', '{ a: 0, b: VALUE }'],
    ['{ a }: { readonly b: uint8; readonly a: int }', '{ a: 0, b: VALUE }'],
    [
      '{ a, c: { d } }: { readonly a: int; readonly c: { readonly d: int; readonly e: uint8 } }',
      '{ a: 0, c: { d: 1, e: VALUE } }',
    ],
    ['{ a }: { readonly a: int; readonly c: { readonly e: uint8 } }', '{ a: 0, c: { e: VALUE } }'],
    ['{}: { readonly b: uint8 }', '{ b: VALUE }'],
    ['{ c: {} }: { readonly c: { readonly b: uint8 } }', '{ c: { b: VALUE } }'],
    ['p: { readonly a: int; readonly b: uint8 }', '{ a: 0, b: VALUE }'],
  ])('%s requires the types of all fields', async (param, argument) => {
    const { verified, messages } = await run(
      `/** @ensures result <= 255 */\nexport declare function f(${param}): int;`,
      ['300', 'n', '7']
        .map(
          (value, i) =>
            `/** @ensures result <= 255 */\nexport function g${i}(n: int): int { return f(${argument.replace('VALUE', value)}); }`,
        )
        .join('\n'),
    );
    expect(verified).toEqual(['g2']);
    expect(messages).toEqual(Array(2).fill('Precondition failed calling acme.f'));
  });

  test('a whole record meets the types of the fields that the pattern leaves out', async () => {
    const { verified, messages } = await run(
      '/** @ensures result === a */\nexport declare function f({ a }: { readonly a: int; readonly b: uint8 }): int;',
      `/** @ensures result === p.a */
export function bad(p: { a: int; b: int }): int { return f(p); }
/** @requires p.b === 3
 * @ensures result === p.a */
export function good(p: { b: int; a: int }): int { return f(p); }
/** @requires p.b === 3
 * @ensures result === p.b */
export function wrong(p: { b: int; a: int }): int { return f(p); }`,
    );
    expect(verified).toEqual(['good']);
    expect(messages).toEqual(['Precondition failed calling acme.f', 'Postcondition failed']);
  });

  test('two patterns without names are not confused', async () => {
    const { verified, messages } = await run(
      '/** @ensures result <= 255 */\nexport declare function f({}: { readonly a: bigint }, {}: { readonly a: uint8 }): int;',
      `/** @ensures result <= 255 */
export function good(): int { return f({ a: 1n }, { a: 7 }); }
/** @ensures result <= 255 */
export function bad(): int { return f({ a: 1n }, { a: 300 }); }`,
    );
    expect(verified).toEqual(['good']);
    expect(messages.join()).toContain('Precondition failed');
  });

  test.each([
    [
      '@param {{ readonly a: int, readonly b: uint8 }} o',
      '{ a }: { readonly a: number; readonly b: number }',
      '{ a: 0, b: 300 }',
      'Precondition failed',
    ],
    [
      '@param first\n * @param {{ readonly a: uint8 }} o',
      '{ a }: { readonly a: number }',
      '{ a: 300 }',
      'Cannot match @param',
    ],
    [
      '@param {{ readonly a: int }} o\n * @param {uint8} n',
      'n: number, { a }: { readonly a: number }',
      '300, { a: 0 }',
      'Cannot match @param',
    ],
    [
      '@param {{ readonly a: number }} o\n * @param {{ readonly a: number }} p',
      'o: number, { a }: { readonly a: number }',
      '1, { a: 0 }',
      'TS2',
    ],
    [
      '@param {{ readonly a: number }} o\n * @param {{ readonly a: number }} p',
      '{ a }: { readonly a: number }',
      '{ a: 0 }',
      'Cannot match @param',
    ],
  ])('the types of %s are not lost', async (tags, params, argument, message) => {
    const { verified, messages } = await run(
      `/**\n * ${tags}\n * @ensures result <= 255 */\nexport declare function f(${params}): number;`,
      `/** @ensures result <= 255 */\nexport function g(): number { return f(${argument}); }`,
    );
    expect(verified).toEqual([]);
    expect(messages.join()).toContain(message);
  });

  test('a compiled module keeps the type of each parameter', async () => {
    const dir = project({
      'index.vts': `/** Whether the first point is on the grid.
 * @param first the point */
export function f({ x }: { readonly x: int }, { x: other }: { readonly x: number }): boolean
  ensures result === true;
{ return Math.floor(x) === x; }
/** @param {number} param1 a number
 * @param extra text */
export function clash({ x }: { readonly x: int }, param1: int, param0: number): int
  ensures result === x;
{ return x; }`,
    });
    const { outputs, diagnostics } = await compile([join(dir, 'index.vts')]);
    expect(diagnostics).toEqual([]);
    const { declarations, javascript } = outputs[0]!;
    expect(declarations).toContain(`
 * @param {{ readonly x: int }} first the point
 * @param {{ readonly x: number }} param1
`);
    expect(declarations).toContain(`
 * @param {{ readonly x: int }} param0_
 * @param {int} param1 a number
 * @param {number} param0
`);
    const again = await check({ 'main.js': javascript }, {}, ['main.js']);
    expect(again).toMatchObject({ verified: ['f', 'clash'], messages: [] });
    const { verified, messages } = await check({
      'acme/index.d.ts': declarations,
      'main.ts': `import { f, clash } from 'acme';
export function good(): boolean { return f({ x: 1 }, { x: 0.5 }); }
export function bad(): boolean { return f({ x: 0.5 }, { x: 1 }); }
export function good2(): number { return clash({ x: 1 }, 2, 0.5); }
export function bad2(): number { return clash({ x: 0.5 }, 2, 1); }
export function bad3(): number { return clash({ x: 1 }, 2.5, 1); }`,
    });
    expect(verified).toEqual(['good', 'good2']);
    expect(messages).toHaveLength(3);
  });
});

// The defaults of a built package are not in its declaration, so a call gives every value.
describe('a built function that destructures its parameter', () => {
  const build = async (parameter: string, main: string) => {
    const dir = project({
      'lib.vts': `export function add(${parameter}): bigint
  ensures result === a + b;
{ return a + b; }`,
    });
    const { outputs, diagnostics } = await compile([join(dir, 'lib.vts')]);
    expect(diagnostics).toEqual([]);
    return check({
      'acme/index.d.ts': outputs[0]!.declarations,
      'main.ts': `import { add } from 'acme';\n${main}`,
    });
  };
  const body = (call: string, name = 'f') =>
    `/** @ensures result === 3n */\nexport function ${name}(): bigint { return ${call}; }\n`;
  test.each([
    [
      '{ a, b }: { readonly a: bigint; readonly b: bigint } = { a: 1n, b: 2n }',
      'add()',
      'does not show the defaults of its parameters',
    ],
    [
      '{ a, b = 2n }: { readonly a: bigint; readonly b?: bigint }',
      'add({ a: 1n })',
      'whether the field b has a default',
    ],
    ['{ a = 1n, b = 2n }: { readonly a?: bigint; readonly b?: bigint } = {}', 'add({})', 'whether the field a'],
  ])('%s', async (parameter, omitted, message) => {
    const { verified, messages } = await build(
      parameter,
      body('add({ a: 1n, b: 2n })') + body('add({ a: 2n, b: 2n })', 'wrong') + body(omitted, 'omits'),
    );
    expect(verified).toEqual(['f']);
    expect(messages).toHaveLength(2);
    expect(messages).toContain('Postcondition failed');
    expect(messages.join()).toContain(message);
  });
  test('a field that can be undefined', async () => {
    const { verified, messages } = await build(
      '{ a, b = 2n }: { readonly a: bigint; readonly b?: bigint }',
      `/** @ensures true */
export function given(b: bigint | undefined): bigint { return add({ a: 1n, b }); }
/** @ensures true */
export function part(p: { readonly a: bigint }): bigint { return add(p); }
/** @ensures true */
export function optional(p: { readonly a: bigint; readonly b?: bigint }): bigint { return add(p); }`,
    );
    expect(verified).toEqual([]);
    expect(messages[0]).toContain('got bigint|undefined');
    expect(messages[1]).toContain('needs a field b of a supported type');
    expect(messages[2]).toBe('p.b can be undefined');
  });
});

test('a package function gets no getter where its type declares data', async () => {
  const { verified, messages } = await check({
    'acme/index.d.ts': `/** @ensures result === p.a */
export declare function f(p: { readonly a: bigint; readonly q: { readonly b: bigint } }): bigint;`,
    'main.ts': `import { f } from 'acme';
/** @ensures result === p.a */
export function data(p: { a: bigint; q: { b: bigint } }): bigint { return f(p); }
/** @ensures result === p.a */
export function getter(p: { a: bigint; q: { c: bigint; get b(): bigint } }): bigint { return f(p); }
/** @ensures result === p.a */
export function literal(p: { a: bigint; q: { c: bigint; get b(): bigint } }): bigint { return f({ a: p.a, q: p.q }); }`,
  });
  expect(verified).toEqual(['data']);
  expect(messages).toHaveLength(2);
  expect(messages.every((m) => m.includes('needs a field b of a supported type'))).toBe(true);
});

test('a package function can give a promise', async () => {
  const files = (code: string) => ({
    'acme/index.d.ts': `/** @requires id > 0n
 * @ensures result >= 0n */
export declare function price(id: bigint): Promise<bigint>;
/** @ensures result === o.x */
export declare function read(o: { readonly x: bigint }): Promise<bigint>;
/** @returns {Promise<int>}
 * @requires true */
export declare function count(): Promise<number>;
/** @ensures result.status >= 0 */
export declare function get(url: string): Promise<{ readonly status: number }>;`,
    'main.ts': `import { count, get, price, read } from 'acme';\n${code}`,
  });
  const right = await check(
    files(`/** @requires id > 0n
 * @ensures result >= 5n */
export async function total(id: bigint): Promise<bigint> { const cents = await price(id); return cents + 5n; }
/** @ensures result === old(o.x) */
export async function first(o: { x: bigint }): Promise<bigint> { return read(o); }
/** @ensures Number.isSafeInteger(result) */
export async function all(): Promise<number> { const [n] = await Promise.all([count(), price(1n)]); return n; }
/** @ensures result >= 0 */
export async function pattern(): Promise<number> { const { status } = await get('/'); return status; }
/** @ensures result >= 0 */
export async function named(): Promise<number> { const answer = await get('/'); return answer.status; }`),
  );
  expect(right.verified).toEqual(['total', 'first', 'all', 'named']);
  expect(right.messages).toEqual([expect.stringContaining('Bind a record call directly to a const')]);
  const wrong = await check(
    files(`/** @requires id > 0n
 * @ensures result >= 6n */
export async function total(id: bigint): Promise<bigint> { const cents = await price(id); return cents + 5n; }
/** @ensures result */
export async function same(o: { x: bigint }): Promise<boolean> { const x = await read(o); return x === o.x; }
/** @ensures result > 0 */
export async function named(): Promise<number> { const answer = await get('/'); return answer.status; }
export async function unmet(id: bigint): Promise<bigint> { return await price(id); }
export function dropped(): void { price(1n); }`),
  );
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages.toSorted()).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
    'Precondition failed calling acme.price',
    'price gives a promise. Read its value with await price(1n)',
  ]);
});

describe('an object of a class without contracts', () => {
  const types = `export default Money;
export namespace Money { export type Value = number | Money; }
export declare class Money {
  readonly cents: number;
  digits(all?: boolean): number;
  text(places?: number): string;
  text(places: number, rounding: number): string;
  tip(): number | null;
  plus(other: Money.Value): Money;
  reset(): void;
  each(f: (n: number) => void): void;
}
export interface Counter { next(): number; readonly count: number }
export declare class Tally { readonly count: number; next(): number; reset(): void; any<T>(): T }
`;
  const run = (code: string, options: Options = {}) =>
    check(
      { 'acme/index.d.ts': types, 'main.ts': `import type { Counter, Money, Tally } from 'acme';\n${code}` },
      options,
    );

  test('gives a method result with a type only', async () => {
    const report = await run(`/** @ensures implies(digits === 0, result) */
export function fits(value: Money, digits: number): boolean { return digits === 0 || value.digits() <= digits; }
/** @ensures result.length >= 1 */
export function show(value: Money, places: number): string { value.reset(); return 'x' + value.text(places, 1); }
/** @ensures result >= 0 */
export function tip(value: Money): number { const t = value.tip(); return t !== null && t >= 0 ? t : 0; }
/** @ensures implies(digits === 0, result) */
export function calls(value: Money, digits: number): boolean { return fits(value, digits); }
/** @ensures implies(max === 0, result) */
export function below(t: Tally, max: number): boolean { t.reset(); return max === 0 || t.next() < max; }
/** @ensures implies(max === 0, result) */
export function passes(t: Tally, max: number): boolean { return below(t, max); }
/** @ensures Object.is(result, t.count) */
export function field(t: Tally): number { return t.count; }`);
    expect(report).toMatchObject({
      verified: ['fits', 'show', 'tip', 'calls', 'below', 'passes', 'field'],
      messages: [],
    });
  });

  test.each([
    ['value: Money', 'value.digits() >= 0', 'Postcondition failed'],
    ['value: Money', 'value.digits() === value.digits()', 'Postcondition failed'],
    ['value: Money, xs: number[]', 'value.digits() < 0 || xs.length >= 0', 'can change this object'],
    ['value: Money, o: { x: number }', 'value.digits() < 0 || o.x === o.x', 'can change this object'],
    ['value: Money, d: Date', 'value.digits() < 0 || d === d', 'can change this object'],
    ['value: Money', 'value.digits() < 0 || value.cents === value.cents', 'only its methods can be used'],
    ['t: Tally', 't.next() < 0 || t.count === t.count', 'only its methods can be used'],
    ['t: Tally, value: Money', 'value.digits() < 0 || t.count === t.count', 'can change this object'],
    ['t: Tally, value: Money', 'resets(value) && t.count === t.count', 'can change this object'],
    ['t: Tally', "typeof t.any<number>() === 'number'", 'has type parameters of its own'],
    ['value: Money', 'value.plus(1).digits() >= 0', 'Unsupported expression'],
    ['value: Money | null', 'value === null', 'found Money'],
    ['c: Counter', 'c.next() > c.next()', 'whose behavior is unknown'],
  ])('proves nothing else: (%s) %s', async (params, value, message) => {
    const report = await run(`function resets(value: Money): boolean { value.reset(); return true; }
/** @ensures result */\nexport function f(${params}): boolean { return ${value}; }`);
    expect(report.verified).not.toContain('f');
    expect(report.messages.join()).toContain(message);
  });

  test.each([
    ['a statement', "const old = w.matches('.on'); w.toggle(); return old === w.matches('.on');"],
    ['an assignment', "const old = w.matches('.on'); let n = 0; n = w.size(); return old === w.matches('.on');"],
    ['a condition', "const old = w.matches('.on'); if (w.size() > 0) return old === w.matches('.on'); return true;"],
    ['a conditional', "const old = w.matches('.on'); const n = b ? w.size() : 0; return old === w.matches('.on');"],
    ['a returned value', "const old = w.matches('.on'); return w.size() < 0 || old === w.matches('.on');"],
    ['a function', "const old = w.matches('.on'); const n = grows(w); return old === w.matches('.on');"],
    ['matches itself', "return w.matches('.on') === w.matches('.on');"],
  ])('its methods can change the page: %s', async (_, body) => {
    const report = await check({
      'acme/index.d.ts': 'export declare class Widget extends HTMLElement { toggle(): void; size(): number }',
      'main.ts': `/// <reference lib="dom" />
import type { Widget } from 'acme';
function grows(w: Widget): number { return w.size() + 1; }
/** @ensures result || !result */
export function right(w: Widget, b: boolean): boolean { ${body} }
/** @ensures result */
export function wrong(w: Widget, b: boolean): boolean { ${body} }`,
    });
    expect(report).toMatchObject({ verified: ['grows', 'right'], messages: ['Postcondition failed'] });
  });

  test('a contract cannot call a method, and a method cannot take a function', async () => {
    const contract =
      '/** @ensures result === value.digits() */\nexport function f(value: Money): number { return value.digits(); }';
    expect((await run(contract)).verified).toEqual([]);
    const callback =
      '/** @ensures result === 0 */\nexport function f(value: Money): number { let n = 0; value.each((x) => { n = x; }); return n; }';
    expect(await run(callback)).toMatchObject({
      verified: [],
      messages: [expect.stringContaining('Pass only scalars')],
    });
  });

  test('needs an approved package', async () => {
    const code = '/** @ensures result */\nexport function f(value: Money): boolean { value.reset(); return true; }';
    expect((await run(code, { approvedContracts: ['es', 'acme'] })).verified).toEqual(['f']);
    const report = await run(code, { approvedContracts: ['es'] });
    expect(report).toMatchObject({ verified: [], messages: [expect.stringContaining('acme are not approved')] });
  });
});

test('a package class in a private field gives opaque numeric results', async () => {
  const types = `export class Moment {
  constructor();
  get weekday(): number;
  readonly year: number;
  month(): number;
}
`;
  const source = `import { Moment } from 'acme';

export class Clock {
  #date: Moment = new Moment();

  /** @ensures !Number.isNaN(result) || result !== result */
  year(): number {
    return this.#date.year;
  }

  /** @ensures !Number.isNaN(result) || result !== result */
  weekday(): number {
    return this.#date.weekday;
  }

  /** @ensures !Number.isNaN(result) || result !== result */
  month(): number {
    return this.#date.month();
  }
}

/** @ensures !Number.isNaN(result) || result !== result */
export function monthOf(date: Moment): number {
  return date.month();
}
`;
  const run = (code: string, options: Options = {}, decl = types) =>
    check({ 'acme/index.d.ts': decl, 'main.ts': code }, options);
  const report = await run(source);
  expect(report).toMatchObject({ verified: ['monthOf', 'Clock.year', 'Clock.weekday', 'Clock.month'], messages: [] });
  const unrelated = source.replaceAll('!Number.isNaN(result) || result !== result', 'result === 2026');
  expect((await run(unrelated)).verified).toEqual([]);
  expect((await run(source, { approvedContracts: ['es'] })).verified).toEqual([]);
  expect((await run(source, {}, types.replace('readonly year', 'year'))).verified).not.toContain('Clock.year');
  expect(
    (await run(source.replace('export class Clock {', 'export class Clock { leak(){return this.#date;}'))).verified,
  ).toEqual(['monthOf']);
  expect(
    (
      await run(
        source
          .replace('export class Clock {', 'export class Clock { count=0;')
          .replaceAll('!Number.isNaN(result) || result !== result', 'Object.is(this.count,old(this.count))'),
      )
    ).verified,
  ).toEqual([]);
});

test('a package interface can declare its fields in separate parts', async () => {
  const files = {
    'acme/index.d.ts':
      'export interface Node { readonly text: string }\nexport interface Node { readonly width: number }',
    'main.ts': `import type { Node } from 'acme';
/** @ensures size: Object.is(result, node.width) */
export function width(node: Node): number { return node.width; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['width'], messages: [] });
  const failure = await check({ ...files, 'main.ts': files['main.ts'].replace('size: Object', 'size: !Object') });
  expect(failure.diagnostics).toMatchObject([
    {
      clause: 'size',
      line: 2,
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: expect.any(Object),
    },
  ]);
  const augmented = await check({
    ...files,
    'more.d.ts': "import 'acme'; declare module 'acme' { interface Node { readonly extra: number } }",
    'main.ts': '/// <reference path="./more.d.ts" />\n' + files['main.ts'],
  });
  expect(augmented.messages.join()).toContain('several declarations');
});

test.each([true, false])('a package interface shares a name with a constant, value first %s', async (first) => {
  const type = 'export interface Kind { readonly name: string }';
  const value = 'export declare const Kind: (name: string) => Kind;';
  const files = {
    'acme/index.d.ts': (first ? [value, type] : [type, value]).join('\n'),
    'main.ts': `import type { Kind } from 'acme';
/** @ensures name: result === kind.name */
export function f(kind: Kind): string { return kind.name; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['f'], messages: [] });
  const failure = await check({ ...files, 'main.ts': files['main.ts'].replace('===', '!==') });
  expect(failure.diagnostics).toMatchObject([
    {
      clause: 'name',
      line: 2,
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: expect.any(Object),
    },
  ]);
});

test('a workspace re-exports a checked source type through its declarations', async () => {
  const dir = project({
    'lib/package.json': '{"name":"shapes","types":"dist/index.d.ts"}',
    'lib/dist/index.d.ts': "export * from '../src/index.js';",
    'lib/src/index.ts':
      'export interface Item { readonly items: readonly Item[] }\n/** @ensures result */\nexport function yes(): boolean {return true;}',
    'main.ts': `import type { Item } from 'shapes';
/** @ensures result === item.items.length */
export function count(item: Item): number { return item.items.length; }`,
  });
  symlinkSync(join(dir, 'lib'), join(dir, 'node_modules/shapes'), 'junction');
  expect(await verify([join(dir, 'main.ts'), join(dir, 'lib/src/index.ts')])).toMatchObject({
    verified: expect.arrayContaining(['count', 'yes']),
    diagnostics: [],
  });
});

test('contract imports preserve a semicolonless type before a closing brace', async () => {
  expect(
    await check({
      'main.ts': `/// <reference path="./pkg.d.ts" />
import { home } from 'other';
/** @ensures result !== '' */
export function dir(): string { return home() }`,
      'pkg.d.ts': `declare module 'empty' { export type Agent = string }
declare module 'other' {
  /** @ensures result !== '' */
  export function home(): string
}`,
    }),
  ).toMatchObject({ verified: ['dir'], messages: [] });
});

test('a package method can return a nullable object with readonly data', async () => {
  const source = `import type { Node } from 'acme';
/** @ensures result === 0 || result === 1 */
export function hasChild(node: Node): number {
  return node.child(0) === null ? 0 : 1;
}
/** @ensures result === null || result.kind === kind */
export function firstOf(node: Node, kind: string): Node | null {
  const first = node.child(0);
  return first !== null && first.kind === kind ? first : null;
}`;
  const run = (code: string, field = 'readonly kind: string') =>
    check({
      'acme/index.d.ts': 'export declare class Node { ' + field + '; child(index: number): Node | null; }',
      'main.ts': code,
    });
  const report = await run(source);
  expect(report.messages).toEqual([]);
  expect(report.verified).toEqual(['hasChild', 'firstOf']);
  const wrong = await run(
    source.replace(' || result === 1', '').replace('result.kind === kind', 'result.kind !== kind'),
  );
  expect(wrong.messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(wrong.diagnostics.map((d) => d.line)).toEqual([2, 6]);
  const changed = await run(source.replace('first.kind === kind', 'first.child(0) !== null && first.kind === kind'));
  expect(changed.messages).toEqual([expect.stringContaining('without another call')]);
  const getter = await run(source, 'get kind(): string');
  expect(getter.messages).toEqual([expect.stringContaining('kind is a getter or setter')]);
  const mutable = await run(source, 'kind: string');
  expect(mutable.messages).toEqual([expect.stringContaining('readonly scalar data fields')]);
});
