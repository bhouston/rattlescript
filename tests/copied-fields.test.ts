import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript accepts `this` as an object with an optional `size`, so `this.options` can lose its size without an error.
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-copied-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, ext = 'js', compilerOptions = {}) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source);
  return verify([file], { compilerOptions });
}

const number = '/** @type {number} */\n    ';
const view = '/** @type {{ options: { size?: number } }} */\n    const v = this;\n    ';
const wide = view + 'v.options = {};';
const copy = number + 'this.total = this.options.size;';
const sizes = '/** @type {number[]} */\n    this.sizes = ';
/** A type for the object itself, which then loses its size. */
const member = '/** @type {{ size?: number }} */\n    const o = this.options;\n    ';
const source = (store: string, body = copy, { before = '', members = '', claim = 'this.total' } = {}) => `${before}
export class A {
  constructor() {
    /** @type {{ size: number }} */
    this.options = { size: 1 };
    ${store}
    ${body}
  }
  ${members}
  /** @returns {boolean}
   * @ensures result === true */
  claim() { return typeof ${claim} === 'number'; }
}
`;

describe('a copy of a field with a value of another type', () => {
  // Whether each new object has a number there, as `run` finds with Node.
  const cases: [name: string, holds: boolean, source: string][] = [
    ['no other store', true, source('')],
    ['a store that fits', true, source(view + 'v.options = { size: 2 };')],
    ['a direct copy', false, source(wide)],
    ['Object.assign', false, source('Object.assign(this, { options: {} });')],
    ['Reflect.set', false, source("Reflect.set(this, 'options', {});")],
    [
      'a helper with a wider parameter',
      false,
      source('put(this);', copy, {
        before: '/** @param {{ options: { size?: number } }} o */\nfunction put(o) { o.options = {}; }',
      }),
    ],
    ['a constant', false, source(wide, `const o = this.options;\n    ${number}this.total = o.size;`)],
    ['a pattern', false, source(wide, `const { size } = this.options;\n    ${number}this.total = size;`)],
    [
      'a function',
      false,
      source(wide, number + 'this.total = sizeOf(this);', {
        before: '/** @param {A} a @returns {number} */\nfunction sizeOf(a) { return a.options.size; }',
      }),
    ],
    [
      'a method',
      false,
      source(wide, number + 'this.total = this.sizeOf();', {
        members: '/** @returns {number} */\n  sizeOf() { return this.options.size; }',
      }),
    ],
    [
      'a parameter',
      false,
      source(wide, number + 'this.total = 0;\n    this.set(this.options.size);', {
        members: '/** @param {number} n */\n  set(n) { this.total = n; }',
      }),
    ],
    [
      'a copy of a copy',
      false,
      source(wide, `${number}this.middle = this.options.size;\n    ${number}this.total = this.middle;`),
    ],
    [
      'the object itself',
      false,
      source(wide, '/** @type {{ size: number }} */\n    this.copy = this.options;', { claim: 'this.copy.size' }),
    ],
    [
      'a default, which another type passes',
      false,
      source(
        '/** @type {{ options: { size: number | string } }} */\n    const v = this;\n    v.options = { size: "a" };',
        number + 'this.total = this.options.size ?? 3;',
      ),
    ],
    [
      'a copy by Object.assign',
      false,
      source(wide, number + 'this.total = 0;\n    Object.assign(this, { total: this.options.size });'),
    ],
    ['an operator that gives a new number', true, source(wide, number + 'this.total = this.options.size * 2;')],
    [
      'a store of undefined in the copied field',
      false,
      source(
        `${number}this.size = 1;\n    /** @type {{ size?: number }} */\n    const w = this;\n    w.size = undefined;`,
        number + 'this.total = this.size;',
      ),
    ],
    [
      'another member of the object',
      true,
      source(
        "/** @type {{ size: number, tag: string }} */\n    this.named = { size: 1, tag: '' };\n    /** @type {{ named: { size: number, tag?: string } }} */\n    const w = this;\n    w.named = { size: 2 };",
        number + 'this.total = this.named.size;',
      ),
    ],
    [
      'a member of null, which throws',
      true,
      source(
        '',
        `${number}this.total = 1;\n    /** @type {{ options: { size: number } | null }} */\n    const w = this;\n    w.options = null;\n    try { this.total = this.options.size; } catch {}`,
      ),
    ],
    ['a copy of another field', true, source(wide, `${number}this.other = 1;\n    ${number}this.total = this.other;`)],
    ...['o.size = undefined;', 'delete o.size;', 'Object.assign(o, { size: undefined });'].map(
      (store): [string, boolean, string] => [
        `a member that a wider type changes: ${store}`,
        false,
        source(member + store, '', { claim: 'this.options.size' }),
      ],
    ),
    [
      'a member behind a cast',
      false,
      source('/** @type {any} */ (this.options).size = "a";', '', { claim: 'this.options.size' }),
    ],
    ['a copy of a member that a wider type changes', false, source(member + 'o.size = undefined;')],
    ['a member that keeps its type', true, source(member + 'o.size = 3;', '', { claim: 'this.options.size' })],
    [
      'an object with another type',
      true,
      source("/** @type {{ size: string }} */\n    const o = { size: 'a' };\n    o.size = 'b';", '', {
        claim: 'this.options.size',
      }),
    ],
    ...[
      ['a loop over an array', `${sizes}[this.options.size];\n    for (const n of this.sizes) this.total = n;`],
      ['an element', `${sizes}[this.options.size];\n    this.total = this.sizes[0];`],
      ['a pushed element', `${sizes}[];\n    this.sizes.push(this.options.size);\n    this.total = this.sizes[0];`],
      ['a stored element', `${sizes}[1];\n    this.sizes[0] = this.options.size;\n    this.total = this.sizes[0];`],
      ['a pattern for an array', `${sizes}[this.options.size];\n    const [n] = this.sizes;\n    this.total = n;`],
      ['forEach', `${sizes}[this.options.size];\n    this.sizes.forEach((n) => { this.total = n; });`],
      ['a spread', `const xs = [...[this.options.size]];\n    for (const n of xs) this.total = n;`],
    ].flatMap(([name, body]): [string, boolean, string][] => [
      [name!, false, source(wide, `${number}this.total = 0;\n    ${body}`)],
      [`${name}, of the right type`, true, source('', `${number}this.total = 0;\n    ${body}`)],
    ]),
    ['a copy of itself', true, source(wide, `${number}this.total = 1;\n    this.total = this.total;`)],
  ];
  test.each(cases)('%s', async (_, holds, text) => {
    const { A } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(text));
    expect(new A().claim()).toBe(holds);
    const { verified, diagnostics } = await check(text);
    const messages = diagnostics.map((d) => d.message).join('\n');
    if (holds) expect(verified, messages).toContain('A.claim');
    else {
      expect(verified).not.toContain('A.claim');
      expect(messages).toMatch(
        /Field (total|copy|options\.size) is given a value (in line \d+ of m\.js that can have|of) another type/,
      );
    }
  });

  test('in TypeScript, also from an initial value and in a subclass', async () => {
    const typed = (store: string) => `export class A {
  options: { size: number } = { size: 1 };
  constructor() {
    const v: { options: { size?: number } } = this;
    ${store}
  }
  /** @ensures result === 1 */
  one(): number { return 1; }
}
export class B extends A {
  total: number = this.options.size;
  /** @ensures result === true */
  claim(): boolean { return typeof this.total === 'number'; }
}`;
    expect((await check(typed('v.options = { size: 2 };'), 'ts')).verified).toEqual(['A.one', 'B.claim']);
    expect((await check(typed('v.options = {};'), 'ts')).verified).toEqual(['A.one']);
  });

  test('a spread of a value with an optional member can store undefined (#2170)', async () => {
    const claim = (...fields: string[]) => `/** @ensures result === true */
  ok(): boolean { return ${fields.map((name) => `typeof this.${name} === 'number'`).join(' && ')}; }`;
    const program = (body: string) => `type Opt = { size: number };
function make(x: Partial<Opt>): Opt { return { size: 1, ...x }; }
export class C {
  w: Opt = { size: 1 };
  n: number = 0;
  options: Opt = { size: 1 };
  part(x: Partial<Opt>): void { this.w = { ...this.w, ...x }; }
  copy(): void { this.n = this.w.size; }
  copyAll(): void { this.options = this.w; }
  ${claim('n', 'options.size')}
}
export class P {
  options: Opt = { size: 1 };
  list: Opt[] = [];
  maybe: { size?: number } = {};
  n: number = 0;
  part(x: Partial<Opt>, y: { size?: number }): void { ${body} }
  take(o: Opt): void { this.options = o; }
  read({ size }: Opt): void { this.n = size; }
  ${claim('options.size', 'n')}
}`;
    for (const body of [
      'this.options = { ...this.options, ...x };',
      'this.options = { ...this.options, ...y };',
      'this.options = Object.assign({}, this.options, x);',
      'const q = { a: { ...this.options, ...(this.n > 1 ? x : {}) } }; this.options = q.a;',
      'const q = { ...this.options, ...x }; this.n = q.size;',
      'const { size } = { ...this.options, ...x }; this.n = size;',
      'this.options = make(x);',
      'this.take({ ...this.options, ...x });',
      'this.read({ ...this.options, ...x });',
      'this.list.push({ ...this.options, ...x }); this.n = this.list[0]!.size;',
    ])
      expect((await check(program(body), 'ts')).verified, body).toEqual([]);
    for (const body of [
      'this.options = { ...x, size: 1 };',
      'this.options = { ...x, ...this.options };',
      'this.options = { ...this.options, ...(x.size === 1 ? { size: 2 } : {}) };',
      'const q = { ...this.options, ...x }; this.n = q.size ?? 1;',
      'const { size = 1 } = { ...this.options, ...x }; this.n = size;',
      'this.maybe = { size: 1, ...x };',
    ])
      expect((await check(program(body), 'ts')).verified, body).toEqual(['P.ok']);
    // Then no code can give an optional member `undefined`, unless its type says so.
    const exact = { exactOptionalPropertyTypes: true };
    const spread = program('this.options = { ...this.options, ...y };');
    expect((await check(spread, 'ts', exact)).verified).toEqual(['C.ok', 'P.ok']);
    const wide = spread.replace('y: { size?: number }', 'y: { size?: number | undefined }');
    expect((await check(wide, 'ts', exact)).verified).toEqual(['C.ok']);
  });

  // Each of these gives `n` or `options.size` the value undefined for `part({ size: undefined })`.
  const spreads = (body: string, type = 'Partial<Opt>', code = '') => `type Opt = { size: number };
type U = { k: 1; size: number } | { k: 2 };
interface I { size?: number }
${code}
export class P {
  options: Opt = { size: 1 };
  n: number = 0;
  part(x: ${type}${body.includes('= o;') ? ', o: Opt = { size: 1, ...x }' : ''}): void { ${body} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.options.size === 'number' && typeof this.n === 'number'; }
}`;
  const store = 'this.options = { ...this.options, ...x };';
  test.each([
    ['a conditional member after it', 'this.options = { size: 1, ...x, ...(this.n > 5 ? { size: 2 } : {}) };'],
    ['a lost default', 'const r = { size: 1, ...x }; const { size = r.size } = r; this.options = { size };'],
    ['a lost default in an assignment', 'const r = { size: 1, ...x }; ({ size: this.n = r.size } = r);'],
    ['a Partial of a Record', store, "Partial<Record<'size', number>>"],
    ['a mapped type', store, "{ [K in 'size']?: number }"],
    ['an interface', store, 'I'],
    ['satisfies', 'this.options = { ...this.options, ...x } satisfies Opt;'],
    ['another name', 'this.options = assign({}, this.options, x);', undefined, 'const { assign } = Object;'],
    ['a union', 'const q: U = { k: 1, size: 1, ...x }; if (q.k === 1) this.n = q.size;'],
    ['Object.freeze', 'this.options = Object.freeze({ ...this.options, ...x });'],
    ['Object.assign', 'this.options = Object.assign({}, this.options, { size: 1 }, x);'],
    ['Object.assign with a spread', 'this.options = Object.assign({}, this.options, x, { size: 1, ...x });'],
    ['Object.assign of an object', 'this.options = Object.assign(this.options, x, { note: 1 });'],
    ['a generic function', 'this.options = id({ ...this.options, ...x });', undefined, 'const id = <T>(t: T): T => t;'],
    ['a default of a parameter', 'this.options = o;'],
    ['a Record', store, 'Record<string, number | undefined>'],
    ['a member of type any', store, '{ size?: any }'],
  ])('a spread that gives undefined through %s is refused', async (_, body, type?: string, code?: string) => {
    const { verified, diagnostics } = await check(spreads(body, type, code), 'ts');
    expect(verified).not.toContain('P.ok');
    expect(diagnostics.map(({ message }) => message).join()).toContain('undefined');
  });

  test.each([
    ['a value after it', 'this.options = { ...this.options, ...x, size: x.size ?? this.options.size };'],
    ['a value after a Record', store.replace(' };', ', size: x.size ?? 1 };'), 'Record<string, number | undefined>'],
    ['a value after an interface', store.replace(' };', ', size: x.size ?? 1 };'), 'I'],
    ['a value in Object.assign', 'this.options = Object.assign({}, this.options, x, { size: x.size ?? 1 });'],
    ['a test', 'this.options = { ...this.options, ...(x.size !== undefined ? { size: x.size } : {}) };'],
    ['a test before', 'if (x.size !== undefined) this.options = { ...this.options, size: x.size };'],
    ['a default', 'const { size = 1 } = { size: 1, ...x }; this.options = { size };'],
    ['Object.freeze', 'this.options = Object.freeze({ ...x, size: 1 });'],
    // Nothing here can give undefined, although the type of the literal has `size?: undefined`.
    ['a literal without it', 'const y = this.n > 5 ? { size: 2 } : {}; this.options = { ...this.options, ...y };'],
  ])('a spread stays accepted with %s', async (_, body, type?: string) => {
    expect((await check(spreads(body, type), 'ts')).verified).toEqual(['P.ok']);
  });

  const c = 'const c = { ...this.options, ...x }; ';
  const checkedSpreads: [name: string, body: string, code?: string][] = [
    ['Number.isInteger', `${c}if (!Number.isInteger(c.size)) throw new Error(); this.n = c.size;`],
    [
      'a pattern',
      'const { size } = { size: 1, ...x }; if (this.n > 5 || !Number.isInteger(size)) throw new Error(); this.n = size;',
    ],
    ['Object.assign', 'const c = Object.assign({}, this.options, x); if (!(c.size > 0)) return; this.n = c.size;'],
    ['typeof in a condition', `${c}this.n = typeof c.size === 'number' ? c.size : 1;`],
    ['== null', `${c}if (c.size == null) return; this.options = c;`],
    ['!== undefined', `${c}if (c.size !== undefined && this.n < 5) this.n = c.size;`],
    ['else', `${c}if (Number.isFinite(c.size)) this.n = 2; else return; const { size } = c; this.n = size;`],
    ['a constant', `${c}const s = c.size; if (s === undefined) return; this.n = s;`],
    ['a later member', `${c}this.options = { ...c, size: c.size ?? 1 };`],
    ['a change after the read', `${c}if (!Number.isInteger(c.size)) return; this.n = c.size; c.size = 3;`],
  ];
  test.each(checkedSpreads)('a value after a spread is accepted with a check: %s', async (_, body) => {
    expect((await check(spreads(body), 'ts')).verified).toEqual(['P.ok']);
  });

  const wipe = 'function wipe(c: Opt, x: Partial<Opt>): void { Object.assign(c, x); }';
  const uncheckedSpreads: [name: string, body: string, code?: string][] = [
    ['undefined passes', `${c}if (c.size < 0) throw new Error(); this.n = c.size;`],
    ['is not on every path', `${c}if (this.n > 5 && c.size === undefined) return; this.n = c.size;`],
    ['does not leave', `${c}if (!Number.isInteger(c.size)) this.n = 4; this.n = c.size;`],
    [
      'is about a copy',
      `const c = { size: 1, ...x }; const d = { ...c }; if (d.size === undefined) return; this.n = c.size;`,
    ],
    ['does not exist for a copy', `${c}this.options = Object.assign({}, c);`],
    ['comes later', `${c}this.n = c.size; if (!Number.isInteger(c.size)) throw new Error();`],
    ['holds for the other branch', `${c}this.n = c.size === undefined ? c.size : 1;`],
    ['holds for one of two uses', `${c}this.options = c.size !== undefined ? c : this.n > 5 ? this.options : c;`],
    [
      'is about another object',
      `${c}const d = { ...this.options }; if (!Number.isInteger(d.size)) return; this.n = c.size;`,
    ],
    ['a function undoes', `${c}if (!Number.isInteger(c.size)) return; wipe(c, x); this.n = c.size;`, wipe],
    [
      'another name undoes',
      `${c}const d = c; if (!Number.isInteger(c.size)) return; wipe(d, x); this.n = c.size;`,
      wipe,
    ],
    [
      'the loop undoes',
      `${c}if (!Number.isInteger(c.size)) return; for (let i = 0; i < 2; i++) { this.n = c.size; wipe(c, x); }`,
      wipe,
    ],
    [
      'an assignment undoes',
      'let { size } = { size: 1, ...x }; const q = size; if (!Number.isInteger(size)) size = 1; size = q; this.n = size;',
    ],
  ];
  test.each(uncheckedSpreads)('a value after a spread is refused if the check %s', async (_, body, code) => {
    expect((await check(spreads(body, undefined, code), 'ts')).verified).toEqual([]);
  });

  // `note` can be undefined in the field `s`, but not in `t`.
  const targets = (body: string) => `interface S { size: number; note?: string }
interface O { size: number }
interface T { note: string }
const base = { size: 1, note: '' };
function make(y: { note?: string }): S { const o = { ...base, ...y }; return o; }
function id<T>(t: T): T { return t; }
export class P {
  s: S = { size: 1 };
  o: O = { size: 1 };
  t: T = { note: '' };
  take(s: S): void { this.s = s; }
  part(y: { note?: string }): void { const c = { ...base, ...y }; ${body} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.s.size === 'number' && typeof this.o.size === 'number' && typeof this.t.note === 'string'; }
}`;
  test('the type of the place that gets the object says whether a member can be undefined', async () => {
    for (const body of [
      'this.s = c;',
      'this.s = Object.freeze({ ...base, ...y });',
      'this.take(c);',
      'this.s = make(y);',
      'this.o = c;',
      'this.s = { ...this.s, ...(y as { note: string }) };',
    ])
      expect((await check(targets(body), 'ts')).verified, body).toContain('P.ok');
    for (const body of [
      'this.s = c; this.t = c;',
      'this.t = Object.freeze({ ...base, ...y });',
      'this.t = id(c);',
      'let note; ({ note } = { ...base, ...y }); this.t = { note };',
      'this.s = c; this.t = { note: c.note };',
      'this.t = { ...this.t, ...(y as { note?: string }) };',
      'const p: { t: { note?: string } } = this; p.t = c;',
    ])
      expect((await check(targets(body), 'ts')).verified, body).not.toContain('P.ok');
  });

  test.each([
    ['the value of an assignment', 'let w: { size?: number }; this.s = w = V;'],
    ['an element', 'this.list[0] = V; this.s = this.list[0]!;'],
    ['a setter', 'this.v = V;'],
    ['a variable that a closure reads', 'let d: S; d = V; const g = () => d.size; this.n = g();'],
    ['a rest pattern', 'const c = V; const { ...r } = c; this.s = r;'],
    ['a calculated key', "const c = V; const k = 'size' as const; this.n = c[k];"],
    ['another name with a wider type', 'const h: { s: { size?: number } } = this; h.s = V;'],
    ['an argument', 'const c = V; this.put(c.size);'],
  ])('a new object that goes elsewhere is judged at its call: %s', async (_, body) => {
    const source = `interface S { size: number }
export class P {
  s: S = { size: 1 };
  n: number = 0;
  list: S[] = [{ size: 1 }];
  set v(s: S) { this.s = s; }
  put(n: number): void { this.n = n; }
  part(x: { size?: number }): void { ${body.replace('V', 'Object.assign({}, this.s, x)')} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.s.size === 'number' && typeof this.n === 'number'; }
}`;
    expect((await check(source, 'ts')).verified).not.toContain('P.ok');
  });

  test('a long chain of copies takes no time for each path through it', async () => {
    const copies = Array.from({ length: 24 }, (_, i) => `const c${i + 1} = { ...c${i}, ...c${i} };`).join(' ');
    const chain = (rest: string) => targets(`const c0 = { ...base, ...y }; ${copies} ${rest}`);
    expect((await check(chain('this.s = c24;'), 'ts')).verified).toContain('P.ok');
    expect((await check(chain('this.t = c24;'), 'ts')).verified).not.toContain('P.ok');
    // With `var`, the first object can copy the last one, which TypeScript refuses.
    const cycle = `var c0: S = { ...base, ...y, ...c24 }; ${copies.replaceAll(/const (c\d+)/g, 'var $1: S')}`;
    const { diagnostics } = await check(targets(`${cycle} this.s = c24;`), 'ts');
    expect(diagnostics[0]!.message).toContain('used before being assigned');
  });

  test('the message about a spread says what to write', async () => {
    const message = async (body: string, type?: string) =>
      (await check(spreads(body, type), 'ts')).diagnostics.map((d) => d.message).join();
    const given = 'x can have undefined in its member size. Write';
    expect(await message(store)).toContain(`${given} size: x.size ?? this.options.size after it`);
    expect(await message(store, 'Partial<Opt> | undefined')).toContain('size: x?.size ?? this.options.size after it');
    expect(await message('this.options = { size: 1, ...x };')).toContain(
      `${given} size after it with a default, as in size: x.size ?? value`,
    );
    expect(await message(store, 'Record<string, string>')).toContain(
      'x can have a value of type string in its member size. Write the member size after it',
    );
  });

  /** Whether the claim about `n` verifies, which `up` copies out of a field that the constructor stores. */
  const claims = async (given: string, body: string, own = 'xs: number[] = [];', read = 'this.xs[0]!') => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const file = join(folder, 'm.ts');
    writeFileSync(
      file,
      `
interface Q { x: number }
export class Wrong { v: number[] | string[] = [1]; }
export function store(q: Wrong): void { (q as any).v = [true]; }
function pick(v: unknown): number[] | string[] { return v as any; }
export class P {
  ${own}
  n: number = 0;
  constructor(${given}) { ${body} }
  up(): void { this.n = ${read}; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}`,
    );
    return (await verify([file])).verified.includes('P.claim');
  };

  test.each<Parameters<typeof claims>>([
    ['v: number[] | string[]', 'this.xs = v as number[];'],
    ['v: number[] | string[]', 'this.xs = v as any;'],
    ['v: number[] | string[]', 'this.xs = v as unknown as number[];'],
    ['v: number[] | string[]', 'this.xs = v ? (v as number[]) : [];'],
    ['v: number[] | string[]', 'this.xs = [...(v as number[])];'],
    ['v: number[] | string[]', 'const w = v as number[]; this.xs = w;'],
    ['v: number[] | string[]', 'this.xs = v as number[]; (this.xs as any).push(1);'],
    ['v: number[] | (number | string)[]', 'this.xs = v as number[];'],
    ['v: number[] | string[] | undefined', 'this.xs = v! as number[];'],
    ['v: any[] | string[]', 'this.xs = v as number[];'],
    ['v: unknown[] | number[]', 'this.xs = v as number[];'],
    ['v: boolean[]', 'this.xs = pick(v) as number[];'],
    ['v: boolean[]', 'const w: number[] | string[] = v as any; this.xs = w as number[];'],
    ['q: Wrong', 'this.xs = q.v as number[];'],
    ['v: number | string', 'this.xs = [v as number];'],
    ['v: number | string', 'this.xs.push(v as number);'],
    ['v: string', 'this.xs.push(v as unknown as number);'],
    [
      'v: number | string',
      "let q = v; if (typeof q === 'number') { q = 'a'; this.xs.push(q as unknown as number | string as number); }",
    ],
    ["v: number[] = ['1'] as any", 'this.xs = v;'],
    ['v: number | string', 'this.xs[0] = v as number;'],
    ['v: number[] | string[]', 'this.o.xs = v as number[];', 'o: { xs: number[] } = { xs: [] };', 'this.o.xs[0]!'],
    ['v: Q | { x: string }', 'this.o = v as Q;', 'o: Q = { x: 1 };', 'this.o.x'],
    ['v: Q[] | { x: string }[]', 'this.o = v as Q[];', 'o: Q[] = [];', 'this.o[0]!.x'],
    ['v: [number, number] | [string, string]', 'this.xs = v as [number, number];', 'xs: [number, number] = [1, 1];'],
  ])('a cast that picks a part of a union can hide a wrong element: %s, %s', async (...of) => {
    expect(await claims(...of)).toBe(false);
  });

  test.each([
    'let w: number[]; w = v as number[]; this.xs = w;',
    'let w: number[]; this.xs = w = v as number[];',
    'this.xs = (void 0, v as number[]);',
    'const { w } = { w: v as number[] }; this.xs = w;',
    'const [w] = [v as number[]]; this.xs = w!;',
    'this.xs.push((v as number[])[0]!);',
    'for (const x of v as number[]) this.xs.push(x);',
    'this.xs = (v as number[]).slice();',
    'this.xs = (v as number[]).map(x => x);',
    'this.xs = (v as number[]).map(x => { return x; });',
    '(v as number[]).forEach(x => this.xs.push(x));',
    'Reflect.set(this, "xs", v as number[]);',
    'Object.assign(this, {xs: v as number[]});',
    '[this.xs] = [v as number[]];',
    'this.xs = Array.from(v as number[]);',
    'this.xs = this.xs.concat(v as number[]);',
    'this.xs = (() => v as number[])();',
    'this.xs = (() => { return v as number[]; })();',
  ])('follows a union cast through a local or an element in %s', async (body) => {
    expect(await claims('v: number[] | string[]', body)).toBe(false);
    expect(await claims('v: number[]', body)).toBe(true);
  });

  test('checks casts in arguments, values of array constructors and JSDoc', async () => {
    const fields = 'xs: number[] = []; set(w: number[]) { this.xs = w; }';
    for (const good of [true, false]) {
      const type = good ? 'number' : 'number | string';
      const list = good ? 'number[]' : 'number[] | string[]';
      expect(await claims('v: ' + list, 'this.set(v as number[]);', fields)).toBe(good);
      expect(await claims('v: ' + type, 'this.xs = Array.of(v as number);')).toBe(good);
      expect(await claims('v: ' + type, 'this.xs = new Array(v as number, 0);')).toBe(good);
      const result = await check(`export class P {
        /** @param {${list}} v */
        constructor(v) {
          /** @type {number[]} */
          this.xs = /** @type {number[]} */ (v);
          /** @type {number} */
          this.n = this.xs[0];
        }
        /** @returns {boolean}
         * @ensures result === true */
        claim() { return typeof this.n === 'number'; }
      }`);
      expect(result.verified.includes('P.claim')).toBe(good);
    }
  });

  test.each([
    ['v: number | string', 'if (this.isNum(v)) this.xs.push(v);'],
    ['v: number | string', 'if (!this.isText(v)) this.xs[0] = v;'],
    ['v: number | string', 'const g = { is(x: unknown): x is number { return true; } }; if (g.is(v)) this.xs[0] = v;'],
    ['v: unknown, g: { is(x: unknown): x is number }', 'if (g.is(v)) this.xs[0] = v;'],
    ['v: (number | string)[]', 'this.xs = v.filter((x): x is number => x !== 0);'],
    ['v: (number | string)[]', 'if (v.every((x): x is number => x !== 0)) this.xs = v;'],
    ['v: (number | string)[]', 'this.xs[0] = v.find((x): x is number => x !== 0)!;'],
    ['v: unknown', 'if (this.isOf<number>(v)) this.xs.push(v);'],
    [
      'v: number | string',
      'function isNum(x: number | string): x is number { return x !== 0; } if (isNum(v)) this.xs.push(v);',
    ],
    ['v: unknown, isNum: (x: unknown) => x is number', 'if (isNum(v)) this.xs.push(v);'],
    ['v: unknown, ensure: (x: unknown) => asserts x is number', 'ensure(v); this.xs.push(v);'],
    ['a: { x: number | string; valid(): this is { x: number } }', 'if (a.valid()) this.xs.push(a.x);'],
    ['a: { valid(): this is {} }', 'if (!a.valid()) this.xs.push(a);'],
  ])('checks an unchecked guard before a store in %s, %s', async (given, body) => {
    const fields = `xs: number[] = [];
      isNum(x: number | string): x is number { return x !== 0; }
      isText(x: number | string): x is string { return x === 'b'; }
      isOf<T>(x: unknown): x is T { return true; }`;
    expect(await claims(given, body, fields)).toBe(false);
  });

  test.each(['out[0] = x;', 'out.push(x);'])(
    'checks guard callbacks before writes to an alias in %s',
    async (write) => {
      const store = (test: string) => `
      function use(x: number | string, guard: (v: number | string) => v is number, out: number[]) {
        if (guard(x)) ${write}
      }
      use(v, (x): x is number => ${test}, this.xs);`;
      expect(await claims('v: number | string', store('x !== 0'))).toBe(false);
      expect(await claims('v: number', store('x !== 0').replaceAll('number | string', 'number'))).toBe(true);
    },
  );

  test('accepts direct primitive tests and guards whose bodies match the predicate', async () => {
    const fields = `xs: number[] = []; isNum(x: number | string): x is number { return typeof x === 'number'; }`;
    expect(await claims('v: number | string', 'if (this.isNum(v)) this.xs.push(v);', fields)).toBe(true);
    expect(
      await claims('v: (number | string)[]', "this.xs = v.filter((x): x is number => typeof x === 'number');"),
    ).toBe(true);
  });

  test('a cast is right after a test of the first element that replaces every other array', async () => {
    const form = (change: [from: string, to: string] = ['', ''], start = 'v') =>
      `let flat = ${start}; if (typeof flat[0] !== 'number') { const p: number[] = []; for (let i = 0; i < flat.length; i++) { p.push((flat[i] as Q).x); } flat = p; } this.xs = flat as number[];`.replace(
        change[0],
        () => change[1],
      );
    const given = 'v: Q[] | number[]';
    const unpacked = 'Array.isArray(v[0]) ? v[0] : v';
    expect(await claims(given, form())).toBe(true);
    expect(await claims('...v: (Q[] | number[])[] | Q[] | number[]', form(undefined, unpacked))).toBe(true);
    for (const body of [
      "if (typeof v[0] === 'number') this.xs = v as number[];",
      "if (typeof v[0] === 'number') { this.xs = v as number[]; } else { this.xs = (v as Q[]).map((q) => q.x); }",
    ])
      expect(await claims(given, body), body).toBe(true);
    // The name of a member is no use of the parameter.
    expect(await claims('xs: Q[] | number[]', form(undefined, 'xs'))).toBe(true);
    expect(await claims('v: number | string', "if (typeof v === 'number') this.xs.push(v as number);")).toBe(true);
    for (const [parameter, body] of [
      // The first element says nothing about the others, or a pushed value has another type.
      ['v: (Q | number)[]', form()],
      ['v: {}[] | number[]', form(['(flat[i] as Q).x', '1'])],
      ['v: { length: number }[] | Q[] | number[]', form()],
      ['v: Q[] | string[] | number[]', form()],
      ['v: Q[] | string[] | number[]', form(['(flat[i] as Q).x', 'flat[i] as number'])],
      [given, form(['(flat[i] as Q).x', '(flat as any)[i]'])],
      ['v: { a?: number }[] | number[]', form(['(flat[i] as Q).x', '1'])],
      ['v: Q[] | { x: string }[] | number[]', form()],
      ['v: { x?: number }[] | number[]', form(['(flat[i] as Q).x', '(flat[i] as Q).x!'])],
      // The code does not show the type of a pushed value where it pushes it.
      [given, form(['p.push((flat[i] as Q).x)', 'const q: number = flat[i] as any; p.push(q)'])],
      [
        'v: Q[] | { x: string }[] | number[]',
        form(['p.push((flat[i] as Q).x)', 'const q = flat[i] as Q; p.push(q.x)']),
      ],
      [`${given}, w?: number`, form(['(flat[i] as Q).x', 'w!'])],
      [given, form(['(flat[i] as Q).x', 'pick(flat)[0] as number'])],
      [given, form(['p.push(', "(flat[i] as any).x = 'a'; p.push("])],
      [given, form(['(flat[i] as Q).x', '(flat[i + 1] as Q)?.x'])],
      // An array inside another one stays, because only the first one is unpacked.
      ['...v: (Q | number[])[] | number[]', form(undefined, unpacked)],
      ['v: Q[][][] | Q[] | number[]', form(undefined, unpacked)],
      ['v: [number, string][] | number[]', form(['(flat[i] as Q).x', '1'], unpacked)],
      // The array inside another one is not unpacked.
      ['v: (Q[] | number[])[] | Q[] | number[]', form()],
      // Another test.
      ['v: Q[] | string[] | number[]', form(['flat[0]', 'flat[1]'])],
      [given, form(['!==', '==='])],
      ['v: Q[] | string[] | number[]', "if (typeof v[1] === 'number') this.xs = v as number[];"],
      ['v: (Q | number)[]', "if (typeof v[0] === 'number') this.xs = v as number[];"],
      [given, "if (typeof v[0] === 'number') return; this.xs = v as number[];"],
      [given, "if (typeof v[0] === 'number') { (v as any)[0] = 'a'; this.xs = v as number[]; }"],
      [given, "(v as any)[1] = 'a'; if (typeof v[0] === 'number') this.xs = v as number[];"],
      [`${given} = [1, 'a'] as any`, "if (typeof v[0] === 'number') this.xs = v as number[];"],
      [`${given} = [1, 'a'] as any`, form()],
      // Another change of the array or of the variable.
      [given, form(['this.xs', "(flat as any)[0] = 'a'; this.xs"])],
      [given, form(['flat = p;', "(p as any)[0] = 'a'; flat = p;"])],
      [given, form(['flat = p; }', "flat = p; } else { flat = ['a'] as any; }"])],
      [given, form(['if (', "(v as any)[1] = 'a'; if ("])],
      [given, form(['if (', "const f = (): boolean => { flat = ['a'] as any; return true; }; if (f() && "])],
    ] as const)
      expect(await claims(parameter, body), `${parameter}: ${body}`).toBe(false);
    // The cast is right, but its type does not fit the field, and something else hides that.
    const strings = form()
      .replaceAll('number', 'string')
      .replace('(flat[i] as Q).x', "'a'")
      .replace('this.xs = ', 'STORE = ');
    for (const store of [
      '(this as any).xs',
      "(this as any)['xs']",
      '(this as { xs: (number | string)[] }).xs',
      'const wide: { xs: (number | string)[] } = this; wide.xs',
    ])
      expect(await claims('v: Q[] | string[]', strings.replace('STORE', store)), store).toBe(false);
    const nested = strings.replace('STORE', '(this.o as any).xs');
    const own = 'o: { xs: number[] } = { xs: [] };';
    expect(await claims('v: Q[] | string[]', nested, own, 'this.o.xs[0]!')).toBe(false);
  });

  test('the message of a cast that picks a part of a union says what to write', async () => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const file = join(folder, 'm.ts');
    const program = (store: string) => `interface Q { x: number }
export class P {
  xs: number[] = [];
  n: number = 0;
  constructor(v: Q[] | number[]) { ${store} }
  up(): void { this.n = this.xs[0]!; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}`;
    writeFileSync(file, program('this.xs = v as number[];'));
    const [found] = (await verify([file])).diagnostics;
    expect(found!.message).toContain('Type Q is not assignable to type number. The cast to number[] picks a part');
    writeFileSync(
      file,
      program("const p: number[] = []; for (const x of v) p.push(typeof x === 'number' ? x : x.x); this.xs = p;"),
    );
    expect((await verify([file])).verified).toEqual(['P.claim']);
  });
});

// The parameters of `function(number): void` have no name.
test.each([
  ['function(number): void', 'f(this.size);'],
  ['function(...number): void', 'f(this.size, this.size);'],
  ['function({ size: number }): void', 'f({ ...this });'],
  ['function(new:Object, number)', 'new f(this.size);'],
  ['function(this:Object, number): void', 'f.call(this, this.size);'],
])('a method can call a function of the type %s', async (type, call) => {
  const program = (claim: string) => `export class A {
  constructor() {
    /** @type {number} */
    this.size = 1;
  }
  /** @param {${type}} f */
  each(f) { ${call} }
  /** @returns {number}
   * @ensures Object.is(result, ${claim}) */
  get() { return this.size; }
}`;
  expect(await check(program('this.size'))).toMatchObject({ verified: ['A.get'], diagnostics: [] });
  expect((await check(program('this.size + 1'))).verified).toEqual([]);
});

describe('an optional read of a field with a hidden null or undefined', () => {
  test.each([
    ['null', 'g.t?.w', false],
    ['undefined', "g.t?.['w']", false],
    ['null', 'g.t.w', true],
    ['null', 'g.t?.w ?? 0', true],
    ['null', 'g.t?.w || 0', true],
    ['new T()', 'g.t?.w', true],
    ['null', 'o.box.t?.w', false],
    ['undefined', 'o.box.t?.w', false],
    ['null', 'o.box.other?.w', true],
    ['null', 'o.box.t.w', true],
    ['null', 'o.box.t?.w ?? 0', true],
    ['null', 'g.t?.w', true, 'number | undefined'],
  ] as const)('%s stored before %s (accepted: %s)', async (stored, read, accepted, type: string = 'number') => {
    const { verified, diagnostics } = await check(
      `
export class T { w: number = 1; }
export class G {
  t: T = new T();
  drop(): void { (this as any).t = ${stored}; }
}
export class O {
  box: { t: T, other: T } = { t: new T(), other: new T() };
  copy(g: G): void { this.box = { t: g.t, other: new T() }; }
}
export class L {
  m: ${type} = 0;
  from(g: G, o: O): void { this.m = ${read}; }
  /** @ensures result === true */
  bad(): boolean { return ${type === 'number' ? '' : 'this.m === undefined || '}typeof this.m === 'number'; }
}
`,
      'ts',
    );
    const messages = diagnostics.map((d) => d.message).join('\n');
    if (accepted) expect(verified, messages).toContain('L.bad');
    else {
      expect(verified).not.toContain('L.bad');
      expect(messages).toContain('Field m');
    }
  });
});
