import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-references-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let index = 0;
async function check(source: string) {
  const file = join(dir, 'references' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const loader = (members: string, fields = '') => `class Header {
  /** @param {number} size */
  constructor(size) { this.size = size; }
}
class Loader {
  constructor() {
    /** @type {Object<string, any>} */
    this.requestHeader = {};
    /** @type {Object} */
    this.options = {};
    /** @type {Header} */
    this.header = new Header(0);
    this.untyped = {};
    ${fields}
  }
  ${members}
}`;
const message = async (members: string, fields?: string) =>
  (await check(loader(members, fields))).diagnostics.map((d) => d.message);

test('a chainable setter retains the supplied reference and a getter returns it', async () => {
  const report = await check(
    loader(`/** @param {Object} requestHeader
   * @ensures result === this
   * @ensures this.requestHeader === requestHeader
   * @ensures this.options === old(this.options) */
  setRequestHeader( requestHeader ) { this.requestHeader = requestHeader; return this; }
  /** @ensures result === this.requestHeader */
  getRequestHeader() { return this.requestHeader; }
  /** @param {Object} a
   * @param {Object} b
   * @ensures this.requestHeader === b
   * @ensures result === this */
  replace(a, b) { this.setRequestHeader(a); return this.setRequestHeader(b); }
  /** @param {Object} a
   * @ensures this.requestHeader === this.options
   * @ensures this.options === a */
  shared(a) { this.requestHeader = a; this.options = a; return this; }
  /** @param {Object} a
   * @param {Object} b
   * @ensures (this.requestHeader === this.options) === (a === b) */
  pair(a, b) { this.requestHeader = a; this.options = b; return this; }
  /** @param {Header} header
   * @ensures Object.is(result, header.size)
   * @ensures this.header === header */
  adopt(header) { this.header = header; return this.header.size; }
  /** @param {Header} header
   * @ensures this.header !== header
   * @ensures Object.is(this.header.size, header.size) */
  clone(header) { this.header = new Header(header.size); return this; }
  /** @param {Object} a
   * @param {Loader} other
   * @requires this !== other
   * @ensures this.options === a
   * @ensures other.options === old(other.options) */
  apart(a, other) { this.options = a; return this; }`),
  );
  expect(report).toEqual({
    verified: ['setRequestHeader', 'getRequestHeader', 'replace', 'shared', 'pair', 'adopt', 'clone', 'apart'].map(
      (name) => 'Loader.' + name,
    ),
    diagnostics: [],
  });
});

test.each([
  [
    'the wrong field',
    `/** @param {Object} a
   * @ensures this.requestHeader === a */
  set(a) { this.options = a; return this; }`,
  ],
  [
    'a copy instead of the supplied reference',
    `/** @param {Header} header
   * @ensures this.header === header */
  set(header) { this.header = new Header(header.size); return this; }`,
  ],
  [
    'two parameters that need not be the same object',
    `/** @param {Object} a
   * @param {Object} b
   * @ensures this.requestHeader === this.options */
  set(a, b) { this.requestHeader = a; this.options = b; return this; }`,
  ],
  [
    'an untouched field claimed to hold the argument',
    `/** @param {Object} a
   * @ensures this.options === a */
  set(a) { this.requestHeader = a; return this; }`,
  ],
  [
    'the replaced reference',
    `/** @param {Object} a
   * @param {Object} b
   * @ensures this.options === a */
  set(a, b) { this.options = a; this.options = b; return this; }`,
  ],
  [
    'a getter that returns another field',
    `/** @ensures result === this.requestHeader */
  get() { return this.options; }`,
  ],
])('reports a counterexample for %s', async (_, members) => {
  expect(await message(members)).toEqual(['Postcondition failed']);
});

test.each([
  [
    'an undeclared field type',
    `/** @param {Object} a
   * @ensures this.untyped === a */
  set(a) { this.untyped = a; return this; }`,
    'Field untyped holds {}, which is not a number. Declare its type',
  ],
  [
    'a wrong claim about a nullable field',
    `/** @param {Object} a
   * @ensures this.maybe === null */
  set(a) { this.maybe = a; return this; }`,
    'Postcondition failed',
  ],
  [
    'a nullable parameter',
    `/** @param {?Object} a
   * @ensures this.options === a */
  set(a) { this.options = a; return this; }`,
    'Expected a parameter with a supported JSDoc type',
  ],
  [
    'a reference of another type',
    `/** @param {Object} a
   * @ensures this.header === a */
  set(a) { this.header = a; return this; }`,
    'Expected the declared class',
  ],
  [
    'a field that is an accessor',
    `set options(value) { this.header = value; }
  /** @param {Object} a
   * @ensures this.options === a */
  set(a) { this.options = a; return this; }`,
    'Expected a data field, but Loader.options is an accessor without a single getter',
  ],
  [
    'a wrong claim about a conditional store',
    `/** @param {Object} a
   * @param {number} s
   * @ensures this.options === a */
  set(a, s) { if (s > 0) { this.options = a; } return this; }`,
    'Postcondition failed',
  ],
  [
    'a read through a possible alias of the receiver',
    `/** @param {Object} a
   * @param {Loader} other
   * @ensures other.options === a */
  set(a, other) { this.options = a; return this; }`,
    'Postcondition failed',
  ],
])('rejects %s', async (_, members, expected) => {
  const [first] = await message(members, '/** @type {?Object} */\n    this.maybe = null;');
  expect(first).toBe(expected);
});

// NaN is not equal to itself, and only an object is sure to be.
test.each([
  ['Object', 'p === p', true],
  ['Missing', 'p === p', false],
  ['Missing|Unknown', 'p === p', false],
  ['Object', 'p !== undefined', true],
  ['Missing', 'p !== undefined', false],
])('knows that a value is an object only by its type: {%s} %s', async (type, claim, holds) => {
  const { verified, diagnostics } = await check(
    loader(`/** @param {${type}} p\n * @ensures result === true */\n  keep(p) { return ${claim}; }`),
  );
  expect(verified).toEqual(holds ? ['Loader.keep'] : []);
  expect(diagnostics).toHaveLength(holds ? 0 : 1);
});

test('a getter that returns a reference field is expanded', async () => {
  const getter = 'get options2() { return this.requestHeader; }\n';
  expect(
    (
      await check(
        loader(`${getter}/** @ensures result === this.options2
   * @ensures result === this.requestHeader */
  get() { return this.options2; }`),
      )
    ).verified,
  ).toEqual(['Loader.get']);
  expect(
    await message(`${getter}/** @ensures result === this.options */
  get() { return this.options2; }`),
  ).toEqual(['Postcondition failed']);
});

const derived = (base: string) => `${base}
class Loader extends Base {
  constructor() {
    super();
    /** @type {Object} */
    this.options = {};
  }
  /** @param {Object} options
   * @ensures this.options === options */
  setOptions(options) { this.options = options; return this; }
}`;

test('a base class must be known not to intercept the field', async () => {
  expect(await check(derived('class Base { constructor() { this.size = 0; } }'))).toEqual({
    verified: ['Loader.setOptions'],
    diagnostics: [],
  });
  expect((await check(derived('class Base { set options(value) {} }'))).diagnostics[0]?.message).toBe(
    'Expected a data field, but Loader.options is an accessor without a single getter',
  );
  expect((await check(derived(''))).diagnostics[0]?.message).toBe(
    'Cannot resolve Base, the base class of Loader, which may redefine its members',
  );
});

// Each feature must work in a method that also uses an object of a browser type or a string with listed values.
test.each([
  ['a browser type', '@param {DOMPoint|DOMRect} p', 'p', 'this.y = p.x;', 'Object.is(this.y, old(p.x))'],
  ['an object', '@param {Object} p', 'p', 'this.options = p;', 'this.options === p'],
  ['listed strings', '@returns {Loader}', '', "this.mode = 'low';", "this.mode === 'low'"],
])('combines %s with other features', async (_, tag, params, body, claim) => {
  const features = [
    ['this.n = null;', 'this.n === null'],
    ['this.x = 2;', 'implies(this.y > 0, this.x === 2)'],
    ['this.x = +Infinity;', 'this.x === Infinity'],
    ['let t = 1; if (this.z > 0) { t = 2; } this.x = t;', 'this.x === (this.z > 0 ? 2 : 1)'],
  ];
  const fields = `this.x = 0;
    this.y = 0;
    this.z = 0;
    /** @type {number|null} */
    this.n = null;
    /** @type {('low'|'high')} */
    this.mode = 'high';`;
  const run = (all: string) =>
    message(
      features
        .map(
          ([code, ensures], i) => `/** ${tag}
   * @ensures ${all.replace('#', `${claim} && (${ensures})`)} */
  run${i}(${params}) { ${body} ${code} return this; }`,
        )
        .join('\n  '),
      fields,
    );
  expect(await run('#')).toEqual([]);
  expect(await run('!(#)')).toEqual(features.map(() => 'Postcondition failed'));
});

test('a store in a branch keeps the old reference on the other path', async () => {
  const set = (claim: string) =>
    message(`/** @param {Object} a
   * @param {number} s
   * @ensures this.options === (s > 0 ? ${claim}) */
  set(a, s) { if (s > 0) { this.options = a; } return this; }`);
  expect(await set('a : old(this.options)')).toEqual([]);
  expect(await set('old(this.options) : a')).toEqual(['Postcondition failed']);
});

test('typed mixer, frustum and audio output getters preserve object identity', async () => {
  const source = `/// <reference lib="dom" />
class AnimationMixer {}
class Frustum {}
class AnimationAction {
  /** @param {AnimationMixer} mixer */
  constructor(mixer) {
    /** @type {AnimationMixer} */
    this._mixer = mixer;
  }
  /** @return {AnimationMixer}
   * @ensures result === this._mixer */
  getMixer() { return this._mixer; }
}
class LightShadow {
  constructor() {
    /** @type {Frustum} */
    this._frustum = new Frustum();
  }
  /** @return {Frustum}
   * @ensures result === this._frustum */
  getFrustum() { return this._frustum; }
}
class Audio {
  /** @param {AudioContext} context */
  constructor(context) {
    /** @type {GainNode} */
    this.gain = context.createGain();
  }
  /** @return {GainNode}
   * @ensures result === this.gain */
  getOutput() { return this.gain; }
}`;
  expect(await check(source)).toEqual({
    verified: ['AnimationAction.getMixer', 'LightShadow.getFrustum', 'Audio.getOutput'],
    diagnostics: [],
  });
  const wrong = await check(source.replaceAll('result === this.', 'result !== this.'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
});

test('a subclass can construct another instance through explicit or implicit super', async () => {
  const code = `class Base {
    /** @param {number} x */
    constructor(x) {
      /** @type {number} */
      this.x = x;
    }
  }
  class Derived extends Base {
    /** @return {Derived}
     * @ensures result.x === 3 */
    another() { return new Derived(3); }
  }
  class Final extends Derived {
    constructor() {
      super(5);
      /** @type {number} */
      this.y = 1;
    }
    /** @return {Final}
     * @ensures result.x === 5 && result.y === 1 */
    next() { return new Final(); }
  }`;
  expect(await check(code)).toEqual({ verified: ['Derived.another', 'Final.next'], diagnostics: [] });
  const missing = await check(code.replace('new Derived(3)', 'new Derived()'));
  expect(missing.diagnostics[0]?.message).toContain('Expected every argument of Derived');
});

test('a void entry point checks the effects and preconditions of a nested mutating call', async () => {
  const source = `
class Vector {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @param {Vector} v */
  copy(v) { this.x = v.x; return this; }
}
class Ray {
  constructor() {
    /** @type {Vector} */
    this.origin = new Vector();
    /** @type {Vector} */
    this.direction = new Vector();
  }
  /** @param {Vector} origin
   * @param {Vector} direction
   * @requires this.origin !== this.direction
   * @ensures Object.is(this.origin.x, old(origin.x)) */
  set(origin, direction) {
    this.origin.copy(origin);
    this.direction.copy(direction);
    return this;
  }
}
export class Raycaster {
  constructor() {
    /** @type {Ray} */
    this.ray = new Ray();
  }
  /** @param {Vector} origin
   * @param {Vector} direction
   * @returns {void}
   * @requires this.ray.origin !== this.ray.direction
   * @ensures Object.is(this.ray.origin.x, old(origin.x)) */
  set(origin, direction) { this.ray.set(origin, direction); }
}`;
  expect(await check(source)).toMatchObject({ verified: ['Ray.set', 'Raycaster.set'], diagnostics: [] });
  for (const change of ['', 'this.ray.set(direction, origin);']) {
    const report = await check(source.replace('this.ray.set(origin, direction);', change));
    expect(report.verified).toEqual(['Ray.set']);
    expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  }
  const unchecked = await check(source.replace('@requires this.ray.origin !== this.ray.direction', ''));
  expect(unchecked.verified).toEqual(['Ray.set']);
  expect(unchecked.diagnostics[0]?.message).toContain('Precondition failed calling Ray.set');
});

const geometry = `class Attribute {
  constructor() { this.id = 0; }
}
class Geometry {
  constructor() {
    /** @type {?Attribute} */
    this.index = null;
    /** @type {Object<string, Attribute>} */
    this.attributes = {};
  }
  /** @param {Array<number>|Attribute} index */
  setIndex(index) {
    if (Array.isArray(index)) {
      this.index = new Attribute();
    } else {
      this.index = index;
    }
  }
  /** @param {Geometry} other
    * @ensures result === this
    * @ensures this.index === other.index */
  copy(other) { this.index = other.index; return this; }
}`;

test('a numeric dictionary entry in a base class preserves the Array.isArray guard (#3041)', async () => {
  const code = `class Dispatcher {
    constructor() {
      /** @type {Object<string, float64>} */
      this.counts = {};
    }
    /** @param {string} type */
    start(type) { this.counts[type] = 1; }
  }
  class Attribute { constructor() { this.size = 0; } }
  class Geometry extends Dispatcher {
    constructor() {
      super();
      /** @type {?Attribute} */
      this.index = null;
    }
    /** @param {Array<float64>|Attribute} index */
    setIndex(index) {
      if (Array.isArray(index)) this.index = null;
      else this.index = index;
    }
    /** @return {?Attribute}
     * @ensures target: result === this.index */
    getIndex() { return this.index; }
  }`;
  expect(await check(code)).toEqual({ verified: ['Geometry.getIndex'], diagnostics: [] });
  const bad = await check(code.replace('result === this.index', 'result !== this.index'));
  expect(bad.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 22, clause: 'target', counterexample: expect.any(Object) },
  ]);
  const replacement = await check(code.replace('this.counts[type] = 1;', 'this.counts[type] = () => false;'));
  expect(replacement.diagnostics).toMatchObject([{ message: expect.stringContaining('has another type') }]);
});

test('a non-array branch stores the class member of a union', async () => {
  expect(await check(geometry)).toEqual({ verified: ['Geometry.copy'], diagnostics: [] });
  for (const bad of [
    geometry.replace('Array.isArray(index)', 'Array.isArray([])'),
    geometry.replace('Array.isArray(index)', '!Array.isArray(index)'),
    geometry.replace('this.index = index;', 'index = []; this.index = index;'),
    geometry.replace('setIndex(index)', 'setIndex(index, Array)'),
    geometry + ' Array.isArray = () => false;',
    geometry + ' const test = "isArray"; Array[test] = () => false;',
    geometry + ' Object.defineProperty(Array, "isArray", {value: () => false});',
    geometry.replace('Array<number>|Attribute', 'Array<number>|Attribute|string'),
    geometry.replace('this.index = index;', 'this.index = new Attribute(); this.index = index;'),
    geometry.replace('new Attribute();', 'index;'),
  ])
    expect((await check(bad)).verified).toEqual([]);
});

test('writing a class instance under a string key after resetting the dictionary', async () => {
  const source =
    geometry.slice(0, geometry.indexOf('/** @param {Geometry} other')) +
    `
 /** @param {string} name
  * @param {Attribute} attr
  * @requires name !== '__proto__'
  * @ensures result === this
  * @ensures this.attributes[name] === attr */
 init(name,attr){
   this.attributes = {};
   this.attributes[name] = attr;
   return this;
 }
 }`;
  expect(await check(source)).toMatchObject({ verified: ['Geometry.init'], diagnostics: [] });
  for (const other of [
    source.replace('this.attributes[name] === attr', 'this.attributes[name] !== attr'),
    source.replace('this.attributes[name] === attr', "this.attributes['other'] === attr"),
    source.replace(" * @requires name !== '__proto__'", ''),
    source.replace('this.attributes = {};\n   this.attributes[name]', 'this.attributes[name]'),
    source.replace('this.attributes[name] = attr;', ''),
    source.replace('this.attributes[name] = attr;', "this.attributes['other'] = attr;"),
    source.replace('this.attributes[name] === attr', 'old(this.attributes[name]) === attr'),
  ])
    expect((await check(other)).verified, other).toEqual([]);
});

test('a dictionary field can be reset to a fresh empty object', async () => {
  const reset = geometry
    .replace('this.index = other.index;', 'this.attributes = {}; this.index = other.index;')
    .replace(
      '@ensures result === this',
      '@ensures this.attributes !== old(this.attributes)\n    * @ensures result === this',
    );
  expect(await check(reset)).toEqual({ verified: ['Geometry.copy'], diagnostics: [] });
  expect((await check(reset.replace('this.attributes = {}; this.index', 'this.index'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  for (const bad of [
    reset.replace('this.attributes = {}; this.index', 'this.attributes = { a: sideEffect() }; this.index'),
    reset.replace('this.attributes = {}; this.index', 'this.attributes += {}; this.index'),
    reset.replace('this.attributes = {}; this.index', 'this.attributes = {}; this.attributes.a.id = 1; this.index'),
  ])
    expect((await check(bad)).verified).toEqual([]);
});

test('a derived geometry sees the replacement made by its base class', async () => {
  const source =
    geometry.replace('this.index = other.index;', 'this.attributes = {}; this.index = other.index;') +
    `class Derived extends Geometry {
      /** @param {Derived} source
       * @ensures result === this
       * @ensures this.attributes !== old(source.attributes)
       * @ensures this.attributes !== old(this.attributes) */
      copy(source) { super.copy(source); return this; }
    }`;
  const tested = await check(source);
  expect(tested.diagnostics).toEqual([]);
  expect(tested.verified).toContain('Derived.copy');
  expect((await check(source.replace('super.copy(source);', ''))).verified).not.toContain('Derived.copy');
});

test('a write to a class parameter calls its setter on that instance (#3055)', async () => {
  const code = `export class Vector {
    constructor() { this.z = 0; }
    get width() { return this.z; }
    set width(value) { this.z = value; }
  }
  export class Target {
    constructor() { this.size = 0; }
    /** @param {Vector} target
     * @ensures targetValue: Object.is(target.z, this.size) */
    getSize(target) { target.width = this.size; }
  }`;
  expect(await check(code)).toEqual({ verified: ['Target.getSize'], diagnostics: [] });
  const wrong = await check(code.replace('Object.is', '!Object.is'));
  expect(wrong.diagnostics).toMatchObject([
    { line: 9, clause: 'targetValue', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const override = await check(code + '\nclass Child extends Vector { set width(value) { this.z = 0; } }');
  expect(override.diagnostics).toMatchObject([{ message: expect.stringContaining('Vector.width is overridden') }]);
});

test('a nested void call preserves all six input coordinates unless a source aliases an earlier destination', async () => {
  const coordinates = ['x', 'y', 'z'];
  const claims = ['origin', 'direction'].flatMap((name) =>
    coordinates.map((key) => `@ensures Object.is(this.ray.${name}.${key},old(${name}.${key}))`),
  );
  const source = `
class Vector {
  constructor() { this.x = 0; this.y = 0; this.z = 0; }
  /** @param {Vector} p */
  copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; return this; }
}
class Ray {
  constructor() {
    /** @type {Vector} */
    this.origin = new Vector();
    /** @type {Vector} */
    this.direction = new Vector();
  }
  /** @param {Vector} origin
   * @param {Vector} direction
   * @requires this.origin !== this.direction */
  set(origin,direction) {
    this.origin.copy(origin);
    this.direction.copy(direction);
    return this;
  }
}
export class Raycaster {
  constructor() {
    /** @type {Ray} */
    this.ray = new Ray();
  }
  /** @param {Vector} origin
   * @param {Vector} direction
   * @returns {void}
   * @requires this.ray.origin !== this.ray.direction
   * @requires this.ray.origin !== direction
   * ${claims.join('\n   * ')} */
  set(origin,direction) { this.ray.set(origin,direction); }
}`;
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('Raycaster.set');
  for (const bad of [
    source.replace('@requires this.ray.origin !== direction', ''),
    source.replace('this.z = p.z;', 'this.z = p.y;'),
    source.replace('this.direction.copy(direction);', ''),
    source.replace('this.ray.set(origin,direction)', 'this.ray.set(direction,origin)'),
  ])
    expect((await check(bad)).diagnostics.map((d) => d.message)).toContain('Postcondition failed');
});

test('a readonly class result retains the identity of the field', async () => {
  const source = loader(`/** @returns {Readonly<Header>}
    * @ensures result === this.header */
    getHeader() { return this.header; }`);
  expect(await check(source)).toEqual({ verified: ['Loader.getHeader'], diagnostics: [] });
  expect((await check(source.replace('===', '!=='))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect((await check(source.replace('Readonly<Header>', 'Readonly<number>'))).diagnostics[0]?.message).toContain(
    'Expected a supported @return type',
  );
  expect((await check('/** @typedef {number} Readonly */\n' + source)).diagnostics.length).toBeGreaterThan(0);
});

test('a geometry can copy a dictionary by the enumerated string key', async () => {
  const copy = geometry.replace('* @ensures this.index === other.index', '').replace(
    'this.index = other.index;',
    `
 this.attributes={};
 for(const name in other.attributes) {
 this.attributes[name]=other.attributes[name];
 }
 `,
  );
  expect(await check(copy)).toMatchObject({
    verified: ['Geometry.copy'],
    diagnostics: [],
    mayThrow: ['Geometry.copy'],
  });
  const clone = copy.replace(
    'this.attributes[name]=other.attributes[name];',
    'const a=other.attributes[name]; this.attributes[name]=a.clone();',
  );
  expect((await check(clone)).verified).toEqual(['Geometry.copy']);
  for (const other of [
    copy.replace('result === this', 'result !== this'),
    copy.replace('this.attributes[name]', "this.attributes['different']"),
    copy.replace('this.attributes[name]', "if(name==='skip')continue;this.attributes[name]"),
    copy.replace('this.attributes={};', ''),
    copy.replace('result === this', 'this.attributes.x === other.attributes.x'),
    clone.replace('result === this', 'this.index === old(this.index)'),
  ])
    expect((await check(other)).verified, other).toEqual([]);
});
