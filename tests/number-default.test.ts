import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rts-number-default-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('JSDoc number permits a fractional counterexample to an integer identity', async () => {
  const path = fixture(
    'round.js',
    `
    /**
     * @param {number} x
     * @returns {number}
     * @requires x === 0.1
     * @ensures result === x
     */
    export function roundTrip(x) { return (x + 1) - 1; }
  `,
  );
  const report = await verify([path]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { x: '0.1' } }]);
});

test('plain TypeScript number includes NaN unless legacy integer semantics are requested', async () => {
  const path = fixture(
    'identity.ts',
    `
    import { ensures } from '@rattlescript/core';
    export function identity(x: number): number {
      ensures((result: number) => result === x);
      return x;
    }
  `,
  );
  expect((await verify([path])).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { x: 'NaN' } },
  ]);
  expect((await verify([path], { numericMode: 'safe-integer' })).verified).toEqual(['identity']);
});

test('native number handles negative zero and supports float arrays alongside explicit int', async () => {
  const path = fixture(
    'array.rts',
    `
    export function isMinusZero(x: number): boolean
      requires x === 0;
      ensures !result;
    { return Object.is(x, -0); }
    export function read(xs: readonly number[], i: int): number
      requires i >= 0 && i < xs.length;
      ensures Object.is(result, xs[i]);
    { return xs[i]; }
  `,
  );
  const report = await compile([path]);
  expect(report.verified).toEqual(['read']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { x: '-0' } }]);
  expect(report.outputs).toEqual([]);
});

test('isolated methods use binary64 without an opt-in flag', async () => {
  const path = fixture(
    'box.js',
    `
    class Box {
      /**
       * @param {number} x
       * @returns {number}
       * @ensures Object.is(result, x)
       */
      echo(x) { return x; }
    }
  `,
  );
  const report = await verifyWithAssumptions([path], { isolated: true });
  expect(report.verified).toEqual(['Box.echo']);
  expect(report.assumptions).toMatchObject([{ defaultNumber: 'float64' }]);
});
