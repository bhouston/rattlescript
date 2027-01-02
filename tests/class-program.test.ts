import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import * as classes from '../packages/core/src/ts-classes.js';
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
  const generated = vi.spyOn(classes, 'classesAsJavaScript');
  const a = file('a.ts', mixed);
  const b = file(
    'b.ts',
    mixed.replace('id(', 'same(').replace('class C', 'class D').replace('result === this.n', 'result !== this.n'),
  );
  const report = await verify([a, b]);
  expect(generated).not.toHaveBeenCalled();
  expect(report.verified).toEqual(['id', 'same', 'C.read']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      file: b,
      line: 5,
      column: 16,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    }),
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

test.each([
  ["import type { C } from './base.js';\nexport function write(c: C) { c.n = null as unknown as bigint; }", /Field n/],
  ["import { C } from './base.js';\nexport class Sub extends C { read(): bigint { return 7n; } }", /overridden/],
  ["export const load = () => import('./base.js');", undefined],
] as const)('independent classes alongside %s', async (code, problem) => {
  const generated = vi.spyOn(classes, 'classesAsJavaScript');
  const base = file(
    'base.ts',
    `export class C {
  n: bigint = 0n;
  read(): bigint {return this.n;}
  /** @ensures result === this.n */
  value(): bigint {return this.read();}
}`,
  );
  const user = file('user.ts', code);
  const spare = file('spare.ts', mixed.replace('class C', 'class D'));
  const paired = await verify([base, user]);
  generated.mockClear();
  const report = await verify([base, user, spare]);
  expect(report.diagnostics).toEqual(paired.diagnostics);
  const diagnostics = report.diagnostics.filter((d) => d.file === base);
  expect(generated.mock.calls.map(([source]) => source.fileName)).toEqual([base]);
  expect(report.verified).toContain('D.read');
  if (problem) {
    expect(diagnostics).toMatchObject([{ file: base, line: 5, column: 3, message: expect.stringMatching(problem) }]);
    expect(report.verified).not.toContain('C.value');
  } else {
    expect(diagnostics).toEqual([]);
    expect(report.verified).toContain('C.value');
  }
});

test('a structural write in a separate root invalidates a typed method', async () => {
  const generated = vi.spyOn(classes, 'classesAsJavaScript');
  const reader = file(
    'reader.ts',
    `export class Counter {
  n: bigint = 0n;
  /** @ensures result === true */
  valid(): boolean { return this.n !== null; }
}`,
  );
  const writer = file('writer.ts', 'export function write(c: {n: bigint}) { c.n = null as unknown as bigint; }');
  const report = await verify([reader, writer]);
  expect(generated).not.toHaveBeenCalled();
  expect(report.verified).not.toContain('Counter.valid');
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({ file: reader, line: 4, column: 3, message: expect.stringMatching(/Field n.*writer.ts/) }),
  );
});
