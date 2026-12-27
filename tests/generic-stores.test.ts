import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Stores of a value with another type that the place of the type error, or the lack of one, hides.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-generic-stores-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(files: Record<string, string>, isolated = false) {
  const folder = mkdtempSync(join(dir, `${++index}-`));
  const paths = Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
  const { verified, diagnostics } = await verify(paths, { isolated });
  return { verified: [...verified].sort(), messages: diagnostics.map((d) => d.message).join('\n') };
}

const lamp = (field = 'x: number = 0;') => `export class Lamp {
  ${field}
  mode: 'on' | 'off' = 'on';
  /** @ensures result */
  number(): boolean { return this.x > 0 || this.x <= 0 || Number.isNaN(this.x); }
  /** @ensures result */
  known(): boolean { return this.mode === 'on' || this.mode === 'off'; }
}
`;
const all = ['Lamp.known', 'Lamp.number'];
const use = (code: string) =>
  check({ 'lamp.ts': lamp(), 'use.ts': `import { Lamp } from './lamp.js';\nexport class Other { y = 0; }\n${code}\n` });

test.each([
  ['function set<T extends Lamp, K extends keyof T>(l: T, k: K) { l[k] = "a"; }', []],
  ['function set<T extends object, K extends keyof T>(l: T, k: K) { l[k] = "a"; }', []],
  ['function set(l: Lamp) { l.mode += "no"; }', ['Lamp.number']],
  ['function set(l: Lamp) { l["mode"] += "no"; }', ['Lamp.number']],
])('rejects the readers of a field after %s', async (code, verified) => {
  const result = await use(`export ${code}`);
  expect(result.verified).toEqual(verified);
  expect(result.messages).toContain('is given a value of another type in line 3 of use.ts');
});

test.each([
  'function set<T extends Lamp, K extends keyof T>(l: T, k: K, v: T[K]) { l[k] = v; }',
  'function set<K extends keyof Other>(o: Other, k: K) { o[k] = "a"; }',
  'function set(l: Lamp, n: number) { l.x += n; l.x++; l.mode ??= "on"; l.mode = n > 1 ? "on" : "off"; }',
])('keeps the readers after %s', async (code) => {
  expect((await use(`export ${code}`)).verified).toEqual(all);
});

test('rejects the readers of a field that nothing sets', async () => {
  const result = await check({ 'lamp.ts': lamp('x: number;') });
  expect(result.verified).toEqual(['Lamp.known']);
  expect(result.messages).toContain('x can be undefined in a new Lamp');
  const set = await check({ 'lamp.ts': lamp('x: number; constructor() { this.x = 1; }') });
  expect(set.verified).toEqual(all);
});

const pattern = (store: string) => ({
  'lamp.js': `export class Lamp {
  constructor(xs) {
    ${store}
  }
  /** @returns {number}
   * @ensures Object.is(result, this.x) */
  read() { return this.x; }
}
`,
});
test.each([
  '[this.x] = xs;',
  '[this.x = 1] = xs;',
  '[...this.x] = xs;',
  '({ a: this.x } = xs);',
  '({ ...this.x } = xs);',
  'for (this.x of xs);',
])('rejects an undeclared field that gets its value from %s', async (store) => {
  const { verified, messages } = await check(pattern(store), true);
  expect(verified).toEqual([]);
  expect(messages).toContain('Field x gets a value from a pattern or a loop in line 3. Declare its type');
});
test.each(['this.x = 1; this.y = [this.x];', 'this.x = 1; this.y = { a: this.x };', 'this.x = 1; [this.y] = xs;'])(
  'accepts an undeclared field in %s',
  async (store) => {
    expect((await check(pattern(store), true)).verified).toEqual(['Lamp.read']);
  },
);

const box = (size = 'size: number = 1;') => `export class In { ${size} }
export class Box<T> { value: T; inner: In = new In(); ${size} constructor(value: T) { this.value = value; } }
export class User {
  box: Box<number> = new Box<number>(1);
  /** @ensures result === 1 */
  one(): number { return 1; }
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(): number { return this.box.size; }
  /** @ensures result !== result || result <= 0 || result > 0 */
  deep(): number { return this.box.inner.size; }
}
`;
const store = (code: string) => `export function set(b: Box<number>): void {\n  // @ts-ignore\n  ${code}\n}\n`;
test.each([
  [
    'a correct store',
    box() + 'export const set = (b: Box<number>) => { b.size = 2; };\n',
    ['User.deep', 'User.read'],
    '',
  ],
  ['a wrong store', box() + store("b.size = 'a';"), ['User.deep'], 'Field size is given a value of another type'],
  ['a wrong store in an inner object', box() + store("b.inner.size = 'a';"), ['User.read'], 'Field size is given'],
  ['a getter', box('get size(): number { return Math.random(); }'), [], 'Accessor Box.size cannot be read'],
  ['no value', box('size!: number;'), [], 'size can be undefined in a new Box'],
])('checks the fields of an object of a generic class with %s', async (_, code, verified, message) => {
  const result = await check({ 'box.ts': code });
  expect(result.verified.filter((name) => name.startsWith('User.'))).toEqual([...verified, 'User.one'].sort());
  expect(result.messages).toContain(message);
});
