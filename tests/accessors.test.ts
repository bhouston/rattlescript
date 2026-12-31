import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-accessors-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, extension = '.js') {
  const path = join(dir, 'accessors' + id++ + extension);
  writeFileSync(path, text);
  return verify([path], { isolated: extension === '.js', numericMode: 'float64' });
}
async function failure(text: string) {
  return (await check(text)).diagnostics[0];
}

const source = `class Light {
  /** @ensures Object.is(result,this.intensity * Math.PI) */
  get power() { return this.intensity * Math.PI; }
  /** @param {number} p
   * @ensures Object.is(this.intensity,p / Math.PI)
   * @ensures Object.is(this.width,old(this.width))
   */
  set power(p) { this.intensity = p / Math.PI; }
  constructor() { this.intensity = 1; this.width = 1; }
}`;
test('getter and setter of the same name have independent contracts', async () => {
  expect(await check(source)).toEqual({ verified: ['Light.get.power', 'Light.set.power'], diagnostics: [] });
  const bad = await check(source.replace('this.intensity = p', 'this.width = p'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('guards overflow using a numeric local and retains entry values', async () => {
  const text = `class Lamp {
 /** @requires Object.is(this.x,1e308)
  * @ensures Object.is(result,5e307)
  */
 get power(){ const a = this.x*2; return Number.isFinite(a) || !Number.isFinite(this.x) ? a*0.25 : this.x*(2*0.25); }
 /** @param {number} p
  * @ensures Object.is(this.x,old(this.x)+p)
  */
 set power(p){this.x=this.x+p;}
 constructor(){this.x=0;}
 }`;
  expect((await check(text)).diagnostics).toEqual([]);
  expect((await check(text.replace('this.x*(2*0.25)', 'a*0.25'))).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['get power()', 'static get power()'],
  ['get power()', 'get [name]()'],
  ['this.intensity * Math.PI', 'this.power * Math.PI'],
  ['return this.intensity', 'return this.power'],
  ['return this.intensity', 'return this.call()'],
  ['return this.intensity', 'return this.intensity++'],
  ['return this.intensity', 'const x = x; return this.intensity'],
  ['return this.intensity', 'return this.intensity; return this.intensity'],
  ['this.intensity = p', 'this.power = p'],
  ['this.intensity = p', 'this.intensity += p'],
  ['this.intensity = p', 'this.intensity = external()'],
  ['@param {number}', '@param {string}'],
  ['Object.is(this.width,old(this.width))', 'result === this'],
  ['get power()', 'get power(){return 0;} get power()'],
])('rejects invalid accessor replacement %s with %s', async (from, to) => {
  expect((await check(source.replace(from, to))).diagnostics.length).toBeGreaterThan(0);
});

test('a well-known iterator symbol cannot replace a string accessor', async () => {
  const iterable = source.replace('class Light {', 'class Light { *[Symbol.iterator](){ yield this.intensity; }');
  expect((await check(iterable)).verified).toEqual(['Light.get.power', 'Light.set.power']);
  for (const replacement of ['Symbol[key]', 'key', '"power"'])
    expect((await check(iterable.replace('Symbol.iterator', replacement))).diagnostics[0]?.message).toMatch(
      /potentially shadowed/,
    );
  expect((await check('const Symbol = { iterator: "power" };\n' + iterable)).diagnostics[0]?.message).toMatch(
    /Shadowed intrinsics/,
  );
});

test('accessors support numeric negation but reject boolean negation as arithmetic', async () => {
  const negative = source.replaceAll('this.intensity * Math.PI', '-this.intensity');
  expect((await check(negative)).diagnostics).toEqual([]);
  expect((await check(negative.replace('return -', 'return !'))).diagnostics).not.toEqual([]);
});

// Reduced from Camera.reversedDepth and BufferAttribute.needsUpdate in Three.js.
const flags = `class Camera {
  constructor() {
    /** @type {boolean} */
    this._reversedDepth = false;
    this.version = 0;
  }
  /** @type {boolean}
   * @ensures result === this._reversedDepth
   */
  get reversedDepth() { return this._reversedDepth; }
  /** @param {boolean} value
   * @ensures this._reversedDepth === value
   * @ensures Object.is(this.version, old(this.version))
   */
  set reversedDepth(value) { this._reversedDepth = value; }
  /** @returns {boolean}
   * @ensures result === true
   */
  get isCamera() { return true; }
  /** @param {boolean} value
   * @ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))
   * @ensures this._reversedDepth === old(this._reversedDepth)
   */
  set needsUpdate(value) { if (value === true) this.version++; }
}`;
const names = ['Camera.get.reversedDepth', 'Camera.set.reversedDepth', 'Camera.get.isCamera', 'Camera.set.needsUpdate'];

test('boolean fields, getter results and setter arguments keep their declared type', async () => {
  const path = join(dir, 'flags.js');
  writeFileSync(path, flags);
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report).toMatchObject({ verified: names, diagnostics: [] });
  expect(Object.fromEntries(report.assumptions.map((item) => [item.name, item.parameters]))).toEqual({
    'Camera.get.reversedDepth': [{ name: 'this', sort: 'object' }],
    'Camera.set.reversedDepth': [
      { name: 'this', sort: 'object' },
      { name: 'value', sort: 'boolean' },
    ],
    'Camera.get.isCamera': [],
    'Camera.set.needsUpdate': [
      { name: 'this', sort: 'object' },
      { name: 'value', sort: 'boolean' },
    ],
  });
  const constant = flags.replace('return true', 'return false');
  expect((await failure(constant))?.message).toBe('Postcondition failed');
  expect(await check(constant.replace('result === true', 'result === false'))).toMatchObject({ verified: names });
});

test.each([
  ['return this._reversedDepth', 'return !this._reversedDepth', { 'this._reversedDepth': 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = !value', { value: 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = true', { value: 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = this._reversedDepth', {}],
  ['this._reversedDepth = value', 'if (value) this._reversedDepth = value', { value: 'false' }],
  ['if (value === true) this.version++', 'this.version++', { value: 'false' }],
  ['if (value === true) this.version++', 'if (this.version) this.version++', {}],
  ['if (value === true)', 'if (value === false)', {}],
  ['if (value === true)', 'if (value !== true)', {}],
  ['if (value === true)', 'if ((value || this._reversedDepth) && !value)', {}],
  ['if (value === true) this.version++', 'if (value === true) this.version--', { value: 'true' }],
  ['if (value === true) this.version++', 'if (value === true) this.version++; else this.version--', { value: 'false' }],
  ['if (value === true) this.version++;', 'if (value === true) { this.version++; this.version++; }', { value: 'true' }],
  ['if (value === true) this.version++;', 'if (value) { this._reversedDepth = !value; }', { value: 'true' }],
])('finds a counterexample for the boolean accessor %s replaced by %s', async (from, to, inputs) => {
  expect(await failure(flags.replace(from, to))).toMatchObject({
    message: 'Postcondition failed',
    counterexample: inputs,
  });
});

test('an undeclared field stays a number, with NaN unequal to itself', async () => {
  const untyped = flags.replace('/** @type {boolean} */', '');
  // A documented boolean getter is no evidence about the field it reads.
  expect((await failure(untyped))?.message).toBe(
    'Field _reversedDepth holds false, which is not a number. Declare its type',
  );
  expect((await failure(flags.replace('this._reversedDepth = value', 'this.version = value')))?.message).toBe(
    'Field version holds value, which is not a number. Declare its type',
  );
  expect((await failure(flags.replace('this._reversedDepth = value', 'this._reversedDepth = 1')))?.message).toBe(
    'Field _reversedDepth is declared as boolean but holds 1, which has another type. Declare one type',
  );
  const getter =
    'class Camera {\n/** @ensures result === this._reversedDepth */\nget reversedDepth() { return this._reversedDepth; } }';
  expect(await failure(getter)).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'this._reversedDepth': 'NaN' },
  });
});

test.each([
  ['/** @type {boolean}\n   * @ensures result === this', '/** @type {number}\n   * @ensures result === this'],
  ['return this._reversedDepth', 'return this.version'],
  ['return this._reversedDepth', 'return -this._reversedDepth'],
  ['return this._reversedDepth', 'return this._reversedDepth === 1'],
  ['return this._reversedDepth', 'return this._reversedDepth ? 1 : 0'],
  ['return true', 'return 1'],
  ['this._reversedDepth = value', 'this._reversedDepth = this.version'],
  ['this._reversedDepth = value', 'this._reversedDepth++'],
  ['this._reversedDepth = value', 'const next = value; this._reversedDepth = next + 1'],
  [
    '@param {boolean} value\n   * @ensures this._reversedDepth',
    '@param {boolean|number} value\n   * @ensures this._reversedDepth',
  ],
  ['if (value === true) this.version++', 'if (value === 1) this.version++'],
  ['if (value === true) this.version++', 'if (value === true) this.reversedDepth = value'],
])('rejects mixed or unsupported boolean accessor %s replaced by %s', async (from, to) => {
  const changed = flags.replace(from, to);
  expect(changed).not.toBe(flags);
  const result = await check(changed);
  // The first problem is in the changed accessor, and the others are checked.
  const last = [10, 15, 19, 24].findIndex((line) => result.diagnostics[0]!.line <= line);
  expect(result.verified).not.toContain(names[last]);
  expect(result.verified.length).toBeGreaterThan(0);
  expect(result.diagnostics[0]?.message).toMatch(
    /^Expected |^Unsupported unary |^Accessor Camera.reversedDepth cannot be written|^Field _reversedDepth is (declared as boolean but holds value, which has|given a value of) another type/,
  );
});

test('methods read and write declared boolean fields', async () => {
  const text = `class Renderer {
  constructor() {
    /** @type {boolean} */
    this.reversedDepthBuffer = false;
    this.version = 0;
  }
  /** @ensures result === (this.reversedDepthBuffer ? 0 : 1) */
  getClearDepth() { return this.reversedDepthBuffer === true ? 0 : 1; }
  /** @param {Renderer} other
   * @ensures result === this
   * @ensures this.reversedDepthBuffer === old(other.reversedDepthBuffer)
   * @ensures Object.is(this.version, old(this.version))
   */
  copy(other) { this.reversedDepthBuffer = other.reversedDepthBuffer; return this; }
}`;
  expect(await check(text)).toEqual({ verified: ['Renderer.getClearDepth', 'Renderer.copy'], diagnostics: [] });
  expect(await failure(text.replace('=== true ? 0 : 1', '=== true ? 1 : 0'))).toMatchObject({
    message: 'Postcondition failed',
  });
  expect(await failure(text.replace('= other.reversedDepthBuffer', '= !other.reversedDepthBuffer'))).toMatchObject({
    message: 'Postcondition failed',
  });
  expect((await failure(text.replace('= other.reversedDepthBuffer', '= other.version')))?.message).toBe(
    "Field reversedDepthBuffer is given a value of another type in line 14: Type 'number' is not assignable to type 'boolean'.",
  );
});

test('a declared boolean field has one type on every object that may be an alias', async () => {
  const text = `class Other { constructor() { this.needsUpdate = 2; this.count = 0; } }
class Attr {
  constructor() {
    /** @type {boolean} */
    this.needsUpdate = false;
    this.count = 0;
  }
  /** @param {Attr} source
   * @param {Attr} third
   * @returns {Attr}
   * @ensures result === this
   * @ensures this.needsUpdate === old(this.needsUpdate)
   * @ensures this !== third || this.needsUpdate === third.needsUpdate
   * @ensures Object.is(this.count, old(source.count))
   */
  copy(source, third) { this.count = source.count; return this; }
  /** @param {Attr} a
   * @returns {Attr}
   * @ensures a.needsUpdate === old(a.needsUpdate)
   * @ensures Object.is(a.count, old(a.count))
   */
  self(a) { return a.copy(a, a); }
  /** @param {Attr} source
   * @returns {Attr}
   * @ensures this === source || source.needsUpdate === old(source.needsUpdate)
   */
  mark(source) { this.needsUpdate = true; return this; }
}`;
  expect(await check(text)).toEqual({ verified: ['Attr.copy', 'Attr.self', 'Attr.mark'], diagnostics: [] });
  for (const [from, to] of [
    ['this.needsUpdate === old(this', 'this.needsUpdate !== old(this'],
    ['this !== third || this.needsUpdate ===', 'this !== third || this.needsUpdate !=='],
    ['a.needsUpdate === old(a', 'a.needsUpdate !== old(a'],
    ['this === source || ', ''],
  ] as const) {
    expect(text).toContain(from);
    expect((await failure(text.replace(from, to)))?.message).toBe('Postcondition failed');
  }
  // Another class may hold a number in an undeclared field of the same name, but one method cannot use both.
  const peek = (clause: string, body: string) =>
    text.replace(
      '/** @param {Attr} a\n',
      `/** @param {Other} other
   * @returns {number}
   * @ensures ${clause} */
  peek(other) { ${body} return this.needsUpdate ? other.needsUpdate : 0; }
  $&`,
    );
  for (const body of ['', 'this.count = 1;'])
    expect((await failure(peek('true', body)))?.message).toBe('Conflicting declared types for the field needsUpdate');
});

// Reduced from InterleavedBufferAttribute.count and BatchedMesh.instanceCount in Three.js.
const nested = `class Buffer {
  constructor(count) {
    this.count = count;
    this.stride = 1;
  }
}
class Attribute {
  constructor(data) {
    /** @type {Buffer} */
    this.data = data;
    this._instanceInfo = [];
    /** @type {Array<number>} */
    this._availableInstanceIds = [];
  }
  /** @ensures Object.is(result, this.data.count) */
  get count() { return this.data.count; }
  /** @type {float64}
   * @ensures result === this._instanceInfo.length - this._availableInstanceIds.length
   */
  get instanceCount() { return this._instanceInfo.length - this._availableInstanceIds.length; }
  /** @ensures result === this._instanceInfo.length
   * @ensures result >= 0
   * @ensures result <= 4294967295
   */
  get capacity() { return this._instanceInfo.length; }
}`;
const nestedNames = ['Attribute.get.count', 'Attribute.get.instanceCount', 'Attribute.get.capacity'];

test('getters read declared nested data fields and array lengths', async () => {
  const path = join(dir, 'nested.js');
  writeFileSync(path, nested);
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report).toMatchObject({ verified: nestedNames, diagnostics: [] });
  // Each step of a path is reported as a data property.
  expect(report.assumptions.map((item) => [item.parameters, item.fields])).toEqual([
    [
      [{ name: 'this', sort: 'object' }],
      [
        { root: 'this', read: ['data'], write: [] },
        { root: 'this.data', read: ['count'], write: [] },
      ],
    ],
    [
      [{ name: 'this', sort: 'object' }],
      [
        { root: 'this', read: ['_availableInstanceIds', '_instanceInfo'], write: [] },
        { root: 'this._instanceInfo', read: ['length'], write: [] },
        { root: 'this._availableInstanceIds', read: ['length'], write: [] },
      ],
    ],
    [
      [{ name: 'this', sort: 'object' }],
      [
        { root: 'this', read: ['_instanceInfo'], write: [] },
        { root: 'this._instanceInfo', read: ['length'], write: [] },
      ],
    ],
  ]);
});

test('the length of an array in a field is not the getter of a class', async () => {
  const ring = (type: string, value: string) => `export class Ring {
  private edges: ${type} = ${value};
  get length(): number { return this.edges.length; }
  /** @ensures result === (this.edges.length >= 4) */
  long(): boolean { return this.edges.length >= 4; }
}
`;
  for (const type of ['number[]', 'readonly string[]', 'ReadonlyArray<number>', 'number[][]'])
    expect(await check(ring(type, '[]'), '.ts'), type).toEqual({ verified: ['Ring.long'], diagnostics: [] });
  const other = await check(
    `class Other { n = 0; get length() { return this.n++; } }\n${ring('Other', 'new Other()')}`,
    '.ts',
  );
  expect(other.verified).toEqual([]);
});

test('a nested getter resolves a JSDoc-only class in a sibling module', async () => {
  writeFileSync(join(dir, 'Shared.js'), 'export class Shared { constructor() { this.count = 0; } }');
  const text = nested.replace(/class Buffer \{[^]*?\n\}\n/, '').replace('{Buffer}', '{Shared}');
  expect((await check(text)).verified).toEqual(nestedNames);
  writeFileSync(join(dir, 'Shared.js'), 'export class Shared { get count() { return Math.random(); } }');
  expect((await failure(text))?.message).toContain(
    'Getter Shared.count is not a single return of an expression over fields',
  );
});

test.each([
  ['return this.data.count', 'return this.data.stride', {}],
  ['result, this.data.count', 'result, this.data.stride', {}],
  [
    'return this._instanceInfo.length - this._availableInstanceIds.length',
    'return this._availableInstanceIds.length - this._instanceInfo.length',
    {},
  ],
  ['return this._instanceInfo.length -', 'return this._instanceInfo.length +', {}],
  // A difference of lengths may be negative, and a length never is.
  ['@type {float64}', '@ensures result >= 0', {}],
  ['result >= 0', 'result < 0', {}],
  ['result >= 0', 'result > 0', { 'this._instanceInfo.length': '0' }],
  ['result <= 4294967295', 'result < 4294967295', { 'this._instanceInfo.length': '4294967295' }],
])('finds a counterexample for the nested getter %s replaced by %s', async (from, to, inputs) => {
  const changed = nested.replace(from, to);
  expect(changed).not.toBe(nested);
  expect(await failure(changed)).toMatchObject({ message: 'Postcondition failed', counterexample: inputs });
});

const notSingle = /^Getter Buffer\.count is not a single return of an expression over fields/;
const notData = /^Buffer\.count may be a method or a computed member of Buffer/;
const index = /^Expected a constant index below a length/;
test.each([
  ['return this.data.count', 'return this.data.getCount()', /^Expected a unique instance method Buffer/],
  ['return this.data.count', 'return this.data?.count', /^Optional access/],
  ['return this.data.count', 'return this.data["count"]', index],
  ['return this._instanceInfo.length -', 'return this._instanceInfo?.length -', /^Optional access/],
  [
    'return this._instanceInfo.length -',
    'return this._instanceInfo.push(1) -',
    /^Unsupported use of this\._instanceInfo\.push on an array in a field/,
  ],
  // The class of the other object must declare the field as plain data.
  ['this.count = count;', '', /^Expected a class without a base class that declares count$/],
  ['this.count = count;', '} get count() { return Math.random(); } set count(v) {', notSingle],
  ['this.count = count;', 'this.count = count; } get count() { return 1;', notSingle],
  ['this.count = count;', 'this.count = count; } count() {', notData],
  ['this.count = count;', 'this.count = count; } get [key]() {', notData],
  ['class Buffer {', 'class Buffer extends Base {', /^Cannot resolve Base, the base class of Buffer/],
  ['class Buffer {', 'class Other {', /^count is an accessor of Attribute\. Declare the class/],
  [
    'result, this.data.count',
    'result, this.data.missing',
    /^Expected a class without a base class that declares missing$/,
  ],
  ['/** @type {Buffer} */', '', /^Cannot tell whether count is a data field of data/],
  // Only an ordinary array has a modeled length, and nothing else of it is modeled.
  [
    'this._instanceInfo = [];',
    'this._instanceInfo = new Proxy([], {});',
    /^Cannot resolve Proxy, so length may be an accessor/,
  ],
  ['{Array<number>}', '{Float32Array}', /^Field _availableInstanceIds is declared as Float32Array but holds \[\]/],
  ['{Array<number>}', '{?Array<number>}', /^The object can be null$/],
  [
    'return this._instanceInfo.length;',
    'return this._instanceInfo.size;',
    /^Expected the length or an element of an array$/,
  ],
  ['return this._instanceInfo.length;', 'return this._instanceInfo;', /^Expected float64, got object$/],
  ['result === this._instanceInfo.length\n', 'result === this._instanceInfo[0]\n', index],
])('rejects the unmodeled nested getter %s replaced by %s', async (from, to, message) => {
  const changed = nested.replace(from, to);
  expect(changed).not.toBe(nested);
  const result = await check(changed);
  // The first problem is in the changed getter, and the others are checked.
  const last = [16, 20, 25].findIndex((line) => result.diagnostics[0]!.line <= line);
  expect(result.verified).not.toContain(nestedNames[last]);
  expect(result.verified.length).toBeGreaterThan(0);
  expect(result.diagnostics[0]?.message).toMatch(message);
});

test('a nested getter reads a boolean field', async () => {
  const text = nested.replace('this.count = count;', '/** @type {boolean} */ this.count = true;');
  expect((await check(text)).verified).toEqual(nestedNames);
  for (const claim of ['result', 'Object.is(result, !this.data.count)']) {
    const changed = text.replace('Object.is(result, this.data.count)', claim);
    expect(changed).not.toBe(text);
    const { verified, diagnostics } = await check(changed);
    expect(verified, claim).toEqual(nestedNames.slice(1));
    expect(diagnostics[0]?.message, claim).toBe('Postcondition failed');
  }
});

test('a setter that reads through another object allows for it being the receiver', async () => {
  const text = `class Node {
  constructor(next) {
    /** @type {Node} */
    this.next = next;
    this.count = 0;
  }
  /** @param {number} step
   * @ensures Object.is(this.count, old(this.next.count) + step)
   */
  set advance(step) { this.count = this.next.count + step; }
}`;
  expect(await check(text)).toEqual({ verified: ['Node.set.advance'], diagnostics: [] });
  expect(
    await failure(text.replace('this.count, old(this.next.count) + step', 'this.next.count, old(this.next.count)')),
  ).toMatchObject({ message: 'Postcondition failed', counterexample: { 'alias.this.this.next': 'true' } });
});

test('a length precondition and a declared numeric record combine with a symbolic length', async () => {
  const text = `class List {
  constructor() {
    /** @type {Array<string>} */
    this.items = [];
    /** @type {{x: number}} */
    this.size = { x: 1 };
  }
  /** @requires this.items.length > 0
   * @ensures result > 0
   */
  get count() { return this.items.length; }
  /** @ensures Object.is(result, this.size.x + this.items.length) */
  get extent() { return this.size.x + this.items.length; }
}`;
  expect(await check(text)).toEqual({ verified: ['List.get.count', 'List.get.extent'], diagnostics: [] });
  expect(await failure(text.replace('@requires this.items.length > 0', '@requires true'))).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'this.items.length': '0' },
  });
  expect((await failure(text.replace('this.size.x +', 'this.size.y +')))?.message).toBe(
    'Undeclared numeric record field y',
  );
});

// Reduced from Material.alphaTest in Three.js: the version changes only when
// the feature flips between enabled and disabled.
const material = `class Material {
  /**
   * @param {float64} value
   * @ensures Object.is(this._alphaTest, value)
   * @ensures Object.is(this.version, (old(this._alphaTest) > 0) !== (value > 0) ? old(this.version) + 1 : old(this.version))
   */
  set alphaTest(value) {
    if (this._alphaTest > 0 !== value > 0) this.version++;
    this._alphaTest = value;
  }
  constructor() { this._alphaTest = 0; this.version = 0; }
}`;
const increment = 'if (this._alphaTest > 0 !== value > 0) this.version++;';

test('a setter increments a version only when a threshold is crossed', async () => {
  expect(await check(material)).toEqual({ verified: ['Material.set.alphaTest'], diagnostics: [] });
  // One postcondition for each transition between disabled and enabled.
  const transitions = material.replace(
    /@ensures Object\.is\(this\.version.*/,
    [
      '@ensures !(old(this._alphaTest) > 0) && !(value > 0) ? Object.is(this.version, old(this.version)) : true',
      '@ensures !(old(this._alphaTest) > 0) && value > 0 ? Object.is(this.version, old(this.version) + 1) : true',
      '@ensures old(this._alphaTest) > 0 && !(value > 0) ? Object.is(this.version, old(this.version) + 1) : true',
      '@ensures old(this._alphaTest) > 0 && value > 0 ? Object.is(this.version, old(this.version)) : true',
    ].join('\n   * '),
  );
  expect(await check(transitions)).toEqual({ verified: ['Material.set.alphaTest'], diagnostics: [] });
  for (const [from, to] of [
    ['old(this.version)) : true', 'old(this.version) + 1) : true'],
    ['old(this.version) + 1) : true', 'old(this.version)) : true'],
  ] as const)
    for (const at of [0, 1]) {
      let seen = 0;
      const changed = transitions.replaceAll(from, (text) => (seen++ === at ? to : text));
      expect((await failure(changed))?.message).toBe('Postcondition failed');
    }
  // A comparison is a boolean, in a constant and in a getter as well.
  const named = material.replace(
    increment,
    'const flip = this._alphaTest > 0 !== value > 0; if (flip) this.version++;',
  );
  expect((await check(named)).diagnostics).toEqual([]);
  const getter = `class Material {
  /** @returns {boolean}
   * @ensures result === (this._alphaTest > 0)
   */
  get alphaTested() { return this._alphaTest > 0; }
}`;
  expect((await check(getter)).diagnostics).toEqual([]);
  // Either zero separates the two comparisons.
  expect(await failure(getter.replace('return this._alphaTest > 0', 'return this._alphaTest >= 0'))).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'this._alphaTest': expect.stringMatching(/^-?0$/) },
  });
});

test.each([
  ['unconditional increment', increment, 'this.version++;'],
  ['missing increment', increment, ''],
  ['inverted guard', '> 0 !== value', '> 0 === value'],
  ['guard on the new value alone', increment, 'if (value > 0) this.version++;'],
  ['guard on the old value alone', increment, 'if (this._alphaTest > 0) this.version++;'],
  ['inclusive threshold', 'this._alphaTest > 0 !==', 'this._alphaTest >= 0 !=='],
  ['decrement', 'this.version++', 'this.version--'],
  ['a double increment', 'this._alphaTest = value;', 'this.version++; this._alphaTest = value;'],
  ['an else branch', increment, increment + ' else this.version--;'],
  ['an early return', 'this._alphaTest = value;', 'return; this._alphaTest = value;'],
  ['wrong amount in the contract', 'old(this.version) + 1', 'old(this.version) + 2'],
  ['store before the guard', /(if .*;)\n\s*(this\._alphaTest = value;)/, '$2\n    $1'],
  ['stored value', 'this._alphaTest = value', 'this._alphaTest = -value'],
  ['guarded store', 'this._alphaTest = value', 'if (value > 0) this._alphaTest = value'],
])('finds a counterexample for a threshold setter with %s', async (_, from, to) => {
  const changed = material.replace(from, to);
  expect(changed).not.toBe(material);
  const result = await check(changed);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('NaN and signed zeros keep binary64 comparison semantics', async () => {
  // NaN is disabled: storing it over a disabled value leaves the version alone.
  const nan = material.replace(
    '@ensures Object.is(this._alphaTest, value)',
    '@requires Object.is(this._alphaTest, -0) && Object.is(value, NaN)\n   * @ensures Object.is(this.version, old(this.version))',
  );
  expect((await check(nan)).diagnostics).toEqual([]);
  expect((await failure(nan.replace('> 0 !== value > 0', '> 0 !== !(value <= 0)')))?.message).toBe(
    'Postcondition failed',
  );
  // An increment past 2**53 is absorbed, so the version need not change.
  const changes = material.replace(
    /@ensures Object\.is\(this\.version.*/,
    '@ensures (old(this._alphaTest) > 0) !== (value > 0) ? this.version !== old(this.version) : true',
  );
  expect(await failure(changes)).toMatchObject({ message: 'Postcondition failed' });
  expect(
    (
      await check(
        changes.replace('@param', '@requires 0 <= this.version && this.version < 9007199254740992\n   * @param'),
      )
    ).diagnostics,
  ).toEqual([]);
});

// Only the rewriters check a class in the safe-integer mode.
test('a setter in the safe-integer mode', async () => {
  const path = join(dir, 'integer.js');
  const run = (body: string, claim: string) => {
    writeFileSync(
      path,
      `class C {\n  /** @param {number} v\n   * @requires this.version > 0 && this.version < 9\n   * @ensures ${claim} */\n  set x(v) { this.n = v; ${body} }\n  constructor() { this.n = 0; this.version = 1; }\n}`,
    );
    return verify([path], { isolated: true, numericMode: 'safe-integer' });
  };
  const counted = await run('this.version++;', 'this.version === old(this.version) + 1');
  expect(counted).toEqual({ verified: ['C.set.x'], diagnostics: [] });
  expect((await run('--this.version;', 'this.version === old(this.version)')).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  expect((await run('this.n = 1;', 'this.n === 1')).diagnostics).toEqual([]);
  expect((await run('this.n = 1;', 'this.n === v')).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['two writes under one guard', 'this.version++;', '{ this.version++; this._alphaTest = value; }'],
  ['a loose comparison', '!== value > 0', '!= value > 0'],
  ['a constant after a write', 'this._alphaTest = value;', 'const next = value; this._alphaTest = next;'],
])('verifies a threshold setter with %s', async (_, from, to) => {
  expect(await check(material.replace(from, to))).toEqual({ verified: ['Material.set.alphaTest'], diagnostics: [] });
});

test('a setter takes a number as its guard', async () => {
  const guarded = material.replace('(this._alphaTest > 0 !== value > 0)', '(value)');
  expect((await failure(guarded))?.message).toBe('Postcondition failed');
  const expected = guarded.replace('(old(this._alphaTest) > 0) !== (value > 0)', '!!value');
  expect(await check(expected)).toEqual({ verified: ['Material.set.alphaTest'], diagnostics: [] });
});

test('a setter can write a field twice and use a compound update', async () => {
  const twice = material.replace('this._alphaTest = value;', 'this._alphaTest = 0; this._alphaTest = value;');
  expect((await check(twice)).diagnostics).toEqual([]);
  expect((await check(twice.replace('this.version++', 'this.version += 1'))).diagnostics).toEqual([]);
});

test.each([
  ['a guard mixing sorts', '!== value > 0', '!== value'],
  ['an increment used as a value', 'this._alphaTest = value', 'this._alphaTest = this.version++'],
  ['a guard with a side effect', 'this._alphaTest > 0 !==', 'this.version++ > 0 !=='],
  ['a nested setter call', 'this._alphaTest = value', 'this.alphaTest = value'],
  ['a method call', 'this.version++', 'this.bump()'],
])('rejects a threshold setter with %s', async (_, from, to) => {
  const changed = material.replace(from, to);
  expect(changed).not.toBe(material);
  const result = await check(changed);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(
    /^Expected |^Unsupported \+\+ as a value|^Accessor Material.alphaTest cannot be written/,
  );
});

test.each([
  ['number', 'name', 'Expected float64, got string'],
  ['void', 'count', 'Return value does not match the function return type'],
  ['string', 'count', 'Expected string, got float64'],
  ['string', 'on', 'Expected string, got boolean'],
  ['uint8', 'count', 'Expected the declared numeric type'],
  ['number', 'part', 'Expected float64, got object'],
  ['number', 'count', undefined],
  ['string', 'name', undefined],
  ['Part', 'part', undefined],
])('a getter with @type {%s} returns this.%s: %s', async (type, field, message) => {
  const { verified, diagnostics } = await check(`export class Part { constructor() { this.x = 0; } }
export class Box {
  constructor() {
    /** @type {string} */
    this.name = 'a';
    this.count = 1;
    /** @type {boolean} */
    this.on = true;
    /** @type {Part} */
    this.part = new Part();
  }
  /** @type {${type}}
   * @ensures true */
  get value() { return this.${field}; }
}`);
  expect(verified).toHaveLength(message ? 0 : 1);
  expect(diagnostics.map((d) => d.message)).toEqual(message ? [message] : []);
});

test('a direct assignment calls a setter and checks the actual value written', async () => {
  const turn = `class Turn {
    constructor() {
      /** @type {number} */
      this._x = 0;
    }
    get x() { return this._x; }
    set x(value) { this._x = value; }
    /** @ensures this._x === 1 */
    reset() { this.x = 1; }
  }`;
  expect(await check(turn)).toEqual({ verified: ['Turn.reset'], diagnostics: [] });
  expect((await failure(turn.replace('this.x = 1', 'this.x = 2')))?.message).toBe('Postcondition failed');
  const typed = turn.replace('set x(value)', '/** @param {number} value */\n set x(value)');
  expect((await failure(typed.replace('_x = value;', '_x = value + 1;')))?.message).toBe('Postcondition failed');
  for (const extra of [
    'class Child extends Turn { set x(v) {} }',
    'class Child extends Turn { get x() {return 1;} }',
    'Object.defineProperty(Turn.prototype, "x", {set(v) {}});',
  ])
    expect((await check(turn + extra)).verified).toEqual([]);
});

const staticTurn = `export class Turn {
  constructor() {
    /** @type {number} */
    this._x = 0;
  }
  /** @param {number} a
    * @returns {number}
    * @ensures Object.is(result, a + a) */
  static twice(a) { return a + a; }
  /** @ensures Object.is(result, this._x + this._x)
    * @returns {number} */
  double() { return Turn.twice(this._x); }
}`;
test('a static method and a direct call to it both verify', async () => {
  expect(await check(staticTurn)).toEqual({ verified: ['Turn.twice', 'Turn.double'], diagnostics: [] });
  const simple = staticTurn.replace('@ensures Object.is(result, a + a)', '');
  expect(await check(simple)).toEqual({ verified: ['Turn.double'], diagnostics: [] });
  expect((await failure(simple.replace('return a + a', 'return a')))?.message).toBe('Postcondition failed');
  expect((await check(staticTurn.replace('result, a + a', 'result, a'))).verified).not.toContain('Turn.twice');
});
test.each([
  'Turn.twice = x => x;',
  'const T = Turn; T.twice = x => x;',
  'Object.defineProperty(Turn, "twice", {value: () => 1});',
  'Turn[key] = x => x;',
  'Object.assign(Turn, {twice: () => 1});',
  'delete Turn.twice;',
  'Turn = class {static twice(a){return a;}};',
])('refuses a replaced static method: %s', async (extra) => {
  expect((await check(staticTurn + extra)).verified).not.toContain('Turn.double');
});

test('setter calls check the precondition and account for every store', async () => {
  const typed = `class Level {
    constructor() { this._x = 0; this.count = 0; }
    /** @param {number} value
     * @requires value > 0
     * @ensures this._x === value */
    set x(value) { this._x = value; this.count = this.count + 1; }
    /** @ensures this._x === 1
     * @ensures Object.is(this.count, old(this.count) + 1) */
    reset() { this.x = 1; }
  }`;
  expect(await check(typed)).toEqual({ verified: ['Level.set.x', 'Level.reset'], diagnostics: [] });
  expect((await failure(typed.replace('this.x = 1;', 'this.x = -1;')))?.message).toContain('Precondition');
  expect((await failure(typed.replace('this.count = this.count + 1;', '')))?.message).toBe('Postcondition failed');
});
test('uses the class binding of a static call even when subclasses declare the same method', async () => {
  const subclass = 'class Child extends Turn { static twice(x) { return x; } }';
  expect(await check(staticTurn + subclass)).toEqual({ verified: ['Turn.twice', 'Turn.double'], diagnostics: [] });
  const shadow = staticTurn.replace('return Turn.twice', 'const Turn = {twice: () => 0}; return Turn.twice');
  expect((await check(shadow)).verified).not.toContain('Turn.double');
  for (const body of ['return this._x;', 'return super.twice(a);', 'return Turn.twice(a);']) {
    expect((await check(staticTurn.replace('return a + a;', body))).verified).toEqual([]);
  }
});

const computed = `export class Cart {
  quantity = 1;
  price = 5;
  /** @returns {number}
   * @ensures Object.is(result, this.quantity * this.price)
   */
  get total() { const cost = this.quantity * this.price; return cost; }
  /** @returns {number}
   * @ensures Object.is(result, this.quantity * this.price)
   */
  read() { return this.total; }
}`;

test('a read uses only the proven postcondition of a getter that computes a local', async () => {
  expect(await check(computed)).toMatchObject({ verified: ['Cart.get.total', 'Cart.read'], diagnostics: [] });
  const weak = computed.replace('Object.is(result, this.quantity * this.price)', 'true');
  expect((await failure(weak))?.message).toBe('Postcondition failed');
  const wrong = computed.replace('const cost = this.quantity *', 'const cost = this.quantity +');
  const failed = await check(wrong);
  expect(failed.verified).not.toContain('Cart.read');
  expect(failed.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
});

test('a getter postcondition describes the fields at the time of the read', async () => {
  const stale = computed.replace('return this.total;', 'const before = this.total; this.quantity = 2; return before;');
  expect((await failure(stale))?.message).toBe('Postcondition failed');
  expect((await check(stale.replace('return before;', 'return this.total;'))).diagnostics).toEqual([]);
});

test.each([
  computed.replace('const cost = this.quantity', 'const cost = ++this.quantity'),
  computed + "\nObject.defineProperty(Cart.prototype, 'total', { get() { return 0; } });",
  computed + '\nclass Free extends Cart { get total() { return 0; } }',
])('a changed or effectful getter cannot discharge the caller contract', async (changed) => {
  const report = await check(changed);
  expect(report.verified).not.toContain('Cart.read');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

const steps = `export class Point {
  x = 1;
  origin = 0;
  /** @returns {number}
   * @ensures Object.is(result, (this.x - this.origin) * (this.x - this.origin))
   */
  get distanceSq() {
    const dx = this.x - this.origin;
    const square = dx * dx;
    return square;
  }
  /** @returns {number}
   * @ensures Object.is(result, (this.x - this.origin) * (this.x - this.origin))
   */
  read() { return this.distanceSq; }
}`;

test('a read uses the proven postcondition of a getter with several local calculations', async () => {
  const both = { verified: ['Point.get.distanceSq', 'Point.read'], diagnostics: [] };
  expect(await check(steps)).toEqual(both);
  expect(await check(steps.replace('const square = dx * dx;\n    return square;', 'return dx * dx;'))).toEqual(both);
  expect(await check(steps.replace('this.origin;\n    const square', 'this.origin, square'))).toEqual(both);
  const wrong = await check(steps.replace('dx * dx', 'dx + dx'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', line: 5 });
  // The caller knows the contract and not the body.
  const weak = steps.replace('Object.is(result, (this.x - this.origin) * (this.x - this.origin))', 'true');
  expect(await check(weak)).toMatchObject({
    verified: ['Point.get.distanceSq'],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test('two reads of a getter with several locals describe the fields at each read', async () => {
  const twice = (claim: string) =>
    steps.replace(
      /\/\*\* @returns \{number\}\n[^\n]*\n {3}\*\/\n {2}read\(\).*/,
      `/** @returns {boolean}
   * @requires this.x === 1 && this.origin === 0
   * @ensures ${claim}
   */
  read() { const before = this.distanceSq; this.x = 3; return before === this.distanceSq; }`,
    );
  expect((await check(twice('!result'))).diagnostics).toEqual([]);
  expect(await check(twice('result'))).toMatchObject({
    verified: ['Point.get.distanceSq'],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test.each([
  ['a write', 'dx * dx', 'dx * ++this.x'],
  ['a call', 'dx * dx', 'dx * Math.random()'],
  ['a method call', 'dx * dx', 'dx * this.read()'],
  ['another getter', 'dx * dx', 'dx * this.distanceSq'],
  ['a later local', 'this.x - this.origin;', 'square;'],
  ['a module variable', 'dx * dx', 'dx * scale'],
  ['a let', 'const square', 'let square'],
  ['a statement between', 'const square', 'this.origin = 0; const square'],
])('a getter with several locals and %s cannot justify a read', async (_, from, to) => {
  const report = await check('let scale = 1;\n' + steps.replace(from, to));
  expect(report.verified).not.toContain('Point.read');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('an override of a getter with several locals prevents use of the base guarantee', async () => {
  const report = await check(steps + '\nclass Flat extends Point { get distanceSq() { return 0; } }');
  expect(report.verified).not.toContain('Point.read');
  expect(report.diagnostics.map(({ message }) => message).join()).toContain('Flat');
});

test('a setter can state a primitive input contract with @type', async () => {
  const lamp = `class Lamp {
    /** @type {number} */
    level = 0;
    /** @type {number}
     * @ensures stored: Object.is(this.level, value) */
    set brightness(value) { this.level = value; }
  }`;
  expect(await check(lamp)).toEqual({ verified: ['Lamp.set.brightness'], diagnostics: [] });
  expect(await failure(lamp.replace('level = value', 'level = 0'))).toMatchObject({
    line: 5,
    message: 'Postcondition failed',
    counterexample: { value: expect.any(String) },
  });
  const caller = lamp.replace(
    'class Lamp {',
    `class Lamp {
    /** @ensures typeof this.level === 'number' */
    wrong() { this.brightness = 'bad'; }`,
  );
  expect(await check(caller)).toMatchObject({
    verified: ['Lamp.set.brightness'],
    diagnostics: [{ line: 3, message: 'Expected float64, got string' }],
  });
  expect(await failure(lamp.replace('class Lamp {', "class Lamp { get brightness() { return 'bad'; }"))).toMatchObject({
    message: expect.stringContaining('conflicts'),
  });
  const parameter = lamp.replace('@type {number}\n     *', '@type {string}\n     * @param {number} value\n     *');
  expect(await check(parameter)).toEqual({ verified: ['Lamp.set.brightness'], diagnostics: [] });
});

test.each(['true', 'false'])('infers a boolean field initialized to %s from literal stores', async (initial) => {
  const source = `export class Flag {
    dirty = ${initial};
    /** @ensures this.dirty === false */
    clear() { this.dirty = false; }
  }`;
  expect(await check(source)).toEqual({ verified: ['Flag.clear'], diagnostics: [] });
  expect(await failure(source.replace('=== false', '=== true'))).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect((await failure(source.replace('this.dirty = false', 'this.dirty = 1')))?.message).toContain(
    'which is not a number',
  );
});
