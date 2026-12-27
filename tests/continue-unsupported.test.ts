import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-continue-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(name: string, source: string) {
  const file = join(dir, name);
  writeFileSync(file, source);
  return file;
}

const mixed = `
/**
 * @param {number} x
 * @returns {number}
 * @requires x >= 0 && x < 100
 * @ensures result >= 1
 */
export function inc(x) {
  return x + 1;
}

/**
 * @param {readonly number[]} xs
 * @returns {number}
 */
export function total(xs) {
  let s = 0;
  for (const i in xs) s += xs[i];
  return s;
}
`;

test('checks supported functions next to an unsupported one and still fails', async () => {
  const file = write('mixed.js', mixed);
  const report = await verify([file]);
  expect(report.verified).toEqual(['inc']);
  expect(report.diagnostics.map((d) => [d.line, d.message])).toEqual([
    [18, expect.stringContaining('for...in is unsupported')],
  ]);
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', file], {
    encoding: 'utf8',
  });
  expect(cli.status).toBe(1);
  expect(cli.stdout).toContain('✓ inc');
});

test('skips inert unsupported arrows without trusting their callers', async () => {
  const file = write(
    'arrows.ts',
    `export const unsupported: <T>(x: bigint) => bigint = (x) => x + 1n;
     export const asyncArrow = async (x: bigint): Promise<bigint> => x;
     export function caller(x: bigint): bigint { return unsupported(x); }
     export function independent(x: bigint): bigint { return x; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['independent']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('The checker cannot read the types of unsupported'),
    expect.stringContaining('Unsupported top-level statement'),
    'Only direct calls to verified functions are supported',
  ]);
});

test('an effectful initializer next to an unsupported arrow does not stop the other functions', async () => {
  const file = write(
    'effectful-arrow.ts',
    `const unsupported: <T>(x: bigint) => bigint = (x) => x, effect = Date.now();
     export function independent(x: bigint): bigint { return x; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['independent']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('The checker cannot read the types of unsupported'),
  ]);
});

test('an imported unsupported arrow cannot be trusted by its caller', async () => {
  write('unsupported-arrow.ts', 'export const unchecked: <T>(x: bigint) => bigint = (x) => x + 1n;');
  const file = write(
    'arrow-caller.ts',
    `import { unchecked } from './unsupported-arrow.js';
     export function caller(x: bigint): bigint { return unchecked(x); }
     export function independent(x: bigint): bigint { return x; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['independent']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('The checker cannot read the types of unchecked'),
    'Only direct calls to verified functions are supported',
  ]);
});

test('failFast restores the whole-module rejection', async () => {
  const file = write('fast.js', mixed);
  expect(await verify([file], { failFast: true })).toEqual({
    verified: [],
    unchecked: 2,
    diagnostics: [
      expect.objectContaining({
        line: 18,
        message: expect.stringContaining('for...in is unsupported'),
      }),
    ],
  });
  const cli = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', '--fail-fast', '--json', file],
    { encoding: 'utf8' },
  );
  expect(cli.status).toBe(1);
  expect(JSON.parse(cli.stdout).verified).toEqual([]);
});

test('reports how many functions were skipped when the module is rejected', async () => {
  const file = write(
    'module-errors.ts',
    `const bad: string = 1;
     namespace AlsoBad {}
     export function first(x: number): number { return x; }
     export const second = (x: number): number => x;`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.unchecked).toBe(2);
  expect(report.diagnostics).toHaveLength(2);
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', file], {
    encoding: 'utf8',
  });
  expect(cli.status).toBe(1);
  expect(cli.stdout).toContain('2 not checked');
});

test('counts skipped functions when a TypeScript error blocks the module', async () => {
  const file = write(
    'type-error.ts',
    `export function good(x: number): number { return x; }
     export function bad(): number { return 'wrong'; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.unchecked).toBe(2);
  expect(report.diagnostics.some((d) => d.message.includes('TS2322'))).toBe(true);
});

test.each([
  ['const first = Date.now(), second = Math.random();', 'is a module constant whose value is unknown here'],
  ['let first = Date.now(), second = Math.random();', 'is a module variable that can change'],
])('reports each use of an unknown binding: %s', async (declaration, message) => {
  const file = write(
    'multiple-bindings.ts',
    `${declaration}\nexport function firstFunction(): number { return first; }\nexport function secondFunction(): number { return second; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => [d.line, d.message])).toEqual([
    [2, expect.stringContaining('first ' + message)],
    [3, expect.stringContaining('second ' + message)],
  ]);
});

test('reports TypeScript errors alongside a malformed JSDoc contract', async () => {
  const file = write(
    'jsdoc-and-type-error.ts',
    `/** @ensure result > 0 */
     export function first(): number { return 1; }
     export function second(): number { return 'wrong'; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.unchecked).toBe(2);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Unknown contract tag @ensure. Did you mean @ensures?',
    expect.stringContaining('TS2322'),
  ]);
});

test('counts functions in a JavaScript module rejected before isolated projection', async () => {
  const file = write(
    'isolated-jsdoc-error.js',
    `/** @ensure result > 0 */
     export function first() { return 1; }
     export function second() { return 2; }
     class Unmodeled { constructor() { this.dynamic = this.missing; } }`,
  );
  const report = await verify([file], { isolated: true });
  expect(report.verified).toEqual([]);
  expect(report.unchecked).toBe(2);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Unknown contract tag @ensure. Did you mean @ensures?']);
});

// If the callee were trusted, its postcondition would prove the caller.
const callee = `import { requires, ensures } from '@rattlescript/core';
function broken(n: bigint): bigint {
  ensures((r: bigint) => r > 0n);
  let s = 0n;
  do { s = n; } while (false);
  return s;
}
function caller(n: bigint): bigint {
  ensures((r: bigint) => r > 0n);
  return broken(n);
}
function independent(n: bigint): bigint {
  requires(n >= 0n);
  ensures((r: bigint) => r > n);
  return n + 1n;
}
`;

test('never trusts the contract of an unsupported callee', async () => {
  const report = await verify([write('callee.ts', callee)]);
  expect(report.verified).toEqual(['independent']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('Unsupported statement: DoStatement'),
    'Unverified callee broken',
  ]);
  expect(report.diagnostics[0].line).toBe(5);
});

test('treats a mutual recursion group with an unsupported member as unverified', async () => {
  const report = await verify([
    write(
      'group.ts',
      `import { requires, ensures, decreases } from '@rattlescript/core';
function even(n: bigint): boolean {
  requires(n >= 0n);
  decreases(n);
  return n === 0n ? true : odd(n - 1n);
}
function odd(n: bigint): boolean {
  requires(n >= 0n);
  decreases(n);
  do { n = n; } while (false);
  return n === 0n ? false : even(n - 1n);
}
function client(): boolean { return even(4n); }
`,
    ),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).slice(1)).toEqual([
    'Unverified callee odd',
    'Unverified callee even',
  ]);
});

test('reports classes and statements without a contract, and checks the functions beside them', async () => {
  const fn = `export function one(): bigint { return 1n; }\n`;
  const skipped = await verify([
    write(
      'inert.ts',
      fn +
        'interface Shape extends Object { x: number }\ntype Pair = [number, number];\nclass Box { y = 0; get v() { return 1; } }\n',
    ),
  ]);
  expect(skipped.verified).toEqual(['one']);
  expect(skipped.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('Unsupported top-level class')]);
  for (const inert of ['class Base {}\nclass Child extends Base {}', 'class Counter { static count = 1; }']) {
    const report = await verify([write('fields.ts', fn + inert + '\n')]);
    expect(report).toMatchObject({ verified: ['one'], diagnostics: [], unchecked: inert.split('\n').length });
  }
  for (const statement of ["class Keyed { ['k']() { return 1; } }", 'Date.now();']) {
    const report = await verify([write('effect.ts', fn + statement + '\n')]);
    expect(report.verified).toEqual(['one']);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  }
});

test('build emits nothing while any function is unsupported', async () => {
  const file = write(
    'mixed.rts',
    `export function one(): bigint
{
  return 1n;
}
export function total(xs: bigint[]): bigint
{
  xs.pop();
  let s = 0n;
  for (const i in xs) s += xs[i];
  return s;
}
`,
  );
  const report = await compile([file]);
  expect(report.verified).toEqual(['one']);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(report.outputs).toEqual([]);
});

test('incremental sessions never cache an unsupported function', async () => {
  const file = write('session.js', mixed);
  const session = createVerificationSession();
  await session.verify([file]);
  const again = await session.verify([file]);
  expect(again.verified).toEqual(['inc']);
  expect(again.diagnostics).toHaveLength(1);
  expect(again.reused).toBe(1);
});

test('fail-fast rejects every function after an unsupported statement', async () => {
  const file = write(
    'failfast.ts',
    `Date.now();
     export function good(): number { return 1; }
     export function other(): number { return 2; }`,
  );
  const report = await verify([file], { failFast: true });
  expect(report.verified).toEqual([]);
  expect(report.unchecked).toBe(2);
  expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('ExpressionStatement')]);
});

test('a malformed function annotation rejects isolated methods in the same module', async () => {
  const file = write(
    'isolated-invalid-with-class.js',
    `/** @ensure result > 0 */
     export function invalid() { return 1; }
     export class Box {
       /** @ensures result === this.x */
       read() { return this.x; }
     }`,
  );
  for (const failFast of [false, true]) {
    const report = await verify([file], { isolated: true, failFast });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.some((d) => d.message.includes('Unknown contract tag @ensure'))).toBe(true);
    expect(report.unchecked).toBeGreaterThanOrEqual(1);
  }
});
