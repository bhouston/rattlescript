import { expect, test, vi } from 'vitest';
import { generate } from '../scripts/soundness/generate.js';
import { replay, type Checked } from '../scripts/soundness/replay.js';
import { run } from '../scripts/soundness/check.js';
import * as checker from '../packages/core/src/verify.js';

// The search in scripts/false-proofs.ts normally finds nothing, so these tests
// give it false proofs to find.
const check = (source: string, verified: string[], options: Checked['options'] = {}, extension = 'js') =>
  replay({ files: { [`/net/case.${extension}`]: source }, options, verified, origin: 'test' });

test('replay runs verified code and reports a false guarantee', async () => {
  const claim = (ensures: string) => `/** @param {int} x
 * @param {readonly int[]} xs
 * @returns {int}
 * @requires x > 2 && x < 1000 && xs.length === 2 && xs.every((y) => y < 1000)
 * @ensures ${ensures} */
export function f(x, xs) { x = x - 1; return x + xs[1]; }`;
  const right = await check(claim('result === x - 1 + xs[1]'), ['f']);
  expect(right).toMatchObject({ failures: [], skipped: [], replayed: [{ name: 'f' }] });
  expect(right.replayed[0]!.inputs).toBeGreaterThan(20);
  const wrong = await check(claim('result === x + xs[1]'), ['f']);
  expect(wrong.failures[0]).toMatchObject({ name: 'f', packs: false });
  expect(wrong.failures[0]!.problem).toContain('"result === x + xs[1]" is false');
});

test('replay checks entry state, aliases and broken promises inside the call', async () => {
  const method = (ensures: string) => `/** @invariant this.a <= 1000 */
export class C {
  /** @type {int} */
  a = 1;
  /** @param {C} other
   * @returns {int}
   * @ensures ${ensures} */
  take(other) { this.a = 0; return other.a; }
}`;
  expect((await check(method('this.a === 0'), ['C.take'])).failures).toEqual([]);
  expect((await check(method('result === old(other.a)'), ['C.take'])).failures).toHaveLength(1);

  const call = await check(
    `function positive(x: bigint): bigint
  requires x > 0n;
{ return x; }
export function f(x: bigint): bigint { return positive(x); }`,
    ['f'],
    {},
    'rts',
  );
  expect(call.failures[0]!.problem).toContain('without its precondition');
  const skipped = await check('/** @param {Unknown} x */\nexport function f(x) { return 1; }', ['f']);
  expect(skipped.skipped).toEqual([{ name: 'f', reason: 'parameter type Unknown' }]);
});

test('generated programs expose a checker that accepts everything', async () => {
  expect(generate(7)).toEqual(generate(7));
  const spy = vi.spyOn(checker, 'verify').mockImplementation(async (paths) => {
    const { readFileSync } = await import('node:fs');
    const names = paths.flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/(?:function | {0})((?:right|wrong)\d+)\(/g)].map((m) => m[1]!),
    );
    return { verified: names, diagnostics: [] };
  });
  try {
    const tally = await run([generate(1), generate(2), generate(3)]);
    expect(tally.findings).toHaveLength(tally.programs - tally.undecided);
    expect(tally.findings[0]!.source).toContain('wrong0');
  } finally {
    spy.mockRestore();
  }
});
