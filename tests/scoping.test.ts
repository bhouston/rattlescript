import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  compile,
  createVerificationSession,
  reviewContracts,
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  verifyWithTests,
  type ContractSummary,
} from '../packages/core/src/index.js';

// Names follow the scoping rules of TypeScript. A call matched to a function of
// the same name elsewhere would assume a contract that the real callee lacks.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-scoping-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function project(files: Record<string, string>) {
  const root = join(dir, String(++count));
  return Object.entries(files).map(([name, text]) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  });
}
async function check(files: Record<string, string>, options = {}) {
  const { verified, diagnostics } = await verify(
    project(files).filter((path) => !path.includes('node_modules')),
    options,
  );
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}
const claim = (name: string, body: string, ensures: string, parameters = '') =>
  `/** @ensures ${ensures} */\nexport function ${name}(${parameters}): number { ${body} }\n`;

test('private helpers of the same name belong to their files', async () => {
  const volume = `function clamp(x: number): number { return Math.min(Math.max(x, 0), 1); }
${claim('volume', 'return Number.isNaN(x) ? 0 : clamp(x);', '0 <= result && result <= 1', 'x: number')}`;
  const player = (low: number) => `import { volume } from './volume.js';
function clamp(x: number): number { return Math.min(Math.max(x, -1), 1); }
${claim('pan', 'return Number.isNaN(x) ? 0 : clamp(x);', `${low} <= result && result <= 1`, 'x: number')}
${claim('level', 'return volume(x);', '0 <= result && result <= 1', 'x: number')}`;
  const verified = ['clamp (player.ts)', 'clamp (volume.ts)', 'level', 'volume'];
  expect(await check({ 'volume.ts': volume, 'player.ts': player(-1) })).toEqual({
    verified: [...verified, 'pan'].toSorted(),
    messages: [],
  });
  expect(await check({ 'volume.ts': volume, 'player.ts': player(0) })).toEqual({
    verified,
    messages: ['Postcondition failed'],
  });
});

// `value` is 1 in one file and 2 in the other, and `f` claims a result.
const one = claim('value', 'return 1;', 'result === 1');
const two = claim('value', 'return 2;', 'result === 2');
const use = (result: number, call = 'value()') => claim('f', `return ${call};`, `result === ${result}`);
test.each<[string, (result: number) => Record<string, string>]>([
  ['its own function', (n) => ({ 'a.ts': one, 'b.ts': `import { g } from './c.js';\n${two}${use(n)}`, 'c.ts': cc })],
  [
    'an import',
    (n) => ({ 'a.ts': one, 'b.ts': two, 'c.ts': `import { value } from './b.js';\n${use(n)}`, 'd.ts': link }),
  ],
  [
    'a renamed import',
    (n) => ({ 'a.ts': two, 'b.ts': `import { value as other } from './a.js';\n${one}${use(n, 'other()')}` }),
  ],
  [
    'an import renamed to the name of another function',
    (n) => ({
      'a.ts': `${one}${claim('second', 'return 2;', 'result === 2')}`,
      'b.ts': `import { second as value } from './a.js';\n${use(n)}`,
    }),
  ],
  [
    'swapped imports',
    (n) => ({
      'a.ts': `${claim('x', 'return 1;', 'result === 1')}${claim('y', 'return 2;', 'result === 2')}`,
      'b.ts': `import { x as y, y as x } from './a.js';\n${use(n, 'x() + 0 * y()')}`,
    }),
  ],
  [
    'arrow functions',
    (n) => ({
      'a.ts': '/** @ensures result === 1 */\nexport const value = (): number => 1;',
      'b.ts': `import { value as v } from './a.js';\n/** @ensures result === 2 */\nconst value = (): number => 2;\n${use(n, 'value() + 0 * v()')}`,
    }),
  ],
])('a call means %s', async (_name, files) => {
  const right = await check(files(2));
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  const wrong = await check(files(1));
  expect(wrong.messages[0]).toContain('Postcondition failed');
  expect(wrong.verified).not.toContain('f');
});
const cc = `import { value } from './a.js';\n${claim('g', 'return value();', 'result === 1')}`;
const link = `import { value } from './a.js';\nimport { f } from './c.js';\n${claim('h', 'return value() + f();', 'result === 3')}`;

test('a local or parameter that hides a function cannot be called as that function', async () => {
  const hidden = `import type { IncreasingBigInt } from '@verifyscript/core';
function value(n: bigint): bigint { return n + 5n; }
/** @ensures result === n + 5n */
function f(value: IncreasingBigInt, n: bigint): bigint { return value(n); }`;
  expect(await check({ 'a.ts': hidden })).toEqual({ verified: ['value'], messages: ['Postcondition failed'] });
  const local = `function value(): number { return 5; }
export function f(): number { const value = 1; return value(); }`;
  expect((await check({ 'a.ts': local })).verified).toEqual([]);
});

test('each file has its own constants, record types and refinements', async () => {
  const file = (limit: number, field: string, ensures: string) => `
interface Box { readonly ${field}: number }
const LIMIT = ${limit};
/** @requires box.${field} === LIMIT\n * @ensures ${ensures} */
export function read${limit}(box: Box): number { return box.${field} + LIMIT; }`;
  const files = (n: number) => ({
    'a.ts': file(1, 'x', 'result === 2'),
    'b.ts': `import { read1 } from './a.js';\n${file(3, 'y', `result === ${n}`)}
export function g(): number { return read1({ x: 1 }); }`,
  });
  expect(await check(files(6))).toEqual({ verified: ['g', 'read1', 'read3'], messages: [] });
  expect(await check(files(2))).toEqual({ verified: ['g', 'read1'], messages: ['Postcondition failed'] });

  const native = (bound: string, n: string) => `spec function valid(x: bigint): boolean { return x > ${bound}; }
type Age = bigint where valid;
function f(x: Age): bigint ensures result > ${n}; { return x; }
`;
  const linked = (n: string) => ({
    'a.vts': `export spec function linked(): boolean { return true; }\n${native('10n', '10n')}`,
    'b.vts': `import { linked } from './a.vts';\n${native('0n', n)}`,
  });
  const verified = ['f (a.vts)', 'linked', 'valid (a.vts)', 'valid (b.vts)'];
  expect(await check(linked('0n'))).toEqual({ verified: [...verified, 'f (b.vts)'].toSorted(), messages: [] });
  expect(await check(linked('10n'))).toEqual({ verified, messages: ['Postcondition failed'] });
});

test('a refinement can have an imported or renamed predicate, or the name of a library type', async () => {
  const files = (n: string) => ({
    'a.vts': 'export spec function valid(x: bigint): boolean { return x > 5n; }',
    'b.vts': `import { valid as big } from './a.vts';
spec function valid(x: bigint): boolean { return x > 0n; }
type Date = bigint where big;
function f(x: Date): bigint ensures result > ${n}; { return x; }
function g(x: bigint): bigint requires valid(x); { return f(x); }`,
  });
  const verified = ['f', 'valid (a.vts)', 'valid (b.vts)'];
  // The precondition of g is weaker than the refinement.
  expect(await check(files('5n'))).toEqual({ verified, messages: ['Precondition failed calling f'] });
  expect((await check(files('6n'))).messages).toContain('Postcondition failed');
  const local = `type Age = bigint where valid;
spec function valid(x: bigint): boolean { return x > 0n; }
function f(valid: Age): bigint ensures result > 0n; { return valid; }`;
  expect((await check({ 'c.vts': local })).verified).toContain('f');
});

test('a library function never takes the contract of a function in another file', async () => {
  const library = (call: string) => ({
    'a.ts': `${one}/** @ensures result === 1 */\nexport function parseInt(x: string): number { return 1; }
/** @ensures result === 'a' */\nexport function String(x: number): string { return 'a'; }
/** @ensures result === 'a' */\nexport function own(): string { return String(1); }`,
    'b.ts': `import { value } from './a.js';\n/** @ensures result */\nexport function f(): boolean { return value() === 1 && ${call}; }`,
  });
  const verified = ['String', 'own', 'parseInt', 'value'];
  expect((await check(library('true'))).verified).toEqual([...verified, 'f'].toSorted());
  for (const call of ["parseInt('2') === 1", "String(1) === 'a'"])
    expect((await check(library(call))).verified).toEqual(verified);
});

test('a repeated name in one scope is an error', async () => {
  for (const source of [
    'function f(): number { return 1; }\nfunction f(): number { return 1; }',
    'function f(): number { return 1; }\nconst f = (): number => 1;',
    'export function f(x: number): number { const x = 1; return x; }',
    'export function f(x: number): number { const y = 1; const y = 2; return y; }',
    // A clause moves the body into a block, which must not make the local legal.
    'const LIMIT = 1;\n/** @ensures result === LIMIT */\nexport function f(x: number): number { const x = 1; const LIMIT = 2; return x; }',
  ])
    expect(await check({ 'a.ts': source, 'b.ts': one })).toMatchObject({ verified: ['value'] });
  const native = 'const L = 1;\nfunction f(x: int): int ensures result === L; { const x = 1; const L = 2; return x; }';
  expect((await check({ 'a.vts': native })).verified).toEqual([]);
});

test('scripts share a scope, so a repeated function there is an error', async () => {
  const report = await check(
    {
      'a.js': '/** @returns {number}\n * @ensures result === 1 */\nfunction value() { return 1; }',
      'b.js': '/** @returns {number} */\nfunction value() { return 2; }',
      'c.js': '/** @returns {number}\n * @ensures result === 1 */\nfunction f() { return value(); }',
    },
    { compilerOptions: { moduleDetection: 1 } },
  );
  expect(report.verified).not.toContain('f');
});

test('contracts see module names that the body hides', async () => {
  const js = (n: number) => `const LIMIT = 5;
/** @param {number} x
 * @returns {number}
 * @requires x === LIMIT
 * @ensures result === ${n} * LIMIT */
export function f(x) { const LIMIT = 2, y = x * LIMIT; { return y; } }`;
  expect(await check({ 'a.js': js(2) })).toEqual({ verified: ['f'], messages: [] });
  const [path] = project({ 'a.js': js(3) });
  const failed = await verify([path!]);
  expect(failed.diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 5, column: 13 }]);
  // Positions after the added brace still point at the source.
  const [late] = project({ 'a.js': js(2).replace('return y;', 'return y / 0 === 1;') });
  expect((await verify([late!])).diagnostics[0]).toMatchObject({ line: 6 });

  const vts = (n: number) => `const LIMIT = 5;
export function f(x: int): int
  requires x === LIMIT;
  ensures result === ${n} * LIMIT;
{ const y = x, LIMIT = 2; if (y === 7) { return 0; } return y * LIMIT; }
export function g(n: bigint): bigint requires n > 0n && n < 9n; ensures result === n;
{
  let i = 0n;
  while (i < n) invariant 0n <= i && i <= n; decreases n - i;
  { const j = i + 1n; const n = 20n; i = j; }
  return i;
}`;
  const verified = ['f', 'g'];
  expect(await check({ 'a.vts': vts(2) })).toEqual({ verified, messages: [] });
  expect(await check({ 'a.vts': vts(3) })).toEqual({ verified: ['g'], messages: ['Postcondition failed'] });
  const built = await compile(project({ 'a.vts': vts(2) }));
  expect(built.diagnostics).toEqual([]);
  const { f } = await import('data:text/javascript,' + encodeURIComponent(built.outputs[0]!.javascript));
  expect(f(5)).toBe(10);
});

test('a parameter or local can have the name of the function', async () => {
  const cases: [string, (op: string) => string][] = [
    ['a.ts', (op) => `/** @ensures result ${op} f */\nexport function f(f: number): number { return f; }`],
    [
      'a.js',
      (op) =>
        `/** @param {bigint} f\n * @returns {bigint}\n * @ensures result ${op} f */\nexport function f(f) { return f; }`,
    ],
    ['a.ts', (op) => `/** @ensures result ${op} 1 */\nexport function f(): number { const f = 1; return f; }`],
  ];
  for (const [name, source] of cases) {
    const options = { numericMode: 'safe-integer' };
    expect(await check({ [name]: source('===') }, options)).toEqual({ verified: ['f'], messages: [] });
    expect((await check({ [name]: source('!==') }, options)).messages).toEqual(['Postcondition failed']);
  }
});

test('the contract word result cannot hide a parameter, and an explicit result can', async () => {
  const tag = '/** @ensures result === 1 */\nexport function f(result: number): number { return 1; }';
  expect((await verify(project({ 'a.ts': tag }))).diagnostics).toMatchObject([
    {
      line: 2,
      column: 19,
      message: 'Rename the parameter result or use ensures with a different name for the return value',
    },
  ]);
  const named = (op: string) => `import {ensures} from '@verifyscript/core';
export const getSignature = (name: string, result: string) => {
  ensures((value: string) => value ${op} result + name);
  return result + name;
};`;
  expect(await check({ 'a.ts': named('===') })).toEqual({ verified: ['getSignature'], messages: [] });
  expect((await verify(project({ 'a.ts': named('!==') }))).diagnostics).toMatchObject([
    {
      line: 3,
      message: 'Postcondition failed',
      counterexample: { name: expect.any(String), result: expect.any(String) },
    },
  ]);
  const explicit = (n: number) => `import { ensures, requires } from '@verifyscript/core';
export function f(x: number): number { requires(x === 1); ensures((x: number) => x === ${n}); return x + 1; }`;
  expect(await check({ 'a.ts': explicit(2) })).toEqual({ verified: ['f'], messages: [] });
  expect(await check({ 'a.ts': explicit(1) })).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('a quantifier or callback parameter can shadow a parameter', async () => {
  const source = (ensures: string) => `import { ensures, forall, requires } from '@verifyscript/core';
export function f(xs: readonly bigint[], i: number): boolean {
  requires(i === 7 && xs.length === 2);
  requires(forall(0, 2, (i: number) => xs[i] > 0n));
  ensures((r: boolean) => ${ensures});
  return xs.every((xs, i) => xs > 0n && i < 2);
}`;
  expect(await check({ 'a.ts': source('r && i === 7') })).toEqual({ verified: ['f'], messages: [] });
  expect(await check({ 'a.ts': source('r && i < 2') })).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('a session checks a caller again when its name resolves to another function', async () => {
  const user = (from: string) => `import { value } from './${from}.js';\n${use(1)}`;
  const files = project({ 'a.ts': one, 'b.ts': two, 'c.ts': user('a') });
  const session = createVerificationSession();
  const names = async () => (await session.verify(files)).verified.toSorted();
  const values = ['value (a.ts)', 'value (b.ts)'];
  expect(await names()).toEqual(['f', ...values]);
  expect((await session.verify(files)).reused).toBe(3);
  writeFileSync(files[2]!, user('b'));
  expect(await names()).toEqual(values);
  writeFileSync(files[2]!, user('a'));
  expect(await names()).toEqual(['f', ...values]);
  // The imported names swap their contracts.
  writeFileSync(files[0]!, two);
  writeFileSync(files[1]!, one);
  expect(await names()).toEqual(values);
  // A function of its own hides nothing once the import is gone.
  writeFileSync(files[2]!, `${one}${use(1)}`);
  expect(await names()).toEqual(['f', ...values, 'value (c.ts)']);
  // The same name alone in the run is a new proof, and never the old one.
  writeFileSync(files[2]!, `${two}${use(1)}`);
  expect((await session.verify([files[2]!])).verified).toEqual(['value']);
});

test('reports give enough of the path to tell files apart', async () => {
  const files = project({ 'x/lib/a.ts': one, 'y/lib/a.ts': two, 'b.ts': claim('value', 'return 3;', 'result === 4') });
  const summaries: ContractSummary[] = [];
  const report = await verifyWithAssumptions(files, { onSummary: (s) => summaries.push(s) });
  const names = ['value (x/lib/a.ts)', 'value (y/lib/a.ts)'];
  expect(report.verified).toEqual(names);
  expect(report.assumptions.map((a) => a.name)).toEqual(names);
  expect(summaries.map((s) => s.name)).toEqual(names);
  const review = await reviewContracts(files.slice(0, 2));
  expect(new Set(review.review.map((r) => r.name))).toEqual(new Set(names));
});

test('methods and isolated functions of the same name name their files', async () => {
  const js = (n: number) => `/** @returns {number}\n * @ensures result === ${n} */
export function value() { return ${n}; }
export class C {
  constructor() { /** @type {number} */ this.n = 1; }
  /** @returns {number}\n   * @reads this.n\n   * @ensures Object.is(result, this.n) */
  get() { return this.n; }
}`;
  const files = project({ 'a.js': js(1), 'b.js': js(2) });
  const report = await verifyWithAssumptions(files, { isolated: true });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['C.get (a.js)', 'C.get (b.js)', 'value (a.js)', 'value (b.js)']);
  expect(report.assumptions.find((a) => a.name === 'C.get (a.js)')?.fields).toBeDefined();
  expect(report.assumptions.find((a) => a.name === 'C.get (a.js)')?.permissions).toBeDefined();
  const plain = js(1).replaceAll(/\n +\* @reads this\.n/g, '');
  const typed = plain
    .slice(plain.indexOf('export class'))
    .replace('constructor() { /** @type {number} */ this.n = 1; }', 'n: number = 1;')
    .replaceAll('() {', '(): number {');
  const classes = await verify(project({ 'a.ts': typed, 'b.js': plain }));
  expect(classes).toMatchObject({ diagnostics: [] });
  expect(classes.verified.toSorted()).toEqual(['C.get (a.ts)', 'C.get (b.js)', 'value']);
});

test('a $ in a path does not make a function look like a method', async () => {
  const js = (parameter: string, body: string) =>
    `/** @param {${parameter}} x\n * @returns {number}\n * @ensures result === ${body} */\nexport function value(x) { return ${body}; }`;
  const array = js('readonly number[]', 'x.length + 1');
  const names = ['value ($a.js)', 'value (b.js)'];
  const options = { isolated: true };
  expect(await check({ '$a.js': array, 'b.js': array }, options)).toEqual({ verified: names, messages: [] });
  const scalar = js('boolean', '1');
  const { review } = await reviewContracts(project({ '$a.js': scalar, 'b.js': scalar }), options);
  expect(new Set(review.map((r) => r.name))).toEqual(new Set(names));
});

test('isolated mode rechecks a method when only its field permissions change', async () => {
  const js = (tag: string) => `export class C {
  constructor() { /** @type {number} */ this.n = 1; }
  /** @returns {number}${tag}\n   * @ensures Object.is(result, this.n) */
  get() { return this.n; }
}`;
  const files = project({ 'a.js': js(''), 'b.js': js('') });
  const session = createVerificationSession();
  await session.verify(files, { isolated: true });
  writeFileSync(files[0]!, js('\n   * @reads this.n'));
  expect(await session.verify(files, { isolated: true })).toMatchObject({ checked: 1, reused: 1 });
});

test('generated tests and checked exports use the declared name', async () => {
  const failing = claim('value', 'return x;', 'result === 1', 'x: number');
  const files = project({ 'a.ts': failing, 'b.ts': one });
  const { tests } = await verifyWithTests(files, join(dirname(files[0]!), 'out.mjs'));
  expect(tests).toContain('import { "value" as subject0 } from "./a.ts";');

  const native = (n: number, extra = '') =>
    `${extra}export function value(xs: readonly bigint[]): int requires xs.length === ${n} && xs.every((xs) => xs > 0n); { return ${n}; }`;
  const link_ = "import { linked } from './a.vts';\n";
  const built = await compile(
    project({
      'a.vts': native(1, 'export spec function linked(): boolean { return true; }\n'),
      'b.vts': native(2, link_),
    }),
    { checkedExports: true },
  );
  expect(built.diagnostics).toEqual([]);
  for (const [i, output] of built.outputs.entries()) {
    const { value } = await import('data:text/javascript,' + encodeURIComponent(output.javascript));
    expect(output.arrayScans).toEqual(['value.xs']);
    expect(value(Array(i + 1).fill(1n))).toBe(i + 1);
    expect(() => value(Array(2 - i).fill(1n))).toThrow('value precondition failed');
    expect(() => value(Array(i + 1).fill(0n))).toThrow('value precondition failed');
  }
});

test('messages and evidence show names as the source spells them', async () => {
  const loop = (step: string) => `import { ensures } from '@verifyscript/core';
export function f(n: bigint): bigint {
  ensures((r: bigint) => r === 0n);
  { let n = 0n; const k = 3n; { const k = 5n; while (n < k) { n += ${step}; } } }
  return ${step === '1n' ? '0n' : 'n'};
}`;
  const [good] = project({ 'a.ts': loop('1n') });
  const { evidence } = await verifyWithEvidence([good!]);
  const text = JSON.stringify(evidence);
  expect(text).toContain('inferred (0n <= n || start < 0n) && (n <= k || n === start)');
  expect(text).toContain('inferred k - n');
  expect(text).not.toMatch(/#\d/);
  const stuck = `import { decreases, invariant } from '@verifyscript/core';
export function f(n: bigint): bigint { { let n = 0n; while (n < 5n) { invariant(n < 3n); decreases(5n - n); n += 1n; } } return n; }`;
  const [bad] = project({ 'a.ts': stuck });
  const [failure] = (await verify([bad!])).diagnostics;
  expect(Object.keys(failure!.counterexample!)).toEqual(['n', 'n (iteration start)', 'n (iteration end)']);
  const fold = `export function f(a: readonly number[], s: number): number {
  const total = a.reduce((s, x) => s + 1, 0);
  return total;
}`;
  const messages = (await check({ 'a.ts': fold }, { numericMode: 'safe-integer' })).messages.join('\n');
  expect(messages).toContain('Nothing is known about s until');
});

test('isolated mode rejects shadowing that a projection could confuse', async () => {
  const source = (body: string) => `/** @param {readonly int[]} xs
 * @param {int} x
 * @returns {number}
 * @requires xs.length > 0 */
export function f(xs, x) { ${body} }`;
  for (const body of [
    'for (const x of xs) { return x; } return 0;',
    'return xs.findIndex((x) => x > 0);',
    'return xs.reduce((x, y) => 1, 0);',
    'return xs.findIndex((y) => { const xs = y; return xs > 0; });',
    '{ const x = [1]; return x[0]; }',
    '{ const xs = 1; return xs; }',
  ]) {
    const report = await check({ 'a.js': source(body) }, { isolated: true });
    expect(report, body).toMatchObject({ verified: [], messages: [expect.stringContaining('in isolated mode')] });
    expect((await check({ 'a.js': source(body) })).verified, body).toEqual(['f']);
  }
});

test('a package function never swaps with a function of the project or of another package', async () => {
  const pack = (n: number) => `/** @ensures result === ${n} */\nexport declare function value(): number;`;
  const packages = { 'node_modules/acme/index.d.ts': pack(3), 'node_modules/zeta/index.d.ts': pack(4) };
  const files = ([own, renamed, other, imported]: number[]) => ({
    ...packages,
    'a.ts': `import { value as other } from 'acme';\n${one}
${claim('f', 'return value();', `result === ${own}`)}${claim('g', 'return other();', `result === ${renamed}`)}`,
    // This file means zeta by the names of a project function and of acme's function.
    'b.ts': `import { value as g } from 'zeta';\nimport { value } from 'acme';\nimport { f } from './a.js';
${claim('h', 'return g();', `result === ${other}`)}${claim('k', 'return value() + 0 * f();', `result === ${imported}`)}`,
    'c.ts': two,
  });
  const values = ['value (a.ts)', 'value (c.ts)'];
  expect(await check(files([1, 3, 4, 3]))).toEqual({ verified: ['f', 'g', 'h', 'k', ...values], messages: [] });
  for (const wrong of [
    [2, 4, 3, 4],
    [3, 1, 1, 1],
    [4, 2, 2, 2],
  ]) {
    const report = await check(files(wrong));
    expect(report.verified).toEqual(values);
    expect(report.messages).toHaveLength(4);
  }
});

test('a skipped component never stands for a checked function of the same name', async () => {
  const jsx = `export namespace JSX { interface Element { type: string } interface IntrinsicElements { [name: string]: object } }`;
  const files = (from: string) => ({
    'node_modules/react/jsx-runtime.d.ts': jsx,
    'a.tsx': `export function Total() { return <p />; }
export const Row = () => <p />;
${claim('part', 'return 1;', 'result === 1')}`,
    'b.ts': `import { part } from './a.js';
${claim('Total', 'return 1;', 'result === 1')}${claim('Row', 'return part();', 'result === 1')}`,
    'c.ts': `import { Total } from './${from}.js';\nimport { part } from './a.js';
${claim('f', 'return part() * Total();', 'result === 1')}`,
  });
  const options = { compilerOptions: { jsx: 4, types: [] } };
  const good = await check(files('b'), options);
  expect(good).toEqual({ verified: ['Row (b.ts)', 'Total (b.ts)', 'f', 'part'], messages: [] });
  expect((await check(files('a'), options)).verified).not.toContain('f');
});

test('built files keep the contracts and numeric types of their own functions', async () => {
  const files = project({
    'a.vts': `export spec function linked(): boolean { return true; }
export function step(x: int): int requires x < 5; ensures result === x + 1; { return x + 1; }`,
    'b.vts': `import { linked } from './a.vts';
export function step(x: bigint): bigint requires x > 7n; ensures result === x - 1n; { return x - 1n; }`,
  });
  const { diagnostics, outputs } = await compile(files, { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const [a, b] = outputs.map((o) => o.declarations);
  expect(a).toContain('@requires x < 5');
  expect(a).toContain('{int}');
  expect(a).not.toContain('7n');
  expect(b).toContain('@requires x > 7n');
  expect(b).not.toMatch(/x < 5|\{int\}/);
  const [first, second] = await Promise.all(
    outputs.map((o) => import('data:text/javascript,' + encodeURIComponent(o.javascript))),
  );
  expect([first.step(4), second.step(8n)]).toEqual([5, 7n]);
  expect(() => first.step(5)).toThrow('step precondition failed');
  expect(() => second.step(7n)).toThrow('step precondition failed');
});

test('a built plain number gets the numeric mode of its own function', async () => {
  const files = project({
    'a.vts': `export spec function linked(): boolean { return true; }
export function same(x: number): number { return x; }`,
    'b.vts': `import { linked } from './a.vts';
export function same(x: number, y: float64): number { return x; }`,
  });
  const { diagnostics, outputs } = await compile(files, { numericMode: 'safe-integer' });
  expect(diagnostics).toEqual([]);
  expect(outputs.map((o) => /@param \{int\} x/.test(o.declarations))).toEqual([true, false]);
});
