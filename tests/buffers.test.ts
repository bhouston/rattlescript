import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-buffers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'buffer' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
const shape = `@requires disjointFloat64( this.input, this.output )
    * @requires this.input.length === 4
    * @requires this.output.length === 2
    * @requires this.stride === 2`;
const fixture = `
class Samples {
  /** @param {number} index
    * ${shape}
    * @requires index === 1
    * @ensures result === this.output
    * @ensures Object.is(result[0],this.input[2])
    * @ensures Object.is(result[1],this.input[3])
    */
  copy(index){
    const input=this.input, output=this.output, stride=this.stride, offset=index*stride;
    for(let i=0;i!==stride;++i){
      output[i]=input[offset+i];
    }
    return output;
  }
}`;
test('unrolls a bounded copy and detects reversed source order', async () => {
  expect(await check(fixture)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
  expect((await check(fixture.replace('offset+i', '3-i'))).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['index === 1', 'index === 2', 'out of bounds'],
  ['index === 1', 'index > 0', 'safe integer'],
  ['this.output.length === 2', 'this.output.length === 1', 'out of bounds'],
  ['this.stride === 2', 'this.stride === 0', 'Cannot write the input Float64Array'],
  ['++i', '--i', 'Supply an explicit loop invariant (Loop invariant failed on entry)'],
  ['this.stride === 2', 'this.stride <= 2', 'safe integer'],
  ['output[i]=', 'input[i]=', 'Cannot write'],
  ['return output', 'return input', 'Postcondition failed'],
  ['this.output.length === 2', 'this.output.length > 0', 'out of bounds'],
  ['this.input, this.output', 'this.input, this.input', 'Expected the declared class'],
])('rejects invalid shape or loop %s -> %s', async (from, to, message) => {
  const report = await check(fixture.replace(from, to));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(message);
});
test('checks inherited parameter obligations before expanding the copy', async () => {
  const source =
    fixture +
    `
 class Reader extends Samples {
   /** ${shape}
    * @ensures Object.is(result[0],this.input[2])
    */
   read() {return this.copy(1);}
 }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('this.copy(1)', 'this.copy(1 - 1)'))).diagnostics[0]?.message).toContain(
    'Precondition failed calling Reader.copy',
  );
});

test('buffer snapshots capture entry expressions and remain unavailable in executable code', async () => {
  const named = fixture.replace(
    '* @ensures result ===',
    '* @snapshot x = this.input[2]\n    * @snapshot y = x + 1\n    * @ensures Object.is(result[0]+1,y)\n    * @ensures result ===',
  );
  expect((await check(named)).diagnostics).toEqual([]);
  expect((await check(named.replace('input[offset+i]', 'x'))).diagnostics[0]?.message).toContain('Ghost values');
  expect((await check(named.replace('snapshot x', 'snapshot index'))).verified).toEqual([]);
});
test('requires binary64 mode and rejects shadowed intrinsics and generated field names', async () => {
  const path = join(dir, 'unsafe.js');
  writeFileSync(path, fixture);
  const report = await verify([path], { isolated: true, numericMode: 'safe-integer' });
  expect(report.diagnostics[0]?.message).toContain('require float64 mode');
  expect((await check('const Object = {};\n' + fixture)).diagnostics[0]?.message).toContain('Shadowed intrinsics');
  expect((await check(fixture.replaceAll('this.input', 'this.in$put'))).verified).toEqual([]);
});

const inPlace = `class Samples {
  /**
   * @param {Float64Array} data
   * @param {number} start
   * @param {number} stride
   * @requires data.length === 4
   * @requires start === 2
   * @requires stride === 2
   * @ensures Object.is(data[0],old(data[0]))
   * @ensures Object.is(data[1],old(data[1]))
   * @ensures Object.is(data[2],old(data[0]))
   * @ensures Object.is(data[3],old(data[1]))
   */
  copy(data,start,stride) {
    for(let i=0;i!==stride;++i){
      const j = start + i;
      data[j] = data[i];
    }
  }
}`;

test('verifies every cell of an in-place copy and catches overlap across iterations', async () => {
  for (const source of [inPlace, inPlace.replace('const j', 'let j')])
    expect(await check(source)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
  const overlap = inPlace
    .replace('start === 2', 'start === 1')
    .replace('data[1],old(data[1])', 'data[1],old(data[0])')
    .replace('data[2],old(data[0])', 'data[2],old(data[1])')
    .replace('data[3],old(data[1])', 'data[3],old(data[3])');
  expect((await check(overlap)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['start === 2', 'start === 3'],
  ['data.length === 4', 'data.length <= 4'],
  ['data[j] = data[i]', 'data[j] = old(data[i])'],
  ['old(data[0])', 'old(data[4])'],
  ['old(data[0])', 'result[0]'],
  ['start + i', 'data[0] + i'],
  ['const j', 'const i'],
  ['Float64Array', 'Float32Array'],
])('rejects unsupported in-place mutation %s -> %s', async (from, to) => {
  expect((await check(inPlace.replace(from, to))).verified).toEqual([]);
});

const vertex = `class Vertex {
  /** @type {string} */
  label;
  /** @param {number} i
   * @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @requires this.stride === 2
   * @requires this.normalized === false
   * @requires i === 1
   * @ensures result === this
   * @ensures Object.is(this.data[2],x)
   * @ensures Object.is(this.data[3],old(this.data[3]))
   */
  set(i,x) {
    i *= this.stride;
    if(this.normalized) x=this.normalize(x);
    this.data[i]=x;
    return this;
  }
}`;

test('proves a single-view write, receiver identity and preservation of the neighboring cell', async () => {
  expect(await check(vertex)).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
  // The disabled flag may be declared as a boolean, but never as a number.
  const declared = (type: string, value: string) =>
    vertex.replace('label;', `label;\n  /** @type {${type}} */\n  normalized = ${value};`);
  expect(await check(declared('boolean', 'false'))).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
  expect((await check(declared('float64', '0'))).diagnostics[0]?.message).toBe('Expected float64, got boolean');
  for (const change of ['this.data[i+1]=x;', 'this.data[i]=x; this.data[i+1]=x;'])
    expect((await check(vertex.replace('this.data[i]=x;', change))).diagnostics[0]?.message).toBe(
      'Postcondition failed',
    );
});

test('single-view reads capture the cell at the point of the read', async () => {
  const read = vertex
    .replace('result === this', 'Object.is(result,old(this.data[2]))')
    .replace('this.data[i]=x;', 'let y=this.data[i]; this.data[i]=x;')
    .replace('return this;', 'return y;');
  expect((await check(read)).diagnostics).toEqual([]);
  expect((await check(read.replace('return y;', 'return this.data[i];'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
});

test.each([
  ['@requires this.normalized === false', ''],
  ['if(this.normalized)', 'if(this.other)'],
  ['this.data[i]=x;', 'this.data[i+2]=x;'],
  ['i *= this.stride;', 'i *= x;'],
  ['result === this', 'result.length === 0'],
  ['return this;', 'return this.data;'],
  ['this.normalized === false', 'this.stride === false'],
  ['@requires i === 1', '@requires this.label === 2\n   * @requires i === 1'],
])('rejects unsafe single-view expressions %s -> %s', async (from, to) => {
  expect((await check(vertex.replace(from, to))).verified).toEqual([]);
});

test('old indices use the input parameter before offset multiplication', async () => {
  const read = vertex
    .replace('result === this', 'Object.is(result,old(this.data[i]))')
    .replace('i *= this.stride;', 'const first=this.data[i]; i *= this.stride;')
    .replace('return this;', 'return first;');
  expect((await check(read)).diagnostics).toEqual([]);
  expect((await check(read.replace('this.data[i]; i *=', 'this.data[2]; i *='))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  expect((await check(vertex.replace('result === this', 'result[0] === 0'))).verified).toEqual([]);
});

const interleaved = `class Interleaved {
  constructor(array, stride) { this.array = array; this.stride = stride; }
}
class Attribute {
  constructor(data) {
    /** @type {Interleaved} */
    this.data = data;
  }
  get array(){return this.data.array;}
  /** @param {number} index
   * @param {number} x
   * @requires float64View(this.data.array)
   * @requires this.data.array.length === 6
   * @requires this.data.stride === 3
   * @requires this.offset === 1
   * @requires index === 1
   * @ensures Object.is(result,old(this.data.array[4]))
   * @ensures Object.is(this.data.array[3],old(this.data.array[3]))
   * @ensures Object.is(this.data.array[4],x)
   * @ensures Object.is(this.data.array[5],old(this.data.array[5]))
   */
  replace(index,x){
    index = index * this.data.stride + this.offset;
    const previous=this.array[index];
    this.data.array[index]=x;
    return previous;
  }
}`;
test('tracks one nested view through a forwarding getter and fixed index reassignment', async () => {
  // The length can also be read through the getter.
  for (const source of [interleaved, interleaved.replace('this.data.array.length', 'this.array.length')])
    expect(await check(source)).toEqual({ verified: ['Attribute.replace'], diagnostics: [] });
  for (const wrong of ['index * this.data.stride', 'index * this.data.stride + 2']) {
    const result = await check(interleaved.replace('index * this.data.stride + this.offset', wrong));
    expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
  }
});
test.each([
  ['return this.data.array;', 'return this.other.array;'],
  ['return this.data.array;', 'this.x=1;return this.data.array;'],
  ['return this.data.array;', 'return this.data.array.slice();'],
  ['get array()', 'static get array()'],
  ['get array()', 'get ["other"]()'],
  ['get array()', 'get ["array"](){return this.other;} get array()'],
  ['@requires this.offset === 1', '@requires this.data === 1'],
  ['@requires this.offset === 1', '@requires this.data === false'],
  ['this.data.stride === 3', 'this.other.stride === 3'],
  [' + this.offset;', ' + x;'],
  ['this.data.array[index]=x', 'this.data.array[index+2]=x'],
])('rejects invalid interleaved storage %s -> %s', async (from, to) => {
  expect((await check(interleaved.replace(from, to))).verified).toEqual([]);
});

test('checks fixed integer offsets without changing Float64Array value arithmetic', async () => {
  const source = vertex
    .replace('{number} i', '{NonNegativeInteger} i')
    .replace('{number} x', '{float64} x')
    .replace('label;', 'label;\n  /** @type {float64} */\n  stride = 2;');
  // Every uint8 is a float64, and a stride of 2 is a float32.
  for (const same of [
    source,
    source.replace('{float64} x', '{uint8} x'),
    source.replace('{float64} */', '{float32} */'),
  ])
    expect((await check(same)).diagnostics).toEqual([]);
  for (const mutation of [
    source.replace('i === 1', 'i === 0.5'),
    source.replace('i *= this.stride;', 'i = 0 - 1; i = 2;'),
    source.replace('stride = 2;', 'normalized = 2;'),
    source.replace('stride = 2;', 'data = 2;'),
  ])
    expect((await check(mutation)).verified).toEqual([]);
});

test('checks explicit numeric return values and rejects returning the view or a boolean', async () => {
  const source = vertex
    .replace('{number} i', '{int} i')
    .replace('@ensures result === this', '@returns {float64}')
    .replace('return this;', 'return this.data[i];');
  expect((await check(source)).diagnostics).toEqual([]);
  for (const bad of ['this', 'this.data', 'i === 2']) {
    expect((await check(source.replace('return this.data[i];', 'return ' + bad + ';'))).verified).toEqual([]);
  }
});

test('checks fixed integer domains at inherited buffer calls', async () => {
  const source =
    fixture.replace('{number} index', '{NonNegativeInteger} index') +
    `class Reader extends Samples {
      /** ${shape}
       * @ensures Object.is(result[0],this.input[2])
       */
      read() {return this.copy(1);}
    }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('copy(1)', 'copy(0.5)'))).diagnostics[0].message).toContain('safe integer');
});

test('tracks view identity and conditional numeric expressions across disabled blocks', async () => {
  const source = vertex
    .replace('x=this.normalize(x);', '{ x=this.normalize(x); }')
    .replace('this.data[i]=x;', 'this.data[(i)] = !Number.isFinite(x) ? -x : x;')
    .replace('Object.is(this.data[2],x)', 'result !== this.data && Object.is(this.data[2],Number.isFinite(x) ? x : -x)')
    .replace('@requires i === 1', '@requires this !== this.data\n   * @requires i === 1');
  expect(await check(source)).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
});

test.each([
  ['result === this', 'result ===', 'Expected one contract argument'],
  ['result === this', 'result === this; this.data', 'Expected one contract argument'],
  ['result === this', 'result + this', 'Objects support only'],
  ['result === this', 'this.data[1] % this.data[2] === 0', 'Unsupported float64 remainder'],
  ['result === this', 'this.data.size === 4', 'Expected the length or an element'],
  ['this.data[i]=x;', 'this.data[i]+=x;', 'Postcondition failed'],
  ['this.data[i]=x;', 'const i=x;', 'Expected valid declarations'],
  ['return this;', 'return;', 'Unknown or unsupported variable'],
  [
    'this.data.length === 4',
    'this.data.length === 4\n * @requires this.data.length === 3',
    'Unsatisfiable preconditions',
  ],
  ['float64View(this.data)', 'float64View(x)', 'Float64Array fields'],
  ['float64View(this.data)', 'float64View(this.data)\n * @requires x.prop === 1', 'Expected a readonly array'],
])('rejects invalid single-view contracts or operations %s -> %s', async (before, after, reason) => {
  const report = await check(vertex.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test.each([
  ['data.length === 4', 'data.length === 4\n * @requires data.length === 2', 'Unsatisfiable preconditions'],
  ['let i=0', 'let i=1', 'Postcondition failed'],
  ['data[j] = data[i]', 'data[j] += data[i]', 'Postcondition failed'],
])('rejects inconsistent loop or parameter definitions %s -> %s', async (before, after, reason) => {
  const report = await check(inPlace.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(reason);
});

const inherited =
  fixture +
  `
class Reader extends Samples {
 /** ${shape}
 * @ensures Object.is(result[0],this.input[2])
 */
 read(){return this.copy(1);}
}`;
test.each([
  ['extends Samples', '', 'Expected a unique instance method'],
  ['this.copy(1)', 'this.read()', 'Recursive method call'],
  ['this.copy(1)', 'this.copy(1,2)', 'Unexpected argument'],
  [
    '/** ' + shape,
    '/** ' + shape.replace('this.input, this.output', 'this.output, this.input'),
    'Cannot write the input Float64Array',
  ],
])('rejects an incompatible inherited buffer helper %s -> %s', async (before, after, reason) => {
  const report = await check(inherited.replace(before, after));
  expect(report.verified).not.toContain('Reader.read');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(reason);
});

test('rejects a call to a scalar helper instead of a view copy', async () => {
  const source = inherited.replace(
    fixture,
    `class Samples {
 /** @param {number} index
  * @returns {float64}
  */
 copy(index){return index;}
 }`,
  );
  expect((await check(source)).diagnostics[0]?.message).toContain('Expected the declared class');
});

test.each([
  ['{number} x', '{Vertex} x', 'Expected float64, got object'],
  ['@ensures result === this', '@ensures', 'Expected one contract argument'],
])('rejects unsupported parameter and postcondition forms %s -> %s', async (before, after, reason) => {
  const report = await check(vertex.replace(before, after));
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test('a method with only preconditions is checked for its own failures', async () => {
  const source = vertex.replace(/\s*\* @ensures [^\n]+/g, '');
  expect((await check(source)).diagnostics).toEqual([]);
  const shape = source.replace(/\s*\* @requires [^\n]+/g, '\n * @requires true');
  expect((await check(shape)).verified).toEqual([]);
});

test('a getter with side effects cannot forward a nested view', async () => {
  const source = interleaved.replace('return this.data.array;', 'this.touch();');
  expect((await check(source)).diagnostics[0]?.message).toContain('Getter Attribute.array is not a single return');
  // Without a declared class, the storage could itself be an Attribute.
  expect((await check(interleaved.replace('/** @type {Interleaved} */', ''))).diagnostics[0]?.message).toContain(
    'Cannot tell whether array is a data field',
  );
});

/** A class with two views of four cells, whose method `m` has these further clauses. */
const views = (clauses: string[], body: string, members = '', size = 4) => `export class P {
  ${members}
  /**
   ${['a', 'b'].map((v) => `* @requires float64View(this.${v})\n   * @requires this.${v}.length === ${size}`).join('\n   ')}
   ${clauses.map((clause) => '* ' + clause).join('\n   ')}
   */
  ${body}
}`;
const disjoint = '@requires disjointStorage(this.a, this.b)';
const kept = '@ensures Object.is(this.b[1], old(this.b[1]))';
const x = '@param {float64} x';
const inner = (clauses: string, body: string) => `/**
   * ${clauses}
   * @returns {void}
   * @ensures true
   */
  w() { ${body} }`;

test.each([
  ['a disjoint view', views([x, disjoint, kept], 'm(x) { this.a[1] = x; }')],
  [
    'disjointness of one case',
    views(
      [x, '@requires this.f > 0 || disjointStorage(this.a, this.b)', '@requires this.f === 0', kept],
      'm(x) { this.a[1] = x; }',
    ),
  ],
  [
    'the same cell of two views',
    views(
      [x, '@requires sharedFloat64(this.b, this.a, 2)', '@ensures Object.is(this.b[1], x)'],
      'm(x) { this.a[3] = x; }',
    ),
  ],
  [
    'adjacent views',
    views([x, '@requires sharedFloat64(this.b, this.a, 4)', disjoint, kept], 'm(x) { this.a[3] = x; }'),
  ],
  [
    'one view in two fields',
    views([x, '@requires this.a === this.b', '@ensures Object.is(this.b[1], x)'], 'm(x) { this.a[1] = x; }'),
  ],
  [
    'a view that a field gets',
    views(
      [x, disjoint, '@ensures Object.is(this.b[1], x)'],
      'm(x) { this.a = this.b; this.a[1] = x; }',
      'constructor() { this.a = new Float64Array(4); }',
    ),
  ],
  [
    'a callee that writes a view',
    views(
      ['@ensures this.a[0] === 3'],
      'm() { this.w(); }',
      inner('@requires float64View(this.a)\n   * @requires this.a.length === 4', 'this.a[0] = 3;'),
    ),
  ],
  ['a helper without clauses', views(['@ensures this.a[0] === 3'], 'm() { this.w(); }', 'w() { this.a[0] = 3; }')],
  [
    'a view that the class declares',
    `export class P {
  constructor() {
    /** @type {Float64Array} */
    this.a = new Float64Array(4);
  }
  ${inner('@requires float64View(this.a)', 'const n = this.a.length;')}
  /**
   * @returns {void}
   * @ensures true
   */
  m() { this.w(); }
}`,
  ],
  [
    'a loop with an invariant',
    `import { decreases, invariant } from '@verifyscript/core';\n` +
      views(
        ['@param {NonNegativeInteger} n', '@requires n <= 4', '@ensures true'],
        'm(n) { let i = 0; while (i < n) { invariant(i >= 0 && i <= n); decreases(n - i); this.a[i] = 1; i++; } }',
      ),
  ],
  [
    'an index that a zero stride makes constant',
    views(
      ['@param {uint8} i', '@requires this.k === 0', '@ensures this.a[0] === 7'],
      'm(i) { this.a[1] = 8; this.a[i * this.k] = 7; }',
    ),
  ],
  [
    'a callee that takes a view',
    views(
      ['@ensures this.a[0] === 3'],
      'm() { this.w(this.a); }',
      `/**
   * @param {Float64Array} d
   * @requires float64View(d)
   * @requires d.length === 4
   * @returns {void}
   * @ensures true
   */
  w(d) { d[0] = 3; }`,
    ),
  ],
  [
    'fields of an object without a declared class',
    `export class P {
  /**
   * @requires float64View(this.data.a)
   * @requires this.data.a.length === 4
   * @ensures this.data.a[0] === old(this.data.scale) || Number.isNaN(this.data.scale)
   */
  m() { this.data.a[0] = this.data.scale; }
}`,
  ],
  [
    'a loop that counts down',
    views(
      ['@requires this.k === 2', '@ensures this.a[0] === 1'],
      'm() { for (let i = 1; i !== 1 - this.k; i--) { this.a[i] = 1; } }',
    ),
  ],
])('proves a method with %s', async (_, source) => {
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('P.m');
});

test.each([
  ['an overlapping view', views([x, kept], 'm(x) { this.a[1] = x; }'), 'Postcondition failed'],
  [
    'a view that may be disjoint',
    views([x, '@requires this.f > 0 || disjointStorage(this.a, this.b)', kept], 'm(x) { this.a[1] = x; }'),
    'Postcondition failed',
  ],
  [
    'one view in two fields',
    views([x, '@requires this.a === this.b', kept], 'm(x) { this.a[1] = x; }'),
    'Postcondition failed',
  ],
  [
    'a field that gets another view',
    views(
      [x, '@ensures unchangedRange(this.a, 0, 4)'],
      'm(x) { this.a = this.b; }',
      'constructor() { this.a = new Float64Array(4); }',
    ),
    'Postcondition failed',
  ],
  ['an index past the end', views(['@ensures true'], 'm() { return this.a[4]; }'), 'Array index out of bounds'],
  [
    'an index past the end in a clause',
    views([kept, '@ensures this.a[4] === 0'], 'm() {}'),
    'Array index out of bounds',
  ],
  ['a fractional index', views(['@ensures true'], 'm() { this.a[0.5] = 1; }'), 'safe integer'],
  ['a cell that is NaN', views([x, '@ensures this.a[0] === x'], 'm(x) { this.a[0] = x; }'), 'Postcondition failed'],
  ['a cell that is -0', views(['@ensures Object.is(this.a[0], 0)'], 'm() { this.a[0] = -0; }'), 'Postcondition failed'],
  [
    'a store that rounds',
    views([x, '@ensures Object.is(this.a[0], x)'], 'm(x) { this.a[0] = x; }', '/** @type {Float32Array} */\n  a;'),
    'Expected Float64Array fields, but the type of a is Float32Array',
  ],
  [
    'an array of numbers',
    views([x, '@ensures Object.is(this.a[0], x)'], 'm(x) { this.a[0] = x; }', '/** @type {Array<number>} */\n  a;'),
    'Expected Float64Array fields',
  ],
  ['a new length', views(['@ensures true'], 'm() { this.a.length = 2; }'), 'Expected a field'],
  [
    'a chained store',
    views(['@ensures true'], 'm() { this.a[0] = this.b[0] = 1; }'),
    'Expected only fields in a chained assignment',
  ],
  [
    'a bound that a loop changes',
    views(
      ['@requires this.k === 2', '@ensures this.a[0] === 1'],
      'm() { for (let i = 0; i !== this.k; i++) { this.a[0] = i; this.k = 1; } }',
      'constructor() { this.k = 2; }',
    ),
    'Assertion failed',
  ],
  [
    'a loop that never ends',
    views(['@requires this.k === 1', '@ensures false'], 'm() { for (let i = 0; i !== this.k; i += 2) {} }'),
    'Unsupported loop. Add /** @invariant ... @decreases ... */',
  ],
  [
    'a loop of unknown length',
    views(['@param {number} n', '@ensures true'], 'm(n) { for (let i = 0; i < n; i++) { this.a[0] = i; } }'),
    'Unsafe integer arithmetic',
  ],
  [
    'a loop with a break',
    views(['@requires this.k === 1', '@ensures true'], 'm() { for (let i = 0; i !== this.k; i++) { break; } }'),
    'Unsupported loop. Add /** @invariant ... @decreases ... */',
  ],
  [
    'a loop over a flag',
    views(['@requires this.f === false', '@ensures true'], 'm() { for (let i = 0; this.f; i++) {} }'),
    'Unsupported loop. Add /** @invariant ... @decreases ... */',
  ],
  [
    'a layout without a stride',
    views(['@requires stridedFloat64(this.a)', '@ensures true'], 'm() {}'),
    'Unexpected arguments of stridedFloat64',
  ],
  [
    'a callee that writes the input',
    `export class P {
  ${inner('@requires float64View(this.a)\n   * @requires this.a.length === 4', 'this.a[0] = 3;')}
  /**
   * @param {P} p
   * @requires disjointFloat64(p.a, this.a)
   * @requires p.a.length === 4
   * @returns {void}
   * @ensures true
   */
  m(p) { p.w(); }
}`,
    'Cannot write the input Float64Array',
  ],
  [
    'an invariant over elements',
    `/** @invariant this.a.length === 4 && this.a[0] === 0 */
export class P {
  constructor() {
    /** @type {Float64Array} */
    this.a = new Float64Array(4);
  }
  /**
   * @requires float64View(this.a)
   * @ensures true
   */
  m() { this.a[0] = 1; }
}`,
    'unsupported in an invariant',
  ],
  [
    'a branch that a store enables',
    views(
      ['@requires this.f === false', '@ensures true'],
      'm() { this.f = true; if (this.f) this.other(); }',
      'constructor() { this.f = false; }',
    ),
    'Assertion failed',
  ],
  [
    'a callee that writes a view',
    views(
      ['@ensures Object.is(this.a[0], old(this.a[0]))'],
      'm() { this.w(); }',
      inner('@requires float64View(this.a)\n   * @requires this.a.length === 4', 'this.a[0] = 3;'),
    ),
    'Postcondition failed',
  ],
  [
    'a callee whose view the caller does not declare',
    views(
      ['@param {P} p', '@ensures true'],
      'm(p) { p.w(); }',
      inner('@requires float64View(this.a)', 'const n = this.a.length;'),
    ),
    'Expected float64View(p.a) in the contract of the caller',
  ],
  [
    'a relation in code',
    views(['@ensures true'], 'm() { if (float64View(this.a)) this.a[0] = 1; }'),
    'float64View is proof-only',
  ],
  [
    'a range in a precondition',
    views(['@requires unchangedRange(this.a, 0, 1)', '@ensures true'], 'm() {}'),
    'unchangedRange needs a postcondition',
  ],
  [
    'storage in a postcondition',
    views(['@ensures disjointStorage(this.a, this.b)'], 'm() {}'),
    'disjointStorage needs a precondition',
  ],
  [
    'a row without a layout',
    views([x, '@ensures writesRow(this.a, x)'], 'm(x) {}'),
    'writesRow needs a precondition stridedFloat64',
  ],
  [
    'preserved elements',
    '/** @invariant this.a[0] === 0 */\n' + views(['@ensures true'], 'm() { this.a[0] = 1; }'),
    'Expected a constant index',
  ],
  [
    'a write without permission through a parameter',
    `export class P {
  /**
   * @param {Float64Array} a
   * @requires a.length === 1
   * @writes none
   * @ensures true
   */
  m(a) { a[0] = 1; }
}`,
    'Cannot name the object in a write of #view cells',
  ],
  [
    'a write to the view of another field',
    views(
      ['@writes this.a', '@ensures true'],
      'm() { this.a = this.b; this.a[0] = 1; }',
      'constructor() { this.a = new Float64Array(4); }',
    ),
    'Cannot name the object in a write of a',
  ],
  [
    'a write without permission through a local',
    views(['@writes this.b', '@ensures true'], 'm() { const c = this.a; c[0] = 1; }'),
    'Undeclared write of this.a',
  ],
])('rejects a method with %s', async (_, source, message) => {
  const report = await check(source);
  expect(report.verified).not.toContain('P.m');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('an inherited method uses the fields of the class it is called on', async () => {
  const source = (type: string, params: string, body: string) => `class A {
  /**
   * @param {number} v
   * @returns {void}
   */
  w(v) {
    this.x = v;
  }
}
class B extends A {
  /** @type {${type}} */
  x = 0;
}
export class P {
  /**
   * ${params}
   * @param {B} b
   * @returns {void}
   * @ensures b.x === -1
   */
  m(a, b) {
    ${body}
  }
}`;
  expect((await check(source('number', '@param {number} a', 'b.w(-1);'))).verified).toEqual(['P.m']);
  const refined = source('NonNegativeInteger', '@param {number} a', 'b.w(-1);');
  expect((await check(refined)).diagnostics[0]?.message).toBe('Type invariant failed: NonNegativeInteger');
  // The rewriters report their own reason.
  expect((await check(source('number', '@param {A} a', 'a.w(1); b.w(-1);'))).verified).toEqual([]);
});

const writesFirst = `/**
   * @param {Float64Array} v
   * @requires v.length === 6
   * @returns {void}
   * @ensures true
   */
  w(v) { v[0] = 1; }
  /**
   * @requires disjointFloat64(this.a, this.b)
   * @requires this.a.length === 6
   * @requires this.b.length === 6
   * @returns {void}
   * @ensures true
   */
  copy() { this.b[0] = this.a[0]; }`;
const input = (body: string, clauses = '') => `export class P {
  constructor() {
    /** @type {Float64Array} */
    this.a = new Float64Array(6);
    /** @type {Float64Array} */
    this.b = new Float64Array(6);
    /** @type {Float64Array} */
    this.c = new Float64Array(6);
    /** @type {P} */
    this.o = this;
  }
  ${writesFirst}
  /**
   * @param {number} t
   * @requires disjointFloat64(this.a, this.b)
   * @requires this.a.length === 6
   * @requires this.b.length === 6
   * ${clauses}
   * @returns {void}
   * @ensures true
   */
  m(t) { ${body} }
}`;
const other = '@requires this.o.a.length === 6';
const third = '@requires this.c.length === 6';

test.each([
  ['its own name', 'this.a[0] = 1;'],
  ['the other field', 'this.b = this.a; this.b[0] = 1;'],
  ['a const', 'const v = this.a; v[0] = 1;'],
  ['a let', 'let v = this.b; v = this.a; v[0] = 1;'],
  ['a name that then leads elsewhere', 'this.a[0] = 1; this.a = this.b;'],
  ['another object', 'this.o.a[0] = 1;', other],
  ['a third view', 'this.c[0] = 1;', third],
  ['a branch with a return', 'if (t > 0) { this.a[5] = 1; return; } this.b[0] = 1;'],
  ['a callee', 'this.w(this.a);'],
  ['a callee that gets an alias', 'this.b = this.a; this.w(this.b);'],
  [
    'a callee with an input of its own',
    'this.o.copy();',
    '@requires disjointFloat64(this.o.a, this.o.b)\n   * @requires this.o.a.length === 6\n   * @requires this.o.b.length === 6',
  ],
])('rejects a write to the input through %s', async (_, body, clauses = '') => {
  const report = await check(input(body, clauses));
  expect(report.verified).not.toContain('P.m');
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Cannot write the input Float64Array']);
});

test.each([
  ['the output', 'this.b[0] = this.a[0];'],
  ['the output through another name', 'this.a = this.b; this.a[0] = 1;'],
  ['the output in a callee', 'this.w(this.b); this.copy();'],
  [
    'another object with other storage',
    'this.o.a[0] = 1;',
    other + '\n   * @requires disjointStorage(this.a, this.o.a)',
  ],
  ['a third view with other storage', 'this.c[0] = 1;', third + '\n   * @requires disjointStorage(this.a, this.c)'],
  ['a value that it restores', 'const x = this.a[0]; this.a[0] = 1; this.a[0] = x;'],
])('proves that the input stays the same after a write to %s', async (_, body, clauses = '') => {
  const report = await check(input(body, clauses));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('P.m');
});

test('void numeric reset preserves all preceding cells and a caller sets the last component', async () => {
  const layout = `@requires float64View(this.buffer)
    * @requires this.buffer.length === 15
    * @requires this._addIndex === 4
    * @requires this.valueSize === 3
    * @returns {void}
    * ${Array.from({ length: 12 }, (_, i) => `@ensures Object.is(this.buffer[${i}],old(this.buffer[${i}]))`).join('\n    * ')}
    * @ensures this.buffer[12] === 0
    * @ensures this.buffer[13] === 0`;
  const source = `class Mixer {
    constructor(ordinary) {
      if (ordinary) this.buffer = new Array(15);
      else this.buffer = new Float64Array(15);
      this._addIndex = 4;
      this.valueSize = 3;
    }
    /** ${layout}
      * @ensures this.buffer[14] === 0 */
    numeric() {
      const data = this.buffer, size = this.valueSize, offset = this._addIndex * size;
      for (let i = 0; i < size; ++i) data[offset + i] = 0;
    }
    /** ${layout}
      * @ensures this.buffer[14] === 1 */
    quaternion() {
      this.numeric();
      this.buffer[14] = 1;
    }
  }`;
  expect(await check(source)).toEqual({ verified: ['Mixer.numeric', 'Mixer.quaternion'], diagnostics: [] });
  for (const bad of [source.replace('i < size', 'i < size - 1'), source.replace('i = 0;', 'i = -1;')]) {
    expect((await check(bad)).diagnostics[0]?.message).toBe('Postcondition failed');
  }
  expect((await check(source.replace('this.buffer[14] = 1;', ''))).verified).toEqual(['Mixer.numeric']);
});

test('only an explicit float64View precondition narrows a field with both stores', async () => {
  const source = `class Mixer {
    constructor(ordinary) {
      this.buffer = ordinary ? new Array(15) : new Float64Array(15);
    }
    /** @requires float64View(this.buffer)
      * @requires this.buffer.length === 15
      * @ensures this.buffer[0] === 0 */
    reset() { this.buffer[0] = 0; }
    /** @requires float64View(this.buffer)
      * @requires this.buffer.length === 15
      * @ensures this.buffer[0] === 0 */
    call() { this.reset(); }
  }`;
  expect(await check(source)).toEqual({ verified: ['Mixer.reset', 'Mixer.call'], diagnostics: [] });
  for (const bad of [
    source.replace('new Float64Array', 'new Array'),
    source.replace('new Array', 'new Float32Array'),
    source.replaceAll('@requires float64View(this.buffer)', '@ensures unchangedRange(this.buffer, 1, 15)'),
    source.replace('this.buffer[0] = 0;', 'this.buffer = []; this.buffer[0] = 0;'),
  ])
    expect((await check(bad)).verified).toEqual([]);
  const unguarded = source.replace(
    'reset() { this.buffer[0] = 0; }\n    /** @requires float64View(this.buffer)',
    'reset() { this.buffer[0] = 0; }\n    /**',
  );
  expect((await check(unguarded)).verified).toEqual(['Mixer.reset']);
});
