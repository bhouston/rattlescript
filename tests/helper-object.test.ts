import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('vts-helper-object-');
const helper = `/** @ensures result === (typeof value === 'string') */
function isString(value:unknown):boolean{return typeof value==='string';}`;
const subject = `/** @ensures target: implies(value === '', result) */
export function subject(value:unknown):boolean{return checks.isString(value);}`;
test.each([false, true])('a checked helper object, imported %s', async (imported) => {
  await expectProofPair({
    source: (imported ? "import checks from './lib.js';" : helper + '\nconst checks={isString};') + '\n' + subject,
    files: imported ? { 'lib.ts': helper + '\nexport default Object.freeze({isString});' } : {},
    property: "implies(value === '', result)",
    replacement: "implies(value === '', !result)",
    witness: { $result: 'true' },
  });
});
test('an escaping helper object can be changed', async () => {
  const source = helper + '\nconst checks={isString};\nexport const alias=checks;\n' + subject;
  expect((await check(source, {}, 'ts')).verified).not.toContain('subject');
});
test.each([
  'export { checks };',
  'function change(){ checks.isString=()=>false; }',
  'function give(){ return checks; }',
  'function change(){ Object.assign(checks,{isString:()=>false}); }',
])('a helper object can escape through %s', async (use) => {
  const source = helper + '\nconst checks={isString};\n' + use + '\n' + subject;
  expect((await check(source, {}, 'ts')).verified).not.toContain('subject');
});
test('a default export needs protection from replacements by importers', async () => {
  const source = helper + '\nexport default {isString};';
  expect((await check(source, {}, 'ts')).diagnostics[0]?.message).toMatch(/export/);
});
test('a JavaScript helper object resolves a checked declaration', async () => {
  const source = `/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures result === (typeof value === 'string')
 */
function isString(value) {
  return typeof value === 'string';
}

const checks = { isString };

/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures implies(value === '', result)
 */
export function isText(value) {
  return checks.isString(value);
}
`;
  expect((await check(source, {})).verified).toContain('isText');
});
