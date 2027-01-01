import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('checked-local-');
const run = (source: string) => check(source, { contractsOnly: true }, 'ts');
const source = `
type Box = { title: string };
function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}
function read(x: unknown): Box | undefined {
  if (!isObject(x)) return undefined;
  const name = x.title;
  if (typeof name !== "string" || name.length >= 100) return undefined;
  return { title: name };
}
/** @ensures result >= 0 */
export function size(box: Box): number { return box.title.length; }
`;
test('a direct runtime check on a constant establishes its type independently of a predicate (#4151)', async () => {
  expect(await run(source)).toMatchObject({ verified: ['size'], diagnostics: [] });
  expect(await run(source.replace('result >= 0', 'result > 0'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});

const predicate = source
  .replace('Record<string, unknown>', '{ title: string }')
  .replace('typeof x === "object" && x !== null', 'true');
test.each([
  predicate.replace('typeof name !== "string" || ', ''),
  predicate.replace(
    'typeof name !== "string" || name.length >= 100',
    'typeof name !== "string" && x !== null && name.length >= 100',
  ),
  predicate.replace('title: name', 'title: x.title'),
  predicate.replace('const name', 'let name').replace('return { title: name }', 'name=x.title; return { title: name }'),
])('a predicate cannot replace a direct check of the stored value', async (code) => {
  expect((await run(code)).diagnostics[0]?.message).toContain('unchecked type guard');
});
