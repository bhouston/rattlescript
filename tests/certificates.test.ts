import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { init } from 'z3-solver';
import { certifyUnsat, checkWitness } from '../packages/core/src/certificates.js';
import { verify, compile } from '../packages/core/src/verify.js';

const options = { requireCertificates: true };

test('checks a nonnegative witness and rejects tampering', () => {
  // 2x >= 3 and x <= 1.
  const rows = [
    new Map([
      [0, 2n],
      [-1, -3n],
    ]),
    new Map([
      [0, -1n],
      [-1, 1n],
    ]),
  ];
  expect(checkWitness(rows, [1n, 2n])).toBe(true);
  expect(checkWitness(rows, [1n, 1n])).toBe(false);
  expect(checkWitness(rows, [1n])).toBe(false);
  expect(checkWitness(rows, [0n, 0n])).toBe(false);
  expect(checkWitness([new Map([[-1, 1n]])], [-1n])).toBe(false);
});

test('certifies only contradictions, including under nested guards', async () => {
  const { Context } = await init();
  const ctx = new Context('main');
  const x = ctx.Int.const('x');
  const y = ctx.Int.const('y');
  const selected = ctx.If(x.ge(0), ctx.If(x.lt(2), x, y), x.neg());
  const claim = x.ge(0).implies(x.lt(2).implies(selected.eq(x)));
  expect(certifyUnsat([claim])).toBe(false);
  expect(certifyUnsat([claim.not()])).toBe(true);
  expect(certifyUnsat([x.lt(0), selected.eq(1)])).toBe(false);
  expect(certifyUnsat([x.ge(2), selected.neq(y)])).toBe(true);
  expect(certifyUnsat([x.ge(2), selected.neq(x)])).toBe(false);
  expect(certifyUnsat([x.gt(0).or(x.lt(0)), x.eq(0)])).toBe(true);
  expect(certifyUnsat([x.gt(0).or(x.lt(0)), x.eq(1)])).toBe(false);
  expect(certifyUnsat([x.mul(2).eq(1)])).toBe(true); // 2x >= 1 rounds to x >= 1
  expect(certifyUnsat([x.mul(2).eq(2)])).toBe(false);
  expect(certifyUnsat([x.add(y).le(3), x.sub(y).le(1), x.gt(2)])).toBe(true);
  expect(certifyUnsat([x.add(y).le(3), x.sub(y).le(1), x.ge(2)])).toBe(false);
  expect(certifyUnsat([x.mul(y).ge(0).not()])).toBe(false);
  expect(certifyUnsat([ctx.Bool.const('guard')])).toBe(false);
  const huge = 1n << 100n;
  expect(certifyUnsat([x.ge(huge), x.le(huge - 1n)])).toBe(true);
  expect(certifyUnsat([x.ge(huge), x.le(huge)])).toBe(false);
  expect(certifyUnsat([x.eq(0), x.neq(0)])).toBe(true);
  expect(certifyUnsat([x.eq(0), x.neq(0), ...Array(15).fill(y.neq(0))])).toBe(false);
});

test('certifies clamp and preserves counterexamples', async () => {
  expect(await verify(['examples/native/clamp.vts'], options)).toEqual({ verified: ['clamp'], diagnostics: [] });
  const report = await verify(['examples/failing/broken.vts'], options);
  expect(report.diagnostics[0]?.counterexample?.x).toBe('-1');
});

test('blocks emission for a true claim without a certificate in certificate mode only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-'));
  try {
    const file = join(dir, 'square.vts');
    writeFileSync(file, 'export function square(x: bigint): bigint ensures result >= x; { return x * x; }');
    expect((await compile([file])).outputs).toHaveLength(1);
    const report = await compile([file], options);
    expect(report.diagnostics[0]?.message).toBe(
      'The solver rules out "Postcondition failed", but this proof has no certificate that the independent checker can check',
    );
    expect(report.outputs).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
