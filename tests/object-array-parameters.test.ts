import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-parameters-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let count = 0;
async function check(source: string) {
  const file = join(dir, 'input' + ++count + '.js');
  writeFileSync(
    file,
    `
class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @param {Point} other */
  copy(other) { this.x = other.x; return this; }
}
${source}`,
  );
  const { verified, diagnostics } = await verify([file], { isolated: true, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const triangle = `
export class Triangle {
  constructor() {
    /** @type {Point} */
    this.a = new Point();
    /** @type {Point} */
    this.b = new Point();
    /** @type {Point} */
    this.c = new Point();
  }
  /** @param {Array<Point>} points
   * @param {int} i0
   * @param {int} i1
   * @param {int} i2
   * @requires points.length === 3
   * @requires i0 === 0 && i1 === 1 && i2 === 2
   * @requires this.a !== this.b && this.a !== this.c
   * @ensures Object.is(this.a.x, old(points[i0].x))
   * @ensures result === this */
  set(points, i0, i1, i2) {
    this.a.copy(points[i0]);
    this.b.copy(points[i1]);
    this.c.copy(points[i2]);
    return this;
  }
}`;

test('array parameters distinguish points and account for aliases of the destination', async () => {
  expect(await check(triangle)).toEqual({ verified: ['Triangle.set'], messages: [] });
  expect(await check(triangle.replace('copy(points[i0])', 'copy(points[i1])'))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  expect((await check(triangle.replace('this.a !== this.b && ', ''))).verified).toEqual([]);
});

const positions = Array.from({ length: 9 }, (_, i) => i);
// A write must not overwrite an earlier output or destroy a later input.
const distinct = positions.flatMap((i) =>
  positions
    .slice(0, i)
    .map(
      (j) =>
        `@requires this.coefficients[${j}] !== this.coefficients[${i}] && this.coefficients[${j}] !== points[${i}]`,
    ),
);
const copied = positions.map((i) => `@ensures Object.is(this.coefficients[${i}].x, old(points[${i}].x))`);
const coefficients = `
export class Coefficients {
  constructor() {
    /** @type {Array<Point>} */
    this.coefficients = [];
  }
  /** @param {Array<Point>} points
   * @requires points.length === 9
   * @requires this.coefficients.length === 9
   * @requires points[0] === points[1]
   * ${[...distinct, ...copied].join('\n   * ')}
   * @ensures result === this */
  set(points) {
    for(let i=0;i<9;i++) this.coefficients[i].copy(points[i]);
    return this;
  }
}`;

test('copies nine object elements with shared inputs', async () => {
  expect(await check(coefficients)).toEqual({ verified: ['Coefficients.set'], messages: [] });
  expect((await check(coefficients.replace('points[i]', 'points[0]'))).messages).toContain('Postcondition failed');
});

test('variable positions need both a length and bounds on each index', async () => {
  const missing = await check(triangle.replace('@requires points.length === 3', ''));
  expect(missing.verified).toEqual([]);
  expect(missing.messages[0]).toContain('points.length === N');
  const outside = await check(triangle.replace('i2 === 2', 'i2 === 3'));
  expect(outside.verified).toEqual([]);
  expect(outside.messages).toContain('Array index out of bounds');
});

test('an instance scan preserves the receiver on the empty path and checks each index', async () => {
  const source = `
export class Box {
  constructor() { this.max = 0; }
  /** @param {Point} point
   * @ensures this.max >= old(this.max) || Number.isNaN(point.x) || Number.isNaN(old(this.max)) */
  expand(point) { this.max = Math.max(this.max, point.x); }
  /** @param {Array<Point>} points
   * @ensures implies(points.length === 0, Object.is(this.max, old(this.max))) */
  setFromPoints(points) {
    for (let i = 0, il = points.length; i < il; i++) this.expand(points[i]);
  }
}`;
  expect(await check(source)).toEqual({ verified: ['Box.expand', 'Box.setFromPoints'], messages: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).messages).toEqual(['Postcondition failed']);
  expect((await check(source.replace('i < il', 'i <= il'))).messages).toEqual(['Array index out of bounds']);
});
