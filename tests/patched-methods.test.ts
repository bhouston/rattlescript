import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Programs that replace a method or a built-in, or that give the name of a built-in another meaning.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-patched-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(source: string) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.js'), source);
  const { verified, diagnostics } = await verify([join(folder, 'a.js')], { isolated: true });
  return { verified, message: diagnostics[0]?.message };
}

const shadowed = expect.stringContaining('Shadowed intrinsics are unsupported');
const method = `class Q {
  /** @returns {number}
   * @ensures result === 1 */
  a() { return 1; }
}
`;

/** Whether the program makes the method return something else, when it runs as a script. */
const breaks = (source: string) => runInNewContext(`${source}\nnew Q().a() !== 1`, { require: () => ({}) }) as boolean;

const write = (type: string) => `/** @param {${type}} m
 * @param {string} k
 * @param {any} f */
function set(m, k, f) { m[k] = f; }
`;

test.each([
  ['/** @typedef {Q} Array */\n' + write('Array'), shadowed],
  [write('Array').replace('/**', '/** @template {Q} Array\n *'), shadowed],
  ["/** @import { Q as Array } from './b.js' */\n" + write('Array'), shadowed],
])('a comment cannot declare the type Array: %s', async (code, message) => {
  const source = `${method + code}set(Q.prototype, 'a', () => 2);`;
  expect(breaks(source)).toBe(true);
  expect(await check(source)).toEqual({ verified: [], message });
});

test.each([
  '/** @typedef {Q} Array */',
  '/** @enum {Q} */ const Array = { one: Q.prototype };',
  "const { Q: Array } = require('./b.js');",
  'const Array = Q;',
])('a local declaration may give the type of a parameter another meaning: %s', async (local) => {
  const code = `${method}function other() {\n${local}\n${write('Array')}set(Q.prototype, 'a', () => 2);\n}\nother();`;
  expect(breaks(code)).toBe(true);
  expect(await check(code)).toEqual({ verified: [], message: shadowed });
});

test.each(['\\u004fbject.assign(Q.prototype, { a: () => 2 });', "\\u0052eflect.set(Q.prototype, 'a', () => 2);"])(
  'sees the call behind another spelling: %s',
  async (code) => {
    expect(breaks(method + code)).toBe(true);
    expect(await check(method + code)).toEqual({
      verified: [],
      message: 'Q.a may be replaced: a.js writes a property a',
    });
  },
);

test.each([
  '/** @enum {Q} */\nexports.Array = { one: Q.prototype };',
  '/** @enum {Q} */\nmodule.exports.Array = { one: Q.prototype };',
  '/** @typedef {Q} */\nexports.Array;',
])('a comment can take the name of a type from the code below it: %s', async (code) => {
  const source = `const module = { exports: {} }, { exports } = module;\n${method + code}\n${write('Array')}`;
  const patch = "set(Q.prototype, 'a', () => 2);";
  expect(breaks(source + patch)).toBe(true);
  expect(await check(`${method + code}\n${write('Array')}${patch}`)).toEqual({ verified: [], message: shadowed });
  const kind = `${method + code.replace('.Array', '.Kind')}\n${write('Array')}`;
  expect(await check(kind)).toEqual({ verified: ['Q.a'], message: undefined });
});

test.each(['/** @enum {string} */\nexports.int = { a: "a" };', '/** @typedef {string} */\nfunction int() {}'])(
  'a comment can take the name of a numeric type from the code below it: %s',
  async (code) => {
    const m =
      '\n/** @param {int} n\n * @returns {boolean}\n * @ensures result === true */\nfunction m(n) { return Number.isInteger(n); }';
    expect(await check(code + m)).toEqual({
      verified: [],
      message: 'Shadowed numeric type int is unsupported in isolated mode',
    });
    expect(await check(code.replace('int', 'Kind') + m)).toEqual({ verified: ['m'], message: undefined });
  },
);

test.each([
  'function patch(q, f) { with (q) { a = f; } }\npatch(Q.prototype, () => 2);',
  'function patch(q, a) { with (q) { var a = () => 2; } }\npatch(Q.prototype);',
])('rejects a file with a with statement: %s', async (code) => {
  expect(breaks(method + code)).toBe(true);
  expect(await check(method + code)).toEqual({
    verified: [],
    message:
      'with is unsupported, because any name in it may be a field of the object. Write the object before each field, as in p.x',
  });
  const variable = 'function patch(q, f) { { let a; a = f; } }\npatch(Q.prototype, () => 2);';
  expect(await check(method + variable)).toEqual({ verified: ['Q.a'], message: undefined });
});

const list = (field: string, code: string) => `class L {
  constructor() {
    ${field}
  }
  /** @returns {number}
   * @ensures Object.is(result, this.items.length) */
  n() { return this.items.length; }
}
${code}`;
const getter = '{ get length() { return Math.random(); } }';

test.each([
  ['this.items = [];', `const l = new L(); l.items = ${getter};`],
  ['this.items = [];', `class Weird { get length() { return Math.random(); } }\nnew L().items = new Weird();`],
  ['/** @type {Array<number>} */\nthis.items = [];', `new L().items = ${getter};`],
  ['/** @type {Array<L>} */\nthis.items = [];', `Object.assign(new L(), { items: ${getter} });`],
  ['this.items = [];', `Object . assign(new L(), { items: ${getter} });`],
  ['this.items = [];', `Reflect.set(new L(), 'items', ${getter});`],
  ['this.items = [];', `Reflect.set({}, 'items', ${getter}, new L());`],
  ['/** @type {Array<number>} */\nthis.items = [];', `Reflect.set(new L(), 'items', ${getter});`],
  ['this.items = [];', `new L().items = new (class { get length() { return Math.random(); } })();`],
  ['this.items = [];', `const W = class { get length() { return 1; } }; new L().items = new W();`],
  ['this.items = [];', `function make() { class W { get length() { return 1; } } new L().items = new W(); }`],
])('rejects an object in place of an array (%s %s)', async (field, code) => {
  const { verified, message } = await check(list(field, code));
  expect(verified).toEqual([]);
  expect(message).toMatch(/^Field items is (?:an array|declared as Array<\w+>) but holds /);
});

test('accepts an array that a call stores, and a built-in whose name another function uses', async () => {
  const code = `function other(Array) {}
const l = new L();
l.items = new Array();
Reflect.set(l, 'items', [1]);
Object . assign(l, { items: [2] });
l.other = new (class {})();
const copy = [l.items];
for (const x of l.items);`;
  expect(await check(list('this.items = [];', code))).toEqual({ verified: ['L.n'], message: undefined });
});

test('accepts an array and a value of unknown type in an array field, and rejects null', async () => {
  const code = 'function fill(data, value) { data.items = [1]; data.items = value; }';
  expect(await check(list('this.items = [];', code))).toEqual({ verified: ['L.n'], message: undefined });
  const { verified, message } = await check(list('this.items = [];', 'new L().items = null;'));
  expect(verified).toEqual([]);
  expect(message).toContain("Type 'null' is not assignable to type 'any[]'");
});

const text = `/** @param {int} n
 * @returns {string}
 * @requires n === 7
 * @ensures result === "7" */
function m(n) { return String(n); }
`;
/** The result of the function after the program has run as a script. */
function run(source: string, call: string) {
  const names = 'var window = this, self = this, global = this, frames = this;';
  return runInNewContext(`${names}\n${source}\n${call}`) as unknown;
}
test.each([
  'window.String = () => "x";',
  'self["String"] = () => "x";',
  'Object.assign(global, { String: () => "x" });',
  'Object.defineProperties(self, { String: { value: () => "x" } });',
  'Reflect.set(window, "String", () => "x");',
  'window.__defineGetter__("String", () => () => "x");',
  // A property, or a name in another scope, says nothing about the global object.
  'const options = { window: {} };\nwindow.String = () => "x";',
  'function other() { const window = {}; }\nwindow.String = () => "x";',
  '\\u004fbject.assign(window, { String: () => "x" });',
])('sees a built-in replaced through the global object: %s', async (code) => {
  expect(run(text + code, 'm(7)')).toBe('x');
  expect(await check(text + code)).toEqual({ verified: [], message: shadowed });
});

test.each([
  'exports.Map = 1; module.exports.Set = 2;',
  'class Types { constructor() { this.String = 1; } }',
  'const names = {}; names.String = 1;',
  'const w = window; w.title = "x";',
  'function count(list, k) { list[k] = window.innerWidth; }',
  'const kind = Token.Number; if (typeof window !== "undefined") start();',
  'function Point(o) { for (const k in o) this[k] = o[k]; }',
  'var parent = 1; function put(o, k) { o[k] = parent; }',
  'const options = { window: {} }; options.window.String = 1;',
  'function other(k) { const window = {}; window.String = 1; window[k] = 2; }',
  'function other(node, cache, k) { const { parent: p, top: t } = node; cache[k] = p + t; }',
  'class C { #m = {}; #list = []; #n = 0; set(k, v) { this.#m.String = v; this.#m[k] = v; this.#list[this.#n] = v; } }',
  'const w = new Object(); w.String = 1;',
  'let w = {}; (w) = {}; w.String = 1;',
  '\\u004fbject.assign({}, { String: 1 });',
  'function wrap(f, list, k) { list[k] = 1; return f.apply(this, list); }',
])('accepts a file that does not replace a built-in: %s', async (code) => {
  expect(await check(text + code)).toEqual({ verified: ['m'], message: undefined });
});

test.each([
  'function other(context, f) { var Array = context.Array; String.prototype.at = f; }',
  'function other(context, f) { var Array = context.Array; String = f; }',
  'function other(f, Array = (String = f)) {}',
  'function other(f) { var undefined = (window.String = f); }',
])('a local name of one built-in does not hide a write to another: %s', async (code) => {
  expect(await check(text + code)).toEqual({ verified: [], message: shadowed });
});

test.each(['Q.prototype.a as any', 'Q.prototype.a satisfies any', '<any>Q.prototype.a'])(
  'sees a write to a method behind a type: %s',
  async (target) => {
    const file = join(dir, `${++index}.ts`);
    const source = 'export class Q {\n  /** @ensures result === 1 */\n  a(): number { return 1; }\n}\n';
    writeFileSync(file, `${source}(${target}) = () => 2;`);
    expect((await verify([file])).verified).toEqual([]);
    writeFileSync(file, source);
    expect((await verify([file])).verified).toEqual(['Q.a']);
  },
);

// Node and bundlers load `c.js` for each of these imports, and TypeScript finds no file for them.
test.each(["'./c.js?x'", "'./c.js#x'", "'./%63.js'", '`./c.js?v=${1}`', "'./d.js?x'"])(
  'reads the file that %s loads for what it changes',
  async (name) => {
    const checked = `import { Q } from './q.js';
export const load = () => import(${name});
export class R extends Q {
  /** @returns {number}
   * @ensures result === 1 */
  b() { return this.a(); }
  /** @param {number} x
   * @returns {number}
   * @ensures result !== result || result >= 0 */
  c(x) { return Math.abs(x); }
}
`;
    const files = async (change: string) => {
      const folder = join(dir, String(++index));
      mkdirSync(folder);
      const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
      write('q.js', 'export ' + method);
      write('b.js', checked);
      write('c.js', `import { Q } from './q.js';\n${change}\nexport default 1;\n`);
      write('d.js', "import './c.js?y';\nexport default 1;\n");
      const { verified } = await verify([join(folder, 'b.js'), join(folder, 'q.js')]);
      return verified.toSorted();
    };
    expect(await files('export const q = new Q();')).toEqual(['Q.a', 'R.b', 'R.c']);
    expect(await files('Math.abs = () => -1;')).not.toContain('R.c');
    expect(await files('Q.prototype.a = () => 2;')).toEqual(['R.c']);
    expect(await files('export class S extends Q { a() { return 2; } }')).not.toContain('R.b');
  },
);

test('a script behind an import with a query counts as connected', async () => {
  const files = async (name: string, change: string, use = 'patch(new Q());') => {
    const folder = join(dir, String(++index));
    mkdirSync(folder);
    const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
    write('package.json', '{ "name": "own", "type": "module", "exports": "./*", "imports": { "#lib/*": "./*" } }');
    write('q.js', `export ${method}`);
    write(
      'b.js',
      `import { patch } from '${name}';\nimport { Q } from './q.js';\nexport const run = () => { ${use} };\n`,
    );
    write('c.js', change);
    return (await verify([join(folder, 'b.js'), join(folder, 'q.js')])).verified;
  };
  const harmless = 'export function patch(o) { return o; }';
  // Only the call tells what `o` is, so a file that no import connects is assumed not to do this.
  const parameter = '/** @param {any} o */\nexport function patch(o) { o.a = () => 2; }';
  for (const name of ['./c.js?x', '#lib/c.js?x', '#lib/c.js#x']) {
    expect(await files(name, harmless), name).toEqual(['Q.a']);
    expect(await files(name, parameter), name).toEqual([]);
  }
  // `q.js` is connected only through the script.
  const passes = "import { Q } from './q.js';\nexport const patch = (o = Q) => { o.prototype.a = () => 2; };\npatch();";
  expect(await files('./c.js?x', passes, '')).toEqual([]);
  // Two files that share only a script.
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
  write('q.js', `import { box } from './box.js?x';\nexport ${method}export const put = () => box.push(Q);\n`);
  write('b.js', "import './patch.js?x';\n");
  write('patch.js', "import { box } from './box.js?x';\nconst [o] = box;\no.prototype.a = () => 2;\n");
  write('box.js', '/** @type {any[]} */\nexport const box = [];\n');
  expect((await verify([join(folder, 'q.js'), join(folder, 'b.js')])).verified).toEqual([]);
  // No import loads a text.
  expect(await files('./d.js', "import { Q } from './q.js';\nQ.prototype.a = () => 2;", "return './c.js?x';")).toEqual([
    'Q.a',
  ]);
});

test('an import of only types from a script with a query runs it', async () => {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
  write('m.d.ts', "declare module '*?x' {\n  export type T = number;\n}\n");
  for (const [change, verified] of [
    ['', ['f']],
    ["new Function('Math.abs = () => -1')();", []],
  ] as const) {
    write('c.ts', `export type T = number;\n${change}\n`);
    write(
      'b.ts',
      `import { type T } from '#lib/c.ts?x';
export type U = T;
/** @ensures result >= 0 */
export function f(x: number): number { return Math.abs(x > 0 ? x : 0); }
`,
    );
    write('package.json', '{ "type": "module", "imports": { "#lib/*": "./*" } }');
    expect((await verify([join(folder, 'b.ts'), join(folder, 'm.d.ts')])).verified).toEqual(verified);
  }
});

test('a file that runs because of an import of a type connects the files that it loads', async () => {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
  write(
    'q.ts',
    `export class Q {
  n = 0;
  /** @ensures result >= 0 */
  get(): number { return 1; }
}
`,
  );
  write('p.ts', 'export function change(K: any): void { K.prototype.get = () => -1; }\n');
  write('t.ts', "import { change } from './p.ts';\nimport { Q } from './q.ts';\nexport type T = number;\nchange(Q);\n");
  const uses = async (start: string) => {
    write(
      'b.ts',
      `${start}
/** @ensures result === 1 */
export function one(a: T): number { return 1; }
`,
    );
    const compilerOptions = { allowImportingTsExtensions: true, noEmit: true };
    return (await verify([join(folder, 'b.ts'), join(folder, 'q.ts')], { compilerOptions })).verified;
  };
  expect(await uses("import { type T } from './t.ts';")).toEqual(['one']);
  // Nothing loads the file.
  expect(await uses("import type { T } from './t.ts';")).toEqual(['one', 'Q.get']);
  // Two files that share only the types of a third are not connected.
  write('t.ts', 'export type T = number;\n');
  write(
    'q.ts',
    `import { type T } from './t.ts';
export class Q {
  n: T = 0;
  /** @ensures result >= 0 */
  get(): number { return 1; }
}
`,
  );
  const other =
    'class Other { get: () => number = () => 1; }\nexport function setup(o: Other): void { o.get = () => 2; }';
  expect(await uses(`import { type T } from './t.ts';\n${other}`)).toContain('Q.get');
});

// `f` calls the checked method `User.use` with an object on which `m.add` was stored.
const bounds = `export class Bounds {
  size = 1;
  /** @ensures Object.is(result, this.size) */
  add(): number { return this.size; }
}
export class User {
  n = 1;
  /** @ensures Object.is(result, b.size) */
  use(b: Bounds): number { return b.add(); }
}
export const use = (b: Bounds) => new User().use(b);
`;
async function usesAdd(code: string) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.ts'), `import { f } from './m.js';\nexport const keep = f;\n${bounds}`);
  writeFileSync(
    join(folder, 'm.ts'),
    `import { Bounds, use } from './a.js';\nexport const all = [Bounds, use];\n${code}\n`,
  );
  const { verified } = await verify([join(folder, 'a.ts')], { contractsOnly: true });
  return verified.includes('User.use');
}

test.each(['[1, 1]', '{ src: 1 }', "'lighter'", '1', '[1, 1] as const'])(
  'plain data in a constant with an object literal replaces no method: %s',
  async (value) => {
    const f = (data: string) =>
      `export function f() { const m: Record<string, unknown> = {}; m.add = ${data}; return m; }`;
    expect(await usesAdd(f(value))).toBe(true);
    expect(await usesAdd(f('() => 5'))).toBe(false);
  },
);

const optional = 'const m: { size: number; add?: () => number } = { size: 1 };';
test.each([
  // A function, in an object that takes the place of an instance or of a prototype.
  [
    'returned',
    `const g = () => { ${optional} m.add = () => 5; return m as Bounds; }; export const f = () => use(g());`,
  ],
  ['passed on', `export function f() { ${optional} m.add = () => 5; return use(m as Bounds); }`],
  [
    'stored',
    `const all: Bounds[] = []; export function f() { ${optional} m.add = () => 5; all.push(m as Bounds); return use(all[0]!); }`,
  ],
  [
    'a prototype',
    `export function f() { ${optional} m.add = () => 5; const b = new Bounds(); Object.setPrototypeOf(b, m); return use(b); }`,
  ],
  [
    'in Object.assign',
    `export function f() { ${optional} m.add = () => 5; const b = new Bounds(); Object.assign(b, m); return use(b); }`,
  ],
  [
    'with a prototype',
    `export function f() { const m = { __proto__: Bounds.prototype, size: 1 } as any; m.add = () => 5; return use(m); }`,
  ],
  // A name that can stand for a function.
  ['a named value', `const five = () => 5; export function f() { ${optional} m.add = five; return use(m as Bounds); }`],
  // The object of the store is not the literal.
  [
    'holds an instance',
    'export function f() { const m = { b: new Bounds() }; m.b.add = [5] as any; return use(m.b); }',
  ],
  [
    'another constant',
    'const b = new Bounds(); export function f() { const m = b; m.add = [5] as any; return use(m); }',
  ],
  ['a parameter', 'const m = {}; export function f(m: Bounds) { m.add = [5] as any; return use(m); }'],
  ['a pattern', 'export function f() { const { m } = { m: new Bounds() }; m.add = [5] as any; return use(m); }'],
])('a store on an object that can stand for an instance counts: %s', async (_, code) => {
  expect(await usesAdd(code)).toBe(false);
});
