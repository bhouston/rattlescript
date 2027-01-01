import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-dynamic-constructor-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string, ext = '.js') {
  const path = join(dir, 'array' + ++id + ext);
  writeFileSync(path, body);
  return verify([path]);
}

const example = `/**
 * @param {any} array
 * @returns {unknown}
 * @ensures result !== undefined
 */
export function empty(array) {
  return new array.constructor(0);
}
`;
test('a dynamic constructor can throw but returns an object on success', async () => {
  expect(await check(example)).toMatchObject({ verified: ['empty'], diagnostics: [], mayThrow: ['empty'] });
  expect((await check(example.replace('result !== undefined', 'result === undefined'))).diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('a constructor can return a function', async () => {
  const report = await check(example.replace('result !== undefined', "typeof result === 'object'"));
  expect(report.diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('the unchecked constructor cannot run through a checked call', async () => {
  const report = await check(
    example +
      `
/** @param {any} value
 * @returns {unknown}
 * @ensures result !== undefined
 */
export function other(value){return empty(value);}
`,
  );
  expect(report.verified).toEqual(['empty']);
  expect(report.diagnostics[0]?.message).toMatch(/dynamic constructor/);
});
test.each([
  example.replace('result !== undefined', 'result !== array'),
  example.replace('constructor(0)', 'constructor(array[0])'),
  example.replace('return new array.constructor(0);', 'const x = new array.constructor(0); return x;'),
  example.replace('return new array.constructor(0);', 'try {return new array.constructor(0);}catch{return undefined;}'),
])('refuses input observations or nested calls %#', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/unsupported|newexpression/i);
});

test('a supplied constructor may return an opaque object or throw', async () => {
  const make = `/** @ensures true */
  export function make(constructor: new (value: number) => Date): Date {
    return new constructor(0);
  }`;
  expect(await check(make, '.ts')).toMatchObject({ verified: ['make'], diagnostics: [], mayThrow: ['make'] });
  expect((await check(make.replace('true', 'false'), '.ts')).diagnostics).toMatchObject([
    { line: 1, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect((await check(make.replace('true', '+result === 0'), '.ts')).verified).toEqual([]);
  expect((await check(make.replace('true', 'constructor !== undefined'), '.ts')).verified).toEqual([]);
  expect((await check(make.replace('@ensures', '@fresh @ensures'), '.ts')).verified).toEqual([]);
});

test('a cast of date.constructor cannot promise Date or preserve fractional milliseconds', async () => {
  const same = `/** @ensures Object.is(+result, value) */
  export function same(date: Date, value: number): Date {
    return new (date.constructor as new (value: number) => Date)(value);
  }`;
  const report = await check(same, '.ts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Return type invariant failed: Date',
    counterexample: expect.any(Object),
  });
  expect(+new Date(0.5)).toBe(0);
  const opaque = same
    .replace('Object.is(+result, value)', 'result !== undefined')
    .replace('value: number): Date', 'value: number): unknown');
  expect((await check(opaque, '.ts')).verified).toEqual(['same']);
});

const spread = `/**
 * @param {any} options
 * @returns {any}
 * @ensures copied: typeof result === 'object' && result !== null
 */
export function copy(options) {
  return { ...options };
}
`;
test('a terminal spread of any returns a non-callable object or throws', async () => {
  expect(await check(spread)).toMatchObject({ verified: ['copy'], diagnostics: [], mayThrow: ['copy'] });
  expect((await check(spread.replace("=== 'object'", "=== 'function'"))).diagnostics).toMatchObject([
    { line: 4, clause: 'copied', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test.each([
  spread.replace('result !== null', 'result !== options'),
  spread.replace('...options', '...options, x: options.x'),
  spread.replace('...options', '...options.data'),
])('rejects observable effects in a spread %#', async (body) => {
  expect((await check(body)).verified).toEqual([]);
});
test('a checked caller cannot ignore the effects of a spread', async () => {
  const report = await check(
    spread +
      `
/** @param {any} value
 * @returns {any}
 * @ensures result !== undefined
 */
export function other(value){return copy(value);}`,
  );
  expect(report.verified).toEqual(['copy']);
  expect(report.diagnostics[0]?.message).toMatch(/object spread/);
});
