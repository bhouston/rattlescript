import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
test('a finite key can read a missing entry of an index signature', async () => {
  await expectProofPair({
    source: `interface Props { readonly id: number; readonly [key: string]: number }
 /** @ensures target: Object.is(result, props[key]) */
export function subject(props: Props, key: 'id'|'size'): number|undefined {
  return props[key];
}`,
    property: 'Object.is(result, props[key])',
    replacement: 'result !== undefined',
    witness: {},
  });
});
test('an optional dictionary can be absent at a dynamic read', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(types === undefined, result === '') */
export const subject = (name:'js'|'ts',types?: Record<string,string>):string => types?.[name] ?? '';`,
    property: "implies(types === undefined, result === '')",
    replacement: "implies(types === undefined, result !== '')",
    witness: { $result: '""' },
  });
});
const check = checker('vts-optional-index-');
test.each([
  ['string', /inherited/],
  ["'js'|'toString'", /Every object has a member/],
  ["'js'|'__proto__'", /__proto__/],
] as const)('prototype properties are unsafe for %s', async (keys, reason) => {
  const source = `/** @ensures implies(types === undefined, result === '') */
export const subject=(name:${keys},types?:Record<string,string>):string => types?.[name] ?? ''`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).not.toContain('subject');
  expect(report.diagnostics[0]?.message).toMatch(reason);
});
test('a present dictionary can lack the selected entry', async () => {
  await expectProofPair({
    source: `/** @requires types !== undefined
 * @ensures target: result === (types?.[name] ?? '') */
export function subject(name:'js'|'ts',types?: Record<string,string>):string {return types?.[name] ?? '';}`,
    property: "result === (types?.[name] ?? '')",
    replacement: 'result === types?.[name]',
    witness: { $result: '""' },
  });
});

test('an arbitrary key can be checked at runtime before using the value', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(types === undefined, result === '') */
export function subject(name: string, types?: Record<string, string>): string {
  const value: unknown = types?.[name];
  return typeof value === 'string' ? value : '';
}`,
    property: "implies(types === undefined, result === '')",
    replacement: "implies(types === undefined, result !== '')",
    witness: { $result: '""' },
  });
});

test('an inherited member need not be a string', async () => {
  const report = await check(
    `/** @requires name === 'toString' && types !== undefined
 * @ensures text: result */
export function subject(name: string, types?: Record<string, string>): boolean {
  const value: unknown = types?.[name];
  return typeof value === 'string';
}`,
    {},
    'ts',
  );
  expect(report.diagnostics).toMatchObject([
    { clause: 'text', line: 2, message: 'Postcondition failed', counterexample: { name: '"toString"' } },
  ]);
});
