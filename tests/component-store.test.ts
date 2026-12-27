import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, test, expect } from 'vitest';
import { TypedStore, verify } from '../packages/core/src/verify.js';

const owner = 'InterleavedBufferAttribute';
const core = resolve('submodules/three.js/src/core');
const load = (name: string) => import(pathToFileURL(join(core, name + '.js')).href);

const layouts = [
  { length: 1, stride: 1, width: 1, offset: 0 },
  { length: 12, stride: 6, width: 3, offset: 1 },
  { length: 35, stride: 7, width: 2, offset: 5 },
];

// A single-component store is a width-one strided row whose offset adds the
// column parameter to the attribute offset.
const dir = mkdtempSync(join(tmpdir(), 'component-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let cases = 0;
function check(source: string) {
  const path = join(dir, 'case' + ++cases + '.js');
  writeFileSync(path, source);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
function setComponent(interleaved: boolean) {
  const name = interleaved ? owner : 'BufferAttribute';
  const file = join(core, name + '.js');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  return source.statements
    .filter(ts.isClassDeclaration)
    .find((s) => s.name?.text === name)!
    .members.find((m) => m.name?.getText() === 'setComponent')!
    .getText();
}
function store(interleaved: boolean, body = setComponent(interleaved), extra = '') {
  const view = interleaved ? 'this.data.array' : 'this.array';
  const layout = interleaved
    ? 'this.data.array, this.data.stride, this.offset + component'
    : 'this.array, this.itemSize, component';
  return `class Attribute {
 /** @param {NonNegativeInteger} index
  * @param {NonNegativeInteger} component
  * @param {float64} value
  * @requires stridedFloat64(${layout}, 1, index)
  * @requires completeRow(${view})${extra}
  * @requires this.normalized === false
  * @writes ${view}
  * @ensures result === this
  * @ensures writesRow(${view}, value)
  */
 ${body}
}`;
}
const fixed = ({ length, stride, offset, width }: (typeof layouts)[number]) => `
  * @requires this.data.array.length === ${length}
  * @requires this.data.stride === ${stride}
  * @requires this.offset === ${offset}
  * @requires component === ${width - 1}`;

test.each([true, false])('all complete rows and arbitrary untouched backing cells (interleaved %s)', async (i) => {
  expect(await check(store(i))).toEqual({ verified: ['Attribute.setComponent'], diagnostics: [] });
});

test('fixed layouts verify and impossible layouts are rejected', async () => {
  for (const layout of layouts) expect((await check(store(true, undefined, fixed(layout)))).diagnostics).toEqual([]);
  expect((await check(store(true, undefined, fixed({ ...layouts[0], offset: 1 })))).diagnostics[0]?.message).toBe(
    'Unsatisfiable preconditions',
  );
  for (const offset of ['-1', '0.5'])
    expect(
      (await check(store(true, undefined, fixed(layouts[0]).replace('this.offset === 0', 'this.offset === ' + offset))))
        .verified,
    ).toEqual([]);
});

test('reject neighboring writes and arithmetic overflow even if canceled later', async () => {
  const body = setComponent(true);
  const target = 'this.data.array[ index * this.data.stride + this.offset + component ] = value;';
  expect(body).toContain(target);
  for (const [extra, message] of [
    [' + 1', 'Postcondition failed'],
    [' + 9007199254740991 - 9007199254740991', 'Unsafe integer arithmetic'],
  ]) {
    const mutant = body.replace(target, target.replace('component ]', 'component' + extra + ' ]'));
    const report = await check(store(true, mutant, fixed(layouts[1])));
    expect(report.diagnostics[0]).toMatchObject({
      message,
      counterexample: expect.any(Object),
    });
  }
  const second = await check(store(true, body.replace(target, target + ' this.data.array[0]=0;')));
  expect(second.verified).toEqual([]);
});

test('bulk copies snapshot the source for identical, overlapping and disjoint views', () => {
  for (const [start, dest] of [
    [1, 1],
    [1, 2],
    [2, 1],
    [0, 4],
  ]) {
    const actual = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
    const view = new TypedStore('Float32', actual.byteLength).view();
    actual.forEach((v, i) => view.put(i, v));
    const source = view.subarray(start, start + 4);
    expect(source.buffer).toBe(view.buffer);
    expect(source.byteOffset).toBe(start * 4);
    const copy = source.slice();
    expect(copy.buffer).not.toBe(view.buffer);
    actual.set(actual.subarray(start, start + 4), dest);
    view.set(source, dest);
    expect(Array.from(actual, (_, i) => view.get(i))).toEqual([...actual]);
    source.put(0, -42);
    expect(copy.get(0)).toBe(start);
  }
});

test('reject invalid byte offsets, bounds and mixed formats', () => {
  const store = new TypedStore('Int16', 8);
  expect(() => store.view(1, 1)).toThrow();
  expect(() => store.view(2, 4)).toThrow();
  expect(() => store.view().set(new TypedStore('Uint16', 4).view())).toThrow();
  expect(() => store.view().set(store.view(), 1)).toThrow();
  expect(() => store.view().put(0, 2, true)).toThrow();
});

test('compare rounded values and all neighboring elements with actual fork setters', async () => {
  const { InterleavedBuffer } = await load('InterleavedBuffer');
  const { InterleavedBufferAttribute } = await load(owner);
  const types = {
    Float32: Float32Array,
    Float64: Float64Array,
    Int8: Int8Array,
    Uint8: Uint8Array,
    Int16: Int16Array,
    Uint16: Uint16Array,
    Int32: Int32Array,
    Uint32: Uint32Array,
  };
  for (const format of Object.keys(types) as (keyof typeof types)[]) {
    const normalized = !format.startsWith('Float');
    const values = format.startsWith('Uint') ? [0, 0.5, 1] : [-1, -0.5, -0, 1 / 3, 1];
    for (const { stride, offset, width, length } of layouts) {
      const backing = new types[format](length + 2).fill(17);
      const actual = backing.subarray(1, length + 1);
      const attribute = new InterleavedBufferAttribute(
        new InterleavedBuffer(actual, stride),
        width,
        offset,
        normalized,
      );
      const model = new TypedStore(format, backing.byteLength).view();
      backing.forEach((v, i) => model.put(i, v));
      for (const value of values) {
        const index = length / stride - 1,
          component = width - 1;
        attribute.setComponent(index, component, value);
        model.subarray(1, length + 1).put(index * stride + offset + component, value, normalized);
        expect(Array.from(backing, (_, i) => model.get(i))).toEqual([...backing]);
      }
    }
  }
});

test('layout validation distinguishes equivalent indexing from unsupported storage effects', async () => {
  const declaration = `setComponent(index,component,value) {
        if(this.normalized) value = this._normalize(value);
        this.array[(index * this.itemSize) + component - 0] = value;
        return this;
      }`;
  expect(await check(store(false, declaration))).toEqual({ verified: ['Attribute.setComponent'], diagnostics: [] });
  for (const text of [
    declaration.replace('return this', 'return value'),
    declaration.replace('this.array[', 'this.other['),
    declaration.replace('component - 0', 'component % 2'),
    declaration.replace('this.itemSize', 'this.unknown'),
  ])
    expect((await check(store(false, text))).verified).toEqual([]);
  // Without the guard precondition the normalization branch is not skipped.
  expect((await check(store(false, declaration).replace('@requires this.normalized === false', ''))).verified).toEqual(
    [],
  );
});
