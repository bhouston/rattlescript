import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['||=', '!flag', 'true', 'result', 'false'],
  ['&&=', 'flag', 'false', '!result', 'true'],
])('a record result in %s is created only on the write path', async (op, requires, value, property, first) => {
  await expectProofPair({
    source: `/** @requires ${requires}
 * @ensures result.ok === ${value} */
function fallback(flag: boolean): { ok: boolean } { return {ok:${value}}; }
/** @ensures target: ${property} */
export function subject(first: boolean): boolean {
  let found;
  found = first;
  found ${op} fallback(first).ok;
  return found;
}`,
    property,
    replacement: 'result === first',
    witness: { first },
  });
});

const check = checker('vs-short-circuit-');
test('the write path checks the precondition of a record call', async () => {
  const report = await check(
    `/** @requires flag
 * @ensures result.ok */
function fallback(flag: boolean): { ok: boolean } { return {ok:true}; }
/** @ensures result */
export function subject(first: boolean): boolean {
  let found;
  found = first;
  found ||= fallback(first).ok;
  return found;
}`,
    {},
    'ts',
  );
  expect(report.diagnostics).toMatchObject([
    { line: 8, message: 'Precondition failed calling fallback', counterexample: { first: 'false' } },
  ]);
});

test('a present false value skips the nullish assignment', async () => {
  await expectProofPair({
    source: `/** @requires flag
 * @ensures result.ok */
function fallback(flag: boolean): { ok: boolean } { return {ok:true}; }
/** @ensures target: result === first */
export function subject(first: boolean): boolean {
  let found;
  if (!first) found = false;
  found ??= fallback(first).ok;
  return found;
}`,
    property: 'result === first',
    replacement: 'result',
    witness: { first: 'false' },
  });
});
