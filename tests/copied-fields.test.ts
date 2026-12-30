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

  // The place of the wrong value, how a method copies it to `n`, and other members or code.
  const reads: [place: 'xs' | 'o' | 'a' | 'os' | 'added', copy: string, members?: string, after?: string][] = [
    ['xs', 'this.n = this.xs[0]!;'],
    ['xs', 'for (const x of this.xs) this.n = x;'],
    ['xs', 'for (this.n of this.xs);'],
    ['xs', 'const [x] = this.xs; this.n = x!;'],
    ['xs', '[this.n] = this.xs as [number];'],
    ['xs', 'this.xs.forEach((x) => { this.n = x; });'],
    ['xs', 'this.n = this.xs.at(0)!;'],
    ['xs', 'this.n = this.xs.slice()[0]!;'],
    ['xs', 'this.n = this.xs.map((x) => x)[0]!;'],
    ['xs', 'this.n = this.xs.reduce((a, b) => b, 0);'],
    ['xs', 'const c = [...this.xs]; this.n = c[0]!;'],
    ['xs', 'const c: number[] = []; c.push(this.xs[0]!); this.n = c[0]!;'],
    ['xs', "const k = new Map<string, number>(); k.set('a', this.xs[0]!); this.n = k.get('a')!;"],
    ['xs', 'for (const x of new Set(this.xs)) this.n = x;'],
    ['xs', 'const f = () => this.xs[0]!; this.n = f();'],
    ['xs', 'this.set(...(this.xs as [number]));', 'set(x: number): void { this.n = x; }'],
    ['xs', 'this.n = this.first;', 'get first(): number { return this.xs[0]!; }'],
    ['xs', 'this.n = same(this.xs[0]!);', '', 'function same<T>(x: T): T { return x; }'],
    [
      'xs',
      'this.n = run((x) => x, this.xs[0]!);',
      '',
      'function run(f: (x: number) => number, x: number) { return f(x); }',
    ],
    ['o', 'for (const { v } of [this.o]) this.n = v;'],
    ['o', 'const q = { ...this.o }; this.n = q.v;'],
    ['o', 'this.p = { m: this.o.v }; this.n = this.p.m;', 'p: { m: number } = { m: 1 };'],
    ['o', 'this.r = { p: { k: this.o.v } }; this.n = this.r.p.k;', 'r: { p: { k: number } } = { p: { k: 1 } };'],
    ['o', 'const q = { r: { s: 1 } }; q.r = { s: this.o.v }; this.n = q.r.s;'],
    ['o', 'const q = Object.assign({}, this.o); this.n = q.v;'],
    ['o', '({ v: this.n } = this.o);'],
    ['o', 'this.n = vOf(this.o);', '', 'function vOf({ v }: { v: number }): number { return v; }'],
    ['a', 'this.n = this.a.x!.v;'],
    ['a', 'this.n = this.a.x?.v ?? 0;'],
    ['a', 'const { x: { v } = { v: 1 } } = this.a; this.n = v;'],
    ['xs', "this.d['a'] = this.xs[0]!; this.n = this.d['a']!;", 'd: Record<string, number> = {};'],
    ['added', 'this.n = this.xs.at(-1)!;'],
    ['added', 'for (const x of this.xs) this.n = x;'],
    ['os', 'this.n = this.os[0]!.v;'],
    ['os', 'for (const { v } of this.os) this.n = v;'],
    ['xs', 'this.n = last(1, this.xs[0]!);', '', 'function last(...args: number[]): number { return args[1]!; }'],
    [
      'xs',
      'this.n = first(1, this.xs[0]!);',
      '',
      'function first(...args: number[]): number { args.shift(); return args[0]!; }',
    ],
  ];
  // These give a number, whatever the elements and the members are.
  const others: typeof reads = [
    ['xs', 'this.n = this.xs.length;'],
    ['xs', 'this.n = this.xs.indexOf(1);'],
    ['xs', 'this.n = new Set(this.xs).size;'],
    ['xs', 'this.xs.forEach((_, i) => { this.n = i; });'],
    ['xs', 'this.n = this.xs.some((x) => x > 0) ? 1 : 0;'],
    ['o', 'const q = { r: 1, s: this.o.v }; this.n = q.r;'],
    ['o', 'const q = { ...this.o, v: 1 }; this.n = q.v;'],
    ['o', 'this.p = { w: this.o.v, u: 1 }; this.n = this.p.u;', 'p: { w: number; u: number } = { w: 1, u: 1 };'],
    ['os', 'this.n = this.os[0]!.w;'],
    ['xs', 'this.n = one(1, this.xs[0]!);', '', 'function one(...args: number[]): number { return args[0]!; }'],
  ];
  const wrong = {
    xs: "(l.xs as any)[0] = 'a';",
    added: "(l.xs as any).push('a');",
    o: "(l.o as any).v = 'a';",
    a: "(l.a.x as any).v = 'a';",
    os: "(l.os as any).unshift({ v: 'a', w: 1 });",
  };
  const right = {
    xs: 'l.xs[0] = 3;',
    added: 'l.xs.push(3);',
    o: 'l.o.v = 3;',
    a: 'l.a.x!.v = 3;',
    os: 'l.os.unshift({ v: 1, w: 1 });',
  };
  test.each([
    ['of another type', reads, wrong, []],
    ['of the right type', reads, right, reads],
    ['of another type that is not read', others, wrong, others],
  ])('from an array or an object with a value %s (#2168)', async (_, forms, stores, proved) => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const classes = forms.map(
      ([, body, members = '', after = ''], i) => `export class L${i} {
  xs: number[] = [1];
  o: { v: number } = { v: 1 };
  a: { x?: { v: number } } = { x: { v: 1 } };
  os: { v: number; w: number }[] = [{ v: 1, w: 1 }];
  n: number = 0;
  ${members}
  up(): void { ${body} }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
${after}`,
    );
    const names = forms.map((_, i) => `L${i}`);
    const code = forms.map(([place], i) => `export function s${i}(l: L${i}): void { ${stores[place]} }`);
    writeFileSync(join(folder, 'a.ts'), classes.join('\n'));
    writeFileSync(join(folder, 'b.ts'), [`import { ${names.join(', ')} } from './a.js';`, ...code].join('\n'));
    const { verified } = await verify([join(folder, 'a.ts'), join(folder, 'b.ts')]);
    expect(forms.filter((_, i) => verified.includes(`L${i}.claim`))).toEqual(proved);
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

  test('a member that a spread leaves undefined, on its way through other code (#2168)', async () => {
    // What a method runs with a value that has the type { size: number }, and the other code that it uses.
    const ways: [body: string, members?: string, code?: string][] = [
      ['const q: Opt = VALUE; this.n = q.size;'],
      ['const q: Opt = { size: 1 }; Object.assign(q, VALUE); this.n = q.size;'],
      ['this.options = new Q(VALUE).o;', '', 'class Q { o: Opt; constructor(o: Opt) { this.o = o; } }'],
      ['this.n = this.make(VALUE).o.size;', 'make(o: Opt): { o: Opt } { return { o }; }'],
      [
        'outer(this, VALUE);',
        '',
        'function outer(l: L, o: Opt) { inner(l, o); } function inner(l: L, o: Opt) { l.n = o.size; }',
      ],
      ['this.a(VALUE);', 'a(o: Opt): void { this.b(o); } b(o: Opt): void { this.options = o; }'],
      ['this.take({ a: VALUE });', 'take(o: { a: Opt }): void { this.options = o.a; }'],
      ['this.take({ a: VALUE });', 'take({ a: { size } }: { a: Opt }): void { this.n = size; }'],
      ['for (const o of [VALUE]) this.options = o;'],
      ['for (const { size } of [VALUE]) this.n = size;'],
      ['[VALUE].forEach((o) => { this.options = o; });'],
      ['this.options = await Promise.resolve(VALUE);'],
      ['this.options = await later(VALUE);', '', 'async function later(o: Opt): Promise<Opt> { return o; }'],
    ];
    const verified = async (value: string) => {
      const folder = join(directory, String(++count));
      mkdirSync(folder);
      const files = ways.map(([body, members = '', code = ''], i) => {
        const file = join(folder, `l${i}.ts`);
        writeFileSync(
          file,
          `type Opt = { size: number };
type L = L${i};
${code}
export class L${i} {
  options: Opt = { size: 1 };
  n: number = 0;
  ${members}
  async part(x: Partial<Opt>): Promise<void> { ${body.replace('VALUE', value)} }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number' && typeof this.options.size === 'number'; }
}`,
        );
        return file;
      });
      const result = await verify(files);
      return ways.filter((_, i) => result.verified.includes(`L${i}.claim`));
    };
    expect(await verified('({ ...this.options, ...x })')).toEqual([]);
    expect(await verified('({ ...x, ...this.options })')).toEqual(ways);
  });

  test('an element is not followed out of an array that a cast picks from a union', async () => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const file = join(folder, 'm.ts');
    const program = (
      cast: string,
      given = 'number[] | Point[] | (number[] | Point[])[]',
      store = (value: string) => `this.points = ${value}`,
    ) => `
interface Point { x: number; y: number }
export class Wrong { v: number[] | string[] = [1]; }
export function store(q: Wrong): void { (q as any).v = [true]; }
export class Bounds {
  x: number = 0;
  /** @ensures result === true */
  claim(): boolean { return typeof this.x === 'number'; }
}
export class Matrix {
  tx: number = 0;
  move(x: number): void { this.tx += x; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.tx === 'number'; }
}
export class Polygon {
  points: number[];
  constructor(flat: ${given}) { ${store(cast)}; }
  /** @ensures result === true */
  claim(): boolean { return this.points.length === 0 || typeof this.points[0] === 'number'; }
  bounds(out: Bounds, matrix: Matrix): void {
    let min = Infinity;
    for (let i = 0; i < this.points.length; i++) {
      const x = this.points[i]!;
      min = x < min ? x : min;
    }
    out.x = min;
    matrix.move(out.x);
  }
}`;
    const verified = async (...of: Parameters<typeof program>) => {
      writeFileSync(file, program(...of));
      return (await verify([file])).verified;
    };
    // The method that uses the array itself is refused.
    expect(await verified('flat as number[]')).toEqual(['Bounds.claim', 'Matrix.claim']);
    // Every other cast can hide a wrong value.
    for (const [cast, given] of [
      ['flat as any'],
      ['flat as unknown as number[]'],
      ['flat as never'],
      ['flat as any as number[]', 'number[] | string[]'],
      ['flat as number[]', 'unknown'],
      ['flat as number[]', '(number | string)[]'],
      ['flat as number[]', '(number | string)[] | Point[]'],
      ['flat as number[]', 'any[] | string[]'],
      ['flat as any[]', 'any[] | string[]'],
      ['flat as number[]', 'number[] | string[] | undefined'],
      ['flat.v as number[]', 'Wrong'],
    ] as const)
      expect(await verified(cast, given), `${cast} of ${given}`).toEqual([]);
    // The part that the cast picks does not fit the field, and something else hides it.
    const [cast, given] = ['flat as string[]', 'string[] | boolean[]'];
    for (const store of [
      (value: string) => `(this as any).points = ${value}`,
      (value: string) => `(this as any)['points'] = ${value}`,
      (value: string) => `const wide: { points: (number | string)[] } = this; wide.points = ${value}`,
    ])
      expect(await verified(cast, given, store), store(cast)).toEqual([]);
    expect(await verified('flat as string[] | number[]', 'string[] | number[] | boolean[]')).toEqual([]);
  });
});
