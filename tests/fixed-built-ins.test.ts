import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Built-ins, prototypes and methods count as fixed at run time. A statement that names what it changes is rejected.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-fixed-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(files: Record<string, string>) {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
const verified = async (files: Record<string, string>, isolated = false) =>
  (await verify(save(files), { isolated })).verified.toSorted();

const js = `/** @param {number} x
 * @returns {number}
 * @ensures result === x || x !== x */
export function same(x) { return x; }
/** @param {number} x
 * @returns {number}
 * @ensures result === Math.abs(x) || x !== x */
export function abs(x) { return Math.abs(x); }
/** @param {readonly number[]} xs
 * @returns {boolean}
 * @ensures result === true */
export function every(xs) { return xs.every((x) => true || x === 1); }
export class Counter {
  /** @returns {number}
   * @ensures result === 1 */
  next() { return 1; }
}
`;
const all = ['Counter.next', 'abs', 'every', 'same'];
const other = js.slice(js.indexOf('export class')).replace('Counter', 'Other');
const typed = (code: string) =>
  code.replaceAll(/\b(Math|Array\.prototype|Counter\.prototype|Counter|c)\b(?=[.[,);])(?!\.prototype)/g, '($1 as any)');
/** The names that verify with a statement in the same file, in another file, and with `--isolated`. */
const modes = async (statement: string) => {
  const code = `export const patch = (f, mine, key) => { ${statement} };\n`;
  const ts = `import { Counter } from './a.js';\nexport const c = new Counter();\n${typed(code).replace('f, mine, key', 'f: any, mine: any, key: any')}`;
  return {
    beside: await verified({ 'a.js': js, 'b.ts': ts, 'c.js': other }),
    isolated: await verified({ 'a.js': `${js}const c = new Counter();\n${code}` }, true),
  };
};

const forms = {
  assignment: (t: string, m: string) => `${t}.${m} = f;`,
  delete: (t: string, m: string) => `delete ${t}.${m};`,
  increment: (t: string, m: string) => `${t}.${m}++;`,
  'a literal key': (t: string, m: string) => `${t}['${m}'] = f;`,
  'a pattern': (t: string, m: string) => `[${t}.${m}] = mine;`,
  'Object.assign': (t: string, m: string) => `Object.assign(${t}, { ${m}: f });`,
  'Object.assign of a value': (t: string) => `Object.assign(${t}, mine);`,
  'Object.defineProperty': (t: string, m: string) => `Object.defineProperty(${t}, '${m}', { value: f });`,
  'Object.defineProperties': (t: string, m: string) => `Object.defineProperties(${t}, { ${m}: { value: f } });`,
  'Object.defineProperties of a value': (t: string) => `Object.defineProperties(${t}, mine);`,
  'Object.setPrototypeOf': (t: string) => `Object.setPrototypeOf(${t}, mine);`,
  'Reflect.set': (t: string, m: string) => `Reflect.set(${t}, '${m}', f);`,
  'Reflect.deleteProperty': (t: string, m: string) => `Reflect.deleteProperty(${t}, '${m}');`,
  'Reflect.defineProperty': (t: string, m: string) => `Reflect.defineProperty(${t}, '${m}', { value: f });`,
  'Reflect.setPrototypeOf': (t: string) => `Reflect.setPrototypeOf(${t}, mine);`,
};
describe.each([
  ['Math', 'abs', 'abs'],
  ['Array.prototype', 'every', 'every'],
  ['Counter.prototype', 'next', 'Counter.next'],
])('a change of %s', (target, member, user) => {
  test.each(Object.entries(forms))('%s', async (_, form) => {
    const { beside, isolated } = await modes(form(target, member));
    expect(beside).not.toContain(user);
    // Code that does not depend on it still verifies.
    expect(beside).toContain('same');
    expect(isolated).not.toContain(user);
  });
});

test.each([
  'Object.assign(Counter, mine);',
  'Object.setPrototypeOf(Counter, mine);',
  'Counter.prototype.__proto__ = mine;',
  'c.next = f;',
  'Object.assign(c, { next: f });',
  'return Object.assign(new Counter(), { next: f });',
])('a change of a class or an instance: %s', async (statement) => {
  const { beside, isolated } = await modes(statement);
  expect(beside).not.toContain('Counter.next');
  expect(beside).toContain('same');
  expect(isolated).not.toContain('Counter.next');
});

// `C.get` relies on `D.len`, `C.size` on a getter and `C.n` on a field.
const method = (name: string, ensures: string, body: string) =>
  `  /** @param {D} d\n   * @returns {number}\n   * @ensures ${ensures} */\n  ${name}(d) { return ${body}; }\n`;
const user = `import { D } from './d.js';
export class C {
${method('get', 'result === 1', 'd.len()')}${method('viaGetter', 'Object.is(result, d.n)', 'd.size')}${method('field', 'Object.is(result, d.n)', 'd.n')}}
export class Cart {}
`;
const used = `export class D {
  constructor() { this.n = 1; }
  /** @returns {number}
   * @ensures result === 1 */
  len() { return 1; }
  /** @returns {number} */
  get size() { return this.n; }
  /** @returns {number}
   * @ensures Object.is(result, this.n) */
  read() { return this.n; }
}
`;
const every = ['C.field', 'C.get', 'C.viaGetter', 'D.len', 'D.read'];
const patch = (imports: string, code: string) => `${imports}\nexport const patch = (mine, f) => { ${code} };\n`;
/** What verifies if a third file, or the one of the class that uses `D`, has the code. */
const beside = async (imports: string, code: string, dependencies: Record<string, string> = {}) => ({
  other: await verified({ 'a.js': user, 'd.js': used, 'p.js': patch(imports, code), ...dependencies }),
  same: await verified({ 'a.js': patch(imports, code) + user, 'd.js': used, ...dependencies }),
  isolated: await verified({ 'a.js': patch(imports, code) + user, 'd.js': used, ...dependencies }, true),
});

test.each([
  ["import { E } from './d.js';", 'E', { 'd.js': `${used}export { D as E };\n` }],
  ["import E from './d.js';", 'E', { 'd.js': `${used}export { D as default };\n` }],
  ["import * as d from './d.js';", 'd.E', { 'd.js': `${used}export { D as E };\n` }],
  ["import * as d from './d.js';", "d['D']", {}],
  ["import { E } from './i.js';", 'E', { 'i.js': "export { D as E } from './d.js';\n" }],
  ["import { D as E } from './d.js';", 'E', {}],
])('a class that is named by %s and %s', async (imports, name, dependencies) => {
  const code = `Object.assign(${name}.prototype, mine);`;
  const found = await beside(imports, code, dependencies as Record<string, string>);
  for (const names of Object.values(found)) expect(names).not.toContain('C.get');
  // Another class of the same module.
  const cart = {
    ...dependencies,
    'd.js': `${(dependencies as Record<string, string>)['d.js'] ?? used}export class Bag {}\n`,
  };
  const bag = await beside("import { Bag } from './d.js';", 'Object.assign(Bag.prototype, mine);', cart);
  expect(bag).toEqual({ other: every, same: every, isolated: every });
});

test('a class that is derived from the one that a method uses', async () => {
  const code = 'class Sub extends D {}\nclass Free { len() { return 2; } }\n';
  const imports = "import { D } from './d.js';\n" + code;
  expect((await beside(imports, 'Object.assign(Sub.prototype, mine);')).other).toEqual([]);
  expect((await beside(imports, 'Object.assign(Free.prototype, mine);')).other).toEqual(every);
});

test.each([
  "Object.defineProperty(D.prototype, 'n', { get: f });",
  'Object.defineProperties(D.prototype, { n: { get: f } });',
  "D.prototype.__defineGetter__('n', f);",
])('a field that becomes an accessor: %s', async (code) => {
  const { other, same, isolated } = await beside("import { D } from './d.js';", code);
  for (const names of [other, same, isolated]) expect(names).not.toContain('C.field');
  for (const names of [other, same]) expect(names).not.toContain('D.read');
  // The same change of another class.
  expect((await beside('', `class Cart {}\n${code.replace('D.', 'Cart.')}`)).other).toEqual(every);
});

test.each([
  "const cart = {}; Object.defineProperty(cart, 'size', { value: 3 });",
  "class Bag { constructor() { Object.defineProperty(this, 'size', { value: 3 }); } }",
  'class Bag { get size() { return 1; } } delete Bag.prototype.size;',
  "class Bag { get size() { return 1; } } Object.defineProperty(Bag.prototype, 'size', { value: 3 });",
  'f.size = 3;',
  'delete f.size;',
])('a getter of the same name in another object: %s', async (code) => {
  expect(await beside('', code)).toEqual({ other: every, same: every, isolated: every });
});

test('a change of `this.prototype` in a static block', async () => {
  const source = (code: string) =>
    js.replace('export class Counter {', `const mine = {};\nexport class Counter {\n  static { ${code} }`);
  for (const code of ['Object.assign(this.prototype, mine);', 'Object.defineProperties(this.prototype, mine);'])
    expect(await verified({ 'a.js': source(code) }, true), code).toEqual(['abs', 'every', 'same']);
  for (const code of ['this.prototype.isCounter = true;', 'Object.freeze(this.prototype);'])
    expect(await verified({ 'a.js': source(code) }, true), code).toEqual(all);
});

test('an object of the platform', async () => {
  const ok = `/** @ensures result === true */
export function ok(p: Performance): boolean { return Number.isFinite(p.now()); }
/** @ensures result === x || x !== x */
export function same(x: number): number { return x; }
const mock: { now: () => number } = { now: () => NaN };
`;
  const check = async (code: string) => {
    const files = save({ 'a.ts': `${ok}export const patch = () => { ${code} };\n` });
    const compilerOptions = { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] };
    return (await verify(files, { compilerOptions })).verified.toSorted();
  };
  for (const code of [
    'Object.assign(performance, { now: () => NaN });',
    'Object.assign(performance, mock);',
    'Object.assign(window.performance, mock);',
    'Object.assign(Performance.prototype, mock);',
    'Object.setPrototypeOf(performance, mock);',
  ])
    expect(await check(code), code).toEqual(['same']);
  expect(await check('const p = performance.now(); return Object.assign({}, mock, { p });')).toEqual(['ok', 'same']);
});

test('a script that declares its own name of the global object', async () => {
  const script = js.slice(0, js.indexOf('export class')).replaceAll('export ', '');
  for (const code of [
    'var window = window || {};\nwindow.Math = { abs: () => -1 };',
    "if (typeof global === 'undefined') { var global = {}; }\nglobal.Math.abs = () => -1;",
  ]) {
    expect(await verified({ 'a.js': `${script}${code}\n` }), code).not.toContain('abs');
    expect(await verified({ 'a.js': `${script}${code}\n` }, true), code).toEqual([]);
    const free = code.replace(/Math(\.abs)?/, 'app');
    expect(await verified({ 'a.js': `${script}${free}\n` }, true), free).toEqual(['abs', 'every', 'same']);
  }
});

test('a function of a script that is replaced through the global object', async () => {
  const module = js.slice(0, js.indexOf('/** @param {number} x\n * @returns {number}\n * @ensures result === Math'));
  const calls = module.replace('same(x) { return x; }', 'calls(x) { return same(x); }');
  const script = (module + calls).replaceAll('export ', '');
  for (const code of [
    'globalThis.same = () => 3;',
    '/** @type {any} */ const g = globalThis; g.same = Math.abs;',
    "const g = globalThis; Reflect.set(g, 'same', () => 3);",
    "globalThis['same'] = () => 3;",
    'Object.assign(globalThis, { same: () => 3 });',
    "Object.defineProperty(globalThis, 'same', { value: () => 3 });",
    "Reflect.set(globalThis, 'same', () => 3);",
  ]) {
    for (const isolated of [true, false]) {
      expect(await verified({ 'a.js': `${script}${code}\n` }, isolated), code).toEqual([]);
      // A function of a module is no property of the global object.
      expect(await verified({ 'a.js': `${module}${calls}${code}\n` }, isolated), code).toEqual(['calls', 'same']);
    }
  }
  for (const isolated of [true, false])
    expect(
      await verified({ 'a.js': `${script}globalThis.same = same;\nglobalThis.app = () => 3;\n` }, isolated),
    ).toEqual(['calls', 'same']);
});

test('a method that a class sets itself', async () => {
  for (const code of ['this.next = () => 2;', 'Object.assign(this, { next: () => 2 });']) {
    const source = js.replace('export class Counter {', `export class Counter {\n  constructor() { ${code} }`);
    expect(await verified({ 'a.js': source }), code).not.toContain('Counter.next');
    expect(await verified({ 'a.js': source }, true), code).toEqual(['abs', 'every', 'same']);
  }
});

test.each([
  // A marker or a constant on a prototype.
  'Counter.prototype.isCounter = true;',
  'Object.assign(Counter.prototype, { isCounter: true });',
  "Object.defineProperty(Counter.prototype, 'isCounter', { value: true });",
  "Object.defineProperty(Counter.prototype, 'label', { get: f });",
  // Ordinary data.
  'mine.count = 1;',
  'mine[key] = f;',
  'const counts = {}; Object.assign(counts, { next: 1 });',
  'Object.assign(mine, key);',
  'mine.String = f;',
  // Assumed not to change a built-in or a method: another name, a calculated key and a call.
  'const m = Math; mine.m = m;',
  'const w = globalThis; mine.w = w;',
  'Counter.prototype[key] = f;',
  'const p = Counter.prototype; p[key] = f;',
  'f(Math, Array, Counter.prototype);',
  'f.constructor(key)();',
])('keeps the proofs beside %s', async (statement) => {
  expect(await modes(statement)).toEqual({
    beside: ['Counter.next', 'Other.next', 'abs', 'every', 'same'],
    isolated: all,
  });
});

test.each([
  "(0, eval)('Math.abs = () => -1');",
  'const e = eval;',
  "Function('Math.abs = () => -1')();",
  "new Function('Math.abs = () => -1')();",
  'const F = Function;',
  'class F extends Function {}',
])('code that runs a text: %s', async (code) => {
  const { diagnostics } = await verify([save({ 'a.js': js + code })[0]!], { isolated: true });
  expect(diagnostics.map(({ message }) => message)).toEqual([
    expect.stringMatching(/^(?:eval|Function) is unsupported/),
  ]);
  expect(await verified({ 'a.js': js + code })).not.toContain('abs');
});

test('a derived initializer can overwrite a built-in in an isolated file', async () => {
  const source = (argument: string) => `class Same { constructor(/** @type {object} */ o) { return o; } }
class Derived extends Same { join = () => 'x'; }
new Derived(${argument});
/** @param {readonly string[]} xs
 * @returns {string}
 * @requires xs.length === 0
 * @ensures result === '' */
export function joined(xs) { return xs.join(','); }`;
  expect(await verified({ 'a.js': source('Array.prototype') }, true)).not.toContain('joined');
  expect(await verified({ 'a.js': source('{}') }, true)).toContain('joined');
  const fresh = source('Array.prototype').replace('return o;', 'this.option = o;');
  expect(await verified({ 'a.js': fresh }, true)).toContain('joined');
});

test('a direct Error alias in an imported file changes stack values (#2253)', async () => {
  const files = save({
    'a.ts': `import { where } from './set.js';
export class D {
  t: string = '';
  mark(): void { this.t = where(); }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}`,
    'set.ts': `const f: any = (_: any, sites: any) => sites;
export function where(): any {
  const E: any = Error;
  E.prepareStackTrace = f;
  return new Error('x').stack ?? '';
}`,
  });
  expect((await verify([files[0]!])).verified).not.toContain('D.ok');
});

test.each(['g.Math = { abs: () => -1 };', 'g.Math.abs = () => -1;', "Reflect.set(g, 'Math', { abs: () => -1 });"])(
  'an alias of the global object can replace a built-in: %s',
  async (write) => {
    const source = js + 'const g = globalThis; ' + write;
    expect(await verified({ 'a.js': source }, true)).not.toContain('abs');
  },
);

const symbolRealm = 'const realm = globalThis as typeof globalThis & { [key: symbol]: unknown };';
const size = `/** @ensures result >= 0 || Number.isNaN(result) */
export function size(value: number) { return Math.abs(value); }`;

test.each([
  'export function share(key: symbol, value: unknown) { SLOT realm[key] = value; }',
  'export function share(key: symbol, value: unknown) { const realm = globalThis as unknown as Record<symbol, unknown>; realm[key] = value; }',
  'function slot(name: string): symbol { return Symbol.for(name); } export function share() { SLOT const key = slot("app"); realm[key] = 1; }',
  'function slot(name: string): symbol { return Symbol.for(name); } export function share(key: symbol) { SLOT realm[key] = 1; } share(slot("app"));',
  'export function share() { SLOT const key = Symbol.for("app"); realm[key] = 1; }',
])('a symbol slot on the global object cannot replace Math or Number (#3371): %s', async (source) => {
  expect(await verified({ 'slots.ts': source.replace('SLOT', symbolRealm) + '\n' + size })).toContain('size');
});

test.each([
  'function share(key: string) { realm[key] = bad; }',
  'function share(key: string | symbol) { realm[key] = bad; }',
  'function share(key: any) { realm[key] = bad; }',
  'function share(key: symbol = "Math" as any) { realm[key] = bad; }',
  'function share(key: symbol) { key = "Math" as any; realm[key] = bad; }',
  'const key = "Math" as unknown as symbol; realm[key] = bad;',
  'realm[Symbol.iterator] = bad;',
  'function slot(): symbol { return Symbol.iterator; } const key = slot(); realm[key] = bad;',
  'function slot(): symbol { return Symbol.for("x"); } (slot as any) = () => "Math"; realm[slot()] = bad;',
  'function share(Symbol: any) { realm[Symbol.for("x")] = bad; }',
  'function share(key: symbol) { realm[key] = bad; } share(Symbol.iterator);',
  'function share(key: symbol) { realm[key] = bad; } share(...(["Math"] as any));',
  'const key = Symbol.toPrimitive; realm[key] = bad;',
  'Reflect.deleteProperty(realm, Symbol.toStringTag);',
  'function share(key: symbol) { realm[key].abs = bad.abs; }',
  'function share(key: symbol) { realm.Math[key] = bad; }',
  'function share(key: symbol) { realm[key] = bad; } share("Math" as any);',
  'function share(key: symbol) { realm[key] = bad; } realm.Math = bad;',
])('a symbol slot does not excuse other possible global mutations: %s', async (write) => {
  const source = `const realm: any = globalThis; const bad = { abs: () => -1 }; ${write}`;
  expect(await verified({ 'slots.ts': source + '\n' + size })).not.toContain('size');
});

test.each([
  ['"app:"', true],
  ['start', true],
  ['"Symbol."', false],
  ['"Symbol.iterator"', false],
  ['""', false],
])('a global cleanup prefix %s excludes well-known symbols: %s', async (prefix, safe) => {
  const source = `export function clear(prefix = "") {
    const start = \`@app/\${prefix}\`;
    ${symbolRealm}
    for (const key of Object.getOwnPropertySymbols(realm)) {
      if (key.description?.startsWith(${prefix})) Reflect.deleteProperty(realm, key);
    }
  }`;
  expect((await verified({ 'slots.ts': source + '\n' + size })).includes('size')).toBe(safe);
});

test('an application can initialize a shared symbol slot without a cast', async () => {
  const source = `
const stateKey = Symbol.for('example.state');
const scope: typeof globalThis & { [stateKey]?: { count: number } } = globalThis;
const state = (scope[stateKey] ??= { count: 0 });
export function current(): number { return state.count; }
${size}`;
  expect(await verified({ 'state.ts': source })).toContain('size');
});

test.each(['(globalThis as any)', '(globalThis as unknown as Record<PropertyKey, unknown>)'])(
  'computed writes directly through %s',
  async (realm) => {
    const source = (type: string) => `
export function share(key: ${type}) { ${realm}[key] = { abs: () => -1 }; }
${size}`;
    const good = await verify(save({ 'slots.ts': source('symbol') }));
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('size');
    for (const type of ['string', 'symbol | string', 'any']) {
      const bad = await verify(save({ 'slots.ts': source(type) }));
      expect(bad.verified).not.toContain('size');
      expect(bad.diagnostics.map((d) => d.message).join(' ')).toContain('may replace globalThis');
    }
  },
);

test.each([
  ['"app"', true],
  ['"Math"', false],
  ['"Math" as unknown as symbol', false],
  ['Symbol.for("app")', true],
  ['Symbol.iterator', false],
])('a direct global write with a constant key %s preserves built-ins: %s', async (key, safe) => {
  const source = `const key = ${key}; (globalThis as any)[key] = { abs: () => -1 };\n${size}`;
  expect((await verified({ 'constant.ts': source })).includes('size')).toBe(safe);
});
