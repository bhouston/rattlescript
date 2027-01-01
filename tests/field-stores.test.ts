import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';
import ts from 'typescript';
import { checkStoreSpace } from '../packages/core/src/outside-stores.js';
import { wrongStores } from '../packages/core/src/wrong-stores.js';

// A method without a contract can store a value of another type than the declared one. Every proof about the field
// relies on that type, so the methods that read the field are rejected.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-field-stores-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, others: Record<string, string> = {}) {
  const folder = join(dir, String(++index));
  for (const [name, text] of Object.entries({ ...others, 'main.js': code })) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const { verified, diagnostics } = await verify([join(folder, 'main.js')], { isolated: true });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('clearing a dictionary observes none of the old entries', async () => {
  const source = `class Geometry {
   /** @returns {number[]} */
   getCoordinates() { return undefined; }
 }
 class Base {}
 export class Renderer extends Base {
   constructor() {
     super();
     /** @type {Object<string,{coordinates:number[]}>} */
     this.cache = {};
     /** @type {number} */
     this.count = 0;
   }
   /** @param {Geometry} shape */
   add(shape) { this.cache['id'] = { coordinates: shape.getCoordinates() }; this.count++; }
   /** @private
    * @ensures this.count === 0 */
   clear() { this.cache = {}; this.count = 0; }
 }`;
  const result = await check(source);
  expect(result.verified, JSON.stringify(result.messages)).toContain('Renderer.clear');
  expect((await check(source.replace('count === 0', 'count === 1'))).messages[0]).toContain('ostcondition');
  for (const bad of [
    source.replace('count === 0', 'count === 0 && old(this.cache) === this.cache'),
    source.replace('clear() {', 'clear() { const item = this.cache;'),
    source.replace('class Base {}', '/** @invariant this.count >= 0 */ class Base {}'),
  ])
    expect((await check(bad)).verified).not.toContain('Renderer.clear');
});

/** What a reader of the field `f` returns and guarantees, for each type of the field. */
const readers = {
  boolean: ['false', 'this.f', 'result === true || result === false'],
  number: ['0', 'this.f * 1', 'Object.is(result, this.f) || Number.isNaN(this.f)'],
  int: ['0', 'Number.isInteger(this.f)', 'result'],
  string: ["'a'", 'this.f', 'result === this.f'],
  "'on'|'off'": ["'on'", "this.f === 'on' || this.f === 'off'", 'result'],
  Point: ['new Point()', 'this.f !== null', 'result'],
  Object: ['{}', 'this.f === this.f', 'result'],
  'Array<number>': ['[1]', '1 + this.f[0]', 'Object.is(result, 1 + this.f[0])\n   * @requires this.f.length === 1'],
} as const;
type Type = keyof typeof readers;
const field = (type: Type, name = 'f') => `/** @type {${type}} */\n    this.${name} = ${readers[type][0]};`;
const reader = (type: Type) => `/** @ensures ${readers[type][2]} */\n  read() { return ${readers[type][1]}; }`;
const method = (body: string) => `store(v) { ${body}; }`;
const lamp = (type: Type, members: string, declared = field(type)) => `export class Lamp {
  constructor() {
    ${declared}
    this.version = 0;
  }
  ${reader(type)}
  ${members}
}
`;
const point = 'class Point {}\n';

const wrong =
  /^Field f is (given a value of another type in line \d+: |declared as .* another type\. Declare one type)/;
test.each<[Type, string]>([
  ['boolean', 'this.f++'],
  ['boolean', '--this.f'],
  ['boolean', 'this.f = v * 2'],
  ['boolean', 'this.f += 1'],
  ['boolean', 'this.f |= true'],
  ['boolean', 'this.f = `${v}`'],
  ['boolean', 'const self = this; self.f++'],
  ['boolean', '[this.f] = [1]'],
  ['boolean', '({ a: [this.f] } = { a: [1] })'],
  ['boolean', 'for (this.f of [1, 2]) ;'],
  ['boolean', 'for (this.f in v) ;'],
  ['number', "this.f = 'a' + v"],
  ['number', "this.f += 'px'"],
  ['number', 'this.f = this.f.toFixed(2)'],
  ['number', 'this.f = v < 1'],
  ['number', 'this.f = [1].find((n) => n > v)'],
  ['number', "[this.f = 'a'] = v"],
  ['number', "let n = 0; if (v) n = 'a'; this.f = n"],
  ['number', 'delete this.f'],
  ['int', 'this.f = 0.5'],
  ['int', 'this.f = -0.5'],
  ["'on'|'off'", "this.f = 'broken'"],
  ["'on'|'off'", "this.f = v ? 'on' : 'no'"],
  ['Point', 'this.f = null'],
  ['Point', 'this.f = v ? new Point() : undefined'],
  // TypeScript accepts any primitive for a class without members.
  ['Point', 'this.f = NaN'],
  ['Point', 'this.f = -0'],
  ['Point', 'this.f = Number(v)'],
  ['Point', "this.f = v + ''"],
  ['Point', 'this.f = v ? NaN : new Point()'],
  ['Point', 'const n = 1 - 1; this.f = n'],
  ['Point', 'this.f ??= NaN'],
  ['Point', '\n/** @returns {Point} */\nfunction made() { return NaN; }\nthis.f = made()'],
  ['Point', '\n/** @returns {Point} */\nfunction made() { return v ? NaN : new Point(); }\nthis.f = made()'],
  ['Point', '\n/** @type {Point} */\nconst n = NaN;\nthis.f = n'],
  ['Object', 'this.f = NaN'],
  ['Object', "this.f = v + ''"],
  ['Object', 'this.f = v ? !v : {}'],
  ['Array<number>', "this.f = ['7', '8']"],
  ['Array<number>', "this.f[0] = 'a'"],
  ['Array<number>', 'this.f[v] = !v'],
  ['Array<number>', "this.f.push('a')"],
  ['Array<number>', "this.f.splice(0, 1, 'a')"],
  ['Array<number>', "this.f.fill('a')"],
])('rejects the readers of a field of type %s after %s', async (type, body) => {
  const { verified, messages } = await check(point + lamp(type, method(body)));
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringMatching(wrong)]);
});

test.each<[Type, string, string]>([
  ['number', '@param {number} [v]', 'store(v) { this.f = v; }'],
  ['number', '@param {number} v', "store(v) { v = v + 'px'; this.f = v; }"],
  ['Point', '@param {?Point} v', 'store(v) { this.f = v; }'],
  ['Point', '@param {Point} v', 'store(v = null) { this.f = v; }'],
  // The solver assumes that a caller gives the argument.
  ['number', '@param {number} [v]\n   * @ensures true', 'store(v) { this.f = v; }'],
])('rejects the readers of a field of type %s after a store of %s in %s', async (type, doc, member) => {
  const { verified, messages } = await check(point + lamp(type, `/** ${doc} */\n  ${member}`));
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringMatching(wrong));
});

test.each<[Type, string]>([
  ['Point', 'this.f = v ? this.f : new Point(); this.f ||= new Point(); this.f = v'],
  ['Point', 'this.f = (this.version++, new Point())'],
  ['Object', 'this.f = {}; this.f = v; this.f = v ? [v] : new Point(); this.f = this.f || {}'],
  ['boolean', 'this.f = !this.f; this.f = v > 1 && !v; this.f = v'],
  ['number', 'this.f++; this.f = v ?? 0; [this.f] = [2]; ({ a: this.f } = v); for (this.f of [1]) ;'],
  ['number', 'const last = [1, 2].pop(); if (last !== undefined) this.f = last;'],
  ['number', 'const n = [1].find((x) => x > v); if (!n) return; this.f = n;'],
  ['number', "const m = new Map([['a', 1]]); this.f = m.get('a') ?? 0;"],
  ['int', 'this.f = 1024 / 4; this.f = -1; this.f = 1e3; this.f = Math.floor(v / 2)'],
  [
    "'on'|'off'",
    "const off = 'off'; this.f = off; this.f = this.f === 'on' ? 'off' : 'on'; if (v === 'on') this.f = v;",
  ],
  ['string', 'this.f = 1 + this.f; this.f = `${v}`'],
  ['Point', 'this.f = new Point(); this.f = v'],
  ['Array<number>', 'this.f = []; this.f = [v, 2]; this.f[0] = 5; this.f[v]++; this.f.push(v, 3)'],
])('accepts stores of the type %s: %s', async (type, body) => {
  expect(await check(point + lamp(type, method(body)))).toEqual({ verified: ['Lamp.read'], messages: [] });
});

// Only the initializer of the variable has the type string.
test.each([
  ["if (typeof x !== 'string') this.f = x;", true],
  ['if (x instanceof Point) this.f = x;', true],
  ["if (typeof x === 'string') return; this.f = x;", true],
  ["this.f = typeof x === 'string' ? null : x;", true],
  // The cast picks a part of the union without a test.
  ['this.f = x as Point;', false],
  ['this.f = v ? 1 : new Point();', false],
])('follows the checks of a constant in TypeScript: %s', async (body, valid) => {
  const file = join(dir, `${++index}.ts`);
  writeFileSync(
    file,
    `class Point { x = 0; }
function made(v: boolean): string | Point { return v ? 'a' : new Point(); }
export class Lamp {
  f: Point | null = null;
  store(v: boolean) { const x = made(v); ${body} }
  /** @ensures result */
  read(): boolean { return this.f === this.f; }
}
`,
  );
  expect((await verify([file])).verified).toEqual(valid ? ['Lamp.read'] : []);
});

// TypeScript does not know the precondition, but the solver does.
test.each([
  ['@requires this.g !== null', true],
  ['@requires true', false],
])('leaves null to the solver in a method with a contract: %s', async (clause, valid) => {
  const members = `/** ${clause}\n   * @ensures true */\n  store() { this.f = this.g; }`;
  const { verified, messages } = await check(
    point + lamp('Point', members, `${field('Point')}\n    /** @type {Point|null} */\n    this.g = null;`),
  );
  expect({ verified, messages }).toEqual(
    valid
      ? { verified: ['Lamp.read', 'Lamp.store'], messages: [] }
      : { verified: ['Lamp.read'], messages: ['The value can be null'] },
  );
});

test('finds an error that a comment hides from TypeScript', async () => {
  const base = `export class Base {
  constructor() {
    /**
     * @type {number}
     * @readonly
     */
    this.f = 0;
  }
  store(v) {
    // @ts-ignore
    this.f = v + 'a';
  }
}
`;
  const code = `import { Base } from './base.js';\nexport class Lamp extends Base {\n  ${reader('number')}\n}\n`;
  expect((await check(code, { 'base.js': base })).verified).toEqual([]);
  expect((await check(code, { 'base.js': base.replace("'a'", '1') })).verified).toEqual(['Lamp.read']);
});

const modules = {
  'point.js': `export class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}
/** @type {int} */
export let count = 0;
export let word = 'a';
`,
  'base.js': `export class Base {
  constructor() {
    /** @type {boolean} */
    this.f = false;
  }
}
`,
};
test.each([
  ["import { Point } from './point.js';", 'Point'],
  ["/** @import { Point } from './point.js' */", 'Point'],
])('knows the class of a field from another file: %s %s', async (head, type) => {
  const code = (store: string) => `${head}
export class Lamp {
  /** @param {${type}} point */
  constructor(point) {
    /** @type {${type}} */
    this.f = point;
  }
  ${reader('Point')}
  ${method(store)}
}
`;
  expect((await check(code('this.f = v.f'), modules)).verified).toEqual(['Lamp.read']);
  for (const store of ['this.f = null', 'this.f = this.f.x'])
    expect((await check(code(store), modules)).verified).toEqual([]);
});

test.each([
  ['this.f = !this.f', true],
  ['this.f = count > 0', true],
  ['this.f++', false],
  ['this.f = word', false],
  ['this.f = count', false],
  ['this.f = word.length > 1 ? word : false', false],
])('knows the type of an inherited field and of a value from another file: %s', async (store, valid) => {
  const code = `import { Base } from './base.js';
import { count, word } from './point.js';
export class Lamp extends Base {
  ${reader('boolean')}
  ${method(store)}
}
`;
  expect((await check(code, modules)).verified).toEqual(valid ? ['Lamp.read'] : []);
});

test.each([
  ['this.f = size()', 'number', true],
  ['this.f = title()', 'number', false],
  ['this.f = title()', 'string', true],
  ['this.f = unknown()', 'number', true],
])('knows the types that a package declares: %s in a field of type %s', async (store, type, valid) => {
  const code = `import { size, title } from 'pkg';
import { unknown } from 'missing';
${lamp(type as Type, method(store))}`;
  const { verified } = await check(code, {
    'node_modules/pkg/package.json': '{ "name": "pkg", "version": "1.0.0", "types": "index.d.ts" }',
    'node_modules/pkg/index.d.ts': 'export function size(): number;\nexport function title(): string;\n',
  });
  expect(verified).toEqual(valid ? ['Lamp.read'] : []);
});

// TypeScript keeps what a check says about a field, although a call that follows can change the field.
const undone = (body: string) => `class Point {}
export class Lamp {
  constructor() {
    /** @type {Point} */
    this.f = new Point();
    /** @type {Point|null} */
    this.g = null;
  }
  ${reader('Point')}
  clear() { this.g = null; }
  /** @param {Lamp} other
   * @param {() => void} call */
  store(other, call) { ${body} }
}
`;
test.each([
  'if (this.g !== null) { this.clear(); this.f = this.g; }',
  'if (this.g === null) return; call(); this.f = this.g;',
  'if (this.g) { [1].forEach(call); this.f = this.g; }',
  'if (this.g) { [1].forEach(() => this.clear()); this.f = this.g; }',
  'if (this.g) { other.g = null; this.f = this.g; }',
  'if (this.g) { this.clear(); const g = this.g; this.f = g; }',
  'if (this.g) { this.clear(); this.f = other ? this.g : new Point(); }',
  'if (this.g) for (let i = 0; i < 2; i++) { this.f = this.g; this.clear(); }',
  'this.g = new Point(); this.clear(); this.f = this.g;',
])('rejects a store after a check that other code can undo: %s', async (body) => {
  const { verified, messages } = await check(undone(body));
  expect(verified).toEqual([]);
  expect(messages).toEqual([
    expect.stringMatching(/this\.g has the type Point \| null, .* Copy it to a constant and check that$/),
  ]);
});
test.each([
  'if (this.g !== null) this.f = this.g;',
  'this.clear(); if (this.g !== null) this.f = this.g;',
  'if (this.g) { this.f = this.g; this.clear(); }',
  'const g = this.g; if (g !== null) { this.clear(); this.f = g; }',
  'if (this.g) { Math.max(1, 2); this.f = this.g; }',
  'if (this.g) { this.clear(); this.f = this.g ?? new Point(); }',
  'if (this.g) { this.clear(); this.f = /** @type {Point} */ (this.g); }',
  'if (this.g) { this.clear(); this.g = this.g; }',
  'for (let i = 0; i < 2; i++) { if (this.g) { this.f = this.g; this.clear(); } }',
])('accepts a store that no other code can make wrong: %s', async (body) => {
  expect(await check(undone(body))).toEqual({ verified: ['Lamp.read'], messages: [] });
});

// The declared result of a function can be wrong. TypeScript reports that at the `return`, not at the store.
const given = (body: string, doc = '@returns {number}') => `/** ${doc} */\nfunction v(a) { ${body} }\n`;
test.each([
  [given("return 'a';"), 'this.f = v()', false],
  [given("return a ? 1 : 'a';"), 'this.f = a ? v(a) : 0', false],
  [given('if (a) return 1;'), 'this.f = v(a)', false],
  [given('if (a) return 1; return;'), 'this.f = v(a)', false],
  [given("return 'a';"), 'const n = v(); this.f = n', false],
  [given("return 'a';"), 'let n = 1; n = v(); this.f = n', false],
  [given("return 'a';"), 'this.f += v()', false],
  [given("return 'a';"), '[this.f] = [v()]', false],
  [given("return 'a';") + '/** @returns {number} */\nfunction w() { return v(); }\n', 'this.f = w()', false],
  ["/** @type {() => number} */\nconst v = () => 'a';\n", 'this.f = v()', false],
  [
    "/** @returns {Promise<number>} */\nasync function v() { return 'a'; }\n",
    'v().then(async () => { this.f = await v(); })',
    false,
  ],
  ["class Size {\n  /** @returns {number} */\n  get n() { return 'a'; }\n}\n", 'this.f = new Size().n', false],
  // No `return` gives undefined, which `??` replaces, but no other wrong value.
  [given('', '@returns {number|undefined}'), 'this.f = v() ?? 0', true],
  [given('if (a) return 1;', '@returns {number|undefined}'), 'this.f = v(1) ?? 0', true],
  [given('', '@returns {number=}'), 'this.f = v() ?? 0', true],
  [given('', '@returns {*}'), 'this.f = v()', true],
  [given('', '@returns {?number}'), 'this.f = v() ?? 0', true],
  [given('if (a) return 1;', '@returns {?number}'), 'this.f = v(1) ?? 0', true],
  [given("if (a) return 'a';", '@returns {number|undefined}'), 'this.f = v(1) ?? 0', false],
  [
    '/** @returns {Promise<number|undefined>} */\nasync function v() {}\n',
    'v().then(async () => { this.f = (await v()) ?? 0; })',
    true,
  ],
  [given('return 1;'), 'this.f = v()', true],
  [given('return a;'), 'this.f = v(1)', true],
  [given("return a ? 1 : 'a';", ''), "const n = v(a); if (typeof n === 'number') this.f = n", true],
  [given('return a > 0 ? v(a - 1) : 1;'), 'this.f = v(1)', true],
  [given("return 'a';"), 'this.f = v() > 1 ? 1 : 2; v()', true],
  [given("return Math.max(a, 'a');"), 'this.f = v()', true],
  [given("return /** @type {any} */ ('a');"), 'this.f = v()', true],
  [
    given("switch (a) { case 'a': return 1; case 'b': return 2; }", "@param {'a'|'b'} a\n * @returns {number}"),
    "this.f = v('a')",
    true,
  ],
])('compares the result of a function with its declared type: %s%s', async (head, body, valid) => {
  const { verified, messages } = await check(head + lamp('number', `store(a) { ${body}; }`));
  expect(verified).toEqual(valid ? ['Lamp.read'] : []);
  expect(messages).toEqual(
    valid
      ? []
      : [
          expect.stringMatching(
            /^Field f is given a value of another type in line \d+: .* but the function can return a value of type /,
          ),
        ],
  );
});

// TypeScript does not compare the body of a function with its overloads, or a result of type any with the declared one.
const overloads = 'function v(a: number): number;\nfunction v(a: string): undefined;\n';
test.each([
  [overloads + 'function v(a: any): number | undefined { if (a > 5) return 1; }', 'this.f = v(1)', false],
  [overloads + 'function v(a: any): any { if (a > 5) return 1; }', 'this.f = v(1)', false],
  [overloads + "function v(a: any): any { return 'a'; }", 'this.f = v(1)', false],
  [overloads + 'function v(a: any): any { return 1; }', 'this.f = v(1)', true],
  [
    overloads + "function v(a: any): number | undefined { if (a > 5) return 1; throw new Error('a'); }",
    'this.f = v(1)',
    true,
  ],
  [
    overloads +
      'function v(a: any): number | undefined { if (a > 5) return 1; }\nfunction w(): number { return v(1); }',
    'this.f = w()',
    false,
  ],
  [
    'class V { v(a: number): number; v(a: string): undefined; v(a: any): number | undefined { if (a > 5) return 1; } }',
    'this.f = new V().v(1)',
    false,
  ],
  ['const v: (a: number) => number = (a): any => {};', 'this.f = v(1)', false],
  ["const v: (a: number) => number = (a): any => 'a';", 'this.f = v(1)', false],
  ['const v: (a: number) => number = (a): any => 1;', 'this.f = v(1)', true],
  ['function v<T>(a: T): T;\nfunction v(a: any): any { return a; }', 'this.f = v(1)', true],
])(
  'compares the result of a function with the overload or the type that the call uses: %s %s',
  async (head, body, valid) => {
    const file = join(dir, `overload${++index}.ts`);
    writeFileSync(
      file,
      `${head}
export class Lamp {
  f: number = 1;
  fill(): void { ${body}; }
  /** @ensures Object.is(result, this.f) */
  read(): number { return this.f; }
}
`,
    );
    const { verified, diagnostics } = await verify([file]);
    expect(verified.includes('Lamp.read')).toBe(valid);
    const wrongValue = diagnostics.some((d) => d.message.includes('but the function can return a value of type'));
    expect(wrongValue).toBe(!valid);
  },
);

test('compares the result of a function from another file', async () => {
  const code = `import { v } from './v.js';\n${lamp('number', 'store() { this.f = v(); }')}`;
  const file = (value: string) => ({ 'v.js': `/** @returns {number} */\nexport function v() { return ${value}; }\n` });
  expect((await check(code, file("'a'"))).verified).toEqual([]);
  expect((await check(code, file('1'))).verified).toEqual(['Lamp.read']);
});

test.each([
  ["const xs = this.f; xs[0] = 'a'", false],
  ["const xs = this.f; xs.push('a')", false],
  ["const { f } = this; f[0] = 'a'", false],
  ["const { f: xs } = this; xs[0] = 'a'", false],
  ["const xs = this.f; const ys = xs; ys[0] = 'a'", false],
  ['const xs = this.f; xs[0] = undefined', false],
  ['const xs = this.f; xs[0] = 2; xs.push(v)', true],
  ["const xs = this.f.slice(); xs[0] = 'a'", true],
  ["let xs = this.f; xs = 'a'", true],
  ["const xs = this.f; xs[0] = v ? 1 : 'a'", false],
  ['const xs = this.f; xs[0] = s', false],
  ['const xs = this.f; const m = n; xs[0] = m', false],
  ['this.f[0] = n', false],
  // The caller is trusted to give a value that fits.
  ['const xs = this.f; xs[0] = n', true],
  ['const xs = this.f; xs[0] = u', true],
])('finds a store in an array field through another name: %s', async (body, valid) => {
  const { verified, messages } = await check(
    lamp(
      'Array<number>',
      `/** @param {number} v\n   * @param {string} s\n   * @param {number | Date} u\n   * @param {number} [n] */\n  store(v, s, u, n) { ${body}; }`,
    ),
  );
  expect(verified).toEqual(valid ? ['Lamp.read'] : []);
  expect(messages).toEqual(valid ? [] : [expect.stringMatching(wrong)]);
});

// TypeScript reports a wrong value where a variable gets it, not where the field does.
const annotated = '/** @type {{ n: number }} */ ';
test.each([
  [`const ${annotated}o = { n: 'a' }; this.f = o.n`, false],
  [`const ${annotated}{ n } = { n: 'a' }; this.f = n`, false],
  [`let ${annotated}o = { n: 1 }; o = { n: 'a' }; this.f = o.n`, false],
  [`const ${annotated}o = { n: 1 }; o.n = 'a'; this.f = o.n`, false],
  [`const ${annotated}o = { n: 'a' }; const m = o.n; this.f = m`, false],
  ["const /** @type {number} */ n = 'a'; const m = n; const k = m; this.f = k", false],
  ["const /** @type {number[]} */ ns = ['a']; for (const n of ns) this.f = n", false],
  ["let n = 1; ({ n } = { n: 'a' }); this.f = n", false],
  ["let n = 1; for ({ n } of [{ n: 'a' }]); this.f = n", false],
  [`const ${annotated}o = { n: 1 }; const m = o.n; this.f = m`, true],
  [`const ${annotated}o = { n: 'a' }; const m = 1; this.f = m`, true],
  ["const g = () => { /** @type {number} */ const n = 'a'; return 1; }; this.f = g()", true],
  ["let n = 1, m = 1; ({ n: m } = { n: 'a' }); this.f = n", true],
])('follows a value through variables: %s', async (body, valid) => {
  const { verified, messages } = await check(lamp('number', method(body)));
  expect(verified).toEqual(valid ? ['Lamp.read'] : []);
  expect(messages).toEqual(valid ? [] : [expect.stringMatching(wrong)]);
});

/** The verified methods of an ordinary run, and what it says about fields. */
async function run(files: Record<string, string>, roots = [Object.keys(files)[0]!]) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify(roots.map((name) => join(folder, name)));
  return { verified, messages: diagnostics.map((d) => d.message).filter((message) => message.startsWith('Field ')) };
}
test('a generic spread into an unused dictionary cannot change the original', async () => {
  const source = `export function patch<T extends Record<string, unknown>>(data: T, field: string, name: string){
  const copy: Record<string, unknown> = { ...data };
  copy[field] = { ...(copy[field] as object), [name]: "x" };
  return copy;
}
interface Shape { width: string }
/** @ensures result >= 0 */
export function width(shape: Shape): number { return shape.width.length; }`;
  expect(await run({ 'main.ts': source })).toEqual({ verified: ['width'], messages: [] });
  const alias = source.replace('{ ...data }', 'data');
  expect((await run({ 'main.ts': alias })).messages.join()).toContain('Field width');
  const escaped = source.replace('return copy;', 'width(copy as unknown as Shape); return copy;');
  expect((await run({ 'main.ts': escaped })).messages.join()).toContain('Field width');
});

test('a recursive dictionary merge has no external caller in the project', async () => {
  const source = `type Patch<T> = T extends object ? { [K in keyof T]?: Patch<T[K]> } : T;
export function merge<T extends Record<string, unknown>>(object: T, change: Patch<T>): T {
  if (typeof change !== 'object' || !change) return change as T;
  const copy = {...object} as Record<string, unknown>;
  for (const [key, value] of Object.entries(change)) {
    const prev = copy[key];
    copy[key] = prev && value ? merge(prev as Record<string, unknown>, value as Record<string, unknown>) : value;
  }
  return copy as T;
}
interface Item { name: string }
/** @ensures result >= 0 */
export function size(item: Item): number { return item.name.length; }`;
  expect(await run({ 'main.ts': source })).toEqual({ verified: ['size'], messages: [] });

  const call = "size(merge({name:'a'}, {name:2} as any));";
  expect((await run({ 'main.ts': source + '\n' + call })).messages.join()).toContain('Field name');
  const nested = source.replace('return copy as T;', 'if (object.recurse) ' + call + ' return copy as T;');
  expect((await run({ 'main.ts': nested })).messages.join()).toContain('Field name');
  const importer = "import {size, merge} from './main'; " + call;
  const files = { 'main.ts': source, 'caller.ts': importer };
  expect((await run(files, Object.keys(files))).messages.join()).toContain('Field name');
});

test.each<[string, boolean, string?, string?]>([
  ['if (m.runs && m.runs.length > 0) use(m, p);', true],
  ['if (m.runs) return; use(m, p);', true],
  ['if (m?.runs) return; use(m, p);', false],
  ['if (m.runs) return; m = measure("b"); use(m, p);', false, 'let'],
  ['if (m.runs) use(m, p);', false, 'const', 'Metrics | {width: string}'],
  ['if (flag && m.runs) return; use(m, p);', false],
  ['if (flag) { if (m.runs) return; } use(m, p);', false],
  ['later(); if (m.runs) return; function later() { use(m, p); }', false],
  ['if (m.runs) { const m = measure("b"); use(m, p); }', false],
  ['use(m, p); if (m.runs) return;', false],
])(
  'checks a potentially missing call result using the order of reads in %s',
  async (body, safe, binding = 'const', shape = 'Metrics') => {
    const result = await run(
      {
        'point.ts': `export class Point {
  x = 1;
  /** @ensures typeof result === 'number' */
  read(): number { return this.x; }
}`,
        'stores.ts': `import { Point } from "./point";
interface Metrics { runs?: number[]; width: number }
declare const cache: Map<string, ${shape}>;
function measure(key: string): Metrics;
function measure(key: string): ${shape} | undefined {
  if (cache.has(key)) return cache.get(key);
  return {width: 1};
}
function use(m: Metrics, p: Point) { p.x = m?.width; }
export function split(p: Point, flag: boolean) {
  ${binding} m = measure("a");
  ${body}
}`,
      },
      ['point.ts', 'stores.ts'],
    );
    if (safe) expect(result.verified, JSON.stringify(result.messages)).toContain('Point.read');
    else {
      expect(result.verified).not.toContain('Point.read');
      expect(result.messages.join()).toContain(shape === 'Metrics' ? 'Metrics | undefined' : 'width: string');
    }
  },
);

test('an array spread reads the private field of its own class', async () => {
  const source = `interface Item { name: string }
interface Graph { nodes: Item[] }
class GraphBuilder {
  private nodes: Item[] = [];
  build(): Graph { return {nodes: [...this.nodes]}; }
}
class Index {
  private nodes = new Map<string, Item>();
  reset() { this.nodes = new Map<string, Item>(); }
}
/** @ensures result >= 0 */
export function size(graph: Graph): number { return graph.nodes.length; }`;
  expect(await run({ 'main.ts': source })).toEqual({ verified: ['size'], messages: [] });
  const broken = source.replace('build():', 'reset() { this.nodes = new Map<string, Item>() as any; }\n  build():');
  const result = await run({ 'main.ts': broken });
  expect(result.verified).not.toContain('size');
  expect(result.messages.join()).toContain('Field nodes');
});

test.each([
  ['intersects(line.extent())', true, 'const', '==='],
  ['intersects(line.extent())', true, 'const', '!=='],
  ['intersects(line?.extent())', false],
  ['intersects?.(line.extent())', false],
  ['flag || intersects(line.extent())', false],
  ['intersects(line.extent())', false, 'let'],
] as const)('a line stored after %s (%s)', async (guard, safe, binding = 'const', op = '===') => {
  const report = await check(`
class Line { extent(){return 1} }
function intersects(x){return x>0}
export class Grid {
 constructor(){
   /** @type {Array<Line>} */
   this.lines=[];
 }
 /** @returns {Line} */
 make(){return undefined}
 add(index,flag) {
   ${binding} line=this.make();
   if(${guard}) { ${binding === 'let' ? 'line=this.make();' : ''} this.lines[index++]=line; }
 }
 /** @returns {Array<Line>}
 * @ensures result.length ${op} this.lines.length */
 read(){return this.lines}
}
`);
  if (op === '!==') expect(report.messages).toContain('Postcondition failed');
  else if (safe) expect(report).toEqual({ verified: ['Grid.read'], messages: [] });
  else expect(report.messages.join()).toContain('function can return a value of type undefined');
});

test.each([
  ['Math.abs(viewState.x)', true],
  ['Math.abs(viewState?.x)', false],
  ['Math.abs?.(viewState.x)', false],
  ['flag ? 1 : Math.abs(viewState.x)', false],
] as const)('a nullable frame with a member read in %s', async (extent, safe) => {
  const report = await check(`
/** @typedef {{x:number}} State */
/** @typedef {{extent:number,viewState:State}} Frame */
class View {
 /** @returns {State} */
 getState(){return undefined}
}
export class Canvas {
 constructor(){
   /** @type {?Frame} */
   this.frame=null;
 }
 render(flag) {
   const view = new View();
   let frame = null;
   if(flag) { const viewState=view.getState(); frame={extent:${extent},viewState:viewState}; }
   this.frame=frame;
 }
 /** @returns {boolean}
 * @ensures result === (this.frame !== null) */
 isRendered(){return !!this.frame}
}
`);
  if (safe) expect(report).toEqual({ verified: ['Canvas.isRendered'], messages: [] });
  else expect(report.messages.join()).toContain('function can return a value of type undefined');
});

const typed = `export class Point {
  x: number = 0;
  y: number = 0;
  /** @ensures result === true */
  known(): boolean { return this.x > 0 || this.x <= 0 || Number.isNaN(this.x); }
  /** @ensures Object.is(result, this.y) */
  second(): number { return this.y; }
}
`;
const inLine = (place: string) => [
  expect.stringMatching(new RegExp(`^Field x is given a value of another type in line ${place}: `)),
];

// The methods of a TypeScript file are read apart from its other code.
test.each([
  "function store(p: Point) { p.x = 'a'; }",
  "const store = (p: Point) => { p.x += 'a'; };",
  "const p = new Point(); p.x = 'a';",
  "function store(p: Point) { p.x! = 'a'; }",
  "function store(p: Point) { p['x'] = 'a'; }",
  "function store(p: Point, key: 'x') { p[key] = 'a'; }",
  "function store(p: Point) { [p.x] = ['a']; }",
  'function store(p: Point) { const o = { a: 1 }; p.x = o.b; }',
  "function store(p: Point) { p.x = 'a' as any; }",
  "function store(p: Point) { p.x = 'a' as number; }",
  "function store(p: Point) { const v: number = 'a'; p.x = v; }",
  'function store(p: Point) { delete p.x; }',
  'function store(p: Point, v?: number) { p.x = v; }',
  "function store(p: { x: number }) { p.x = 'a'; }",
  "function store<T extends Point>(p: T) { p.x = 'a'; }",
  "function store(p: Point | null) { if (p) p.x = 'a'; }",
  "function store(p: Readonly<Point>) { p.x = 'a'; }",
  "function store(p: Point) { /* @ts-ignore */ p.x = 'a'; }",
  'class Box { g: number | null = 1; }\nfunction store(p: Point, b: Box, f: () => void) { if (b.g !== null) { f(); p.x = b.g; } }',
])('rejects the readers of a field in a TypeScript file with this code: %s', async (code) => {
  const { verified, messages } = await run({ 'main.ts': `${typed}${code}\n` });
  expect(verified).toEqual(['Point.second']);
  expect(messages).toEqual(inLine('\\d+ of main\\.ts'));
});

// A cast in a member of a stored literal, or in the initial value of a field, hides a wrong value like one in the store.
const plain = '{ id: 1, size: { width: 1 } }';
test.each([
  [plain, "this.box = { id: 2, size: { width: '12' } as unknown as Size };", false],
  [plain, 'this.box = { id: 2, size: {} as Size };', false],
  [plain, "this.box = { ...({ size: { width: '1' } } as unknown as Box), id: 2 };", false],
  [plain, 'this.box = { ...({ size: { width: 1 } } as { size: Size }), id: 2 };', true],
  [plain, 'this.box = { id: 2, size: { width() {} } as unknown as Size };', false],
  [plain, 'this.box = { id: 2, size: { width: null } as unknown as Size };', false],
  [plain, 'this.box = { id: 2, size: { width: null! } };', false],
  [plain, "const size = { width: '1' } as unknown as Size; this.box = { id: 2, size };", false],
  [plain, "this.box = Object.freeze({ id: 2, size: { width: '1' } as unknown as Size });", false],
  [plain, "Object.assign(this, { box: { id: 2, size: { width: '1' } as unknown as Size } });", false],
  [plain, "this.box = { id: 2, size: { width: '12' as any } };", false],
  [plain, "this.box = { id: 2, size: this.box.id > 1 ? ({ width: '12' } as unknown as Size) : { width: 1 } };", false],
  [plain, "const size = { width: '12' as any }; this.box = { id: 2, size };", false],
  ["{ id: 1, size: { width: '12' } as unknown as Size }", '', false],
  ["{ id: 1, size: '12' } as any", '', false],
  ['{ id: 1, size: { width: 1 as any } } as Box', 'this.box = { id: 2, size: { width: 2 } as unknown as Size };', true],
])('judges a cast inside the value of a field: %s %s', async (initial, body, valid) => {
  const { verified, messages } = await run({
    'main.ts': `type Size = { width: number };
type Box = { id: number; size: Size };
export class Label {
  box: Box = ${initial};
  load(): void { ${body} }
  /** @ensures result === true */
  claim(): boolean { return typeof this.box.size.width === 'number'; }
}
`,
  });
  expect(verified).toEqual(valid ? ['Label.claim'] : []);
  expect(messages.join()).toMatch(valid ? /^$/ : /^Field box.* is given a value of another type in line/);
});

test.each([
  ["width: number = '12' as unknown as number;", false],
  ["width: number = '12' as any;", false],
  ["width: number = 1; constructor(v: number = 'a' as any) { this.width = v; }", false],
  ["width: number = 1; load(c: boolean) { this.width = c ? ('a' as any) : 1; }", false],
  ['width: number = 1; load() { this.width = (undefined as number | undefined) ?? 1; }', true],
  ['width: number = null as any; constructor() { this.width = 1; }', true],
  ['width: number = 1 as unknown as number;', true],
])('checks casts that supply a numeric field: %s', async (body, valid) => {
  const { verified, messages } = await run({
    'main.ts': `export class Label {
      ${body}
      /** @ensures result === true */
      claim(): boolean { return typeof this.width === 'number'; }
    }`,
  });
  expect(verified).toEqual(valid ? ['Label.claim'] : []);
  expect(messages.join()).toMatch(valid ? /^$/ : /^Field width is given a value of another type in line/);
});

// `++` and the arithmetic operators store a number, a bigint or a text. A cast hides that from TypeScript.
test.each<[string, string[], string[]]>([
  [
    "string = 'a'",
    [
      '(l as any).f++',
      '--(l as any).f',
      "(l as any)['f']++",
      '(<any>l).f -= 1',
      '(l as any).f **= 2',
      '(l as unknown as { f: number }).f++',
      '(l.f as any)++',
      '(l.f as any) = 1',
      '[(l as any).f] = [1]',
      '[...(l as any).f] = [1]',
      '({ a: (l as any).f } = { a: 1 })',
      '({ a: { b: (l as any).f } } = { a: { b: 1 } })',
      '({ a: (l as any).f = 1 } = {} as { a?: string })',
      'for ((l as any).f of [1]);',
      'delete (l as any).f',
      'const a: any = l; a.f++',
      'const a: any = l; const b = a; b.f = 1',
      'const o: { f: any } = l; o.f = 1',
    ],
    [
      "(l as any).f += 'b'",
      "(l.f as any) = 'b'",
      "[(l as any).f] = ['b']",
      "({ a: { b: (l as any).f = 'c' } } = { a: { b: 'b' } } as { a: { b?: string } })",
      "for ((l as any).f of ['b']);",
      'for ((l as any).f in { b: 1 });',
      "const a: any = l; a.f = 'b'",
    ],
  ],
  ['boolean = true', ['(l as any).f++', '(l as any).f += true', '(l as any).f |= 1'], ['(l as any).f &&= false']],
  ['number = 0', ["(l as any).f += 'b'"], ['(l as any).f++', '(l as any).f -= 1', '(l as any).f += l.f']],
  ['bigint = 0n', ["(l as any).f += 'b'"], ['(l as any).f++', '(l as any).f += 2n']],
])('compares the result of an operator behind a cast with the field f: %s', async (type, wrongStores, valid) => {
  const name = type.split(' ')[0]!;
  const code = `export class L {\n  f: ${type};\n  /** @ensures result === true */\n  read(): boolean { return typeof this.f === '${name}'; }\n}\n`;
  const stores = async (store: string) => {
    const other = `import { L } from './main.js';\nexport function s(l: L): void { ${store}; }\n`;
    return run({ 'main.ts': `import './b.js';\n${code}`, 'b.ts': other });
  };
  for (const store of wrongStores)
    expect((await stores(store)).messages.join(), store).toMatch(
      /^Field f is given a value of another type in line 2 of b\.ts: Type .* is not assignable to type /,
    );
  for (const store of valid) expect((await stores(store)).verified, store).toEqual(['L.read']);
});

test('counts a calculated key behind a cast, also on an object of an unknown type', async () => {
  const store = (change: string, own = '') =>
    run({
      'main.ts': `import './b.js';
export interface Size { f: number }
export class Reader {
  /** @ensures result === true */
  size(s: Size): boolean { return typeof s.f === 'number'; }
}
export class L {
  f: number = 1;
  ${own}
  /** @ensures result === true */
  read(): boolean { return typeof this.f === 'number'; }
}
`,
      'b.ts': `import { L, type Size } from './main.js';
export class Own<T extends L> { own!: T; }
export class Parts<T> {
  parts!: T;
  add<M extends L, S extends Size>(name: string, l: L, m: M, u: unknown, s: S): void { ${change}; }
}
`,
    });
  for (const change of [
    "(this.parts as any)[name] = 'a'",
    "(l as any)[name] = 'a'",
    "(m as any)[name] = 'a'",
    "(u as any)[name] = 'a'",
    "(s as any)[name] = 'a'",
    "(new Own<M>().own as any)[name] = 'a'",
    "for (const key in l) (l as any)[key] = 'a'",
    "(this.parts as any).f = 'a'",
  ])
    expect((await store(change)).verified, change).toEqual([]);
  // The calls that store in the same way (#2345).
  for (const change of [
    "Object.defineProperty(l, name, { value: 'a' })",
    "Object.defineProperty(l as any, name, { value: 'a' })",
    "Object.defineProperty(m, name, { value: 'a' })",
    "Object.defineProperty(l, name, { get: () => 'a' })",
    "Reflect.defineProperty(l, name, { value: 'a' })",
    "Object.defineProperties(l, { [name]: { value: 'a' } })",
    "Reflect.set(l, name, 'a')",
    "Reflect.set({}, name, 'a', l)",
    "Reflect.set(this.parts as object, name, 'a')",
    "const put = <K extends string>(key: K) => { Reflect.set(l, key, 'a'); }; put(name)",
    "for (const key of ['g', name]) Reflect.set(l, key, 'a')",
    "Object.defineProperties(l, { f: { value: 1 }, [name]: { value: 'a' } })",
    "Object.assign(l, { f: 1, [name]: 'a' })",
    'Object.defineProperty(l, name, { set(v: number) {} })',
    'Object.defineProperty(l, name, { get: undefined, set: undefined })',
    "const put = <K extends PropertyKey>(key: K) => { Object.defineProperty(l, key, { value: 'a' }); }; put(name)",
    "const key = name as string | number; Reflect.set(l, key, 'a')",
    "const key = name as string | number; (l as any)[key] = 'a'",
    "const put = (key: string) => { Reflect.set(l, key, 'a'); }; put('g'); put('f')",
    "const put = (key: string) => { Reflect.set(l, key, 'a'); }; put(name)",
    "const put = (key: string) => { Reflect.set(l, key, 'a'); }; put('g'); [name].forEach(put)",
    // Calls that the name alone does not show: by the inner name of a function expression, and from another file.
    "const put = function again(key: string): void { (l as any)[key] = 'a'; if (key === 'g') again(name); }; put('g')",
    `put(l, 'g'); } }
function put(l: L, key: string): void { (l as any)[key] = 'a'; }
export { put };
export class Rest { rest(): void {`,
  ])
    expect((await store(change)).verified, change).toEqual([]);
  for (const change of [
    'Object.defineProperty(l, name, { value: 2 })',
    'Reflect.set(l, name, 2)',
    'const d = Object.getOwnPropertyDescriptor(l, name); if (d) Object.defineProperty(l, name, d)',
    "const other: { g?: string } = {}; Reflect.set(other, name, 'a')",
    "const words: Record<string, string> = {}; Object.defineProperty(words, name, { value: 'a' })",
    "for (const key of ['g']) Reflect.set(l, key, 'a')",
    "Object.defineProperties(l, { [name]: { value: 2 }, g: { value: 'b' } })",
    "const put = (key: string) => { Reflect.set(l, key, 'a'); }; put('g')",
    "const put = (key: string) => { (l as any)[key] = 'a'; }; put('g')",
  ])
    expect((await store(change)).verified.toSorted(), change).toEqual(['L.read', 'Reader.size']);
  for (const own of ["(this as any)[name] = 'a'", "const a: any = this; a[name] = 'a'"])
    expect((await store('', `put(name: string): void { ${own}; }`)).verified, own).not.toContain('L.read');
});

test('counts a calculated key behind a cast on an object of an unknown type for a function', async () => {
  const store = (parts: string, claim = "typeof s.width === 'number'", width = 'width: number') =>
    run({
      'main.ts': `export interface Size { ${width} }
/** @ensures result === true */
export function claim(s: Size): boolean { return ${claim}; }
export class Reader {
  /** @ensures result === true */
  size(s: Size): boolean { return ${claim}; }
}
export class Parts<T> {
  ${parts}
  put(name: string): void { (this.parts as any)[name] = 'a'; }
}
`,
    });
  const given = 'parts: T; constructor(parts: T) { this.parts = parts; }';
  expect((await store(given)).verified).toEqual([]);
  expect((await store('parts: { a: number } = { a: 1 };')).verified).toEqual(['claim', 'Reader.size']);
  // A new dictionary with the type T is assumed to be no object of the interface, but one with another type is not.
  expect((await store('readonly parts = Object.create(null) as T;')).verified).toEqual(['claim', 'Reader.size']);
  for (const type of ['Size', 'T & Size'])
    expect((await store(`readonly parts = Object.create(null) as ${type};`)).verified, type).not.toContain(
      'Reader.size',
    );
  // A new dictionary can be an object without required members.
  const optional = ["typeof s.width !== 'string'", 'width?: number'] as const;
  expect((await store('readonly parts = Object.create(null) as T;', ...optional)).verified).toEqual([]);
});

test.each([
  ['an interface', 'export interface Size { width: number }', 'Size'],
  ['a generic interface', 'export interface Box<T> { width: T }', 'Box<number>'],
  ['an alias', 'export type Size = { width: number };', 'Size'],
  ['a generic alias', 'export type Box<T> = { width: T };', 'Box<number>'],
  ['an inline type', '', '{ width: number }'],
])('counts a store under a cast to the object of a parameter with %s', async (_, declared, type) => {
  const store = (change: string, given: string = type) =>
    run({
      'main.ts': `import './b.js';
${declared}
/** @ensures result === true */
export function claim(s: ${type}): boolean { return typeof s.width === 'number'; }
export class Reader {
  /** @ensures result === true */
  size(s: ${type}): boolean { return typeof s.width === 'number'; }
}
`,
      'b.ts': `import ${declared ? `type { ${type.replace(/<.*/, '')} } from ` : ''}'./main.js';
export function put(s: ${given}, name: string): void { ${change}; }
`,
    });

  for (const change of [
    "(s as any).width = 'a'",
    "(s as any)[name] = 'a'",
    "const t: any = s; t.width = 'a'",
    "(s as unknown as { width: string }).width = 'a'",
    "Object.assign(s, { width: 'a' })",
  ])
    expect((await store(change)).verified, change).toEqual([]);
  // The object can be the one of the parameter under another type too.
  for (const given of [`${type} | undefined`, `${type} & { depth: number }`, '{ width: number; depth: number }'])
    expect((await store("(s as any).width = 'a'", given)).verified, given).toEqual([]);
  for (const change of ['s.width = 2', '(s as any).width = 2', "(s as any).other = 'a'"])
    expect((await store(change)).verified, change).toContain('claim');
  // A new object without the members of the type is another one.
  for (const change of ["const o: any = {}; o.width = 'a'", "const o: any = {}; o[name] = 'a'"])
    expect((await store(change)).verified, change).toContain('claim');
  expect((await store("const o: any = { width: 1 }; o.width = 'a'")).verified).toEqual([]);
  for (const given of ['{ width: string }', '{ width: string; name: string }'])
    expect((await store("(s as any).width = 'a'", given)).verified, given).toContain('claim');
});

test.each([
  ["function put<T>(s: T): void { const k: string = 'width'; (s as any)[k] = 'x'; }", false],
  ["function put<T>(s: T): void { const k: string = 'height'; (s as any)[k] = 'x'; }", true],
  ["function put<T>(s: T, k: `w${string}`): void { (s as any)[k] = 'x'; }", false],
  ["function put<T>(s: T, k: `h${string}`): void { (s as any)[k] = 'x'; }", true],
  ["function put<O, K extends keyof O>(o: O, k: K, name: string): void { (o[k] as any)[name] = 'a'; }", false],
])('checks calculated stores on a generic receiver: %s', async (put, safe) => {
  const { verified } = await run({
    'main.ts': `export interface Size { width: number }
    /** @ensures result === true */
    export function claim(s: Size): boolean { return typeof s.width === 'number'; }
    export ${put}`,
  });
  expect(verified).toEqual(safe ? ['claim'] : []);
});

test('a loop over a fresh namespace only copies the members it contains (#3853)', async () => {
  const check = (members: string, change = '', comparison = '===') => {
    const folder = fieldFiles({
      'main.ts': `interface Texture { format: number }
/** @ensures format: result ${comparison} true */
export function channels(texture: Texture): boolean { return typeof texture.format === 'number'; }
export function setup(texture: Texture) {
  const global = { ${members} };
  ${change}
  if (!globalThis["Needle"]) globalThis["Needle"] = global;
  else {
    for (const key in global) texture[key] = global[key];
  }
}`,
    });
    return verify([join(folder, 'main.ts')], { contractsOnly: true });
  };
  const members = 'progressive: { setup: 1 }';
  const safe = await check(members);
  expect(safe.verified, JSON.stringify(safe.diagnostics)).toContain('channels');
  const negative = await check(members, '', '!==');
  expect(negative.diagnostics).toContainEqual(
    expect.objectContaining({
      line: 2,
      clause: 'format',
      message: 'Postcondition failed',
      counterexample: expect.anything(),
    }),
  );
  for (const [source, change] of [
    ["format: 'bad'", ''],
    ["...{ format: 'bad' }", ''],
    [members, "const alias: any = global; alias.format = 'bad';"],
    [members, "(Object.prototype as any).format = 'bad';"],
  ] as const) {
    const bad = await check(source, change);
    expect(bad.verified).not.toContain('channels');
    expect(
      bad.diagnostics.some((d) => d.message.includes('Field format is given a value of another type')),
      JSON.stringify(bad.diagnostics),
    ).toBe(true);
  }
});

test('counts a store through a base interface for a function that reads a derived one', async () => {
  const store = (value: string) =>
    run({
      'main.ts': `export interface Size { width: number }
export interface Big extends Size { depth: number }
/** @ensures result === true */
export function claim(b: Big): boolean { return typeof b.width === 'number'; }
export function put(s: Size): void { (s as any).width = ${value}; }
`,
    });
  expect((await store("'a'")).verified).toEqual([]);
  expect((await store('2')).verified).toEqual(['claim']);
});

test('counts a new object that a spread can leave without a member for a function', async () => {
  const store = (code: string, type = 'Size') =>
    run({
      'main.ts': `import './b.js';
export interface Size { width: number }
/** @ensures result === true */
export function claim(s: ${type}): boolean { return typeof s.width === 'number'; }
`,
      'b.ts': `import type { Size } from './main.js';
export class Box { size: Size = { width: 1 }; }
export function make(x: Partial<Size>, s: Size, b: Box, take: (s: Size) => void): void { ${code}; }
`,
    });
  for (const code of [
    'take({ width: 1, ...x })',
    'take({ ...s, ...x })',
    'take(Object.assign({}, s, x))',
    'const c = Object.assign({}, s, x); take(c)',
    'const c = { ...s, ...x }; take(c)',
    'let c: Size; c = Object.assign({}, s, x); take(c)',
    'b.size = { ...b.size, ...x }',
    'take(1 > 0 ? { ...s, ...x } : s)',
  ])
    for (const type of ['Size', '{ width: number }'])
      expect((await store(code, type)).verified, `${code} ${type}`).toEqual([]);
  for (const code of [
    'take({ ...x, width: 1 })',
    'take({ ...x, ...s })',
    'take({ ...s, ...x, width: x.width ?? s.width })',
    'const c: Partial<Size> = { ...s, ...x }; take({ ...c, width: 2 })',
  ])
    expect((await store(code)).verified, code).toEqual(['claim']);
});

test('counts a store to a generic object for a function with a type parameter', async () => {
  const store = (declared: string, change: string) =>
    run({
      'main.ts': `${declared}
/** @ensures result === true */
export function claim<T>(b: Box<T>): boolean { return typeof b.width === 'number'; }
export function put(b: Box<string>): void { ${change}; }
`,
    });
  for (const declared of [
    'export interface Box<T> { width: number; value: T }',
    'export type Box<T> = { width: number; value: T };',
  ]) {
    expect((await store(declared, "(b as any).width = 'a'")).verified, declared).toEqual([]);
    expect((await store(declared, "b.value = 'a'; b.width = 2")).verified, declared).toContain('claim');
  }
});

test.each([
  ['a typedef', '/** @typedef {{ width: number }} Size */', 'Size'],
  ['a typedef with properties', '/**\n * @typedef {object} Size\n * @property {number} width\n */', 'Size'],
  ['an inline type', '', '{ width: number }'],
])('counts a store under a cast to the object of a parameter with %s in JavaScript', async (_, declared, type) => {
  const store = (value: string) =>
    run({
      'main.js': `${declared}
/** @param {${type}} s @ensures result === true */
export function claim(s) { return typeof s.width === 'number'; }
/** @param {${type}} s */
export function put(s) { /** @type {any} */ (s).width = ${value}; }
`,
    });
  expect((await store("'a'")).verified).toEqual([]);
  expect((await store('2')).verified).toEqual(['claim']);
});

test('counts a calculated key on a new dictionary if code reads the dictionary as an object with the field', async () => {
  const store = (use: string, own = '', other = '') =>
    run({
      'main.ts': `import './b.js';
export interface Size { width: number }
/** @ensures result === true */
export function claim(s: Size): boolean { return typeof s.width !== 'string'; }
export class L { width: number = 1; }
/** @ensures result === true */
export function wide(l: L): boolean { return typeof l.width !== 'string'; }
export class Parts<T> {
  readonly parts = Object.create(null) as T;
  put(name: string): void { (this.parts as any)[name] = 'a'; }
  value(name: string): unknown { return (this.parts as any)[name]; }
  clear(): void { (this.parts as null) = null; }
  ${own}
}
`,
      'b.ts': `import { claim, type Size, Parts } from './main.js';
export interface Pipe { run(): void }
export const pipes = new Parts<{ pipe: Pipe }>();
export function use(p: Parts<Size>): void { ${use} }
${other}
`,
    });
  const all = ['claim', 'wide'];
  expect((await store('')).verified).toEqual(all);
  expect((await store('pipes.parts.pipe.run(); const { pipe } = pipes.parts; pipe.run();')).verified).toEqual(all);
  // These uses give no other code the dictionary.
  for (const own of [
    'names(): string[] { return Object.keys(this.parts as object); }',
    'has(name: string): boolean { return name in (this.parts as object); }',
    'there(): boolean { return !!this.parts && this.parts !== null; }',
    'same(p: Parts<T>): boolean { return this.parts === p.parts; }',
    'each(): void { for (const name in this.parts) this.value(name); }',
  ])
    expect((await store('Object.keys(p.parts);', own)).verified, own).toEqual(all);
  for (const use of [
    'claim(p.parts);',
    'const q: any = p; claim(q.parts);',
    "const q = new Parts<{ a: number }>(); const a = q.parts; const isSize = (x: object): x is Size => 'width' in x; if (isSize(a)) claim(a);",
    'const q = new Parts<{ a: number }>(); const a: unknown = q.parts; claim(a as Size);',
    'Object.values(p).every((v) => claim(v));',
    'Object.entries(p).every(([, v]) => claim(v));',
    "const at = <O, K extends keyof O>(o: O, k: K): O[K] => o[k]; claim(at(p, 'parts'));",
    "const o: Record<string, any> = p; const k: string = 'par' + 'ts'; claim(o[k]);",
    "claim(Reflect.get(p, 'parts'));",
    "const q = new Parts<any>(); q.put('width'); claim(q.parts);",
    "claim(p['parts']);",
    "const at = (k: 'parts' | 'put') => { const v = p[k]; return typeof v === 'function' || claim(v); }; at('parts');",
    'const { parts } = p; claim(parts);',
    'const { parts: q } = p; claim(q);',
    'const { ...q } = p; claim(q.parts);',
    'let q: Size; ({ parts: q } = p); claim(q);',
    'let parts: Size; ({ parts } = p); claim(parts);',
    'const q: { parts: Size } = p; claim(q.parts);',
    'claim((p as Parts<unknown>).parts as Size);',
    "const k = 'parts'; const q = [p].find(Boolean)?.[k]; if (q) claim(q);",
    'Object.keys(p.parts).every(() => claim(p.parts));',
  ])
    expect((await store(use)).verified, use).toEqual([]);
  // Other code gets the object under the type `T`, and can use it as any object.
  for (const own of [
    'get(): T { return this.parts; }',
    'add(name: string, f: (this: Size) => boolean): void { (this.parts as any)[name] = f; } run(): boolean { return (this.parts as any).check(); }',
    'get(): T | null { return this.parts || null; }',
    'get(): T { const { ...q } = this; return q.parts; }',
    'get(): T { const { put, ...q } = this; return q.parts; }',
    "get(): this['parts'] { return this.parts; }",
    'get(): T { return !this.parts ? null! : this.parts; }',
    'run(f: (parts: T) => void): void { f(this.parts); }',
    'run(): boolean { const s: any = this.parts; return claim(s); }',
  ])
    expect((await store('', own)).verified, own).toEqual([]);
  expect((await store('', '', 'export const get = <T>(p: Parts<T>): T => p.parts;')).verified).toEqual([]);
});

test.each([
  ['', '', 'p.parts'],
  ['as { a?: number }', 'get(): unknown { return this.parts; }', 'p.get() as Size'],
])('a dictionary can reach a class reader after a calculated write %s %s', async (type, getter, argument) => {
  const written = (value: string) =>
    run({
      'main.ts': `export class Size { width: number = 1; }
    /** @ensures result === true */
    export function claim(s: Size): boolean { return typeof s.width !== 'string'; }
    export class Parts {
      readonly parts = Object.create(null) ${type};
      put(name: string): void { (this.parts as any)[name] = ${value}; }
      ${getter}
    }
    const p = new Parts(); p.put('width'); claim(${argument});`,
    });
  expect((await written("'a'")).verified).not.toContain('claim');
  expect((await written('1')).verified).toContain('claim');
});

test('compares the new element of an array behind a cast or in a wider type', async () => {
  const code = `export class L {\n  xs: number[] = [1];\n  /** @ensures result === true */\n  read(): boolean { return this.xs.every((x) => typeof x === 'number'); }\n}\n`;
  const store = (change: string) =>
    run({
      'main.ts': `import './b.js';\n${code}`,
      'b.ts': `import { L } from './main.js';\nexport function s(l: L): void { ${change}; }\n`,
    });
  for (const change of [
    "(l as any).xs[0] = 'a'",
    "(l.xs as any)[0] += 'a'",
    "(l.xs[0] as any) = 'a'",
    "[(l.xs as any)[0]] = ['a']",
    "(l as any).xs.push(1, 'a')",
    "(l.xs as any).push(...['a'])",
    "(l.xs as any).splice(0, 1, 'a')",
    "(l.xs as any).fill('a')",
    "const xs: any = l.xs; xs[0] = 'a'",
    "(l.xs as any[]).push('a')",
    "const xs: (number | string)[] = l.xs; xs.push('a')",
    "const o: { xs: (number | string)[] } = l; o.xs.push('a')",
  ])
    expect((await store(change)).messages.join(), change).toMatch(
      /^Field xs is given a value of another type in line 2 of b\.ts: Type .* is not assignable to type number/,
    );
  for (const change of [
    '(l as any).xs[0] = 2',
    '(l.xs as any).push(2, ...[3])',
    '(l.xs as any).splice(0, 1, 5)',
    '(l.xs as any).fill(3, 0, 1)',
    '(l.xs as any)[0]++',
    'const xs: (number | string)[] = l.xs; xs.push(2)',
  ])
    expect((await store(change)).verified, change).toEqual(['L.read']);
  // An object of a generic class says which types its parameters stand for.
  const box = await run({
    'main.ts': `import './b.js';\nexport class Box<T> {\n  xs: T[] = [];\n  /** @ensures result >= 0 */\n  size(): number { return this.xs.length; }\n}\n`,
    'b.ts': `import { Box } from './main.js';\nexport function s(b: Box<string>): void { b.xs.push('a'); b.xs[0] = 'b'; }\n`,
  });
  expect(box.verified, box.messages.join()).toEqual(['Box.size']);
});

// A subclass is read with the classes, so the message is that of a JavaScript file.
test.each([
  [
    "class Pixel extends Point { store() { this.x = 'a'; } }",
    "Field x is declared as number but holds 'a', which has another type. Declare one type",
  ],
  [
    "class Pixel extends Point { x: string = 'a'; }",
    'Field x is declared as number and also as string. Declare one type',
  ],
])('rejects the readers of a field in a TypeScript file with this subclass: %s', async (code, message) => {
  const { verified, messages } = await run({ 'main.ts': `${typed}${code}\n` });
  expect(verified).toEqual(['Point.second']);
  expect(messages).toEqual([message]);
});

test.each([
  'function store(p: Point) { p.x = 1; p.x++; }',
  "class Name { x: string = 'a'; }\nfunction store(n: Name) { n.x = 1; }",
  "class Name { z: number = 0; }\nfunction store(n: Name, key: 'z') { n[key] = 'a'; }",
  'function store(p: Point) { const s: string = 1; p.x = 1; }',
  // A point does not have the shape of these.
  "function store(p: { x: number; far: number }) { p.x = 'a'; }",
  'function store(p: { x: string }) { p.x = 1; }',
  // An unknown receiver is trusted. A cast can still give the field a valid value.
  'function store(p: any, v: string) { p.x = v; }',
  'function store(p: Point) { p.x = 1 as any; }',
  'class Box { g: number | null = 1; }\nfunction store(p: Point, b: Box, f: () => void) { const { g } = b; if (g !== null) { f(); p.x = g; } }',
])('keeps the readers of a field in a TypeScript file with this code: %s', async (code) => {
  const { verified, messages } = await run({ 'main.ts': `${typed}${code}\n` });
  expect(verified).toEqual(['Point.known', 'Point.second']);
  expect(messages).toEqual([]);
});

test.each([
  ['store.ts', "import type { Point } from './main.js';\nexport function store(p: Point) { p.x = VALUE; }"],
  [
    'store.ts',
    "// @ts-nocheck\nimport { Point } from './main.js';\nexport const store = (p: Point) => { p.x = VALUE; };",
  ],
  ['store.js', "/** @param {import('./main.js').Point} p */\nexport function store(p) { p.x = VALUE; }"],
])('finds a store in another file, %s: %s', async (name, code) => {
  const files = (value: string) => ({
    'main.ts': `import { store } from './store.js';\n${typed}export const run = () => store(new Point());\n`,
    [name]: code.replace('VALUE', value),
  });
  const { verified, messages } = await run(files("'a'"));
  expect(verified).toEqual(['Point.second']);
  expect(messages).toEqual(inLine(`\\d of ${name}`));
  expect(await run(files('1'))).toEqual({ verified: ['Point.known', 'Point.second'], messages: [] });
});

// In JavaScript the constructor of a derived class declares the field again, so there is no type error at the store.
test.each([
  ["this.f = 'a'", false],
  ['this.f = null', false],
  ['this.f = 2', true],
  ["this.g = 'a'", true],
])('compares a store in a derived class with the type of the base class: %s', async (store, valid) => {
  const base = lamp('number', '');
  const derived = (parent: string) => `class Next extends ${parent} { constructor() { super(); ${store}; } }\n`;
  const start = "import { Lamp } from './lamp.js';\n";
  for (const code of [derived('Lamp'), 'class Between extends Lamp {}\n' + derived('Between')]) {
    const { verified, messages } = await run({ 'lamp.js': base, 'main.js': start + code }, ['lamp.js', 'main.js']);
    expect(verified).toEqual(valid ? ['Lamp.read'] : []);
    expect(messages).toEqual(
      // TypeScript reports the text itself, as TS2415, and that error stops the base class.
      valid || store.includes("'a'")
        ? []
        : [expect.stringMatching(/^Field f .* of main\.js: the base class gives it the type number, not /)],
    );
  }
});

test('finds a store in a field of an imported class in a third file', async () => {
  const files = (value: string) => ({
    'main.ts': `import { Point } from './point.js';
import { store } from './store.js';
export class Lamp {
  at: Point = new Point();
  /** @ensures result === true */
  known(): boolean { return this.at.x > 0 || this.at.x <= 0 || Number.isNaN(this.at.x); }
}
export const run = (lamp: Lamp) => store(lamp.at);
`,
    'point.ts': 'export class Point { x: number = 0; }\n',
    'store.ts': `import { Point } from './point.js';\nexport function store(p: Point) { p.x = ${value}; }\n`,
  });
  const { verified, messages } = await run(files("'a'"));
  expect(verified).toEqual([]);
  expect(messages).toEqual(inLine('2 of store\\.ts'));
  expect((await run(files('1'))).verified).toEqual(['store', 'Lamp.known']);
});

const constants = {
  'constants.js': "export const Once = 1;\nexport const Repeat = -1;\nexport const Name = 'a';\n",
  'one.js': 'export class One {}\nexport const Once = 1;\n/** @typedef {number} Index */\n',
  'flags.js': 'export const Bit = 1 << 2;\n/** @typedef {string} Both */\nexport const Both = 1;\n',
  'all.js': "export * from './constants.js';\nexport * from './flags.js';\n",
};
test.each([
  ['nothing', '(One|Two)', '', false],
  ['one of the names', '(Once|Two)', "import { Once } from './constants.js';", false],
  ['a package', '(Once|Repeat)', "import { Once, Repeat } from 'three';", false],
  ['a string', '(Once|Name)', "import { Once } from './constants.js';", false],
  ['a class', '(One|Once)', "import { One } from './one.js';", false],
  ['a type parameter', '(T|number)', 'const T = 1;\n/** @template T */', false],
  ['a type with the name of a constant', '(Both|number)', "import { Both } from './flags.js';", false],
  ['a bit flag that another module exports', '(Bit|Once)', "import { Bit, Once } from './all.js';", true],
  ['an imported class', '(I|number)', "/** @typedef {import('./one.js').One} I */", false],
  ['a module that the file imports', '(Once|Repeat)', "import { Once } from './constants.js';", true],
  ['a comment', '(Uno|Repeat)', "/** @import { Once as Uno, Repeat } from './constants.js' */", true],
  ['constants of the file', '(Once|Repeat)', 'const Once = 1;\nconst Repeat = 2;', true],
  ['an imported alias', '(Index|number)', "/** @import { Index } from './one.js' */", true],
  ['an alias of an imported alias', '(I|number)', "/** @typedef {import('./one.js').Index} I */", true],
])('takes a name for a number only if something shows it: %s', async (_, type, head, valid) => {
  const code = `${head}
export class H {
  constructor(one) {
    /** @type {${type}} */
    this.f = one;
  }
  ${reader('number')}
}
`;
  const { verified, messages } = await check(code, constants);
  expect(verified).toEqual(valid ? ['H.read'] : []);
  if (!valid) expect(messages).toEqual([expect.stringContaining('import their names with `import` or `@import`')]);
});

const either = 'result <= 0 || result > 0 || Number.isNaN(result)';
const shape = (field: string, members = '') => `export class Shape {
  ${field}
  other: number = 1;
  ${members}
  /** @ensures ${either} */
  read(): number { return this.other; }
}
`;
test.each([
  ['size!: number;', 'copy() { this.other = this.size; }', false],
  ['size!: number;', 'init() { this.size = 2; }\n  copy() { const n = this.size; this.other = n; }', false],
  ['size!: number;', 'get() { return this.size; }\n  copy() { this.other = this.get(); }', false],
  ['declare size: number;', 'copy() { this.other = this.size; }', false],
  ['size!: number;', 'constructor(from: Shape) { this.size = 1; this.other = this.size; }', true],
  ['size!: number;', 'constructor(from: Shape) { this.other = from.size; }', false],
  ['size!: number;', 'constructor() { this.size = 2; }\n  copy() { this.other = this.size; }', true],
  ['size!: number;', 'copy() { this.size = 2; this.other = this.size; }', true],
  ['size!: number;', 'copy() { this.other = (this.size &&= 1); }', false],
  ['size!: number;', 'copy() { this.other = this.size ?? 1; }', true],
  ['size: number = 2;', 'copy() { this.other = this.size; }', true],
  ['size!: number;', 'copy() { this.other *= this.size; this.other -= this.size; this.other += this.size; }', true],
  ['size!: number;', 'copy() { this.other = this.size * 2 + this.size; }', false],
  ['size!: number;', 'copy() { this.other = this.size * 2 - this.size; }', true],
  ['size!: number;', 'get() { return this.size; }\n  copy() { const n = this.get() ?? 1; this.other = n; }', true],
  [
    'size!: number;',
    'get() { return this.size; }\n  copy() { this.other *= this.get(); this.other += this.get(); }',
    true,
  ],
  ['size!: number;', 'get() { return this.size; }\n  copy() { this.other = 0 || this.get(); }', false],
  ['size!: number;', 'copy() { const { size } = this; this.other = size; }', false],
  ['size!: number;', "copy() { this.other = this['size']; }", false],
  ['size!: number;', "copy() { const { 'size': n } = this; this.other = n; }", false],
  ['size!: number;', 'copy() { Object.assign(this, { other: this.size }); }', false],
  // The result is a number, at worst NaN.
  ['size!: number;', 'copy() { this.other = this.size * 2 + 1; }', true],
])('rejects a copy of a field that can be unset: %s %s', async (field, members, valid) => {
  const { verified, messages } = await run({ 'main.ts': shape(field, members) });
  expect(verified).toEqual(valid ? ['Shape.read'] : []);
  expect(messages).toEqual(valid ? [] : [expect.stringMatching(/^Field other is given a value of another type in /)]);
});

// `new From()` leaves `size` and `other` without a value.
test.each([
  ['constructor(q: From) { let size = 1; ({ size } = q); this.other = size; }', false],
  ['constructor(q: From) { let n = 1; ({ size: n } = q); this.other = n; }', false],
  ['constructor(q: From) { ({ size: this.other } = q); }', false],
  ['constructor(q: From) { let n = 1; [n] = [q.size]; this.other = n; }', false],
  ['constructor(q: From) { let n = 1; ({ a: [{ size: n }] } = { a: [q] }); this.other = n; }', false],
  ['constructor(q: From) { let size = 1; for ({ size } of [q]) this.other = size; }', false],
  ['constructor(q: From) { let size = 1; ({ size = 2 } = q); this.other = size; }', true],
  ['constructor(q: From) { let size = 1; ({ size } = { size: 2 }); this.other = size; }', true],
  ['constructor(q: From) { let n = 1; ({ set: n } = q); this.other = n; }', true],
  ['constructor(q: From) { let n: number | undefined; n = q.size; this.other = n ?? 2; }', true],
  ['constructor(q: From) { const { a: { size } } = { a: q }; this.other = size; }', false],
  ['constructor(q: From) { const { a: { set } } = { a: q }; this.other = set; }', true],
  ['constructor(q: From) { for (const { size } of [q]) this.other = size; }', false],
  ['constructor({ size }: From) { this.other = size; }', false],
  ['constructor({ size = 2 }: From) { this.other = size; }', true],
  ['constructor(q: From) { const a = [q.size, q.set]; this.other = a[1]!; }', true],
  ['constructor(q: From) { const a = [q.size]; this.other = a[0] ?? 2; }', true],
  ['constructor(q: From) { [q.size].forEach((x = 2) => { this.other = x; }); }', true],
  ['constructor(q: From) { this.put(q.size, q.set); } put(...a: number[]) { this.other = a[1]!; }', true],
  ['constructor(q: From) { this.put(q.set, q.size); } put(...a: number[]) { this.other = a[1]!; }', false],
  ['constructor(q: From) { this.put(q); } put(o: { size: number, set: number }) { this.other = o.set; }', true],
  ['constructor(q: From) { const o = { ...q }; this.other = o.size; }', false],
  ['constructor(q: From) { const o = { ...q, size: 2 }; this.other = o.size; }', true],
  ['constructor(q: From) { const o = { n: q.size }; this.other = o.n; }', false],
  ['constructor(q: From) { const n = q.size; const o = { n }; this.other = o.n; }', false],
  ['constructor(q: From) { const o = { n: q.set }; this.other = o.n; }', true],
  ['constructor(q: From) { let n; if (q.set) n = q.size; else n = 1; this.other = n; }', false],
  ['size!: number;\n  constructor(q: From) { const o = { size: 5 }; this.other = o.size; }', true],
  ['size!: number;\n  constructor({ size }: { size: number }) { this.other = size; }', true],
  ['constructor(q: From) { Object.assign(this, q); }', false],
  ['constructor(q: From) { Object.assign(this, { other: q.set }); }', true],
  ['constructor(q: From) { this.put(q.size); }\n  put(n: number) { this.other = n; }', false],
  [
    'constructor(q: From) { this.put(q.size); }\n  put(n: number) { this.go(n); }\n  go(n: number) { this.other = n; }',
    false,
  ],
  ['constructor(q: From) { this.put(q.set); }\n  put(n: number) { this.other = n; }', true],
  ['constructor(q: From) { this.put(q.size * 2); }\n  put(n: number) { this.other = n; }', true],
  ['constructor(q: From) { this.put(q.size); }\n  put(n = 2) { this.other = n; }', true],
  ['constructor(q: From) { this.put(q.size); }\n  put(n?: number) { this.other = n ?? 2; }', true],
])('follows a field that can be unset: %s', async (members, valid) => {
  const code = `class From { size!: number; other!: number; set = 2; }\n${shape('', members)}`;
  const { verified, messages } = await run({ 'main.ts': code });
  expect(verified).toEqual(valid ? ['Shape.read'] : []);
  expect(messages).toEqual(
    valid ? [] : [expect.stringMatching(/^Field other is given a value of another type in .*From\. Give it/)],
  );
});

test.each([
  'const a = [q.size]; this.other = a[0]!;',
  '[q.size].forEach((x) => { this.other = x; });',
  'this.put(q.size); } put(...a: number[]) { this.other = a[0]!;',
  'this.put(...([q.size] as const)); } put(a: number) { this.other = a;',
  'this.other = new Y(q.size).y;',
  'this.put(q); } put(o: { size: number }) { this.other = o.size;',
])('follows a missing value into a field through %s', async (body) => {
  const code = (init: string) => `class From { size${init}; }
class Y { y: number; constructor(value: number) { this.y = value; } }
${shape('', 'constructor(q: From) { ' + body + ' }')}`;
  expect(await run({ 'main.ts': code(' = 3') })).toEqual({ verified: ['Shape.read'], messages: [] });
  expect(await run({ 'main.ts': code('!: number') })).toEqual({
    verified: [],
    messages: [expect.stringMatching(/^Field other is given a value of another type in .*From\. Give it/)],
  });
});

// A function that reads a field of a class relies on the same stores as a method.
test.each([
  ['s.other = null;', false],
  ['// @ts-ignore\n  s.other = null;', false],
  ['s.other = undefined!;', false],
  ['Object.assign(s, { other: null });', false],
  ["const patch = { other: 'a' };\n  Object.assign(s, patch);", false],
  ["Reflect.set(s, 'other', null);", false],
  ["Object.defineProperty(s, 'other', { value: null });", false],
  ['s.other = 2;', true],
  ['Object.assign(s, { other: 2 });', true],
  ['Object.assign(s, { size: null });', true],
  ['Object.assign({}, { other: null });', true],
  ['const patch: { other?: null } = {};\n  Object.assign(s, { other: 2, ...patch });', false],
  ['Object.assign(s, { ...{ other: null }, other: 2 });', true],
  ['Object.assign(s, { get other() { return null; } });', false],
  ["const key = 'other';\n  Reflect.set(s, key, null);", false],
  ["const key = 'other';\n  Reflect.set(s, key, 2);", true],
  ["Reflect.deleteProperty(s, 'other');", false],
  ['const o = {};\n  Object.assign(o, { other: null });', true],
])('compares a store with the type of a field that a method and a function read: %s', async (store, valid) => {
  const files = {
    'shape.ts': shape('size: number | null = 1;'),
    'main.ts': `import { Shape } from './shape.js';
export function change(s: Shape): void {
  ${store}
}
/** @ensures ${either} */
export function f(o: Shape): number { return o.other; }
`,
  };
  const { verified, messages } = await run(files, ['main.ts', 'shape.ts']);
  expect(verified.toSorted()).toEqual(valid ? ['Shape.read', 'f'] : []);
  // A plain type error already stops the function's own file.
  if (!valid) expect(messages).toHaveLength(store === 's.other = null;' ? 1 : 2);
  for (const message of messages) expect(message).toMatch(/^Field other is given a value .* in line \d of main\.ts: /);
});

test('finds a patch object that can leave a field undefined', async () => {
  const code = (type: string) => shape('size = 1;', `set(patch: ${type}) { Object.assign(this, patch); }`);
  expect((await run({ 'main.ts': code('Partial<Shape>') })).verified).toEqual([]);
  expect((await run({ 'main.ts': code("Pick<Shape, 'other'>") })).verified).toEqual(['Shape.read']);
});

test('compares a generic class with the type of the object that a store changes', async () => {
  const code = (type: string) => `interface Style { other?: string; ${type} }
export class Shape<T> {
  other: number = 1;
  item: T | null = null;
  /** @ensures ${either} */
  read(): number { return this.other; }
}
export function change(style: Style, more: Style) { Object.assign(style, more); }
`;
  expect((await run({ 'main.ts': code('width: string;') })).verified).toEqual(['Shape.read']);
  expect((await run({ 'main.ts': code('').replace('other?: string', 'other: unknown') })).verified).toEqual([]);
});

// Each object has the field itself, so a value on the prototype does not change it.
test.each([
  ['Shape.prototype', ['f']],
  ['new Shape()', []],
  ['({} as typeof Shape).prototype', []],
])('looks at the object that Object.assign changes: %s', async (object, expected) => {
  const files = {
    'shape.ts': 'export class Shape { other: number = 1; }\n',
    'main.ts': `import { Shape } from './shape.js';
/** @ensures ${either} */
export function f(o: Shape): number { return o.other; }
export function mix(mixin: { other?: number }): void { Object.assign(${object}, mixin); }
`,
  };
  expect((await run(files, ['main.ts'])).verified).toEqual(expected);
});

test('compares a store through a base class with the type that a derived class gives the field', async () => {
  const code = (value: string) => `class Base { size: number | null = null; set() { this.size = ${value}; } }
export class Shape extends Base { size: number = 1; }
/** @ensures ${either} */
export function f(o: Shape): number { return o.size; }
`;
  expect((await run({ 'main.ts': code('null') })).verified).toEqual([]);
  expect((await run({ 'main.ts': code('2') })).verified).toEqual(['f']);
});

test.each([
  ['function v(a: number): number;', 'function v(a: number, b?: number): number { return b ?? a; }', true],
  ['function v<T>(a: T): number;', 'function v<T>(a: T): unknown { return [a]; }', false],
  ['function v<T>(a: T): T;', 'function v<T>(a: T, b?: T): T | undefined { return b; }', false],
  ['function v<T>(a: T): T;', 'function v<T>(a: T, b?: T): T | undefined { if (b) return a; }', false],
  ['function v<T>(a: T): T;', 'function v<T>(a: T, b?: T): T | undefined { return b ? a : undefined; }', false],
])('compares the results of a function with an overload: %s %s', async (head, fn, valid) => {
  const code = `${head}\n${fn}\n${shape('size = 1;', 'set() { this.other = v(1); }')}`;
  expect((await run({ 'main.ts': code })).verified.includes('Shape.read')).toBe(valid);
});

test.each([
  'const o = { n: v(1) }; this.f = o.n;',
  'const { n } = { n: v(1) }; this.f = n;',
  'this.f = w().n;',
  'this.f = typed().n;',
])('checks a function result read from an object: %s', async (store) => {
  const code = (result: string) => `${overloads}
function v(a: any): any { return ${result}; }
function w() { return { n: v(1) }; }
function typed(): { n: number } { return { n: v(1) }; }
export class Lamp {
  f = 1;
  fill(): void { ${store} }
  /** @ensures result <= 0 || result >= 0 || result !== result */
  read(): number { return this.f; }
}`;
  expect((await run({ 'main.ts': code("'a'") })).verified).not.toContain('Lamp.read');
  expect((await run({ 'main.ts': code('1') })).verified).toContain('Lamp.read');
});

const lampWith = (declaration: string) => `class Q { ${declaration} }
interface Box { readonly n: number }
export class Lamp {
  box: Box = { n: 1 };
  fill(): void { this.box = { n: new Q().size }; }
  /** @ensures result <= 0 || result >= 0 || result !== result */
  read(): number { return this.box.n; }
}`;
test('checks an unset field inside an object that a field gets', async () => {
  expect((await run({ 'main.ts': lampWith('size!: number') })).verified).not.toContain('Lamp.read');
  expect((await run({ 'main.ts': lampWith('size = 1') })).verified).toContain('Lamp.read');
});

test.each([
  'const n = v(1); this.box = { n: n };',
  'const n = v(1); this.box = { n };',
  'const n = v(1); const b: Box = { n }; this.box = b;',
  'const n = v(1); const o = { n }; this.box = { ...o };',
  'this.box = { ...w() };',
])('finds the wrong result of a function in an object that a field gets: %s', async (store) => {
  const code = (result: string) => `function v(a: number): number;
function v(a: string): undefined;
function v(a: any): any { return ${result}; }
interface Box { readonly n: number }
function w(): Box { const n = v(1); return { n }; }
export class Lamp {
  box: Box = { n: 1 };
  fill(): void { ${store} }
  /** @ensures result <= 0 || result >= 0 || result !== result */
  read(): number { return this.box.n; }
}`;
  expect((await run({ 'main.ts': code("'a'") })).verified).not.toContain('Lamp.read');
  expect((await run({ 'main.ts': code('1') })).verified).toContain('Lamp.read');
});

test.each([
  // The function calls itself by another overload.
  [
    "const v: { (a: number): number; (a: string): number } = (a: any): any => (typeof a === 'number' ? v('q') : RESULT);",
    'this.other = v(1);',
  ],
  // `typeof` does not tell which overload the call uses.
  [
    "const v: (a: number, b: string) => number = function (this: any, a: any, b: any): any { if (typeof a === 'string') return 1; return RESULT; };",
    "this.other = v(1, 'q');",
  ],
  [
    'function v(a: {}): number;\nfunction v(a: any): any { if (typeof a === "number") return RESULT; return 1; }',
    'this.other = v(5);',
  ],
  ['const v: <T>(a: T) => number = (a: any): any => RESULT;', 'this.other = v(1);'],
])('compares each result of a function with the overload of the call: %s', async (fn, store) => {
  const code = (result: string) => `${fn.replace('RESULT', result)}\n${shape('size = 1;', `set() { ${store} }`)}`;
  for (const wrong of ["'x'", '[1]'])
    expect((await run({ 'main.ts': code(wrong) })).verified).not.toContain('Shape.read');
  expect((await run({ 'main.ts': code('2') })).verified).toContain('Shape.read');
});

// `??` replaces a missing promise, but not a missing value that the promise gives.
test('finds a missing value that ?? does not replace', async () => {
  const code = (store: string, result = 'undefined') => `function v(): Promise<number>;
async function v(): Promise<number | undefined> { return ${result}; }
async function w(): Promise<number | undefined> { return undefined; }
${shape('size = 1;', `async set() { this.other = ${store}; }`)}`;
  expect((await run({ 'main.ts': code('await (v() ?? 2)') })).verified).not.toContain('Shape.read');
  expect((await run({ 'main.ts': code('await (v() ?? 2)', '1') })).verified).toContain('Shape.read');
  expect((await run({ 'main.ts': code('(await w()) ?? 2') })).verified).toContain('Shape.read');
});

test('finds two missing strings that + makes a number', async () => {
  const code = (result: string) => `function v(): string;
function v(): string | undefined { return ${result}; }
export class Shape {
  name: string = 'a';
  set() { this.name = v() + v(); }
  /** @ensures result.length >= 0 */
  read(): string { return this.name; }
}
`;
  expect((await run({ 'main.ts': code('undefined') })).verified).not.toContain('Shape.read');
  expect((await run({ 'main.ts': code("'b'") })).verified).toContain('Shape.read');
});

test('compares a generic class with a type by the names of its members', async () => {
  const code = (value: string) => `export class Shape<T> {
  other: number = 1;
  held: Readonly<T> | null = null;
  /** @ensures ${either} */
  read(): number { return this.other; }
}
export function set(s: { other: number | null; held: { a: number } | null }) { s.other = ${value}; }
`;
  expect((await run({ 'main.ts': code('null') })).verified).not.toContain('Shape.read');
  expect((await run({ 'main.ts': code('2') })).verified).toContain('Shape.read');
});

// An interface can give a field a wider type than the class of the object.
test.each([
  ['{ other: number | null }', '', ''],
  ['{ other: unknown }', '', ''],
  ['{ other: number | null; more: number }', 'export class Wide extends Shape { more = 1; }', ''],
  ['{ prototype: Shape }', '', 'Object.assign(s.prototype, { other: VALUE });'],
])('finds a store through the type %s', async (type, extra, store) => {
  const code = (value: string) =>
    `${shape('size = 1;')}${extra}
export function set(s: ${type}) { ${(store || 's.other = VALUE;').replace('VALUE', value)} }
`;
  expect((await run({ 'main.ts': code(store ? "'a'" : 'null') })).verified).not.toContain('Shape.read');
  expect((await run({ 'main.ts': code('2') })).verified).toContain('Shape.read');
});

test.each(['Math.foo = 1;', "eval('1');", '/** @trusted */\nexport function change() { Math.foo = 1; }'])(
  'isolated follows the declared receiver of a store through a file containing %s',
  async (extra) => {
    const source = `import './c.js';
export class B {
  constructor() { this.n = 0; }
  /** @ensures result === true */
  r() { return this.n <= 5 || this.n > 5 || this.n !== this.n; }
}
`;
    for (const subclass of [true, false]) {
      const store = (n: string) => `/** @param {${subclass ? 'K' : 'B'}} b */
export function go(b) { b.n = ${n}; }`;
      const files = (n: string): Record<string, string> =>
        subclass
          ? { 'c.js': `import { B } from './main.js';\n${extra}\nclass K extends B {}\n${store(n)}` }
          : {
              'idx.js': `import { B } from './main.js';\n${extra}\nexport { B };`,
              'c.js': `import { B } from './idx.js';\n${store(n)}`,
            };
      expect(await check(source, files('1'))).toEqual({ verified: ['B.r'], messages: [] });
      expect((await check(source, files("'abc'"))).messages.join()).toMatch(/Field n holds 'abc'/);
    }
  },
);

test.each([
  ['get a() { return n++; }', false],
  ['a: 1', true],
] as const)(
  'a type alias and an inline method parameter check for accessors in the original program: %s',
  async (member, valid) => {
    const { verified, messages } = await run({
      'main.ts': `type B = { a: number };
    let n = 0;
    /** @ensures result === true */
    export function same(b: B): boolean { return Object.is(b.a, b.a); }
    export class C {
      /** @ensures result === true */
      same(b: { a: number }): boolean { return Object.is(b.a, b.a); }
    }
    export const lit: B = { ${member} };`,
    });
    expect(verified.toSorted()).toEqual(valid ? ['C.same', 'same'] : []);
    expect(messages.join()).toMatch(valid ? /^$/ : /getter or a setter/);
  },
);

test.each([
  "function put<T>(s: Partial<T>, name: string) { (s as any)[name] = 'a'; }",
  "function put<T>(s: Readonly<T>, name: string) { (s as any)[name] = 'a'; }",
  "function put<T, K extends keyof T>(o: T, k: K, name: string) { (o[k] as any)[name] = 'a'; }",
  "function put<T>(s: T, name: string) { (s as unknown as Record<string, string>)[name] = 'a'; }",
  "function put<T>(s: T, name: string) { const d = s as { [k: string]: any }; d[name] = 'a'; }",
  "function put<T>(s: T, name: string) { Reflect.set(s as any, name, 'a'); }",
  "function put<T>(s: T, name: string) { Object.assign(s as any, { [name]: 'a' }); }",
  "function put<T>(s: Map<string, T>, name: string) { (s.get('a') as any)[name] = 'a'; }",
  "function put<T extends { a: unknown }>(s: T, name: string) { (s['a'] as any)[name] = 'a'; }",
  "function put<T>(s: T, name: string) { const k = `w${name}` as const; (s as any)[k] = 'a'; }",
])('checks calculated stores through generic objects in %s', async (store) => {
  const checkStore = (code: string) =>
    run({
      'main.ts': `export interface Size { width: number }
  /** @ensures result === true */
  export function claim(s: Size): boolean { return typeof s.width === 'number'; }
  export ${code}`,
    });
  expect((await checkStore(store)).verified).toEqual([]);
  expect(
    (
      await checkStore(
        store
          .replace('Record<string, string>', 'Record<string, number>')
          .replace("= 'a';", '= 1;')
          .replace("name, 'a'", 'name, 1')
          .replace("[name]: 'a'", '[name]: 1'),
      )
    ).verified,
  ).toEqual(['claim']);
});

test.each([
  ['a wider member', '{ width: number }', 'function put(s: { width: unknown }) { s.width = VALUE; }', 'put(s);'],
  ['a wider union', '{ width: number }', 'function put(s: { width: number | string }) { s.width = VALUE; }', 'put(s);'],
  ['a cast inside a literal', '{ width: number }', '', ''],
  ['a record key', 'Record<string, number>', 'function put(s: Size) { (s as any)["width"] = VALUE; }', 'put(s);'],
  ['an alias of a wider member', '{ width: number }', '', 'const wide: {width: unknown} = s; wide.width = VALUE;'],
  ['an aliased record', 'Record<string, number>', '', 'const wide: Record<string, unknown> = s; wide.width = VALUE;'],
  [
    'a fixed set of record keys',
    "Record<'width', number>",
    'function put(s: Size) { s.width = VALUE as any; }',
    'put(s);',
  ],
  [
    'a wider record',
    'Record<string, number>',
    'function put(s: Record<string, unknown>) { s["width"] = VALUE; }',
    'put(s);',
  ],
  [
    'an index signature',
    '{ [k: string]: number }',
    'function put(s: Size, k: string) { (s as any)[k] = VALUE; }',
    "put(s, 'width');",
  ],
  ['a cast in a record literal', 'Record<string, number>', '', ''],
])('checks parameter types after a write through %s', async (_, shape, put, call) => {
  const program = (value: string) =>
    run({
      'main.ts': `type Size = ${shape};
    /** @ensures result === true */
    export function claim(s: Size): boolean { return s.width === undefined || typeof s.width === 'number'; }
    ${put.replace('VALUE', value)}
    const s: Size = { width: ${call ? 1 : value + ' as any'} };
    ${call.replace('VALUE', value)}
    export const result = claim(s);`,
    });
  const safe = await program('2');
  expect(safe.verified, JSON.stringify(safe.messages)).toContain('claim');
  const bad = await program("'wrong'");
  expect(bad.verified).not.toContain('claim');
  expect(bad.messages.join()).toContain('Field width');
});

test.each([
  "const wide: {width: unknown} = { width: 1 }; wide.width = 'bad';",
  "function put(s: {width: unknown}) { s.width = 'bad'; } put({width: false});",
  "const other: {width: string} = { width: 'ok' as any };",
  "const other: Record<string, number> = {}; (other as any)['height'] = 'bad';",
])('keeps unrelated objects out of a parameter check in %s', async (other) => {
  const result = await run({
    'main.ts': `type Size = { width: number };
    /** @ensures result === true */
    export function claim(s: Size): boolean { return typeof s.width === 'number'; }
    ${other}
    export const result = claim({ width: 1 });`,
  });
  expect(result.verified, JSON.stringify(result.messages)).toContain('claim');
});

function fieldFiles(files: Record<string, string>) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return folder;
}

function fieldProject(files: Record<string, string>) {
  const folder = fieldFiles(files);
  writeFileSync(
    join(folder, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'es2018',
        module: 'nodenext',
        lib: ['es2023', 'dom'],
        types: [],
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['*.ts'],
    }),
  );
  const project = loadProject([], { project: folder });
  return verify(project.files, { compilerOptions: project.compilerOptions });
}

test('a fresh object made for a list of schema branches cannot change another optional field (#3421)', async () => {
  const read = `/** @ensures numeric: result === undefined || typeof result === 'number' */
export function readCreatedAt(entry: { createdAt?: number }): number | undefined {
  return entry.createdAt;
}`;
  const schema = `export function expand(schema: Record<string, unknown>): Record<string, unknown> {
  const { type, ...rest } = schema;
  const types = Array.isArray(type) ? [...type] : [type];
  const branch = Object.fromEntries(Object.entries(rest));
  return { anyOf: types.map((entry) => Object.assign({}, branch, { type: entry })) };
}`;
  const check = (use = '', reader = read) =>
    fieldProject({
      'main.ts': reader + "\nimport './use.js';\nimport './schema.js';",
      'schema.ts': schema,
      'use.ts': use,
    });
  const safe = await check();
  expect(safe.verified, JSON.stringify(safe.diagnostics)).toContain('readCreatedAt');
  expect((await check('', read + '\nreadCreatedAt({ createdAt: 1 });')).verified).toContain('readCreatedAt');
  const negative = await check(
    '',
    read.replace("result === undefined || typeof result === 'number'", 'result !== undefined'),
  );
  expect(negative.diagnostics).toContainEqual(
    expect.objectContaining({
      line: 1,
      clause: 'numeric',
      message: 'Postcondition failed',
      counterexample: expect.anything(),
    }),
  );
  for (const [imports, invoke] of [
    ["import { readCreatedAt } from './main.js';", 'readCreatedAt'],
    ["import * as readers from './main.js';", "readers['readCreatedAt']"],
    ['', "(await import('./main.js'))['readCreatedAt']"],
  ]) {
    const bad = await check(`${imports}
import { expand } from './schema.js';
export async function change() { return ${invoke}((expand({ createdAt: 'bad' }).anyOf as any)[0]); }`);
    expect(bad.verified, invoke + JSON.stringify(bad.diagnostics)).not.toContain('readCreatedAt');
    expect(bad.diagnostics.some((d) => d.message.includes('Field createdAt is given a value of another type'))).toBe(
      true,
    );
  }
});

test.each(["''", '42', '42 as unknown as string'])(
  'checks a write of %s to an instantiated generic field (#2291)',
  async (value) => {
    const files = {
      'read.ts': `import type { Change } from './types.js';
import { clear } from './write.js';
/** @ensures result === change.value.length */
export function size(change: Change<string>): number { return change.value.length; }
export function clearAll(changes: Change<string>[]): void { changes.forEach(clear); }`,
      'types.ts': 'export interface Change<V> { value: V; count: number }',
      'write.ts': `import type { Change } from './types.js';
export function clear(change: Change<string>): void { change.value = ${value}; }`,
    };
    const result = await fieldProject(files);
    expect(result.verified.includes('size'), JSON.stringify(result)).toBe(value === "''");
  },
);

test.each<[string, string, string, boolean, string?]>([
  ['', 'globalThis', '', true],
  ['', 'canvas', '', false],
  ['', 'globalThis', 'const alias = saved; alias.push({target:new Canvas(),key:"width"});', false],
  ['', 'globalThis', '', true, 'gpu'],
  ['', 'globalThis', '', false, 'width'],
  ['export ', 'globalThis', '', false],
  ['', 'globalThis', "saved.push({target:new Canvas(),key:'width'});", false],
])('checks targets in %srestore with %s and %s (case %#, #2406)', async (prefix, source, change, accepts, extra) => {
  const files = {
    'canvas.ts': `export class Canvas {
  constructor(public width = 300) {}
  /** @ensures result === this.width */
  get clientWidth(): number { return this.width; }
}`,
    'index.ts': `${extra ? '/// <reference lib="es2023.array" />' : ''}
import { Canvas } from './canvas.js';
type Saved = { target: object; key: PropertyKey };
${prefix}const restore = (saved: Saved[]): void => {
  ${change}
  for (const { target, key } of saved${extra ? '.toReversed()' : ''}) Reflect.deleteProperty(target, key);
};
export const setup = (): void => {
  const canvas = new Canvas();
  const target = ${source};
  ${
    extra
      ? `const entries: Saved[] = [];
  entries.push({target, key:'gpu'+canvas.clientWidth});
  entries.push({target: canvas as object, key: '${extra}'});
  restore(entries);`
      : "restore([{ target, key: 'gpu' + canvas.clientWidth }]);"
  }
};`,
  };
  const folder = fieldFiles(files);
  const result = await verify(
    Object.keys(files).map((name) => join(folder, name)),
    { numericMode: 'safe-integer' },
  );
  if (!accepts) expect(result.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Field width'));
  expect(result.verified.includes('Canvas.get.clientWidth'), JSON.stringify(result)).toBe(accepts);
});

test.each([
  ['const props: Props = {}; props.at = s; Object.assign(props, s);', 's', true],
  ['const props: Props = s;', 's', false],
  ['const props: Props = {}; const alias = Object.assign(props, s);', 'alias', false],
])('distinguishes a copy from an alias in %s', async (setup, argument, safe) => {
  const result = await run({
    'main.ts': `type Point = { x: number; y: number };
type Props = { x?: unknown; y?: unknown; at?: Point };
/** @ensures result === true */
export function claim(p: Point): boolean { return typeof p.x === 'number'; }
export function change(s: Point, input: { x?: unknown }) {
  ${setup}
  Object.assign(props, input);
  return claim(${argument});
}
`,
  });
  if (safe) expect(result.verified, JSON.stringify(result.messages)).toContain('claim');
  else {
    expect(result.verified).not.toContain('claim');
    expect(result.messages.join()).toContain('Field x');
  }
});

test('checks a fresh literal result independently of other objects made with a spread', async () => {
  const result = await run({
    'main.ts': `type Point = { x: number; y: number };
/** @ensures Object.is(result.x, v) && Object.is(result.y, v) */
export const create = (v: number): Point => ({ x: v, y: v });
export function other(s: Point, input: Partial<Point>) {
  const props = { ...s, ...input };
  return props;
}
`,
  });
  expect(result.verified, JSON.stringify(result.messages)).toContain('create');
});

test('checks a cast in a literal returned directly', async () => {
  const result = await run({
    'main.ts': `type Point = { x: number; y: number };
/** @ensures typeof result.x === 'number' */
export const create = (v: number): Point => ({ x: 'wrong' as any, y: v });
`,
  });
  expect(result.verified).not.toContain('create');
  expect(result.messages.join()).toContain('Field x');
});

test.each([
  ['entries.length = 0', true],
  ["entries[0] = {target:new Canvas(), key:'width'}", false],
])('checks a restore helper that also runs %s (#2406)', async (change, accepts) => {
  const files = {
    'canvas.ts': `export class Canvas {
  constructor(public width = 300) {}
  /** @ensures result === this.width */
  get clientWidth(): number { return this.width; }
}`,
    'index.ts': `/// <reference lib="es2023.array" />
import { Canvas } from './canvas.js';
type Saved = { target: object; key: PropertyKey; descriptor?: PropertyDescriptor };
const restore = (properties: Saved[]): void => {
  for (const { target, key, descriptor } of properties.toReversed()) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
};
export default {
  setup(global: Record<string, unknown>, key: string) {
    const entries: Saved[] = [];
    try {
      entries.push({target:global, key, descriptor:Object.getOwnPropertyDescriptor(global,key)});
      const nav = global.navigator as object;
      entries.push({target:nav, key:'gpu'});
    } catch (error) {
      restore(entries);
      throw error;
    }
    return { teardown() { ${change}; restore(entries); entries.length = 0; } };
  }
};`,
  };
  const folder = fieldFiles(files);
  const result = await verify(
    Object.keys(files).map((name) => join(folder, name)),
    { numericMode: 'safe-integer' },
  );
  if (!accepts) expect(result.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Field width'));
  expect(result.verified.includes('Canvas.get.clientWidth'), JSON.stringify(result)).toBe(accepts);
});

test.each([
  ['/=', true],
  ['-=', true],
  ['|=', true],
  ['=', false],
  ['&&=', false],
] as const)('checks what an optional numeric operand stores through %s', async (op, ok) => {
  const r = await run({
    'main.ts': `interface Options {width?:number;resolution?:number}
 class Box implements Options {
 width=1;
 /** @ensures result */
 valid():boolean{return typeof this.width==='number';}
 }
 export function update(options:Options) {
 if(!options.width){
 options.width = 20;
 options.width ${op} options.resolution;
 }
 }
 export function run(box:Box){update(box);}`,
  });

  expect(r.verified.includes('Box.valid')).toBe(ok);
  expect(r.messages.join()).toMatch(ok ? /^$/ : /^Field width/);
});

// A getter can give a call another receiver, but the call still deletes a member or stores null (#3380).
test('a delete does not store the value used to look up the receiver', async () => {
  const result = await run({
    'main.ts': `
type Props = Record<string, any>;
/** @ensures stylesheet: implies(result, props.rel === "stylesheet") */
export function stylesheet(props: Props): boolean {
  return props.rel === 'stylesheet' && 'precedence' in props;
}
const map = new Map<object, Record<string, number>>();
function remove(container: object, key: string) {
  const bindings = map.get(container);
  if (bindings) delete bindings[key];
}
export function update(child: { e?: object }) {
  if (child.e) { const el = child.e; remove(el, "rel"); }
}`,
  });
  expect(result.verified, result.messages.join(' ')).toContain('stylesheet');
});

test.each([true, false])('a null store through a tested receiver requires a nullable field: %s', async (nullable) => {
  const result = await run({
    'main.ts': `
export class Block {
  n: number${nullable ? ' | null' : ''} = 0;
  /** @ensures result === true */
  ok(): boolean { return ${nullable ? 'this.n === null || ' : ''}typeof this.n === 'number'; }
}
function release(block: Block) { block.n = null; }
export function change(source: { block?: Block }) {
  if (source.block) release(source.block);
}`,
  });
  expect(result.verified.includes('Block.ok'), result.messages.join(' ')).toBe(nullable);
});

test('repeated writes compare receiver types once without hiding a mismatched value (#3133)', () => {
  const file = join(dir, 'receivers.ts');
  writeFileSync(
    file,
    `
interface Box { value: number }
interface Wide { value: number | string }
declare const box: Box;
const wide: Wide = box;
${'wide.value = 1;'.repeat(30)}
wide.value = 'bad';
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const box = checker.getTypeAtLocation(source.statements[0]!);
  const wide = checker.getTypeAtLocation(source.statements[1]!);
  const widen = vi.spyOn(checker, 'getWidenedType');
  const wrong = wrongStores(
    program,
    [source],
    (name) => name,
    (loc) => loc,
    new Map(),
    [],
    () => undefined,
  );
  const message = wrong(box, 'value');
  const calls = widen.mock.calls.filter(([input]) => input === wide);
  expect(message).toContain('another type');
  expect(calls.length).toBeLessThan(5);
});

const makePoint = `/** @ensures Object.is(result.x, x) */
export function makePoint(x: number, y: number): { x: number; y: number } {
  return { x, y };
}`;

test.each([
  ['Number.isFinite(x) && Number.isFinite(y)', true],
  ['Number.isFinite(y) && Number.isFinite(x)', true],
  ['Number.isSafeInteger(x) && Number.isSafeInteger(y)', true],
  ['Number.isFinite(x) || Number.isFinite(y)', false],
  ['Number.isFinite(y)', false],
  ['!Number.isFinite(x)', false],
  ['isFinite(x as number)', false],
])('a cast in a point literal after %s (#3392)', async (condition, safe) => {
  const helper = `export function point(params: Record<string, unknown>): { x: number; y: number } | null {
    const { x, y } = params;
    return ${condition} ? { x: x as number, y: y as number } : null;
  }`;
  const { verified, messages } = await run({ 'make.ts': makePoint, 'point.ts': helper }, ['make.ts', 'point.ts']);
  if (safe) expect(verified, messages.join('\n')).toContain('makePoint');
  else expect(messages).toContainEqual(expect.stringContaining('The cast to number hides it'));
});

const pointReader = `/** @ensures result === true */
export function read(p: { x: number; y: number }) { return typeof p.x === "number"; }`;

test.each([
  'return Number.isFinite(params.x) ? { x: params.x as number, y: 0 } : null;',
  'let { x } = params; return Number.isFinite(x) && (x = "not a number") ? { x: x as number, y: 0 } : null;',
  'const { x } = params; const Number = { isFinite: (_: unknown) => true }; return Number.isFinite(x) ? { x: x as number, y: 0 } : null;',
  'const { x } = params; return Number.isFinite(x) ? null : { x: x as number, y: 0 };',
  'const { x, y } = params; return Number.isFinite(y) ? { x: x as number, y: y as number } : null;',
])('unsafe point input still reaches the reader (#3392): %s', async (body) => {
  const helper = `export function point(params: Record<string, unknown>): { x: number; y: number } | null {
    ${body}
  }`;
  const { verified, messages } = await run({ 'read.ts': pointReader, 'point.ts': helper }, ['read.ts', 'point.ts']);
  expect(verified).not.toContain('read');
  expect(messages).toContainEqual(expect.stringContaining('Field x is given a value of another type'));
});

test.each(['', 'Number.isFinite = () => true;', 'Object.assign(Number, { isFinite: () => true });'])(
  'a finite guard requires the built-in function to be intact (#3392): %s',
  async (write) => {
    const helper = `export function point(params: Record<string, unknown>): { x: number; y: number } | null {
      const { x } = params;
      return Number.isFinite(x) ? { x: x as number, y: 0 } : null;
    }`;
    const files = { 'read.ts': pointReader, 'point.ts': helper, 'patch.ts': write };
    const result = await run(files, Object.keys(files));
    expect(result.verified.includes('read')).toBe(!write);
  },
);

// `ThisType<Shape>` has no member, so the mixin does not make a Shape the object of every other type.
test.each([
  ['', "function put(s: { other: string }) { s.other = 'a'; }", true],
  ['put(both as unknown as { other: string });', "function put(s: { other: string }) { s.other = 'a'; }", false],
  ['put(both);', 'function put(s: { other: unknown }) { s.other = null; }', false],
  ['put(both);', "function put(s: { label: string; other: unknown }) { s.other = 'a'; }", false],
])('follows an object with a mixin that says its this, with the use %s of %s (#3108)', async (use, put, safe) => {
  const { verified } = await run({
    'main.ts': `${shape('size = 1;')}
const mixin: { label: string } & ThisType<Shape> = { label: 'a' };
export const both = Object.assign(new Shape(), mixin);
export ${put}
${use}`,
  });
  expect(verified.includes('Shape.read')).toBe(safe);
});

// A cast to a generic class does not make the object one of every interface.
test.each([
  ["interface Css { width: string; color: string } export function put(s: Css) { s.width = 'a'; }", true],
  ["export function put(s: Tex<string>) { s.width = 'a'; }", false],
  ["interface Css { width?: string } export function put(s: Css) { s.width = 'a'; }", false],
  ["interface Css { source: number; width?: string } export function put(s: Css) { s.width = 'a'; }", false],
])('follows an object through a cast to a generic class and then %s (#3108)', async (put, safe) => {
  const { verified } = await run({
    'main.ts': `export class Rect {
  width: number = 0;
  /** @ensures result === true */
  read(): boolean { return typeof this.width === 'number'; }
}
class Tex<T> { source: number = 1; width?: T; }
interface Style { width?: number }
function use(s: Style | Tex<string>): void { const t = s as Tex<string>; t.source; }
use(new Rect());
${put}`,
  });
  expect(verified.includes('Rect.read')).toBe(safe);
});

const scheduleReader = `/** @ensures result === true */
export function read(r: { everySeconds: number }) { return typeof r.everySeconds === "number"; }`;

test.each([
  ['!Number.isSafeInteger(everySeconds) || (everySeconds as number) < 60 || !Number.isSafeInteger(interval)', true],
  ['!Number.isSafeInteger(interval) || !Number.isSafeInteger(everySeconds)', true],
  ['!Number.isSafeInteger(interval)', false],
  ['!Number.isSafeInteger(everySeconds) && (everySeconds as number) < 60', false],
  ['Number.isSafeInteger(everySeconds)', false],
  ['!Number.isFinite(everySeconds)', true],
  ['!Number.isSafeInteger(everySeconds) || false', true],
])('a scheduling interval after a throwing guard: %s', async (condition, safe) => {
  const helper = `export function decode(value: Record<string, unknown>): { everySeconds: number } {
    const everySeconds = value['everySeconds'];
    const interval = typeof everySeconds === 'number' ? everySeconds * 1000 : Number.NaN;
    if (${condition}) { throw new Error("invalid"); }
    return Object.freeze({ everySeconds: everySeconds as number });
  }`;
  const files = { 'read.ts': scheduleReader, 'decode.ts': helper };
  const result = await run(files, Object.keys(files));
  expect(result.verified.includes('read'), result.messages.join('\n')).toBe(safe);
  if (!safe) expect(result.messages).toContainEqual(expect.stringContaining('The cast to number hides it'));
});

test.each([
  ['const everySeconds = value.seconds;', 'void 0;', ''],
  ['let everySeconds = value.seconds;', 'throw new Error();', ''],
  ['const everySeconds = value.seconds;', 'throw new Error();', 'Number.isSafeInteger = () => true;'],
  [
    'const everySeconds = value.seconds;',
    'throw new Error();',
    'Object.assign(Number, { isSafeInteger: () => true });',
  ],
  [
    'const everySeconds = value.seconds; const Number = { isSafeInteger: (_: unknown) => true };',
    'throw new Error();',
    '',
  ],
])('a scheduling interval requires an immutable value and a reliable guard: %s %s %s', async (setup, action, patch) => {
  const helper = `export function decode(value: Record<string, unknown>): { everySeconds: number } {
    ${setup}
    if (!Number.isSafeInteger(everySeconds)) { ${action} }
    return Object.freeze({ everySeconds: everySeconds as number });
  }`;
  const files = { 'read.ts': scheduleReader, 'decode.ts': helper, 'patch.ts': patch };
  const result = await run(files, Object.keys(files));
  expect(result.verified).not.toContain('read');
});

test.each([
  ["req.header('Content-Type')", '', true],
  ["req.header('')", '', false],
  ['req.header(key)', '', false],
  ["req.header('Content-Type')", "name = '';", false],
  ["req.header('Content-Type')", "if (name === 'Content-Type') return {};", false],
  ['mixed(req, key)', '', false],
])('checks the reachable returns of an overloaded method for %s after %s', async (call, before, valid) => {
  const file = join(dir, `guarded${++index}.ts`);
  writeFileSync(
    file,
    `
    class RequestData {
      header(name: string): number
      header(): Record<string, number>
      header(name?: string) {
        ${before}
        if (name) { return 1 }
        return {}
      }
    }
    function mixed(req: RequestData, key: string): number {
      if (key) return req.header('Content-Type')
      return req.header('')
    }
    export class Lamp {
      f: number = 1
      fill(req: RequestData, key: string): void { this.f = ${call} }
      /** @ensures Object.is(result, this.f) */
      read(): number { return this.f }
    }
  `,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified.includes('Lamp.read')).toBe(valid);
  expect(diagnostics.some((d) => d.message.includes('but the function can return a value of type'))).toBe(!valid);
});

// TypeScript keeps the undefined of a shorter tuple in the type of `args[1]` after a test of the length.
test.each<[string, boolean, string?, string?, string?]>([
  ['if (args.length > 1) o.width = args[1];', true],
  ['if (args.length >= 2 && args[0]) { o.width = args[1]; }', true],
  ['o.width = args[1];', false],
  ['if (args.length > 0) o.width = args[1];', false],
  ['if (args.length > 1) {} else o.width = args[1];', false],
  ['if (args.length > 1 || args[0]) o.width = args[1];', false],
  ['if (args.length > 1) o.width = args[1];', false, '[Name, number?]'],
  ['if (args.length > 1) o.width = args[1];', false, '[Name, number]', 'width?: number'],
  ['if (args.length > 1) o.width = args[1];', false, '[Name, number]', 'width: number | undefined'],
  ['if (args.length > 1) { cut(args); o.width = args[1]; }', false],
  ['if (args.length > 1) o.width = args[1];', false, '[Name, number | string]'],
  ['if (args.length > 1) o.width = args[1];', false, undefined, undefined, "new (Tiling as any)(rect, 'a')"],
])(
  'reads the tuples that a test of the length leaves: %s %s %s %s %s (#3108)',
  async (body, safe, tuple, param, call) => {
    const { verified, messages } = await run({
      'main.ts': `export class Rect {
  width: number = 0;
  /** @ensures result === true */
  read(): boolean { return typeof this.width === 'number'; }
}
interface Options { width?: number | string }
class Name { name: string = ''; }
function cut(list: unknown[]): void { list.length = 1; }
export class Tiling {
  constructor(options?: Options);
  constructor(name: Name, ${param ?? 'width: number'});
  constructor(...args: [(Name | Options)?] | ${tuple ?? '[Name, number]'}) {
    const o: Options = args[0] instanceof Name ? {} : args[0] || {};
    ${body}
  }
}
const rect = new Rect();
export const tiling = ${call ?? 'new Tiling(rect)'};`,
    });
    expect(verified, messages.join()).toEqual(safe ? ['Rect.read'] : []);
    if (!safe) expect(messages.join()).toContain('Field width');
  },
);

test('Object.assign on a dictionary only invalidates a nested field when the dictionary can receive it (#2740)', async () => {
  const checkRoot = (comparison: string, change = '') =>
    fieldProject({
      'main.ts': `export function merge(target: Record<string, unknown>, extra: Record<string, unknown>): void {
  Object.assign(target, extra);
}
interface Input { root: string; store?: { id: string; folder?: string } }
/** @ensures fallback: input.store !== undefined || result ${comparison} input.root */
export function editRoot(input: Input): string {
  if (!input.store) return input.root;
  const { id, folder } = input.store;
  return folder ?? id;
}
${change}`,
    });
  expect((await checkRoot('===')).verified).toContain('editRoot');
  const wrong = await checkRoot('!==');
  expect(wrong.diagnostics).toContainEqual(
    expect.objectContaining({
      line: 5,
      clause: 'fallback',
      message: 'Postcondition failed',
      counterexample: expect.anything(),
    }),
  );
  const aliased = await checkRoot(
    '===',
    'export function change(input: Input) { if (input.store) merge(input.store, { id: 1 }); }',
  );
  expect(aliased.verified).not.toContain('editRoot');
  expect(aliased.diagnostics.some((d) => d.message.includes('Field store.id is given a value of another type'))).toBe(
    true,
  );
});

test.each([
  ['export function inspect(o: Record<string, string[]>, k: string) { const list = o[k]; return list.length; }', true],
  ['export function expose(r: Renderer) { const found: any = r.runners; return found; }', false],
  [
    'export function expose(r: Renderer, k: string) { const o: Record<string, Runners> = {runners:r.runners}; const found = o[k]; return found as any; }',
    false,
  ],
  [
    'export function expose(r: Renderer, k: string) { const o: Record<string, any> = r; const found = o[k]; return found; }',
    false,
  ],
])('a runner dictionary and a texture object (#3108): %s', async (use, safe) => {
  const result = await run({
    'main.ts': `import './renderer.js';
type Texture = { classId: number; format: number };
/** @ensures result === true */
export function claim(t: Texture): boolean { return typeof t.classId === 'number'; }`,
    'renderer.ts': `class Runner { constructor(public name: string) {} }
type Runners = { [key in "start"|"stop"]: Runner } & { [key: ({} & string) | ({} & symbol)]: Runner };
export class Renderer {
  readonly runners: Runners = Object.create(null) as Runners;
  add(...keys: string[]) { keys.forEach(k => { this.runners[k] = new Runner(k); }); }
  clear() { Object.values(this.runners).forEach(r => r.name = ""); }
}
${use}`,
  });
  expect(result.verified.includes('claim'), result.messages.join('\n')).toBe(safe);
});

test('a writer with a postcondition cannot store a string in a public number field', async () => {
  const { verified, messages } = await run({
    'main.ts': `${typed}/** @ensures p.x === 1 */
export function store(p: Point): void { p.x = 'a' as any; }`,
  });
  expect(verified).toEqual(['Point.second']);
  expect(messages).toEqual(expect.arrayContaining(inLine('\\d+ of main\\.ts')));
});

test('stop the store search before exhausting the type cache or heap', () => {
  const sizes = { assignable: 15_999_999, identity: 0, subtype: 0, strictSubtype: 0 };
  expect(() => checkStoreSpace(sizes, { heap_size_limit: 100, used_heap_size: 95 })).not.toThrow();
  expect(() => checkStoreSpace({ ...sizes, assignable: 16_000_000 })).toThrow(/assignable cache/);
  expect(() => checkStoreSpace(sizes, { heap_size_limit: 100, used_heap_size: 96 })).toThrow(/heap/);
});
