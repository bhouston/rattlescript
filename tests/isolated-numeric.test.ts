import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-numeric-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(source: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(path, source);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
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
