import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'arrow-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const source = `export class Counter {
  count = 0;
  /** @ensures target: result === step */
  next = (step: number): number => {
    return step;
  };
  /** @ensures same: result === step */
  after(step: number): number {
    return step;
  }
}`;
test.each([false, true])('checks an instance arrow and a method side by side (isolated %s)', async (isolated) => {
  const file = join(dir, isolated ? 'counter.js' : 'counter.ts');
  const numeric = source.replaceAll('result === step', 'Object.is(result, step)');
  writeFileSync(
    file,
    isolated
      ? numeric
          .replaceAll(': number', '')
          .replaceAll('/** @ensures', '/** @param {number} step\n * @returns {number}\n * @ensures')
      : numeric,
  );
  const result = await verify([file], { isolated });
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.sort()).toEqual(['Counter.after', 'Counter.next']);
});
test('maps a false arrow field postcondition to the field', async () => {
  await expectProofPair({
    source: source.replaceAll('number', 'bigint'),
    name: 'Counter.next',
    property: 'result === step',
    replacement: 'result !== step',
    witness: { step: expect.any(String) },
  });
});

test('checks strict equality on numbers even when a field is the only contract', async () => {
  const file = join(dir, 'only.ts');
  writeFileSync(file, source.slice(0, source.indexOf('/** @ensures same')) + '}');
  const result = await verify([file]);
  expect(result.diagnostics).toMatchObject([
    { line: 3, clause: 'target', message: 'Postcondition failed', counterexample: { step: 'NaN' } },
  ]);
});

test.each([
  ['return this.count;', '', 'independent of its receiver'],
  ['return step;', 'reset() { this.next = () => 0; }', 'replace this arrow field'],
])('refuses %s %s', async (body, reset, message) => {
  const file = join(dir, 'unsafe.ts');
  writeFileSync(
    file,
    source
      .replace('return step;', body)
      .replace('count = 0;', 'count = 0; ' + reset)
      .replaceAll('result === step', 'Object.is(result, step)'),
  );
  const result = await verify([file]);
  expect(result.verified).not.toContain('Counter.next');
  expect(result.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
});
