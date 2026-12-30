import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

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
