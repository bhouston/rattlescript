import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { resourceLimits } from '../packages/ir/src/solver-limits.js';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-numeric-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(source: string, onQuery?: Options['onQuery']) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(path, source);
  return verify([path], { isolated: true, numericMode: 'float64', ...(onQuery && { onQuery }) });
}
test('repeated float64 calculations agree across a call and an array loop under a small query limit', async () => {
  const path = join(directory, 'geometry.js');
  const length = 'Math.sqrt(x * x + y * y)';
  const score = (i: string) => `scale * (offset - points[${i}])`;
  const second = `(best === 1) === (${score('1')} < ${score('0')})`;
  writeFileSync(
    path,
    `
    /** @param {number} x
     * @param {number} y
     * @returns {number}
     * @requires Number.isFinite(x) && Number.isFinite(y)
     * @ensures Object.is(result, ${length})
     */
    function magnitude(x,y) { return ${length}; }

    /** @param {number} x
     * @param {number} y
     * @returns {number}
     * @requires Number.isFinite(x) && Number.isFinite(y)
     * @ensures implies(${length} > 0, Object.is(result, x / ${length}))
     */
    function component(x,y) {
      const m = magnitude(x,y);
      if (m === 0) return 0;
      return x / m;
    }

    /** @param {readonly number[]} points
     * @param {number} scale
     * @param {number} offset
     * @returns {int}
     * @requires points.length > 0
     * @ensures implies(points.length === 2, ${second.replace('best', 'result')})
     */
    function pick(points,scale,offset) {
      let best = 0;
      let low = ${score('0')};
      /** @invariant 0 <= best && best < i && i <= points.length
       * @invariant implies(i === 1, Object.is(low, ${score('0')}))
       * @invariant implies(i === 2 && points.length === 2, ${second})
       */
      for (let i = 1; i < points.length; i++) {
        const next = ${score('i')};
        if (next < low) { low = next; best = i; }
      }
      return best;
    }
  `,
  );
  expect(await verify([path], { isolated: true, queryResourceLimit: 120_000 })).toEqual({
    verified: ['magnitude', 'component', 'pick'],
    diagnostics: [],
  });
});

test('isolated numeric input fields and parameters retain their declared domains', async () => {
  expect(
    await check(`class Sample {
    /** @type {int} */
    index = 0;
    /** @param {float32} x
     * @returns {float32}
     * @ensures Number.isSafeInteger(this.index) && Object.is(result, Math.fround(x))
     */
    sample(x) { return x; }
  }`),
  ).toEqual({ verified: ['Sample.sample'], diagnostics: [] });
});
test('check every numeric field write even when overwritten', async () => {
  const source = `class Sample {
    constructor(){
      /** @type {float32} */
      this.x = 0;
    }
    /** @param {float64} x
     * @ensures result === this
     */
    set(x) { this.x = Math.fround(x); this.x = 0; return this; }
  }`;
  expect(await check(source)).toEqual({ verified: ['Sample.set'], diagnostics: [] });
  expect((await check(source.replace('Math.fround(x)', 'x'))).diagnostics[0]?.message).toMatch(/loses precision/);
});
test('check numeric local writes in mutating methods', async () => {
  const source = `class Sample {
    /** @param {float64} x
     * @ensures result === this
     */
    set(x) {
      /** @type {int} */
      let i = 0;
      i = x;
      this.x = i;
      return this;
    }
  }`;
  expect((await check(source)).diagnostics[0]?.message).toMatch(/integer/i);
});

test('checked method calls enforce numeric domains rather than assuming them', async () => {
  const source = `class Bucket {
    /** @param {uint8} x */
    store(x) { this.x = x; return this; }
    /** @param {uint8} x
     * @ensures result === this
     */
    set(x) { return this.store(x); }
  }`;
  expect(await check(source)).toEqual({ verified: ['Bucket.set'], diagnostics: [] });
  expect((await check(source.replace('store(x);', 'store(x+1);'))).diagnostics[0]?.counterexample).toMatchObject({
    x: '255',
  });
});
test('typed method return values are obligations', async () => {
  const source = `class Bucket {
    /** @param {uint8} x
     * @returns {uint8}
     * @ensures result > 0
     */
    next(x) { return x+1; }
  }`;
  expect((await check(source)).diagnostics[0]?.counterexample).toMatchObject({ x: '255' });
});

test('standalone and isolated method signatures preserve readonly element types', async () => {
  const source = `/** @param {readonly uint8[]} bytes
  * @param {NonNegativeInteger} index
  * @requires index < bytes.length
  * @ensures result <= 255
  */
 get(bytes,index) { return bytes[index]; }`;
  for (const text of ['class Bucket {\n' + source + '}', source.replace('get(bytes', 'function get(bytes')]) {
    expect((await check(text)).diagnostics).toEqual([]);
    expect((await check(text.replace('uint8', 'uint32'))).diagnostics[0]?.message).toBe('Postcondition failed');
  }
});
test('a bitwise result must fit its numeric annotation', async () => {
  const source = `class Mask {
  /** @param {number} index
   * @returns {uint8}
   * @ensures result === (1 << index)
   */
  set(index){return 1 << index;}
 }`;
  expect((await check(source)).diagnostics[0]?.message).toBe('Return type invariant failed: uint8');
  expect((await check('/** @typedef {number} uint8 */\n' + source)).diagnostics[0]?.message).toMatch(
    /Shadowed numeric type/,
  );
});

test('only numeric names that reach a selected declaration count as shadowed', async () => {
  const head = `import { int } from './tsl.js';
 class Model {
  /** @type {int} */
  samples = int(4);
  `;
  const policy = head + '/** @returns {boolean}\n * @ensures result === true\n */\n isRequired() { return true; }\n}';
  expect(await check(policy)).toEqual({ verified: ['Model.isRequired'], diagnostics: [] });
  expect((await check(policy.replace('return true', 'return false'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { $result: 'false' },
  });
  const same = `/** @param {int} x
   * @ensures result === x
   */`;
  for (const source of [
    head + '/** @returns {int}\n * @ensures result === this.samples\n */\n count() { return this.samples; }\n}',
    head + same + '\n same(x) { return x; }\n}',
    head + same.replace('{int}', '{readonly int[]}') + '\n same(x) { return x; }\n}',
    head + same.replace('{int}', '{number}') + '\n same(x) {\n/** @type {int} */\nconst y = x; return y; }\n}',
    "import { int } from './tsl.js';\n" + same + '\nfunction same(x) { return x; }',
  ])
    expect((await check(source)).diagnostics[0]?.message).toMatch(/^Shadowed numeric type int /);
});

test('a shadowed numeric name in prose or a string is not a type', async () => {
  const source = (doc: string, body: string) => `import { int } from './tsl.js';
export class Model {
  /**
   * ${doc}
   * @returns {boolean}
   * @ensures result === true
   */
  isRequired(x) { ${body} }
  build() { return int(1); }
}`;
  const prose = 'Unlike an int, see {@link int}.\n   * @param {number} x an int counter';
  for (const comment of ['// an int counter is unrelated\n', '/* int */', '/** an int */', 'const s = "int";']) {
    expect(await check(source(prose, comment + ' return true;'))).toEqual({
      verified: ['Model.isRequired'],
      diagnostics: [],
    });
    expect((await check(source(prose, comment + ' return false;'))).diagnostics[0]?.message).toBe(
      'Postcondition failed',
    );
  }
  for (const [doc, body] of [
    ['@param {int} x', 'return true;'],
    [prose, '\n/** @type {int} */\nconst y = x; return true;'],
  ])
    expect((await check(source(doc!, body!))).diagnostics[0]?.message).toMatch(/^Shadowed numeric type int /);
  expect((await check(source(prose, 'return int(1);'))).verified).toEqual([]);
});

test('getter, setter, and field annotations agree at a byte boundary', async () => {
  const source = `class Channel {
    /** @type {uint8} */
    red = 0;
    /** @returns {uint8}
     * @ensures result === this.red
     */
    get value() { return this.red; }
    /** @param {uint8} x
     * @ensures this.red === x
     */
    set value(x) { this.red = x; }
  }`;
  expect(await check(source)).toEqual({ verified: ['Channel.get.value', 'Channel.set.value'], diagnostics: [] });
  expect(
    (await check(source.replace('@param {uint8}', '@param {uint32}'))).diagnostics[0]?.counterexample,
  ).toBeDefined();
  expect((await check(source.replace('@type {uint8}', '@type {uint32}'))).diagnostics[0]?.counterexample).toBeDefined();
});

test('numeric component selectors require an in-range case and check the destination type', async () => {
  const source = `class Pixel {
    /** @type {uint8} */
    gray = 0;
    /** @param {NonNegativeInteger} index
     * @param {uint8} value
     * @requires index === 0
     * @ensures this.gray === value
     */
    set(index, value) {
      switch(index) {
        case 0: this.gray = value; break;
        default: throw new RangeError();
      }
      return this;
    }
  }`;
  expect((await check(source)).verified).toEqual(['Pixel.set']);
  expect((await check(source.replace('@requires index === 0', ''))).verified).toEqual([]);
  expect((await check(source.replace('{uint8} value', '{uint32} value'))).diagnostics[0].message).toMatch(/uint8/);
});

test('a typed field supplies a missing numeric argument to a guarded setter', async () => {
  const source = `class Pixel {
    /** @type {uint8} */
    gray = 0;
    /** @param {uint8} x */
    set(x) { if (x === undefined) x = this.gray; this.gray = x; return this; }
    /** @ensures this.gray === old(this.gray) */
    reset() {return this.set();}
  }`;
  expect((await check(source)).verified).toEqual(['Pixel.reset']);
  expect((await check(source.replace('@type {uint8}', '@type {uint32}'))).diagnostics[0].message).toBe(
    'Precondition failed calling Pixel.set',
  );
});

// Reduced from ArrowHelper.setLength in three.js.
const arrow = (caller: string, later = '0') => `class Arrow {
    /** @type {number} */ length = 0;
    /** @type {number} */ headLength = 0;
    /** @type {number} */ headWidth = 0;
    /** @param {number} length
     * @param {number} headLength
     * @param {number} headWidth
     * @ensures Object.is(this.headLength, headLength) && Object.is(this.headWidth, headWidth)
     */
    setLength(length, headLength = length * 0.2, headWidth = headLength * 0.2) {
      this.length = length; this.headLength = headLength; this.headWidth = headWidth; return this;
    }
    /** @param {number} n
     * @param {number} first
     * @param {number} second
     */
    swapped(n, first = ${later}, second = n) { this.length = first + second; return this; }
    /** @param {number} n
     * @ensures ${caller}
  }`;
const head = 'Object.is(this.headLength, n * 0.2)';

test.each([
  [head + ' && Object.is(this.headWidth, n * 0.2 * 0.2)', 'resize(n) {return this.setLength(n);}'],
  [head + ' && Object.is(this.headWidth, 1)', 'resize(n) {return this.setLength(n, undefined, 1);}'],
  ['this.headLength === 0 && this.headWidth === 0', 'resize(n) {return this.setLength(n, 0);}'],
  ['Object.is(this.headWidth, 0.5 * 0.2)', 'resize(n) {return this.setLength(n, 0.5, undefined);}'],
])('a callee default reads the parameters to its left: %s', async (post, method) => {
  expect((await check(arrow(post + ' */\n' + method))).verified).toEqual(['Arrow.setLength', 'Arrow.resize']);
});

test.each([
  ['Object.is(this.headLength, n * 0.3)', 'resize(n) {return this.setLength(n);}'],
  ['Object.is(this.headWidth, n * 0.2)', 'resize(n) {return this.setLength(n);}'],
  // An explicit zero is an argument, so neither default may replace it.
  [head, 'resize(n) {return this.setLength(n, 0);}'],
  ['Object.is(this.headWidth, n * 0.2 * 0.2)', 'resize(n) {return this.setLength(n, undefined, 0);}'],
])('a dependent default is evaluated, not assumed: %s', async (post, method) => {
  // A violation at one input refutes the contract, and is much cheaper to find than for any n.
  const report = await check(arrow(post + '\n * @requires n === 1 */\n' + method));
  expect(report.verified).toEqual(['Arrow.setLength']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a callee default cannot read a later parameter', async () => {
  const report = await check(arrow('true */\nresize(n) {return this.swapped(n);}', 'second'));
  expect(report.verified).toEqual(['Arrow.setLength']);
  expect(report.diagnostics[0].message).toBe('Unsupported parameter default');
});

test('mixed promotion keeps signed zero and preserves intrinsic evidence', async () => {
  const path = join(directory, 'literal.js');
  writeFileSync(
    path,
    `
  /** @returns {float64}
   * @ensures Object.is(result, -0.0)
   */
  function negativeZero() {return -0;}
  /** @returns {float64}
   * @ensures result === 9007199254740991.0
   */
  function limit() {return Number.MAX_SAFE_INTEGER;}
  /** @returns {float64}
   * @ensures Object.is(result, -0.0)
   */
  function positiveZero() {return 0;}`,
  );
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report.verified).toEqual(['negativeZero', 'limit']);
  expect(report.assumptions[1].trusted.map((x) => x.name)).toEqual(['NumberConstructor.MAX_SAFE_INTEGER']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

// A projection leaves out the code that binds the name, so TypeScript would find its own type there.
test.each([
  ['class Readonly {}', 'Readonly<number>'],
  ['class RegExpMatchArray {}', 'RegExpMatchArray'],
  ["import { Match as RegExpMatchArray } from './types.js';", 'RegExpMatchArray'],
  ['function RegExpMatchArray() { this.a = 1; }', 'RegExpMatchArray'],
  ['function RegExpMatchArray() {}\nRegExpMatchArray.prototype.a = 1;', 'RegExpMatchArray'],
  ['/** @enum {number} */\nconst RegExpMatchArray = { a: 1 };', 'RegExpMatchArray'],
])('rejects a library type that %s shadows', async (binding, type) => {
  const contract = (tags: string) => `/** ${tags}\n * @returns {boolean}\n * @ensures result\n */`;
  const name = type.replace(/<.*/, '');
  for (const tags of [`@param {${type}} x`, `@template {${type}} T\n * @param {T} x`]) {
    const { verified, diagnostics } = await check(
      `${binding}\n${contract(tags)}\nfunction f(x) { return x === x || Number.isNaN(x) && false; }`,
    );
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toBe(`Shadowed library type ${name} is unsupported in isolated mode`);
  }
});

test('a plain function can have the name of a numeric type', async () => {
  const source = `function uint8(x) { return x; }
/** @param {uint8} x
 * @returns {boolean}
 * @ensures result
 */
function f(x) { return x <= 255; }`;
  expect(await check(source)).toEqual({ verified: ['f'], diagnostics: [] });
  expect((await check(source.replace('return x;', 'this.x = x;'))).diagnostics[0]?.message).toBe(
    'Shadowed numeric type uint8 is unsupported in isolated mode',
  );
});

test('an isolated method reads scalar fields once and initializes a local in both arms', async () => {
  writeFileSync(join(directory, 'numbers.js'), 'export const LIMIT = 2;');
  const source = `import { LIMIT } from './numbers.js';
export class Size {
  constructor() {
    /** @type {number} */
    this.width = 1;
    /** @type {number} */
    this.height = 2;
  }
}
export class View {
  constructor() {
    /** @type {Size} */
    this.size = new Size();
    /** @type {number} */
    this.n = 0;
  }
  /** @ensures Object.is(result, old(this.size.width))
   * @returns {number} */
  getWidth() {
    const { width, height: h } = this.size;
    this.size.width = h + LIMIT;
    return width;
  }
  /** @ensures result === (this.n > 0 ? 1 : 2)
   * @returns {number} */
  pick() {
    let v;
    if (this.n > 0) v = 1; else v = 2;
    return v;
  }
}`;
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['View.getWidth', 'View.pick']);
  const wrong = await check(source.replace('return width;', 'return h;').replace('else v = 2;', 'else v = 1;'));
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect((await check(source.replace('else v = 2;', ''))).verified).not.toContain('View.pick');
});

test('finite vectors have zero distance to themselves', async () => {
  const same = (n: number, finite = true) =>
    Array.from({ length: n }, (_, i) => `a[${i}] === b[${i}]${finite ? ` && Number.isFinite(a[${i}])` : ''}`).join(
      ' && ',
    );
  const squared = (claim: string) => `/**
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number}
 * @requires a.length === 2 && b.length === 2
 * @ensures Number.isNaN(result) || result >= 0
 * @ensures ${claim}
 */
export function squaredDistance(a, b) {
  var x = b[0] - a[0],
    y = b[1] - a[1];
  return x * x + y * y;
}`;
  const verified = { verified: ['squaredDistance'], diagnostics: [] };
  expect(await check(squared(`implies(${same(2)}, result === 0)`))).toEqual(verified);
  // Even 0 - -0 and -0 - 0 have the square +0.
  expect(await check(squared(`implies(${same(2)}, Object.is(result, 0))`))).toEqual(verified);
  const negative = await check(squared(`implies(${same(2)}, Object.is(result, -0))`));
  expect(negative.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 7, counterexample: { $result: '0' } },
  ]);
  const infinite = await check(squared(`implies(${same(2, false)}, result === 0)`));
  expect(infinite.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      line: 7,
      counterexample: { a: expect.stringContaining('Infinity'), $result: 'NaN' },
    },
  ]);
  const root = `/**
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number}
 * @requires a.length === 3 && b.length === 3
 * @requires ${[0, 1, 2].map((i) => `!Number.isNaN(b[${i}] - a[${i}])`).join(' && ')}
 * @ensures implies(${same(3)}, result === 0)
 */
export function distance(a, b) {
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
  return Math.sqrt(x * x + y * y + z * z);
}`;
  expect(await check(root)).toEqual({ verified: ['distance'], diagnostics: [] });
}, 120_000);

test('tests of a calculated value for zero keep signed zeros and underflow', async () => {
  const pair = (claim: string, body: string) => `/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 * @requires Number.isFinite(a) && Number.isFinite(b)
 * @ensures ${claim}
 */
export function pair(a, b) { ${body} }`;
  const verified = { verified: ['pair'], diagnostics: [] };
  expect(await check(pair('(result === 0) === (a === b)', 'return b - a;'))).toEqual(verified);
  expect((await check(pair('implies(a === b, Object.is(result, 0))', 'return b - a;'))).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { a: '0', b: '-0', $result: '-0' } },
  ]);
  // The square of a small difference is 0 too.
  expect((await check(pair('implies(result === 0, a === b)', 'return (b - a) * (b - a);'))).verified).toEqual([]);
}, 120_000);

/** The most solver steps of one attempt. */
async function steps(source: string) {
  let most = 0;
  const report = await check(source, ({ resources }) => (most = Math.max(most, resources)));
  return { report, most };
}

test('the square root of a call uses its postcondition where the callee returns on two paths', async () => {
  // The shape of Ray.distanceToPoint in Three.js.
  const source = `class Point {
  constructor(x, y) {
    /** @type {float64} */
    this.x = x;
    /** @type {float64} */
    this.y = y;
  }
  /** @param {Point} p
   * @returns {float64}
   * @requires Number.isFinite(this.x) && Number.isFinite(this.y) && Number.isFinite(p.x) && Number.isFinite(p.y)
   * @ensures result >= 0
   */
  squared(p) {
    const dx = this.x - p.x, dy = this.y - p.y;
    return dx * dx + dy * dy;
  }
}
class Ray {
  constructor(origin, direction) {
    /** @type {Point} */
    this.origin = origin;
    /** @type {Point} */
    this.direction = direction;
  }
  /** @param {Point} p
   * @returns {float64}
   * @requires Number.isFinite(this.origin.x) && Number.isFinite(this.origin.y) && Number.isFinite(p.x) && Number.isFinite(p.y)
   * @ensures result >= 0
   */
  distance(p) { return Math.sqrt(this.squared(p)); }
  /** @param {Point} p
   * @returns {float64}
   * @requires Number.isFinite(this.origin.x) && Number.isFinite(this.origin.y) && Number.isFinite(p.x) && Number.isFinite(p.y)
   * @ensures result >= 0
   */
  squared(p) {
    const t = (p.x - this.origin.x) * this.direction.x + (p.y - this.origin.y) * this.direction.y;
    if (t < 0 || !(Number.isFinite(this.direction.x) && Number.isFinite(this.direction.y))) return this.origin.squared(p);
    return this.direction.squared(p);
  }
}`;
  const { report, most } = await steps(source);
  expect(report).toEqual({ verified: ['Point.squared', 'Ray.distance', 'Ray.squared'], diagnostics: [] });
  expect(most).toBeLessThan(100_000);
  for (const wrong of ['-1', '-1 - this.squared(p)']) {
    const { diagnostics } = await check(source.replace('Math.sqrt(this.squared(p))', `Math.sqrt(${wrong})`));
    expect(diagnostics[0]?.message, wrong).toMatch(/^Precondition failed calling Math.sqrt/);
  }
});

test('a finite call of an abstract function has an input', async () => {
  // PerspectiveCamera.getEffectiveFOV in Three.js.
  const source = `class Camera {
    constructor() {
      /** @type {float64} */
      this.fov = 50;
      /** @type {float64} */
      this.zoom = 1;
    }
    /** @returns {float64}
     * @requires Number.isFinite((Math.PI / 180) * 0.5 * this.fov)
     * @requires Number.isFinite(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom)
     * @snapshot slope = Math.tan((Math.PI / 180) * 0.5 * this.fov)
     * @ensures Object.is(result, (180 / Math.PI) * 2 * Math.atan(slope / this.zoom))
     */
    effective() { return (180 / Math.PI) * 2 * Math.atan(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom); }
  }`;
  const { report, most } = await steps(source);
  expect(report).toEqual({ verified: ['Camera.effective'], diagnostics: [] });
  // One attempt at the unit inputs uses its whole limit.
  expect(most).toBeLessThanOrEqual(resourceLimits.sample);
  const finite = 'Number.isFinite(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom)';
  const contradictory = await check(source.replace(finite, `${finite} && !${finite}`));
  expect(contradictory.verified).toEqual([]);
  expect(contradictory.diagnostics[0]?.message).toMatch(/^Unsatisfiable preconditions/);
});

test('the square root of a quotient of integers is exact where they are equal or the first is 0', async () => {
  // PMREMGenerator.lodToRoughness in Three.js.
  const source = `class Generator {
    /** @param {NonNegativeInteger} lod
     * @param {NonNegativeInteger} maxLod
     * @returns {float64}
     * @requires lod <= maxLod
     * @requires maxLod === 0 || 1 - lod / maxLod >= 0
     * @ensures zero: implies(maxLod === 0 || lod === 0, result === 0)
     * @ensures one: implies(maxLod > 0 && lod === maxLod, result === 1)
     * @ensures all: Object.is(result, maxLod > 0 ? 1 - Math.sqrt(1 - lod / maxLod) : 0)
     */
    static roughness(lod, maxLod) { return maxLod > 0 ? 1 - Math.sqrt(1 - lod / maxLod) : 0; }
  }`;
  const { report, most } = await steps(source);
  expect(report).toEqual({ verified: ['Generator.roughness'], diagnostics: [] });
  expect(most).toBeLessThan(resourceLimits.sample);
  const roughness = (lod: number, maxLod: number) => (maxLod > 0 ? 1 - Math.sqrt(1 - lod / maxLod) : 0);
  expect([roughness(0, 0), roughness(0, 1), roughness(1, 1)]).toEqual([0, 0, 1]);

  const body = '1 - Math.sqrt(1 - lod / maxLod) : 0; }';
  const zero = await check(source.replace(body, 'lod === maxLod ? 0 : ' + body));
  expect(zero.verified).toEqual([]);
  expect(zero.diagnostics).toMatchObject([{ clause: 'one', counterexample: { lod: '1', maxLod: '1', $result: '0' } }]);
  // Without the test, 0 / 0 is NaN.
  const unguarded = await check(source.replace('maxLod > 0 ? ' + body, body.replace(' : 0', '')));
  expect(unguarded.verified).toEqual([]);
  expect(unguarded.diagnostics[0]?.message).toMatch(/^Precondition failed calling Math.sqrt/);
});

test('an exact quotient of integers has the sign of JavaScript', async () => {
  const pairs = [
    [0, 3],
    [-0, 3],
    [0, -3],
    [-0, -3],
    [3, 3],
    [-3, -3],
    [3, -3],
  ] as const;
  const text = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
  const source = (expected: (x: number) => number) =>
    `class Quotient {${pairs
      .map(
        ([a, b], i) => `
    /** @param {int} a
     * @param {int} b
     * @returns {float64}
     * @requires Object.is(a, ${text(a)}) && b === ${b}
     * @ensures Object.is(result, ${text(expected(a / b))})
     */
    static case${i}(a, b) { return Math.sqrt(4) > 1 ? a / b : 7; }`,
      )
      .join('')}}`;
  const report = await check(source((x) => x));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(pairs.length);
  const negated = await check(source((x) => -x));
  expect(negated.verified).toEqual([]);
  expect(negated.diagnostics).toHaveLength(pairs.length);
});

const isolatedMixed = (source: string) => {
  const file = join(directory, `mixed${++index}.js`);
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'mixed' });
};

test('integer products under a square root keep their cheap proof', async () => {
  const report = await isolatedMixed(`/**
 * @param {readonly int[]} a
 * @returns {number}
 * @requires a.length === 2
 * @requires -1000 <= a[0] && a[0] <= 1000
 * @requires -1000 <= a[1] && a[1] <= 1000
 * @ensures result >= 0
 * @ensures implies(a[0] === 0 && a[1] === 0, result === 0)
 */
export function length(a) {
  var x = a[0],
    y = a[1];
  return Math.sqrt(x * x + y * y);
}`);
  expect(report).toMatchObject({ verified: ['length'], diagnostics: [] });
});

test('a quotient of calculated values keeps its cheap proof', async () => {
  const report = await isolatedMixed(`/**
 * @param {number} slope
 * @param {number} intercept
 * @param {number} angle
 * @returns {number}
 * @requires -7 <= angle && angle <= 7
 * @ensures Number.isNaN(result) || result >= 0
 */
export function distance(slope, intercept, angle) {
  const d = intercept / (Math.sin(angle) - slope * Math.cos(angle));
  return d < 0 ? Infinity : d;
}`);
  expect(report).toMatchObject({ verified: ['distance'], diagnostics: [] });
});

test('an average of a zero total and a rescaled nonnegative root need no rounded arithmetic', async () => {
  const { report, most } = await steps(`/**
 * @param {readonly number[]} xs
 * @param {number} total
 * @returns {number}
 * @requires xs.length > 0
 * @requires !Number.isNaN(total)
 * @ensures implies(total === 0, result === 0)
 */
export function average(xs,total) {
  const average = total / xs.length;
  /** @assert !Number.isNaN(average) */
  return average;
}
/**
 * @param {number} root
 * @param {number} max
 * @returns {number}
 * @requires root >= 0 && max > 0 && Number.isFinite(max)
 * @ensures result >= 0
 */
export function rescale(root,max) { return max * root; }
/**
 * @param {number} sum
 * @param {number} count
 * @returns {number}
 * @requires sum >= 0 && count > 0 && Number.isFinite(count)
 * @ensures 0 <= result
 */
export function mean(sum,count) { return sum / count; }`);
  expect(report).toEqual({ verified: ['average', 'rescale', 'mean'], diagnostics: [] });
  expect(most).toBeLessThan(resourceLimits.sample);
});

test.each([
  ['zero times infinity', 'x === 0 && y === Infinity', 'x * y', 'result >= 0'],
  ['infinity over infinity', 'x === Infinity && y === Infinity', 'x / y', '0 <= result'],
  ['a negative factor', 'x === -1 && y === 1', 'x * y', 'result >= 0'],
])('a sign test still rejects %s', async (_, requires, expr, claim) => {
  const report = await check(`/**
 * @param {number} x
 * @param {number} y
 * @returns {number}
 * @requires ${requires}
 * @ensures ${claim}
 */
export function test(x,y){return ${expr};}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['the divisor is zero', 'xs.length === 0 && total === 0', 'result === 0'],
  ['a negative zero is divided by one', 'xs.length === 1 && Object.is(total,-0)', 'Object.is(result,0)'],
  ['a nonzero dividend underflows', 'xs.length === 2 && total === 5e-324', 'result !== 0'],
])('division by a length still finds a counterexample when %s', async (_, requires, claim) => {
  const report = await check(`/**
 * @param {readonly number[]} xs
 * @param {number} total
 * @returns {number}
 * @requires ${requires}
 * @ensures ${claim}
 */
export function average(xs,total){return total / xs.length;}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

describe.each([undefined, 'float64'] as const)('a DOM parameter with the numeric mode %s', (numericMode) => {
  const report = (type: string, result: string, claim: string, body: string) => {
    const path = join(directory, `case${++index}.js`);
    writeFileSync(
      path,
      `/**
 * @param {${type}} it
 * @param {number} x
 * @returns {${result}}
 * @ensures ${claim}
 */
export function f(it, x) { ${body} }`,
    );
    const compilerOptions = { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] };
    return verify([path], { isolated: true, compilerOptions, ...(numericMode && { numericMode }) });
  };
  test.each([
    ['HTMLCanvasElement', 'number', 'result === it.width / 2', 'return it.width / 2;'],
    ['HTMLCanvasElement', 'number', '0 <= result && result <= 8589934590', 'return it.width + it.height;'],
    ['CanvasRenderingContext2D', 'void', 'true', 'it.beginPath(); it.moveTo(x, x / 2); it.stroke();'],
  ])('checks a %s that gives %s', async (...given) => {
    expect(await report(...given)).toEqual({ verified: ['f'], diagnostics: [] });
  });
  test.each([
    ['a wrong quotient', 'result === it.width / 3', 'return it.width / 2;'],
    ['a half', 'Number.isInteger(result)', 'return it.width / 2;'],
    // The other parameter is still any number.
    ['a number that is no integer', 'Number.isInteger(result) || result !== result', 'return x;'],
    ['NaN', 'result === it.width + x', 'return it.width + x;'],
  ])('rejects %s', async (_, claim, body) => {
    const { verified, diagnostics } = await report('HTMLCanvasElement', 'number', claim, body);
    expect(verified).toEqual([]);
    expect(diagnostics).toEqual([
      expect.objectContaining({ message: 'Postcondition failed', counterexample: expect.any(Object) }),
    ]);
  });
});

test('a counting loop without clauses is checked in the default mode (#1916)', async () => {
  const path = join(directory, 'counting.js');
  const fn = (name: string, body: string, claim: string, more = '') => `/** ${more}
 * @returns {number}
 * @ensures ${claim}
 */
export function ${name}(${more && 'x'}) { ${body} }
`;
  const three = 'let i = 0; while (i < 3) i++; return i;';
  writeFileSync(
    path,
    fn('three', three, 'result === 3') +
      fn('wrong', three, 'result === 4') +
      fn('after', 'let i = 0; do { i++; } while (i < 3); return i;', 'result === 3') +
      fn('nested', 'let n = 0; for (let i = 0; i < 3; i++) n++; return n;', 'result === 3') +
      // The other numbers are still floating-point.
      fn('sum', 'let i = 0; while (i < 3) i++; return x + i / 2;', 'Object.is(result, x + 1.5)', '@param {number} x') +
      fn('whole', 'let i = 0; while (i < 3) i++; return x;', 'Number.isInteger(result)', '@param {number} x'),
  );
  const { verified, diagnostics } = await verify([path], { isolated: true });
  expect(verified).toEqual(['three', 'after', 'nested', 'sum']);
  expect(diagnostics.map(({ message }) => message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('a function reads constants with a text or a boolean of its file (#2059)', async () => {
  const run = async (constants: string, ensures: string, value: string) => {
    const { verified, diagnostics } = await check(`${constants}
/** @param {string} name
 * @returns {string}
 * @ensures ${ensures} */
export function f(name) { return ${value}; }`);
    return verified.length ? 'verified' : diagnostics.map((d) => d.message).join('\n');
  };
  const greeting = "const greeting = 'hello';";
  expect(await run(greeting, 'result.length === name.length + 5', 'greeting + name')).toBe('verified');
  expect(await run(greeting, 'result.length === name.length + 4', 'greeting + name')).toBe('Postcondition failed');
  expect(await run(`${greeting} const you = greeting + ' you';`, "result === 'hello you'", 'you')).toBe('verified');
  // A $, an escape and a tag in a text are not names of the projection or contracts.
  const text = String.raw`const text = '$5 \u0024 @requires false';`;
  expect(await run(text, String.raw`result === '$5 $ \x40requires false'`, 'text')).toBe('verified');
  expect(await run(text, 'result === name', 'text')).toBe('Postcondition failed');
  expect(await run('const DEBUG = false;', 'result === name', "DEBUG ? 'a' : name")).toBe('verified');
  expect(await run('const DEBUG = true;', 'result === name', "DEBUG ? 'a' : name")).toBe('Postcondition failed');
  expect(await run("/** @type {string} */ const typed = 'ab';", "result === 'ab'", 'typed')).toBe('verified');
  // Another function can change these.
  for (const kind of ['let', 'var'])
    expect(
      await run(`${kind} text = 'a'; export function set() { text = 'b'; }`, "result === 'a'", 'text'),
    ).not.toMatch(/^(verified|Postcondition failed)$/);
});

const box = `export class Box {
  constructor() {
    this.min = 0;
    this.max = 1;
  }
  /**
   * @param {float64} normal
   * @return {boolean}
   * @ensures target: implies(normal > 0, result === normal * this.min <= normal * this.max)
   */
  intersects(normal) {
    let min, max;
    if (normal > 0) {
      min = normal * this.min;
      max = normal * this.max;
    } else {
      min = normal * this.max;
      max = normal * this.min;
    }
    return min <= max;
  }
}`;

const cache = `export class Cache {
  constructor() { this.size = 0; }
  /**
   * @param {float64} size
   * @return {float64}
   * @ensures target: Object.is(result, size) && Object.is(this.size, size)
   */
  set(size) { return (this.size = size); }
}`;

const mode = `export class A {
  /** @type {number} */
  mode;
  constructor() { this.mode = 0; }
  /**
   * @returns {boolean}
   * @ensures target: result === (this.mode === 1)
   */
  isOne() { switch (this.mode) { case 1: return true; default: return false; } }
}`;

test.each([
  ['Box.intersects', box, 'result ===', 'result !==', 9],
  ['Cache.set', cache, 'Object.is(result', '!Object.is(result', 6],
  ['A.isOne', mode, 'result ===', 'result !==', 7],
] as const)('an isolated method checks %s', async (name, source, property, wrong, line) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [] });
  expect((await check(source.replace(property, wrong))).diagnostics).toMatchObject([
    { line, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('a returned assignment saves the right side before changing the field', async () => {
  const source = cache
    .replace('this.size = size', 'this.size = this.size + size')
    .replace('result, size', 'result, old(this.size) + size')
    .replace('this.size, size', 'this.size, result');
  expect(await check(source)).toMatchObject({ verified: ['Cache.set'], diagnostics: [] });
  expect((await check(source.replace('old(this.size)', 'this.size'))).diagnostics).toMatchObject([
    { line: 6, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test.each([
  box.replace('max = normal * this.max;', ''),
  box.replace('max = normal * this.max;', 'min = normal * this.max;'),
  box.replace('max = normal * this.max;', 'max = true;'),
  box.replace('min = normal * this.min;', 'min = max;'),
])('refuses incomplete or inconsistent local initialization in %s', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/Assignment only supported|same type|Unknown or unsupported variable/);
});

test('a receiver switch requires constant case labels', async () => {
  const report = await check(mode.replace('case 1:', 'case this.mode:'));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/A case needs a constant/);
});
