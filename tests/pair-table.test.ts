import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('map a column of a private list of pairs', async () => {
  await expectProofPair({
    source: `const zones:[number,number][]=[[0,30],[0,90]];
/** @ensures result.length === 2
 * @ensures target: result[1] === 90 */
export function subject():number[]{return zones.map(([,to])=>to);}`,
    property: 'result[1] === 90',
    replacement: 'result[1] === 30',
    witness: {},
  });
});
import { checker } from './adversarial-helpers.js';
const check = checker('pair-table-');
test('mutating an inner pair prevents constant projection', async () => {
  const r = await check(
    `const zones:[number,number][]=[[0,30],[0,90]];
export function change(){zones[1]![1]=0;}
/** @ensures result[1] === 90 */
export function subject():number[]{return zones.map(([,to])=>to);}`,
    {},
    'ts',
  );
  expect(r.verified).not.toContain('subject');
  expect(r.diagnostics.length).toBeGreaterThan(0);
});
