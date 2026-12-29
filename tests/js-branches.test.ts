import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect, afterAll } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'js-branches-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(text: string) {
  const file = join(dir, 'entry.js');
  writeFileSync(file, text);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const example = `
class Point {
 x=0;
 /** @param {number} x
  * @param {boolean} [double=true]
  * @param {number} [shift=3]
  */
 set(x,double=true,shift=3){this.x=(double?2:1)*x+shift;return this;}
 /** @param {number} v */
 add(v){this.x+=v;return this;}
 /** @param {Point} other
  * @param {boolean} yes
  * @requires this.x === 5
  * @ensures result === this
  * @ensures this.x === (yes ? 19 : 8)
  */
 move(other,yes){
   const out=this;
   return yes ? out.set(this.x,undefined,4).add(5) : out.set(this.x,false);
 }
}`;
test('models explicit undefined and omissions, preserving chain order and identity', async () => {
  expect(await check(example)).toEqual({ verified: ['Point.move'], diagnostics: [] });
  for (const mutation of [
    example.replace('out.set', 'other.set'),
    example.replace('.set(this.x,undefined,4).add(5)', '.add(5).set(this.x,undefined,4)'),
  ]) {
    expect((await check(mutation)).diagnostics[0]?.message).toMatch(/identity|Postcondition failed/);
  }
});
test('rejects unsupported defaults, missing required arguments and unresolved dispatch', async () => {
  expect((await check(example.replace('shift=3){', 'shift=read()){'))).diagnostics[0]?.message).toMatch(
    /parameter default/,
  );
  expect((await check(example.replace('this.x,false', 'undefined,false'))).diagnostics[0]?.message).toMatch(
    /Expected every argument of out\.set/,
  );
  expect((await check(example.replace('out.set', 'out.unknown'))).diagnostics[0]?.message).toMatch(
    /unique instance method/,
  );
});

test('guards branch preconditions and checks scalar returns', async () => {
  const source = `class Scalar {
 /** @requires this.x >= 0 */
 value(){return this.x;}
 /** @ensures result === (this.x >= 0 ? this.x : 0) */
 nonnegative(){return this.x >= 0 ? this.value() : 0;}
 }`;
  expect(await check(source)).toEqual({ verified: ['Scalar.value', 'Scalar.nonnegative'], diagnostics: [] });
  expect((await check(source.replace('return this.x >=', 'return this.x <'))).diagnostics[0]?.message).toMatch(
    /Precondition failed/,
  );
});
