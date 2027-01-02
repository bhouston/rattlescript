import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// A write through a field or a container of a wider type changes the object that other code put there. The functions and
// the methods that read the object under its own type are refused.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-member-origins-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
const types = `export interface PI { action: string; n: number }
export interface RA { n?: unknown }
export class Box {
  n: number = 1;
  /** @ensures result === true */
  get(): boolean { return typeof this.n === 'number'; }
}
/** @ensures result === true */
export function read(p: PI): boolean { return typeof p.n === 'number'; }
`;
async function check(code: string) {
  const file = join(dir, `origins${++index}.ts`);
  writeFileSync(file, types + code);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map(({ message }) => message).join('\n') };
}
/** What the program really gives. */
function run(code: string, witness: string) {
  const { outputText } = ts.transpileModule(`${types}${code}\nfunction run() { ${witness} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return evaluate(outputText, 'run').run();
}

const pi = "const p: PI = { action: 'a', n: 1 }; ";
const held = (members: string) => `export class H {
  a: RA = {};
  ${members}
}
`;
// The first column names the reader that the write makes wrong.
test.each<[string, string, string, string]>([
  [
    'read',
    'a field of a class',
    held("set(p: PI): void { this.a = p; } poison(): void { this.a.n = 'x'; }"),
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'a copy of the field',
    held("set(p: PI): void { this.a = p; } poison(): void { const { a } = this; a.n = 'x'; }"),
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'another name of the object with the field',
    held('') +
      "export function set(h: H, p: PI): void { const o = h; o.a = p; } export function poison(h: H): void { h.a.n = 'x'; }",
    pi + 'const h = new H(); set(h, p); poison(h); return read(p);',
  ],
  [
    'read',
    'an assertion',
    held("set(p: PI): void { (this as H).a = p; } poison(): void { this.a!.n = 'x'; }"),
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'a closure',
    held("set(p: PI): () => void { const put = () => { this.a = p; }; put(); return () => { this.a.n = 'x'; }; }"),
    pi + 'const h = new H(); h.set(p)(); return read(p);',
  ],
  [
    'read',
    'a parameter property',
    "export class H { constructor(public a: RA) {} poison(): void { this.a.n = 'x'; } } export function hold(p: PI): H { return new H(p); }",
    pi + 'hold(p).poison(); return read(p);',
  ],
  [
    'read',
    'an initial value',
    "export const shared: PI = { action: 'a', n: 1 }; export class H { a: RA = shared; poison(): void { this.a.n = 'x'; } }",
    'new H().poison(); return read(shared);',
  ],
  [
    'read',
    'a field of a subclass',
    held("poison(): void { this.a.n = 'x'; }") + 'export class S extends H { set(p: PI): void { this.a = p; } }',
    pi + 'const h = new S(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'a field of an interface',
    "interface Hold { a: RA } export function set(h: Hold, p: PI): void { h.a = p; } export function poison(h: Hold): void { h.a.n = 'x'; }",
    pi + 'const h = { a: {} }; set(h, p); poison(h); return read(p);',
  ],
  [
    'read',
    'a member of a literal',
    "interface Hold { a: RA } export function hold(p: PI): Hold { return { a: p }; } export function poison(h: Hold): void { h.a.n = 'x'; }",
    pi + 'poison(hold(p)); return read(p);',
  ],
  [
    'read',
    'a generic class',
    "export class H<T> { a: T; constructor(a: T) { this.a = a; } set(a: T): void { this.a = a; } } export function set(h: H<RA>, p: PI): void { h.set(p); } export function poison(h: H<RA>): void { h.a.n = 'x'; }",
    pi + 'const h = new H<RA>({}); set(h, p); poison(h); return read(p);',
  ],
  [
    'read',
    'Object.assign',
    held("set(p: PI): void { Object.assign(this, { a: p }); } poison(): void { this.a.n = 'x'; }"),
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'a pattern',
    held("set(p: PI): void { [this.a] = [p]; } poison(): void { this.a.n = 'x'; }"),
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'an array in a field',
    "export class H { xs: RA[] = []; set(p: PI): void { this.xs.push(p); } poison(): void { this.xs[0]!.n = 'x'; } }",
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'read',
    'another name of a Map',
    "export function f(p: PI): void { const m = new Map<string, RA>(); const same = m; same.set('a', p); m.get('a')!.n = 'x'; }",
    pi + 'f(p); return read(p);',
  ],
  [
    'read',
    'a field in two steps',
    "export class In { a: RA = {}; } export class H { i = new In(); set(p: PI): void { this.i.a = p; } poison(): void { const { i } = this; i.a.n = 'x'; } }",
    pi + 'const h = new H(); h.set(p); h.poison(); return read(p);',
  ],
  [
    'Box.get',
    'a container of type any',
    "export function f(k: string) { const o = new Box(); const box: any = {}; const same = box; same.a = o; box.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a name in a container of type any',
    "export function f() { const o = new Box(); const box: any = {}; const same = box; same.a = o; box.a.n = 'x'; return o.get(); }",
    'return f();',
  ],
  [
    'Box.get',
    'a container of type any under its first name',
    "export function f(k: string) { const o = new Box(); const box: any = {}; const same = box; box.a = o; same.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'two other names',
    "export function f(k: string) { const o = new Box(); const box: any = {}; const one = box; const two = box; one.a = o; two.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a calculated name',
    "export function f(k: string, j: string) { const o = new Box(); const box: any = {}; const same = box; same[j] = o; box.a[k] = 'x'; return o.get(); }",
    "return f('n', 'a');",
  ],
  [
    'Box.get',
    'a parameter of type any',
    "export function f(box: any, k: string) { const o = new Box(); const same = box; same.a = o; box.a[k] = 'x'; return o.get(); }",
    "return f({}, 'n');",
  ],
  [
    'Box.get',
    'a closure over the container',
    "export function f(k: string) { const o = new Box(); const box: any = {}; const same = box; const put = () => { same.a = o; }; put(); box.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a helper that fills the container',
    "function put(to: any, o: Box) { to.a = o; } export function f(k: string) { const o = new Box(); const box: any = {}; put(box, o); box.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a container with a declared type',
    "export function f(k: string) { const o = new Box(); const real: { a: unknown } = { a: 1 }; const box: any = real; real.a = o; box.a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a field of type any',
    "export class K { box: any = {}; put(o: Box) { this.box.a = o; } poison(k: string) { this.box.a[k] = 'x'; } }",
    "const o = new Box(); const k = new K(); k.put(o); k.poison('n'); return o.get();",
  ],
  [
    'Box.get',
    'two aliases sharing a store but reading different paths',
    "export function f(flag: boolean, k: string) { const o = new Box(); const a: any = {}, b: any = {}; const same = flag ? a : b; same.item = { left: {}, right: o }; same.item.left[k] = 'x'; a.item.right[k] = 'x'; return o.get(); }",
    "return f(true, 'n');",
  ],
  [
    'Box.get',
    'a list of type any',
    "export function f(k: string) { const o = new Box(); const box: any = []; const same = box; same.push(o); box[0][k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'Box.get',
    'a cast',
    "export function f(k: string) { const o = new Box(); const box = {}; (box as any).a = o; (box as any).a[k] = 'x'; return o.get(); }",
    "return f('n');",
  ],
  [
    'read',
    'a container of type any with a plain object',
    "export function f(p: PI, k: string): void { const box: any = {}; const same = box; same.a = p; box.a[k] = 'x'; }",
    pi + "f(p, 'n'); return read(p);",
  ],
  [
    'Setter.get',
    'a method of an object in a container of type any',
    "export class Setter { n: number = 1; set(v: number): void { this.n = v; } /** @ensures result === true */ get(): boolean { return typeof this.n === 'number'; } } export function f() { const o = new Setter(); const box: any = {}; const same = box; same.a = o; box.a.set('x'); return o.get(); }",
    'return f();',
  ],
])('refuses %s after a write through %s', async (reader, _name, code, witness) => {
  const { verified, messages } = await check(code);
  expect.soft(run(code, witness)).toBe(false);
  expect(verified, messages).not.toContain(reader);
});

// A write through the type of `a` counts for each class that fits it, so these compare only the function.
test.each<[string, string, string]>([
  ['read', 'a copy', held("set(p: PI): void { this.a = { ...p }; } poison(): void { this.a.n = 'x'; }")],
  ['read', 'a new object', held("set(p: PI): void { this.a = { n: p.n }; } poison(): void { this.a.n = 'x'; }")],
  [
    'read',
    'a copy by Object.assign',
    held("set(p: PI): void { this.a = Object.assign({}, p); } poison(): void { this.a.n = 'x'; }"),
  ],
  [
    'read',
    'an object in another field',
    held("b: RA = {}; set(p: PI): void { this.b = p; } poison(): void { this.a.n = 'x'; }"),
  ],
  [
    'read',
    'a field of an unrelated class',
    held("poison(): void { this.a.n = 'x'; }") +
      'export class O { a: RA = {}; private own = 1; set(p: PI): void { this.a = p; } }',
  ],
  ['read', 'a right value', held('set(p: PI): void { this.a = p; } poison(): void { this.a.n = 2; }')],
  ['read', 'a write before only reads', held('set(p: PI): void { this.a = p; } seen(): unknown { return this.a.n; }')],
  [
    'Box.get',
    'repeated aliases to objects outside the checked instance',
    "export function f(flag: boolean, k: string) { const o = new Box(); const a: any = {}, b: any = {}; const same = flag ? a : b; same.item = { left: {}, right: {} }; same.item.left[k] = 'x'; same.item.right[k] = 'x'; return o.get(); }",
  ],
  [
    'Box.get',
    'another container of type any',
    "export function f(k: string) { const o = new Box(); const box: any = { a: {} }; const other: any = {}; other.a = o; box.a[k] = 'x'; return o.get(); }",
  ],
])('verifies %s after %s', async (reader, _name, code) => {
  const { verified, messages } = await check(code);
  expect(verified, messages).toContain(reader);
});
