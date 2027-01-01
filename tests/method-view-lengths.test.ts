import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('vs-method-view-lengths-');
const source = `export class Random {
  private readonly low = new Uint32Array(4);
  private readonly high = new Uint32Array(4);

  /** @ensures target: result >= 0 */
  first(): number {
    const { low: a, high: b } = this;
    return a[0]! + b[0]!;
  }
}`;
test('a private readonly view keeps the length established by its initializer', async () => {
  await expectProofPair({
    source,
    name: 'Random.first',
    property: 'result >= 0',
    replacement: 'result < 0',
    witness: {},
  });
});
test.each([
  source.replace('a[0]', 'a[4]'),
  source.replace('Uint32Array(4)', 'Uint32Array(0)'),
  source.replace('private readonly', 'private'),
  source.replace('private readonly', 'readonly'),
  source.replace('  /**', '  constructor() { this.low = new Uint32Array(0); }\n  /**'),
])('reject an unproved index in case %#', async (code) => {
  const r = await check(code, {}, 'ts');
  expect(r.diagnostics[0]?.message).toBe('Array index out of bounds');
  expect(r.verified).not.toContain('Random.first');
});
test.each(['Object.assign(r, {low:new Uint32Array(0)})', '(r as any).low = new Uint32Array(0)'])(
  'outside write %s can break the length invariant',
  async (write) => {
    const result = await check(
      source + '\nfunction overwrite() { const r = new Random(); ' + write + '; return r.first(); }',
      {},
      'ts',
    );
    expect(result.verified).not.toContain('Random.first');
    expect(result.diagnostics.map((d) => d.message)).toContainEqual(
      expect.stringContaining('Cannot use the invariant of Random, because field low is changed'),
    );
  },
);
