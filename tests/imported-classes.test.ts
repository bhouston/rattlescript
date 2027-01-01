// A class method in a TypeScript file that uses a class of another file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-imported-classes-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(files: Record<string, string>) {
  const dir = join(root, 'p' + count++);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text + '\n');
  }
  const { verified, diagnostics } = await verify([join(dir, 'a.ts')]);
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
    'point.ts': 'const K = Date.now();\nexport class Point {\n  x: number = 0;\n  len(): number { return K; }\n}',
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

test('a write to a dictionary in another module only affects methods that rely on the written name', async () => {
  const track = `export class Track {
    private labels: Record<string, number> = { start: 0, end: 0 };
    setEnd(offset: number): void { this.labels['end'] = offset; }
  }`;
  const clip = `import { Track } from './track.js';
  export class Clip {
    private playing = false;
    /** @ensures result === this.playing */
    isPlaying(): boolean { return this.playing; }
    end(): void { this.playing = false; }
  }
  export function setEnd(track: Track, offset: number): void { track.setEnd(offset); }`;
  const run = (source: string) => check({ 'a.ts': source, 'track.ts': track });
  expect((await run(clip)).verified).toContain('Clip.isPlaying');
  expect((await run(clip.replace('===', '!=='))).messages).toContainEqual(
    expect.stringMatching(/Postcondition failed/),
  );
  expect((await run(clip.replace('return this.playing', 'this.end(); return this.playing'))).messages).toContainEqual(
    expect.stringMatching(/end may be replaced/),
  );
});
