import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, type CompileOptions } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-checked-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
function write(files: Record<string, string>) {
  const dir = join(root, 'p' + count++);
  for (const [name, text] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
// Compile the first file and import the output from a folder next to the sources.
async function build(files: Record<string, string>, options: CompileOptions = {}, inputs = [Object.keys(files)[0]!]) {
  const dir = write(files);
  const report = await compile(
    inputs.map((name) => join(dir, name)),
    { checkedExports: true, ...options },
  );
  for (const { name, javascript } of report.outputs) {
    const path = join(dir, 'out', name + '.js');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, javascript);
  }
  // An output can import the contract functions, so the project has the package installed, as a user's has.
  const load = (name = report.outputs[0]!.name) => {
    const scope = join(dir, 'node_modules', '@rattlescript');
    if (!existsSync(join(scope, 'core'))) {
      mkdirSync(scope, { recursive: true });
      symlinkSync(resolve('packages/core'), join(scope, 'core'), 'junction');
    }
    return import(/* @vite-ignore */ pathToFileURL(join(dir, 'out', name + '.js')).href);
  };
  return { dir, ...report, messages: report.diagnostics.map((d) => d.message), load };
}

const clamp = `
/**
 * @param {bigint} x
 * @param {bigint} low
 * @param {bigint} high
 * @returns {bigint}
 * @requires low <= high
 * @ensures inRange: low <= result && result <= high
 * @ensures x < low || x > high || result === x
 */
export function clamp(x, low, high = 5n) {
  x = x < low ? low : x;
  if (x > high) return high; // the largest value
  return x;
}`;

describe('valid and invalid calls', () => {
  test('a JavaScript function', async () => {
    const { messages, outputs, load, dir } = await build({ 'clamp.js': clamp });
    expect(messages).toEqual([]);
    expect(outputs).toMatchObject([{ source: join(dir, 'clamp.js'), name: 'clamp', arrayScans: [] }]);
    expect(outputs[0]!.javascript).toContain('@ensures inRange: low <= result');
    expect(outputs[0]!.declarations).toContain('clamp(x: bigint, low: bigint, high?: bigint): bigint');
    const guarded = (await load()).clamp;
    const original = (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'clamp.js')).href)).clamp;
    // The body assigns x, and the guarantees read its value at entry.
    for (const x of [-4n, 1n, 7n]) expect(guarded(x, 0n, 3n)).toBe(original(x, 0n, 3n));
    expect(guarded(9n, 0n)).toBe(5n);
    expect([guarded.name, guarded.length]).toEqual([original.name, original.length]);
    expect(() => guarded(1n, 3n, 0n)).toThrow(new TypeError('clamp.js:7:14 clamp precondition failed'));
    expect(() => guarded(1n, 6n)).toThrow('precondition failed');
    expect(() => guarded(1, 0n, 2n)).toThrow('clamp.js:11:1 clamp invalid argument x');
  });

  test('every form of export, and no other function', async () => {
    const { messages, outputs, load } = await build({
      'forms.ts': `
        import { ensures, requires, type int } from '@rattlescript/core';
        const LIMIT = 10;
        /** @requires n < LIMIT */
        const next = (n: int): int => n + 1;
        /** @requires n < LIMIT */
        function hidden(n: int): int { return n; }
        /**
         * @requires xs.every((x) => x > 0n)
         * @ensures result.every((x, i) => x === xs[i] * 2n)
         */
        const twice = (xs: readonly bigint[]): readonly bigint[] => xs.map((x) => x * 2n);
        /** @requires n < LIMIT */
        export const first = (n: int): { readonly n: int } => ({ n });
        export { next as following, twice };
        export default hidden2;
        /** @ensures result === n */
        function hidden2(n: int): int { return n < LIMIT ? hidden(n) : n; }`,
    });
    expect(messages).toEqual([]);
    expect(outputs[0]!.arrayScans).toEqual(['twice.xs', 'twice.result']);
    expect(outputs[0]!.javascript).not.toContain('hidden precondition');
    const module = await load();
    expect(Object.keys(module).toSorted()).toEqual(['default', 'first', 'following', 'twice']);
    expect(module.following(3)).toBe(4);
    expect(module.first(3)).toEqual({ n: 3 });
    expect(module.twice([1n, 2n])).toEqual([2n, 4n]);
    expect(module.default(20)).toBe(20);
    expect(() => module.following(10)).toThrow('next precondition failed');
    expect(() => module.first(10)).toThrow('first precondition failed');
    expect(() => module.twice([1n, 0n])).toThrow('twice precondition failed');
    expect(() => module.twice([1n, 2])).toThrow('twice invalid argument xs');
    expect(() => module.default(0.5)).toThrow('hidden2 invalid argument n');
  });

  test('records, refined types and contracts written as calls', async () => {
    const { messages, load } = await build({
      'records.ts': `
        import { ensures, requires, type int, type uint8 } from '@rattlescript/core';
        interface Pair { readonly a: uint8; readonly b: int }
        /** @ensures result.low <= result.high */
        export function order(p: Pair): { readonly low: int; readonly high: int } {
          if (p.a < p.b) return { low: p.a, high: p.b };
          return { low: p.b, high: p.a };
        }
        export function part(x: number): { readonly ok: true; readonly value: uint8 } | { readonly ok: false } {
          requires(x >= 0);
          ensures((r: { readonly ok: true; readonly value: uint8 } | { readonly ok: false }) => r.ok === (x > 1));
          if (x > 1) return { ok: true, value: 7 };
          return { ok: false };
        }`,
    });
    expect(messages).toEqual([]);
    const { order, part } = await load();
    expect(order({ a: 3, b: -1 })).toEqual({ low: -1, high: 3 });
    expect(() => order({ a: 256, b: 1 })).toThrow('order precondition failed');
    expect(() => order({ a: 3 })).toThrow('invalid argument p.b');
    expect([part(2), part(1)]).toEqual([{ ok: true, value: 7 }, { ok: false }]);
    expect(() => part(-1)).toThrow('part precondition failed');
  });

  // A guard is printed from the lowered clause, so compare it with the clause that the user wrote. The solver must find
  // an input for each precondition, and `b` makes that easy.
  test('guards and clauses agree on every input', async () => {
    const clauses = [
      'x > 0 && !(x >= 2.5)',
      'x !== 0 ? x < 0 : Object.is(x, -0)',
      'Number.isInteger(x) === (Math.floor(x) === x)',
      '(x | 0) === x && (x >>> 1) < 5',
      'Math.max(x, -1) <= 3 && Math.abs(x) !== 1 && -x < 2',
      'Number.isNaN(x) || Math.fround(x) === x',
      'xs.length > 1 && xs[1] < x',
      'xs.every((v, i) => v >= i) || xs.some((v) => v === x)',
      'xs.includes(x) !== (xs.indexOf(x) === -1)',
      'xs.findIndex((v) => v * 2 > x) < 1',
      'implies(s.length > 1, s.startsWith("a") && s[1] === "b")',
      's.slice(0, 1) + "b" === s || /^a+$/.test(s)',
      'n % 2 === 0 && n - 1 < 4 && Math.trunc(n / 3) !== 1',
      'Object.is(n, -0) || n > 3',
    ];
    const params =
      '@param {number} x\n * @param {number[]} xs\n * @param {string} s\n * @param {int} n\n * @param {boolean} b';
    const { diagnostics, load } = await build({
      'agree.js': clauses
        .map(
          (clause, i) =>
            `/**\n * ${params}\n * @returns {bigint}\n * @requires Math.abs(n) < 1000\n * @requires b || (${clause})\n */\nexport function f${i}(x, xs, s, n, b) { return 1n; }`,
        )
        .join('\n'),
    });
    expect(diagnostics).toEqual([]);
    const module = await load();
    const numbers = [0, -0, 1, 2.5, 3, -1.5, 0.1, 1e300, NaN, Infinity, -Infinity];
    const inputs = numbers.flatMap((x) =>
      [[], [1, 2], [NaN, 0], [-0, 5, x]].flatMap((xs, i) =>
        ['', 'a', 'ab', 'ba', 'aa'].map((s, k) => [x, xs, s, [0, -0, 4, -7, 5][(i + k) % 5], false]),
      ),
    );
    for (const [i, clause] of clauses.entries()) {
      // oxlint-disable-next-line typescript/no-implied-eval -- the clauses above
      const holds = new Function('implies', 'x', 'xs', 's', 'n', `return ${clause};`).bind(
        undefined,
        (p: boolean, q: boolean) => !p || q,
      );
      const verdicts = inputs.map((input) => {
        try {
          return module['f' + i](...input) === 1n;
        } catch {
          return false;
        }
      });
      expect(verdicts, clause).toEqual(inputs.map((input) => holds(...input)));
      expect(new Set(verdicts).size, clause).toBe(2);
    }
  });

  test('a function that throws has no result to check', async () => {
    const { messages, load } = await build({
      'parse.js': `
        /**
         * @param {bigint} x
         * @returns {bigint}
         * @ensures result > 1n
         */
        export function parse(x) {
          if (x < 2n) throw new RangeError('too small');
          return x;
        }`,
    });
    expect(messages).toEqual([]);
    const { parse } = await load();
    expect(parse(2n)).toBe(2n);
    expect(() => parse(1n)).toThrow(new RangeError('too small'));
  });

  test('an imported module', async () => {
    const { messages, outputs, load, dir } = await build({
      'src/main.ts': `
        import { type Pair, half } from './lib/half.js';
        export { half as again } from './lib/half.js';
        export { Pair };
        /** @requires x >= 0n */
        export function f(x: bigint): bigint { return half(x); }`,
      'src/lib/half.ts': `
        export interface Pair { readonly a: bigint }
        /** @requires x >= 0n */
        export function half(x: bigint): bigint { return x / 2n; }`,
    });
    expect(messages).toEqual([]);
    expect(outputs.map(({ name }) => name).toSorted()).toEqual(['lib/half', 'main']);
    const { f, again } = await load('main');
    expect(f(5n)).toBe(2n);
    expect(() => again(-1n)).toThrow('half.ts:3:23 half precondition failed');
    expect(existsSync(join(dir, 'src/main.js'))).toBe(false);
  });
});

describe('postconditions', () => {
  // The proof trusts the contract of the package, whose implementation is wrong.
  const files = (body: string, contract = 'result >= x') => ({
    'main.ts': `
      import { up } from 'acme';
      /** @ensures larger: result >= x */
      export function f(x: bigint): bigint { return up(x); }`,
    'node_modules/acme/package.json': '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
    'node_modules/acme/index.js': `export const up = (x) => ${body};`,
    'node_modules/acme/index.d.ts': `/** @ensures ${contract} */\nexport declare function up(x: bigint): bigint;`,
  });
  test('a wrong implementation fails its check', async () => {
    const { messages, load } = await build(files('x > 0n ? x + 1n : x - 1n'));
    expect(messages).toEqual([]);
    const { f } = await load();
    expect(f(1n)).toBe(2n);
    expect(() => f(0n)).toThrow(new TypeError('main.ts:3:28 f postcondition failed [larger]'));
  });
  test('a result of another type fails before the clause can convert it', async () => {
    const { f } = await (await build(files('Number(x) + 1'))).load();
    expect(() => f(1n)).toThrow('f invalid result');
  });
  test('a clause reads the fields of an object at entry', async () => {
    const { messages, load } = await build({
      'main.ts': `
        import { touch } from 'acme';
        /** @ensures result === p.v + p.min.v */
        export function before(p: { v: bigint; min: { v: bigint }; on(): void }): bigint {
          const sum = p.v + p.min.v;
          const n = touch(p.min);
          return sum;
        }
        /** @ensures result === p.min.v */
        export function after(p: { min: { v: bigint } }): bigint { const n = touch(p.min); return p.min.v; }`,
      'node_modules/acme/package.json': '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
      'node_modules/acme/index.js': 'export const touch = (p) => ++p.v;',
      'node_modules/acme/index.d.ts':
        '/** @ensures true */\nexport declare function touch(p: { readonly v: bigint }): bigint;',
    });
    expect(messages).toEqual([]);
    const { before, after } = await load();
    expect(before({ v: 1n, min: { v: 2n } })).toBe(3n);
    expect(() => after({ min: { v: 2n } })).toThrow('after postcondition failed');
    expect(() =>
      after({
        min: {
          get v() {
            return 2n;
          },
        },
      }),
    ).toThrow('after invalid argument p.min.v');
  });
  test('a result can be an element of an array of objects, or an array of them', async () => {
    const { messages, load } = await build({
      'main.ts': `
        import { touch } from 'acme';
        interface Item { readonly v: bigint }
        /** @ensures found: result === undefined || result.v > 0n */
        export function hit(items: readonly Item[]): Item | undefined {
          const p = items.find((x) => x.v > 0n);
          const n = items.length > 0 ? touch(items[0].v) : 0n;
          return p;
        }
        /** @ensures all: result.every((r) => r.v > 0n) && result.length <= items.length */
        export function kept(items: readonly Item[]): Item[] {
          const n = items.length > 0 ? touch(items[0].v) : 0n;
          return items.filter((x) => x.v > 0n);
        }`,
      'node_modules/acme/package.json': '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
      // It changes the objects behind the back of the proof.
      'node_modules/acme/index.js': 'export const touch = (v) => (globalThis.touched?.(), v);',
      'node_modules/acme/index.d.ts': '/** @ensures true */\nexport declare function touch(v: bigint): bigint;',
    });
    expect(messages).toEqual([]);
    const { hit, kept } = await load();
    const [low, high] = [{ v: 0n }, { v: 5n }];
    expect(hit([])).toBe(undefined);
    expect(hit([low, high])).toBe(high);
    expect(kept([low, high, high])).toEqual([high, high]);
    const during = (run: () => void, call: () => unknown) => {
      Object.assign(globalThis, { touched: run });
      try {
        return call();
      } finally {
        Object.assign(globalThis, { touched: undefined });
      }
    };
    const item = (): { v: unknown } => ({ v: 5n });
    const one = item();
    expect(() =>
      during(
        () => (one.v = -5n),
        () => hit([one]),
      ),
    ).toThrow('hit postcondition failed [found]');
    const two = item();
    expect(() =>
      during(
        () => (two.v = 5),
        () => hit([two]),
      ),
    ).toThrow('hit invalid result.v');
    const three = item();
    const hidden = {
      get v() {
        return 5n;
      },
    };
    expect(() =>
      during(
        () => Object.defineProperty(three, 'v', Object.getOwnPropertyDescriptor(hidden, 'v')!),
        () => kept([three]),
      ),
    ).toThrow('kept invalid result');
  });
  test('an implementation that the verifier rejects is not compiled', async () => {
    const { messages, outputs } = await build(files('x', 'result >= 0n'));
    expect(messages).toEqual(['Postcondition failed']);
    expect(outputs).toEqual([]);
  });
});

describe('unsupported forms', () => {
  const contract = (tag: string, params = '/** @type {number[]} */ xs') =>
    `/**\n * @returns {int}\n * ${tag}\n */\nexport function f(${params}) { return 0; }`;
  const hint = '. Quantifiers and helpers such as noNaN do not run. Use every or some on an array';
  test.each([
    [
      'a.js',
      contract('@ensures forall(0, 3, (i) => i >= result)'),
      'Unsupported postcondition in checked export f' + hint,
    ],
    ['a.js', contract('@requires noNaN(xs)'), 'Unsupported precondition in checked export f' + hint],
    [
      'a.js',
      contract('@ensures true', '/** @type {ReadonlyMap<string, int>} */ m'),
      'Checked exports require scalar or readonly array parameters',
    ],
    ['a.js', contract('@ensures true', '/** @type {int} */ globalThis'), 'Checked exports cannot shadow globalThis'],
    [
      'a.js',
      contract('@requires xs.every((globalThis) => globalThis > 0)'),
      'Checked exports cannot shadow globalThis',
    ],
    [
      'a.js',
      contract('@ensures true', '/** @type {int} */ __rattlescript_result'),
      'Checked exports cannot shadow __rattlescript_result',
    ],
    [
      'a.mts',
      'export function f(x: bigint): bigint { return x; }',
      'Checked exports support .ts and .js files without JSX',
    ],
    [
      'a.js',
      'export class P {\n/** @param {number} x\n * @returns {number}\n * @requires x > 0\n * @ensures result > 0 */\nid(x) { return x; } }',
      'Checked exports do not support classes. Move the functions to check to a file without classes',
    ],
    [
      'a.ts',
      'export async function f(x: bigint): Promise<bigint> { return x; }',
      'Checked exports do not support async functions. Check it without --checked-exports',
    ],
    [
      'a.ts',
      'export function* f(x: bigint): Generator<bigint> { yield x; }',
      'Unsupported top-level statement: a generator function. Checked functions return one value',
    ],
  ])('%s: %j is rejected', async (name, text, message) => {
    const { messages, outputs } = await build({ [name]: text });
    expect(messages).toEqual([message]);
    expect(outputs).toEqual([]);
  });

  test('an import through an alias', async () => {
    const files = {
      'a.ts': `import { g } from '@/b';\nexport function f(x: bigint): bigint { return g(x); }`,
      'src/b.ts': 'export function g(x: bigint): bigint { return x; }',
    };
    const paths = { '@/*': [join(root, 'p' + count, 'src/*')] };
    const compilerOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, paths };
    const { messages } = await build(files, { compilerOptions });
    expect(messages).toEqual(['Checked exports need relative imports. @/b would load a module without checks']);
  });

  test('two sources with one output, and a build without checks', async () => {
    const f = 'export function f(x: bigint): bigint { return x; }';
    const rts = 'export function g(x: bigint): bigint { return x; }';
    await expect(build({ 'a.ts': f, 'a.rts': rts }, {}, ['a.ts', 'a.rts'])).rejects.toThrow('Duplicate output');
    await expect(build({ 'a.ts': f }, { checkedExports: false })).rejects.toThrow('Other files need checked exports');
  });
});

test('nullable and optional parameters and results', async () => {
  const { messages, load } = await build({
    'nullable.ts': `
/** @requires x === null || x > 0
 * @ensures x === null ? result === undefined : result === x */
export function positive(x: number | null): number | undefined { return x === null ? undefined : x; }
/** @ensures y === undefined ? result === x : result === y */
export function pick(x: bigint, y?: bigint): bigint { return y ?? x; }
/** @ensures n === null || n === undefined ? result === null : Object.is(result, n) */
export function either(n: number | null | undefined): number | null { return n ?? null; }
/** @ensures result === (s ?? 'none') */
export function text(s: string | null = 'x'): string { return s ?? 'none'; }`,
  });
  expect(messages).toEqual([]);
  const { positive, pick, either, text } = await load();
  expect([positive(null), positive(5)]).toEqual([undefined, 5]);
  expect(() => positive(-1)).toThrow('positive precondition failed');
  for (const value of [undefined, 'a']) expect(() => positive(value)).toThrow('invalid argument x');
  expect([pick(1n), pick(1n, 2n), pick(1n, undefined)]).toEqual([1n, 2n, 1n]);
  for (const value of [null, 3]) expect(() => pick(1n, value)).toThrow('invalid argument y');
  expect([either(), either(null), either(NaN), either(-0)]).toEqual([null, null, NaN, -0]);
  expect([text(), text(null), text(undefined)]).toEqual(['x', 'none', 'x']);
});

test('the command writes the output and never replaces a source', () => {
  const dir = write({ 'clamp.js': clamp });
  const cli = (outDir: string) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'packages/cli/src/cli.ts',
        'build',
        '--checked-exports',
        '--outDir',
        outDir,
        join(dir, 'clamp.js'),
      ],
      { encoding: 'utf8' },
    );
  const same = cli(dir);
  expect(same.status).toBe(2);
  expect(same.stderr).toContain('clamp.js would replace a source file');
  // Another name for the same folder, as on a file system that ignores case.
  const link = join(write({ 'other.js': clamp }), 'link');
  symlinkSync(dir, link, 'junction');
  expect(cli(link).stderr).toContain('clamp.js would replace a source file');
  expect(readFileSync(join(dir, 'clamp.js'), 'utf8')).toBe(clamp);
  expect(readFileSync(join(dir, 'clamp.js'), 'utf8')).toBe(clamp);
  expect(cli(join(dir, 'out')).status).toBe(0);
  const run = (call: string) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', `import { clamp } from './out/clamp.js'; ${call}`], {
      cwd: dir,
      encoding: 'utf8',
    });
  expect(run('console.log(clamp(12n, 0n, 10n))').stdout).toBe('10n\n');
  expect(run('clamp(1n, 3n, 0n)').stderr).toContain('clamp.js:7:14 clamp precondition failed');
});
