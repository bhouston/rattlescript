import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-nested-invariants-'));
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
const broken = 'Precondition failed calling Outer invariant at exit';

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
      expect(diagnostics.map(({ message }) => message)).toContain(broken);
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
    expect(diagnostics.map(({ message }) => message)).toContain(broken);
  });

  test.each<[string, string]>([
    ['a class with the same members', 'export class Same { constructor() { this.n = 0; this.other = 0; } }'],
    ['a class with fewer members', 'export class Same { constructor() { this.n = 0; } }'],
  ])('can be broken through a parameter of %s', async (_, same) => {
    const { verified } = await check(inner() + outer() + same + user({ params: { b: 'Same' }, body: 'b.n = 100;' }));
    expect(verified).not.toContain('User.m');
  });

  const setter = {
    invariant: 'this.k.n <= this.max',
    members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
  };
  test.each<[string, string]>([
    ['a chained store', 'export function share(o, x) { o.other = x.k = new Inner(); }'],
    ['a store of another object', 'export function share(o, x) { o.k = x.k; }'],
    ['a pattern', 'export function share(o, x) { ({ k: o.k } = x); }'],
    ['a list pattern', 'export function share(o, x) { [o.k] = [x.k]; }'],
    ['a loop', 'export function share(o, x) { for (o.k of [x.k]); }'],
    ['a calculated key', 'export function share(o, x) { for (const key in x) o[key] = x[key]; }'],
    ['a key that a pattern sets', "export function share(o, x) { let i = 0; [i] = ['k']; o[i] = x[i]; }"],
    ['Object.assign', 'export function share(o, x) { Object.assign(o, x); }'],
    [
      'a constructor that returns another object',
      'const one = {}; class One { constructor() { return one; } }\n' + 'export function share(o) { o.k = new One(); }',
    ],
    ['a class outside the program', 'export function share(o, x) { o.k = new Proxy(x.k, {}); }'],
    ['a store of a parameter with the name of a class', 'export function share(o, Inner) { o.k = new Inner(); }'],
    ['a key that shorthand sets', "export function share(o, x) { let i = 0; ({ i } = { i: 'k' }); o[i] = x[i]; }"],
    [
      'a key that is declared as a number',
      "/** @param {number} i */\nexport function share(o, x, i) { i = 'k'; o[i] = x[i]; }",
    ],
    ["Object['assign']", "export function share(o, x) { Object['assign'](o, x); }"],
    ['a calculated member of Object', "export function share(o, x) { Object['ass' + 'ign'](o, x); }"],
    ['a getter that is added', "export function share(o, x) { o.__defineGetter__('k', () => x.k); }"],
    ['an import of any module', 'export const share = (name) => import(name);'],
  ])('is not private to its object after %s', async (_, share) => {
    const { verified } = await check(inner() + outer(setter) + share);
    expect(verified).not.toContain('Outer.m');
  });

  test.each([
    ['share.ts', "import('./share.ts')", 'export function share(o: any, x: any) { o.k = x.k; }'],
    ['share.ts', "import('./share.js')", 'export function share(o: any, x: any) { o.k = x.k; }'],
    ['share.cjs', "require('./share.cjs')", 'exports.share = (o, x) => { o.k = x.k; };'],
    ['share.tsx', "import('./share')", 'export const share = (o: any, x: any) => <p>{(o.k = x.k)}</p>;'],
    ['share.js', "import('./share.js')", 'a syntax error'],
    ['share.js', "/[/*]/.test('a') || import('./share.js')", 'export function share(o, x) { o.k = x.k; }'],
    ['share.cjs', "(require)('./share.cjs')", 'exports.share = (o, x) => { o.k = x.k; };'],
  ])('is not private if %s, which %s loads, can share it', async (name, load, text) => {
    const outerFile = inner() + outer(setter);
    const { verified } = await checkFiles({ 'a.js': `${outerFile}export const load = () => ${load};`, [name]: text }, [
      'a.js',
    ]);
    expect(verified).not.toContain('Outer.m');
  });

  test('is not private if a parameter property sets it', async () => {
    const names = async (parameter: string) => {
      const files = {
        'a.js': inner() + outer(setter),
        'b.ts': `import { Inner, Outer } from './a.js';
export class Sub extends Outer { constructor(${parameter}: Inner) { super(); } }`,
      };
      return (await checkFiles(files, ['a.js', 'b.ts'], false)).verified;
    };
    expect(await names('public override k')).not.toContain('Outer.m');
    expect(await names('private readonly db')).toContain('Outer.m');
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

  test('stays private after stores of new objects and stores in arrays', async () => {
    const other = `export function other(o, list) {
  o.k = new Inner();
  o.k = null;
  for (let i = 0; i < 3; i++) list[i] = { ...o };
}`;
    expect((await check(inner() + outer(setter) + other)).verified).toEqual(['Outer.m']);
  });

  const files = {
    'inner.js': inner(),
    'outer.js': "import { Inner } from './inner.js';" + outer(setter),
    'share.js': 'export function share(o, x) { o.k = x.k; }',
    'user.js':
      "import { Inner } from './inner.js';\nimport { Outer } from './outer.js';" +
      user({ params: b, body: 'b.n = 100;' }) +
      'export const keep = () => new Outer();',
    'index.js': "export { share } from './share.js';\nexport { Outer } from './outer.js';",
  };
  test.each([true, false])('reads all files of the run and their imports (isolated: %s)', async (isolated) => {
    const names = async (...checked: string[]) => (await checkFiles(files, checked, isolated)).verified;
    expect(await names('outer.js')).toContain('Outer.m');
    expect(await names('outer.js', 'share.js')).not.toContain('Outer.m');
    expect(await names('outer.js', 'index.js')).not.toContain('Outer.m');
    expect(await names('user.js')).not.toContain('User.m');
  });

  test.each<[string, string, string]>([
    [
      'a precondition says enough',
      inner(method({ params: v, requires: 'v <= 5', body: 'this.n = v;' })) + outer(),
      'Inner.m',
    ],
    [
      'each object makes its inner object',
      inner() +
        outer({
          invariant: 'this.k.n <= this.max',
          members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
        }),
      'Outer.m',
    ],
    ['the method writes another field', inner() + outer() + user({ params: b, body: 'b.other = 100;' }), 'User.m'],
    [
      'the field has its value again at the end',
      inner() + outer() + user({ params: b, body: 'const n = b.n; b.n = 100; b.n = n;' }),
      'User.m',
    ],
    ['the object is new', inner() + outer() + user({ body: 'const b = new Inner(); b.n = 100;' }), 'User.m'],
    [
      'the class of the object is unrelated',
      inner() + outer() + user({ body: 'this.n = 100;' }, 'Other', 'this.n = 0;'),
      'Other.m',
    ],
    [
      'another class makes the object for itself',
      inner() +
        outer() +
        user({ body: 'this.own.n = 100;' }, 'Other', '/** @type {Inner} */\n    this.own = new Inner();').replace(
          'constructor() { /**',
          'constructor() {\n    /**',
        ),
      'Other.m',
    ],
  ])('holds if %s', async (_, text, name) => {
    expect(await check(text)).toMatchObject({ verified: [name], diagnostics: [] });
  });
});
