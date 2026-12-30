import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript accepts `this` as an object with an optional `size`, so `this.options` can lose its size without an error.
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-copied-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, ext = 'js') {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source);
  return verify([file]);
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
    ['v: number | string', 'this.xs[0] = v as number;'],
    ['v: number[] | string[]', 'this.o.xs = v as number[];', 'o: { xs: number[] } = { xs: [] };', 'this.o.xs[0]!'],
    ['v: Q | { x: string }', 'this.o = v as Q;', 'o: Q = { x: 1 };', 'this.o.x'],
    ['v: Q[] | { x: string }[]', 'this.o = v as Q[];', 'o: Q[] = [];', 'this.o[0]!.x'],
    ['v: [number, number] | [string, string]', 'this.xs = v as [number, number];', 'xs: [number, number] = [1, 1];'],
  ])('a cast that picks a part of a union can hide a wrong element: %s, %s', async (...of) => {
    expect(await claims(...of)).toBe(false);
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
