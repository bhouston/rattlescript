import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-camera-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const source = `import { RAD as scale } from './units.js';
class Lens {
  /** @snapshot slope = Math.tan((Math.PI / 180) * this.angle)
   * @ensures Object.is(result, slope)
   */
  slope() {return Math.tan(scale * this.angle);}
}`;
async function check(units: string, text = source) {
  const file = join(dir, 'Lens.js');
  writeFileSync(join(dir, 'units.js'), units);
  writeFileSync(file, text);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
test('expands named numeric imports without executing the module', async () => {
  expect(await check('const RAD=Math.PI/180; export {RAD}; throw new Error();')).toEqual({
    verified: ['Lens.slope'],
    diagnostics: [],
  });
  const bad = await check('export const RAD=180/Math.PI;');
  expect(bad.diagnostics[0]?.abstract).toBe(true);
});
test.each(['let RAD=1; export {RAD};', 'const RAD=1;', 'export const RAD=Math.random();', 'export const RAD=other;'])(
  'rejects unresolved constants %s',
  async (units) => {
    expect((await check(units)).diagnostics).toHaveLength(1);
  },
);
test('rejects a reference before a local declaration shadows the imported value', async () => {
  expect(
    (
      await check(
        'export const RAD=1;',
        source.replace('return Math.tan(scale * this.angle);', 'const a = scale; const scale = 1; return a;'),
      )
    ).diagnostics[0]?.message,
  ).toContain("Unknown or unsupported variable 'scale'");
});
test('atan is congruent without assuming an inverse identity', async () => {
  const contract = `class Lens {
  /** @requires this.x === this.x
   * @ensures Object.is(result, Math.atan(this.x))
   */
  angle() {return Math.atan(this.x);}
 }`;
  expect((await check('', contract)).diagnostics).toEqual([]);
  expect((await check('', contract.replace('Math.atan(this.x))', 'this.x)'))).diagnostics[0]?.abstract).toBe(true);
});
test.each(['*', '/'])('a selected unit factor preserves the entire input for %s', async (op) => {
  const lens = `class Lens {
  /** @ensures ! (this.aspect <= 1) || Object.is(result, this.gauge)
   */
  size() {return this.gauge ${op} Math.max(this.aspect, 1);}
  }`;
  expect((await check('', lens)).diagnostics).toEqual([]);
  const broken = lens
    .replace('max(this.aspect, 1)', 'min(this.aspect, 1)')
    .replace('@ensures', '@requires Object.is(this.aspect, 0.5) && Object.is(this.gauge, 35)\n   * @ensures');
  expect((await check('', broken)).diagnostics[0]?.message).toBe('Postcondition failed');
});
