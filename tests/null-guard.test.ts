import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-null-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let number = 0;
async function check(s: string) {
  const path = join(dir, ++number + '.js');
  writeFileSync(path, s);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
const timer = `class Timer {
 value = 0;
 /** @param {number} time
  * @requires this.listener === null
  * @ensures Object.is(this.value,time)
  */
 tick(time){
   if(this.listener!==null && this.listener.hidden){this.value=0;}
   else {this.value=time!==undefined?time:clock.now();}
   return this;
 }
}`;
test('specializes a supplied timestamp and a null short-circuit guard', async () => {
  expect(await check(timer)).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
  expect(
    (await check(timer.replace('this.value=time!==undefined?time:clock.now()', 'this.value=1+time'))).diagnostics[0]
      ?.message,
  ).toBe('Postcondition failed');
});
test.each([
  ['@requires this.listener === null', ''],
  ['!==null &&', '!==null ||'],
  ['!==null &&', '===null &&'],
  ['this.value=0;', 'var time=0;'],
  ['time!==undefined', 'time===undefined'],
  ['return this;', 'this.listener = 1; return this;'],
  ['this.listener!==null', 'this.another!==null'],
  ['this.value=time', 'this.value=this.listener+time'],
  ['this.value=time', 'this.value=unknown+time'],
  // A caller that leaves the argument out reaches the clock.
  ['{number} time', '{number} [time]'],
])('rejects unavailable information %s %s', async (a, b) => {
  expect((await check(timer.replace(a, b))).diagnostics).toHaveLength(1);
});
const nested = `class Action {
 interpolant = null;
 /** @requires this.interpolant === null
  * @ensures Object.is(this.time,old(this.time))
  */
 stop(){
   const x=this.interpolant;
   if(x!==null){this.release(x);}
   this.interpolant=null;
   return this;
 }
 /** @requires this.interpolant === null
  * @ensures Object.is(this.time,old(this.time))
  */
 sync(){return this.stop();}
}`;
test('propagates a null-field assumption through calls on the same receiver', async () => {
  expect((await check(nested)).verified).toEqual(['Action.stop', 'Action.sync']);
  const bad = nested.replace(/\/\*\* @requires this.interpolant === null(?=[^/]*\*\/\s*sync)/, '/**');
  expect((await check(bad)).diagnostics[0]?.message).toBe('Precondition failed calling Action.stop');
  expect((await check(nested.replace('this.interpolant=null;', 'this.time=x;'))).diagnostics.length).toBeGreaterThan(0);
});

test('allows a statement before a null guard', async () => {
  const before = timer.replace('if(this.listener', 'let x=0; if(this.listener');
  expect(await check(before)).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
});

const store = `class Store {
  /** @type {number|null} */
  item = null;
  /** @param {number} n */
  fill(n) { this.item = n; }
  /** @requires this.item === null
   * @ensures result === 1
   */
  read() { if (this.item !== null) { return 2; } return 1; }
  /** @param {number} n
   * @requires this.item === null
   * @ensures result === 1
   */
  both(n) { this.fill(n); return this.read(); }
}`;
test('a field that is null in one method cannot be a number in another that it calls', async () => {
  const report = await check(store);
  expect(report.verified).not.toContain('Store.both');
  expect(report.diagnostics).toHaveLength(1);
});

test('the null precondition of a callee must hold for the object of the call', async () => {
  const pair = (clause: string) => `class Cell {
  constructor() {
    /** @type {number|null} */
    this.item = null;
  }
  /** @requires this.item === null
   * @ensures result === 1
   */
  read() { if (this.item !== null) { return 2; } return 1; }
  /** @param {Cell} other
   * @requires this.item === null${clause}
   * @ensures result === 2
   */
  both(other) { return this.read() + other.read(); }
}`;
  expect((await check(pair(' && other.item === null'))).verified).toEqual(['Cell.read', 'Cell.both']);
  const report = await check(pair(''));
  expect(report.verified).toEqual(['Cell.read']);
  expect(report.diagnostics[0]?.message).toBe('Precondition failed calling Cell.read');
});

test('a null precondition covers constant locals and only fields that hold no number', async () => {
  const local = (kind: string) =>
    timer.replace('if(this.listener!==null && this.listener', `${kind} l=this.listener; if(l!==null && l`);
  expect(await check(local('const'))).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
  expect((await check(local('let'))).verified).toEqual([]);
  const number = timer.replace('this.value=0;}', 'this.value=0;} if(this.other===1){this.value=this.other;}');
  const claim = number.replace('* @ensures', '* @requires this.other === null\n  * @ensures');
  expect((await check(claim)).verified).toEqual([]);
});
test('a null precondition of a callee does not make a number null', async () => {
  const source = `class Timer {
 constructor() { this.last = 0; this.value = 0; }
 /** @requires this.last === null
  * @ensures this.value === 1 */
 reset() { this.value = 1; return this; }
 /** @param {Timer} other
  * @requires this.last === null
  * @ensures this.value === 1 */
 run(other) { other.last = 1; this.value = 1; return this; }
}`;
  expect((await check(source)).verified).not.toContain('Timer.run');
});
