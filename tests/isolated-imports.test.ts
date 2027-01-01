import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
// Each case gets its own directory so that module names can repeat.
function check(files: Record<string, string>) {
  const base = join(dir, String(id++));
  mkdirSync(base);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  return verify([join(base, 'main.js')], { isolated: true, numericMode: 'float64' });
}

const constants = `export const RGFormat = 1030;
export const RG11_EAC_Format = 37490;
export const RED_GREEN_RGTC2_Format = 36285;
export const WebGLCoordinateSystem = 2000;
export const WebGPUCoordinateSystem = 2001;`;

const packed = `import { RGFormat, RG11_EAC_Format, RED_GREEN_RGTC2_Format } from './constants.js';
/** @param {number} format
 * @return {boolean}
 * @ensures result === ( format === 1030 || format === 37490 || format === 36285 )
 */
function isPackedRGFormat( format ) {
  return format === RGFormat || format === RG11_EAC_Format || format === RED_GREEN_RGTC2_Format;
}`;

const backends = `import { WebGLCoordinateSystem, WebGPUCoordinateSystem } from './constants.js';
class WebGLBackend {
  /** @ensures result === 2000 */
  get coordinateSystem() { return WebGLCoordinateSystem; }
}
class WebGPUBackend {
  /** @ensures result === 2001 */
  get coordinateSystem() { return WebGPUCoordinateSystem; }
}`;

test('a function compares against imported numeric constants', async () => {
  expect(await check({ 'constants.js': constants, 'main.js': packed })).toEqual({
    verified: ['isPackedRGFormat'],
    diagnostics: [],
  });
});

test.each([
  ['an omitted format', packed.replace(' || format === RED_GREEN_RGTC2_Format', ''), constants],
  ['a changed constant', packed, constants.replace('37490', '37491')],
])('a function with %s fails its contract', async (_, main, values) => {
  const { verified, diagnostics } = await check({ 'constants.js': values, 'main.js': main });
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toBe('Postcondition failed');
});

test('isolated functions read an imported frozen object of literals', async () => {
  const source = `import { limits as bounds, isServer } from './constants.js';
    /** @param {number} a
     * @returns {boolean}
     * @ensures implies(a < 0, !result) */
    export function isAllowed(a) { return isServer || (a >= bounds.low && a <= bounds.high); }`;
  const run = (text: string, value = 'Object.freeze({ low: 0, high: 10 })') =>
    check({ 'main.js': text, 'constants.js': 'export const isServer = false; export const limits = ' + value + ';' });
  expect(await run(source)).toMatchObject({ verified: ['isAllowed'], diagnostics: [] });
  expect((await run(source.replace('a < 0', 'a <= 0'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    line: 4,
    counterexample: expect.anything(),
  });
  expect((await run(source, '{ low: 0, high: 10 }')).verified).toEqual([]);
  expect((await run(source, 'Object.freeze({ get low() { return 0; }, high: 10 })')).verified).toEqual([]);
});

test('an imported pattern can be changed outside the isolated check', async () => {
  const result = await check({
    'constants.js': 'export const digits = /^[0-9]+$/;',
    'main.js': `import { digits } from './constants.js';
     /** @param {string} text
      * @returns {boolean}
      * @ensures implies(text.length === 0, !result) */
     export function isDigits(text) { return digits.test(text); }`,
  });
  expect(result.diagnostics[0]?.message).toContain('Other code can change the imported regular expression');
});

test('getters return imported numeric constants', async () => {
  expect(await check({ 'constants.js': constants, 'main.js': backends })).toEqual({
    verified: ['WebGLBackend.get.coordinateSystem', 'WebGPUBackend.get.coordinateSystem'],
    diagnostics: [],
  });
});

test.each(['result === $1', 'Object.is(result, $1)'])(
  'swapped coordinate systems fail both getters under %s',
  async (contract) => {
    const swapped = backends
      .replace('return WebGLCoordinateSystem', 'return WebGPU')
      .replace('return WebGPUCoordinateSystem', 'return WebGLCoordinateSystem')
      .replace('return WebGPU;', 'return WebGPUCoordinateSystem;')
      .replace(/result === (\d+)/g, contract);
    const { verified, diagnostics } = await check({ 'constants.js': constants, 'main.js': swapped });
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  },
);

test('follows aliases, renamed imports and named re-exports', async () => {
  const files = {
    'values.js': 'const gl = 2000; const base = gl; export { base as WebGL }; export const GPU = 2001;',
    'constants.js':
      "export { WebGL as WebGLCoordinateSystem } from './values.js';\n" +
      "import { GPU } from './values.js'; export const WebGPUCoordinateSystem = GPU;",
    'main.js': backends.replace(/result === (\d+)/g, 'Object.is(result, $1)'),
  };
  expect(await check(files)).toMatchObject({ diagnostics: [], verified: { length: 2 } });
  files['values.js'] = files['values.js'].replace('2001', '2000');
  expect((await check(files)).diagnostics[0]?.message).toBe('Postcondition failed');
});

const first = "import { WebGLCoordinateSystem as System } from './constants.js';\n";
const getter = `class Backend {
  /** @ensures result === 2000 */
  get coordinateSystem() { return System; }
}`;
const fn = `/** @return {number}
 * @ensures result === 2000 */
function coordinateSystem() { return System; }`;
test.each([
  ['Circular numeric import', "import { A } from './other.js'; export const WebGLCoordinateSystem = A;"],
  ['Circular numeric import', 'const a = b; const b = a; export { a as WebGLCoordinateSystem };'],
  ['Circular numeric import', "export { System as WebGLCoordinateSystem } from './main.js';"],
  ['Mutable numeric import', 'export let WebGLCoordinateSystem = 2000;'],
  ['Mutable numeric import', 'var system = 2000; export { system as WebGLCoordinateSystem }; system = 2001;'],
  ['Mutable numeric import', 'var system = 2000; var system = 2001; export { system as WebGLCoordinateSystem };'],
  ['Mutable numeric import', "import './other.js'; export var WebGLCoordinateSystem = 2000;"],
  ['Mutable numeric import', 'let system = 2000; export const WebGLCoordinateSystem = system;'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = Number("2000");'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = globalThis.system;'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = missing;'],
])('rejects %s: %s', async (message, values) => {
  const other = "import { WebGLCoordinateSystem } from './constants.js'; export const A = WebGLCoordinateSystem;";
  for (const body of [getter, fn]) {
    const result = await check({ 'constants.js': values, 'other.js': other, 'main.js': first + body });
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
  }
});

test.each([
  'var system = 2000; export { system as WebGLCoordinateSystem };',
  'export var WebGLCoordinateSystem = 2000;',
])('reads an imported var that nothing assigns again: %s', async (values) => {
  for (const body of [getter, fn]) {
    const files = (code: string) => ({ 'constants.js': values, 'main.js': first + code });
    expect(await check(files(body))).toMatchObject({ verified: { length: 1 }, diagnostics: [] });
    const wrong = await check(files(body.replace('result === 2000', 'result === 2001')));
    expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  }
});

const base = (size: number, head = 'export class Base') => `${head} {
  constructor() {
    /** @type {number} */
    this.size = ${size};
  }
  /** @ensures result === ${size}
   * @returns {number} */
  get1() { return ${size}; }
}
`;
const derived = `import { Base } from './index.js';
export default class Derived extends Base {
  /** @ensures result === 3
   * @returns {number} */
  getOwn() { return this.get1() + 2; }
}
export class User {
  /** @param {Base} base
   * @ensures Object.is(result, base.size)
   * @returns {number} */
  read(base) { return base.size; }
  /** @ensures result === 1
   * @returns {number} */
  make() { return new Base().size; }
}`;
const all = ['Derived.getOwn', 'User.read', 'User.make'];

test.each<[string, string, Record<string, string>?]>([
  ['a name', `export { Base } from './base.js';`],
  ['an import that the module exports', `import { Base } from './base.js';\nexport { Base };`],
  ['another name', `export { One as Base } from './one.js';`, { 'one.js': `export { Base as One } from './base.js';` }],
  [
    'another name of a class',
    `export { One as Base } from './one.js';`,
    { 'one.js': base(1, 'class Own').replace(/$/, 'export { Own as One };') },
  ],
  [
    'a default export',
    `export { default as Base } from './one.js';`,
    { 'one.js': base(1, 'export default class Base') },
  ],
  [
    'the default export of an import',
    `import Base from './one.js';\nexport { Base };`,
    { 'one.js': `import { Base } from './base.js';\nexport default Base;` },
  ],
  ['export *', `export * from './other.js';\nexport * from './base.js';`, { 'other.js': 'export const other = 1;' }],
  [
    'a chain',
    `export * from './one.js';`,
    { 'one.js': `export { Base } from './two.js';`, 'two.js': `export * from './base.js';` },
  ],
  [
    'two ways to one class',
    `export * from './one.js';\nexport * from './base.js';`,
    { 'one.js': `export { Base } from './base.js';` },
  ],
  [
    'a cycle beside the class',
    `export * from './one.js';\nexport * from './base.js';`,
    { 'one.js': `export * from './index.js';` },
  ],
  ['a class of the module in place of export *', `export * from './one.js';\n` + base(1), { 'one.js': base(5) }],
])('finds a class through a re-export by %s', async (_, index, others = {}) => {
  const files = { 'base.js': base(1), ...others, 'index.js': index, 'main.js': derived };
  expect(await check(files)).toEqual({ verified: all, diagnostics: [] });
  // The class is the right one, so a contract with the values of another one fails.
  const wrong = await check({ ...files, 'main.js': derived.replace('=== 3', '=== 7').replace('=== 1', '=== 5') });
  expect(wrong.verified).toEqual(['User.read']);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test.each<[string, string, Record<string, string>?]>([
  ['two classes of export *', `export * from './base.js';\nexport * from './one.js';`, { 'one.js': base(5) }],
  ['a class and a package', `export * from './base.js';\nexport * from 'some-package';`],
  [
    'a constant in place of export *',
    `export * from './base.js';\nconst mixin = (C) => class extends C {};\nexport const Base = mixin(Object);`,
  ],
  [
    'a part of an object in place of export *',
    `export * from './base.js';\nexport const { a: [Base] } = { a: [Object] };`,
  ],
  ['a function in place of export *', `export * from './base.js';\nexport function Base() {}`],
  [
    'a namespace in place of export *',
    `export * from './base.js';\nexport * as Base from './one.js';`,
    { 'one.js': '' },
  ],
  [
    'a default export of export *',
    `export * from './one.js';\nexport { default as Base } from './two.js';`,
    { 'one.js': base(1), 'two.js': `export * from './three.js';`, 'three.js': base(1, 'export default class') },
  ],
  [
    'a call',
    `export { default as Base } from './one.js';`,
    { 'one.js': `import { Base } from './base.js';\nexport default ((C) => C)(Base);` },
  ],
  ...['before', 'after'].map((place): [string, string, Record<string, string>] => {
    const type = `/** @typedef {import('./five.js').Base} Base */`;
    const star = `export * from './base.js';`;
    const index = place === 'before' ? `${type}\n${star}` : `${star}\n${type}\nexport const x = 1;`;
    return [`a type ${place} export *`, index, { 'five.js': base(5) }];
  }),
  [
    'a type of a module on the way',
    `export * from './one.js';\nexport * from './base.js';`,
    { 'one.js': `/** @typedef {{ size: number }} Base */\nexport * from './base.js';` },
  ],
  ['a function type in place of export *', `/** @callback Base */\nexport * from './base.js';`],
  ['a path that Node decodes', `export { Base } from './on%65.js';`, { 'on%65.js': base(1), 'one.js': base(5) }],
  ['a cycle', `export { Base } from './one.js';`, { 'one.js': `export { Base } from './index.js';` }],
  ['a class that is assigned again', `export { Base } from './one.js';`, { 'one.js': base(1) + 'Base = class {};' }],
  ['a name that is not there', `export * from './one.js';`, { 'one.js': base(1, 'class Base') }],
])('does not find a class through %s', async (_, index, others = {}) => {
  const { verified } = await check({ 'base.js': base(1), ...others, 'index.js': index, 'main.js': derived });
  expect(verified).toEqual([]);
});

test('two classes with one name from two re-exports are different', async () => {
  const main = (one: number, five: number) => `import { Base, Other } from './index.js';
export class User {
  /** @ensures result === ${one}
   * @returns {number} */
  first() { return new Base().size; }
  /** @ensures result === ${five}
   * @returns {number} */
  second() { return new Other().size; }
}`;
  const files = {
    'base.js': base(1),
    'other.js': base(5),
    'index.js': `export * from './base.js';\nexport { Base as Other } from './other.js';`,
  };
  expect((await check({ ...files, 'main.js': main(1, 5) })).verified).toEqual(['User.first', 'User.second']);
  expect((await check({ ...files, 'main.js': main(5, 1) })).verified).toEqual([]);
});

test('a class of a re-export can be replaced where the program can say so', async () => {
  const files = { 'base.js': base(1), 'index.js': `export { Base as Renamed } from './base.js';` };
  const main = (change: string) => `import { Renamed } from './index.js';
${change}
export class User {
  /** @param {Renamed} base
   * @ensures result === 1
   * @returns {number} */
  call(base) { return base.get1(); }
}`;
  expect((await check({ ...files, 'main.js': main('') })).verified).toEqual(['User.call']);
  for (const change of ['Renamed.prototype.get1 = () => 2;', 'class Sub extends Renamed { get1() { return 2; } }'])
    expect((await check({ ...files, 'main.js': main(change) })).verified).toEqual([]);
});

test('a module between the program and a class can change the class', async () => {
  const main = `import { Base } from './index.js';
export class User {
  /** @param {Base} base
   * @ensures result === 1
   * @returns {number} */
  call(base) { return base.get1(); }
  /** @param {Base} base
   * @ensures Object.is(result, base.size)
   * @returns {number} */
  read(base) { return base.size; }
}`;
  const run = async (change: string, two = `export * from './index.js';`) => {
    const one = `import { Base } from './base.js';\n${change}\nexport { Base };`;
    const files = { 'base.js': base(1), 'one.js': one, 'two.js': two, 'index.js': `export * from './one.js';` };
    return (await check({ ...files, 'main.js': main })).verified;
  };
  const both = ['User.call', 'User.read'];
  expect(await run('')).toEqual(both);
  expect(await run('class Other { get1() { return 2; } }\nOther.prototype.get2 = () => 2;')).toEqual(both);
  expect(await run('Base.prototype.get1 = () => 2;')).toEqual(['User.read']);
  expect(await run('class Sub extends Base { get1() { return 2; } }')).toEqual(['User.read']);
  expect(await run(`Object.defineProperty(Base.prototype, 'size', { get() { return 2; } });`)).not.toContain(
    'User.read',
  );
  expect(await run(`/** @param {Base} b */\nexport function f(b) { b.size = 'a'; }`)).not.toContain('User.read');
});

test('finds a helper through a re-export', async () => {
  const files = (by: number) => ({
    'one.js': `/** @param {number} x\n * @returns {number} */\nexport function twice(x) { return x * ${by}; }`,
    'index.js': `export { twice as double } from './one.js';`,
    'main.js': `import { double } from './index.js';
export class User {
  /** @param {number} x
   * @ensures Object.is(result, x * 2)
   * @returns {number} */
  call(x) { return double(x); }
}`,
  });
  expect((await check(files(2))).verified).toEqual(['User.call']);
  expect((await check(files(3))).verified).toEqual([]);
});

const kind = (value: number) => `{ kind() { return ${value}; } }`;
const top = `export class Top {\n  a() { return this.kind(); }\n  kind() { return 1; }\n}\n`;
const middle = `import { Top } from './top.js';\nexport class Base extends Top {}\n`;
test.each<[string, Record<string, string>, string, boolean]>([
  ['beside its class', { 'base.js': `${middle}export class Sub extends Base ${kind(2)}` }, 'base.kind()', false],
  [
    'through another class',
    { 'base.js': `${middle}class Mid extends Base {}\nclass Sub extends Mid ${kind(2)}` },
    'base.kind()',
    false,
  ],
  [
    'in a class expression',
    { 'base.js': `${middle}export const Sub = class extends Base ${kind(2)};` },
    'base.kind()',
    false,
  ],
  [
    'of a method that a base class calls',
    { 'base.js': `${middle}export class Sub extends Base ${kind(2)}` },
    'base.a()',
    false,
  ],
  [
    'of another member',
    { 'base.js': `${middle}export class Sub extends Base { other() { return 2; } }` },
    'base.kind()',
    true,
  ],
  // TypeScript accepts an object of `Other` as a `Base`, because the shape is the same, so `m` can return 2.
  [
    'in a class with the same base class',
    { 'base.js': `${middle}export class Other extends Top ${kind(2)}` },
    'base.kind()',
    false,
  ],
  [
    'beside the base class, in a class with the same one',
    { 'top.js': `${top}export class Other extends Top ${kind(2)}` },
    'base.kind()',
    false,
  ],
])('an inherited method and an override %s', async (_, others, call, valid) => {
  const main = `import { Base } from './base.js';
export class User {
  /** @param {Base} base
   * @returns {number}
   * @ensures result === 1 */
  m(base) { return ${call}; }
}`;
  const { verified, diagnostics } = await check({ 'top.js': top, 'base.js': middle, ...others, 'main.js': main });
  expect(verified).toEqual(valid ? ['User.m'] : []);
  if (!valid)
    expect(diagnostics[0]!.message).toMatch(
      /^Top\.kind is overridden in (?:Sub|Other\. Other is a sibling of Base below Top|a class expression)$/,
    );
});

const addSelf = `/** @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result === x + x */
`;
const quadruple = `import double from './double.js';
/** @param {number} x
 * @returns {number}
 * @requires x === 2
 * @ensures result === 8 */
export function quadruple(x) { return double(double(x)); }`;

test.each([
  ['a declaration', { 'double.js': addSelf + 'export default function double(x) { return x + x; }' }],
  ['no name', { 'double.js': addSelf + 'export default function (x) { return x + x; }' }],
  ['a separate export', { 'double.js': addSelf + 'function twice(x) { return x + x; }\nexport default twice;' }],
  [
    'a re-export',
    {
      'double.js': "export { twice as default } from './twice.js';",
      'twice.js': addSelf + 'export function twice(x) { return x + x; }',
    },
  ],
])('follows a default import of a helper with %s', async (_, files) => {
  expect(await check({ ...files, 'main.js': quadruple })).toMatchObject({ verified: ['quadruple'], diagnostics: [] });
  const wrong = await check({ ...files, 'main.js': quadruple.replace('=== 8', '=== 9') });
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a parameter or a local hides a default import', async () => {
  const main = quadruple.replace('return', 'const double = (/** @type {number} */ n) => n; return');
  const { verified } = await check({
    'double.js': addSelf + 'export default function (x) { return x + x; }',
    'main.js': main,
  });
  expect(verified).toEqual([]);
});

test.each([
  ['export default 2000;', undefined],
  ['const gl = 2000; export default gl;', undefined],
  ['const gl = 2000; export { gl as default };', undefined],
  ['let gl = 2000; export { gl as default };', 'Mutable numeric import'],
  ['export default 2001;', 'Postcondition failed'],
  ['export default { gl: 2000 };', 'Expected a closed numeric import'],
])('a default import of a constant: %s', async (values, message) => {
  for (const body of [getter, fn]) {
    const main = "import System from './constants.js';\n" + body;
    const { verified, diagnostics } = await check({ 'constants.js': values, 'main.js': main });
    expect(verified).toHaveLength(message ? 0 : 1);
    expect(diagnostics.map((d) => d.message)).toEqual(message ? [expect.stringContaining(message)] : []);
  }
});

test('a class can have a default import', async () => {
  const files = {
    'box.js': `export default class Box {
  constructor() {
    /** @type {number} */
    this.n = 1;
  }
}`,
    'main.js': `import Box from './box.js';
/** @param {Box} a
 * @param {Box} b
 * @requires a !== b
 * @ensures b.n === old(b.n) || Number.isNaN(b.n) */
export function clear(a, b) { a.n = 0; }
/** @returns {number}
 * @ensures result === 1 */
export function fresh() { const box = new Box(); return box.n; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['clear', 'fresh'], diagnostics: [] });
  files['main.js'] = files['main.js'].replace(' * @requires a !== b\n', '').replace('=== 1', '=== 2');
  expect((await check(files)).verified).toEqual([]);
});

const twice = `/** @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures twice: result === x + x */
export function double(x) { return x + x; }
export class Box {
  constructor() {
    /** @type {number} */
    this.n = 0;
  }
  /** @ensures same: Object.is(result, this.n)
   * @returns {number} */
  get() { return this.n; }
}`;
const usesTwice = `import { double, Box } from './double.js';
/** @param {number} x
 * @returns {number}
 * @requires x === 2
 * @ensures result === 4 */
export function f(x) { return double(x); }
/** @param {Box} box
 * @returns {number}
 * @ensures Object.is(result, box.n) */
export function read(box) { return box.get(); }`;

test('a postcondition of an imported helper or method can have a name', async () => {
  expect(await check({ 'double.js': twice, 'main.js': usesTwice })).toMatchObject({
    verified: expect.arrayContaining(['f', 'read']),
    diagnostics: [],
  });
  const wrong = usesTwice.replace('=== 4', '=== 5').replace('Object.is(result, box.n)', 'result === box.n');
  const { verified, diagnostics } = await check({ 'double.js': twice, 'main.js': wrong });
  expect(verified).not.toContain('f');
  expect(verified).not.toContain('read');
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('two postconditions of an imported helper cannot share a name', async () => {
  const double = twice.replace(' */\nexport function', '\n * @ensures twice: true */\nexport function');
  const { verified, diagnostics } = await check({ 'double.js': double, 'main.js': usesTwice });
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain('Duplicate postcondition name: twice');
});

const plus = `/** @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result === x + x */
export function double(x) { return x + x; }
export const limit = 8;
export let count = 1;
export default function half(x) { return x / 2; }
/** @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0]) */
export function first(xs) { return xs[0]; }`;
const space = (
  body: string,
  ensures: string,
  params = '@param {number} x',
  before = '',
) => `import * as m from './plus.js';
${before}/** ${params}
 * @returns {number}
 * @requires ${params.includes('xs') ? 'xs.length > 0' : 'x === 2'}
 * @ensures ${ensures} */
export function f(${params.split(' ').at(-1)}) { ${body} }`;

test.each([
  ['a function', 'return m.double(x);', 'result === 4'],
  ['two members', 'return m.double(m.double(x));', 'result === 8'],
  ['the default export', 'return m.default(x);', 'result === 1'],
  ['a constant', 'return m.limit + x;', 'result === 10'],
  ['a contract', 'return m.first(xs);', 'Object.is(result, xs[0])', '@param {readonly number[]} xs'],
])('a namespace import leads to %s', async (_name, body, ensures, params?: string) => {
  const run = (claim: string) => check({ 'plus.js': plus, 'main.js': space(body, claim, params) });
  expect(await run(ensures)).toMatchObject({ verified: expect.arrayContaining(['f']), diagnostics: [] });
  const wrong = await run('result === 5');
  expect(wrong.verified).not.toContain('f');
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a namespace import leads through another module', async () => {
  const files = {
    'plus.js': `export * from './more.js';\nimport * as more from './more.js';
export function twice(x) { return more.double(x); }`,
    'more.js': plus,
    'main.js': space('return m.double(x) + m.twice(x);', 'result === 8'),
  };
  expect(await check(files)).toMatchObject({ verified: ['f'], diagnostics: [] });
});

test('a member of a namespace import is read only if it is known', async () => {
  const run = async (main: string) => {
    const { verified, diagnostics } = await check({ 'plus.js': plus, 'main.js': main });
    expect(verified).not.toContain('f');
    return diagnostics.map((d) => d.message).join('\n');
  };
  // A missing member is undefined, and a variable of the other module can change.
  expect(await run(space('return m.missing(x);', 'result === 4'))).toContain('m.missing');
  expect(await run(space('return m.count + x;', 'result === 3'))).not.toBe('');
  // The parameter hides the import.
  expect(await run(space('const m = { double: 1 }; return m.double + x;', 'result === 4'))).toBe(
    'Postcondition failed',
  );
  // The file already uses the name that stands for the member.
  await run(space('return m.double(m_double(x));', 'result === 4', undefined, 'function m_double(x) { return 0; }\n'));
  await run(space("return m['double'](x);", 'result === 4'));
});

test('an error in a @typedef stops only the functions that use the type (#1989)', async () => {
  const f = (name: string, type: string, body: string, result = '1') => `/**
 * @param {${type}} p
 * @returns {number}
 * @ensures result === ${result}
 */
export function ${name}(p) { ${body} }
`;
  const files = (types: string) => ({
    'point.js': '/** @typedef {{x: number}} Point */\nexport const one = 1;\n',
    'main.js': `${types}
${f('direct', 'P', 'return p.y;')}
${f('through', 'Box', 'return p.at.y;')}
${f('caller', 'number', 'return through({ at: { x: p } });')}
${f('cast', 'number', 'const q = /** @type {P} */ (p); return q.y;')}
${f('other', 'number', 'return 1;')}
${f('wrong', 'number', 'return 1;', '2')}`,
  });
  const report = await check(files("/** @typedef {import('./point.js').Point} P */\n/** @typedef {{at: P}} Box */"));
  expect(report.verified).toEqual(['other']);
  const messages = report.diagnostics.map(({ message }) => message);
  expect(messages).toHaveLength(3);
  expect(messages).toEqual(
    expect.arrayContaining([
      expect.stringContaining("has no exported member 'Point'"),
      'Unverified callee through',
      'Postcondition failed',
    ]),
  );
});

describe('imported texts and booleans (#2121)', () => {
  const texts = `export const greeting = 'hello';
export const mark = \`a$'\\n\`;
export const on = true;
export let changing = 'hello';
export const joined = 'hel' + 'lo';
export const cast = /** @type {any} */ ('hello');`;
  const run = (ensures: string, value: string, type = 'string') =>
    check({
      'texts.js': texts,
      'main.js': `import { greeting, mark, on, changing, joined, cast } from './texts.js';
/** @param {string} name
 * @returns {${type}}
 * @ensures ${ensures} */
export function f(name) { return ${value}; }`,
    });

  test.each<[string, string, string?]>([
    ['result.length === name.length + 5', 'greeting + name'],
    ["result === 'hello'", 'greeting'],
    ["result === `a$'\\n`", 'mark'],
    ['result', 'on', 'boolean'],
  ])('%s: %s', async (ensures, value, type) => {
    expect(await run(ensures, value, type)).toMatchObject({ verified: ['f'], diagnostics: [] });
  });

  test.each([
    ['result.length === name.length + 4', 'greeting + name', 'string', 'Postcondition failed'],
    ['!result', 'on', 'boolean', 'Postcondition failed'],
    ["result === 'hello'", 'changing', 'string', 'Mutable numeric import changing'],
    ["result === 'hello'", 'joined', 'string', 'Expected a closed numeric import, or one'],
    ["result === 'hello'", 'cast', 'string', 'Expected a closed numeric import, or one'],
    ['true', 'greeting', 'number', "Type 'string' is not assignable to type 'number'"],
  ])('refuses %s: %s', async (ensures, value, type, message) => {
    const { verified, diagnostics } = await run(ensures, value, type);
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
  });

  test('a field with a number does not take an imported text', async () => {
    const box = (body: string, ensures = 'true') => ({
      'texts.js': texts,
      'main.js': `import { greeting } from './texts.js';
export class Box {
  constructor() {
    /** @type {number} */
    this.n = 0;
    /** @type {string} */
    this.s = '';
  }
  /** @ensures ${ensures} */
  set() { ${body} }
}`,
    });
    expect(await check(box('this.s = greeting;', "this.s === 'hello'"))).toMatchObject({ verified: ['Box.set'] });
    expect((await check(box('this.s = greeting;', "this.s === 'hell'"))).verified).toEqual([]);
    expect((await check(box('this.n = greeting;'))).verified).toEqual([]);
  });
});

// The method that `Renderer.size` calls is in a file whose checked text is shorter than the file.
test('a diagnostic in another checked file keeps its position', async () => {
  const base = join(dir, String(id++));
  mkdirSync(base);
  const files = {
    'main.js': `import { Layer } from './layer.js';
class Shape {
  constructor() { /** @type {number} */ this.side = 1; }
  /** @returns {number}
   * @ensures true */
  area() { return this.side; }
}
export class Renderer {
  constructor() {
    /** @type {Layer} */
    this.layer = new Layer();
    /** @type {Shape} */
    this.shape = { side: 2, area() { return 3; } };
  }
  /** @returns {number}
   * @ensures true */
  size() { return this.layer.all.length; }
  /** @returns {number}
   * @ensures true */
  area() { return this.shape.area(); }
}`,
    'layer.js': `export class Item { constructor() { this.id = 1; } }
${'// A comment\n'.repeat(60)}export class Layer {
  constructor() {
    /** @type {Item[]} */
    this.items = [];
    /** @type {number} */
    this.n = 1;
  }
  /** @returns {Item[]} */
  get all() { return this.items; }
  /** @returns {number}
   * @ensures Object.is(result, this.n) */
  count() { return this.n; }
}`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  const paths = Object.keys(files).map((name) => join(base, name));
  const { verified, diagnostics } = await verify(paths, { isolated: true });
  expect(verified).toEqual(['Layer.count']);
  const alone = await verify(paths.slice(0, 1), { isolated: true });
  expect(diagnostics).toEqual(alone.diagnostics);
  expect(diagnostics.filter((d) => d.file.endsWith('layer.js')).map((d) => d.line)).toEqual([70]);
});

test('an isolated function reads numeric fields of a JSDoc import', async () => {
  const source = `/** @import { Item } from './types.js' */
 /** @param {Item} a
  * @param {Item} b
  * @return {boolean}
  * @ensures implies(a.priority === b.priority, !result)
  */
 export function isHigher(a,b){return a.priority > b.priority;}`;
  const run = (code: string, type = 'number') =>
    check({ 'main.js': code, 'types.js': `/** @typedef {{priority:${type}}} Item */\nexport {};` });
  expect(await run(source)).toMatchObject({ verified: ['isHigher'], diagnostics: [] });
  const mixed = 'number, details: {text: string} | null';
  expect(await run(source, mixed)).toMatchObject({ verified: ['isHigher'], diagnostics: [] });
  const omitted = source.replace('return a.priority > b.priority;', 'return a.details === null;');
  expect((await run(omitted, mixed)).diagnostics[0]?.message).toContain('Undeclared numeric record field details');
  expect((await run(source.replace('!result', 'result'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect((await run(source, 'string')).diagnostics.length).toBeGreaterThan(0);
});

test('an isolated build flag takes both branches', async () => {
  const run = (body: string, extra = '', fallback = 'count', claim = 'Object.is(result, count)') =>
    check({
      'main.js': `${extra}
/** @param {number} count
 * @returns {number}
 * @ensures ${claim}
 */
export function warnAndReturn(count) {
 if (__DEV__) { ${body} }
 return ${fallback};
}`,
    });
  expect(await run("console.error('development only');")).toMatchObject({
    verified: ['warnAndReturn'],
    diagnostics: [],
  });
  expect((await run('return 1;')).diagnostics.map((d) => d.message).join()).toContain('Postcondition failed');
  expect((await run('return count;', '', '1')).diagnostics.map((d) => d.message).join()).toContain(
    'Postcondition failed',
  );
  expect((await run('', '', 'count', 'result === count')).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { count: 'NaN' },
  });
  expect((await run('return 1;', "import { __DEV__ } from './config.js';")).verified).toEqual([]);
});

test('an isolated compound guard checks both values of the build flag', async () => {
  const run = (guard: string, claim = '!result || requested', extra = '') =>
    check({
      'main.js': `${extra}
/** @param {boolean} requested
 * @ensures target: ${claim}
 */
export function active(requested) {
  if (${guard}) return true;
  return false;
}`,
    });
  expect(await run('__DEV__ && requested')).toMatchObject({ verified: ['active'], diagnostics: [] });
  expect(await run('requested && !(__DEV__)')).toMatchObject({ verified: ['active'], diagnostics: [] });
  expect(await run('!(__DEV__ || !requested)')).toMatchObject({ verified: ['active'], diagnostics: [] });
  for (const claim of ['!result', '!requested || result']) {
    expect((await run('__DEV__ && requested', claim)).diagnostics).toMatchObject([
      { line: 3, clause: 'target', message: 'Postcondition failed', counterexample: { requested: 'true' } },
    ]);
  }
  const hidden = await run('__DEV__ && requested', '!result || requested', "import { __DEV__ } from './config.js';");
  expect(hidden.verified).toEqual([]);
});

test('the rest of a build guard is evaluated only when reached', async () => {
  const run = (guard: string) =>
    check({
      'main.js': `/** @param {string|null} text
 * @ensures !result || text !== null
 */
export function hasText(text) {
  if (${guard}) return true;
  return false;
}`,
    });
  expect(await run('__DEV__ && text !== null && text.length > 0')).toMatchObject({
    verified: ['hasText'],
    diagnostics: [],
  });
  const wrong = await run('__DEV__ || (text !== null && text.length > 0)');
  expect(wrong.diagnostics).toMatchObject([
    { line: 2, message: 'Postcondition failed', counterexample: { text: 'null' } },
  ]);
  const unsupported = await run('Boolean(__DEV__) && text !== null');
  expect(unsupported.diagnostics[0]?.message).toContain('if (__DEV__)');
});
