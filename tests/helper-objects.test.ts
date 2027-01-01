import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'vs-helpers-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function check(code: string, helper?: string, contractsOnly = false) {
  const dir = join(root, String(++count));
  const file = dir + '.js';
  writeFileSync(file, code.replace('./helper.js', './' + count + '-helper.js'));
  if (helper) writeFileSync(dir + '-helper.js', helper);
  return verify([file], { contractsOnly });
}

const fn = `/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures result === (typeof value === 'string')
 */
function isString(value) {
  return typeof value === 'string';
}
`;
const caller = `/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures text: implies(value === '', result)
 */
export function isText(value) {
  return checks.isString(value);
}`;
const imported = "import checks from './helper.js';\n";
const local = fn + 'const checks = { isString };\n';
const exported = fn + 'export default Object.freeze({ isString });\n';

const predicate = fn.replace('isString', 'predicate');

test.each([
  [local, undefined, 'isString'],
  [imported, exported, 'isString'],
  [predicate + 'const checks = { isString: predicate };\n', undefined, 'predicate'],
  [imported, predicate + 'export default Object.freeze({ isString: predicate });\n', 'predicate'],
])('calls a named function through a table %s', async (before, helper, target) => {
  const report = await check(before + caller, helper);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([target, 'isText'].toSorted());
  const wrong = await check(before + caller.replace("'', result", "'', !result"), helper, true);
  expect(wrong.verified).toEqual([target]);
  expect(wrong.diagnostics).toMatchObject([
    { clause: 'text', message: 'Postcondition failed', counterexample: { value: '""' } },
  ]);
});

test('a call through a private helper checks the precondition', async () => {
  const program = local.replace(' * @ensures', " * @requires value !== ''\n * @ensures") + caller;
  const report = await check(program);
  expect(report.verified).toEqual(['isString']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Precondition failed calling isString', counterexample: { value: '""' } },
  ]);
});

test('a frozen default export can contain a constant arrow', async () => {
  const arrow = exported.replace(
    "function isString(value) {\n  return typeof value === 'string';\n}",
    "const isString = (value) => typeof value === 'string';",
  );
  expect((await check(imported + caller, arrow)).diagnostics).toEqual([]);
});

test.each([
  ['a write', local + 'checks.isString = () => false;\n'],
  ['an alias', local + 'const alias = checks; alias.isString = () => false;\n'],
  ['an export', local + 'export { checks };\n'],
  ['a spread', local.replace('{ isString }', '{ isString, ...{isString: () => false} }')],
  ['a reassigned declaration', local.replace('const checks', 'isString = () => false;\nconst checks')],
  [
    'a later field with the same name',
    local
      .replace('{ isString }', '{ isString: isString, isString: bad }')
      .replace('const checks', 'function bad() { return false; }\nconst checks'),
  ],
  ['an unfrozen default', imported, fn + 'export default { isString };'],
])('refuses to trust the method after %s', async (_, code, helper?: string) => {
  const report = await check(code + caller, helper);
  expect(report.verified).not.toContain('isText');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test.each([true, false])(
  'a mutable default export suggests a stable binding, contractsOnly=%s',
  async (contractsOnly) => {
    const report = await check(imported + caller, fn + 'export default { isString };', contractsOnly);
    expect(report.verified).not.toContain('isText');
    expect(report.diagnostics.map((d) => d.message).join()).toContain(
      'An importer can replace a function on the default export. Use export default Object.freeze',
    );
  },
);
