import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { copiedValues } from '../packages/core/src/copied-values.js';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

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

/** All the origins of a value. */
function originsOf(graph: ReturnType<typeof copiedValues>, value: ts.Expression) {
  const found: ts.Expression[] = [];
  graph.someOrigin(value, (node) => {
    found.push(node);
    return false;
  });
  return found;
}

test('unchecked arguments reuse direct origins in discovery order but compare each member separately (#4355)', () => {
  const file = join(directory, 'unchecked-member.ts');
  writeFileSync(
    file,
    `
const bag: { item: any } = { item: "initial" };
bag.item = "direct";
function use(p: { x: number; y: number; ${Array.from({ length: 40 }, (_, i) => `key${i}: number;`).join(' ')} }) { return p; }
use(bag.item);
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const unit = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const compared: string[] = [];
  const graph = copiedValues(
    [unit],
    checker,
    () => '',
    (type, _target, [name]) => {
      const text = checker.typeToString(type);
      compared.push(`${name} ${text}`);
      if (name === 'y' && text === '"direct"') return;
      return { message: text };
    },
  );
  const parameter = unit.statements.find(ts.isFunctionDeclaration)!.parameters[0]!.name as ts.Identifier;
  const copied = graph.copied(
    () => undefined,
    () => true,
  );
  const lookups = vi.spyOn(checker, 'getSymbolAtLocation');
  // The assignment is one step away. The initializer is reached through the bag.
  expect(copied(parameter, ['x'])).toContain('"direct"');
  expect(copied(parameter, ['y'])).toContain('"initial"');
  expect(copied(parameter, ['x'])).toContain('"direct"');
  expect(compared).toEqual(['x "direct"', 'y "direct"', 'y "initial"']);
  for (let i = 0; i < 40; i++) copied(parameter, ['key' + i]);
  const before = compared.length;
  expect(copied(parameter, ['key39'])).toContain('"direct"');
  expect(compared).toHaveLength(before);
  expect(lookups.mock.calls.filter(([node]) => node.getText() === 'item')).toHaveLength(1);
});

test('a recursive any argument cannot justify ignoring a tuple mismatch (#4355)', () => {
  const file = join(directory, 'recursive-argument.ts');
  writeFileSync(
    file,
    `
interface Array<T> { [n: number]: T; length: number }
type Pair = [Pair, Pair];
let input: any;
input = [input, input];
function use(p: Pair) { return p; }
use(input);
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const unit = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const graph = copiedValues(
    [unit],
    checker,
    () => '',
    (type, target) => (checker.isTypeAssignableTo(type, target) ? undefined : { message: 'tuple mismatch' }),
  );
  const parameter = unit.statements.find(ts.isFunctionDeclaration)!.parameters[0]!.name as ts.Identifier;
  const copied = graph.copied(
    () => undefined,
    () => true,
  );
  expect(copied(parameter)).toContain('tuple mismatch');
});

test('repeated reads of an indexed type share complete depth searches (#3133)', () => {
  const file = join(directory, 'indexed.ts');
  writeFileSync(
    file,
    `
interface List { [index:number]: { value: number } }
function read(items: List) {
  return [${Array.from({ length: 32 }, (_, i) => `items[${i}].value`).join(',')}];
}`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const list = checker.getTypeAtLocation(source.statements[0]!);
  const index = vi.spyOn(list, 'getNumberIndexType');
  const graph = copiedValues(
    [source],
    checker,
    () => '',
    () => undefined,
  );
  const read = source.statements[1] as ts.FunctionDeclaration;
  const result = read.body!.statements[0] as ts.ReturnStatement;
  const origins = originsOf(graph, result.expression!);
  expect(origins).toHaveLength(33);
  expect(index).toHaveBeenCalledTimes(1);
});

test('an accessor descriptor has no value to trace as a data member (#3148)', () => {
  const file = join(directory, 'descriptor.ts');
  writeFileSync(
    file,
    `
function read(items: Record<string, { get: () => number }>, key: string, replacement: { get: () => number }) {
  Object.defineProperties(items, { [key]: { get: () => 42 } });
  items.x = replacement;
  return items.x;
}`,
  );
  const program = ts.createProgram([file], { strict: true, types: [], target: ts.ScriptTarget.ES2022 });
  const source = program.getSourceFile(file)!;
  const graph = copiedValues(
    [source],
    program.getTypeChecker(),
    () => '',
    () => undefined,
    () => true,
  );
  const fn = source.statements[0] as ts.FunctionDeclaration;
  const result = fn.body!.statements.at(-1) as ts.ReturnStatement;
  const origins = originsOf(graph, result.expression!).map((node) => node.getText());
  expect(origins).toContain('replacement');
  expect(origins).toContain('{ get: () => 42 }');
});

describe('a copy of a field with a value of another type', () => {
  test.each([
    ['receiver', 'r = r.next();'],
    ['callback', 'r = wrap(r.next);', 'declare function wrap(f: any): any;'],
  ])('a cycle through an unchecked %s still follows other receiver origins (#3107)', async (_, update, before = '') => {
    const run = (value: string) =>
      check(
        `${before}
export class Counter {
  n: number = 0;
  next(): Counter { return this; }
  set(value: number): void { this.n = value; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
export function change(c: Counter, again: boolean) {
  let r: any = c;
  if (again) { ${update} }
  r.set(${value});
}`,
        'ts',
      );
    expect((await run('3')).verified).toContain('Counter.claim');
    const bad = await run("'s'");
    expect(bad.verified).not.toContain('Counter.claim');
    expect(bad.diagnostics.some((d) => d.message.includes('gives the parameter value a value of another type'))).toBe(
      true,
    );
  });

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
    ['xs', 'this.n = this.xs.at(0) ?? 0;'],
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
    ['added', 'this.n = this.xs.at(-1) ?? 0;'],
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
  test.each([0, -1])('an unchecked at(%i) can return undefined before a copy (#2270)', async (index) => {
    const result = await check(
      `export class L {
      xs: number[] = [];
      n: number = 0;
      up(): void { this.n = this.xs.at(${index})!; }
      /** @ensures result === true */
      claim(): boolean { return typeof this.n === 'number'; }
    }`,
      'ts',
    );
    expect(result.verified).not.toContain('L.claim');
    expect(result.diagnostics.map((d) => d.message).join()).toMatch(/assertion .* hides a possible undefined/);
  });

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

  // What a function with `v: N` and `x: any` runs, other code of the file, and other members of the class.
  const calls: [name: string, call: string, code?: string, members?: string][] = [
    ['a method name from a parameter', 'put(v, "set");', 'function put(v: N, key: string) { (v as any)[key](X); }'],
    ['a bound method', '(v.set.bind(v) as any)(X);'],
    ['a cast of the method', '(v.set as any)(X);'],
    ['a cast of the object', '(v as any).set(X);'],
    ['a constant', 'const a: any = v; a.set(X);'],
    ['a variable', 'let a: any; a = v; a.set(X);'],
    ['a parameter', 'put(v);', 'function put(a: any): void { a.set(X); }'],
    ['two parameters', 'put(v, X);', 'function put(a: any, y: any): void { a.set(y); }'],
    ['a result', 'same(v).set(X);', 'function same(a: N): any { return a; }'],
    ['an element', 'const all: any[] = [v]; all[0].set(X);'],
    ['a callback', '[v].forEach((a: any) => a.set(X));'],
    [
      'an interface',
      'put(v);',
      'interface S { set(x: number): void }\nfunction put(s: S): void { (s as any).set(X); }',
    ],
    ['a wrong signature', '(v as unknown as { set(x: unknown): void }).set(X);'],
    ['an optional call', '(v as any)?.set?.(X);'],
    ['a name in a text', "(v as any)['set'](X);"],
    ['a spread', '(v as any).set(...[X]);'],
    ['a spread of a constant', 'const xs = [X]; (v as any).set(...xs);'],
    ['call', '(v.set as any).call(v, X);'],
    ['call on a constant', 'const f: any = v.set; f.call(v, X);'],
    ['apply', '(v.set as any).apply(v, [X]);'],
    ['Reflect.apply', 'Reflect.apply(v.set as any, v, [X]);'],
    [
      'Reflect.apply with a tuple',
      "const args = ['tag', X] as const; Reflect.apply(v.pick as any, v, args);",
      '',
      'pick(tag: string, x: number): void { this.n = x; }',
    ],
    ['a function', '(put as any)(v, X);', 'function put(a: N, x: number): void { a.n = x; }'],
    ['an arrow function', '(put as any)(v, X);', 'const put = (a: N, x: number): void => { a.set(x); };'],
    ['a rest parameter', '(v as any).all(X);', '', 'all(...xs: number[]): void { this.n = xs[0] ?? 0; }'],
    ['a member', '(v as any).size({ n: X });', '', 'size(o: { n: number }): void { this.n = o.n; }'],
    [
      'a member next to any',
      '(v as any).size({ n: X, k: 1 });',
      '',
      'size(o: { n: number; k: any }): void { this.n = o.n; }',
    ],
    ['the result of a callback', '(v as any).by(() => X);', '', 'by(f: () => number): void { this.n = f(); }'],
    ['this', '(v as any).own();', '', 'own(): void { (this as any).set(X); }'],
    ['a write to a variable', 'let a: any = v; a.n = X;'],
    ['a write to a parameter', 'put(v);', 'function put(a: any): void { a.n = X; }'],
  ];
  const optional = 'size(o: { n: number; k?: 1 | 2 }): void { this.n = o.n; }';
  const fits: typeof calls = [
    ['a default', '(v as any).or();', '', 'or(x: number = 2): void { this.n = x; }'],
    ['an empty rest parameter', '(v as any).all();', '', 'all(...xs: number[]): void { this.n = xs[0] ?? 0; }'],
    ['one argument more', "(v as any).set(1, 'x');"],
    ['a value that nothing is known about', "(v as any).set(JSON.parse('1'));"],
    ['a literal', '(v as any).size({ n: 1, k: 2 });', '', optional],
    ['a literal with undefined', '(v as any).size({ n: 1, k: undefined });', '', optional],
  ];
  const misfits: typeof calls = [
    [
      'a default leaves null alone',
      'give(v, null);',
      'function give(v: N, x: number | null | undefined) { (v as any).or(x); }',
      'or(x: number = 2): void { this.n = x; }',
    ],
    ['no argument', '(v as any).set();'],
    ['null', '(v as any).set(null);'],
    ['a literal without the member', '(v as any).size({});', '', optional],
    ['an array for an object', '(v as any).size([]);', '', optional],
  ];
  test.each([
    ['of another type', calls, "'x'", []],
    ['of the right type', calls, '3', calls],
    ['that fits', fits, '', fits],
    ['that does not fit', misfits, '', []],
  ])('from a call through any with an argument %s (#2077)', async (_, forms, value, proved) => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const files = forms.map(([, call, code = '', members = ''], i) => {
      const file = join(folder, `n${i}.ts`);
      const text = `export class N${i} {
  n: number = 0;
  set(x: number): void { this.n = x; }
  MEMBERS
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
type N = N${i};
CODE
export function go(v: N${i}): void { ${call} }
`;
      writeFileSync(file, text.replace('MEMBERS', members).replace('CODE', code).replaceAll('X', value));
      return file;
    });
    const { verified } = await verify(files);
    expect(forms.filter((_, i) => verified.includes(`N${i}.claim`)).map(([name]) => name)).toEqual(
      proved.map(([name]) => name),
    );
  });

  test('a checked constructor call with an argument cast to any (#2077)', async () => {
    for (const type of ['number', 'boolean']) {
      const program = `export class P {
  xs: number[] = [];
  n: number = 0;
  constructor(v: number[]) { this.xs = v; }
  up(): void { this.n = this.xs[0]!; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
export const make = (v: ${type}[]): P => new P(v as any);`;
      expect((await check(program, 'ts')).verified.includes('P.claim')).toBe(type === 'number');
    }
  });

  test('from a call through any in JavaScript (#2077)', async () => {
    const program = (value: string) => `export class P {
  constructor() { /** @type {number} */ this.x = 1; }
  /** @param {number} v */
  set(v) { this.x = v; }
  /** @returns {boolean} @ensures result === true */
  claim() { return typeof this.x === 'number'; }
}
/** @param {P} p */
export function go(p) { const a = /** @type {any} */ (p); a.set(${value}); }`;
    expect((await check(program("'a'"))).verified).toEqual([]);
    expect((await check(program('3'))).verified).toEqual(['P.claim']);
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

  test.each([
    ['null', {}, []],
    ["'a'", {}, []],
    // No proof covers null in place of another value here.
    ['null', { strictNullChecks: false }, ['A.claim']],
    ["'a'", { strictNullChecks: false }, []],
  ])('from an array that gets %s, with the options %o (#2168)', async (value, options, proved) => {
    const code = `export class A {
  xs: number[] = [1];
  n: number = 0;
  up(): void { for (const x of this.xs.slice()) this.n = x; }
  put(): void { (this.xs as any)[0] = ${value}; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}`;
    expect((await check(code, 'ts', options)).verified).toEqual(proved);
  });

  // TypeScript reports a missing `src` as the argument only with strictNullChecks. It reports a boolean in both cases.
  test.each<[string, object, boolean]>([
    ['src?: string | Src', {}, false],
    ['src?: string | Src', { strictNullChecks: false }, true],
    ['src?: string | Src | boolean', { strictNullChecks: false }, false],
  ])('from a parameter that gets %s, with the options %o (#3108)', async (src, options, safe) => {
    const code = `interface Src { src?: string; data?: any }
interface Step { action: string; data: number[] }
const toList = <T>(input: T | T[]): T[] => Array.isArray(input) ? input : [input];
export class Loader {
  add(item: { ${src} }): void {
    const { src } = item;
    let data: any;
    const list = toList<string | Src>(src).map((one) => (typeof one === 'string' ? { src: one } as Src : one));
    list.forEach((one) => { data = one.data ?? data; this.build({ ...one }, { data }); });
  }
  build(to: Src, more: { data?: any }): void { const { data } = more; to.data = { ...data, ...to.data }; }
}
export class Point {
  x: number = 0;
  move(step: Step): void { this.x = step.data[0]; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.x === 'number'; }
}`;
    expect((await check(code, 'ts', options)).verified).toEqual(safe ? ['Point.claim'] : []);
  });

  // The same for a field without a value that a call passes on.
  test.each<[string, object, boolean]>([
    ['width: number;', {}, false],
    ['width: number;', { strictNullChecks: false }, true],
    ["width: number = 'a' as any;", { strictNullChecks: false }, false],
    ["width: number = 1; put(): void { (this as any).width = 'a'; }", { strictNullChecks: false }, false],
  ])('from a parameter that gets the field %s, with the options %o (#3108)', async (field, options, safe) => {
    const code = `class Style {
  ${field}
  get size(): number { return this.width; }
}
export class Metrics {
  n: number;
  constructor(n: number) { this.n = n; }
  static of(style: Style): Metrics { return Metrics.make(style.size); }
  static make(size: number): Metrics { return new Metrics(size); }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}`;
    expect((await check(code, 'ts', options)).verified).toEqual(safe ? ['Metrics.claim'] : []);
  });

  test('a copy of the elements of an array that a tested cast gives stays accepted (#2168)', async () => {
    const code = (cast: string) => `type P = { x: number; y: number };
export class Polygon {
  points: number[];
  first: number = 0;
  constructor(...points: number[] | P[] | (number[] | P[])[]) {
    let flat = Array.isArray(points[0]) ? points[0] : points;
    if (typeof flat[0] !== 'number') {
      const p: number[] = [];
      for (let i = 0; i < flat.length; i++) p.push((flat[i] as P).x, (flat[i] as P).y);
      flat = p;
    }
    ${cast}
  }
  copy(from: Polygon): void { this.points = from.points.slice(); }
  share(from: Polygon): void { this.points = from.points; }
  read(): void { this.first = this.points[0]!; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.first === 'number'; }
}`;
    expect((await check(code('this.points = flat as number[];'), 'ts')).verified).toEqual(['Polygon.claim']);
    expect((await check(code('this.points = points as number[];'), 'ts')).verified).toEqual([]);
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
    ['a matching template key', store, '{ [k: `s${string}`]: number | undefined }'],
    ['an object without a declared shape', store, 'object'],
    ['a member of type any', store, '{ size?: any }'],
  ])('a spread that gives undefined through %s is refused', async (_, body, type?: string, code?: string) => {
    const { verified, diagnostics } = await check(spreads(body, type, code), 'ts');
    expect(verified).not.toContain('P.ok');
    expect(diagnostics.map(({ message }) => message).join()).toContain('undefined');
  });

  // A Partial<Opt> can have a getter. The second read can return undefined even after the test.
  test.each([
    'this.options = { ...this.options, ...(x.size !== undefined ? { size: x.size } : {}) };',
    'if (x.size !== undefined) this.options = { ...this.options, size: x.size };',
  ])('a spread can read a changing size twice: %s', async (body) => {
    const { verified, diagnostics } = await check(spreads(body), 'ts');
    expect(verified).not.toContain('P.ok');
    expect(diagnostics.map(({ message }) => message).join()).toContain('can change it after a check');
  });

  test.each([
    ['a value after it', 'this.options = { ...this.options, ...x, size: x.size ?? this.options.size };'],
    ['a disjoint template key', store, '{ [k: `a${string}`]: number | undefined }'],
    ['a value after a Record', store.replace(' };', ', size: x.size ?? 1 };'), 'Record<string, number | undefined>'],
    ['a value after an interface', store.replace(' };', ', size: x.size ?? 1 };'), 'I'],
    ['a value in Object.assign', 'this.options = Object.assign({}, this.options, x, { size: x.size ?? 1 });'],
    ['a test', 'const size = x.size; this.options = { ...this.options, ...(size !== undefined ? { size } : {}) };'],
    ['a test before', 'const size = x.size; if (size !== undefined) this.options = { ...this.options, size };'],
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

  test('a member of an interface can have a value that other code gives it behind a cast', async () => {
    const generic = 'interface Of<T> { x: T }';
    const claims = async (types: string, parameter: string, store: string, read = 'b.x') => {
      const code = `${types}
class L {
  n: number = 0;
  copy(${parameter}): void { this.n = ${read}; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
${store.includes('wide') ? "function wide(o: { x: number | string }): void { o.x = 'a'; }" : ''}
export function put(b: ${store} }`;
      return (await check(code, 'ts')).verified.includes('L.claim');
    };
    const any = "{ x: number }): void { (b as any).x = 'a';";
    for (const [types, type, own] of [
      ['interface Of { x: number }', 'Of', 'Of'],
      ['type Of = { x: number };', 'Of', 'Of'],
      ['', '{ x: number }', '{ x: number }'],
      [generic, 'Of<number>', 'Of<number>'],
      ['type Of<T> = { x: T };', 'Of<number>', 'Of<number>'],
      [generic + ' interface D extends Of<number> {}', 'D', 'Of<number>'],
    ] as const)
      for (const store of [`${own}): void { (b as any).x = 'a';`, any, `${own}): void { wide(b);`])
        expect(await claims(types, `b: ${type}`, store), `${type}: ${store}`).toBe(false);
    for (const [parameter, read, types = generic] of [
      ['b?: Of<number>', 'b?.x ?? 0'],
      ['{ x }: Of<number>', 'x'],
      ['b: Of<number>', "b['x']"],
      ['b: Of<number>[]', 'b[0]!.x'],
      ['b: P', 'b.p.x', generic + ' interface P { p: Of<number> }'],
      ['b: Of<string>', 'b.x', 'interface Of<T> { x: number; y?: T }'],
    ])
      expect(await claims(types!, parameter!, any, read), parameter).toBe(false);
    for (const store of [
      '{ x: number }): void { (b as any).x = 1;',
      "{ x: number; z: number }): void { (b as any).z = 'a';",
      "{ x: string }): void { b.x = 'a';",
      "Of<string>): void { b.x = 'a';",
      "Of<string>): void { (b as any).x = 'a';",
      '{ x: number | string }): void { b.x = 1;',
    ])
      expect(await claims(generic, 'b: Of<number>', store), store).toBe(true);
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

test.each([
  'let w: { size?: number }; this.options = w = V;',
  'let w: { size?: number }; this.take(w = V);',
  'let w: { size?: number }; const c = (w = V); this.n = c.size;',
  'let d: Opt = { size: 1 }; d = V; const g = () => d.size; this.n = g();',
  "const c = V; for (const k of ['size'] as const) this.n = c[k];",
  'const c = V; this.options = c!;',
  'const c = V; this.options = c ?? this.options;',
  'const c = V; Object.assign(this.options, c);',
  "this.rec['a'] = V; this.options = this.rec['a']!;",
  'this.list[0] = V; this.n = this.list[0]!.size;',
  'this.list = [...this.list, V]; this.options = this.list[0]!;',
  'const c = { size: 1 }; this.options = c; Object.assign(c, x);',
  'this.options = structuredClone(V);',
  'let o: Opt | undefined; o ??= V; this.options = o;',
  'let o; o = V; this.n = o.size;',
  'const { ...r } = V; this.options = r;',
  'const p: H = this; p.options = V;',
  'const c = V; const p: K = this; p.options = c;',
  "const m = new Map([['a', V]]); this.n = m.get('a')!.size;",
  'for (const v of Object.values(V)) this.n = v;',
  'for (const [,v] of Object.entries(V)) this.n = v;',
  'this.options = merge({ size: 1 }, x);',
  'this.options = combine({ size: 1 }, x);',
  'this.options = extend({ size: 1 }, x);',
])('indirect spread (#2168): %s', async (body) => {
  const program = (good: boolean) => `type Opt = { size: number };
interface H { options: { size?: number } }
class K { options: { size?: number } = {}; }
function merge<T extends object>(a: T, b: Partial<T>): T { return { ...a, ...b }; }
function combine<T extends object>(a: T, b: Partial<T>): T { return Object.assign({}, a, b); }
function extend<T, U>(a: T, b: U): T & U { return { ...a, ...b }; }
export class P {
  options: Opt = { size: 1 };
  n: number = 0;
  rec: Record<string, Opt> = {};
  list: Opt[] = [];
  take(o: Opt): void { this.options = o; }
  part(x: ${good ? 'Opt' : 'Partial<Opt>'}): void { ${body.replace(/\bV\b/, '{ ...this.options, ...x }')} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.options.size === 'number' && typeof this.n === 'number'; }
}`;
  const options = body.includes('structuredClone') ? { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } : {};
  expect((await check(program(false), 'ts', options)).verified).not.toContain('P.ok');
  const good = await check(program(true), 'ts', options);
  expect(good.verified, JSON.stringify(good.diagnostics)).toContain('P.ok');
});

// A getter in the spread can throw a different value before the explicit throw.
test('a catch binding can receive a string from a getter even with a required size', async () => {
  const program = (body: string) => `
type Opt = { size: number };
export class P {
  options: Opt = { size: 1 };
  part(x: Opt): void {
    try { throw { ...this.options, ...x }; } catch (e: any) { ${body} }
  }
  /** @ensures result === true */
  ok(): boolean { return typeof this.options.size === 'number'; }
}`;
  const bad = await check(program('this.options = e;'), 'ts');
  expect(bad.verified).not.toContain('P.ok');
  expect(bad.diagnostics.map((d) => d.message).join(' ')).toContain('e has type any');
  const good = await check(
    program("const size = e.size; if (typeof size === 'number') this.options = { size };"),
    'ts',
  );
  expect(good.verified).toContain('P.ok');
});

test('an unset field copied through an array (#2168)', async () => {
  const program = (field: string) => `export class P {
  ${field} y: number = 0; l: number[] = [];
  copy(): void { this.l.push(this.x); this.y = this.l[0]!; }
  /** @ensures result === true */
  ok(): boolean { return typeof this.y === 'number'; }
}`;
  expect((await check(program('x!: number;'), 'ts')).verified).not.toContain('P.ok');
  expect((await check(program('x: number = 1;'), 'ts')).verified).toContain('P.ok');
});

test('unchecked calls resolve shared receiver methods once per type and follow late arguments (#3133)', () => {
  const file = join(directory, 'receivers.ts');
  writeFileSync(
    file,
    `
class Sink { put(value: number) { return value; } }
function run(sink: Sink, actual: string) {
  let receiver: any = sink;
  ${'receiver = sink;'.repeat(40)}
  receiver.put(actual);
}`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const getProperty = checker.getPropertyOfType.bind(checker);
  let lookups = 0;
  vi.spyOn(checker, 'getPropertyOfType').mockImplementation((type, name) => {
    const symbol = getProperty(type, name);
    if (name !== 'put' || !symbol) return symbol;
    // TypeScript can synthesize a fresh symbol for the same declarations.
    if (++lookups > 10) throw new Error('Repeated lookup of a known method');
    return Object.create(symbol) as ts.Symbol;
  });
  const graph = copiedValues(
    [source],
    checker,
    () => '',
    () => undefined,
  );
  const sink = source.statements[0] as ts.ClassDeclaration;
  const put = sink.members[0] as ts.MethodDeclaration;
  const parameter = put.parameters[0]!.name as ts.Identifier;
  expect(originsOf(graph, parameter).map((node) => node.getText())).toEqual(['value', 'actual']);
  expect(lookups).toBeGreaterThan(0);
});

test('a cyclic indexed receiver follows all four members without expanding a fifth level (#3148)', () => {
  const file = join(directory, 'tree.ts');
  writeFileSync(
    file,
    `
interface Tree { a: Tree; b: Tree; c: Tree; d: Tree; e: Tree; f: Tree }
function walk(x: Tree, key: keyof Tree) { x = x[key]; (x as any).run(); }
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const members = vi.spyOn(checker, 'getPropertiesOfType');
  const graph = copiedValues(
    [source],
    checker,
    () => '',
    () => undefined,
  );
  const walk = source.statements[1] as ts.FunctionDeclaration;
  const x = walk.parameters[0]!.name as ts.Identifier;
  expect(originsOf(graph, x).map((node) => node.getText())).toEqual(['x', 'x[key]', 'x']);
  const copied = graph.copied(
    (symbol, path) => (symbol.name === 'f' && path.join('.') === 'e.d.c' ? 'wrong value' : undefined),
    () => true,
  );
  expect(copied(x)).toBe('wrong value');
  // Each walk needs the keys for 1 + 6 + 36 + 216 paths. Another level costs 1296 more per walk.
  expect(members.mock.calls.length).toBeLessThan(2000);
});

test('a computed path keeps its suffix, assignments and the last property of each name (#3133)', () => {
  const file = join(directory, 'keys.ts');
  writeFileSync(
    file,
    `
interface Tree { a: Tree; b: Tree; c: Tree; d: Tree; e: Tree; f: Tree; value: Tree }
function walk(key: keyof Tree, first: Tree, second: Tree, old: Tree, later: Tree) {
  const initial = { a: { value: old }, b: { value: second } };
  let tree = { ...initial, a: { value: first } } as Tree;
  tree.c = { value: later } as Tree;
  tree = tree[key];
  return tree[key].value;
}
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const graph = copiedValues(
    [source],
    checker,
    () => '',
    () => undefined,
  );
  const walk = source.statements[1] as ts.FunctionDeclaration;
  const result = walk.body!.statements.at(-1) as ts.ReturnStatement;
  const lookups = vi.spyOn(checker, 'getPropertyOfType');
  const origins = originsOf(graph, result.expression!).map((node) => node.getText());
  expect(origins).toEqual(['tree[key].value', 'later', 'first', 'second']);
  // Expanding the seven names independently at each step takes over 1,500 lookups.
  expect(lookups.mock.calls.length).toBeLessThan(500);
});

test('a cycle through named fields resolves each access once while retaining fourth-level writes (#3148)', () => {
  const file = join(directory, 'named-cycle.ts');
  writeFileSync(
    file,
    `
interface Tree { a: Tree; b: Tree; c: Tree; d: Tree; e: Tree; f: Tree; value: Tree }
function walk(tree: Tree, item: Tree) {
  tree = tree.a;
  tree = tree.b;
  tree = tree.c;
  tree = tree.d;
  tree = tree.e;
  tree = tree.f;
  tree.a.b.c.value = item;
  return tree.value;
}`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const graph = copiedValues(
    [source],
    checker,
    () => '',
    () => undefined,
  );
  const walk = source.statements[1] as ts.FunctionDeclaration;
  const result = walk.body!.statements.at(-1) as ts.ReturnStatement;
  const lookups = vi.spyOn(checker, 'getSymbolAtLocation');
  expect(originsOf(graph, result.expression!).map((node) => node.getText())).toEqual(['tree.value', 'item']);
  const fields = lookups.mock.calls.filter(
    ([node]) => ts.isPropertyAccessExpression(node.parent) && node.parent.name === node,
  );
  // Resolving each access for every suffix would need more than 1,500 lookups.
  expect(fields).toHaveLength(7);
});

// The overload lets `add` put a P in a list of the type any[].
const stored = (code: string, type = 'number') => `export class P {
  x: ${type} = 1;
  /** @ensures result === true */
  ok(): boolean { return typeof this.x === 'number'; }
}
export class L {
  data: any[] = [];
  add(n: number, p?: P): void;
  add(...args: [number]): void { this.data = args; }
  size(): number { return this.data[1]; }
  last(out: P, k: number): void { ${code} }
}
export function go(l: L, p: P): void { l.add(1, p); }`;
test.each([
  ["const x = this.data[1]; if (typeof x === 'number') out.x = x;", true],
  ["const x: unknown = this.data[1]; if (typeof x !== 'number') throw new Error('x'); out.x = x;", true],
  ["const x: unknown = this.data[1]; if ('number' !== typeof x || k > 2) return; out.x = x;", true],
  ["const x = this.data[1]; out.x = typeof x === 'number' ? x : 0;", true],
  ["const [, x] = this.data; if (k > 1 && typeof x === 'number') out.x = (x);", true],
  // Without a test, or with one that does not cover the store.
  ['out.x = this.data[1];', false],
  ['const x = this.data[1]; out.x = x;', false],
  ["const x = this.data[1]; if (typeof x === 'number') k = x; out.x = x;", false],
  ["const x = this.data[1]; if (typeof x !== 'number' && k > 2) return; out.x = x;", false],
  ["const x = this.data[1]; if (typeof x === 'number' || k > 2) out.x = x;", false],
  ["const x = this.data[1]; if (typeof x !== 'string') out.x = x;", false],
  ["const x = this.data[1]; out.x = typeof x === 'number' ? 0 : x;", false],
  ["const x = this.data[1]; try { if (typeof x !== 'number') throw 1; } catch { k = 2; } out.x = x;", false],
  ["const x = this.data[1]; const f = (): void => { out.x = x; }; if (typeof x !== 'number') return; f();", false],
  // Another value than the tested one.
  ["if (typeof this.data[1] === 'number') out.x = this.data[1];", false],
  ["let x = this.data[1]; if (typeof x === 'number') { x = this.data[k]; out.x = x; }", false],
  ["const f = (x: any): void => { if (typeof x === 'number') { x = this.size(); out.x = x; } }; f(1);", false],
  ["const y = this.data[0]; const x = this.data[1]; if (typeof y === 'number') out.x = x;", false],
  ["const x = this.data[1]; if (typeof x === 'number') { const x = this.data[1]; out.x = x; }", false],
  ["const x = this.data[1]; out.x = typeof x === 'number' ? this.data[1] : 0;", false],
])('a test of a constant with typeof before the store: %s (#3108)', async (code, valid) => {
  expect((await check(stored(code), 'ts')).verified).toEqual(valid ? ['P.ok'] : []);
});
test('a test with typeof does not show a narrower type or a type behind a cast (#3108)', async () => {
  const narrow = "const x: 1 | 2 = this.data[1]; if (typeof x === 'number') out.x = x;";
  expect((await check(stored(narrow, '1 | 2'), 'ts')).verified).toEqual([]);
  const text = "const x = this.data[0]; if (typeof x === 'string') out.x = x as any as number;";
  expect((await check(stored(text), 'ts')).verified).toEqual([]);
});
test('a call through an overload gives the implementation a value of another type (#2077)', async () => {
  const set = (value: string) => `export class N {
  n = 0;
  set(x: number | string): void;
  set(x: number): void { this.n = x; }
  /** @ensures result === true */
  ok(): boolean { return typeof this.n === 'number'; }
}
export function go(v: N): void { v.set(${value}); }`;
  expect((await check(set("'x'"), 'ts')).verified).toEqual([]);
  expect((await check(set('2'), 'ts')).verified).toEqual(['N.ok']);
});

test.each(['', ', n: 1'])('a tagged spread with a final override "%s"', async (override) => {
  const { verified, diagnostics } = await check(
    `
export type U = { kind: 'open'; n?: number } | { kind: 'done'; n: number };
/** @ensures typeof result === "number" */
export function read(u: U): number { return u.kind === 'done' ? u.n : 0; }
export const go = (v?: number): number => {
  const a: U = { kind: 'open', n: v };
  return read({ ...a, kind: 'done'${override} } as U);
};`,
    'ts',
  );
  if (override) expect(verified).toContain('read');
  else {
    expect(verified).not.toContain('read');
    expect(diagnostics.map((d) => d.message).join(' ')).toContain('u.n can be read only if u.kind is "open"');
  }
});

test('dense and sparse roots retain writes across bitmap word boundaries (#4349)', () => {
  const file = join(directory, 'dense-roots.ts');
  const writes = Array.from({ length: 67 }, (_, i) => `a.x = ${i};`);
  writeFileSync(
    file,
    `function read(flag: boolean, a: any, b: any, c: any) {
    const either = flag ? a : b;
    ${writes.join(' ')}
    b.x = 67;
    c.x = 68;
    return either.x;
  }`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const input = program.getSourceFile(file)!;
  const graph = copiedValues(
    [input],
    program.getTypeChecker(),
    () => '',
    () => undefined,
  );
  const fn = input.statements[0] as ts.FunctionDeclaration;
  const result = fn.body!.statements.at(-1) as ts.ReturnStatement;
  const values = originsOf(graph, result.expression!)
    .filter(ts.isNumericLiteral)
    .map((node) => Number(node.text));
  expect(values).toEqual(Array.from({ length: 68 }, (_, i) => i));
});

test('overlapping roots retain each alias store and its source order (#4231)', () => {
  const file = join(directory, 'alias-roots.ts');
  writeFileSync(
    file,
    `
function read(c: boolean, a: any, b: any, first: number, second: number, unrelated: any) {
  const left = c ? a : b;
  const right = c ? b : a;
  left.x = first;
  unrelated.x = 0;
  right.x = second;
  return left.x;
}`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const input = program.getSourceFile(file)!;
  const graph = copiedValues(
    [input],
    program.getTypeChecker(),
    () => '',
    () => undefined,
  );
  const fn = input.statements[0] as ts.FunctionDeclaration;
  const result = fn.body!.statements.at(-1) as ts.ReturnStatement;
  const values = originsOf(graph, result.expression!).map((node) => node.getText());
  expect(values.filter((name) => ['first', 'second', '0'].includes(name))).toEqual(['first', 'second']);
});

test('searches that share a large part find the same origins as searches of their own despite frequent leaves (#3846, #4351)', () => {
  const file = join(directory, 'shared-search.ts');
  const size = 200;
  // The value of type any connects all the members, so the search of each use gets to all of them.
  const members = Array.from({ length: size }, (_, i) => `bag.k${i} = { v: bag.k0, w: bag };`);
  const uses = [0, 1, 2, 3].map(
    (i) => `function put${i}(p${i}: { n: number }) { bag.a${i} = p${i}; }
function use${i}(own${i}: any, c: boolean) { return c ? bag.a${i} : flag ? other : own${i}; }`,
  );
  // Each of the three returns has more hits than the bag, but leads only to cfg.
  writeFileSync(
    file,
    `
declare const cfg: any;
declare const flag: boolean;
function getCfg(): any { if (flag) return cfg; if (flag) return cfg; return cfg; }
const other = [${'getCfg(),'.repeat(size + 20)}];
const bag: any = {};
function fill() { ${members.join(' ')} }
${uses.join('\n')}
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const graphOf = () =>
    copiedValues(
      [source],
      program.getTypeChecker(),
      () => '',
      () => undefined,
    );
  const values = source.statements
    .filter(ts.isFunctionDeclaration)
    .filter(({ name }) => name!.text.startsWith('use'))
    .map(({ body }) => (body!.statements[0] as ts.ReturnStatement).expression!);
  const textsOf = (graph: ReturnType<typeof copiedValues>, value: ts.Expression) =>
    [...new Set(originsOf(graph, value))].map((node) => `${node.pos} ${node.getText()}`).toSorted();
  const fill = source.statements.filter(ts.isFunctionDeclaration).find(({ name }) => name!.text === 'fill')!;
  const last = fill.body!.statements.at(-1) as ts.ExpressionStatement;
  const literal = (last.expression as ts.BinaryExpression).right as ts.ObjectLiteralExpression;
  const shared = graphOf();
  values.forEach((value, i) => {
    // Expanding this member inspects its properties for spreads. Only the first search needs to do that.
    const visits = vi.spyOn(literal.properties, 'filter');
    const found = textsOf(shared, value);
    expect(visits.mock.calls.length > 0).toBe(i === 0);
    visits.mockRestore();
    // The first search of a graph is always one of its own.
    expect(found).toEqual(textsOf(graphOf(), value));
    expect(found.some((text) => text.endsWith(` p${(i + 1) % 4}`))).toBe(true);
    expect(found.some((text) => text.endsWith(` own${i}`))).toBe(true);
  });
});

// A method returns `flat`, which its own class never sets. The object can be of a subclass that sets it.
test.each([
  ['a subclass that sets the field', 'p.getFlat()', '', true],
  ['a subclass, through another method', 'p.inner()', '', true],
  ['the base class', 'g.getFlat()', '', false],
  ['the base class, through another method', 'g.inner()', '', false],
  ['either of them', 'c ? p.getFlat() : g.getFlat()', '', false],
  ['a method of a subclass that calls it on both', 'p.pick(p, g, c)', '', false],
  ['a method that reads the field of another object', 'p.of(g)', '', false],
  ['a subclass that does not set it', 'l.getFlat()', '', false],
  ['a sibling that also fits Point', 'p.getFlat()', 'class Similar extends Geometry { k = 1; }', false],
  ['either of two subclasses', '(c ? p : l).getFlat()', '', false],
  [
    'a subclass whose own subclass has another method',
    'p.getFlat()',
    'export class Sub extends Point { z!: number; override getFlat(): number { return this.z; } }',
    false,
  ],
])('a field gets the result of a method of %s', async (_, value, more, valid) => {
  const source = `export class Geometry {
  flat!: number;
  getFlat(): number { return this.flat; }
  inner(): number { return this.getFlat(); }
  pick(p: Point, g: Geometry, c: boolean): number { return c ? p.getFlat() : g.getFlat(); }
  of(g: Geometry): number { return g.flat; }
}
export class Point extends Geometry { override flat = 1; k = 1; }
export class Line extends Geometry { l = 1; }
${more}
export class Cache {
  all = 0;
  add(p: Point, g: Geometry, l: Line, c: boolean): void { this.all = ${value}; }
  /** @ensures typeof result === 'number' */
  read(): number { return this.all; }
}`;
  expect((await check(source, 'ts')).verified).toEqual(valid ? ['Cache.read'] : []);
});

// Nothing sets `x`, so the member is undefined. The type of the object can allow that.
test.each([
  ['{ z: number; n?: number }', '{ z: 1, n: this.x }', true],
  ['{ z: number; n: number | undefined }', '{ z: 1, n: c ? 1 : this.x }', true],
  ['{ z: number; n: number }', '{ z: 1, n: this.x }', false],
  ['{ z?: { n: number } }', '{ z: { n: this.x } }', false],
  ['{ m?: number; n: number }', '{ m: t, n: t }', false],
  ["{ kind: 'a'; n: number } | { kind: 'b'; n?: number }", "{ kind: 'a', n: this.x }", false],
])('a field of the type %s gets the object %s', async (type, value, valid) => {
  const source = `export type S = ${type};
export class V { x!: number; get(c: boolean): S { const t = this.x; return ${value}; } }
export class M {
  s: S | null = null;
  up(v: V, c: boolean): void { this.s = v.get(c); }
  /** @ensures result === (this.s !== null) */
  has(): boolean { return this.s !== null; }
}`;
  expect((await check(source, 'ts')).verified).toEqual(valid ? ['M.has'] : []);
});

test('an optional member of a returned record can be missing in isolated JavaScript', async () => {
  const file = join(directory, 'isolated0.js');
  writeFileSync(
    file,
    `/**
 * @typedef {Object} State
 * @property {number} zoom
 * @property {number} [next]
 */
export class View {
  constructor() {
    this.zoom = 1;
    /** @type {number} */
    this.next_;
  }
  /** @return {State} */
  getState() { return { zoom: this.zoom, next: this.next_ }; }
}
export class Map1 {
  constructor() {
    /** @type {State|null} */
    this.state_ = null;
  }
  /** @param {View} view */
  up(view) { this.state_ = view.getState(); }
  /** @return {boolean}
   * @ensures result === (this.state_ !== null) */
  isRendered() { return !!this.state_; }
}`,
  );
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: ['Map1.isRendered'], diagnostics: [] });
});

test('the constructor of the receiver fills an inherited field on demand in isolated JavaScript', async () => {
  const file = join(directory, 'isolated1.js');
  const code = `export class Geometry {
  constructor() {
    /** @type {number[]} */
    this.flat;
  }
  /** @return {number[]} */
  getFlat() { return this.flat; }
}
export class Point extends Geometry {
  constructor() {
    super();
    this.set();
  }
  set() {
    if (!this.flat) this.flat = [];
    this.flat.length = 1;
  }
}
export class Cache {
  constructor() {
    /** @type {number[]} */
    this.all = [];
    this.n = 0;
  }
  /** @param {Point} p */
  add(p) { this.all = p.getFlat(); }
  /** @ensures reset: this.n === 0 */
  clear() { this.all = []; this.n = 0; }
}`;
  writeFileSync(file, code);
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: ['Cache.clear'], diagnostics: [] });
  writeFileSync(file, code.replace('this.n === 0', 'this.n === 1'));
  expect(await verify([file], { isolated: true })).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', line: 27, clause: 'reset', counterexample: {} }],
  });
  writeFileSync(file, code.replace('if (!this.flat)', 'if (this.flat)'));
  expect((await verify([file], { isolated: true })).diagnostics[0]?.message).toContain(
    'can return a value of type undefined',
  );
});

// #3119. A wrong summary does not change the type of a node or the array that holds it.
async function checkGraph(body: string) {
  const file = join(directory, `graph${++count}.ts`);
  writeFileSync(file, body);
  return verify([file], { contractsOnly: true });
}

const graphSource = (append: string) => `interface Meta { summary: string; row: Row }
interface Row { type: string; summary: string }
interface Graph { nodes: Row[] }
function corrupt(meta: Meta, bad: number) {
  meta.summary = bad as unknown as string;
  meta.row = bad as unknown as Row;
}
export class Builder {
  private readonly nodes: Row[] = [];
  private insert(node: Row) { this.nodes.push(node); }
  add(meta: Meta) { ${append} }
  build(): Graph { return { nodes: [...this.nodes] }; }
}`;

test.each(['this.nodes.push', 'this.insert'])('a copied field in an object passed to %s', async (insert) => {
  const graph = graphSource(`${insert}({ type: 'file', summary: meta.summary });`);
  const property = "result.startsWith('start')";
  await expectProofPair(
    {
      source: `${graph}
/** @ensures target: ${property} */
export function subject(graph: Graph): string {
  return 'start' + graph.nodes.map(n => n.type).join(',');
}`,
      property,
      replacement: "result.startsWith('end')",
      witness: {},
    },
    (files) => verify(files, { contractsOnly: true }),
  );
  const result = await checkGraph(
    `${graph}
/** @requires graph.nodes.length > 0
 * @ensures typeof result === 'string' */
export function unsafe(graph: Graph): string { return graph.nodes[0].summary; }`,
  );
  expect(result.verified).not.toContain('unsafe');
  expect(result.diagnostics.some((d) => d.message.includes('Field summary'))).toBe(true);
});

test('a second call can give the array a wrong element as a whole', async () => {
  const graph = graphSource(`this.insert({ type: 'file', summary: meta.summary });
    this.insert(meta.row);`);
  const result = await checkGraph(
    `${graph}
/** @requires graph.nodes.length > 0
 * @ensures typeof result === 'string' */
export function unsafe(graph: Graph): string { return graph.nodes[0].type; }`,
  );
  expect(result.verified).not.toContain('unsafe');
  expect(result.diagnostics[0]?.message).toContain('Field nodes');
});
