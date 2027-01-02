import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import * as loader from '../packages/core/src/load-program.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-program-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function file(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

const mixed = `/** @ensures result === x */
export function id(x: bigint): bigint { return x; }
export class C {
  n: bigint = 0n;
  /** @ensures result === this.n */
  read(): bigint { return this.n; }
}`;

test('a file of lowered methods reuses the ordinary program and reports a function only once', async () => {
  const loads = vi.spyOn(loader, 'loadProgram');
  const report = await verify([file('mixed.ts', mixed)]);
  expect(report).toEqual({ verified: ['id', 'C.read'], diagnostics: [] });
  const [ordinary, classes] = loads.mock.results;
  expect(loads).toHaveBeenCalledTimes(2);
  expect(classes!.value.program === ordinary!.value.program).toBe(true);
});

test('separate class roots keep their proof locations and false controls', async () => {
  const a = file('a.ts', mixed);
  const b = file(
    'b.ts',
    mixed.replace('id(', 'same(').replace('class C', 'class D').replace('result === this.n', 'result !== this.n'),
  );
  const report = await verify([a, b]);
  expect(report.verified).toEqual(['id', 'same', 'C.read']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file: b, line: 5, message: 'Postcondition failed', counterexample: expect.any(Object) }),
  ]);
});

test('an isolated JavaScript input still checks projected function text alongside methods', async () => {
  const js = file(
    'input.js',
    `/** @param {bigint} x
 * @returns {bigint}
 * @ensures result === x */
export function id(x) { return x; }
export class C {
  /** @returns {bigint}
   * @ensures result === 1n */
  read() { return 2n; }
}`,
  );
  const report = await verify([js], { isolated: true });
  expect(report.verified).toEqual(['id']);
  expect(report.diagnostics).toEqual([expect.objectContaining({ file: js, line: 7, message: 'Postcondition failed' })]);
});

test('a projected constructor still checks the field initializers of another root', async () => {
  const loads = vi.spyOn(loader, 'loadProgram');
  const a = file('methods.ts', mixed);
  const b = file(
    'initializers.ts',
    `/** @invariant this.x >= 0 */
export class Broken { x: number = -1; }`,
  );
  const report = await verify([a, b]);
  expect(report.verified).toContain('C.read');
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file: b, message: 'Field initializers do not establish the class invariant' }),
  ]);
  const [ordinary, classes] = loads.mock.results;
  expect(classes!.value.program === ordinary!.value.program).toBe(false);
});
