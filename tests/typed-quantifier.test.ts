import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('view-quantifier-');
test('a view that can alias the input or be fresh', async () => {
  const source = `
/** @ensures result.length === b.length */
export function maybe(b: Uint8Array, t: boolean): Uint8Array {
  if (t) return b;
  return new Uint8Array(b.length);
}

/** @requires b.every((x) => x === 7)
 * @ensures target: result */
export function f(b: Uint8Array): boolean {
  const c = maybe(b, true);
  return c.every((x) => x >= 0);
}
`;
  const report = await check(source, {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toEqual([]);
  const negative = await check(source.replace('target: result', 'target: !result'), {}, 'ts');
  expect(negative.diagnostics).toMatchObject([
    { clause: 'target', message: 'Postcondition failed', counterexample: expect.anything() },
  ]);
});
