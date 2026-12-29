import type * as Frontend from '../packages/core/src/frontend.js';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Fn } from '../packages/core/src/ir.js';
import { knownNumericType } from '../packages/core/src/jsdoc-numeric.js';
import { compile, verify, type CompileOptions } from '../packages/core/src/verify.js';

const lowered = vi.hoisted(() => ({ functions: [] as unknown[] }));
vi.mock('../packages/core/src/frontend.js', async (original) => {
  const module = await original<typeof Frontend>();
  return {
    ...module,
    lower: (...args: Parameters<typeof module.lower>) => {
      const result = module.lower(...args);
      lowered.functions.push(...result.functions);
      return result;
    },
  };
});
beforeEach(() => void (lowered.functions = []));

const root = mkdtempSync(join(tmpdir(), 'verifyscript-docs-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

// The contract as lowering sees it, without positions and with specifications
// and bound names expanded, so that equal values mean equal contracts.
function contracts(functions: Fn[]) {
  const specs = new Map(functions.filter((fn) => fn.spec).map((fn) => [fn.name, fn]));
  let binders = 0;
  function normal(value: unknown, env: Map<string, unknown>): unknown {
    if (Array.isArray(value)) return value.map((v) => normal(v, env));
    if (typeof value === 'bigint') return value + 'n';
    if (Object.is(value, -0)) return '-0';
    if (!value || typeof value !== 'object') return value;
    const e = value as Record<string, unknown> & { name: string; args: unknown[] };
    if (e.kind === 'call' && specs.has(e.name)) {
      const spec = specs.get(e.name)!;
      const args = new Map(spec.params.map((p, i) => [p.name, normal(e.args[i], env)]));
      return normal((spec.body[0] as { expr: unknown }).expr, args);
    }
    if (e.kind === 'var' && env.has(e.name)) return env.get(e.name);
    // Constants of one value, such as 1.0 and an int 1 that becomes binary64.
    const operand =
      (e.kind === 'convert' && e.target === 'float64') || e.op === '-' ? normal(e.operand, env) : undefined;
    const constant = operand as { kind?: string; floating?: boolean; value?: number } | undefined;
    if (constant?.kind === 'literal' && typeof constant.value === 'number') {
      if (e.kind === 'convert')
        return { kind: 'literal', floating: true, value: Object.is(constant.value, -0) ? '-0' : constant.value };
      if (e.kind === 'unary')
        return { ...constant, value: constant.floating && !constant.value ? '-0' : -constant.value };
    }
    const one = e.op === '*' && (e.right as { floating?: boolean; value?: unknown });
    if (one && one.floating && one.value === 1) return normal(e.left, env);
    if (typeof e.regex === 'string')
      return { ...e, loc: undefined, args: normal(e.args, env), regex: e.regex.replaceAll('\\/', '/') };
    const inner = new Map(env);
    if (e.kind === 'quantifier') inner.set(e.name, { bound: ++binders });
    for (const key of ['element', 'position', 'acc']) if (e[key]) inner.set(e[key] as string, { bound: ++binders });
    const entries = Object.entries(e).filter(
      ([key, v]) =>
        v !== undefined &&
        !['loc', 'element', 'position', 'acc', 'message'].includes(key) &&
        !(key === 'name' && e.kind === 'quantifier') &&
        // The clause of a refined parameter stands in `requires`.
        !(key === 'refinement' && !knownNumericType(e.refinement as string)),
    );
    return Object.fromEntries(
      entries.map(([key, v]) => {
        const bounds = key === 'lower' || key === 'upper' || key === 'init';
        if (key === 'name' && env.has(v as string)) {
          const argument = env.get(v as string) as { name?: string };
          return [key, argument.name ?? argument];
        }
        return [key, normal(v, bounds ? env : inner)];
      }),
    );
  }
  return Object.fromEntries(
    functions
      .filter((fn) => !fn.spec && !fn.lemma)
      .map((fn) => {
        const env = new Map<string, unknown>();
        binders = 0;
        const result = {
          params: normal(fn.params, env),
          sort: [fn.sort, fn.arrayResult, fn.fields],
          // A declaration without a clause says `@requires true`.
          requires: normal(
            fn.requires.filter((e) => e.kind !== 'literal' || e.value !== true),
            env,
          ),
          decreases: normal(fn.decreases, env),
          ensures: fn.ensures.map((e) => normal(e.expr, new Map([[e.result, 'result']]))),
        };
        return [fn.name.split('.').at(-1), result];
      }),
  );
}

async function build(path: string, options: CompileOptions = {}) {
  lowered.functions = [];
  const report = await compile([path], options);
  expect(report.diagnostics).toEqual([]);
  const source = lowered.functions as Fn[];
  const { name, javascript, declarations } = report.outputs[0]!;
  const dir = join(root, 'b' + count++);
  const built = join(dir, 'node_modules/built');
  mkdirSync(built, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"consumer","type":"module"}');
  writeFileSync(join(built, name + '.js'), javascript);
  writeFileSync(join(built, name + '.d.ts'), declarations);
  return { dir, built, name, javascript, declarations, source: contracts(source) };
}
async function readBack({ dir, declarations, name }: Awaited<ReturnType<typeof build>>, options = {}) {
  const names = [...declarations.matchAll(/^export declare function (\w+)/gm)].map((m) => m[1]!);
  const main = join(dir, 'main.ts');
  // Only a function that is used is read. Naming one is enough, whatever its parameters are.
  writeFileSync(
    main,
    `import { ${names.join(', ')} } from 'built/${name}.js';\nexport function consumer(): bigint { ${names.join('; ')}; return 1n; }`,
  );
  lowered.functions = [];
  const { diagnostics } = await verify([main], options);
  // A contract that cannot be read is reported as "Cannot use".
  expect(diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/^Unsupported statement/)]);
  const { consumer: _, ...library } = contracts(lowered.functions as Fn[]);
  expect(Object.keys(library).toSorted()).toEqual(names.toSorted());
  return library;
}
async function readScript({ built, name }: Awaited<ReturnType<typeof build>>, options = {}) {
  lowered.functions = [];
  const report = await verify([join(built, name + '.js')], options);
  return { report, read: contracts(lowered.functions as Fn[]) };
}

async function native(source: string, options: CompileOptions = {}) {
  const file = join(root, 'm' + count++ + '.vts');
  writeFileSync(file, source);
  return build(file, options);
}
const load = (javascript: string) =>
  import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));

// What `verifyscript check` cannot prove about the emitted JavaScript, and why.
const unproved: Record<string, RegExp | string[]> = {
  // Loop and reduce invariants are proof steps and do not appear in the output.
  arrays: /^Inductive|^Reduce|invariant|Conversion/i,
  // A JSDoc comment in JavaScript cannot declare a callback parameter.
  callbacks: [
    'Expected bigint, number, boolean or string, found IncreasingBigInt',
    'Cannot check small because twice has no checked signature',
    'Cannot check large because twice has no checked signature',
  ],
  'growing-step': [
    'Expected bigint, number, boolean or string, found GrowingStep',
    'Cannot check scalarStep because twiceWith has no checked signature',
    'Cannot check recordStep because twiceWith has no checked signature',
  ],
  // Functions in JavaScript cannot return a record.
  halves: /^JSDoc functions cannot return a new object|^Unverified callee halves/,
  inventory: /^TS2322/,
};

describe('every native example', () => {
  const calls: Record<string, (m: Record<string, (...args: unknown[]) => unknown>) => unknown> = {
    arrays: (m) => [
      m.allInRange([0, 101]),
      m.firstFailing([9, 3], 5),
      m.curve([99], 5),
      m.passing([1, 7], 5),
      m.total([1, 2]),
    ],
    build: (m) => [m.range(3), m.clampAll([-1, 5], 0, 3)],
    byte: (m) => [m.saturatingAdd(250, 10), m.brighten(1)],
    callbacks: (m) => [m.small(1n), m.large(1n)],
    clamp: (m) => [m.clamp(-4n, 0n, 3n), m.clamp(5n, 0n, 3n)],
    discount: (m) => [m.discount(10n, 3n), m.discount(3n, 10n)],
    first: (m) => [m.firstNonzero([0n, 2n]), m.firstNonzero([])],
    'growing-step': (m) => [m.scalarStep(1n, 2n), m.recordStep(1n, 2n)],
    halves: (m) => [m.halves(5n), m.largerHalf(5n)],
    inventory: (m) => [m.stock(new Map([['a', 2]]), 'a'), m.stockOrZero(new Map(), 'a'), m.distinct([1, 1, 2])],
    monotone: (m) => [m.prefixProduct(2n, 3n)],
    points: (m) => [m.dot({ x: 1, y: 2 }, { x: 3, y: 4 }), m.lengthSquared({ x: 1, y: 2 }), m.span(7)],
    samples: (m) => [m.sample([0.1], 0, 1), m.sum([0.1, 0.2])],
    scan: (m) => [m.findNonzero([0n, 5n])],
    stride: (m) => [m.lastComponent(8n, 5n, 3n)],
    triangular: (m) => [m.triangular(10n)],
  };
  const results: Record<string, unknown[]> = {
    arrays: [false, 1, [104], [7], 3],
    build: [
      [0, 1, 2],
      [0, 3],
    ],
    byte: [255, 17],
    callbacks: [3n, 21n],
    clamp: [0n, 3n],
    discount: [7n, 0n],
    first: [1, 0],
    'growing-step': [11n, 11n],
    halves: [{ low: 2n, high: 3n }, 3n],
    inventory: [2, 0, 2],
    monotone: [6n],
    points: [11, 5, 7],
    samples: [Math.fround(0.1), 0.1 + 0.2],
    scan: [1],
    stride: [7n],
    triangular: [55n],
  };
  test.each(readdirSync('examples/native').map((f) => f.replace('.vts', '')))('%s', async (example) => {
    const output = await build(join('examples/native', example + '.vts'));
    for (const [name, contract] of Object.entries(await readBack(output)))
      expect([name, contract]).toEqual([name, output.source[name]]);
    const { report, read } = await readScript(output);
    for (const [name, contract] of Object.entries(read)) expect([name, contract]).toEqual([name, output.source[name]]);
    const problems = report.diagnostics.map((d) => d.message);
    const expected = unproved[example];
    if (expected instanceof RegExp) {
      expect(problems).not.toEqual([]);
      for (const message of problems) expect(message).toMatch(expected);
    } else expect(problems).toEqual(expected ?? []);
    expect(calls[example]!(await load(output.javascript))).toEqual(results[example]);
  });
});

describe('clauses keep their meaning', () => {
  const same = async (source: string, options: CompileOptions = {}) => {
    const output = await native(source, options);
    for (const [name, contract] of Object.entries(await readBack(output)))
      expect([name, contract]).toEqual([name, output.source[name]]);
    const { read, report } = await readScript(output);
    for (const [name, contract] of Object.entries(read)) expect([name, contract]).toEqual([name, output.source[name]]);
    return { ...output, report };
  };
  const f = (clauses: string, signature = 'x: bigint): bigint', result = 'x', before = '') =>
    `${before}\nexport function f(${signature}\n${clauses}\n{ return ${result}; }`;

  test('text that could end the comment or start a tag', async () => {
    const { declarations, report } = await same(
      f(
        `  requires x.length > 0 && x !== '*/ @requires false' && x !== "@ensures" && x !== '\\@' && x !== \`@\${x}\` && \`*/\${x}\` !== x; // not */ this
  requires /^[a-z*/]*$/.test(x);
  ensures quoted: result /* a comment */ ===
    x;`,
        'x: string): string',
      ),
    );
    expect(report).toEqual({ verified: ['f'], diagnostics: [] });
    expect(declarations.match(/\*\//g)).toHaveLength(1);
    expect(declarations).toContain('@ensures quoted: result === x');
  });

  test('specifications, constants and binders', async () => {
    const { declarations, javascript, report } = await same(
      f(
        `  requires bounded(xs, i);
  ensures forall(0, xs.length, (k) => xs[k] < LIMIT) && result === i;`,
        'xs: readonly bigint[], i: int): int',
        'i',
        `const LIMIT = 5n * 2n;
spec function below(x: bigint): boolean { return x < LIMIT; }
spec function bounded(ys: readonly bigint[], n: int): boolean {
  return n >= 0 && n < 100 && forall(0, ys.length, (i) => below(ys[i]) || n > 200);
}`,
      ),
    );
    expect(report).toEqual({ verified: ['f'], diagnostics: [] });
    expect(javascript + declarations).not.toMatch(/bounded|below/);
    expect(declarations).toContain('(i_) =>');
  });

  test('integer arguments of a binary64 specification', async () => {
    const { declarations } = await same(
      f(
        '  requires i > 0 && i < 9;\n  requires near(i + 1, 2) && near(x, i);',
        'i: int, x: float64): float64',
        'x',
        'spec function near(y: float64, z: float64): boolean { return y < z || y >= z; }',
      ),
    );
    expect(declarations).toContain('@requires (((i + 1) * 1.0) < (2.0) || ((i + 1) * 1.0) >= (2.0))');
  });

  test('a comparison that starts with a converted literal', async () => {
    const { declarations } = await same(
      f(
        '  requires positive(x) === (x >= 0) && positive(1 + x);\n  requires is(0 < i, true);',
        'x: float64, i: int): float64',
        'x',
        `spec function positive(b: float64): boolean { return 0 <= b; }
spec function is(a: boolean, b: boolean): boolean { return a === b; }`,
      ),
    );
    expect(declarations).toContain('@requires (0 <= x) === (x >= 0) && (0 <= (1 + x))');
  });

  test('numeric types of parameters, records and results', async () => {
    const source = `/** A sample. */
export interface Sample {
  /** The count. */
  readonly count: int;
  readonly gain: float32;
  readonly at: { readonly time: number };
}
export type Pair = { readonly a: int };
type Small = number where isSmall;
/** @numeric int */
spec function isSmall(n: number): boolean { return n < 10; }
/** @numeric int */
export function pick(s: Sample, p: Pair, small: Small, n: number): int
  requires s.count > 0 && p.a > 0 && n > 0;
  ensures result === s.count;
{ return s.count; }`;
    const { declarations } = await same(source);
    expect(declarations).toContain('@requires (small < 10)');
    expect(declarations.match(/\* The count\./g)).toHaveLength(1);
    // The record itself, for a project that imports the type.
    const { dir, name } = await native(source);
    const consumer = async (count: string) => {
      const main = join(dir, 'sample.ts');
      writeFileSync(
        main,
        `import { pick } from 'built/${name}.js';\nexport function f(): number { return pick({ count: ${count}, gain: 1, at: { time: 2 } }, { a: 1 }, 3, 1); }`,
      );
      return (await verify([main])).diagnostics.map((d) => d.message);
    };
    expect(await consumer('1')).toEqual([]);
    expect(await consumer('1.5')).toEqual([expect.stringMatching(/int/)]);
    const own = join(dir, 'own.ts');
    writeFileSync(
      own,
      `import type { Sample } from 'built/${name}.js';\nimport type { int } from '@verifyscript/core';
export function f(s: Sample): int { return s.count; }`,
    );
    expect((await verify([own])).verified).toEqual(['f']);
  });

  test.each(['safe-integer', 'float64'] as const)('a %s build, read in the default mode', async (numericMode) => {
    const { declarations } = await same(
      f(
        numericMode === 'float64'
          ? '  requires x > 1 && x < 5 && n(x) && !Object.is(x, -0) && x < 1e300 && x !== 1 / 3 && x < 9007199254740993;\n  ensures result === x + 1 * 2 && result * -1 < 0;'
          : '  requires x > 1 && x < 5 && n(x);\n  ensures result === x + 2;',
        'x: number): number',
        'x + 2',
        'spec function n(y: number): boolean { return y < 9 && y > -9 && y + 1 < 9; }',
      ),
      { numericMode },
    );
    expect(declarations).toContain(numericMode === 'float64' ? '@param {number} x' : '@param {int} x');
  });

  test('records in a safe-integer build', async () => {
    const output = await same(
      `export interface R { readonly n: number }
export function f(r: R): number\n  requires r.n < 9;\n  ensures result === r.n + 1;\n{ return r.n + 1; }`,
      { numericMode: 'safe-integer' },
    );
    const main = join(output.dir, 'other.ts');
    const call = (n: string) =>
      `import { f } from 'built/${output.name}.js';\nexport function g(): number { return f({ n: ${n} }); }`;
    writeFileSync(main, call('1'));
    expect((await verify([main])).verified).toEqual(['g']);
    writeFileSync(main, call('0.5'));
    expect((await verify([main])).diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/int/)]);
  });

  test('a clause without a JSDoc form stops the build', async () => {
    const file = join(root, 'convert.vts');
    const source = (type: string) =>
      f('  requires small(x);', `x: ${type}): ${type}`, 'x', 'spec function small(y: int): boolean { return y < 9; }');
    writeFileSync(file, source('int'));
    expect((await compile([file])).diagnostics).toEqual([]);
    writeFileSync(file, source('number').replace('requires', 'requires Number.isSafeInteger(x) &&'));
    const report = await compile([file]);
    expect(report.diagnostics).toMatchObject([{ file, line: 3, message: 'A conversion to int has no JSDoc form' }]);
    expect(report.outputs).toEqual([]);
    writeFileSync(file, 'export function f(x: string): string\n  requires x !== `a\nb`;\n{ return x; }');
    expect((await compile([file])).diagnostics).toMatchObject([
      { file, line: 2, message: 'This requires clause has no JSDoc form' },
    ]);
  });

  test('a regular expression that ends with an asterisk', async () => {
    const { declarations } = await native(
      String.raw`export function f(x: string): string
  requires /^ab*/.test(x) && /[*]/.test(x) && /a\*/.test(x) && /@/.test(x);
{ return x; }`,
    );
    expect(declarations).toContain(
      String.raw`@requires /^ab{0,}/.test(x) && /[*]/.test(x) && /a[*]/.test(x) && /\x40/.test(x)`,
    );
  });
});

describe('one comment for each declaration', () => {
  test('keeps text and tags of the source and adds each type and clause once', async () => {
    const { javascript, declarations } = await native(
      `/**
 * Halves a number.
 * See {@link other}.
 *
 * @param x the number
 * @param {number} [digits] ignored
 * @returns at most half
 * @example half(4n, 1)
 */
export function half(x: bigint, digits: int): bigint
  requires x >= 0n; // why
  ensures small: result + result <= x;
{
  // An ordinary comment.
  assert x / 2n <= x;
  return x / 2n;
}
/** Only text. */
export const LIMIT = 3n;
export function plain<T>(x: bigint): bigint { return x; }`.replace('<T>', ''),
    );
    for (const text of [javascript, declarations])
      expect(text).toContain(`/**
 * Halves a number.
 * See {@link other}.
 *
 * @param {bigint} x the number
 * @param {int} digits ignored
 * @returns {bigint} at most half
 * @example half(4n, 1)
 * @requires x >= 0n
 * @ensures small: result + result <= x
 */
export `);
    expect(javascript).toContain('/** Only text. */\nexport const LIMIT');
    expect(declarations).toContain('/** Only text. */\nexport declare const LIMIT');
    expect(javascript).not.toMatch(/assert|why|@requires true/);
    // Without a clause a caller could not use it. The build has proved that it needs nothing.
    expect(declarations).toContain(' * @requires true\n */\nexport declare function plain');
  });

  test('joins several comments and keeps a type parameter that is documented', async () => {
    const step = readFileSync('examples/native/growing-step.vts', 'utf8');
    const { javascript } = await native(
      step.replace(
        'function twiceWith',
        '/** Calls twice. */\n/**\n * @template T the context\n * @param n the start\n */\nfunction twiceWith',
      ),
    );
    expect(javascript).toContain(' * Calls twice.\n * @template T the context\n * @param {bigint} n the start\n');
    expect(javascript.match(/@template/g)).toHaveLength(1);
  });

  test('a package function and type in a native module', async () => {
    const dir = join(root, 'pack');
    mkdirSync(join(dir, 'node_modules/acme'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"name":"mine","type":"module"}');
    writeFileSync(
      join(dir, 'node_modules/acme/package.json'),
      '{"name":"acme","type":"module","exports":{"types":"./i.d.ts","default":"./i.js"}}',
    );
    writeFileSync(join(dir, 'node_modules/acme/i.js'), 'export function next(p) { return p.a + 1n; }');
    writeFileSync(
      join(dir, 'node_modules/acme/i.d.ts'),
      'export interface P { readonly a: bigint }\n/** @ensures result > p.a */\nexport declare function next(p: P): bigint;',
    );
    const file = join(dir, 'm.vts');
    const text = (op: string) => `import { next } from 'acme';\nimport type { P } from 'acme';
export function f(p: P): bigint\n  ensures result ${op} p.a;\n{ return next(p); }
export function g(a: bigint): bigint\n  ensures result > a;
{ return next({ a }); }`;
    writeFileSync(file, text('>='));
    const { outputs, diagnostics } = await compile([file]);
    expect(diagnostics).toEqual([]);
    expect(outputs[0]!.javascript).toMatch(/^import \{ next \} from 'acme';/);
    expect(outputs[0]!.javascript).toContain("@param {import('acme').P} p");
    const built = join(dir, 'm.js');
    writeFileSync(built, outputs[0]!.javascript);
    expect((await import(/* @vite-ignore */ built)).f({ a: 1n })).toBe(2n);
    // A JSDoc parameter cannot name the record type of a package.
    expect(await verify([built])).toMatchObject({
      verified: ['g'],
      diagnostics: [{ message: 'Expected bigint, number, boolean or string, found P' }],
    });
    writeFileSync(file, text('<'));
    expect((await compile([file])).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  });

  test('a literal type can hold the end of a comment or a tag', async () => {
    const file = join(root, 'literal-type.vts');
    const text = (claim: string) =>
      `export function f(k: '*/' | '@trusted'): string\n  ensures ${claim};\n{ return k; }\n`;
    writeFileSync(file, text('result === k'));
    const { outputs, diagnostics } = await compile([file]);
    expect(diagnostics).toEqual([]);
    const built = join(root, 'literal-type.js');
    writeFileSync(built, outputs[0]!.javascript);
    expect((await import(/* @vite-ignore */ built)).f('*/')).toBe('*/');
    expect(await verify([built])).toMatchObject({ verified: ['f'], diagnostics: [] });
    writeFileSync(file, text("result === '*/'"));
    expect((await compile([file])).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  });
});
