import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('vs-read-');
const reader = `export class Reader {
  private position = 0;

  /**
   * @requires bits >= 0 && Number.isInteger(bits) && bits <= 64
   * @ensures range: result >= 0
   * @decreases bits
   */
  read(bits: number): number {
    if (bits > 32) return this.read(32) + this.read(bits - 32);
    this.position = this.position + bits;
    return 0;
  }
}`;
test('a recursive method', async () => {
  const report = await check(reader, {}, 'ts');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('Reader.read');
});

test.each([
  ['an unchanged measure', reader.replace('bits - 32', 'bits'), /did not strictly decrease/],
  ['a bad argument', reader.replace('this.read(32)', 'this.read(-1)'), /Precondition failed/],
  ['no measure', reader.replace('@decreases bits', ''), /Recursive method call/],
  ['a fractional measure', reader.replace('@decreases bits', '@decreases bits + 0.5'), /integer/],
] as const)('refuses %s', async (_, source, message) => {
  const report = await check(source, {}, 'ts');
  expect(report.verified).not.toContain('Reader.read');
  expect(report.diagnostics).toMatchObject([{ message: expect.stringMatching(message) }]);
});

test('checks the base case even when recursive calls can assume the postcondition', async () => {
  const report = await check(reader.replace('return 0;', 'return -1;'), {}, 'ts');
  expect(report.diagnostics).toMatchObject([
    { clause: 'range', line: 6, message: 'Postcondition failed', counterexample: { $result: '-1' } },
  ]);
});

test('a recursive call can change the receiver', async () => {
  const report = await check(
    `class Counter {
    private seen = false;
    /** @requires n === 0 || n === 1
     * @decreases n
     * @ensures stable: result */
    visit(n: number): boolean {
      if (n === 0) { this.seen = true; return true; }
      this.seen = false;
      this.visit(0);
      return !this.seen;
    }
  }`,
    {},
    'ts',
  );
  expect(report.diagnostics).toMatchObject([
    { clause: 'stable', message: 'Postcondition failed', counterexample: { n: '1' } },
  ]);
});
