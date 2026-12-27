// A class method in a TypeScript file that uses a class of another file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-imported-classes-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(files: Record<string, string>, project = false) {
  const dir = join(root, 'p' + count++);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text + '\n');
  }
  const loaded = project ? loadProject([], { project: dir }) : undefined;
  const options = loaded && { compilerOptions: loaded.compilerOptions, otherFiles: loaded.skipped };
  const { verified, diagnostics } = await verify(loaded?.files ?? [join(dir, 'a.ts')], options);
  return { verified, messages: diagnostics.map((d) => d.message), places: diagnostics.map((d) => [d.file, d.line]) };
}

const point = "import { Point } from './point.js';";
/** `more` is the code after the class. */
const user = (imports: string, post: string, signature: string, body: string, more = '') => `${imports}
export class A {
  /** @ensures ${post} */
  m(${signature} { ${body} }
}
${more}`;
const reads = (imports: string, more = '') =>
  user(imports, 'Object.is(result, p.x)', 'p: Point): number', 'return p.x;', more);
// The program returns false if `x` is a getter that counts.
const twice = (imports: string, more = '') =>
  user(imports, 'result === true', 'p: Point): boolean', 'return Object.is(p.x, p.x);', more);
const calls = (imports: string, more = '') =>
  user(imports, 'Object.is(result, p.x)', 'p: Point): number', 'return p.len();', more);

const plain = 'export class Point { x: number = 0; y: number = 0; }';
const methods = `export class Point {
  x: number = 0;
  set(v: number): void { this.x = v; }
  len(): number { return this.x; }
}`;
const counting = 'let n = 0;\nexport class Bad { y: number = 0; get x(): number { return n++; } }';

test.each<[string, Record<string, string>]>([
  ['a field', { 'a.ts': reads(point), 'point.ts': plain }],
  ['import type', { 'a.ts': reads("import type { Point } from './point.js';"), 'point.ts': plain }],
  [
    'another name',
    { 'a.ts': reads("import { Vec as Point } from './point.js';"), 'point.ts': plain.replace('Point', 'Vec') },
  ],
  [
    'a default export',
    { 'a.ts': reads("import Point from './point.js';"), 'point.ts': plain.replace('export', 'export default') },
  ],
  [
    'a list of exports',
    {
      'a.ts': reads("import { Q as Point } from './point.js';"),
      'point.ts': plain.replace('export ', '') + '\nexport { Point as Q };',
    },
  ],
  [
    'a re-export',
    {
      'a.ts': reads("import { Point } from './index.js';"),
      'index.ts': "export * from './point.js';",
      'point.ts': plain,
    },
  ],
  ['another folder', { 'a.ts': reads("import { Point } from './lib/point.js';"), 'lib/point.ts': plain }],
  [
    'files that import each other',
    {
      'a.ts': reads(point),
      'point.ts': "import { A } from './a.js';\nexport class Point { x: number = 0; a: A | null = null; }",
    },
  ],
  [
    'a class of a third file',
    {
      'a.ts': user(point, 'Object.is(result, p.q.z)', 'p: Point): number', 'return p.q.z;'),
      'point.ts': "import { Q } from './q.js';\nexport class Point { q: Q = new Q(); }",
      'q.ts': 'export class Q { z: number = 0; }',
    },
  ],
  [
    'a JavaScript file',
    {
      'a.ts': reads("import Point from './point.js';"),
      'point.js': 'export default class Point { constructor() { /** @type {number} */ this.x = 0; } }',
    },
  ],
  [
    'a default export after the class in a JavaScript file',
    {
      'a.ts': reads("import Point from './point.js';"),
      'point.js': 'class Point { constructor() { /** @type {number} */ this.x = 0; } }\nexport default Point;',
    },
  ],
  [
    'a class with the name of the checked class',
    {
      'a.ts': user("import { A as B } from './point.js';", 'Object.is(result, b.x)', 'b: B): number', 'return b.x;'),
      'point.ts': plain.replace('Point', 'A'),
    },
  ],
  [
    'a constructor',
    {
      'a.ts': user(point, 'Object.is(result, 3)', '): number', 'const p = new Point(3); return p.x;'),
      'point.ts': 'export class Point { x: number; constructor(v: number) { this.x = v; } }',
    },
  ],
])('uses an imported class: %s', async (_, files) => {
  expect(await check(files)).toMatchObject({ verified: ['A.m'], messages: [] });
});

test('runs the methods of an imported class', async () => {
  const set = (value: number) => ({
    'a.ts': user(point, 'Object.is(p.x, 5)', 'p: Point): void', `p.set(${value});`),
    'point.ts': methods,
  });
  expect((await check(set(5))).verified).toEqual(['A.m']);
  const wrong = await check(set(6));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Postcondition failed');
  expect((await check({ 'a.ts': calls(point), 'point.ts': methods })).verified).toEqual(['A.m']);
});

test('reports a problem of an imported class in its TypeScript file', async () => {
  const { verified, messages, places } = await check({
    'a.ts': calls(point),
    'point.ts': 'const K = 2;\nexport class Point {\n  x: number = 0;\n  len(): number { return K; }\n}',
  });
  expect(verified).toEqual([]);
  expect(places[messages.indexOf("Unknown or unsupported variable 'K'")]).toEqual([
    expect.stringMatching(/[\\/]a\.ts$|[\\/]point\.ts$/),
    expect.any(Number),
  ]);
  expect(places.flat().join()).not.toContain('.ts.js');
});

const patch = 'Point.prototype.len = function (): number { return 7; };';
const getter = /^Getter (?:Bad|Point)\.x is not a single return/;
test.each<[string, Record<string, string>, RegExp]>([
  [
    'another name for a class with a getter',
    { 'a.ts': twice("import { Bad as Point } from './point.js';"), 'point.ts': `${counting}\n${plain}` },
    getter,
  ],
  [
    'a default export with another name',
    { 'a.ts': twice("import Point from './point.js';"), 'point.ts': `${counting}\n${plain}\nexport default Bad;` },
    getter,
  ],
  [
    'exports that swap names',
    {
      'a.ts': twice(point),
      'point.ts': `${counting}\n${plain}`.replaceAll('export ', '') + '\nexport { Bad as Point, Point as Bad };',
    },
    getter,
  ],
  [
    'two classes with one name',
    {
      'a.ts': user(
        `${point}\nimport { Q } from './q2.js';`,
        'result === true',
        'p: Point, r: Q): boolean',
        'return Object.is(p.q.x, p.q.x);',
      ),
      'point.ts': "import { Q } from './q.js';\nexport class Point { q: Q = new Q(); }",
      'q.ts': counting.replace('Bad', 'Q'),
      'q2.ts': 'export class Q { x: number = 0; }',
    },
    /^Getter Q\.x is not a single return/,
  ],
  [
    'a getter of a base class',
    {
      'a.ts': twice(point),
      'point.ts': "import { Bad } from './bad.js';\nexport class Point extends Bad { z: number = 0; }",
      'bad.ts': counting,
    },
    /^Getter Point\.x is not a single return/,
  ],
  [
    'a member that an interface adds',
    {
      'a.ts': twice(point),
      'point.ts': `let n = 0;
export interface Point { x: number }
export class Point { y: number = 0; }
Object.defineProperty(Point.prototype, 'x', { get() { return n++; } });`,
    },
    /^Cannot resolve Point, so x may be an accessor$/,
  ],
  [
    'a method that this file replaces',
    { 'a.ts': calls(point, patch), 'point.ts': methods },
    /^Point\.len may be replaced/,
  ],
  [
    'a method of a class with another name here that this file replaces',
    {
      'a.ts': calls("import { Vec as Point } from './point.js';", patch),
      'point.ts': methods.replace('Point', 'Vec'),
    },
    /^Vec\.len may be replaced/,
  ],
  [
    'a field that this file redefines',
    {
      'a.ts': twice(
        point,
        "let n = 0;\nObject.defineProperty(Point.prototype, 'x', { get() { return n++; }, set() {} });",
      ),
      'point.ts': 'export class Point { declare x: number; }',
    },
    /^Point\.x may be redefined as an accessor/,
  ],
  [
    'a method that its file replaces',
    { 'a.ts': calls(point), 'point.ts': `${methods}\n${patch}` },
    /^Point\.len may be replaced/,
  ],
  [
    'a method that a third file replaces',
    { 'a.ts': calls(`${point}\nimport './c.js';`), 'point.ts': methods, 'c.ts': `${point}\n${patch}` },
    /^The method len may be replaced by code in c\.ts/,
  ],
  [
    'a subclass in this file whose methods this file replaces',
    {
      'a.ts': calls(point, 'class S extends Point {}\nObject.assign(S.prototype, { len: () => 7 });'),
      'point.ts': methods,
    },
    /^Point\.len may be replaced/,
  ],
  [
    'a subclass in the file of the class whose methods that file replaces',
    {
      'a.ts': calls(point),
      'point.ts': `${methods}\nclass S extends Point {}\nObject.assign(S.prototype, { len: () => 7 });`,
    },
    /^Point\.len may be replaced/,
  ],
  [
    'an override in this file',
    { 'a.ts': calls(point, 'export class Sub extends Point { len(): number { return 7; } }'), 'point.ts': methods },
    /^Point\.len is overridden in Sub/,
  ],
  [
    'an override in the file of the class',
    { 'a.ts': calls(point), 'point.ts': `${methods}\nexport class Sub extends Point { len(): number { return 7; } }` },
    /^Point\.len is overridden in Sub/,
  ],
  [
    'an override in a third file',
    {
      'a.ts': calls(`${point}\nimport './c.js';`),
      'point.ts': methods,
      'c.ts': `${point}\nexport class Sub extends Point { len(): number { return 7; } }`,
    },
    /^Point\.len is overridden in Sub, at c\.ts/,
  ],
  [
    'two names for one class',
    {
      'a.ts': user(
        `${point}\nimport { Q } from './index.js';`,
        'Object.is(q.x, old(q.x))',
        'p: Point, q: Q): void',
        'p.x = 5;',
      ),
      'index.ts': "export { Point as Q } from './point.js';",
      'point.ts': plain,
    },
    /^Postcondition failed/,
  ],
  [
    'a hidden type error',
    {
      'a.ts': calls(point),
      'point.ts': "export class Point {\n  x: number = 0;\n  // @ts-ignore\n  len(): number { return 'a'; }\n}",
    },
    /^TypeScript diagnostic suppressions are unsupported in code that A uses/,
  ],
])('does not verify a method that uses %s', async (_, files, message) => {
  const { verified, messages } = await check(files);
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringMatching(message));
});

test('names the line of the TypeScript file, and another file', async () => {
  const cls = (name: string, post = '') => `export class ${name} {
  f: number = 0;
  k: number | null = null;
  t(): void {}
  s(): void {
    if (this.k !== null) { this.t(); this.f = this.k; }
  }
  ${post}
}`;
  const read = '/** @ensures Object.is(result, this.f) */\n  m(): number { return this.f; }';
  const undone = 'this.k has the type number | null, and the code that line 6 runs can change it after a check';
  const own = await check({ 'a.ts': cls('A', read) });
  expect(own.messages).toEqual([
    expect.stringContaining(`Field f is given a value of another type in line 6: ${undone}`),
  ]);
  const other = await check({
    'a.ts': user("import { B } from './b.js';", 'Object.is(result, b.f)', 'b: B): number', 'return b.f;'),
    'b.ts': cls('B'),
  });
  expect(other.verified).toEqual([]);
  expect(other.messages).toContainEqual(
    expect.stringContaining(`Field f is given a value of another type in line 6 of b.ts: ${undone}`),
  );
});

test('shows a problem in a constructor that a called method of another file uses at its own place', async () => {
  const files = {
    'lib.ts': `// The problem is in line 2.
export class V { x: number; constructor(x: any = 1) { this.x = x; } }
export class L {
  n = 0;
  /** @ensures result === 1 */
  get(): number { return new V().x; }
}`,
    'a.ts': user("import { L } from './lib.js';", 'result === 1', 'l: L): number', 'return l.get();'),
  };
  const { verified, messages, places } = await check(files);
  expect(verified).toEqual([]);
  expect(new Set(messages)).toEqual(new Set(['Expected a parameter with a supported JSDoc type']));
  for (const [file, line] of places) expect([String(file).endsWith('lib.ts'), line]).toEqual([true, 2]);
});

// A write to a method counts for each object that can be one of the class, whatever name or type the code gives it.
const box = 'export class Box {\n  size: number = 0;\n  len(): number { return this.size; }\n}';
const reel =
  'export class Reel {\n  turns: number = 1;\n  len(): number { return this.turns; }\n}\nexport const EMPTY = new Reel();';
const usesBox = (more = '') =>
  user(
    `import { Box } from './box.js';\nimport './c.js';${more}`,
    'Object.is(result, b.size)',
    'b: Box): number',
    'return b.len();',
  );
const both = "import { Box } from './box.js';\nimport { Reel, EMPTY } from './reel.js';\n";
const boxFiles = (code: string, more: Record<string, string> = {}) => ({
  'a.ts': usesBox(),
  'box.ts': box,
  'reel.ts': reel,
  'c.ts': both + code,
  ...more,
});

test.each([
  ['an object', 'EMPTY.len = () => 7;'],
  ['a prototype', 'Reel.prototype.len = () => 7;'],
  ['a parameter', 'export function mute(r: Reel): void { r.len = () => 7; }'],
  [
    'a union of other types',
    'export function mute(r: Reel | null | string[]): void { if (r && "len" in r) r.len = () => 7; }',
  ],
  ['a type parameter', 'export function mute<T extends Reel>(r: T): void { r.len = () => 7; }'],
  ['Object.assign', 'Object.assign(EMPTY, { len: () => 7 });'],
  ['Object.defineProperty', "Object.defineProperty(EMPTY, 'len', { value: () => 7 });"],
  ['this in a subclass', 'export class Quiet extends Reel { constructor() { super(); this.len = () => 7; } }'],
])('a method of the same name that code replaces in another class: %s', async (_, code) => {
  expect((await check(boxFiles(code))).verified).toEqual(['A.m']);
});

test.each<[string, string, Record<string, string>?]>([
  ['an instance', 'export const b = new Box();\nb.len = () => 7;'],
  ['an alias of the class', 'const B = Box;\nB.prototype.len = () => 7;'],
  ['an alias of the instance type', 'type B = Box;\nexport function mute(b: B): void { b.len = () => 7; }'],
  ['a subclass', 'class Sub extends Box {}\nexport function mute(b: Sub): void { b.len = () => 7; }'],
  [
    'a base class',
    'export function mute(b: Base): void { b.len = () => 7; }',
    {
      'box.ts': `export class Base { len(): number { return 0; } }\n${box.replace('Box', 'Box extends Base')}`,
      'c.ts': "import { Base } from './box.js';\nexport function mute(b: Base): void { b.len = () => 7; }",
    },
  ],
  ['an interface', 'interface Sized { len(): number }\nexport function mute(b: Sized): void { b.len = () => 7; }'],
  ['a shape', 'export function mute(b: { size: number; len(): number }): void { b.len = () => 7; }'],
  ['a part of the class', "export function mute(b: Pick<Box, 'len'>): void { b.len = () => 7; }"],
  ['any', 'export function mute(b: any): void { b.len = () => 7; }'],
  ['a union', 'export function mute(b: Box | Reel): void { b.len = () => 7; }'],
  ['a type parameter', 'export function mute<T extends { len(): number }>(b: T): void { b.len = () => 7; }'],
  ['a cast at the write', 'export function mute(b: unknown): void { (b as Reel).len = () => 7; }'],
  [
    'a cast',
    'const mute = (r: Reel) => { r.len = () => 7; };\nexport const go = (b: Box) => mute(b as unknown as Reel);',
  ],
  [
    'a cast in two steps',
    'const mute = (r: Reel) => { r.len = () => 7; };\ninterface Sized { len(): number }\nexport const go = (s: Sized) => mute(s as Reel);\nexport const all = (b: Box) => go(b);',
  ],
  [
    'a type error',
    'const mute = (r: Reel) => { r.len = () => 7; };\n// @ts-expect-error\nexport const go = (b: Box) => mute(b);',
  ],
  ['Object.assign', 'export function mute(b: Box): void { Object.assign(b, { len: () => 7 }); }'],
  [
    'Object.assign on an interface',
    'interface Sized { len(): number }\nexport const mute = (b: Sized) => Object.assign(b, { len: () => 7 });',
  ],
  ['Object.assign with the prototype', 'Object.assign(Box.prototype, { len: () => 7 });'],
  ['Object.defineProperty', "export const mute = (b: object) => Object.defineProperty(b, 'len', { value: () => 7 });"],
  ['a key in brackets', "export function mute(b: Box): void { b['len'] = () => 7; }"],
  [
    'this in a mixin',
    'const mixin = { mute(this: any) { this.len = () => 7; } };\nObject.assign(Box.prototype, mixin);',
  ],
  [
    'this in a mixin with its own type',
    'const mixin = { len: () => 1, mute() { this.len = () => 7; } };\nexport const add = (b: Box) => Object.assign(b, { mute: mixin.mute });',
  ],
  [
    'a constant for this in a mixin',
    'const mixin = { len: () => 1, mute() { const self = this; self.len = () => 7; } };\nexport const add = (b: Box) => Object.assign(b, { mute: mixin.mute });',
  ],
  [
    'this in a mixin with a declared type',
    'const mixin: { len(): number; mute(): void } = { len: () => 1, mute() { this.len = () => 7; } };\nexport const add = (b: Box) => Object.assign(b, { mute: mixin.mute });',
  ],
  [
    'an impossible value',
    'export function mute(r: Reel): void {\n  if (r instanceof Reel) return;\n  // @ts-expect-error\n  r.len = () => 7;\n}',
  ],
  ['this in a function', 'export function mute(this: { len(): number }): void { this.len = () => 7; }'],
  [
    'a class that extends a parameter',
    'type Made = new (...args: any[]) => { len(): number };\nexport const Muted = <T extends Made>(Base: T) => class extends Base { mute(): void { this.len = () => 7; } };',
  ],
  ['a pattern', 'export function mute(b: Box): void { [b.len] = [() => 7]; }'],
  ['a prototype that a value leads to', 'Object.getPrototypeOf(new Box()).len = () => 7;'],
  [
    'a file behind another one',
    '',
    { 'c.ts': "import './d.js';", 'd.ts': "import { Box } from './box.js';\nBox.prototype.len = () => 7;" },
  ],
  [
    'an import before the class',
    '',
    {
      'a.ts': usesBox().replace(/^(.*)\n(.*)$/m, '$2\n$1'),
      'c.ts': 'export function mute(b: { len(): number }): void { b.len = () => 7; }',
    },
  ],
])('a method that code can replace: %s', async (_, code, more) => {
  const { verified, messages } = await check(boxFiles(code, more));
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringContaining('may be replaced'));
});

test('another file gives an object of the class the type of the changed one', async () => {
  const write = 'export const mute = (r: Reel) => { r.len = () => 7; };';
  const config = '{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext", "types": [] } }';
  const run = (more: Record<string, string>) => check({ ...boxFiles(write, more), 'tsconfig.json': config }, true);
  const passes = (b: string) =>
    `import { Box } from './box.js';\nimport { mute } from './c.js';\nimport { Reel } from './reel.js';\nmute(${b});`;
  expect((await run({ 'd.ts': passes('new Reel()') })).verified).toEqual(['A.m']);
  const { verified, messages } = await run({ 'd.ts': passes('new Box() as unknown as Reel') });
  expect(verified).toEqual([]);
  expect(messages).toContain('The method len may be replaced by code in c.ts');
  // TypeScript accepts a class of the same shape without a cast.
  const twins = { 'box.ts': box.replaceAll('size', 'turns'), 'a.ts': usesBox().replace('b.size', 'b.turns') };
  expect((await run({ ...twins, 'd.ts': passes('new Reel()') })).verified).toEqual(['A.m']);
  expect((await run({ ...twins, 'd.ts': passes('new Box()') })).verified).toEqual([]);
});
