import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-static-this-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

async function check(name: string, code: string, options: Options = {}, others: Record<string, string> = {}) {
  const dir = mkdtempSync(join(root, `${++id}-`));
  const files = Object.entries({ [name]: code, ...others }).map(([file, text]) => {
    writeFileSync(join(dir, file), text);
    return join(dir, file);
  });
  const { verified, diagnostics } = await verify(files, options);
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}

test.each(['return Sequence.next++;', 'const id = Sequence.next; Sequence.next = id + 1; return id;'])(
  'a private static counter returns the previous number via %s',
  async (body) => {
    const source = `export class Sequence {
    private static next = 0;
    /** @ensures typeof result === 'number' */
    static nextId(): number { ${body} }
  }`;
    expect(await check('a.ts', source)).toEqual({ verified: ['Sequence.nextId'], messages: [] });
    expect((await check('a.ts', source.replace("typeof result === 'number'", 'result === 0'))).messages[0]).toContain(
      'ostcondition',
    );
    expect((await check('a.ts', source + ";(Sequence as any).next='s';")).verified).toEqual([]);
    expect((await check('a.ts', source.replace('private static', 'static'))).verified).toEqual([]);
    const caller = source.replace(
      '= 0;',
      `= 0;
    /** @ensures typeof result === 'number' */
    static twice(): number { return Sequence.nextId(); }
    `,
    );
    expect((await check('a.ts', caller)).verified).not.toContain('Sequence.twice');
  },
);

const grid = (members: string, size = '/** @readonly */\n  static size = 10;') => `export class Grid {
  ${size}
  /**
   * @param {number} x
   * @returns {number}
   * @requires 0 <= x && x <= 1000
   * @ensures result === x * 10
   */
  static scale(x) { return x * this.size; }
  /**
   * @param {number} x
   * @returns {number}
   * @requires 0 <= x && x <= 1000
   * @ensures result === x * 10
   */
  static twice(x) { return this.scale(x); }
  ${members}
}
`;

/** The code goes in the file of the class, or in a file of its own. */
const elsewhere = (code: string): Record<string, string>[] => [
  {},
  { 'b.js': `import { Grid } from './a.js';\n${code}` },
];

test.each([false, true])(
  'reads a static field and calls a static method through this, isolated: %s',
  async (isolated) => {
    expect(await check('a.js', grid(''), { isolated })).toEqual({
      verified: ['Grid.scale', 'Grid.twice'],
      messages: [],
    });
    const wrong = await check('a.js', grid('').replace('size = 10', 'size = 11'), { isolated });
    expect(wrong.verified).toEqual([]);
    expect(wrong.messages).toEqual([expect.stringContaining('ostcondition'), expect.stringContaining('ostcondition')]);
  },
);

test('an isolated class constant is assigned in the next statement', async () => {
  const source = `export class Scope {
    constructor() {
      /** @type {string} */
      this.scope = 'local';
    }
    /**
     * @return {boolean}
     * @ensures result === (this.scope === 'world')
     */
    isWorld() { return this.scope === Scope.WORLD; }
  }
  Scope.WORLD = 'world';`;
  const run = (text: string, others: Record<string, string> = {}) =>
    check('a.js', text, { isolated: true, numericMode: 'float64' }, others);
  expect(await run(source)).toEqual({ verified: ['Scope.isWorld'], messages: [] });
  expect((await run(source.replace("= 'world';", "= 'local';"))).messages[0]).toContain('ostcondition');
  for (const text of [
    source + "Scope.WORLD = 'local';",
    source.replace('Scope.WORLD =', 'use(Scope); Scope.WORLD ='),
    source.replace('constructor()', 'static set WORLD(x) {} constructor()'),
  ])
    expect((await run(text)).verified).toEqual([]);
  expect((await run(source, { 'b.js': "import { Scope } from './a.js'; Scope.WORLD = 'local';" })).verified).toEqual(
    [],
  );
});

test('uses the values of static fields in contracts, in arrow functions and in instance methods', async () => {
  const code = `export class A {
  static readonly size: number = 10;
  private static on = true;
  static readonly label = 'a';
  /** @ensures result === this.size && result === 10 */
  static ten(): number { return this.size; }
  /** @ensures result === 'a' */
  static text(): string { return this.on ? this.label : ''; }
  /** @ensures result === 10 */
  instance(): number { return A.size; }
}
`;
  expect(await check('a.ts', code)).toEqual({ verified: ['A.instance', 'A.ten', 'A.text'], messages: [] });
});

// `B.scale(1)` runs with `B` as `this`.
test.each([
  ['a field', 'class B extends Grid { static size = 20; }'],
  ['a getter', 'class B extends Grid { static get size() { return 20; } }'],
  ['a calculated name', "const k = 'size';\nclass B extends Grid { static [k] = 20; }"],
  ['a static block', 'class B extends Grid { static { this.size = 20; } }'],
  ['a class expression', 'const B = class extends Grid { static size = 20; };'],
  ['a class that another class extends', 'class M extends Grid {}\nclass B extends M { static size = 20; }'],
])('does not know a static field that a subclass replaces with %s', async (_, code) => {
  for (const isolated of [false, true])
    for (const others of elsewhere(code)) {
      const inFile = Object.keys(others).length ? '' : code;
      const { verified } = await check('a.js', grid('') + inFile, { isolated }, others);
      expect(verified).toEqual([]);
    }
});

test('does not know a static method that a subclass replaces', async () => {
  const code = grid('') + 'class B extends Grid { static scale(x) { return 0; } }\nB.twice(1);\n';
  const { verified, messages } = await check('a.js', code, { isolated: true });
  expect(verified).toEqual(['Grid.scale']);
  expect(messages).toContainEqual(expect.stringContaining('Use Grid.scale in place of this.scale'));
  // The name of the class always means this class.
  const named = await check('a.js', code.replaceAll('this.', 'Grid.'), { isolated: true });
  expect(named.verified).toEqual(['Grid.scale', 'Grid.twice']);
  const other = grid('') + 'class B extends Grid { static other = 1; scale(x) { return 0; } }\n';
  expect((await check('a.js', other, { isolated: true })).verified).toEqual(['Grid.scale', 'Grid.twice']);
});

test.each([
  ['its name', 'Grid.size = 3;'],
  ['a method', '', 'static set() { Grid.size = 3; }'],
  ['another name', 'const g = Grid;\ng.size = 3;'],
  ['Object.assign', 'Object.assign(Grid, { size: 3 });'],
  ['Object.defineProperty', "Object.defineProperty(Grid, 'size', { value: 3 });"],
  ['a calculated name', "const k = 'si' + 'ze';\nGrid[k] = 3;"],
  ['a pattern', '[Grid.size] = [3];'],
  ['an operator', 'Grid.size++;'],
  ['a function', 'export function set(g) { g.size = 3; }\nset(Grid);'],
])('does not know a static field that code changes through %s', async (_, code, member = '') => {
  for (const isolated of [false, true])
    for (const others of code ? elsewhere(code) : [{}]) {
      const inFile = Object.keys(others).length ? '' : code;
      const { verified } = await check('a.js', grid(member) + inFile, { isolated }, others);
      expect(verified).toEqual([]);
    }
});

test.each([
  ['no value', 'static size;', 'needs a number, a string or a boolean as its value'],
  ['a calculated value', '/** @readonly */\n  static size = Math.random();', 'needs a number, a string or a boolean'],
  [
    'a value that others can change',
    'static size = 10;',
    'code in another file can change it. Declare it as `@readonly`',
  ],
  [
    'a field after a call',
    'static early = Grid.scale(1);\n  /** @readonly */\n  static size = 10;',
    'each static field before it',
  ],
])('does not know a static field with %s', async (_, field, message) => {
  const { verified, messages } = await check('a.js', grid('', field));
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringContaining(message));
});

test.each([
  ['a store', 'this.size = 1; return 1;'],
  ['a constant', 'const g = this; return g.size;'],
  ['an argument', 'return Number(this);'],
  ['a calculated name', "return this['si' + 'ze'];"],
  ['a function with its own this', 'const f = function () { return this.size; }; return f();'],
  ['super', 'return super.size;'],
])('refuses this in a static method in %s', async (_, body) => {
  const code = `export class A { /** @readonly */ static size = 10;\n/** @returns {number} @ensures result === 10 */\nstatic f() { ${body} } }`;
  const { verified, messages } = await check('a.js', code, { isolated: true });
  expect(verified).toEqual([]);
  expect(messages.length).toBeGreaterThan(0);
});

test('looks in the other files of a TypeScript project', async () => {
  const code = `export class A {
  static readonly size: number = 10;
  /** @ensures result === 10 */
  static ten(): number { return this.size; }
}
`;
  const beside = async (other: string) => (await check('a.ts', code, {}, { 'b.ts': other })).verified;
  const start = "import { A } from './a.js';\nimport * as all from './a.js';\n";
  expect(await beside(start + 'export class B extends A { static other: number = 1; size = 3; }')).toEqual(['A.ten']);
  expect(await beside(start + 'export const o = { size: 1 };\nexport function f(): void { o.size = 3; }')).toEqual([
    'A.ten',
  ]);
  for (const store of ['(A as any).size = 3;', '(all.A as { size: number }).size = 3;', "Reflect.set(A, 'size', 3);"])
    expect(await beside(`${start}export function f(): void { ${store} }`)).toEqual([]);
  expect(await beside(start + 'export function f(a: { size: number }): void { a.size = 3; }')).toEqual(['f']);
  expect(await beside(start + 'export class B extends A { static readonly size: number = 3; }')).toEqual([]);
});

// Each second program is the same code with a store that cannot be one in the class.
const put = (store: string) => `function put<T, K extends keyof T>(o: T, k: K, v: T[K]): T[K] { ${store} }\n`;
const up = (store: string) =>
  `function up<K extends string>(o: Record<K, unknown>, k: K, v: unknown): unknown { ${store} }\n`;
const copy = (store: string) =>
  `function copy<T>(o: T, p: Partial<T>): void { for (const k in p) { const v = p[k]!; ${store} } }\n`;
const cast = (type: string, store: string) => `const o = Grid as unknown as ${type};\n${store}\n`;
test.each<[string, string, string]>([
  [
    'a function with keyof',
    `${put('o[k] = v; return v;')}put(Grid, 'size', 5);`,
    `${put('return o[k];')}put(Grid, 'size', 5);`,
  ],
  [
    'a function with a record',
    `${up('o[k] = v as never; return v;')}up(Grid, 'size', 5);`,
    `${up('return o[k];')}up(Grid, 'size', 5);`,
  ],
  [
    'a function that copies fields',
    `${copy('o[k] = v;')}copy(Grid, { size: 5 });`,
    `${copy('String(v);')}copy(Grid, { size: 5 });`,
  ],
  ['a cast', cast('{ size: number }', 'o.size = 5;'), cast('{ size: number; other: number }', 'o.other = 5;')],
  [
    'a cast to a record',
    cast('Record<string, number>', "o['size'] = 5;"),
    cast('Record<string, number>', "o['other'] = 5;"),
  ],
  [
    'a cast to an index signature',
    cast('{ [key: string]: number }', "const k: string = ['size'][0]!;\no[k] = 5;"),
    cast('{ [key: string]: number }', "const k: string = ['size'][0]!;\nString(o[k]);"),
  ],
  [
    'a method with a contract',
    'export class M { /** @ensures true */\nset(g: { size: number }): void { g.size = 5; } }\nnew M().set(Grid);',
    'export class M { /** @ensures true */\nget(g: { size: number }): number { return g.size; } }\nnew M().get(Grid);',
  ],
  [
    '__defineGetter__',
    `export function s(): void { (Grid as any).__defineGetter__('size', () => 5); }`,
    `export function s(): void { (Grid as any).__defineGetter__('other', () => 5); }`,
  ],
  [
    '__defineSetter__',
    `export function s(): void { (Grid as any).__defineSetter__('size', () => 5); }`,
    `export function s(): void { (Grid as any).__defineSetter__('other', () => 5); }`,
  ],
  [
    'an instance with a field of the same name',
    'export class M { size: number = 1; set(g: typeof Grid): void { (g as { size: number }).size = 5; } }',
    'export class M { size: number = 1; set(): void { this.size = 5; } }',
  ],
])('does not know a static field in TypeScript that other code changes through %s', async (_, store, harmless) => {
  // TypeScript lets only a cast reach a private field from another file.
  for (const modifier of ['static readonly', ...(store.includes(' as unknown as ') ? ['private static'] : [])]) {
    const code = `export class Grid {
  ${modifier} size: number = 4;
  /** @ensures result === 4 */
  static own(): number { return this.size; }
  /** @ensures result === 4 */
  static named(): number { return Grid.size; }
}
`;
    const run = async (other: string) => {
      const { verified } = await check(
        'a.ts',
        code,
        { contractsOnly: true },
        {
          'b.ts': `import { Grid } from './a.js';\n${other}\n`,
        },
      );
      return verified.filter((name) => name.startsWith('Grid.'));
    };
    expect(await run(store)).toEqual([]);
    expect(await run(harmless)).toEqual(['Grid.named', 'Grid.own']);
  }
});

test('does not know a static method that a generic function replaces', async () => {
  const code = `export class Grid {
  /** @ensures result === 1 */
  static one(): number { return 1; }
  /** @ensures result === 1 */
  static own(): number { return this.one(); }
  /** @ensures result === 1 */
  static named(): number { return Grid.one(); }
}
`;
  const run = async (functions: string, call: string) => {
    const other = `import { Grid } from './a.js';\n${functions}${call}\n`;
    return (await check('a.ts', code, { contractsOnly: true }, { 'b.ts': other })).verified.filter((name) =>
      /^Grid\.(own|named)$/.test(name),
    );
  };
  const all = ['Grid.named', 'Grid.own'];
  expect(await run(up('o[k] = v as never; return v;'), "up(Grid, 'one', () => 5);")).toEqual([]);
  expect(await run(up('return o[k];'), "up(Grid, 'one', () => 5);")).toEqual(all);
  expect(await run(put('o[k] = v; return v;'), "put(Grid, 'one', () => 5);")).toEqual([]);
  expect(await run(put('return o[k];'), "put(Grid, 'one', () => 5);")).toEqual(all);
});

test.each([
  ['`any`', 'function p(o: Grid): void { o.size = 5; }\nexport function s(): void { const g: any = USED; p(g); }'],
  ['its instance type', 'export function s(): void { const o = USED as unknown as Grid; o.size = 5; }'],
  [
    'the instance type of a subclass',
    'class C extends Grid {}\nexport function s(): void { const o = USED as unknown as C; o.size = 5; }',
  ],
])('does not know a static field if the class is used as %s', async (_, other) => {
  const run = async (used: string) => {
    const { verified } = await check(
      'a.ts',
      `export class Grid {
  static readonly size: number = 4;
  size: number = 0;
  /** @ensures result === 4 */
  static own(): number { return this.size; }
}
`,
      { contractsOnly: true },
      { 'b.ts': `import { Grid } from './a.js';\n${other.replace('USED', used)}\n` },
    );
    return verified;
  };
  expect(await run('Grid')).toEqual([]);
  expect(await run('new Grid()')).toEqual(['Grid.own']);
});

test('an isolated caller uses a static method of a relative import', async () => {
  const main = `import { Failure } from './error.js';
    /** @param {number} id
     * @returns {number}
     * @ensures result === id && result >= 0 */
    export function makeId(id) {
      Failure.invariant(id >= 0);
      return id;
    }`;
  const error = `export class Failure extends Error {
    /** @param {boolean} condition
     * @returns {void} */
    static invariant(condition) { if (!condition) throw new Failure('Unexpected'); }
  }`;
  const run = async (text: string, code = error) => {
    const dir = mkdtempSync(join(root, 'call-'));
    const path = join(dir, 'main.js');
    writeFileSync(path, text);
    writeFileSync(join(dir, 'error.js'), code);
    return verify([path], { isolated: true });
  };
  expect(await run(main)).toEqual({ verified: ['makeId'], diagnostics: [], mayThrow: ['makeId'] });
  expect((await run(main.replace('result >= 0', 'result > 0'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.anything(),
  });
  expect((await run(main, error + '\nFailure.invariant = () => {};')).verified).toEqual([]);
});

test('a TypeScript caller reads a field of an imported static factory result', async () => {
  const entry = `import {Index} from './index.js';
    /** @ensures result === 0 */
    export function start(): number { return Index.empty().size; }`;
  const helper = `export class Index {
    readonly size: number;
    constructor(size: number) { this.size = size; }
    /** @ensures Object.is(result.size, 0) */
    static empty(): Index { return new Index(0); }
  }`;
  const run = (main: string, lib = helper) => {
    const dir = mkdtempSync(join(root, 'factory-'));
    const path = join(dir, 'entry.ts');
    writeFileSync(path, main);
    writeFileSync(join(dir, 'index.ts'), lib);
    return verify([path]);
  };
  expect(await run(entry)).toMatchObject({ verified: expect.arrayContaining(['start']), diagnostics: [] });
  expect((await run(entry.replace('=== 0', '=== 1'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.anything(),
  });
  const changed = await run(entry + '\nIndex.empty = () => new Index(1);');
  expect(changed.verified).not.toContain('start');
  expect((await run(entry, helper.replace('new Index(0)', 'new Index(1)'))).verified).not.toContain('start');
});

test('a static factory runs the implicit constructor before writing a field', async () => {
  const source = `export class View {
    private text: string = '';
    /** @ensures target: result.text === text */
    static of(text: string): View {
      const view = new View();
      view.text = text;
      return view;
    }
  }`;
  await expectProofPair({
    source,
    name: 'View.of',
    property: 'result.text === text',
    replacement: 'result.text !== text',
    witness: {},
  });
});

test.each([false, true])('a static method constructs its receiver, isolated %s', async (isolated) => {
  const source = `export class Type {
    /** @param {string} type */
    constructor(type) { this.type = type; }
    /** @param {string} type
     * @returns {Type}
     * @ensures result.type === type
     */
    static get(type) { return new this(type); }
  }`;
  const factory = (code: string) => check('type.js', code, { isolated });
  expect(await factory(source)).toEqual({ verified: ['Type.get'], messages: [] });
  expect((await factory(source.replace('===', '!=='))).messages).toEqual(['Postcondition failed']);
  const child = "class Child extends Type { constructor() { super('other'); } }";
  expect((await factory(source + child)).messages).toContainEqual(expect.stringContaining('Cannot tell which class'));
  const other = await check(
    'type.js',
    source,
    { isolated },
    { 'child.js': "import { Type } from './type.js';\n" + child },
  );
  expect(other.verified).not.toContain('Type.get');
});
