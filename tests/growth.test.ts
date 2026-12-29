import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-growth-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const boundary = 2 ** 53;

test.each([1n, 10n])('two bigint calls guarantee growth with step %s', async (step) => {
  const file = join(dir, 'bigint.vts');
  writeFileSync(
    file,
    `
    function next(n: bigint): bigint
      requires n >= 0n;
      ensures result > n;
    { return n + ${step}n; }

    export function twice(n: bigint): bigint
      requires n >= 0n;
      ensures result > n + 1n;
    { return next(next(n)); }`,
  );
  const report = await compile([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['next', 'twice']);
  const { twice } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript)
  );
  for (const n of [0n, BigInt(boundary)]) expect(twice(n)).toBe(n + 2n * step);
});

test('two binary64 increments stall at an integer input of 2 ** 53', async () => {
  const file = join(dir, 'binary64.vts');
  const check = (guarantee: string) => {
    writeFileSync(
      file,
      `
      function next(n: number): number { return n + 1; }

      export function twice(n: number): number
        requires Number.isInteger(n) && n === ${boundary};
        ensures ${guarantee};
      { return next(next(n)); }`,
    );
    return compile([file], { numericMode: 'float64' });
  };
  const failed = await check('result > n + 1');
  expect(failed.outputs).toEqual([]);
  expect(failed.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      counterexample: { n: String(boundary), $result: String(boundary) },
    },
  ]);

  // Verify the rounded result before running the same implementation in Node.
  const rounded = await check('result === n');
  expect(rounded.diagnostics).toEqual([]);
  const { twice } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(rounded.outputs[0].javascript)
  );
  expect(Number.isInteger(boundary)).toBe(true);
  expect(twice(boundary)).toBe(boundary);
});
