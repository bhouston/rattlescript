import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each(['asUintN', 'asIntN'] as const)('BigInt.%s wraps at the signed or unsigned boundary', async (method) => {
  const signed = method === 'asIntN';
  const edge = 1n << (signed ? 63n : 64n);
  const property = `result >= ${signed ? -edge : 0n}n && result < ${edge}n`;
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export const subject = (n: bigint): bigint => BigInt.${method}(64, n);`,
    property,
    replacement: `n !== ${edge}n || result !== ${BigInt[method](64, edge)}n`,
    witness: { n: String(edge) },
  });
});

test('checks the operand at zero width and refuses unmodelled widths and bindings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigint-width-'));
  try {
    const file = join(dir, 'width.ts');
    const check = async (code: string) => {
      writeFileSync(file, code);
      return verify([file]);
    };
    const zero = `/** @ensures result === 0n */
export function zero(n: bigint): bigint { return BigInt.asIntN(0, n); }`;
    expect((await check(zero)).verified).toEqual(['zero']);
    expect((await check(zero.replace('0, n', '0, 5n / n'))).diagnostics[0]?.message).toContain('Division by zero');
    for (const bits of ['1025', '1.5', 'Number(n)'])
      expect((await check(zero.replace('0, n', bits + ', n'))).diagnostics[0]?.message).toContain('literal width');
    for (const own of ['const BigInt = { asIntN: () => 7n };', 'BigInt.asIntN = () => 7n;'])
      expect((await check(own + '\n' + zero)).verified).not.toContain('zero');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
