import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-alias-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

let index = 0;
function check(contract: string, body: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Point {
    x = 0;
    y = 0;
    /**
     * @param {Point} a
     * @param {Point} b
     * @return {Point}
     * ${contract}
     */
    change(a, b) {
      ${body}
      return this;
    }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('reads aliases after each write and retains the entry state for old()', async () => {
  const report = await check(
    `@ensures Object.is(this.y, this === b ? old(a.y) : old(b.x))
     * @ensures Object.is(a.x, a === this ? old(a.y) : old(a.x))
     * @ensures Object.is(b.y, b === this ? this.y : old(b.y))`,
    'this.x = a.y; this.y = b.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});

test('reports a bad in-place copy even when all arguments have identical fields', async () => {
  const report = await check(
    `@requires this.x === 1 && a.x === 1 && b.x === 1
     * @ensures this.y === 1`,
    'this.x = 2; this.y = a.x;',
  );
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.this.a': 'true' },
  });
});

test('distinct objects with equal coordinates permit a non-aliasing precondition', async () => {
  const report = await check(
    `@requires a !== this && this.x === 1 && a.x === 1
     * @ensures this.y === 1`,
    'this.x = 2; this.y = a.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});

test.each([
  'this === a && a === b && this !== b',
  'this === a && this === b && a !== b',
  'a === b && this === b && this !== a',
  'a === b && Object.is(a.x, -0) && Object.is(b.x, 0)',
])('rules out inconsistent identities or entry values: %s', async (condition) => {
  const report = await check(
    `@requires ${condition}
     * @ensures result === this`,
    'this.x = a.x;',
  );
  expect(report.diagnostics[0]?.message).toBe('Unsatisfiable preconditions');
});

test.each([
  'this !== a && this !== b && a !== b',
  'this === a && this !== b',
  'this === b && this !== a',
  'this !== a && a === b',
  'this === a && a === b',
])('keeps the alias partition satisfiable even with NaN fields: %s', async (condition) => {
  const report = await check(
    `@requires ${condition}
     * @requires Number.isNaN(this.x) && Number.isNaN(a.x) && Number.isNaN(b.x)
     * @ensures Number.isNaN(this.y)`,
    'this.y = a.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});

// Runs `body` on two holders that may be the same object, and an Attr.
async function holder(contract: string, body: string, param = 'Holder') {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Leaf { constructor() { this.v = 0; } }
class Attr {
  constructor() {
    this.v = 0;
    /** @type {Leaf} */
    this.g = new Leaf();
  }
}
class Holder {
  constructor() {
    /** @type {Attr} */
    this.f = new Attr();
    /** @type {Attr} */
    this.h = new Attr();
    /** @type {?Attr} */
    this.maybe = null;
    this.n = 0;
  }
  /** @param {${param}} third
   * @param {Attr} a
   * @returns {Holder}
   * ${contract} */
  touch(third, a) { ${body} return this; }
}
class Other {
  constructor() {
    /** @type {Attr} */
    this.f = new Attr();
    this.only = 0;
  }
}`,
  );
  const report = await verify([path], { isolated: true, numericMode: 'float64' });
  return report.diagnostics.map((d) => d.message);
}
const count = 'this.n = 1;';
const store = 'this.f = a;';

test.each([
  ['a field', '@ensures this.f === third.f || this !== third', count],
  ['a field of another class', '@ensures this.f === third.f || this !== third', count, 'Other'],
  ['a nested field', '@ensures this.f.g === third.f.g || this !== third', count],
  ['a field of a shared member', '@ensures this.f.g === third.f.g || this.f !== third.f', count],
  ['a field of a parameter', '@ensures this.f.g === a.g || this.f !== a', count],
  ['a member that nothing compares', '@ensures third.f.g === a.g || this.f !== a || this !== third', count],
  ['a value there', '@ensures Object.is(third.f.g.v, a.g.v) || this.f !== a || this !== third', count],
  ['a write through the shared member', '@ensures Object.is(third.f.v, 3) || this !== third', 'this.f.v = 3;'],
  ['entry values after a store', '@ensures old(this.f) === old(third.f) || this !== third', store],
  ['a store to another object', '@requires this !== third\n * @ensures third.f === old(third.f)', store],
  ['a nullable field', '@ensures (this.maybe === null) === (third.maybe === null) || this !== third', count],
])('the same object has the same reference fields: %s', async (_, contract, body, param?: string) => {
  expect(await holder(contract, body, param)).toEqual([]);
});

// Each contract is false for some inputs, so an assumption that excludes
// those inputs would verify it.
test.each([
  ['fields of two objects', '@ensures this.f === third.f', count],
  ['fields of objects of two classes', '@ensures this.f === third.f', count, 'Other'],
  ['nested fields of two objects', '@ensures this.f.g === third.f.g', count],
  ['fields with different names', '@ensures this.f === third.h || this !== third', count],
  ['two objects with a shared member', '@ensures this === third || this.f !== third.f', count],
  ['two members with a shared member', '@ensures this.f === third.f || this.f.g !== third.f.g', count],
  ['a member that nothing compares', '@ensures third.f.g === a.g || this.f !== a', count],
  ['one object', '@ensures this !== third', 'this.f.v = 1; third.f.v = 2;'],
  ['one object of two classes', '@ensures this !== third', 'this.f.v = third.only; third.f.v = 2;', 'Other'],
  ['two objects', '@ensures this === third', 'this.f.v = 1; third.f.v = 2;'],
  ['a stored field', '@ensures this.f === old(third.f) || this !== third', store],
  ['a stored field and its entry value', '@ensures this.f === old(this.f)', store],
  ['a write before a store', '@ensures Object.is(old(third.f.v), a.v) || this !== third', 'this.f.v = 1;' + store],
  ['distinct objects', '@requires this !== third\n * @ensures this.f !== third.f', store],
  ['one null field', '@ensures (this.maybe === null) === (third.maybe === null)', count],
  ['a null field of one object', '@ensures this.maybe !== null || this !== third', count],
])('does not assume more about reference fields: %s', async (_, contract, body, param?: string) => {
  expect(await holder(contract, body, param)).toEqual(['Postcondition failed']);
});

test('a read through the other name after a store is rejected', async () => {
  expect(await holder('@ensures third.f === old(third.f) || this !== third', store)).toEqual(['Postcondition failed']);
});

async function grid(length: number, ensures: string, body = 'this.n = 1;') {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Grid {
  constructor() {
    /** @type {Array<number>} */
    this.elements = [0, 0];
    /** @type {Array<number>} */
    this.cells = Array(${length}).fill(0);
    this.n = 0;
  }
  /** @param {Grid} other
   * @param {Array<number>} array
   * @returns {Grid}
   * @requires this.elements.length === 2
   * @requires other.cells.length === ${length}
   * @requires array.length === 2
   * @ensures ${ensures} */
  touch(other, array) { ${body} return this; }
}`,
  );
  const report = await verify([path], { isolated: true, numericMode: 'float64' });
  return report.diagnostics.map((d) => d.message);
}

test.each([
  ['different fields of different lengths', 3, 'this !== other'],
  ['different fields of one length', 2, 'this !== other || this.elements === other.cells'],
  ['a write to a different field', 2, 'this !== other || Object.is(other.cells[0], 7)', 'this.elements[0] = 7;'],
  ['an array and a field', 2, 'array !== other.cells'],
  ['an array and a field of one object', 2, 'this !== other || array !== this.elements || array === other.cells'],
  ['an array and a field of another length', 3, 'this !== other || array === this.elements'],
])('arrays of one object may be different: %s', async (_, length, ensures, body?: string) => {
  expect(await grid(length, ensures, body)).toEqual(['Postcondition failed']);
});

test('arrays of different lengths are different and a shared array has the same elements', async () => {
  expect(await grid(3, 'array !== other.cells')).toEqual([]);
  expect(await grid(2, 'array !== other.cells || Object.is(array[0], other.cells[0])')).toEqual([]);
});
