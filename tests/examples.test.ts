import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

test('verifies the TypeScript and JSDoc examples together', async () => {
  const report = await verify([
    'examples/clamp.ts',
    'examples/refund.js',
    'examples/blend.ts',
    'examples/count.js',
    'examples/truncate.js',
    'examples/slug.ts',
  ]);

  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([
    'clamp',
    'countPositive',
    'firstZero',
    'joinSlug',
    'limitOffset',
    'multiplyChannels',
    'refund',
    'truncate',
  ]);
}, 30_000);

test('finds reproducible counterexamples for all three buggy programs', async () => {
  const { diagnostics } = await verify([
    'examples/failing/clamp.ts',
    'examples/failing/caller.ts',
    'examples/failing/overflow.ts',
  ]);

  expect(diagnostics).toHaveLength(3);
  const byFile = Object.fromEntries(diagnostics.map((d) => [basename(d.file), d]));

  // Z3 can pick any input that takes the buggy branch.
  const clamp = byFile['clamp.ts'];
  expect(clamp).toMatchObject({ message: 'Postcondition failed', line: 5 });
  const { x, low, high, $result } = clamp.counterexample!;
  expect(BigInt(low) <= BigInt(high)).toBe(true);
  expect(BigInt(x) > BigInt(high)).toBe(true);
  expect($result).toBe(x);

  expect(byFile['caller.ts']).toMatchObject({
    message: 'Precondition failed calling withdraw',
    counterexample: { balance: '0' },
  });
  expect(byFile['overflow.ts']).toMatchObject({
    message: 'Unsafe integer arithmetic',
    counterexample: { count: String(Number.MAX_SAFE_INTEGER) },
  });
}, 30_000);

test('the compiled and JSDoc discounts agree with expected prices on both sides of the cutoff', async () => {
  const js = 'examples/discount.js';
  expect(await verify([js])).toEqual({ verified: ['discount'], diagnostics: [] });
  const { outputs, diagnostics } = await compile(['examples/native/discount.rts']);
  expect(diagnostics).toEqual([]);
  const native = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  const original = await import('../' + js);
  for (const discount of [original.discount, native.discount]) {
    expect(discount(0n, 0n)).toBe(0n);
    expect(discount(100n, 0n)).toBe(100n);
    expect(discount(100n, 99n)).toBe(1n);
    expect(discount(100n, 100n)).toBe(0n);
    expect(discount(100n, 101n)).toBe(0n);
  }
});

test('example guarantees reject incorrect results that still satisfy their range or bounds checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rattlescript-example-mutations-'));
  try {
    const files: string[] = [];
    function mutate(file: string, before: string, after: string) {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain(before);
      const path = join(dir, files.length + '-' + basename(file));
      writeFileSync(path, source.replace(before, after));
      files.push(path);
    }
    for (const file of ['examples/discount.js', 'examples/native/discount.rts']) {
      // Leave the original price when the coupon covers it, then isolate each side of the boundary.
      mutate(file, '? 0n', '? price');
      mutate(file, '? 0n', '? (coupon === price ? price : 0n)');
      mutate(file, '? 0n', '? (coupon > price ? price : 0n)');
      mutate(file, ': price - coupon', ': 0n');
    }
    mutate('examples/native/clamp.rts', 'return x;', 'return low;');
    mutate('examples/lookup.js', 'return samples[index];', 'return samples[0];');

    const { verified, diagnostics } = await verify(files);
    expect(verified).toEqual([]);
    // oxlint-disable-next-line typescript/require-array-sort-compare -- both sides are sorted the same way
    expect(diagnostics.map((d) => [basename(d.file), d.message]).toSorted()).toEqual(
      // oxlint-disable-next-line typescript/require-array-sort-compare -- both sides are sorted the same way
      files.map((file) => [basename(file), 'Postcondition failed']).toSorted(),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
