import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-object-arrays-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(contract: string, body: string) {
  const path = join(directory, 'case' + ++index + '.js');
  writeFileSync(
    path,
    `
    class Point {
      /** @param {number} factor */
      scale(factor) { this.x *= factor; return this; }
      negative() { return this.x < 0; }
      /** @requires ! (this.x < 0) */
      valid() { return true; }
    }
    class Bounds {
      constructor(a, b) {
        /** @type {Array<Point>} */
        this.points = [a,b];
        /** @type {Point} */
        this.min = a;
        /** @type {Point} */
        this.max = b;
      }
      /** ${contract} */
      test() { ${body} }
    }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const scan = (n: number) => `const points = this.points;
    for (let i=0; i<${n}; i++) {
      if (points[i].negative()) return false;
    }
    return true;`;

test('unrolls a fixed scan over typed object references and checks every element', async () => {
  const contract = `@requires this.points.length === 2
      * @ensures result === !(this.points[0].x < 0 || this.points[1].x < 0)`;
  expect(await check(contract, scan(2))).toEqual({
    verified: ['Point.valid', 'Bounds.test'],
    diagnostics: [],
  });
  expect((await check(contract, scan(1))).diagnostics[0]?.message).toBe('Postcondition failed');
  expect((await check(contract, scan(3))).diagnostics[0]?.message).toMatch(/constant index below a length/);
});

test.each(['', '@requires this.points.length === 1', '@requires this.points.length >= 1 && true'])(
  'requires a sufficient array length %s',
  async (req) => {
    const report = await check(req + '\n * @ensures true', 'return this.points[1].negative();');
    expect(report.verified).toEqual(['Point.valid']);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  },
);

test('proves an index from any precondition about the length', async () => {
  const method = (ensures: string) =>
    check(`@requires this.points.length === 2 && true\n * @ensures ${ensures}`, 'return this.points[1].negative();');
  expect((await method('result === (this.points[1].x < 0)')).verified).toEqual(['Point.valid', 'Bounds.test']);
  expect((await method('result === (this.points[0].x < 0)')).verified).toEqual(['Point.valid']);
});

test('checks chained writes with a shared right operand and aliased receivers', async () => {
  const post = `@ensures this.min.x === Infinity && this.min.y === Infinity
    * @ensures this.max.x === -Infinity`;
  const body = 'this.min.x = this.min.y = +Infinity; this.max.x = -Infinity; return this;';
  expect((await check(post, body)).diagnostics[0]?.counterexample).toMatchObject({
    'alias.this.min.this.max': 'true',
  });
  expect((await check('@requires this.min !== this.max\n * ' + post, body)).diagnostics).toEqual([]);
});

test('a leading rejection short-circuits the following call and checks its precondition', async () => {
  const contract = '@ensures result === !(this.min.x < 0)';
  const result = await check(contract, 'if (this.min.negative()) return false; return this.min.valid();');
  expect(result.diagnostics).toEqual([]);
  const bad = await check(contract, 'if (this.max.negative()) return false; return this.min.valid();');
  expect(bad.diagnostics[0]?.message).toMatch(/Precondition failed/);
});

test('a bounded search ignores inactive entries and rejects a stale pool scan', async () => {
  const contract = `@requires this.points.length === 2
    * @requires this.count <= 2
    * @ensures result === ((this.count > 0 && this.points[0].x < 0) || (this.count > 1 && this.points[1].x < 0))`;
  const body = 'for(let i=0;i<this.count;i++){if(this.points[i].negative()) return true;} return false;';
  expect((await check(contract, body)).diagnostics).toEqual([]);
  expect((await check(contract, body.replace('this.count', '2'))).diagnostics[0]?.message).toBe('Postcondition failed');
  expect((await check(contract.replace('this.count <= 2', 'true'), body)).diagnostics[0]?.message).toMatch(
    /constant index below a length/,
  );
  expect((await check(contract.replace('this.count <= 2', 'this.count <= 3'), body)).diagnostics[0]?.message).toMatch(
    /constant index below a length/,
  );
});

test('search guards cover both the current count and earlier successful exits', async () => {
  const contract = `@requires this.points.length === 2
    * @requires this.count <= 2
    * @requires this.count <= 0 || this.points[0].x >= 0
    * @ensures result === (this.count > 0)`;
  const body = 'for(let i=0;i<this.count;i++){if(this.points[i].valid()) return true;} return false;';
  expect((await check(contract, body)).diagnostics).toEqual([]);
  expect((await check(contract.replace('this.count <= 0', 'this.count <= 1'), body)).diagnostics[0]?.message).toMatch(
    /Precondition failed/,
  );
});

test('ordered calls in a fixed loop preserve alias effects', async () => {
  const contract = `@requires this.points.length === 2
      * @requires this.points[0].x === 1
      * @ensures this.points[0].x === 2`;
  const body = 'for(let i=0;i<2;i++){this.points[i].scale(2);} return this;';
  const report = await check(contract, body);
  expect(report.diagnostics[0]?.counterexample).toMatchObject({
    'alias.this.points.0.this.points.1': 'true',
  });
  const distinct = '@requires this.points[0] !== this.points[1]\n * ' + contract;
  expect((await check(distinct, body)).diagnostics).toEqual([]);
});

async function indexed(body: string) {
  const path = join(directory, 'indexed' + ++index + '.js');
  writeFileSync(
    path,
    `
export class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}
export class Path {
  constructor() {
    /** @type {Array<Point>} */
    this.points = [];
    /** @type {Array<number>} */
    this.weights = [];
  }
  ${body}
}`,
  );
  const { verified, diagnostics } = await verify([path], { isolated: true, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('a variable index into an ordinary array field needs its own bounds proof', async () => {
  const body = `
  /**
   * @requires 0 <= i && i < this.points.length
   * @ensures result === this.points[i]
   * @param {int} i
   * @returns {Point}
   */
  getPoint(i) { return this.points[i]; }
  /**
   * @requires 0 <= i && i < this.weights.length
   * @ensures Object.is(result, this.weights[i])
   * @param {int} i
   * @returns {number}
   */
  getWeight(i) { return this.weights[i]; }`;
  expect(await indexed(body)).toEqual({ verified: ['Path.getPoint', 'Path.getWeight'], messages: [] });
  expect((await indexed(body.replaceAll('0 <= i && ', ''))).verified).toEqual([]);
});

test('array elements at different positions can be different objects or the same object', async () => {
  const body = `
  /** @param {int} i
   * @param {int} j
   * @requires 0 <= i && i < this.points.length
   * @requires 0 <= j && j < this.points.length
   * @requires i !== j
   * @ensures this.points[i].x === 1 */
  set(i, j) {
    this.points[i].x = 1;
    this.points[j].x = 2;
  }`;
  expect(await indexed(body)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await indexed(body.replace('i !== j', 'this.points[i] !== this.points[j]'))).toEqual({
    verified: ['Path.set'],
    messages: [],
  });
});

test('an index and an array both contribute to the identity of a numeric element', async () => {
  const body = `
  /** @param {int} i
   * @param {int} j
   * @requires 0 <= i && i < this.weights.length
   * @requires 0 <= j && j < this.weights.length
   * @ensures Object.is(result, this.weights[j])
   * @returns {number} */
  get(i, j) { return this.weights[i]; }`;
  expect(await indexed(body)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await indexed(body.replace('@ensures', '@requires i === j\n   * @ensures'))).toEqual({
    verified: ['Path.get'],
    messages: [],
  });
});

test('an unguarded read is rejected even when the contract does not read the element', async () => {
  const result = await indexed(`
  /** @param {int} i
   * @ensures true
   * @returns {number} */
  get(i) { return this.weights[i]; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages).toContain('Array index out of bounds');
});

test('two arrays of the same length can have different elements at the same index', async () => {
  const body = `
  /** @param {int} i
   * @param {Path} other
   * @requires 0 <= i && i < this.weights.length
   * @requires other.weights.length === this.weights.length
   * @ensures Object.is(result, other.weights[i])
   * @returns {number} */
  get(i, other) { return this.weights[i]; }`;
  expect(await indexed(body)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await indexed(body.replace('@ensures', '@requires this === other\n   * @ensures'))).toEqual({
    verified: ['Path.get'],
    messages: [],
  });
});

test('a point target is fresh only when omitted and can otherwise be an element of the path', async () => {
  const body = `
  /** @param {int} i
   * @param {Point} optionalTarget
   * @requires 0 <= i && i < this.points.length
   * @returns {Point}
   * @ensures result === optionalTarget
   * @ensures Object.is(result.x, old(this.points[i].x) + 1) */
  getPoint(i, optionalTarget = new Point()) {
    const points = this.points;
    optionalTarget.x = points[i].x + 1;
    return optionalTarget;
  }
  /** @param {int} i
   * @requires 0 <= i && i < this.points.length
   * @ensures Object.is(this.points[i].x, old(this.points[i].x)) */
  sample(i) { this.getPoint(i); }`;
  expect(await indexed(body)).toEqual({ verified: ['Path.getPoint', 'Path.sample'], messages: [] });
  expect((await indexed(body.replace('this.getPoint(i)', 'this.getPoint(i, this.points[i])'))).messages).toContain(
    'Postcondition failed',
  );
  expect((await indexed(body.replace('return optionalTarget;', 'return new Point();'))).verified).not.toContain(
    'Path.getPoint',
  );
});

async function writeParameter(
  claim: string,
  bounds = '0 <= offset && offset < array.length',
  body = 'array[offset] = this.x;',
) {
  const path = join(directory, 'case' + ++index + '.js');
  writeFileSync(
    path,
    `export class Vector {
  constructor() { this.x = 0; }
  /**
   * @param {Array<float64>} array
   * @param {int} offset
   * @requires ${bounds}
   * @ensures target: ${claim}
   */
  toArray(array, offset) { ${body} }
}`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('a method writes a number array parameter at a bounded index', async () => {
  const claim = 'Object.is(array[offset], this.x)';
  expect(await writeParameter(claim)).toEqual({ verified: ['Vector.toArray'], diagnostics: [] });
  expect((await writeParameter('!' + claim)).diagnostics).toMatchObject([
    {
      line: 7,
      clause: 'target',
      message: 'Postcondition failed',
      counterexample: { offset: expect.any(String) },
    },
  ]);
  expect((await writeParameter('true', 'offset === array.length')).diagnostics[0]?.message).toMatch(/out of bounds/);
  expect((await writeParameter('true', undefined, 'array[offset] = this.x = 1;')).diagnostics[0]?.message).toMatch(
    /only fields/,
  );
});

test('a second indexed write can overwrite the first at the same offset', async () => {
  const body = 'array[offset] = this.x; array[other] = 1;';
  const path = join(directory, 'case' + ++index + '.js');
  writeFileSync(
    path,
    `class Vector {
    constructor() { this.x = 0; }
    /**
     * @param {Array<float64>} array
     * @param {int} offset
     * @param {int} other
     * @requires 0 <= offset && offset < array.length && 0 <= other && other < array.length
     * @ensures saved: Object.is(array[offset], this.x)
     */
    write(array, offset, other) { ${body} }
  }`,
  );
  const report = await verify([path], { isolated: true, numericMode: 'float64' });
  expect(report.diagnostics).toMatchObject([{ clause: 'saved', message: 'Postcondition failed' }]);
  const model = report.diagnostics[0]!.counterexample!;
  expect(model.offset).toBeDefined();
  expect(model.other).toBe(model.offset);
});
