import { afterAll, test, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-stride-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const options = { isolated: true, numericMode: 'float64' } as const;
function fixture(text: string) {
  const path = join(dir, 'vertex.js');
  writeFileSync(path, text);
  return [path];
}
function check(source: string) {
  return verify(fixture(source), options);
}
function vertex(interleaved = false) {
  const owner = interleaved ? 'InterleavedBufferAttribute' : 'BufferAttribute';
  const file = 'submodules/three.js/src/core/' + owner + '.js';
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const method = source.statements
    .filter(ts.isClassDeclaration)
    .find((s) => s.name?.text === owner)!
    .members.find((m) => m.name?.getText() === 'setXYZ')!;
  const view = interleaved ? 'this.data.array' : 'this.array';
  const stride = interleaved ? 'this.data.stride' : 'this.itemSize';
  const offset = interleaved ? 'this.offset' : '0';
  return `class Vertex {
 /** @param {number} index
  * @param {number} x
  * @param {number} y
  * @param {number} z
  * @requires stridedFloat64(${view}, ${stride}, ${offset}, 3, index)
  * @requires completeRow(${view})
  * @requires this.normalized === false
  * @writes ${view}
  * @ensures result === this
  * @ensures writesRow(${view}, x, y, z)
  */
 ${method.getText()}
 }`;
}

test.each([true, false])(
  'checks the original fork setter and every untouched cell (interleaved %s)',
  async (interleaved) => {
    const result = await verifyWithEvidence(fixture(vertex(interleaved)), options);
    expect(result.diagnostics).toEqual([]);
    expect(result.verified).toEqual(['Vertex.setXYZ']);
    expect(result.evidence[0].permissions?.ranges).toContainEqual(expect.stringContaining('@ensures writesRow('));
    expect(result.evidence[0].permissions?.writes).toEqual([interleaved ? 'this.data.array' : 'this.array']);
  },
);

test('rejects incomplete and empty vertices and invalid row layout', async () => {
  for (const length of [0, 1, 2, 4, 5]) {
    const code = vertex().replace(
      'completeRow(this.array)',
      `this.array.length === ${length}
 * @requires index === ${length < 3 ? 0 : 1}
 * @requires this.itemSize === 3`,
    );
    expect((await check(code)).diagnostics[0]).toMatchObject({
      message: 'Array index out of bounds',
      counterexample: expect.any(Object),
    });
  }
  expect(
    (await check(vertex().replace('completeRow(this.array)', 'this.itemSize === 2'))).diagnostics[0]?.message,
  ).toBe('Unsatisfiable preconditions');
});

test('rejects incorrect stores, neighboring clobbers and omitted permissions', async () => {
  const clobber = vertex().replace('return this;', 'this.array[index - 1] = x; return this;');
  for (const [code, message] of [
    [vertex().replace('index + 2', 'index + 3'), 'Array index out of bounds'],
    [vertex().replace('index + 2', 'index + 1'), 'Postcondition failed'],
    [vertex().replace('] = y;', '] = x;'), 'Postcondition failed'],
    [clobber, 'Array index out of bounds'],
    [clobber.replace('@writes', '@requires index > 0\n  * @writes'), 'Postcondition failed'],
  ])
    expect((await check(code)).diagnostics[0]?.message).toBe(message);
  expect((await check(vertex().replace('@writes this.array', '@writes none'))).diagnostics[0]?.message).toMatch(
    /Undeclared write/,
  );
});

test('an arbitrary overlapping view can lose a previously established cell', async () => {
  const source = vertex().replace(
    '@ensures result',
    '@ensures unchangedRange(this.saved, 0, this.saved.length)\n * @ensures result',
  );
  expect((await check(source)).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect(
    (await check(source.replace('@writes', '@requires disjointStorage(this.array, this.saved)\n * @writes')))
      .diagnostics,
  ).toEqual([]);
});

test('rejects a stale fact through a shifted view while proving an untouched suffix', async () => {
  const source = vertex().replace(
    '@writes',
    `@requires index === 1
 * @requires this.itemSize === 3
 * @requires this.array.length === 9
 * @requires this.saved.length === 5
 * @requires sharedFloat64(this.saved, this.array, 4)
 * @ensures unchangedRange(this.saved, 2, 5)
 * @writes`,
  );
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('2, 5)', '1, 5)'))).diagnostics[0]?.message).toBe('Postcondition failed');
  const path = join(process.cwd(), 'submodules/three.js/src/core/BufferAttribute.js');
  const { BufferAttribute } = await import(/* @vite-ignore */ path);
  const array = new Float64Array(9);
  const saved = array.subarray(4);
  const previous = saved.slice();
  new BufferAttribute(array, 3).setXYZ(1, 10, 11, 12);
  expect(saved[1]).toBe(12);
  expect(saved.slice(2)).toEqual(previous.slice(2));
});
test('checks intermediate arithmetic and rejects unsupported effects', async () => {
  const original = vertex();
  expect(
    (await check(original.replace('index + 1', 'index + 9007199254740991 - 9007199254740991 + 1'))).diagnostics[0]
      ?.message,
  ).toBe('Unsafe integer arithmetic');
  for (const change of [
    original.replace('this.itemSize, 0, 3', 'this.itemSize, 1, 3'),
    original.replace('return this;', 'this.other(); return this;'),
    original.replace('return this;', 'return null;'),
    original.replace('this.normalized === false', 'this.normalized === true'),
    original.replace('@writes', '@reads this.array\n * @writes'),
  ])
    expect((await check(change)).verified).toEqual([]);
});

test('checks numeric JSDoc in strided stores', async () => {
  const source = vertex().replace('{number} index', '{NonNegativeInteger} index').replaceAll('{number}', '{float64}');
  expect((await check(source.replaceAll('{float64}', '{float32}'))).diagnostics).toEqual([]);
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('] = y;', '] = x;'))).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['0, 3, index)', '0, index)', 'Unexpected arguments of stridedFloat64'],
  ['0, 3, index)', '0, 0, index)', 'positive literal width'],
  ['this.itemSize, 0', 'this.array, 0', 'Expected number, got object'],
  ['this.itemSize, 0', 'this.itemSize, offset', 'Unknown or unsupported variable'],
  ['0, 3, index)', '0, 3, row)', 'Unknown or unsupported variable'],
  ['{number} index', '{uint8} index', 'Type invariant failed: uint8'],
  ['{number} x', '{string} x', 'Expected float64, got string'],
  ['x, y, z)', 'x, y)', 'matching the layout width'],
  ['result === this', 'unchangedRange(this.array, 0, 1)', 'Postcondition failed'],
  ['result === this', 'unchangedRange(this.saved, index, 1)', 'Postcondition failed'],
  ['result === this', 'result !== this', 'Postcondition failed'],
  ['index + 1', 'index + x', 'safe integer'],
  ['return this;', 'index *= this.itemSize; return this;', 'Unsafe integer arithmetic'],
  ['] = y;', '] += y;', 'Postcondition failed'],
])('rejects invalid strided contracts and addresses %s -> %s', async (before, after, reason) => {
  const result = await check(vertex().replace(before, after));
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain(reason);
});

test('respects parentheses in a strided address', async () => {
  expect((await check(vertex().replace('index + 1', '(index + 2) - 1'))).verified).toEqual(['Vertex.setXYZ']);
});

test('rejects multiple expressions in a row requirement', async () => {
  expect(
    (await check(vertex().replace('completeRow(this.array)', 'completeRow(this.array); true'))).diagnostics[0]?.message,
  ).toContain('Expected one contract argument');
});

test('a stride cannot also serve as the offset for a nonempty row', async () => {
  const source = vertex().replace('this.itemSize, 0', 'this.itemSize, this.itemSize');
  expect((await check(source)).diagnostics[0]?.message).toBe('Unsatisfiable preconditions');
});

test('a guard field comes from its false precondition rather than a fixed name', async () => {
  const renamed = vertex().replaceAll('normalized', 'scaled');
  expect((await check(renamed)).verified).toEqual(['Vertex.setXYZ']);
  // Without the precondition the guarded branch is an unsupported effect.
  expect((await check(renamed.replace('@requires this.scaled === false', ''))).verified).toEqual([]);
  // Another field's precondition does not skip this guard.
  expect((await check(renamed.replace('this.scaled === false', 'this.other === false'))).verified).toEqual([]);
  expect(
    (await check(renamed.replace('this.scaled === false', 'this.itemSize === false'))).diagnostics[0]?.message,
  ).toContain('Expected number, got boolean');
});

test('an offset can add an integer column parameter', async () => {
  const store = (address: string, offset = 'this.offset + column') => `class Cell {
 /** @param {NonNegativeInteger} index
  * @param {NonNegativeInteger} column
  * @param {number} value
  * @requires stridedFloat64(this.array, this.stride, ${offset}, 1, index)
  * @requires completeRow(this.array)
  * @writes this.array
  * @ensures result === this
  * @ensures writesRow(this.array, value)
  */
 set(index, column, value) { this.array[${address}] = value; return this; }
}`;
  expect((await check(store('index * this.stride + this.offset + column'))).verified).toEqual(['Cell.set']);
  expect((await check(store('index * this.stride + column'))).diagnostics[0]?.message).toBe('Postcondition failed');
  expect((await check(store('index * this.stride + column', 'column + 1'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  expect(
    (await check(store('index * this.stride + this.offset + column', 'this.offset + row'))).diagnostics[0]?.message,
  ).toContain('Unknown or unsupported variable');
});
