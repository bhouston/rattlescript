import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-arrays-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function check(name: string, code: string) {
  const path = join(directory, name + '.ts');
  writeFileSync(path, "import { ensures, requires } from '@rattlescript/core';\n" + code);
  return verify([path]);
}

test('binds array lengths and elements by argument position even when parameter names collide', async () => {
  const result = await check(
    'swapped',
    `
    function firstDifference(a: readonly bigint[], b: readonly bigint[]): bigint {
      requires(a.length > 0 && b.length > 0);
      ensures((r: bigint) => r === a[0] - b[0]);
      return a[0] - b[0];
    }
    function reverse(a: readonly bigint[], b: readonly bigint[]): bigint {
      requires(a.length > 0 && b.length > 0);
      ensures((r: bigint) => r === b[0] - a[0]);
      return firstDifference(b, a);
    }`,
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.toSorted()).toEqual(['firstDifference', 'reverse']);
});

const head = `
  function head(xs: readonly number[]): number {
    requires(xs.length > 0);
    return xs[0];
  }`;

test('reports the caller array length when the callee needs a nonempty array', async () => {
  const result = await check(
    'empty',
    head +
      `
    function caller(data: readonly number[]): number {
      return head(data);
    }`,
  );
  expect(result.verified).toEqual(['head']);
  expect(result.diagnostics[0]).toMatchObject({
    message: 'Precondition failed calling head',
    counterexample: { 'data.length': '0' },
  });
});

test('rejects computed array arguments', async () => {
  const result = await check(
    'literal',
    head +
      `
    function literal(): number { return head([42]); }`,
  );
  expect(result.verified).toEqual(['head']);
  expect(result.diagnostics[0]?.message).toMatch(/Expected the name of a \S+ array/);
});
