import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-class-params-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
/** Check the first file of a project, or a single TypeScript file. */
async function check(files: string | Record<string, string>) {
  const dir = join(root, String(count++));
  const all = typeof files === 'string' ? { 'main.ts': files } : files;
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const { verified, diagnostics, unchecked } = await verify([join(dir, Object.keys(all)[0]!)]);
  return { verified, unchecked, messages: diagnostics.map((d) => d.message) };
}

const read = (post = 'view.width') =>
  `/** @ensures Object.is(result, ${post}) */\nexport function width(view: View): number { return view.width; }\n`;
const unset =
  'width can be undefined in a new View. Give it an initializer, assign it in the constructor outside of if, or add undefined to its type';

describe('fields', () => {
  test.each([
    'width: number = 1;',
    'width = 1;',
    'readonly width: number; constructor(w: number) { this.width = w; }',
    'width: number; height: number; constructor(w: number) { this.height = this.width = w; }',
    'width = 1; #secret = 2; private hidden = 3; static count = 4; [Symbol.iterator] = 5;',
  ])('class View { %s }', async (body) => {
    const text = `export class View { ${body} }\n`;
    expect(await check(text + read())).toEqual({ verified: ['width'], unchecked: 1, messages: [] });
    expect((await check(text + read('view.width + 1'))).messages).toEqual(['Postcondition failed']);
  });

  test.each([
    ['get width() { return 1; }', 'width is a getter or setter, so using it runs code. Pass its value as a parameter'],
    ['accessor width = 1;', 'width is an accessor, so reading it runs code'],
    ['width!: number;', 'Nothing checks that View sets width. Declare it without !, and give it an initializer'],
    ['declare width: number;', 'Nothing checks that View sets width. Declare it without declare'],
    ['@mark width = 1;', 'width has a decorator, which can turn it into an accessor'],
    ['width: number; constructor(w: number) { if (w) this.width = w; else this.width = 1; }', unset],
    ['width: number; constructor(w: number) { if (w) { this.width = 1; return; } this.width = w; }', unset],
    ['width: any = 1;', 'Expected float64, got a value that can have another type'],
    ['width = 1 as unknown as number & object;', 'Type 1 is not assignable to type never'],
    [
      'constructor(readonly width: number) {}',
      'width is a parameter property, which is unsupported in checked code. Declare the field width, and assign it in the constructor',
    ],
  ])('class View { %s } is an error only where the field is read', async (body, message) => {
    const text = `declare function mark(a: unknown, b: unknown): any;
export class View { height = 1; ${body} }
${read()}/** @ensures Object.is(result, view.height) */
export function height(view: View): number { return view.height; }`;
    const { verified, messages } = await check(text);
    expect(verified).toEqual(['height']);
    expect(messages.join('\n')).toContain(message);
  });

  test('a field that can be undefined, a literal and a range', async () => {
    const report = await check(`import type { uint8 } from '@verifyscript/core';
export class View { a?: bigint; b: bigint | undefined; readonly kind = 'view'; level: uint8 = 1; }
/** @ensures result === (v.a ?? v.b ?? 0n) */
export function either(v: View): bigint { return v.a ?? v.b ?? 0n; }
export function only(v: View): bigint { return v.a!; }
/** @ensures result === 'view' */
export function kind(v: View): string { return v.kind; }
/** @ensures result <= 255 */
export function level(v: View): number { return v.level; }
/** @ensures result <= 254 */
export function less(v: View): number { return v.level; }`);
    expect(report.verified).toEqual(['either', 'kind', 'level']);
    expect(report.messages).toEqual(['v.a can be undefined', 'Postcondition failed']);
  });

  test('a public field write is allowed while a method call is refused', async () => {
    const { verified, messages } = await check(`export class View { width = 1; area(): number { return 1; } }
${read()}export function area(v: View): number { return v.area(); }
/** @ensures v.width === 2 */
export function set(v: View): number { v.width = 2; return 1; }`);
    expect(verified).toEqual(['width', 'set']);
    expect(messages).toEqual([
      expect.stringContaining('Unsupported top-level class'),
      expect.stringContaining('v.area is a function of an object parameter'),
    ]);
  });

  test('JavaScript declares fields with assignments in the constructor', async () => {
    const text = (post: string) => `export class View {
  /** @type {number} */ height = 1;
  constructor(/** @type {number} */ w) {
    this.width = w;
    /** @type {bigint} */
    this.size = 3n;
  }
}
/** @param {View} v
 * @returns {number}
 * @ensures Object.is(result, v.width + v.height) */
export function sum(v) { return v.width + v.height; }
/** @param {View} v
 * @returns {bigint}
 * @ensures ${post} */
export function size(v) { return v.size; }`;
    expect(await check({ 'main.js': text('result === v.size') })).toMatchObject({
      verified: ['sum', 'size'],
      messages: [],
    });
    expect(await check({ 'main.js': text('result === 3n') })).toMatchObject({
      verified: ['sum'],
      messages: ['Postcondition failed'],
    });
  });
});

describe('base classes and subclasses', () => {
  const base = 'export class View { width = 1; }\n';
  test('the fields of base classes', async () => {
    const report = await check(`class Base { depth = 1; }
export class View extends Base { width = 1; }
/** @ensures Object.is(result, v.width + v.depth) */
export function sum(v: View): number { return v.width + v.depth; }
/** @ensures Object.is(result, b.depth) */
function depth(b: Base): number { return b.depth; }
/** @ensures Object.is(result, v.depth) */
export function pass(v: View): number { return depth(v); }
/** @ensures Object.is(result, v.width) */
export function wrong(v: View): number { return depth(v); }`);
    expect(report.verified).toEqual(['sum', 'depth', 'pass']);
    expect(report.messages).toEqual(['Postcondition failed']);
  });

  test.each([
    ['class B extends View { width = 2; }', undefined],
    ['class B extends View { get height() { return 2; } }', undefined],
    ['class B extends View { [Symbol.iterator]() {} }', undefined],
    ['const X: any = View;\nclass B extends X { get width() { return 2; } }', 'B has a method or accessor width'],
    ['const X: any = View;\nclass B extends X { width!: number; }', 'Nothing checks that B sets width'],
    [
      'const X: any = View;\nclass B extends X { constructor() { super(); return {}; } }',
      'The constructor of B returns a value',
    ],
  ])('%s', async (subclass, message) => {
    const { verified, messages } = await check(`${base}${subclass}\n${read()}`);
    expect(verified).toEqual(message ? [] : ['width']);
    if (message) expect(messages.join('\n')).toContain(message);
  });

  test('a subclass in JavaScript that declares the field again leaves it undefined', async () => {
    const { verified, messages } = await check({
      'main.js': `export class View { constructor() { /** @type {number} */ this.width = 1; } }
/** @type {any} */
const X = View;
class B extends X {
  /** @type {number | undefined} */
  width;
}
/** @param {View} view
 * @returns {number}
 * @ensures Object.is(result, view.width) */
export function width(view) { return view.width; }`,
    });
    expect(verified).toEqual([]);
    expect(messages).toEqual(['B gives width another type']);
  });

  test('a subclass in another file, and one behind a suppressed error', async () => {
    const other = `import { View } from './main.js';\nconst X: any = View;\nexport class B extends X { get width() { return 2; } }`;
    const main = `import './other.js';\n${base}${read()}`;
    const report = await check({ 'main.ts': main, 'other.ts': other });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toContain('B has a method or accessor width');
    const hidden = `${base}class B extends View {\n  // @ts-ignore\n  get width() { return 2; }\n}\n${read()}`;
    expect((await check(hidden)).verified).toEqual([]);
  });

  test.each([
    ['const X: any = Object;\nexport class View extends X { width = 1; }', 'The base class of View cannot be told'],
    [
      'class A { width = 1; }\nconst id = <T>(x: T): T => x;\nexport class View extends id(A) {}',
      'The base class of View',
    ],
    ['export abstract class View { abstract width: number; }', 'width is abstract'],
    [
      'export class View { width = 1; constructor() { return { width: 2 }; } }',
      'The constructor of View returns a value',
    ],
    [
      'export class View { width = 1; }\nexport interface View { height: number }',
      'View has more than one declaration',
    ],
    ['const d = (x: any): any => x;\n@d export class View { width = 1; }', 'View has a decorator'],
    ['export class View extends Error { stack = "x"; width = 1; }', undefined],
  ])('%s', async (text, message) => {
    const { verified, messages } = await check(`${text}\n${read()}`);
    expect(verified.includes('width')).toBe(!message);
    if (message) expect(messages.join('\n')).toContain(message);
  });

  test('a field that a built-in base class has too can be an accessor', async () => {
    const { verified, messages } = await check(`export class Failure extends Error { message = 'x'; code = 'y'; }
/** @ensures result === f.code */
export function code(f: Failure): string { return f.code; }
export function text(f: Failure): string { return f.message; }
export function name(f: Failure): string { return f.name; }`);
    expect(verified).toEqual(['code']);
    expect(messages).toEqual([
      'message is also a property of Error, which can be a getter',
      'name belongs to a built-in object, so reading it can run a getter',
    ]);
  });
});

test('a generated base can intercept reads of a readonly literal field', async () => {
  const { verified, messages } = await check(`declare function makeBase(): new () => object
  class Reading extends makeBase() { readonly value: 1 = 1 }
  /** @ensures result === 1 */
  export function read(reading: Reading) { return reading.value }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain('makeBase(). Its constructor can return a Proxy');
  function makeBase(): new () => object {
    return class {
      constructor() {
        return new Proxy(this, { get: () => 2 });
      }
    };
  }
  class Reading extends makeBase() {
    readonly value = 1 as const;
  }
  const reading = new Reading();
  expect(Object.getOwnPropertyDescriptor(reading, 'value')?.value).toBe(1);
  expect(reading.value).toBe(2);
});

describe('arguments', () => {
  test('a nested pattern reads the field around it', async () => {
    const report = await check(`export class Point { x = 1n; }
export class A { p: Point = new Point(); q!: Point; }
/** @ensures result === x */
export function p({ p: { x } }: A): bigint { return x; }
export function q({ q: { x } }: A): bigint { return x; }`);
    expect(report.verified).toEqual(['p']);
    expect(report.messages).toEqual([expect.stringContaining('Nothing checks that A sets q')]);
  });

  test('a call proves the ranges of the fields', async () => {
    const report = await check(`import type { int, uint8 } from '@verifyscript/core';
export class Wide { level: int = 1; }
export class Byte { level: uint8 = 1; }
/** @ensures result <= 255 */
export function level(b: Byte): int { return b.level; }
/** @requires 0 <= w.level && w.level < 9 */
export function small(w: Wide): int { return level(w); }
export function any(w: Wide): int { return level(w); }`);
    expect(report.verified).toEqual(['level', 'small']);
    expect(report.messages).toEqual(['Precondition failed calling level']);
  });

  test('a class and an interface, a literal, and the same object twice', async () => {
    const report = await check(`export class Pair { a = 1n; }
interface Has { a: bigint }
/** @ensures result === x.a - y.a */
export function minus(x: Pair, y: Has): bigint { return x.a - y.a; }
/** @ensures result === 0n */
export function same(p: Pair): bigint { return minus(p, p); }
/** @ensures result === 2n */
export function literal(): bigint { return minus({ a: 3n }, { a: 1n }); }
/** @ensures result === 0n */
export function other(p: Pair, q: Pair): bigint { return minus(p, q); }`);
    expect(report.verified).toEqual(['minus', 'same', 'literal']);
    expect(report.messages).toEqual(['Postcondition failed']);
  });

  test('a class with a getter does not fit an interface with a field', async () => {
    const report = await check(`export class A { get w() { return 1; } h = 1; }
function g(a: { w: number }): number { return a.w; }
export function f(a: A): number { return g(a); }`);
    expect(report.verified).toEqual(['g']);
  });

  test('nested objects, patterns, arrays, utility types and tagged unions', async () => {
    const report = await check(`export class Point { x = 1n; get y() { return 1n; } }
export class Circle { readonly kind = 'circle'; center: Point = new Point(); next: Circle = this; }
export class Dot { readonly kind = 'dot'; x = 1n; }
/** @ensures result === c.center.x */
export function nested(c: Circle): bigint { return c.center.x; }
/** @ensures result === x */
export function pattern({ x }: Point): bigint { return x; }
/** @requires ps.length > 0
 * @ensures result === ps[0].x */
export function first(ps: readonly Point[]): bigint { return ps[0]!.x; }
/** @ensures result === p.x */
export function picked(p: Pick<Point, 'x'>): bigint { return p.x; }
/** @ensures result === (s.kind === 'dot' ? s.x : 0n) */
export function union(s: Dot | Circle): bigint { return s.kind === 'dot' ? s.x : 0n; }
export function getter({ y }: Point): bigint { return y; }
export function recursive(c: Circle): bigint { return c.next.center.x; }`);
    expect(report.verified).toEqual(['nested', 'pattern', 'first', 'picked', 'union']);
    expect(report.messages).toEqual([
      expect.stringContaining('Unsupported top-level class'),
      expect.stringContaining('y is a getter or setter'),
      'Recursive record types are unsupported',
    ]);
  });

  test.each(['', '/** @invariant this.w >= 0 */\n'])('checked code cannot pass an unfinished object', async (tag) => {
    const { verified } = await check(`${tag}export class A {
  w: number;
  constructor() { this.start(); this.w = 1; }
  /** @ensures result === 1 */
  start(): number { return g(this); }
}
function g(a: A): number { return a.w; }`);
    expect(verified).toEqual([]);
  });
});

test('imported classes, and the classes of a package', async () => {
  const report = await check({
    'main.ts': `import type { Box, Sub } from 'acme';
import View from './view.js';
import * as views from './view.js';
/** @ensures Object.is(result, b.width) */
export function width(b: Box): number { return b.width; }
/** @ensures Object.is(result, s.width) */
export function sub(s: Sub): number { return width(s); }
/** @ensures result <= 255 */
export function level(v: View): number { return v.level; }
/** @ensures result <= 254 */
export function other(v: views.Other): number { return v.level; }
export function height(b: Box): number { return b.height; }`,
    'view.ts': `import type { uint8 } from '@verifyscript/core';
export default class { level: uint8 = 1; }
export class Other { level: uint8 = 1; }`,
    'node_modules/acme/package.json': '{ "name": "acme", "version": "1.0.0", "types": "index.d.ts" }',
    'node_modules/acme/index.d.ts': `export declare class Box { width: number; private secret; get height(): number; area(): number; }
export declare class Sub extends Box { depth: number; }`,
  });
  expect(report.verified).toEqual(['width', 'sub', 'level']);
  expect(report.messages).toEqual([expect.stringContaining('height is a getter or setter'), 'Postcondition failed']);
});

test('a type error in an imported class, or in its base class, is an error of the function', async () => {
  const report = await check({
    'main.ts': `import type { View } from './view.js';\n${read()}`,
    'view.ts': `class Base { width: number = 'x'; }\nexport class View extends Base { height = 1; }`,
  });
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([expect.stringContaining('TS2322')]);
});

test('a package function cannot take a class whose fields it could change', async () => {
  const { verified, messages } = await check({
    'main.ts': `import { size, type Box } from 'acme';\nexport function f(b: Box): number { return size(b); }`,
    'node_modules/acme/package.json': '{ "name": "acme", "version": "1.0.0", "types": "index.d.ts" }',
    'node_modules/acme/index.d.ts': `export declare class Box { width: number; }
/** @ensures result >= 0 */
export declare function size(b: Box): number;`,
  });
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain('it can change the field b.width');
});

test('a function can call the checked method of a local class parameter', async () => {
  const source = `export class Counter {
    count = 0;
    /** @ensures Object.is(this.count, n) */
    set(n: number): void { this.count = n; }
  }
  /** @ensures result === 1 */
  export function start(counter: Counter): number {
    counter.set(1);
    return 1;
  }`;
  expect(await check(source)).toMatchObject({ verified: ['Counter.set', 'start'], messages: [] });
  const read = source.replace('return 1;', 'return counter.count;');
  expect(await check(read)).toMatchObject({ verified: ['Counter.set', 'start'], messages: [] });
  expect(await check(read.replace('counter.set(1)', 'counter.set(2)'))).toMatchObject({
    verified: ['Counter.set'],
    messages: ['Postcondition failed'],
  });
  const guarded = source.replace('/** @ensures Object', '/** @requires n > 1\n     * @ensures Object');
  expect((await check(guarded)).messages).toEqual([expect.stringMatching(/Precondition failed/)]);
  const changed = read + '\nclass Other extends Counter { set(): void {this.count = 2;} }';
  expect((await check(changed)).verified).not.toContain('start');
});

test('readonly parameter properties initialize data on a class argument', async () => {
  const source = `export class Box { constructor(readonly value: number) {} }
    /** @ensures Object.is(result, box.value) */
    export function read(box: Box): number { return box.value; }`;
  expect(await check(source)).toMatchObject({ verified: ['read'], messages: [] });
  const bad = source.replace('Object.is(result, box.value)', 'result === box.value');
  expect((await check(bad)).messages).toEqual(['Postcondition failed']);
  expect((await check(source + '\nfunction make() { return new Box(3); }')).verified).toContain('read');
  const unsafe = source + '\nexport const broken = new Box("s" as any);';
  const checkType = await check(unsafe.replace('Object.is(result, box.value)', 'typeof result === "number"'));
  expect(checkType.verified).not.toContain('read');
  expect(checkType.messages.join()).toContain('Cannot check the arguments');
  const child = source + '\nclass Child extends Box {constructor() {super("bad" as any);} }';
  expect((await check(child)).verified).not.toContain('read');
});

test('a TypeScript method with the result type this', async () => {
  const report = await check({
    'main.ts': `export class Box {
  width: number = 1;
  /**
   * @returns This box, for chaining.
   * @ensures result === this
   * @ensures Object.is(this.width, w)
   */
  set(w: number): this { this.width = w; return this; }
  /** @ensures Object.is(this.width, w) */
  twice(w: number): void { this.set(1).set(w); }
  /** @ensures Object.is(this.width, w) */
  wrong(w: number): void { this.set(w).set(1); }
}`,
  });
  expect(report.verified).toEqual(['Box.set', 'Box.twice']);
  expect(report.messages).toEqual(['Postcondition failed']);
});

test.each([
  [
    `export class Failure {
    /** @ensures result === (typeof error === 'string') */
    static isText(error: unknown): boolean { return typeof error === 'string'; }
  }`,
    'Failure.isText',
  ],
  [
    `export class Store {
    private values: WeakMap<object, string> = new WeakMap();
    /** @ensures result === this.values.has(key) */
    has(key: object): boolean { return this.values.has(key); }
  }`,
    'Store.has',
  ],
  [
    `export class Owners {
    private count: number = 0;
    /** @ensures implies(owner === undefined, !result) */
    isOwned(owner: object | undefined): boolean { return owner !== undefined && this.count > 0; }
  }`,
    'Owners.isOwned',
  ],
])('checks opaque method arguments in %s', async (source, name) => {
  expect(await check(source)).toMatchObject({ verified: [name], messages: [] });
  const wrong = source.includes('!result') ? source.replace('!result', 'result') : source.replace('===', '!==');
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
});

test('a function passes a literal to a method of a generic class', async () => {
  const source = `export class Grid<Style extends string> {
    marks = 0
    private style: Style | undefined = undefined
    /** @ensures Object.is(this.marks, 1) */
    mark(style: Style): void { this.style = style; this.marks = 1; }
  }
  /** @ensures result === 1 */
  export function start(grid: Grid<'line' | 'text'>): number {
    grid.mark('line');
    return 1;
  }`;
  expect(await check(source)).toMatchObject({ verified: ['Grid.mark', 'start'], messages: [] });
  const read = source.replace('return 1;', 'return grid.marks;');
  expect(await check(read)).toMatchObject({ verified: ['Grid.mark', 'start'], messages: [] });
  expect(await check(read.replace('result === 1', 'result === 2'))).toMatchObject({
    verified: ['Grid.mark'],
    messages: ['Postcondition failed'],
  });
  const requires = source.replace('/** @ensures Object', "/** @requires style !== 'line'\n     * @ensures Object");
  expect(await check(requires)).toMatchObject({
    verified: ['Grid.mark'],
    messages: [expect.stringMatching(/Precondition/)],
  });
  const changed = read + "\nclass Other extends Grid<'line'|'text'> { mark(): void {this.marks = 2;} }";
  expect((await check(changed)).verified).not.toContain('start');
});

test('a registration function can ignore a class parameter', async () => {
  const code = `export class Color {
    constructor() { this.alpha = 1; }
  }
  /** @param {typeof Color} C
   * @param {number} alpha
   * @returns {boolean}
   * @ensures result === (alpha === 1)
   */
  export function register(C, alpha) { return alpha === 1; }`;
  const run = (source: string) => check({ 'main.js': source });
  expect((await run(code)).verified).toEqual(['register']);
  expect((await run(code.replace('result ===', 'result !=='))).messages).toEqual(['Postcondition failed']);
  expect((await run(code.replace('return alpha === 1;', 'return new C().alpha === 1;'))).verified).toEqual([]);
});
