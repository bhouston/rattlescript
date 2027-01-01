import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'effect-callback-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'effect.ts');
  writeFileSync(file, source);
  return verify([file]);
}
const source = `/** @ensures target: result === count + 1 || Number.isNaN(count) */
export function notify(count: number, onChange: (count: number) => void): number {
  const next = count + 1;
  onChange(next);
  return next;
}`;
test('a callback can notify its caller without changing local values', async () => {
  await expectProofPair({
    source,
    name: 'notify',
    property: 'result === count + 1 || Number.isNaN(count)',
    replacement: 'result === count',
    witness: { count: expect.any(String) },
  });
  expect((await check(source)).mayThrow).toContain('notify');
});
test.each([
  ['f(n: bigint, g: (x: bigint) => void): bigint {g(1n / n); return n;}', 'Division by zero'],
  ['f(a: number[], g: () => void): number {g(); return a.length;}', 'could change something'],
  ['f(g: (a: number[]) => void): void {g([]);}', 'could change something'],
  ['f(g: () => number): number {return g();}', 'could change something'],
])('refuses %s', async (body, message) => {
  expect((await check('/** @ensures true */\nexport function ' + body)).diagnostics[0]?.message).toContain(message);
});
