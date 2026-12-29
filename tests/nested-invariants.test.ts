import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-nested-invariants-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(text: string, isolated = true) {
  const path = join(directory, `f${++count}.js`);
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}
/** Check the first files, with the others next to them. */
async function checkFiles(files: Record<string, string>, checked: string[], isolated = true) {
  const folder = mkdtempSync(join(directory, 'files-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return verify(
    checked.map((name) => join(folder, name)),
    { isolated, numericMode: 'float64' },
  );
}

type Method = { name?: string; params?: Record<string, string>; requires?: string; body: string };
const method = ({ name = 'm', params = {}, requires = 'true', body }: Method) => `
  /**${Object.entries(params)
    .map(([param, type]) => `\n   * @param {${type}} ${param}`)
    .join('')}
   * @returns {number}
   * @requires ${requires}
   * @ensures true */
  ${name}(${Object.keys(params).join()}) { ${body} return 1; }`;
const inner = (members = '') => `export class Inner {
  constructor() { this.n = 0; this.other = 0; }${members}
}
`;
type Outer = { invariant?: string; value?: string; param?: string; members?: string };
const outer = ({ invariant = 'this.k.n <= 5', value = 'new Inner()', param = '', members = '' }: Outer = {}) => `
/** @invariant ${invariant} */
export class Outer {
  constructor(${param}) {
    /** @type {Inner} */
    this.k = ${value};
    this.max = 5;
  }${members}
}
`;
const user = (m: Method, name = 'User', init = 'this.u = 0;') => `
export class ${name} {
  constructor() { ${init} }${method(m)}
}
`;
const [v, b] = [{ v: 'number' }, { b: 'Inner' }];
const broken = expect.stringContaining('This can break the invariant of another Outer, ');

describe('an invariant that reads a field of another object', () => {
  test.each<[string, string, string]>([
    ['a method of another class', inner() + outer() + user({ params: b, body: 'b.n = 100;' }), 'User.m'],
    ['a method of the inner class', inner(method({ params: v, body: 'this.n = v;' })) + outer(), 'Inner.m'],
    [
      'a called method',
      inner('\n  /** @param {number} v */\n  low(v) { this.n = v; }') +
        outer() +
        user({ params: b, body: 'b.low(100);' }),
      'User.m',
    ],
    [
      'an object of a subclass',
      inner() +
        'export class Sub extends Inner { constructor() { super(); this.s = 0; } }\n' +
        outer() +
        user({ params: { b: 'Sub' }, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'an invariant with a getter of its class',
      inner() +
        outer({ invariant: 'this.kn <= 5', members: '\n  get kn() { return this.k.n; }' }) +
        user({ params: b, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'an invariant with a getter of the inner class',
      inner('\n  get size() { return this.n; }') +
        outer({ invariant: 'this.k.size <= 5' }) +
        user({ params: b, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'a method of the class with a parameter',
      inner() + outer({ members: method({ params: { ...v, ...b }, requires: 'v <= 9', body: 'b.n = v;' }) }),
      'Outer.m',
    ],
    [
      'a method that compares the inner object with a field of its own',
      inner() +
        outer({
          invariant: 'this.k.n <= this.max',
          members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
        }),
      'Outer.m',
    ],
    [
      'an inner object that two objects can share',
      inner() +
        outer({
          invariant: 'this.k.n <= this.max',
          value: 'k',
          param: '/** @type {Inner} */ k',
          members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
        }),
      'Outer.m',
    ],
  ])('can be broken by %s', async (_, text, name) => {
    for (const isolated of [true, false]) {
      const { verified, diagnostics } = await check(text, isolated);
      expect(verified).not.toContain(name);
      // The method `low` has no contract, so in a check of the file its store stops the use of the invariant.
      const outside = !isolated && text.includes('low(v)');
      expect(diagnostics.map(({ message }) => message)).toContainEqual(
        outside ? expect.stringContaining('Cannot use the invariant of Outer, because field n is changed') : broken,
      );
    }
  });

  const middle = `export class Middle {
  constructor() {
    /** @type {Inner} */
    this.q = new Inner();
    this.w = 0;
  }
  get size() { return this.q.n; }
}
`;
  const byGetter = outer({ invariant: 'this.k.size <= 5', value: 'new Middle()' }).replace('{Inner}', '{Middle}');
  test.each<[string, string]>([
    ['the innermost object', user({ params: b, body: 'b.n = 100;' })],
    ['the object with the getter', user({ params: { b: 'Middle' }, body: 'b.q.n = 100;' })],
  ])('can be broken through a getter of a nested object by a write to %s', async (_, writer) => {
    const { verified, diagnostics } = await check(inner() + middle + byGetter + writer);
    expect(verified).not.toContain('User.m');
    expect(diagnostics.map(({ message }) => message)).toContainEqual(broken);
  });

  test('can be broken through an interface with an optional member', async () => {
    const code = `export interface Like { n: number; z?: number }
export class Inner { n: number; y: number; constructor() { this.n = 0; this.y = 0; } }
/** @invariant this.k.n <= 5 */
export class Outer { k: Inner; constructor() { this.k = new Inner(); } }
export class User {
  u: number;
  constructor() { this.u = 0; }
  /** @requires true
   * @ensures true */
  m(b: Like): number { b.n = VALUE; return 1; }
}
`;
    const names = async (value: string) =>
      (await checkFiles({ 'a.ts': code.replace('VALUE', value) }, ['a.ts'], false)).verified;
    expect(await names('100')).not.toContain('User.m');
    expect(await names('1')).toContain('User.m');
  });

  test.each([
    ['user.js', ['user.js', 'outer.js']],
    ['user.js', ['outer.js', 'user.js']],
    ['importer.js', ['importer.js']],
    ['loader.js', ['loader.js']],
  ])('looks for the class in every file of the run and its imports: %s in %s', async (name, checked) => {
    const writer = "import { Inner } from './inner.js';" + user({ params: b, body: 'b.n = 100;' });
    const files = {
      'inner.js': inner(),
      'outer.js': "import { Inner } from './inner.js';" + outer(),
      'index.js': "export { Outer } from './outer.js';",
      'user.js': writer,
      'importer.js': writer + "export { Outer } from './index.js';",
      'loader.js': writer + "export const load = () => /[/*]/.test('a') && import('./index.js');",
    };
    expect(Object.keys(files)).toContain(name);
    for (const isolated of [true, false])
      expect((await checkFiles(files, checked, isolated)).verified).not.toContain('User.m');
    expect((await checkFiles(files, ['user.js'])).verified).toContain('User.m');
  });

  test.each([
    ['the checked file', "/** @import { Inner } from './both.js' */\n"],
    ['a file that it imports', "import { Inner } from './inner.js';\nimport './next.js';\n"],
  ])('looks for the class in a file that only JSDoc of %s imports', async (_, start) => {
    const files = (value: number) => ({
      'inner.js': inner(),
      'outer.js': "import { Inner } from './inner.js';\n" + outer(),
      'both.js': inner() + outer(),
      'next.js': "/** @import { Outer } from './outer.js' */\nexport const next = 1;\n",
      'user.js': start + user({ params: b, body: `b.n = ${value};` }),
    });
    for (const isolated of [true, false]) {
      expect((await checkFiles(files(100), ['user.js'], isolated)).verified).not.toContain('User.m');
      expect((await checkFiles(files(5), ['user.js'], isolated)).verified).toContain('User.m');
    }
  });

  test.each(["'./outer.js?x'", "'./outer.js#x'", "'./outer.js?x#y'", "'./%6futer.js'", '`./outer.js?v=${v}`'])(
    'looks for the class in the file that %s loads',
    async (name) => {
      const files = (value: number) => ({
        'inner.js': inner(),
        'outer.js': "import { Inner } from './inner.js';\n" + outer(),
        'user.js':
          "import { Inner } from './inner.js';\n" +
          user({ params: b, body: `b.n = ${value};` }) +
          `export const load = (v) => import(${name});\n`,
      });
      for (const isolated of [true, false]) {
        expect((await checkFiles(files(100), ['user.js'], isolated)).verified).not.toContain('User.m');
        // Its constructor sets the field, so an ordinary check has to check it too.
        const checked = isolated ? ['user.js'] : ['user.js', 'outer.js'];
        expect((await checkFiles(files(5), checked, isolated)).verified).toContain('User.m');
      }
    },
  );

  test.each([
    ["import(new URL('outer.js', import.meta.url))", {}],
    ["import('#outer')", { imports: { '#outer': './outer.js' } }],
    ["import('own')", { name: 'own', exports: './outer.js' }],
  ])('looks for the class in the file that %s loads', async (load, pack) => {
    const files = (value: number) => ({
      'package.json': JSON.stringify({ type: 'module', ...pack }),
      'inner.js': inner(),
      'outer.js': "import { Inner } from './inner.js';\n" + outer(),
      'user.js':
        "import { Inner } from './inner.js';\n" +
        user({ params: b, body: `b.n = ${value};` }) +
        `export const load = () => ${load};\n`,
    });
    expect((await checkFiles(files(100), ['user.js'])).verified).not.toContain('User.m');
    expect((await checkFiles(files(5), ['user.js'])).verified).toContain('User.m');
    expect((await checkFiles(files(100), ['user.js'], false)).verified).not.toContain('User.m');
    expect((await checkFiles(files(5), ['user.js', 'outer.js'], false)).verified).toContain('User.m');
  });

  test.each([
    "export const load = () => import('./outer.ts');",
    "export const load = () => import('./outer.js');",
    "export const load = () => import(new URL('./outer.ts', import.meta.url).href);",
    "export type { Outer } from './outer.js';",
    "export type O = import('./outer.js').Outer;",
  ])('looks for the class in the TypeScript file of: %s', async (line) => {
    const files = (value: number) => ({
      'inner.ts': 'export class Inner {\n  n: number = 0;\n}\n',
      'outer.ts': `import { Inner } from './inner.js';
/** @invariant this.k.n <= 5 */
export class Outer {
  k: Inner = new Inner();
}
`,
      'user.ts': `import { Inner } from './inner.js';
export class User {
  u: number = 0;
  /** @ensures true */
  m(b: Inner): number { b.n = ${value}; return 1; }
}
${line}
`,
    });
    expect((await checkFiles(files(100), ['user.ts'], false)).verified).not.toContain('User.m');
    expect((await checkFiles(files(5), ['user.ts', 'outer.ts'], false)).verified).toContain('User.m');
  });

  test('can be broken in a loop that reaches other objects', async () => {
    const code = (value: string) => `/** @invariant this.n !== null */
export class Node {
  constructor() {
    /** @type {number | null} */
    this.n = 0;
    /** @type {Node} */
    this.next = this;
  }
  /** @param {Node} c
   * @requires true
   * @ensures true */
  m(c) {
    let o = c;
    /** @invariant i >= 0 && i <= 3 && this.n !== null && c.n !== null */
    for (let i = 0; i < 3; i++) {
      o = o.next;
      if (o !== this && o !== c) { o.n = ${value}; }
    }
  }
}
`;
    for (const isolated of [true, false])
      expect((await check(code('null'), isolated)).verified).not.toContain('Node.m');
  });

  test('can be broken by a new element of an array', async () => {
    const code = (type: string, change: string) => `/** @invariant boundedSequence(this.items, this.capacity) */
export class Queue {
  /** @param {number} capacity
   * @requires validCapacity(capacity) */
  constructor(capacity) { this.items = []; this.capacity = capacity; }
  /** @requires this.items.length < this.capacity
   * @ensures true */
  add() { this.items.push({ value: 1 }); }
}
/**
 * @typedef {Object} Items
 * @property {any[]} items
 */
export class User {
  constructor() { this.u = 0; }
  /** @param {${type}} b
   * @requires writableRanges(b.items)
   * @requires b.items.length < 9
   * @ensures true */
  m(b) { ${change} }
}
`;
    for (const type of ['Items', 'Object']) {
      const { verified, diagnostics } = await check(code(type, 'b.items.push({ value: 1 });'));
      expect(verified).toEqual(['Queue.constructor', 'Queue.add']);
      expect(diagnostics[0]!.message).toContain('another Queue');
      expect((await check(code(type, 'b.items.length = 0;'))).verified).toContain('User.m');
    }
  });

  const nested = `export class Middle {
  constructor() {
    /** @type {Inner} */
    this.q = new Inner();
  }
}
/** @invariant this.k.q.n <= 5 */
export class Outer {
  constructor() {
    /** @type {Middle} */
    this.k = new Middle();
  }
}
`;
  test.each<[string, Method, boolean]>([
    ['another inner object', { params: { m: 'Middle', b: 'Inner' }, body: 'm.q = b;' }, false],
    ['a fitting one', { params: { m: 'Middle', b: 'Inner' }, requires: 'b.n <= 5', body: 'm.q = b;' }, true],
    ['a new one', { params: { m: 'Middle' }, body: 'm.q = new Inner();' }, true],
  ])('finds a write to an object on the way: %s', async (_, writer, holds) => {
    const { verified } = await check(inner() + nested + user({ ...writer, name: 'm' }));
    expect(verified.includes('User.m')).toBe(holds);
  });

  test.each<[string, string, string]>([
    [
      'a precondition says enough',
      inner(method({ params: v, requires: 'v <= 5', body: 'this.n = v;' })) + outer(),
      'Inner.m',
    ],
    ['the method writes another field', inner() + outer() + user({ params: b, body: 'b.other = 100;' }), 'User.m'],
    [
      'the field has its value again at the end',
      inner() + outer() + user({ params: b, body: 'const n = b.n; b.n = 100; b.n = n;' }),
      'User.m',
    ],
    ['the object is new', inner() + outer() + user({ body: 'const b = new Inner(); b.n = 100;' }), 'User.m'],
    [
      'the class of the object only has the same members',
      inner() +
        outer() +
        'export class Same { constructor() { this.n = 0; this.other = 0; } }' +
        user({ params: { b: 'Same' }, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'the class of the object is unrelated',
      inner() + outer() + user({ body: 'this.n = 100;' }, 'Other', 'this.n = 0;'),
      'Other.m',
    ],
  ])('holds if %s', async (_, text, name) => {
    expect(await check(text)).toMatchObject({ verified: [name], diagnostics: [] });
  });
});

describe('an invariant of a class that an object may have', () => {
  const base = (members = '') => `export class Base {
  constructor() { this.n = 0; this.other = 0; }${members}
}
`;
  const derived = (bound = 'this.max') => `
/** @invariant this.n <= ${bound} */
export class Derived extends Base {
  constructor() { super(); this.max = 5; }
}
`;
  const deeper = '\nexport class Deeper extends Derived { constructor() { super(); this.deep = 0; } }\n';
  const missed = expect.stringContaining('This can break the invariant of another Derived, ');

  test.each<[string, string, string]>([
    ['a parameter of the base class', user({ params: { b: 'Base' }, body: 'b.n = 100;' }), 'User.m'],
    ['a parameter of a subclass', deeper + user({ params: { b: 'Deeper' }, body: 'b.n = 100;' }), 'User.m'],
    [
      'an object in a field',
      user({ body: 'this.b.n = 100;' }, 'User', '\n    /** @type {Base} */\n    this.b = new Base();\n  '),
      'User.m',
    ],
    ['a loop', user({ params: { b: 'Base' }, body: '\n    for (let i = 0; i < 3; i++) b.n = 100;\n   ' }), 'User.m'],
  ])('can be broken through %s', async (_, writer, name) => {
    for (const isolated of [true, false])
      expect((await check(base() + derived() + writer, isolated)).verified).not.toContain(name);
  });

  test('can be broken by a method of the base class', async () => {
    const text = (value: string) => base(method({ body: `this.n = ${value};` })) + derived('5');
    const { verified, diagnostics } = await check(text('100'));
    expect(verified).not.toContain('Base.m');
    expect(diagnostics.map(({ message }) => message)).toContainEqual(missed);
    expect((await check(text('3'))).verified).toContain('Base.m');
  });

  test.each<[string, Method]>([
    ['the method writes another field', { params: { b: 'Base' }, body: 'b.other = 100;' }],
    ['the object is new', { body: 'const b = new Base(); b.n = 100;' }],
    ['the object is one of the class', { params: { b: 'Derived', ...v }, requires: 'v <= b.max', body: 'b.n = v;' }],
    ['the object is one of a subclass', { params: { b: 'Deeper', ...v }, requires: 'v <= b.max', body: 'b.n = v;' }],
  ])('holds if %s', async (_, writer) => {
    expect((await check(base() + derived() + deeper + user(writer))).verified).toContain('User.m');
  });
});

describe('an invariant that reads an array', () => {
  const field = (key: string, value: string, type = 'Array<number>') =>
    `\n    /** @type {${type}} */\n    this.${key} = ${value};`;
  const made = field('a', '[0, 1]');
  const list = ({ store = made, param = '', members = '', reads = 'this.a[0]' } = {}) => `
/**
 * @invariant this.a.length === 2
 * @invariant ${reads} <= 5 */
export class List {${param && `\n  /** @param {${param}} p */`}
  constructor(${param && 'p'}) {${store}
  }${members}
}
`;
  const xs = { requires: 'xs.length === 2', params: { xs: 'Array<number>' } };
  const own = (value = 100, name = 'm') =>
    method({ name, requires: 'this.xs.length === 2', body: `this.xs[0] = ${value};` });
  const holder = (value: string, members = own()) => `
export class Holder {
  /** @param {List} q */
  constructor(q) {${field('xs', value)}
  }${members}
}
`;
  const share = (body: string) => `
/**
 * @param {Holder} h
 * @param {List} q
 * @param {'xs'} k */
export function share(h, q, k) { ${body} }
`;
  const item = '{ value: number }';
  const queue = (members = '') => `
/** @invariant boundedSequence(this.items, this.capacity) */
export class Queue {
  /**
   * @param {number} capacity
   * @requires validCapacity(capacity) */
  constructor(capacity) {${field('items', '[]', `Array<${item}>`)}
    this.capacity = capacity;
  }${members}
}
`;
  const pushes = (value: string) => `
export class Log {
  /** @param {Queue} q */
  constructor(q) {${field('xs', value, `Array<${item}>`)}
  }
  /**
   * @requires writableRanges(this.xs)
   * @requires this.xs.length < 9
   * @ensures true */
  m() { this.xs.push({ value: 1 }); }
}
`;
  const missed = expect.stringMatching(/This can break the invariant of another (List|Queue), /);

  test.each<[string, string, string]>([
    ['a parameter', list() + user({ ...xs, body: 'xs[0] = 100;' }), 'User.m'],
    ['a field that gets the array', list() + holder('q.a'), 'Holder.m'],
    ['a field that may get the array', list() + holder('q.a.length > 2 ? [0, 1] : q.a'), 'Holder.m'],
    [
      'a local name of the array',
      list() + holder('q.a', method({ requires: 'this.xs.length === 2', body: 'const c = this.xs; c[0] = 100;' })),
      'Holder.m',
    ],
    [
      'a class that takes the array',
      list({ store: field('a', 'p'), param: 'Array<number>' }) + holder('[0, 1]'),
      'Holder.m',
    ],
    [
      'another object with the same array',
      list({
        store: field('a', 'p') + '\n    this.max = 5;',
        param: 'Array<number>',
        members: method({ params: v, requires: 'this.a.length === 2', body: 'this.a[0] = v;' }),
      }),
      'List.m',
    ],
    ['one new array in two fields', list() + holder('q.a = [0, 1]'), 'Holder.m'],
    [
      'a subclass that stores the array',
      list() +
        holder('[0, 1]') +
        'export class Sub extends Holder {\n  /** @param {List} q */\n  constructor(q) { super(q); this.xs = q.a; }\n}\n',
      'Holder.m',
    ],
    ['a store elsewhere', list() + holder('[0, 1]') + share('h.xs = q.a;'), 'Holder.m'],
    ['a pattern', list() + holder('[0, 1]') + share('[h.xs] = [q.a];'), 'Holder.m'],
    ['a calculated key', list() + holder('[0, 1]') + share('h[k] = q.a;'), 'Holder.m'],
    ['Object.assign', list() + holder('[0, 1]') + share('Object.assign(h, { xs: q.a });'), 'Holder.m'],
    ['a spread target', list() + holder('[0, 1]') + share('Object.assign(...[h, { xs: q.a }]);'), 'Holder.m'],
    ['a spread receiver', list() + holder('[0, 1]') + share("Reflect.set({}, 'xs', ...[q.a, h]);"), 'Holder.m'],
    [
      'an object in the array',
      inner() +
        list({ store: field('a', '[new Inner(), new Inner()]', 'Array<Inner>'), reads: 'this.a[0].n' }) +
        user({ params: b, body: 'b.n = 100;' }),
      'User.m',
    ],
    ['a push to a shared array', queue() + pushes('q.items'), 'Log.m'],
  ])('can be broken through %s', async (_, text, name) => {
    const { verified, diagnostics } = await check(text);
    expect(verified).not.toContain(name);
    expect(diagnostics.map(({ message }) => message)).toContainEqual(name === 'List.m' ? expect.anything() : missed);
    expect((await check(text, false)).verified).not.toContain(name);
  });

  test.each<[string, string, string]>([
    ['the value keeps it', list() + user({ ...xs, body: 'xs[0] = 3;' }), 'User.m'],
    ['the invariant reads another element', list() + user({ ...xs, body: 'xs[1] = 100;' }), 'User.m'],
    ['each field has a new array', list() + holder('[0, 1]'), 'Holder.m'],
    ['the array is a copy', list() + holder('[...q.a]'), 'Holder.m'],
    [
      'another array gets a value at a calculated index',
      list() +
        holder('[0, 1]') +
        '/** @param {number[]} r */\nexport function fill(r) { for (let i = 0; i < r.length; i++) r[i] = 0; }\n',
      'Holder.m',
    ],
    ['each field has a new array to push to', queue() + pushes('[]'), 'Log.m'],
    [
      'the class changes its own array',
      queue(
        '\n  /**\n   * @requires this.items.length < this.capacity\n   * @ensures true */\n  m() { this.items.push({ value: 1 }); }',
      ),
      'Queue.m',
    ],
  ])('holds if %s', async (_, text, name) => {
    for (const isolated of [true, false]) expect((await check(text, isolated)).verified).toContain(name);
  });

  test.each([
    ['an import', "import { Holder, List } from './b.js';\n", 'h.xs = q.a;'],
    ['@import', "/** @import { Holder, List } from './b.js' */\n", 'h.xs = q.a;'],
    ['a calculated key', "import { Holder, List } from './b.js';\n", "h['x' + 's'] = q.a;"],
    ['Object.assign', "import { Holder, List } from './b.js';\n", 'Object.assign(h, { xs: q.a });'],
    ['the array of the invariant', "import { Holder, List } from './b.js';\n", 'q.a = h.xs;'],
  ])('can be broken by a store in another file with %s', async (_, imports, body) => {
    const files = (stores: string) => ({
      'b.js': "import './c.js';\n" + list() + holder('[0, 1]'),
      'c.js': imports + share(stores),
    });
    expect((await checkFiles(files(body), ['b.js'])).verified).not.toContain('Holder.m');
    expect((await checkFiles(files('h.other = q.a;'), ['b.js'])).verified).toContain('Holder.m');
  });

  test('can be broken by a subclass in another file', async () => {
    const files = (value: string) => ({
      'b.js': "import './c.js';\n" + list() + holder('[0, 1]'),
      'c.js': `import { Holder } from './b.js';
export class Sub extends Holder {
  /** @param {import('./b.js').List} q */
  constructor(q) { super(q); this.xs = ${value}; }
}
`,
    });
    expect((await checkFiles(files('q.a'), ['b.js'])).verified).not.toContain('Holder.m');
    expect((await checkFiles(files('[...q.a]'), ['b.js'])).verified).toContain('Holder.m');
  });

  test.each([
    ['({ a: h.xs = [0, 1] } = q);'],
    ['[h.xs = [0, 1]] = [q.a];'],
    ['({ q: { a: h.xs = [0, 1] } } = { q });'],
    ['for ([h.xs = [0, 1]] of [[q.a]]);'],
  ])('can be broken by a pattern with a default: %s', async (body) => {
    expect((await check(list() + holder('[0, 1]') + share(body))).verified).not.toContain('Holder.m');
  });

  test.each([
    ['a store in another class', 'export class Other { constructor(o) { Object.assign(this, o); } }'],
    ['a copy of an object', 'export const copy = (o) => Object.assign({}, o);'],
    [
      'another field',
      "/** @param {Holder} h */\nexport function id(h) { Object.defineProperty(h, 'id', { value: 1 }); }",
    ],
    ['other fields', '/** @param {Holder} h */\nexport function id(h) { Object.assign(h, { id: 1, name: 2 }); }'],
  ])('holds with a reflective call for %s', async (_, code) => {
    expect((await check(list() + holder('[0, 1]') + code + '\n')).verified).toContain('Holder.m');
  });

  describe('in TypeScript', () => {
    const listTs = `
/** @invariant this.a.length === 2
 * @invariant this.a[0] <= 5 */
export class List { a: Array<number>; constructor() { this.a = [0, 1]; }
  /** @requires this.a.length === 2
   * @ensures result === true */
  r(): boolean { return this.a[0]! <= 5; } }
`;
    const holderTs = (members = '') => `
export class Holder { xs: Array<number>; constructor() { this.xs = [0, 1]; }
  /** @requires this.xs.length === 2
   * @ensures true */
  m(): number { this.xs[0] = 100; return 1; }
  ${members}}
`;
    // The code is in the file of the classes, in that of Holder, or in one of its own.
    const layouts = (members: string, code: string): Record<string, string>[] => [
      { 'a.ts': listTs + holderTs(members) + code },
      { 'a.ts': listTs, 'b.ts': "import { List } from './a.js';\nexport { List };\n" + holderTs(members) + code },
      {
        'a.ts': listTs + holderTs(members),
        'c.ts': "import { Holder, List } from './a.js';\nexport { Holder, List };\n" + code,
      },
    ];
    const overloaded = `
class Z { xs: Array<number> = []; }
class G {
  g(h: Holder, k: number): Z;
  g(h: Holder, k: string): Holder;
  g(h: Holder, _k: number | string): any { return h; }
  z(h: Holder, k: number): Z;
  z(h: Holder, k: string): Z;
  z(_h: Holder, _k: number | string): any { return new Z(); }
}
export function g(h: Holder, k: number): Z;
export function g(h: Holder, k: string): Holder;
export function g(h: Holder, _k: number | string): any { return h; }
`;
    // The generated form of its file has this class.
    const checkedClass = (store: string) => `
export class K { n = 1;
  /** @ensures result === 1 */
  one(): number { return 1; }
  take(h: Holder, l: List) { ${store}; } }
`;
    const verdicts = async (members: string, code: string) => {
      const verified = [];
      for (const files of layouts(members, code))
        verified.push((await checkFiles(files, Object.keys(files), false)).verified.includes('Holder.m'));
      return verified;
    };

    test.each([
      'O.assign(h, { xs: VALUE })',
      'Q.assign(h, { xs: VALUE })',
      'const { Object: lib } = globalThis; lib.assign(h, { xs: VALUE })',
      'put(h, { xs: VALUE })',
      'const { Object: { assign } } = globalThis; assign(h, { xs: VALUE })',
      'var copy = Object.assign; copy(h, { xs: VALUE })',
      '(0, Object.assign)(h, { xs: VALUE })',
      'for (const copy of [Object.assign]) copy(h, { xs: VALUE })',
      'class A { static copy = Object.assign; } A.copy(h, { xs: VALUE })',
      'Object.assign.call(null, h, { xs: VALUE })',
      'Object.assign.apply(null, [h, { xs: VALUE }])',
      "set(h, 'xs', VALUE)",
    ])('tracks array sharing through %s', async (call) => {
      const run = (value: string) => {
        const files = {
          'a.ts':
            listTs +
            holderTs() +
            `
import { O, Object as Q, put, set } from './b.js';
export function share(h: Holder, l: List) { ${call.replace('VALUE', value)}; }
`,
          'b.ts':
            'export const O = Object; export { O as Object }; export const put = Object.assign; export const set = Reflect.set;',
        };
        return checkFiles(files, Object.keys(files), false);
      };
      expect((await run('[...l.a]')).verified).toContain('Holder.m');
      const bad = await run('l.a');
      expect(bad.verified).not.toContain('Holder.m');
      expect(bad.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('can store an array in xs'));
    });

    test.each([
      ['no other store', '', ''],
      ['a copy in the class', 'take(l: List) { this.xs = [...l.a]; }\n', ''],
      ['a new array elsewhere', '', 'export function f(h: Holder) { h.xs = [3]; }'],
      ['a value at a calculated index', '', 'export function f(r: number[], i: number) { r[i] = 1; }'],
      ['a literal index on a copy', '', 'export function f(xs: number[]) { const r = xs.slice(); r[0] = 1; }'],
      [
        'a field of a class that is not checked',
        '',
        'export class Q { xs: Array<number>; b?: number; constructor(xs: Array<number>) { this.xs = xs; this.xs[0] = 1; } }',
      ],
      [
        'a copy in a subclass',
        '',
        'export class S extends Holder { constructor(ys: Array<number>) { super(); this.xs = [...ys]; } }',
      ],
      [
        'a parameter property with another name',
        '',
        'export class S extends Holder { constructor(public ys: Array<number>) { super(); } }',
      ],
      [
        'a copy through an overloaded method',
        '',
        overloaded + 'export function f(h: Holder, l: List) { new G().g(h, 1).xs = [...l.a]; }',
      ],
      [
        'a store in the result of an overloaded method that never returns the class',
        '',
        overloaded + "export function f(h: Holder, l: List) { new G().z(h, 'a').xs = l.a; }",
      ],
      [
        'a copy with Object.assign',
        '',
        'export function f(h: Holder, l: List) { Object.assign(h, { xs: [...l.a] }); }',
      ],
      [
        'a copy with a second name of Object.assign',
        '',
        'const { assign } = Object;\nexport function f(h: Holder, l: List) { assign(h, { xs: [...l.a] }); }',
      ],
      ...[
        [overloaded, "new G().g(h, 'a').xs = [...l.a]"],
        [overloaded, "new G().z(h, 'a').xs = l.a"],
        ['const { assign } = Object;', 'assign(h, { xs: [...l.a] })'],
      ].map(([code, store]) => [`a class with a contract: ${store}`, '', code + checkedClass(store!)]),
      [
        'a copy with the key in a constant',
        '',
        "const key = 'assign';\nexport function f(h: Holder, l: List) { Object[key](h, { xs: [...l.a] }); }",
      ],
      [
        'another function of Object with the key in a constant',
        '',
        "const key = 'is';\nexport function f(h: Holder, l: List) { Object[key](h, { xs: l.a }); }",
      ],
      [
        'another function with the name assign',
        '',
        'const { assign } = { assign: (_h: unknown, _v: unknown) => 1 };\nexport function f(h: Holder, l: List) { assign(h, { xs: l.a }); }',
      ],
      ...[
        ['another class of the same shape', 'export function f(z: Z, l: List) { z.xs = l.a; }'],
        ['a copy through one', 'export function f(h: Holder, l: List) { const z: Z = h; z.xs = [...l.a]; }'],
        [
          'the constructor of one',
          'class Y { xs: Array<number>; constructor(xs: Array<number>) { this.xs = xs; } }\nexport function f(h: Holder, l: List) { const y: Y = h; return [y, new Y(l.a)]; }',
        ],
        ['an object literal as one', 'export function f(l: List) { const z: Z = { xs: [] }; z.xs = l.a; }'],
      ].map(([name, code]) => [name!, '', 'class Z { xs: Array<number> = []; }\n' + code]),
    ])('holds with %s', async (_, members, code) => {
      expect(await verdicts(members, code)).toEqual([true, true, true]);
    });

    test.each([
      ['a method', 'take(l: List) { this.xs = l.a; }\n', ''],
      ['a function', '', 'export function f(h: Holder, l: List) { h.xs = l.a; }'],
      ['an alias of the type', '', 'type H = Holder;\nexport function f(h: H, l: List) { h.xs = l.a; }'],
      ['an interface', '', 'interface HasXs { xs: number[] }\nexport function f(h: HasXs, l: List) { h.xs = l.a; }'],
      ['a type parameter', '', 'export function f<T extends Holder>(h: T, l: List) { h.xs = l.a; }'],
      ['a cast', '', 'export function f(h: unknown, l: List) { (h as Holder).xs = l.a; }'],
      ['a calculated key', '', "export function f(h: Holder, l: List, k: 'xs') { h[k] = l.a; }"],
      ['Object.assign', '', 'export function f(h: Holder, l: { xs: number[] }) { Object.assign(h, l); }'],
      [
        'a subclass that is not checked',
        '',
        'export class D extends Holder { b?: number; t(l: List) { this.xs = l.a; } }',
      ],
      [
        'a parameter property',
        '',
        'export class S extends Holder { constructor(public override xs: Array<number>) { super(); } }',
      ],
      ['an element', '', 'export function f(hs: Holder[], l: List) { hs[0]!.xs = l.a; }'],
      ['a result', '', 'function g(): Holder { return new Holder(); }\nexport function f(l: List) { g().xs = l.a; }'],
      [
        'the result of an overloaded method',
        '',
        overloaded + "export function f(h: Holder, l: List) { new G().g(h, 'a').xs = l.a; }",
      ],
      [
        'the result of an overloaded function',
        '',
        overloaded + "export function f(h: Holder, l: List) { g(h, 'a').xs = l.a; }",
      ],
      ...[
        [overloaded, "new G().g(h, 'a').xs = l.a"],
        ['const { assign } = Object;', 'assign(h, { xs: l.a })'],
        ['const O = Object;', "O['assign'](h, { xs: l.a })"],
      ].map(([code, store]) => [`a class with a contract: ${store}`, '', code + checkedClass(store!)]),
      ...[
        ['const { assign } = Object;', 'assign(h, { xs: l.a })'],
        ["const key = 'assign';", 'Object[key](h, { xs: l.a })'],
        ["const key = 'set';", "Reflect[key](h, 'xs', l.a)"],
        ["const key = 'assign'; const { [key]: put } = Object;", 'put(h, { xs: l.a })'],
        ['const { assign: put } = Object;', 'put(h, { xs: l.a })'],
        ['const put = Object.assign;', 'put(h, { xs: l.a })'],
        ['const { set } = Reflect;', "set(h, 'xs', l.a)"],
        ['const R = Reflect;', "R.set(h, 'xs', l.a)"],
        ['const lib = { O: globalThis.Object };', 'const Object = lib.O; Object.assign(h, { xs: l.a })'],
      ].map(([name, call]) => [name!, '', `${name}\nexport function f(h: Holder, l: List) { ${call}; }`]),
      // TypeScript accepts a `Holder` as an object of another class of the same shape.
      ...[
        'export function f(h: Holder, l: List) { const z: Z = h; z.xs = l.a; }',
        'function g(h: Holder): Z { return h; }\nexport function f(h: Holder, l: List) { g(h).xs = l.a; }',
        'function g(z: Z, l: List) { Object.assign(z, { xs: l.a }); }\nexport function f(h: Holder, l: List) { g(h, l); }',
        'interface I { xs: Array<number> }\nexport function f(h: Holder, l: List) { const i: I = h; const z: Z = i; z.xs = l.a; }',
        'class Y { xs: Array<number> = []; }\nexport function f(h: Holder, l: List) { const z: Z = h; const y: Y = z; y.xs = l.a; }',
        'export function f(h: Holder[], l: List) { const zs: Z[] = h; zs[0]!.xs = l.a; }',
      ].map((code) => [`another class: ${code}`, '', 'class Z { xs: Array<number> = []; }\n' + code]),
    ])('can be broken by a store in %s', async (_, members, code) => {
      expect(await verdicts(members, code)).toEqual([false, false, false]);
    });
  });

  test('names the store', async () => {
    const { diagnostics } = await check(list() + holder('q.a'));
    expect(diagnostics.map(({ message }) => message)).toContainEqual(
      expect.stringMatching(
        /another List, because line \d+ can store an array in xs that another object holds\. Store a new/,
      ),
    );
  });

  test('holds if the method stores a new object instead', async () => {
    const text =
      inner() +
      outer({ members: method({ params: v, requires: 'v <= 5', body: 'this.k = new Inner(); this.k.n = v;' }) });
    expect((await check(text)).verified).toContain('Outer.m');
  });
});

test('finds a value of another type that an imported file stores in a field of a number', async () => {
  const files = (value: string) => ({
    'b.js': `import './c.js';
export class B {
  constructor() { this.n = 0; }
  /** @ensures result === true */
  r() { return this.n <= 5 || this.n > 5 || this.n !== this.n; }
}
`,
    'c.js': `import { B } from './b.js';\n/** @param {B} b */\nexport function go(b) { b.n = ${value}; }\n`,
  });
  expect((await checkFiles(files("'abc'"), ['b.js'])).verified).toEqual([]);
  expect((await checkFiles(files('7'), ['b.js'])).verified).toEqual(['B.r']);
});

// A name that a file declares or imports changes nothing in another file, and hides nothing that the file does.
describe.each([
  'const Math = 1;',
  'const Date = 1;',
  'const Object = 1;',
  'class Object {}',
  'function Object() {}',
  "import { Object } from './own.js';",
])('a file with %s still shows', (own) => {
  /** The names that verify in each mode: all files, for JavaScript also the first one, and a project. */
  const modes = async (files: Record<string, string>) => {
    const extension = Object.keys(files)[0]!.slice(-3);
    const all: Record<string, string> = { ...files, [`own${extension}`]: 'export const Object = 1;\n' };
    const names = Object.keys(all);
    const runs = [await checkFiles(all, names, false)];
    if (extension === '.js')
      for (const isolated of [true, false]) runs.push(await checkFiles(all, names.slice(0, 1), isolated));
    const compilerOptions = { strict: true, allowJs: true, target: 'es2024', module: 'nodenext', noEmit: true };
    const folder = mkdtempSync(join(directory, 'project-'));
    for (const [name, text] of Object.entries({ ...all, 'tsconfig.json': JSON.stringify({ compilerOptions }) }))
      writeFileSync(join(folder, name), text);
    const project = loadProject([], { project: folder });
    runs.push(await verify(project.files, { compilerOptions: project.compilerOptions }));
    return runs.map(({ verified }) => verified);
  };
  type Files = (own: string, code: string) => Record<string, string>;
  const shows = async (name: string, files: Files, bad: string, good: string, names = [own]) => {
    for (const other of ['', ...names])
      for (const verified of await modes(files(other, good))) expect(verified).toContain(name);
    for (const other of ['', own])
      for (const verified of await modes(files(other, bad))) expect(verified).not.toContain(name);
    // In the same file the name is refused.
    const [first, second] = Object.entries(files(own, good)) as [[string, string], [string, string]];
    const text = [first[1], second[1]].join('\n').replace(/^import .*'\.\/[abc]\.js';$/gm, '');
    for (const verified of await modes({ [first[0]]: text })) expect(verified).not.toContain(name);
  };

  test('its classes with an invariant', () =>
    shows(
      'Inner.m',
      (own, code) => ({
        'b.js': "import './c.js';\n" + inner(method({ params: v, body: 'this.n = v;' })),
        'c.js': `import { Inner } from './b.js';\n${own}\n${code}`,
      }),
      outer(),
      outer({ invariant: 'this.k.other <= 5' }),
      // The invariant itself cannot be checked in a file with such a name.
      [],
    ));

  test('its getters', () =>
    shows(
      'User.m',
      (own, code) => ({
        'b.js':
          "import { Inner } from './c.js';\n" +
          outer({ invariant: 'this.k.v <= 5' }) +
          user({ params: b, body: 'b.n = 100;' }),
        'c.js': `${own}\n${inner(code)}`,
      }),
      '\n  get v() { return this.n; }',
      '\n  get v() { return this.other; }',
      // A class cannot be used from a file with such a name.
      [],
    ));

  test('a number that it stores', () =>
    shows(
      'B.r',
      (own, value) => ({
        'b.js': `import './c.js';
export class B {
  constructor() { this.n = 0; }
  /** @ensures result === true */
  r() { return this.n <= 5 || this.n > 5 || this.n !== this.n; }
}
`,
        'c.js': `import { B } from './b.js';\n${own}\n/** @param {B} b */\nexport function go(b) { b.n = ${value}; }\n`,
      }),
      "'abc'",
      '7',
    ));

  test('an array that it shares', () =>
    shows(
      'Holder.m',
      (own, value) => ({
        'a.ts': `/** @invariant this.a.length === 2
 * @invariant this.a[0] <= 5 */
export class List { a: Array<number>; constructor() { this.a = [0, 1]; }
  /** @requires this.a.length === 2
   * @ensures result === true */
  r(): boolean { return this.a[0]! <= 5; } }
export class Holder { xs: Array<number>; constructor() { this.xs = [0, 1]; }
  /** @requires this.xs.length === 2
   * @ensures true */
  m(): number { this.xs[0] = 100; return 1; }
}
`,
        // The contract makes it a file of the project.
        'c.ts': `import { Holder, List } from './a.js';
${own}
export function f(h: Holder, l: List): void { h.xs = ${value}; }
/** @ensures result === 1 */
export function one(): number { return 1; }
`,
      }),
      'l.a',
      '[...l.a]',
    ));
});

test.each([
  ['a file with a syntax error', "import './c.js';", { 'c.js': 'export function f( {' }, false],
  ['a file that does not exist', "import './c.js';", {}, true],
  ['a JSON file', "import data from './c.json' with { type: 'json' };", { 'c.json': '{ "a": 1 }' }, true],
  ['a declaration file', "/** @import { K } from './c.js' */", { 'c.d.ts': 'export type K = number;' }, true],
])('%s', async (_, first, others, verifies) => {
  const text = `${first}\n${inner(method({ params: v, body: 'this.n = v;' }))}`;
  const { verified, diagnostics } = await checkFiles({ 'b.js': text, ...others }, ['b.js']);
  expect(verified.includes('Inner.m')).toBe(verifies);
  if (!verifies) expect(diagnostics.map(({ message }) => message)).toContainEqual(expect.stringContaining('c.js'));
});

// A type that a file declares itself is never the built-in or numeric type of the same name.
test.each([
  ['an alias', 'type Map = Holder;', 'Map'],
  ['an alias with a parameter', 'type Date<T> = Holder & { t?: T };', 'Date<number>'],
  ['an interface', 'interface Promise extends Holder {}', 'Promise'],
  ['a class with a parameter', 'class Array<T> extends Holder { t?: T }', 'Array<number>'],
  ['an import', "import type { Named as Array } from './b.js';", 'Array<number>'],
  ['a numeric name', 'type int = Holder;', 'int'],
])('a store through a type with the name of a built-in: %s', async (_, own, type) => {
  const files = (value: string) => ({
    'a.ts': `/** @invariant this.a.length === 2
 * @invariant this.a[0] <= 5 */
export class List { a: Array<number>; constructor() { this.a = [0, 1]; } }
export class Holder { xs: Array<number>; constructor() { this.xs = [0, 1]; }
  /** @requires this.xs.length === 2
   * @ensures true */
  m(): number { this.xs[0] = 100; return 1; }
}
`,
    'b.ts': "import { Holder } from './a.js';\nexport type Named<T> = Holder & { t?: T };\n",
    'c.ts': `import { Holder, List } from './a.js';
${own}
export function f(h: ${type}, l: List): void { h.xs = ${value}; }
`,
  });
  const names = ['a.ts', 'b.ts', 'c.ts'];
  expect((await checkFiles(files('l.a'), names, false)).verified).not.toContain('Holder.m');
  expect((await checkFiles(files('[...l.a]'), names, false)).verified).toContain('Holder.m');
});

test('a numeric name that a file declares as a number is no error', async () => {
  const text = `type int = number;
/** @ensures Object.is(result, x) */
export function same(x: int): int { return x; }
/** @ensures Number.isInteger(result) */
export function whole(x: int): int { return x; }
`;
  expect((await checkFiles({ 'a.ts': text }, ['a.ts'], false)).verified).toEqual(['same']);
});
