import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const scratch = 'const scratch = new Float32Array(8);';
const squares = 'const SQUARES = new Uint16Array([0, 1, 4, 9]);';

test('a private scratch array permits stores and has a fixed length', async () => {
  await expectProofPair({
    source: `${scratch}
/** @ensures target: result === value * 2 || Number.isNaN(value) */
export function subject(value: number): number {
  scratch[0] = 1;
  return value * 2;
}`,
    property: 'result === value * 2 || Number.isNaN(value)',
    replacement: 'value !== 1 || result === 1',
    witness: { value: '1' },
  });
});

test('a literal module typed array retains its elements', async () => {
  await expectProofPair({
    source: `${squares}
/** @ensures target: result >= 0 && result <= 9 */
export function subject(index: 0 | 1 | 2 | 3): number {
  return SQUARES[index]!;
}`,
    property: 'result >= 0 && result <= 9',
    replacement: 'index !== 3 || result !== 9',
    witness: { index: '3' },
  });
});

test('scratch length survives a write', async () => {
  await expectProofPair({
    source: `${scratch}
/** @ensures target: result === 8 */
export function subject(value: number): number { scratch[2] = value; return scratch.length; }`,
    property: 'result === 8',
    replacement: 'value !== 0 || result === 7',
    witness: { value: '0' },
  });
});

test.each([
  [squares + ' SQUARES[0] = 9;', 'return SQUARES[0];'],
  [squares + ' const alias = SQUARES.buffer;', 'return SQUARES[0];'],
  [squares + " const key = 'buffer'; const alias = SQUARES[key];", 'return SQUARES[0];'],
  [squares.replace('0, 1', '65536, 1'), 'return SQUARES[0];'],
  [scratch, 'scratch[0] = 1; return scratch[0];'],
  [scratch, 'scratch[8] = 1; return scratch.length;'],
])('refuse unsafe module view access in %s %s', async (setup, body) => {
  const dir = mkdtempSync(join(tmpdir(), 'module-view-'));
  try {
    const file = join(dir, 'view.ts');
    writeFileSync(
      file,
      `${setup}
/** @ensures result === 0 */
export function subject(): number { ${body} }`,
    );
    const report = await verify([file]);
    expect(report.diagnostics.map((d) => d.message).join(' ')).toMatch(/unknown|in-bounds/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
