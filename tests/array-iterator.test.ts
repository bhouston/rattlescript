import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-array-iterator-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string, result: string, property: string) {
  const path = join(dir, 'array' + ++id + '.js');
  writeFileSync(
    path,
    `/**
 * @param {readonly number[]} values
 * @returns {${result}}
 * @ensures target: ${property}
 */
export function subject(values) {
  ${body}
}`,
  );
  return verify([path]);
}

const reverse = `if (typeof values[Symbol.iterator] !== "function") throw new TypeError("values is not iterable");
  return Array.from(values).reverse();`;
const iterator = 'const iterator = values[Symbol.iterator]();';
test.each([
  [reverse, 'number[]', 'result.length === values.length', 'result.length !== values.length'],
  [
    reverse,
    'number[]',
    'values.length !== 2 || Object.is(result[0], values[1])',
    'values.length !== 2 || Object.is(result[0], values[0])',
  ],
  [
    iterator + 'const first = iterator.next().done; return iterator.next().done === true;',
    'boolean',
    'result === (values.length <= 1)',
    'result === (values.length === 0)',
  ],
  [
    iterator + 'return iterator.next().done === true;',
    'boolean',
    'result === (values.length === 0)',
    'result !== (values.length === 0)',
  ],
])('reads an array iterator in %s', async (body, type, property, wrong) => {
  expect(await check(body, type, property)).toMatchObject({ verified: ['subject'], diagnostics: [] });
  expect((await check(body, type, wrong)).diagnostics).toMatchObject([
    { line: 4, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test.each([
  [iterator + 'return iterator.next().value === 1;', /Read an array iterator/],
  [iterator + 'const alias = iterator; return alias.next().done === true;', /iterator .*only/],
  [iterator + 'return values.length > 0 && iterator.next().done === true;', /where it always runs once/],
  [iterator + 'return (() => iterator.next().done === true)();', /nested function/],
])('refuses unsupported iterator use in %s', async (body, message) => {
  const report = await check(body, 'boolean', 'true');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(message);
});

test('a local Symbol does not name the standard iterator', async () => {
  const report = await check(
    "const Symbol = { iterator: 'length' }; return typeof values[Symbol.iterator] === 'function';",
    'boolean',
    'result',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
