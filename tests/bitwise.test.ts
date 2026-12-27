import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-bitwise-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, numericMode: 'float64' | 'safe-integer' = 'float64') {
  const path = join(dir, 'bitwise' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode });
}
const fixture = `class Mask {
  bits = 0;
  /** @param {number} index
   * @ensures (this.bits & (1 << index)) !== 0
   * @ensures ((old(this.bits) ^ this.bits) & ~(1 << index)) === 0
   */
  set(index){this.bits |= 1 << index;}
}`;
test('sets the selected bit while preserving every other bit', async () => {
  expect(await check(fixture)).toEqual({ verified: ['Mask.set'], diagnostics: [] });
  for (const op of ['=', '^=', '&=']) {
    const report = await check(fixture.replace('|=', op));
    expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
    expect(report.diagnostics[0]?.counterexample?.['this.bits']).toMatch(/^\d+$/);
  }
});
test('distinguishes a signed high bit from its unsigned representation', async () => {
  const source = `class Mask {
    /** @param {number} index
     * @ensures this.bits === (1 << index)
     */
    set(index){this.bits = (1 << index) >>> 0;}
  }`;
  const issue = (await check(source)).diagnostics[0];
  expect(issue?.message).toBe('Postcondition failed');
  expect(Number(issue?.counterexample?.index) & 31).toBe(31);
  expect((await check(source.replace('=== (1 << index)', '=== ((1 << (index & 31)) >>> 0)'))).diagnostics).toEqual([]);
});
test('copy and clear need no bitwise operations in the body', async () => {
  const source = `class Mask{
    bits = 0;
    /** @ensures (this.bits | 0) === 0 */
    clear(){this.bits = 0;}
    /** @param {Mask} other
     * @ensures result === ((other.bits & this.bits) !== 0)
     */
    overlaps(other){return (this.bits & other.bits)!==0;}
  }`;
  expect((await check(source)).verified).toEqual(['Mask.clear', 'Mask.overlaps']);
});
test.each([
  'index === (index | 0)',
  'this.bits > 0',
  'this.bits === (2 << index)',
  '(this.bits >>> index) === 0',
  'this.bits === (1 << (index + 1))',
  'this.bits === result',
])('rejects unsupported mask expression %s', async (expr) => {
  const report = await check(fixture.replace('(this.bits & (1 << index)) !== 0', expr));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test.each(['NonNegativeInteger', 'uint8'])('a shift count of type %s', async (type) => {
  const source = fixture.replace('{number}', `{${type}}`);
  expect(await check(source)).toEqual({ verified: ['Mask.set'], diagnostics: [] });
  expect((await check(source.replace('|=', '^='))).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('a mask can be any number in a check of safe integers', async () => {
  expect(await check(fixture, 'safe-integer')).toEqual({ verified: ['Mask.set'], diagnostics: [] });
  expect((await check(fixture.replace('|=', '^='), 'safe-integer')).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
});

test('a mask in a class with an invariant', async () => {
  const source = fixture.replace(
    'class Mask {',
    '/** @invariant this.lo <= this.hi */\nclass Mask {\n  lo = 0;\n  hi = 0;',
  );
  expect(await check(source)).toEqual({ verified: ['Mask.set'], diagnostics: [] });
  expect((await check(source.replace(';}', '; this.lo = this.hi + 1;}'))).diagnostics[0]?.message).toBe(
    'Precondition failed calling Mask invariant at exit',
  );
});

test('boolean operations on mask comparisons preserve the selected bit', async () => {
  const selected = '(this.bits & (1 << index)) !== 0';
  const combined = '!((' + selected + ') === (0 !== 0)) && (' + selected + ' || (this.bits | 0) === 0)';
  expect((await check(fixture.replace(selected, combined))).diagnostics).toEqual([]);
});

test('a return at the end changes nothing', async () => {
  expect((await check(fixture.replace('1 << index;', '1 << index; return;'))).diagnostics).toEqual([]);
});

test.each([
  ['this.bits |=', 'index |=', 'Postcondition failed'],
  ['this.bits |=', 'this.bits +=', 'Postcondition failed'],
  ['this.bits |= 1 << index;', 'if (index > 0) this.bits |= 1 << index;', 'Postcondition failed'],
  ['1 << index;', '4294967296 | index;', 'Postcondition failed'],
  ['1 << index;', '((index | 0) === 0) | 1;', 'Field bits is given a value of another type in line'],
  ['!== 0', '!==', 'Expected one contract argument'],
  ['!== 0', '|| 0', 'Expected boolean, got float64'],
  ['!== 0', '!== 0; true', 'Expected one contract argument'],
])('rejects the mask change %s → %s', async (before, after, message) => {
  const report = await check(fixture.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(message);
});
