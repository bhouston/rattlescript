import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-matrix-columns-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;

// Reduced from Three.js: Matrix3.extractBasis and Matrix4.extractBasis pass a
// literal column through Vector3.setFromMatrix3Column / setFromMatrixColumn
// into Vector3.fromArray. The column stride is the matrix order, while a
// vector always reads three consecutive cells.
function basis(
  width: 9 | 16,
  contract: string,
  options: { columns?: string[]; stride?: number; params?: string; helper?: string; prefix?: string } = {},
) {
  const { columns = ['0', '1', '2'], stride = width === 9 ? 3 : 4, params = '', prefix = '' } = options;
  const helper = options.helper ?? 'index * ' + stride;
  const path = join(directory, `case${++count}.js`);
  writeFileSync(
    path,
    `class Vector3 {
  /** @param {number} x
   * @param {number} y
   * @param {number} z */
  constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
  /** @param {Matrix} m
   * @param {NonNegativeInteger} index
   * @return {Vector3} */
  setFromMatrixColumn(m, index) { return this.fromArray(m.elements, ${helper}); }
  /** @param {Array<number>} array
   * @param {NonNegativeInteger} [offset=0]
   * @return {Vector3} */
  fromArray(array, offset = 0) {
    this.x = array[offset];
    this.y = array[offset + 1];
    this.z = array[offset + 2];
    return this;
  }
}
class Matrix {
  constructor() { /** @type {Array<number>} */ this.elements = []; }
  /** @param {Vector3} xAxis
   * @param {Vector3} yAxis
   * @param {Vector3} zAxis
   * ${params}
   * @return {Matrix}
   * @requires this.elements.length === ${width}
   * ${contract}
   */
  extractBasis(xAxis, yAxis, zAxis${params ? ', k' : ''}) {
    ${prefix}
    xAxis.setFromMatrixColumn(this, ${columns[0]});
    yAxis.setFromMatrixColumn(this, ${columns[1]});
    zAxis.setFromMatrixColumn(this, ${columns[2]});
    return this;
  }
}`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const distinct = '@requires xAxis !== yAxis && xAxis !== zAxis && yAxis !== zAxis';
const column = (axis: string, start: number) =>
  ['x', 'y', 'z'].map((c, i) => `@ensures Object.is(${axis}.${c}, old(this.elements[${start + i}]))`).join('\n   * ');
const columns = (stride: number) =>
  ['xAxis', 'yAxis', 'zAxis'].map((axis, i) => column(axis, i * stride)).join('\n   * ');
const verified = { verified: ['Matrix.extractBasis'], diagnostics: [] };

test('resolves literal columns of a 9-element matrix through inlined helpers', async () => {
  expect(await basis(9, `${distinct}\n   * @ensures result === this\n   * ${columns(3)}`)).toEqual(verified);
});

test('resolves literal columns of a 16-element matrix with stride 4 and vector width 3', async () => {
  expect(await basis(16, `${distinct}\n   * @ensures result === this\n   * ${columns(4)}`)).toEqual(verified);
});

test('rejects a contract naming the wrong column', async () => {
  const report = await basis(9, `${distinct}\n   * ${column('yAxis', 6)}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('rejects a contract assuming stride 3 on a 16-element matrix', async () => {
  const report = await basis(16, `${distinct}\n   * ${column('yAxis', 3)}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('rejects a column outside a 9-element matrix', async () => {
  const report = await basis(9, distinct, { columns: ['0', '1', '3'] });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(
    'Expected a constant index below a length that a precondition states',
  );
});

test('rejects a vector read that crosses the end of the storage', async () => {
  // Column 2 with stride 4 starts in bounds at 8 but reads cell 9.
  const report = await basis(9, distinct, { stride: 4 });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(
    'Expected a constant index below a length that a precondition states',
  );
});

test.each([
  ['a parameter', 'k', 'index * 3'],
  ['a guarded parameter', 'k', 'index * 3'],
  ['a fractional product', '1', 'index * 0.5'],
  ['a quotient', '2', 'index / 1'],
])('rejects an index that is not a fixed integer: %s', async (name, col, helper) => {
  const guard = name.startsWith('a guarded') ? '\n   * @requires k >= 0 && k <= 2 && Number.isInteger(k)' : '';
  const report = await basis(9, distinct + guard, {
    columns: ['0', col, '2'],
    params: '@param {NonNegativeInteger} k',
    helper,
  });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(
    'Expected a constant index below a length that a precondition states',
  );
});

test('resolves columns after an early return, as in Matrix4.extractBasis', async () => {
  const prefix = 'if (this.elements[15] === 0) { return this; }';
  const guarded = (start: number) =>
    `@ensures old(this.elements[15]) === 0 || Object.is(zAxis.y, old(this.elements[${start}]))`;
  expect(await basis(16, `${distinct}\n   * ${guarded(9)}`, { prefix })).toEqual(verified);
  const report = await basis(16, `${distinct}\n   * ${guarded(7)}`, { prefix });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('folds an omitted offset to the callee default', async () => {
  const options = { helper: 'undefined' };
  expect(await basis(16, `${distinct}\n   * ${column('zAxis', 0)}`, options)).toEqual(verified);
  const report = await basis(16, `${distinct}\n   * ${column('zAxis', 8)}`, options);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('keeps the alias check when two output vectors are the same object', async () => {
  const report = await basis(9, columns(3));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
  // The later write wins when the outputs alias.
  expect(
    await basis(
      9,
      `@requires xAxis === yAxis && xAxis !== zAxis\n   * ${column('xAxis', 3)}\n   * ${column('zAxis', 6)}`,
    ),
  ).toEqual(verified);
});
