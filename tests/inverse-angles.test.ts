import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createVerificationSession, verifyWithAssumptions } from '../packages/core/src/verify.js';

test.each([
  'Math.acos((6371 * Math.cos(x)) / (6371 + altitude)) - x',
  'x - Math.asin((6371 / (6371 + altitude)) * Math.sin(x))',
])('scaled angle %s', async (expr) => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-angles-'));
  try {
    const file = join(dir, 'angle.js');
    const check = async (bound: string) => {
      writeFileSync(
        file,
        `/**
 * @param {number} altitude
 * @param {number} x
 * @returns {number}
 * @requires 0 <= altitude && altitude <= 1000000 && 0 <= x && x <= 1.5707963
 * @ensures target: ${bound}
 */
export function angle(altitude,x) { return ${expr}; }`,
      );
      return verifyWithAssumptions([file], { isolated: true, inverseTrigImplementation: 'test runtime' });
    };
    const report = await check('result >= -0.001');
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['angle']);
    expect(report.assumptions[0]?.inverseTrig).toEqual({ implementation: 'test runtime', maxAbsError: 2 ** -40 });
    expect((await check('x !== 0 || altitude !== 0 || result >= 0.001')).diagnostics).toMatchObject([
      {
        line: 6,
        clause: 'target',
        message: expect.stringMatching(/^Postcondition failed/),
        counterexample: { altitude: '0', x: '0' },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('removing the runtime assumption invalidates a cached angle proof', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-angles-'));
  try {
    const file = join(dir, 'angle.ts');
    writeFileSync(
      file,
      `/** @requires x === 0.5
 * @ensures result >= -0.001 */
export function angle(x:number) { return x - Math.asin((1 / 2) * Math.sin(x)); }`,
    );
    const session = createVerificationSession();
    await expect(session.verify([file], { inverseTrigImplementation: ' ' })).rejects.toThrow('Name the implementation');
    expect((await session.verify([file], { inverseTrigImplementation: 'test runtime' })).verified).toEqual(['angle']);
    expect((await session.verify([file])).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
