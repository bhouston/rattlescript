import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A `number | null` field goes into a `number` field after a test (#3622).
const dir = resolve(mkdtempSync('tested-copies-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(body: string, members = '', before = '') {
  const file = join(dir, `case${count++}.ts`);
  const text = `${before}export class Meter {
  private last: number | null = 0;
  private shown: number = 0;
  ${members}
  reset(): void { this.last = null; }
  show(k: number): void { ${body} }
  /** @ensures typeof result === 'number' */
  value(): number { return this.shown; }
}
`;
  writeFileSync(file, text);
  const compilerOptions = { lib: ['lib.es2022.d.ts'], types: [], strict: true };
  const { verified, diagnostics } = await verify([file], { compilerOptions });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test.each<[body: string, members?: string]>([
  ['const last = this.last; if (last !== null) this.shown = last;'],
  ["const last = this.last; if (typeof last === 'number') this.shown = last;"],
  ['const last = this.last; if (last === null) return; this.shown = last;'],
  ['if (this.last !== null) this.shown = this.last;'],
  ["if (k > 0 && typeof this.last === 'number') { this.shown = this.last; }"],
  ['if (this.last === null) return; this.shown = this.last;'],
  ['this.shown = this.last !== null ? this.last : 0;'],
  // A constant keeps its value, whatever runs after the test.
  ['const last = this.last; if (last !== null) { this.reset(); this.shown = last; }'],
  ['const last = this.last; if (last !== null) { this.g; this.shown = last; }', 'get g(): number { return 1; }'],
  ['for (let i = 0; i < k; i++) { const last = this.last; if (last !== null) this.shown = last; this.reset(); }'],
  ['const last = this.more; if (last !== undefined) this.shown = last;', 'private more?: number;'],
  ['', 'go(last: number | null): void { if (last !== null) this.shown = last; }'],
  ['', 'go(other: Meter): void { if (other.last !== null) this.shown = other.last; }'],
])('accepts a store after a test: %s %s', async (body, members) => {
  expect(await check(body, members)).toEqual({ verified: ['Meter.value'], messages: [] });
});

const objects = `private o: any = {
    valueOf: () => { this.reset(); return 1; },
    toString: () => { this.reset(); return ''; },
    toJSON: () => { this.reset(); return 1; },
  };`;
const iterable = 'private it: Iterable<number> = this.all(); *all(): Generator<number> { this.reset(); }';
const getter = 'get g(): number { this.reset(); return 1; }';
const setter = 'set g(v: number) { this.reset(); }';
const between = (code: string) => `if (this.last !== null) { ${code} this.shown = this.last; }`;
test.each<[body: string, members?: string]>([
  // No test, or one that does not exclude null.
  ['this.shown = this.last;'],
  ['this.shown = this.last!;'],
  ['const last = this.last; this.shown = last as number;'],
  ['const last = this.last; if (last === null) this.shown = last as unknown as number;'],
  // Code that changes the field after the test.
  [between('this.reset();')],
  ['if (this.last === null) return; this.reset(); this.shown = this.last;'],
  ['const c: Meter = this; if (c.last !== null) { this.last = null; this.shown = c.last; }'],
  ["const c: Meter = this; if (c.last !== null) { this['last'] = null; this.shown = c.last; }"],
  [between('Object.assign(this, { last: null });')],
  [between("Reflect.set(this, 'last', null);")],
  [between("Object.defineProperty(this, 'last', { value: null });")],
  [between('[1].forEach(() => this.reset());')],
  // Code that runs without a call, or in a built-in function.
  [between('+this.o;'), objects],
  [between('`${this.o}`;'), objects],
  [between('this.o < 1;'), objects],
  [between('String(this.o);'), objects],
  [between('JSON.stringify(this.o);'), objects],
  [between('for (const x of this.it) {}'), iterable],
  [between('[...this.it];'), iterable],
  [between('Array.from(this.it);'), iterable],
  [
    between('({}) instanceof this.k;'),
    'private k: any = { [Symbol.hasInstance]: () => { this.reset(); return true; } };',
  ],
  [between('this.g;'), getter],
  [between("this['g'];"), getter],
  [between('const { g } = this;'), getter],
  [
    between('this.i.g;'),
    'private i: { g: number }; constructor() { const me = this; this.i = { get g() { me.reset(); return 1; } }; }',
  ],
  [between('this.g = 1;'), setter],
  ['if (this.last !== null && this.g > 0) this.shown = this.last;', getter],
  ['this.shown = this.last !== null ? (this.g, this.last) : 0;', getter],
  ['if (this.last !== null) this.me.shown = this.last;', 'get me(): Meter { this.reset(); return this; }'],
  // The field itself is a getter.
  [
    'if (this.w !== null) this.shown = this.w;',
    'private n = 0; get w(): number | null { return this.n++ ? null : 1; }',
  ],
  // A loop comes back to the store.
  ['for (this.last = 0; k < 2; ) { this.shown = this.last; this.reset(); k++; }'],
  ['if (this.last === null) return; do { this.shown = this.last; this.reset(); } while (k > 0);'],
  // A constant that gets its value under the older test.
  [between('this.g; const last = this.last; this.shown = last;'), getter],
  ['if (this.last !== null) { this.g; const a = this.last; const b = a; this.shown = b; }', getter],
  ["if (this['last'] !== null) { this.g; const a = k > 0 ? this.last : 0; this.shown = a; }", getter],
  // A nested function changes the variable.
  ['let last = this.last; const g = () => { last = null; }; if (last !== null) { g(); this.shown = last; }'],
  ['let last = this.last; const g = () => { [last] = [null]; }; if (last !== null) { g(); this.shown = last; }'],
  ['let last = this.last; const g = () => { for (last of [null]) {} }; if (last !== null) { g(); this.shown = last; }'],
  [
    '',
    'go(last: number | null): void { const g = () => { last = null; }; if (last !== null) { g(); this.shown = last; } }',
  ],
])('refuses a store that can be null: %s %s', async (body, members) => {
  expect((await check(body, members)).verified).toEqual([]);
});

test('says how to store a field that code can change after the test', async () => {
  const { messages } = await check(between('String(this.o);'), objects);
  expect(messages).toEqual([
    'Field shown is declared as number but holds this.last, which can be null or undefined there. Copy it to a constant, test the constant and store that',
  ]);
});

const mutable = 'let cur: number | null = 1;';
const zap = 'zap(): void { cur = null; }';
const changing = `let reads = 0;
interface Source { last: number | null }
class Changing implements Source { get last(): number | null { return reads++ ? null : 1; } }
export const go = (c: Meter) => c.copy(new Changing());
`;
test.each([
  ['if (this.last !== null) { const n = this.g; const o = { n: this.last }; this.shown = o.n; }', getter, ''],
  ['if (cur !== null) { this.zap(); this.shown = cur; }', zap, mutable],
  ['if (cur !== null) { this.zap(); this.shown = cur; }', 'zap(): void { [cur] = [null]; }', mutable],
  ['if (this.last !== null) { this.reset(); this.set(this.last); }', 'set(x: number) { this.shown = x; }', ''],
  ['if (cur !== null) { clear(); this.shown = cur; }', '', mutable + 'function clear() { cur = null; }'],
  ['', 'copy(d: Source) { if (d.last !== null) this.shown = d.last; }', changing],
])('a tested value can change before the store %s %s', async (body, members, before) => {
  const { verified, messages } = await check(body, members, before);
  expect(verified).toEqual([]);
  expect(messages.join(' ')).toContain('can change it after a check');
});

test.each([
  ['if (this.last !== null) { const o = { n: this.last }; const n = this.g; this.shown = o.n; }', getter, ''],
  ['const n = cur; if (n !== null) { this.zap(); this.shown = n; }', zap, mutable],
  ['', 'copy(d: Source) { const n = d.last; if (n !== null) this.shown = n; }', changing],
])('a tested snapshot keeps its value %s %s', async (body, members, before) => {
  const { verified, messages } = await check(body, members, before);
  expect(verified, messages.join(' ')).toEqual(['Meter.value']);
});
