import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

// A suggested type must be true for the callers, or say when it is, and the check must get further with it.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-number-types-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;
async function check(code: string, ext = 'ts', options = {}) {
  const path = join(root, `n${id++}.${ext}`);
  writeFileSync(path, ext === 'ts' ? `import type { int, float64, uint8 } from '@verifyscript/core';\n${code}` : code);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, messages: diagnostics.map((d) => d.message), hints: diagnostics.map((d) => d.hint) };
}

test.each([
  ['i: number', 'number', 'xs[i]!', ['i']],
  ['i: number', 'number', 'xs[i + 1]!', ['i']],
  ['i: number, j: number', 'number', 'xs[i > 1 ? i - 1 : j * 1]!', ['i', 'j']],
  ['i: number', 'number', 'i | 0', undefined],
  ['i: number', 'int', 'i', ['i']],
  ['i: number', 'string', "'a' + i", ['i']],
  ['i: number, x: number', 'boolean', 'i % 2 === 0', undefined],
  ['i: number, j: number', 'number', 'i % j', ['i', 'j']],
])('suggests int for %s in %s: %s', async (params, result, value, names) => {
  const code = (type: string) =>
    `/** @requires i >= 0 && i < 2 && xs.length === 4 */
    export function f(xs: readonly number[], ${params.replaceAll('number', type)}): ${result} { return ${value}; }`;
  const { messages, hints } = await check(code('number'));
  if (!names) {
    expect(hints).toEqual([]);
    return;
  }
  const hint = `Declare ${names.join(' and ')} as int if ${names.length > 1 ? 'they are' : 'it is'} always whole`;
  expect(hints[0] ?? messages[0]).toContain(hint);
  // The same check does not fail again.
  expect((await check(code('int'))).messages).not.toContain(messages[0]);
});

test('suggests int for the parameter of a method', async () => {
  const code = (type: string) => `export class C {
    constructor() { this.n = 0; }
    /** @param {number[]} xs\n * @param {${type}} i\n * @returns {number}
     * @requires xs.length === 4 && i >= 0 && i < 4\n * @ensures result === 1 || xs[0] !== 1 || i !== 0 */
    at(xs, i) { return xs[i]; }\n}`;
  expect((await check(code('number'), 'js')).hints).toEqual(['Declare i as int if it is always whole']);
  expect((await check(code('int'), 'js')).verified).toEqual(['C.at']);
});

test('names no type that would not help or that the code already has', async () => {
  const bodies = {
    declared: '(xs: readonly number[], i: float64): number { return xs[i]!; }',
    half: '(xs: readonly number[], i: number): number { return xs[i / 2]!; }',
    element: '(xs: readonly number[], i: number): number { return xs[xs[0]!]!; }',
    fraction: '(xs: readonly number[], i: number): number { return xs[i + 0.5]!; }',
  };
  const code = Object.entries(bodies).map(
    ([name, rest]) => `/** @requires xs.length > 9 && i >= 0 && i < 9 */\nexport function ${name}${rest}`,
  );
  const { messages, hints } = await check(code.join('\n'));
  expect(messages.length).toBeGreaterThanOrEqual(4);
  for (const hint of hints) expect(hint ?? '').not.toContain('Declare');
});

test('uses the types of JSDoc', async () => {
  const code = (type: string) =>
    `/**\n * @param {number[]} xs\n * @param {${type}} i\n * @returns {number}\n * @requires i >= 0 && i < 2 && xs.length === 4\n */
    export function at(xs, i) { return xs[i]; }`;
  expect((await check(code('number'), 'js')).hints).toEqual(['Declare i as int if it is always whole']);
  expect((await check(code('int'), 'js')).verified).toEqual(['at']);
  expect((await check(code('float64'), 'js')).hints).toEqual([undefined]);
});

test('suggests the type that a precondition describes if the solver gives up', async () => {
  const limit = { queryResourceLimit: 2000 };
  const claim = (requires: string) =>
    check(
      `/** @requires ${requires}\n * @ensures (x * x + 1) * x > x * x * x - 1 && Math.sqrt(x * x) >= 0 */
      export function f(x: number): number { return x; }`,
      'ts',
      limit,
    );
  for (const [requires, type] of [
    ['Number.isInteger(x) && 0 <= x && x <= 255', 'uint8'],
    ['Number.isInteger(x) && x >= 0 && x < 256', 'uint8'],
    ['Number.isInteger(x) && x >= 0 && x <= 4294967295', 'uint32'],
    ['Number.isSafeInteger(x) && x >= 0', 'NonNegativeInteger'],
    ['Number.isSafeInteger(x)', 'int'],
    ['Number.isInteger(x) && -5 < x && x < 1000', 'int'],
    // Not a safe integer, not whole, and only one side.
    ['Number.isInteger(x)', undefined],
    ['0 <= x && x <= 255', undefined],
    ['Number.isInteger(x) && x >= 0', undefined],
    ['(Number.isInteger(x) || x === 0.5) && 0 <= x && x <= 255', undefined],
  ] as const) {
    const { messages, hints } = await claim(requires);
    expect([requires, messages[0]]).toEqual([requires, expect.stringContaining('resource limit')]);
    expect([requires, hints[0]]).toEqual([
      requires,
      type &&
        `The preconditions say that x is whole. Declare it as ${type}, which can be easier to prove. Use import type { ${type} } from '@verifyscript/core' and write x: ${type}`,
    ]);
  }
});

test('bounded safe integer requirements prove alignment without changing the TypeScript signature', async () => {
  const pad = `/**
 * @requires Number.isSafeInteger(n) && n >= 0 && n <= 4294967295
 * @ensures result >= n
 * @ensures result % 4 === 0
 */
export function pad(n: number): number {
  return Math.ceil(n / 4) * 4;
}`;
  expect((await check(pad)).verified).toEqual(['pad']);
  expect((await check(pad.replace(' * @ensures result % 4 === 0', ''))).verified).toEqual(['pad']);
  expect((await check(pad.replace('Math.ceil', 'Math.floor'))).messages).toEqual(['Postcondition failed']);
  expect((await check(pad.replace('% 4', '% 8'))).messages).toEqual(['Postcondition failed']);
  for (const guard of ['(Number.isSafeInteger(n) || n === 0.5)', 'Number.isFinite(n)']) {
    expect((await check(pad.replace('Number.isSafeInteger(n)', guard))).verified).toEqual([]);
  }
});
