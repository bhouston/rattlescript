import { basename } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('verifies native contracts, assertions, loop annotations and recursive induction', async () => {
  const report = await verify([
    'examples/native/clamp.vts',
    'examples/native/scan.vts',
    'examples/native/triangular.vts',
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['clamp', 'findNonzero', 'triangular']);
}, 30_000);

test('maps a failing postcondition back to the original .vts file', async () => {
  const report = await verify(['examples/failing/broken.vts']);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
  const failure = report.diagnostics[0];
  expect(basename(failure.file)).toBe('broken.vts');
  expect(failure).toMatchObject({ message: 'Postcondition failed', line: 3 });
  const { x, $result } = failure.counterexample!;
  expect(x).toBe('-1');
  expect($result).toBe(x);
});

test('checks a mixed set of native, TypeScript and JavaScript files', async () => {
  const report = await verify(['examples/native/clamp.vts', 'examples/blend.ts', 'examples/refund.js']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['clamp', 'multiplyChannels', 'refund']);
});
