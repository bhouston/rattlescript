import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test, vi } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { sharedArrays } from '../packages/core/src/shared-arrays.js';

// TypeScript accepts a `number[]` as a `(number | string)[]`, so a store through the wider type gives `xs` a text.
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-shared-arrays-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;

const source = (code: string, use: string) => `type Wide = (number | string)[];
export class P {
  xs: number[] = [];
  n: number = 0;
  constructor(v: number[]) { this.xs = v; }
  up(): void { this.n = this.xs[0]!; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'number'; }
}
${code}
export function run(): boolean {
  const a = [1, 2];
  const p = new P(a);
  ${use}
  p.up();
  return p.claim();
}
`;
async function check(text: string) {
  const { outputText } = ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  const { run } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputText));
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.ts');
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file]);
  return { holds: run(), verified: verified.includes('P.claim'), messages: diagnostics.map((d) => d.message) };
}
const put = (body: string) => `function put(w: Wide): void { ${body} }`;
const wrong = "w[0] = 'a';";
const wide = "const wide: Wide = ['s'];";
const box = 'class Box<T> { ys: T[] = []; put(x: T): void { this.ys[0] = x; } }';
const putAny = "function put(w: (number | boolean | string)[]): void { w[0] = 'a'; }";

test.each<[name: string, code: string, use: string]>([
  ['a parameter', put(wrong), 'put(a);'],
  ['the field itself', put(wrong), 'put(p.xs);'],
  ['a local', '', `const w: Wide = a; ${wrong}`],
  ['an assignment', '', `let w: Wide; w = a; ${wrong}`],
  ['a cast', '', "(p.xs as Wide)[0] = 'a';"],
  ['a method of an object that is new', `class Q { put(w: Wide): void { ${wrong} } }`, 'new Q().put(a);'],
  ['a field with the wider type', 'class Q { constructor(public w: Wide) {} }', "new Q(a).w[0] = 'a';"],
  ['an object with the array in it', `function put({ w }: { w: Wide }): void { ${wrong} }`, 'put({ w: a });'],
  ['the object of the field', `function put(o: { xs: Wide }): void { const w = o.xs; ${wrong} }`, 'put(p);'],
  ['a type parameter', 'function put<T>(w: T[], x: T): void { w[0] = x; }', "put<number | string>(a, 'a');"],
  [
    'a type parameter with a constraint',
    `function put<T extends Wide>(v: T): void { const w: Wide = v; ${wrong} }`,
    'put(a);',
  ],
  ['a class with a type parameter', box, "const b = new Box<number | string>(); b.ys = a; b.put('a');"],
  [
    'a class behind its base class',
    `${box}\nclass Sub<U> extends Box<U> { override put(x: U): void { this.ys[0] = x; } }`,
    "const b: Box<number | string> = new Sub<number | string>(); b.ys = a; b.put('a');",
  ],
  [
    'a type parameter that another one gives its type',
    'function f<A>(w: A[], x: A): void { w[0] = x; }\nfunction g<C>(w: C[], x: C): void { f(w, x); }',
    "g<number | string>(a, 'a');",
  ],
  [
    'a generic function that is used as a value',
    'function f<A>(w: A[], x: A): void { w[0] = x; }\nconst g: (w: Wide, x: string) => void = f;',
    "g(a, 'a');",
  ],
  ['a function type', `const g: (w: number[]) => void = (w: Wide) => { ${wrong} };`, 'g(a);'],
  ['a callback', put(wrong), '[a].forEach(put);'],
  ['a spread argument', `function put(...[w]: [Wide]): void { ${wrong} }`, 'put(...([a] as [number[]]));'],
  ['a map', '', "const m = new Map<string, Wide>([['a', a]]); m.get('a')![0] = 'a';"],
  ['a result', 'function wide(w: number[]): Wide { return w; }', "wide(a)[0] = 'a';"],
  ['two steps', `function q(w: (number | boolean)[]): void { put(w); }\n${putAny}`, 'q(a);'],
  ['another method that changes it', put("w.splice(0, 1, 'a');"), 'put(a);'],
  ['a pattern', put("[w[0]] = ['a'];"), 'put(a);'],
  ['a loop', put("for (w[0] of ['a']) {}"), 'put(a);'],
  ['Object.assign', put("Object.assign(w, ['a']);"), 'put(a);'],
  ['another name in the function', put("const z = w; z[0] = 'a';"), 'put(a);'],
  ['the last parameter of a callback', put("w.forEach((_x, _i, all) => { all[0] = 'a'; });"), 'put(a);'],
  [
    'an override of a method that only reads',
    `class Q { put(w: Wide): number { return w.length; } }
class R extends Q { override put(w: Wide): number { ${wrong} return 1; } }`,
    'const q: Q = new R(); q.put(a);',
  ],
  [
    'a method of an object literal',
    `interface H { on(w: number[]): void }\nconst h: H = { on(w: Wide): void { ${wrong} } };`,
    'h.on(a);',
  ],
  [
    'an override with a quoted name',
    `class Q { put(w: Wide): number { return w.length; } }
class R extends Q { override ['put'](w: Wide): number { ${wrong} return 1; } }`,
    'const q: Q = new R(); q.put(a);',
  ],
  [
    'a method that the code replaces',
    'class Q { put = (w: Wide): number => w.length; }',
    `const q = new Q(); q.put = (w) => { ${wrong} return 1; }; q.put(a);`,
  ],
  [
    'a method of an interface with a type parameter',
    'interface Q { put<A>(w: A[], x: A): void }\nclass R implements Q { put<C>(w: C[], x: C): void { w[0] = x; } }',
    "const q: Q = new R(); q.put<number | string>(a, 'a');",
  ],
  [
    'a store through a type parameter',
    "function put<T extends Wide>(v: T): void { v.push('a'); v[0] = 'a'; }",
    'put(a);',
  ],
  [
    'a cast of a readonly array',
    "function put(w: readonly (number | string)[]): void { (w as Wide)[0] = 'a'; }",
    'put(a);',
  ],
  ['elements of the type any', 'function put(w: any[]): void { w[0] = "a"; }', 'put(a);'],
  ['a conditional expression', wide, `const w = a.length ? a : wide; ${wrong}`],
  [
    'a default',
    `${wide}\nfunction maybe(x: number[]): number[] | undefined { return x; }`,
    `const w = maybe(a) ?? wide; ${wrong}`,
  ],
  ['an array with both types', wide, "const ws = [a, wide]; ws[0]![0] = 'a';"],
  [
    'a result without a type',
    `${wide}\nfunction pick(x: number[], c: boolean) { if (c) return x; return wide; }`,
    "pick(a, true)[0] = 'a';",
  ],
  [
    'Object.assign to a field',
    'class Q { w: Wide = []; }',
    "const q = new Q(); Object.assign(q, { w: a }); q.w[0] = 'a';",
  ],
  ['Object.assign with an index', put("Object.assign(w, { 0: 'a' });"), 'put(a);'],
  [
    'a setter and a getter',
    'class Q { #w: Wide = []; get w(): Wide { return this.#w; } set w(v: Wide) { this.#w = v; } }',
    "const q = new Q(); q.w = a; q.w[0] = 'a';",
  ],
  [
    'an async function',
    `function put(w: Wide): void { ${wrong} }\nasync function late(w: number[]): Promise<number[]> { return w; }\nasync function go(w: number[]): Promise<void> { put(await late(w)); }`,
    'put(a); void go(a);',
  ],
])('a store through a wider type is found: %s', async (_, code, use) => {
  expect(await check(source(code, use))).toMatchObject({ holds: false, verified: false });
});

test('the first form of #2344, and a claim that reads the element itself', async () => {
  const both = source('', '').replace('(v: number[]) {', `(v: number[], w: Wide) { ${wrong}`);
  expect(await check(both.replace('new P(a)', 'new P(a, a)'))).toMatchObject({ holds: false, verified: false });
  expect(await check(both.replace('new P(a)', 'new P([1], [1])'))).toMatchObject({ holds: true, verified: true });
  const direct = source(put(wrong), 'put(a);').replace(
    "typeof this.n === 'number'",
    "this.xs.length === 0 || typeof this.xs[0] === 'number'",
  );
  const { messages, ...rest } = await check(direct);
  expect(rest).toEqual({ holds: false, verified: false });
  expect(messages.join()).toContain('The collection of number can be the one that this line changes');
});

test('an array inside another one', async () => {
  const nested = (use: string) =>
    source('', use).replaceAll('number[]', 'number[][]').replace('[0]!;', '[0]![0]!;').replace('[1, 2]', '[[1], [2]]');
  for (const from of ['a', 'a.slice()', '[...a]'])
    expect(await check(nested(`const w: Wide[] = ${from}; w[0]![0] = 'a';`)), from).toMatchObject({
      holds: false,
      verified: false,
    });
  expect(await check(nested("const w: Wide[] = a.slice(); w[0] = ['a'];"))).toMatchObject({ holds: true });
});

test.each<[name: string, code: string, use: string]>([
  ['a readonly parameter', 'function put(w: readonly (number | string)[]): string { return w.join(); }', 'put(a);'],
  [
    'a parameter that the function only reads',
    `const names: Wide = [];
function size(w: Wide): number { return w.length; }
function put(w: Wide): string {
  let s = w.map(String).join() + size(w);
  for (const x of w) s += x;
  w.forEach((x) => { s += x; });
  names.push('a');
  return s + w[0];
}`,
    'put(a);',
  ],
  ['a method that only reads', 'class Q { size(w: Wide): number { return w.length; } }', 'new Q().size(a);'],
  ['a copy', put(wrong), 'put([...a]); put(a.slice()); put([1]);'],
  [
    'a new array with one name',
    `${put(wrong)}\nfunction make(): Wide { const o: number[] = []; o.push(1); return o; }`,
    'put(make());',
  ],
  [
    'a new array in an object',
    `${put(wrong)}\nfunction take(o: { w: Wide }): void { put(o.w); }`,
    'take({ w: [1] }); const o: { w: Wide } = { w: [...a] }; take(o);',
  ],
  ['a swap', put('const t = w[0]!; w[0] = w[1]!; w[1] = t; [w[0], w[1]] = [w[1]!, w[0]!];'), 'put(a);'],
  ['a value that fits', put('w[0] = 2;'), 'put(a);'],
  [
    'a generic class for other values, as a pool of objects',
    `${box}\nfunction size(w: Wide): number { const both = [w]; return both.length; }`,
    'const pool = new Box<{ k: number }>(); pool.put({ k: 1 }); size(a);',
  ],
  [
    'a type parameter that other code gives a wider array',
    `${box}\nclass Rows { rows: Wide = []; set(w: Wide): void { this.rows = w; } }`,
    "new Rows().set(a); new Box<string>().put('z');",
  ],
  [
    'an empty array and a store elsewhere',
    'interface O { d: (string | boolean)[] }\nconst o: O = { d: [] };',
    "o.d.push('b'); let all: Wide = []; let more: Wide = []; all = more = []; more.push('b');",
  ],
  [
    'an object whose array is only read',
    `${wide}\ninterface Options { values: Wide }\nfunction show({ values }: Options): string { return values.join(); }
function size(o: Options): number { return o.values.length; }`,
    "wide.push('b'); show({ values: a }); size({ values: a });",
  ],
  [
    'methods that only read',
    `${wide}\nfunction size(w: Wide): number { return [...w.entries()].length + w.flat().length + w.slice().reverse().length; }`,
    "wide.push('b'); size(wide); size(a);",
  ],
  [
    'a new array in a promise',
    '',
    "async function go(): Promise<void> { const w: Wide = await Promise.all([p.n]); w.push('b'); } void go();",
  ],
  [
    'a union of two arrays',
    "function put(w: number[] | string[]): void { if (typeof w[0] === 'number') w.length = 1; }",
    'put(a);',
  ],
  ['another array', "function put(w: (boolean | string)[]): void { w[0] = 'a'; }", 'const b = [true]; put(b);'],
])('correct code is accepted: %s', async (_, code, use) => {
  expect(await check(source(code, use))).toMatchObject({ holds: true, verified: true });
});

test.each<[string, string, string]>([
  [
    'a type guard',
    "function isWide(v: unknown): v is Wide { return Array.isArray(v); } function put(v: unknown) { if (isWide(v)) v[0] = 'a'; }",
    'put(a);',
  ],
  ['an untyped registry', 'const all: any[] = []; function put(w: Wide) { all.push(w); }', "put(a); all[0][0] = 'a';"],
  ['a numeric index', "function put(w: { [i: number]: number | string }) { w[0] = 'a'; }", 'put(a);'],
  ['a structural method', "function put(w: { unshift(x: number | string): number }) { w.unshift('a'); }", 'put(a);'],
  ['Reflect.set', put("Reflect.set(w, 0, 'a');"), 'put(a);'],
  ['Object.defineProperty', put("Object.defineProperty(w, 0, { value: 'a' });"), 'put(a);'],
  ['an indirect method', put("Array.prototype.unshift.call(w, 'a');"), 'put(a);'],
  [
    'a constructor alias',
    "class Q { constructor(w: Wide) {} } class Z { constructor(w: Wide) { w[0] = 'a'; } } const K: typeof Q = Z;",
    'new K(a);',
  ],
  ['Object.values', '', "const ws: Wide[] = Object.values({ a }); ws[0]![0] = 'a';"],
  ['a callback with type any', "const f: any = (w: Wide) => { w[0] = 'a'; };", '[a].forEach(f);'],
])('a wider view through %s', async (_, code, use) => {
  expect(await check(source(code, use))).toMatchObject({ holds: false, verified: false });
});

test.each([
  ['Record<string, number>', '{ k: 1 }', 'w["k"] = VALUE;', 'this.xs["k"]!'],
  ['Map<string, number>', 'new Map([["k", 1]])', 'w.set("k", VALUE);', 'this.xs.get("k")!'],
  ['Map<string, number[]>', 'new Map([["k", [1]]])', 'w.get("k")![0] = VALUE;', 'this.xs.get("k")![0]!'],
  ['Map<string, number[][]>', 'new Map([["k", [[1]]]])', 'w.get("k")![0]![0] = VALUE;', 'this.xs.get("k")![0]![0]!'],
  ['Record<string, number[]>', '{ k: [1] }', 'w["k"]![0] = VALUE;', 'this.xs["k"]![0]!'],
])('a wider %s', async (type, start, assignment, read) => {
  const wider = type.replace('number', '(number | string)');
  const text = source('', '')
    .replaceAll('number[]', type)
    .replace(' = [];', ';')
    .replace('[1, 2]', start)
    .replace('this.xs[0]!', read)
    .replace('p.up();', `const w: ${wider} = a; ${assignment} p.up();`);
  expect(await check(text.replace('VALUE', '2'))).toMatchObject({ holds: true, verified: true });
  expect(await check(text.replace('VALUE', "'a'"))).toMatchObject({ holds: false, verified: false });
});

test('a copy from an array that no field holds', async () => {
  const text = source(put(wrong), '')
    .replace('xs: number[] = [];', '')
    .replace('this.xs = v;', 'put(v); this.n = v[0]!;')
    .replace('this.n = this.xs[0]!;', '');
  expect(await check(text.replace('put(v)', 'put([...v])'))).toMatchObject({ holds: true, verified: true });
  expect(await check(text)).toMatchObject({ holds: false, verified: false });
});

test.each([
  ['[a]', 'values[0] = "a";', true],
  ['a', 'values[0] = "a";', false],
  ['[a]', '(values[0] as Wide)[0] = "a";', false],
])('a map stores %s before %s (#3119)', async (entry, write, safe) => {
  const result = await check(
    source(
      '',
      `
    const map = new Map<string, unknown[]>();
    map.set('k', ${entry});
    const values = map.get('k')!;
    ${write}
  `,
    ),
  );
  expect(result).toMatchObject({ holds: safe, verified: safe });
});

test('primitive tuple views keep user members and skip inherited library method comparisons (#4231)', () => {
  const file = join(directory, 'tuple-views.ts');
  writeFileSync(
    file,
    `
interface Array<T> { access(): { xs: number[] }; get payload(): number[] }
interface ReadonlyArray<T> { access(): { xs: (string | number)[] }; get payload(): (string | number)[] }
declare const data: [1, 'two'];
const view: readonly [1, 'two'] = data;
view.access().xs[0] = 'wrong';
view.payload[0] = 'wrong';
`,
  );
  const program = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022, types: [] });
  const input = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const array = checker.getTypeAtLocation(input.statements[0]!);
  const call = checker.getTypeOfSymbol(array.getProperty('access')!).getCallSignatures()[0]!;
  const xs = call.getReturnType().getProperty('xs')!;
  const payload = array.getProperty('payload')!;
  const reads = vi.spyOn(checker, 'getTypeOfSymbol');
  const find = sharedArrays([input], checker, () => ({ message: 'wrong' }));
  expect(find(xs, checker.getTypeOfSymbol(xs))?.message).toBe('wrong');
  expect(find(payload, checker.getTypeOfSymbol(payload))?.message).toBe('wrong');
  expect(reads.mock.calls.some(([member]) => member.name === 'map')).toBe(false);
});

test.each([
  [
    'a library callback',
    "const pair: [number[]] = [a]; const view: readonly [Wide] = pair; view.forEach(w => { w[0] = 'a'; });",
  ],
  ['a nested array', "const pair: [number[]] = [a]; const view: readonly [Wide] = pair; view[0][0] = 'a';"],
  [
    'a primitive tuple callback',
    "const pair: [number] = a as [number]; const view: readonly [number | string] = pair; view.forEach((_x, _i, all) => { (all as Wide)[0] = 'a'; });",
  ],
  [
    'a primitive tuple alias',
    "const pair: [number] = a as [number]; const view: [number | string] = pair; view[0] = 'a';",
  ],
])('a store through %s still reaches the shared array (#4231)', async (_, use) => {
  expect(await check(source('', use))).toMatchObject({ holds: false, verified: false });
});

test('the last level links distinct array fields and skips identical recursive declarations (#3133)', () => {
  const file = join(directory, 'last.ts');
  writeFileSync(
    file,
    `
interface Array<T> { [i: number]: T }
interface Step<T> {
  (key: 0): Tree<{ a: T }>;
  (key: 1): Tree<{ a: T }>;
  (key: 2): Tree<{ a: T }>;
}
interface Tree<T> { step: Step<T>; value: T }
interface Source { xs: number[] }
interface Target { xs: (number | string)[] }
declare const source: { a: { b: { c: { d: Source } } } };
const target: { a: { b: { c: { d: Target } } } } = source;
target.a.b.c.d.xs[0] = 's';
declare const narrow: Tree<number>;
const wide: Tree<number | string> = narrow;
`,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const decl = source.statements.find(
    (s) => ts.isInterfaceDeclaration(s) && s.name.text === 'Source',
  ) as ts.InterfaceDeclaration;
  const xs = checker.getTypeAtLocation(decl).getProperty('xs')!;
  const checks = vi.spyOn(checker, 'isTypeAssignableTo');
  const find = sharedArrays([source], checker, () => ({ message: 'wrong' }));
  expect(find(xs, checker.getTypeOfSymbol(xs))?.message).toBe('wrong');
  const pairs = checks.mock.calls.filter(([a, b]) => a.symbol?.name === 'Tree' && b.symbol?.name === 'Tree');
  // One root and six different overload pairs. Their return types at depth four contribute no new edges.
  expect(pairs).toHaveLength(7);
});

test.each([
  ['separate slots', 'return [xs, []];', true],
  ['repeated array', 'return [xs, xs];', false],
  ['another return aliases', 'if (!xs.length) return [xs, []]; return [xs, xs];', false],
  ['spread', 'const pair: [number[], Wide] = [xs, xs]; return [...pair];', false],
] as const)('arrays destructured from a returned tuple: %s', async (_, body, safe) => {
  const code = source(`function pair(): [number[], Wide] { const xs = [1]; ${body} }`, wrong).replace(
    'const a = [1, 2];',
    'const [a, w] = pair();',
  );
  expect(await check(code)).toMatchObject({ holds: safe, verified: safe });
});
