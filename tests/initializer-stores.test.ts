// A store outside the checked methods that breaks an invariant, in code that no other message covers (#931). Each wrong
// program must be reported in a check of named files, and a run in Node shows that it really breaks the contract.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-initializer-stores-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function folder(files: Record<string, string>) {
  const dir = join(root, String(count++));
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
/** Check the first of the files by its name. */
async function check(files: Record<string, string>) {
  const dir = folder(files);
  const { verified, diagnostics } = await verify([join(dir, Object.keys(files)[0]!)]);
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}
/** What `get` returns after the code of a file and `use` have run in Node. */
function run(source: string, use: string): number {
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, experimentalDecorators: true };
  const js = ts.transpileModule(source, { compilerOptions: options }).outputText;
  const body = js.replace(/^\s*export default /gm, 'const standard = ').replace(/^\s*export\s+/gm, '');
  return new Function(`${body}\n${use}`)() as number;
}

const base = `/** @invariant this.x >= 0 */
export class B {
  x: number = 0;
  constructor() {}
  /** @ensures result >= 0 */
  get(): number { return this.x; }
}
`;
const verified = ['B.constructor', 'B.get'];
const unusable =
  /Cannot use the invariant of B, because field x is changed in line \d+ of \w+\.[jt]s by code that is not checked/;
const called = (target: string) => `const b = new B(); ${target}; return b.get();`;

/** The name, the code with `STORE` for the store, and the code that Node runs after it. */
const forms: [string, string, string][] = [
  ['a method of an object literal', 'export const o = { poke(b: B) { STORE } };', called('o.poke(b)')],
  ['a method of a class expression', 'export const E = class { poke(b: B) { STORE } };', called('new E().poke(b)')],
  ['an arrow function in a field', 'export const o = { poke: (b: B) => { STORE } };', called('o.poke(b)')],
  ['a function in an array', 'export const fs = [function (b: B) { STORE }];', called('fs[0](b)')],
  [
    'a function in a nested literal',
    'export const o = { deep: { fs: [(b: B) => () => { STORE }] } };',
    called('o.deep.fs[0](b)()'),
  ],
  [
    'a function that runs at once',
    'export const made = (() => { const b = new B(); STORE return b; })();',
    'return made.get();',
  ],
  ['a setter of an object literal', 'export const o = { set v(b: B) { STORE } };', called('o.v = b')],
  [
    'a getter of an object literal',
    'const b = new B();\nexport const o = { get v() { STORE return 1; } };',
    'o.v; return b.get();',
  ],
  [
    'a default value of a parameter',
    'export const o = { poke(b: B, n = (STORE_VALUE)) { return n; } };',
    called('o.poke(b)'),
  ],
  ['the value of a let', 'export let o = { poke(b: B) { STORE } };', called('o.poke(b)')],
  ['the value of a var', 'export var o = { poke(b: B) { STORE } };', called('o.poke(b)')],
  ['a default export', 'export default { poke(b: B) { STORE } };', called('standard.poke(b)')],
  [
    'a static block',
    'export class Z { static made = new B(); static { const b = Z.made; STORE } }',
    'return Z.made.get();',
  ],
  [
    'the value of a static field',
    'export class Z { static made = ((b: B) => { STORE return b; })(new B()); }',
    'return Z.made.get();',
  ],
  ['a static method of another class', 'export class Z { static poke(b: B): void { STORE } }', called('Z.poke(b)')],
  ['a statement at the top level', 'const b = new B();\nSTORE', 'return b.get();'],
  ['an if at the top level', 'const b = new B();\nif (b.get() === 0) { STORE }', 'return b.get();'],
  ['a loop at the top level', 'const b = new B();\nfor (let i = 0; i < 1; i++) { STORE }', 'return b.get();'],
  ['a call at the top level', 'const made = new B();\n((b: B) => { STORE })(made);', 'return made.get();'],
  [
    'a decorator',
    'const made = new B();\nfunction d(b: B) { return (c: unknown) => { STORE }; }\n@d(made)\nexport class Z {}',
    'return made.get();',
  ],
  ['a function of a namespace', 'export namespace N { export function poke(b: B) { STORE } }', called('N.poke(b)')],
];

describe('a store that breaks an invariant is reported in a check of named files', () => {
  test.each(forms)('in %s', async (_, code, use) => {
    const source = (store: string, value: string) =>
      base + code.replace('STORE_VALUE', value).replace('STORE', store) + '\n';
    const wrong = source('b.x = -1;', 'b.x = -1');
    const report = await check({ 'main.ts': wrong });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(unusable);
    expect(run(wrong, use)).toBe(-1);
    // Without the store, the methods of the class verify. Some forms have a message of their own.
    const right = await check({ 'main.ts': source('void b.x;', 'b.x') });
    expect(right.verified).toEqual(verified);
    expect(right.messages.join('\n')).not.toMatch(unusable);
  });

  test.each([
    ['a calculated key that is a literal', "b['x'] = -1;"],
    ['Object.assign', 'Object.assign(b, { x: -1 });'],
    ['a compound assignment', 'b.x -= 1;'],
    ['a decrement', 'b.x--;'],
    ['a pattern', '({ x: b.x } = { x: -1 });'],
  ])('through %s', async (_, store) => {
    const wrong = `${base}export const o = { poke(b: B) { ${store} } };\n`;
    const report = await check({ 'main.ts': wrong });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(unusable);
    expect(run(wrong, called('o.poke(b)'))).toBe(-1);
  });

  test('in a static method of the class itself', async () => {
    const source = (store: string) =>
      base.replace('  /** @ensures', `  static make(): B { const b = new B(); ${store} return b; }\n  /** @ensures`);
    const report = await check({ 'main.ts': source('b.x = -1;') });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(unusable);
    expect(run(source('b.x = -1;'), 'return B.make().get();')).toBe(-1);
    expect(await check({ 'main.ts': source('') })).toEqual({ verified, messages: [] });
  });

  test('in a file that the checked file imports', async () => {
    const files = (store: string) => ({
      'main.ts': `import { B } from './b.js';
import './other.js';
export class A {
  n: number = 0;
  /** @ensures result >= 0 */
  m(b: B): number { return b.get(); }
}
`,
      'b.ts': base,
      'other.ts': `import { B } from './b.js';\nexport const o = { poke(b: B) { ${store} } };\nexport const one = 1;\n`,
    });
    const report = await check(files('b.x = -1;'));
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(unusable);
    const right = await check(files('void b.x;'));
    expect(right.verified).toEqual(['A.m', ...verified]);
    expect(right.messages.join('\n')).not.toMatch(unusable);
  });

  test('in JavaScript', async () => {
    const source = (store: string) => `/** @invariant this.x >= 0 */
export class B {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @returns {number}
   * @ensures result >= 0 */
  get() { return this.x; }
}
export const o = {
  /** @param {B} b */
  poke(b) { ${store} },
};
`;
    const report = await check({ 'main.js': source('b.x = -1;') });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(unusable);
    expect(run(source('b.x = -1;'), called('o.poke(b)'))).toBe(-1);
    const right = await check({ 'main.js': source('void b.x;') });
    expect(right.verified).toContain('B.get');
    expect(right.messages.join('\n')).not.toMatch(unusable);
  });

  test('and a store to a field that no invariant reads is none', async () => {
    const source = base.replace('x: number = 0;', 'x: number = 0;\n  y: number = 0;');
    const report = await check({ 'main.ts': source + 'export const o = { poke(b: B) { b.y = -1; } };\n' });
    expect(report).toEqual({ verified, messages: [] });
  });
});

test('a project check reports the same store and verifies the same twin', async () => {
  const project = async (store: string) => {
    const options = { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, types: [] };
    const dir = folder({
      'tsconfig.json': JSON.stringify({ compilerOptions: options, include: ['*'] }),
      'main.ts': `${base}export const o = { poke(b: B) { ${store} } };\n`,
    });
    const { files, compilerOptions } = loadProject([], { project: dir });
    const { verified: names, diagnostics } = await verify(files, { compilerOptions, contractsOnly: true });
    return { verified: names.toSorted(), messages: diagnostics.map((d) => d.message) };
  };
  const wrong = await project('b.x = -1;');
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages.join('\n')).toMatch(unusable);
  expect(await project('void b.x;')).toEqual({ verified, messages: [] });
});

// The method checker reads the JavaScript form of a TypeScript file, and the search for stores asks it for the base.
describe('a subclass whose base class is in another TypeScript file', () => {
  const derived = (store: string) => `export class D extends B {
  constructor() { super(); }
  /** @ensures result === 1 */
  one(): number { return 1; }
  set(): void { ${store} }
}
`;
  const all = [...verified, 'D.constructor', 'D.one', 'D.set'];
  const files = (store: string) => ({ 'b.ts': base, 'd.ts': `import { B } from './b.js';\n${derived(store)}` });
  const named = async (store: string) => {
    const dir = folder(files(store));
    const report = await verify([join(dir, 'b.ts'), join(dir, 'd.ts')]);
    return { verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
  };
  const project = async (store: string) => {
    const options = { target: 'es2022', module: 'nodenext', strict: true, types: [] };
    const dir = folder({
      'tsconfig.json': JSON.stringify({ compilerOptions: options, include: ['*'] }),
      ...files(store),
    });
    const loaded = loadProject([], { project: dir });
    const report = await verify(loaded.files, { compilerOptions: loaded.compilerOptions, contractsOnly: true });
    return { verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
  };

  test.each([
    ['named files', named],
    ['a project check', project],
  ])('keeps the invariant in a member without a contract: %s', async (_, check) => {
    expect(await check('this.x = 7;')).toEqual({ verified: all, messages: [] });
    const wrong = await check('this.x = -1;');
    expect(wrong.verified).not.toContain('D.set');
    expect(wrong.messages).toHaveLength(1);
    expect(run(base + derived('this.x = -1;'), 'const d = new D(); d.set(); return d.get();')).toBe(-1);
  });
});

// The write happens under a type that does not fit B directly. The value got there in several steps.
test.each([
  'const m: Sized = b; const low = (o: { x: number; id?: string }) => { o.x = -1; }; low(m);',
  'const m: Sized = b; const o = m as E; o.x = -1;',
  'const m: Sized = b; function isE(p: Sized): p is E { return true; } if (isE(m)) m.x = -1;',
  'const list: E[] = [GIVEN]; list[0]!.x = -1;',
  'const box: { p: E } = { p: GIVEN }; box.p.x = -1;',
  'const list: E[] = [...[GIVEN]]; list[0]!.x = -1;',
  '[GIVEN].forEach((o: E) => { o.x = -1; });',
  'const make = (): E => GIVEN; make().x = -1;',
  'function low<U extends E>(o: U) { o.x = -1; } low(GIVEN);',
  '(h.o as Sized) = b; h.o.x = -1;',
  '(h.o as unknown) = b; h.o.x = -1;',
  '(h.o as object) = b; h.o.x = -1;',
  '(h.l as unknown as B[]) = [b]; h.l[0]!.x = -1;',
  '[...(h.l as unknown as B[])] = [b]; h.l[0]!.x = -1;',
  'let k = { o: new Q() }; (k as unknown as { o: B }) = { o: b }; k.o.x = -1;',
  '(h as unknown as { o: B }).o = b; h.o.x = -1;',
  'function set<U>(u: U) { (h.o as unknown as U) = u; } set(b); h.o.x = -1;',
  "(h.o as unknown as string) = b as unknown as 'a'; h.o.x = -1;",
  'const n = ((h.b as null) = h.c as any); (n as unknown as Q).x = -1;',
  'const p: { z: Q } = q; p.z.x = -1;',
  'const { z }: { z: Q } = q; z.x = -1;',
  'let z = new Q(); ({ z } = q); z.x = -1;',
  'let z = new Q(); ({ z: z } = q); z.x = -1;',
  'const p: Q[] = ks; p[0]!.x = -1;',
  'let z = new Q(); [z] = ks; z.x = -1;',
  'let z = new Q(); for (z of ks) z.x = -1;',
])('a store through another type still breaks an invariant: %s', async (body) => {
  const source =
    base.replace('x: number = 0;', 'x: number = 0; id = 1;') +
    `
interface Sized { x: number }
interface E extends Sized { extra: string }
class Q { x = 0; }
const b = new B();
const h = { o: new Q(), l: [new Q()], b: null, c: b };
const q = { z: b }, ks = [b];
${body.replace('GIVEN', "Object.assign(b, { extra: '' })")}
`;
  expect(run(source, 'return b.get();')).toBe(-1);
  const report = await check({ 'main.ts': source });
  expect(report.messages.join('\n')).toMatch(unusable);
  expect(report.verified).not.toContain('B.get');
});
