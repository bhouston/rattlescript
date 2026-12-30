import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript accepts `() => 5` as a function of the type `() => void`, and gives `v() ?? 'a'` the type string (#2356).
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-void-results-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(files: Record<string, string>) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return verify([join(folder, 'a.ts')], { compilerOptions: { strict: true } });
}

const source = (body: string, members = '', before = '') => `const v: () => void = () => 5;
const text = v as () => string | void;
function plain(): void {}
function find(n: number): string | void { if (n > 0) return 'x'; }
function wrong(): string { return v() ?? 'a'; }
function later(f: () => void): string { return f() ?? 'a'; }
function same<T>(x: T): T { return x; }
async function wait(): Promise<void> { return v(); }
class Base { run(): void {} }
class Derived extends Base { run(): number { return 5; } }
const base = (): Base => new Derived();
${before}
export class D {
  t: string = 'a';
  ${members}
  async mark(): Promise<void> { ${body} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}
`;

// Whether the field still has a string after `mark`, as Node finds too.
const cases: [name: string, holds: boolean, source: string][] = [
  ['??', false, source("this.t = v() ?? 'a';")],
  ['a non-null assertion', false, source('this.t = v()!;')],
  ['a conditional', false, source("this.t = this.t ? v() ?? 'a' : 'b';")],
  ['||', false, source("this.t = text() || 'a';")],
  ['a check of a variable', false, source('const x = text(); if (x) this.t = x;')],
  ['a check before a return', false, source('const x = text(); if (x === undefined) return; this.t = x;')],
  ['a constant', false, source("const x = v(); this.t = x ?? 'a';")],
  ['a variable that is set later', false, source("let x: string | void; x = v(); this.t = x ?? 'a';")],
  ['the result of a function', false, source('this.t = wrong();')],
  ['a callback', false, source('this.t = later(() => 5);')],
  [
    'a parameter that is a callback',
    false,
    source('this.set(() => 5);', "set(f: () => void) { this.t = f() ?? 'a'; }"),
  ],
  ['a generic function', false, source("this.t = same(v()) ?? 'a';")],
  ['a promise', false, source("this.t = (await wait()) ?? 'a';")],
  ['a method of a derived class', false, source("this.t = base().run() ?? 'a';")],
  ['a function in a field', false, source("this.f = () => 5; this.t = this.f() ?? 'a';", 'f: () => void = v;')],
  ['an argument', false, source("this.set(v() ?? 'a');", 'set(x: string) { this.t = x; }')],
  [
    'an object as an argument',
    false,
    source("this.set({ s: v() ?? 'a' });", 'set(o: { s: string }) { this.t = o.s; }'),
  ],
  ['a pattern in a parameter', false, source('this.set({ s: wrong() });', 'set({ s }: { s: string }) { this.t = s; }')],
  ['a setter', false, source('this.u = wrong();', 'set u(x: string) { this.t = x; }')],
  ['a default in a pattern', false, source("const { s = 'a' } = { s: v() }; this.t = s;")],
  ['a pattern of an array', false, source("const [s] = [v() ?? 'a']; this.t = s;")],
  ['a pattern of an object', false, source("const { s } = { s: v() ?? 'a' }; this.t = s;")],
  ['a store in a pattern', false, source("[this.t] = [v() ?? 'a'];")],
  ['a loop', false, source("for (const s of [v() ?? 'a']) this.t = s;")],
  ['an array', false, source("const xs = ['a']; xs[0] = wrong(); this.t = xs[0]!;")],
  ['push', false, source('this.xs = []; this.xs.push(wrong()); this.t = this.xs[0]!;', 'xs: string[] = [];')],
  ['Object.assign', false, source("Object.assign(this, { t: v() ?? 'a' });")],
  [
    'an interface',
    false,
    source('put(this);', '', 'interface Of { t: string }\nfunction put(o: Of) { o.t = wrong(); }'),
  ],

  ['an ignored result', true, source("v(); [1].forEach(() => v()); void v(); this.t = 'b';")],
  ['a returned result', true, source("this.t = 'b'; return v();")],
  ['an ignored result of a callback', true, source('this.set(() => 5);', "set(f: () => void) { f(); this.t = 'c'; }")],
  ['a function that is stored', true, source("this.f = () => 5; this.f(); this.t = 'b';", 'f: () => void = v;')],
  ['a field that takes any value', true, source("this.u = v(); this.t = 'b';", 'u: unknown = 1;')],
  ['the left side of a comma', true, source("this.t = (v(), 'b');")],
  ['a function without a result', true, source("this.t = plain() ?? 'a';")],
  ['a function that returns a string or nothing', true, source("this.t = find(1) ?? 'a';")],
  ['a test with typeof', true, source("const x = text(); if (typeof x === 'string') this.t = x;")],
  ['a conditional with typeof', true, source("const x = text(); this.t = typeof x === 'string' ? x : 'a';")],
];
test.each(cases)('%s', async (_, holds, text) => {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const code = ts.transpileModule(text, { compilerOptions }).outputText;
  const { D } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(code));
  const d = new D();
  await d.mark();
  expect(d.ok()).toBe(holds);
  const { verified, diagnostics } = await check({ 'a.ts': text });
  const messages = diagnostics.map((one) => one.message).join('\n');
  if (holds) expect(verified, messages).toContain('D.ok');
  else {
    expect(verified).not.toContain('D.ok');
    expect(messages).toMatch(
      /Field t is given a value of another type.* because it comes from a function with the result void/,
    );
  }
});

test('a function of another file', async () => {
  const report = await check({
    'set.ts': "const v: () => void = () => 5;\nexport function where(): string { return v() ?? 'a'; }\n",
    'a.ts': `import { where } from './set.js';
export class D {
  t: string = '';
  mark(): void { this.t = where(); }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}
`,
  });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(
    'Field t is given a value of another type in line 4 of a.ts: where() can give a value of any type',
  );
});
