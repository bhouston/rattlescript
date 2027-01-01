import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Stores of a value with another type that the place of the type error, or the lack of one, hides.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-generic-stores-'));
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

test('a spread in another call does not affect the result of an identity function (#2348)', async () => {
  const result = await check({
    'p.ts': `type Opt = { size: number };
      function keep<T>(x: T): T { return x; }
      export class P {
        n: number = 0;
        part(x: Partial<Opt>): void {
          keep({ size: 2, ...x });
          this.n = keep(3);
        }
        /** @ensures result === true */
        ok(): boolean { return typeof this.n === 'number'; }
      }`,
  });
  expect(result.verified, result.messages).toContain('P.ok');
});

test('a spread returned by the identity call still affects the stored field (#2348)', async () => {
  const result = await check({
    'p.ts': `type Opt = { size: number };
      function keep<T>(x: T): T { return x; }
      export class P {
        n: number = 0;
        part(x: Partial<Opt>): void {
          keep(3);
          this.n = keep({ size: 2, ...x }).size;
        }
        /** @ensures result === true */
        ok(): boolean { return typeof this.n === 'number'; }
      }`,
  });
  expect(result.verified).not.toContain('P.ok');
  expect(result.messages).toContain('Field n');
});

test.each<[string, string[], string?]>([
  // The class can get the wrong value in any field, so its message names the type error.
  [
    'function set<T extends Lamp, K extends keyof T>(l: T, k: K) { l[k] = "a"; }',
    [],
    'Lamp uses code with a type error',
  ],
  [
    'function set<T extends object, K extends keyof T>(l: T, k: K) { l[k] = "a"; }',
    [],
    'Lamp uses code with a type error',
  ],
  // A caller can give K a union of keys (#3690).
  ['function set<T extends Lamp, K extends keyof T>(l: T, k: K, v: T[K]) { l[k] = v; }', []],
  ['function set(l: Lamp) { l.mode += "no"; }', ['Lamp.number']],
  ['function set(l: Lamp) { l["mode"] += "no"; }', ['Lamp.number']],
])('rejects the readers of a field after %s', async (code, verified, message = 'is given a value of another type') => {
  const result = await use(`export ${code}`);
  expect(result.verified).toEqual(verified);
  expect(result.messages).toContain(message);
});

test.each([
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

describe.each([
  ['with type arguments', '<T>', '<number>'],
  ['without type arguments', '', ''],
])('an object of a class %s', (_, parameter, argument) => {
  const files = (inner: string, read = 'this.box.inner.size', store = '(b: In) => { b.size = 2; }', box = '') => ({
    'box.ts': `export class Leaf { size: number = 1; }
export class In { size: number = 1; leaf: Leaf = new Leaf(); maybe: Leaf | null = null; }
export interface Sized { size: number; }
export interface Other { size: string; }
type Alias = In;
export class Box${parameter} { size: number = 1; n: number; ${inner} constructor(n: number) { this.n = n; } }
export class User {
  box: ${box || `Box${argument}`} = new Box${argument}(1);
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(): number { return ${read}; }
}
// @ts-ignore
export const set = ${store};
`,
  });
  const bad = "(b: In) => { b.size = 'a'; }";
  const verified = async (code: Record<string, string>) => (await check(code)).verified.includes('User.read');

  test.each([
    'inner: In = new In();',
    'inner: Sized = new In();',
    'inner = new In();',
    'inner: In & { t?: number } = new In();',
    'inner: In | Leaf = new In();',
    'inner: Readonly<In> = new In();',
    'inner: Alias = new In();',
  ])('is refused if other code breaks the field behind %s', async (inner) => {
    expect(await verified(files(inner, undefined, bad))).toBe(false);
  });
  test.each(['inner: In = new In();', 'inner: Sized = new In();', 'inner = new In();'])(
    'keeps the field behind %s with correct stores',
    async (inner) => {
      expect(await verified(files(inner))).toBe(true);
      expect(await verified(files(inner, undefined, "(b: Other) => { b.size = 'a'; }"))).toBe(true);
    },
  );
  test('finds a store in a field behind two objects', async () => {
    const leaf = "(b: Leaf) => { b.size = 'a'; }";
    for (const inner of ['inner: In = new In();', 'inner = new In();'])
      expect(await verified(files(inner, 'this.box.inner.leaf.size', leaf))).toBe(false);
  });
  test.each([
    ['the function returns', '(b: In) => () => { b.size = %; }'],
    ['the function calls', `(b: Box${argument}) => { const put = () => { b.inner.size = %; }; put(); }`],
    [
      'gets the value and has the inner object in a variable',
      `(b: Box${argument}) => { const { inner } = b; const put = (v: typeof value) => { inner.size = v; }; const value = %; put(value); }`,
    ],
  ])('finds a store in a closure that %s', async (_, store) => {
    for (const inner of ['inner: In = new In();', 'inner = new In();']) {
      expect(await verified(files(inner, undefined, store.replace('%', "'a'")))).toBe(false);
      expect(await verified(files(inner, undefined, store.replace('%', '2')))).toBe(true);
    }
  });
  test('finds a store in an object that has the type of an interface', async () => {
    const store = `(b: Box${argument}) => { b.size = 'a'; }`;
    expect(await verified(files('', 'this.box.size', store, 'Sized'))).toBe(false);
    expect(await verified(files('', 'this.box.size', undefined, 'Sized'))).toBe(true);
  });
  test.each([
    ['Object.assign', 'export const set = (b: Box%) => Object.assign(b, { inner: new Acc() });'],
    ['a derived class', 'export class Sub extends Box% { inner = new Acc(); }'],
  ])('is refused if %s in another file gives a field without a type an accessor', async (_, code) => {
    const other = `import { Acc, Box } from './box';
${code.replace('%', argument)}
`;
    const accessor = 'export class Acc { get size(): number { return 1; } }\n';
    for (const read of ['this.box.inner.size', 'this.box.inner.leaf.size']) {
      const box = files('inner = new In();', read)['box.ts'];
      expect(await verified({ 'box.ts': accessor + box, 'other.ts': other })).toBe(false);
    }
  });
  test('can hold null', async () => {
    expect(await verified(files('inner: In = new In();', 'this.box.inner.maybe!.size'))).toBe(false);
  });
});

test.each([
  ['boolean', 'true', 'this.box.inner.on.size', false],
  ['float64', '1', 'this.box.inner.on.size', false],
  ['boolean', 'true', 'this.box.on.size', false],
  ['Leaf', 'new Leaf()', 'this.box.inner.on.size', true],
])('with --isolated, a field of a %s that holds %s has a number in %s: %s', async (type, value, read, expected) => {
  const on = `/** @type {${type}} */
    this.on = ${value};`;
  const code = `export class Leaf { constructor() {
    /** @type {number} */
    this.size = 1; } }
export class In { constructor() {
    ${on} } }
export class Box { constructor() { this.inner = new In();
    ${on} } }
export class User {
  constructor() { this.box = new Box(); }
  /** @returns {number}
   * @ensures Number.isNaN(result) || result <= 0 || result > 0 */
  read() { return ${read}; }
}
`;
  expect((await check({ 'box.js': code }, true)).verified.includes('User.read')).toBe(expected);
});

test.each([
  ['obj[key](bad)', 'value', true],
  ['new obj[key](bad)', 'value', false],
  ['new Box(bad)', 'value', false],
  ['obj[key] = bad', '+value', true],
  ['obj[key] = bad', 'value', false],
])('traces a possible input from %s to a store of %s', async (call, value, valid) => {
  const code = `
  class Box {
    /** @param {number} value */
    constructor(value) {
      /** @type {number} */
      this.x = value;
    }
    set next(value) { this.x = ${value}; }
    /** @returns {number}
     * @ensures Object.is(result, this.x) */
    get current() { return this.x; }
  }
  function run(obj, key) {
    /** @type {number} */
    const bad = 'wrong';
    ${call};
  }`;
  const result = await check({ 'b.js': code }, true);
  expect(result.verified.length > 0, result.messages).toBe(valid);
});

test.each(['typeof x === "string"', 'true'])(
  'clearing a cache reads no argument supplied through a guard returning %s',
  async (predicate) => {
    const result = await check({
      'guard.ts': `/** @ensures result === (typeof x === 'string') */
export function text(x: unknown): x is string { return ${predicate}; }`,
      'box.ts': `import { text } from './guard.js';
      export class Box {
        value: string | null = null;
        put(x: string) { this.value = x; }
        feed(x: string | { n: number }) { return text(x) ? this.put(x) : undefined; }
        /** @ensures this.value === null */
        clear(): void { this.value = null; }
        /** @ensures result === true */
        read(): boolean { return this.value === null || typeof this.value === "string"; }
      }`,
    });
    expect(result.verified.includes('Box.clear'), result.messages).toBe(predicate !== 'true');
    if (predicate === 'true') expect(result.verified).not.toContain('Box.read');
  },
);

test('a length getter can ignore a wrong element but a reader of that element cannot', async () => {
  const result = await check({
    'box.ts': `export class Box {
    options: {size: number} = {size: 1};
    items: number[] = [];
    constructor() {
      const v: { options: {size?: number} } = this;
      v.options = {};
      this.items.push(this.options.size);
    }
    /** @ensures result === this.items.length */
    get size(): number { return this.items.length; }
    /** @ensures result === true */
    read(): boolean { return typeof this.items[0] === 'number'; }
  }`,
  });
  expect(result.verified, result.messages).toEqual(['Box.get.size']);
});

test.each([
  ['config.error || null', 'result === (this.error === null)', true],
  ['config.error || null', 'result === false', false],
  ['config.error || null', 'result === true', false],
  ['config.error || null', 'this.error === null', false],
  ['config.error || null', 'result === (this.error === undefined)', false],
  ['config.error || null', 'result === (this.error === null)', false, 'this.ok;'],
  ['config.error', 'result === (this.error === null)', false],
])('strict null getter after storing %s with postcondition %s', async (value, claim, valid, early = '') => {
  const result = await check(
    {
      'a.js': `
  class Fault { constructor(message){this.message=message;} }
  class Page {
    constructor(config) {
      ${early}
      /** @type {Fault|null} */
      this.error = ${value};
    }
    /** @param {string} [message] */
    static broken(message=null) {
      return new Page({error: new Fault(message)});
    }
    /** @type {boolean}
     * @ensures ${claim} */
    get ok() { return this.error === null; }
  }`,
    },
    true,
  );
  expect(result.verified.includes('Page.get.ok'), result.messages).toBe(valid);
  if (value === 'config.error' || claim.includes('undefined')) expect(result.messages).toContain('Field error');
  if (early) expect(result.messages).toMatch(/before the constructor sets it/);
});

test.each([
  ['', true],
  ['export {copy};', false],
  ['export const alias = copy;', false],
  ['export const another = copy([{id:"a", name:"b", x:3}], []);', false],
  ['export const another = copy([{id:"a", name:"b"}], []);', false],
])('a generic copy has the types of its calls (#3392): %s', async (extra, safe) => {
  const folder = mkdtempSync(join(dir, 'copy-'));
  const main = join(folder, 'main.ts');
  const other = join(folder, 'other.ts');
  writeFileSync(
    main,
    `import './other.js';
type Input = { id: string; name: string; x?: number };
 /** @ensures result === undefined || typeof result === "number" */
export function read(v: Input): number | undefined { return v.x; }`,
  );
  writeFileSync(
    other,
    `
type Item = { id: string; size: number };
type Snapshot = { items: Item[] };
type History = { current: Snapshot | null; past: Snapshot[] };
function copy<T extends { id: string }>(items: T[], previous: T[]): T[] {
  return items.map((item, i) => {
    const other = previous[i];
    const captured = { ...item };
    for (const key of Object.keys(item) as (keyof T)[]) {
      captured[key] = item[key] === other[key] ? other[key] : globalThis.structuredClone(item[key]);
    }
    return captured;
  });
}
function capture(s: Snapshot, previous: Snapshot) { return { ...s, items: copy(s.items, previous.items) }; }
export function update(stack: History, snapshot: Snapshot, change: () => void) {
  if (!stack.current) return;
  const captured = capture(snapshot, stack.current);
  change();
  stack.past.push(stack.current);
  stack.current = captured;
}
${extra}
`,
  );
  const result = await verify([main], {
    contractsOnly: true,
    compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] },
  });
  if (safe) expect(result.verified, JSON.stringify(result.diagnostics)).toContain('read');
  else {
    expect(result.verified).not.toContain('read');
    expect(result.diagnostics.map((d) => d.message).join(' ')).toContain('Field x is given a value of another type');
  }
});
