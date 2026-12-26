import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions, createVerificationSession } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'ownership-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const load = (name: string) => import(pathToFileURL(resolve('submodules/three.js/src/math', name + '.js')).href);
const file = join(dir, 'Box.js');
const options = { isolated: true, numericMode: 'float64' } as const;
const helpers = `
export class Vector {
  x = 0;
  /** @param {number} x
   * @writes this.x
   * @ensures Object.is(this.x,x)
   */
  put(x){this.x=x;return this;}
}
/** @invariant this.radius >= 0 */
export class Sphere {
  constructor(){
    this.radius = 0;
    /** @type {Vector} */
    this.center = new Vector();
  }
  /** @writes this.radius
   * @ensures this.radius === 2
   */
  resize(){this.radius=2;return this;}
}`;
const box = `
import {Vector,Sphere} from './shapes.js';
/** @invariant this.size >= 0 */
class Box {
  size = 0;
  constructor(){
    /** @type {Vector} */
    this.min = new Vector();
    /** @type {Vector} */
    this.max = new Vector();
  }
  /** @param {Sphere} target
   * @requires target.center !== this.min
   * @requires target.center !== this.max
   * @preserves this.min.x, this.max.x
   * @writes target.center.x, target.radius
   * @ensures result === target
   * @ensures Object.is(target.center.x, (old(this.min.x)+old(this.max.x))*0.5)
   * @ensures target.radius === 2
   */
  sphere(target){
    target.center.put((this.min.x+this.max.x)*0.5);
    return target.resize();
  }
}`;
function write(text = box, helper = helpers) {
  writeFileSync(file, text);
  writeFileSync(join(dir, 'shapes.js'), helper);
  return [file];
}
const check = (text = box, helper = helpers) => verifyWithAssumptions(write(text, helper), options);
test('composes imported write permissions with nested arguments and class invariants', async () => {
  const report = await check();
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions[0].permissions).toMatchObject({
    preserves: ['this.min.x', 'this.max.x'],
    writes: ['target.center.x', 'target.radius'],
  });
  const direct = box.replace(
    'target.center.put((this.min.x+this.max.x)*0.5);',
    'target.center.x=(this.min.x+this.max.x)*0.5;',
  );
  expect((await check(direct)).diagnostics).toEqual([]);
  const stores = direct.replace('return target.resize();', 'target.radius=2;return target;');
  expect((await check(stores)).diagnostics).toEqual([]);
  expect((await check(stores.replace('target.radius=2', 'target.radius=-1'))).diagnostics.length).toBeGreaterThan(0);
});
test.each(['min', 'max'])('forbids writes reaching the live %s through an alias', async (key) => {
  const report = await check(box.replace(' * @requires target.center !== this.' + key, ''));
  expect(report.diagnostics[0].message).toContain('preservation of this.' + key + '.x');
});
test('rejects a callee violating its own frame even when caller permits that store', async () => {
  expect((await check(box, helpers.replace('@writes this.x', '@writes none'))).diagnostics[0].message).toContain(
    'Undeclared write',
  );
});
test('checks an imported invariant before returning to the caller and invalidates the cached proof', async () => {
  const session = createVerificationSession();
  expect((await session.verify(write(), options)).checked).toBe(1);
  expect((await session.verify(write(), options)).reused).toBe(1);
  const report = await session.verify(write(box, helpers.replace('this.radius >= 0', 'this.radius >= 3')), options);
  expect(report.checked).toBe(1);
  expect(report.diagnostics[0].message).toContain('Sphere invariant');
});
test('checks receiver invariant even if the explicit postcondition says nothing about it', async () => {
  const shift = `/** @invariant this.lo <= this.hi */
    class Span {
      lo = 0;
      hi = 0;
      /** @ensures result === this */
      reset(){this.lo=this.hi;return this;}
    }`;
  expect((await check(shift)).diagnostics).toEqual([]);
  expect((await check(shift.replace('this.lo=this.hi', 'this.lo=this.hi+1'))).diagnostics[0].message).toContain(
    'Span invariant',
  );
});
test('fork Box3 target sharing mutates either endpoint', async () => {
  const { Box3 } = await load('Box3');
  const { Vector3 } = await load('Vector3');
  const { Sphere } = await load('Sphere');
  for (const key of ['min', 'max']) {
    const b = new Box3(new Vector3(), new Vector3(4, 0, 0));
    const before = b[key].x;
    b.getBoundingSphere(new Sphere(b[key]));
    expect(b[key].x).not.toBe(before);
  }
});
test('rejects temporary writes even if restored on return', async () => {
  const text = `class V {
    x = 0;
    /** @preserves this.x
     * @ensures Object.is(this.x,old(this.x))
     */
    restore(){const x=this.x; this.x=0; this.x=x;return this;}
  }`;
  expect((await check(text)).diagnostics[0].message).toContain('preservation of this.x');
});
test('compose actual fork Vector3 writes through a nested sphere center', async () => {
  copyFileSync(resolve('submodules/three.js/src/math/Vector3.js'), join(dir, 'Vector3.js'));
  const helper = `import {Vector3} from './Vector3.js';
    export class Sphere {
      constructor(){
        /** @type {Vector3} */
        this.center=new Vector3();
      }
    }`;
  const text = `import {Vector3} from './Vector3.js';
  import {Sphere} from './shapes.js';
  class Box{
    constructor(){
      /** @type {Vector3} */
      this.min=new Vector3();
    }
    /** @param {Sphere} target
     * @requires this.min !== target.center
     * @preserves this.min.x, this.min.y, this.min.z
     * @writes target.center.x, target.center.y, target.center.z
     * @ensures Object.is(target.center.x,old(this.min.x))
     */
    fromMinimum(target){return target.center.copy(this.min);}
  }`;
  expect((await check(text, helper)).diagnostics).toEqual([]);
  expect(
    (await check(text.replace('@requires this.min !== target.center', ''), helper)).diagnostics[0].message,
  ).toContain('preservation');
});
