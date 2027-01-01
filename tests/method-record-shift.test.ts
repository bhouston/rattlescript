import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('record-shift-');
const source = `type Entry = { offset: number; started: boolean }
export class Track {
  private count = 0
  private entries: Entry[] = []
  /** @ensures target: Object.is(this.count, old(this.count)) */
  shift(from: number, amount: number): void {
    for (const entry of this.entries) {
      if (entry.offset >= from) entry.offset += amount
    }
  }
}`;
test('only the record offset changes', async () => {
  const report = await check(source, {}, 'ts');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('Track.shift');
  const bad = await check(source.replace('Object.is', '!Object.is'), {}, 'ts');
  expect(bad.diagnostics).toMatchObject([
    { clause: 'target', line: 5, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test.each([
  source.replace('Object.is(this.count, old(this.count))', 'this.entries.every(e => e.offset === 0)'),
  source.replace('entry.offset += amount', 'entry.offset += amount; this.count++'),
  source.replaceAll('count', 'offset'),
])('does not assume a changed value is preserved', async (text) => {
  const report = await check(text, {}, 'ts');
  expect(report.verified).not.toContain('Track.shift');
  expect(report.diagnostics[0]?.message).toMatch(/can only read|unsupported|changed here/);
});
