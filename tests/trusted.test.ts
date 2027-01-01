import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { printReport } from '../packages/cli/src/cli-shared.js';
import { compile, verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-trusted-'));
// `zod` resolves only from the repository.
const folder = resolve(mkdtempSync('trusted-'));
afterAll(() => [root, folder].forEach((path) => rmSync(path, { recursive: true, force: true })));

let count = 0;
function project(files: Record<string, string>, base = root) {
  const dir = join(base, String(count++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return Object.keys(files).map((name) => join(dir, name));
}
async function check(files: string | Record<string, string>, options: Options = {}) {
  const paths = project(typeof files === 'string' ? { 'a.ts': files } : files);
  const { verified, trusted, diagnostics } = await verify(paths, options);
  return { verified, trusted, problems: diagnostics.map((d) => `${d.line} ${d.message}`) };
}

const toDate = `/**
 * Convert a value to a Date.
 * @trusted
 * @ensures typeof date !== 'number' || !Number.isInteger(date) || Math.abs(date) > 8.64e15 || result.getTime() === date
 */
export function toDate(date: Date | number | string): Date {
  // @ts-ignore
  const unused: string = 1;
  for (const key in {}) label: while (true) break label;
  return Reflect.construct(Date, [date]) as unknown as Date;
}
`;
const next = `/** @trusted
 * @requires n >= 0 && n < 100
 * @ensures result > n */
export const next = (n: number): number => [n, 1].reduceRight((a, b) => a + b);
`;

test('assumes the contract of a trusted function and does not read its body', async () => {
  const use = (value: string) =>
    `/** @ensures result === ${value} */\nexport function time(): number { return toDate(5).getTime(); }\n`;
  expect(await check(toDate + use('5'))).toEqual({ verified: ['time'], trusted: ['toDate'], problems: [] });
  expect(await check(toDate + use('6'))).toEqual({
    verified: [],
    trusted: ['toDate'],
    problems: ['12 Postcondition failed'],
  });
  // Without the tag, the same body is an error.
  expect((await check(toDate.replace('@trusted', '') + use('5'))).verified).toEqual([]);
});

test('a caller can read a Date that a trusted function returns, but not change it', async () => {
  // It returns its argument, so a change of the result would be one of the argument.
  const same = `/** @trusted
 * @ensures typeof x !== 'number' || !Number.isInteger(x) || Math.abs(x) > 8.64e15 || result.getTime() === x */
export function toDate(x: Date | number | string): Date { return x instanceof Date ? x : new Date(x); }
/** @trusted
 * @ensures result === null || result.getTime() === 1 */
export function find(x: number): Date | null { return x > 0 ? new Date(1) : null; }
/** @trusted
 * @ensures !Number.isNaN(result.getTime()) */
export function first(): Date { return new Date(1); }
`;
  const own = 'Date.setTime is supported only for a Date that the function makes itself, as in const d = new Date(x)';
  const leaves = expect.stringMatching(/^11 The Date d that this function makes can be used only through its methods/);
  const cases: [string, string, unknown[]][] = [
    ['Number.isNaN(result) || (result >= 0 && result <= 6)', 'return toDate(x).getDay();', []],
    // An invalid date has no day.
    ['result >= 0 && result <= 6', 'return toDate(x).getDay();', ['10 Postcondition failed']],
    ['result === 5', 'return +toDate(5);', []],
    ['result === 6', 'return +toDate(5);', ['10 Postcondition failed']],
    ['result === 1', 'const d = toDate(x); return Object.is(d.getTime(), +d) ? 1 : 2;', []],
    ['result === 1', 'const d = find(3); return d === null ? 1 : d.getTime();', []],
    ['result === 1', 'const d = find(3); return d === null ? 2 : d.getTime();', ['10 Postcondition failed']],
    ['true', 'const d = toDate(x); d.setTime(7); return 1;', ['11 ' + own]],
    ['true', 'return toDate(x).setTime(7);', ['11 ' + own]],
    ['result === 7', 'const d = new Date(first()); d.setTime(7); return d.getTime();', []],
    ['true', 'const d = new Date(5); const e = toDate(d); d.setTime(7); return +e;', [leaves]],
  ];
  for (const [ensures, body, problems] of cases) {
    const use = `/** @ensures ${ensures} */\nexport function use(x: Date): number { ${body} }\n`;
    expect((await check(same + use)).problems, body).toEqual(problems);
  }
});

// The types of date-fns.
const generic = `declare const made: unique symbol; interface Made extends Date { [made]: (x: number) => Date }
type DateArg<D extends Date> = D | number | string;
type Context<R extends Date> = (value: DateArg<Date> & {}) => R;
interface Options<R extends Date = Date> { in?: Context<R> | undefined; week?: number }
/** @trusted
 * @ensures typeof x !== 'number' || !Number.isInteger(x) || Math.abs(x) > 8.64e15 || result.getTime() === x */
export function toDate<D extends Date | Made, R extends Date = D>(x: DateArg<D>, context?: Context<R> | undefined): R {
  return (context ? context(x) : new Date(x)) as R;
}
/** @trusted
 * @ensures result === d */
export function same(d: Date, options?: Options): Date { return d; }
`;

test('a trusted function can have type parameters for dates', async () => {
  const cases: [string, string, string[]][] = [
    ['Number.isNaN(result) || (result >= 0 && result <= 6)', '(d: DateArg<Date> & {}) => toDate(d).getDay()', []],
    ['result >= 0 && result <= 6', '(d: DateArg<Date> & {}) => toDate(d).getDay()', ['13 Postcondition failed']],
    ['result === 5', '() => toDate(5).getTime()', []],
    ['result === 6', '() => toDate(5).getTime()', ['13 Postcondition failed']],
    ['Object.is(result, +d)', '<D extends Date>(d: D) => +same(d)', []],
    // The caller chooses the type of the result, and nothing proves what it says beyond Date.
    ['true', '(d: Date) => toDate<Date, never>(d)', [expect.stringMatching(/^14 Expected float64, got a value that/)]],
    ['true', '(d: Date) => { toDate(d).setTime(1); return 1; }', [expect.stringMatching(/^14 Date.setTime is/)]],
  ];
  for (const [ensures, code, problems] of cases) {
    const use = `/** @ensures ${ensures} */\nexport const use = ${code.replace(' =>', ': number =>')};\n`;
    expect((await check(generic + use)).problems, code).toEqual(problems);
  }
  const claim = `interface Nine extends Date { getDay(): 9 }
/** @ensures true */
export function nine(d: Date): 9 { return toDate<Date, Nine>(d).getDay(); }
`;
  expect((await check(generic + claim)).verified).toEqual([]);
});

test('a function that only passes a parameter on to a trusted function does not read it', async () => {
  const field = '16 Record fields must be number, int, float64, float32, bigint, boolean, string or a nested record';
  const cases: [string, string[]][] = [
    ['+toDate(d, options?.in)', []],
    ['+toDate(d, context) + +toDate(d, undefined)', []],
    ['+toDate(d, options?.in) + (options?.week ?? 1)', []],
    ['+pass(d, context)', []],
    ['+same(d)', []],
    ['+same(d, options)', []],
    ['+toDate(d, (x) => new Date(x))', [expect.stringMatching(/^16 toDate can call this .* more in new Date\(x\)$/)]],
    ['options?.in ? +toDate(d) : 1', [field]],
    ['context ? +toDate(d) : 1', []],
  ];
  const pass = `/** @ensures true */ function pass<R extends Date>(d: Date, context?: Context<R>): R | Date { return toDate(d, context); }
`;
  for (const [value, problems] of cases) {
    const use = `/** @ensures true */
export const use = (d: Date, options?: Options, context?: Context<Date>): number =>
  ${value};
`;
    expect((await check(generic + pass + use)).problems, value).toEqual(problems);
  }
  // The contract would need a value of it.
  const mention = generic.replace('@ensures result === d', '@ensures options === undefined');
  expect((await check(mention)).problems).toEqual([expect.stringMatching(/^4 Cannot trust same: /)]);
});

test('a trusted function takes any argument for a parameter that its contract does not name', async () => {
  const from = `/** @trusted
 * @ensures true */
export function from<D extends Date, R extends Date = D>(date: DateArg<D> | Context<R> | undefined, x: DateArg<Date> & {}): R {
  return (typeof date === 'function' ? date(x) : new Date(x)) as R;
}
/** @ensures true */
export function now<R extends Date>(date: DateArg<Date> | Context<R> | undefined): Date { return from(date, 5); }
interface Box { n: number; list: number[]; cb(): void }
/** @trusted
 * @ensures typeof result === 'number' */
export function size(box: Box, other: unknown): number { return box.list.length; }
`;
  const cases: [string, string, string[]][] = [
    ['true', 'return +from(options?.in || d, 0);', []],
    ['true', 'return +from(options?.in ?? d, d);', []],
    ['true', 'return +from(options ? options.in : undefined, 0);', []],
    ['true', 'return +now(options?.in || d);', []],
    ['true', 'return +now(context) + +now(3) + +now("x");', []],
    ['true', 'return +same(d, { in: options?.in });', []],
    ['true', 'return size(box, box) + size(box, d) + size(box, x > 1);', []],
    // Nothing is known of the result.
    ['result === 0', 'return +from(options?.in || d, 0);', ['Postcondition failed']],
    ['result === 0', 'return size(box, 0);', ['Postcondition failed']],
    // What the caller knows of its parameters stays, because a trusted function changes no argument.
    ['Object.is(result, +d)', 'const a = +d; const n = size(box, d); return n > 0 ? +d : a;', []],
    ['Object.is(result, +d)', 'const a = +d; const n = size(box, d); return n > 0 ? n : a;', ['Postcondition failed']],
    // An argument is still checked.
    ['true', 'return size(box, 1 / next(-1));', ['Precondition failed calling next']],
  ];
  for (const [ensures, body, problems] of cases) {
    const use = `/** @ensures ${ensures} */
export function use(d: Date, x: number, box: Box, options?: Options, context?: Context<Date>): number { ${body} }
`;
    const found = (await check(generic + from + next + use)).problems;
    expect(
      found.map((p) => p.replace(/^\d+ /, '')),
      body,
    ).toEqual(problems);
  }
  // A function or an object of the caller itself could be changed later, or could change something.
  const date = /^The Date own that this function makes can be used only through its methods/;
  const closure = /^(from|size) can call this function .* It does more in n = 1$/;
  const refused: [string, RegExp][] = [
    ['const own = new Date(x); const r = from(own, 0); own.setTime(3); return +r;', date],
    ['const own = new Date(x); return size(box, { a: own });', date],
    ['const own = [1]; const n = size(box, own); own.push(2); return n;', /^Arrays support only/],
    [
      'const own = new Map<string, number>(); const n = size(box, own); own.set("a", 2); return n;',
      /It cannot be aliased$/,
    ],
    ['let n = 0; const r = from(() => { n = 1; return d; }, 0); return n + +r;', closure],
    ['let n = 0; const r = size(box, () => { n = 1; }); return n + r;', closure],
    ['return size(box, next);', /^size can call next with any arguments/],
  ];
  for (const [body, problem] of refused) {
    const use = `/** @ensures true */
export function use(d: Date, x: number, box: Box): number { ${body} }
`;
    const { verified, problems } = await check(generic + from + next + use);
    expect(verified, body).not.toContain('use');
    expect(
      problems.map((p) => p.replace(/^\d+ /, '')),
      body,
    ).toEqual([expect.stringMatching(problem)]);
  }
  // The contract names it.
  const named = `/** @trusted
 * @ensures o.a === result */
export function f(o: { a: number }): number { return o.a; }
`;
  expect((await check(named)).problems).toEqual([
    '3 Cannot trust f: it can change the field o.a. Only readonly fields are supported',
  ]);
  // A type such as uint8 is proved at the call, because TypeScript accepts any number for it.
  const small = `import type { uint8 } from '@verifyscript/core';
/** @trusted
 * @ensures result >= 0 && result <= 255 */
export function f(o: { readonly a: uint8 }): number { return o.a; }
/** @ensures true */
export function g(): number { return f({ a: 300 }); }
`;
  expect((await check(small)).verified).toEqual([]);
  expect((await check(small.replace('300', '30'))).verified).toEqual(['g']);
});

test('a value of any type can be passed on to a trusted function in JavaScript', async () => {
  const js = (result: string) => `/** @trusted
 * @param {unknown} object
 * @param {Object} other
 * @param {Function} equal
 * @returns {boolean}
 * @ensures typeof result === 'boolean' */
export function deep(object, other, equal) { return equal(object, other); }
/** @param {unknown} value
 * @param {any} other
 * @param {Function} equal
 * @returns {boolean}
 * @ensures ${result} */
export function isEqual(value, other, equal) {
  if (value === other) return true;
  return deep(value, other, equal);
}
`;
  for (const isolated of [false, true]) {
    expect(await check({ 'a.js': js("typeof result === 'boolean'") }, { isolated })).toMatchObject({
      verified: ['isEqual'],
      problems: [],
    });
    expect((await check({ 'a.js': js('result === (value === other)') }, { isolated })).problems).toEqual([
      expect.stringMatching(/Postcondition failed$/),
    ]);
  }
});

test('an object that the caller changes is not part of an argument for a trusted function', async () => {
  const source = (argument: string, write: string) => `interface P { n: number; k: { n: number } }
/** @trusted
 * @ensures true */
export function pick(x: unknown): { readonly n: number } { return x as P; }
/** @ensures result === 4 */
export function use(p: P, q: P, v: number): number {
  ${write}
  ${write && 'const same = p;'}
  const r = pick(${argument});
  const before = r.n;
  ${write}
  return r.n === before || before !== before ? 4 : 0;
}
`;
  const holding = [
    '{ in: p }',
    '{ p }',
    '{ in: { in: p } }',
    '{ in: same }',
    '{ in: p.k }',
    'p ?? q',
    'p || q',
    'v > 0 ? p : q',
    '{ in: v > 0 ? p : q }',
    'p as unknown',
    'p satisfies P',
    '{ ...p }',
  ];
  for (const argument of holding) {
    const { verified, problems } = await check(source(argument, 'p.n = v;'));
    expect(verified, argument).toEqual([]);
    expect(problems, argument).toEqual([
      expect.stringMatching(
        /^9 .* is an object that this function or its callers can change, so it can be passed only/,
      ),
    ]);
  }
  // A value of a field is no object, and a function that writes nothing can pass the object on.
  for (const argument of ['{ in: p.n }', '{ in: p.k.n, v }', 'v > 0 ? p.n : v'])
    expect(await check(source(argument, 'p.n = v;')), argument).toMatchObject({ verified: ['use'], problems: [] });
  for (const argument of ['{ in: p }', '{ p }', 'p || q', 'p as unknown'])
    expect(await check(source(argument, '')), argument).toMatchObject({ verified: ['use'], problems: [] });
});

test('a field of a value that can be undefined is read with ?. in an argument that nothing reads', async () => {
  const types = `type F = (x: number) => number;
interface O { readonly in?: F; readonly a: { readonly in?: F } }
export function pass(f?: F): number { return 5; }
/** @ensures result === 5 */
`;
  const js = `/** @param {((x: number) => number)=} f
 * @returns {number}
 * @ensures result === 5 */
export function pass(f) { return 5; }
/** @param {any} v
 * @returns {number}
 * @ensures result === 5 */
`;
  for (const argument of ['v.in', 'v.a.in', 'v.in ?? undefined', 'v?.a.in']) {
    expect((await check(`${types}export function use(v: any): number { return pass(${argument}); }`)).verified).toEqual(
      ['pass'],
    );
    for (const isolated of [false, true])
      expect(
        (await check({ 'a.js': `${js}export function use(v) { return pass(${argument}); }` }, { isolated })).verified,
        argument,
      ).toEqual(['pass']);
  }
  for (const [param, argument] of [
    ['v: any', 'v?.in'],
    ['v: any', 'v'],
    ['v: O', 'v.in'],
    ['v: O', 'v.a.in'],
    ['v?: O', 'v?.in'],
  ])
    expect(
      (await check(`${types}export function use(${param}): number { return pass(${argument}); }`)).verified,
      argument,
    ).toEqual(['pass', 'use']);
});

test('a getter that a type declares is not read in an argument that nothing reads', async () => {
  // Reading `in` can change `o`.
  const types = `type F = () => void;
interface Counter { readonly n: number; get in(): F | undefined; get size(): number }
interface Plain { readonly n: number; readonly in: F | undefined; readonly size: number }
type Own<T> = { [K in keyof T]: T[K] };
type Listed<T> = { [K in 'n' | 'in' | 'size']: T extends Record<K, infer V> ? V : never };
type Renamed = { [K in keyof Counter as K]: Counter[K] };
type Other = { [K in keyof Plain]: Counter[K] };
type Same = { [K in keyof Counter]: F | undefined } & { readonly n: number; readonly size: number };
export function pass(f?: F): number { return 5; }
/** @trusted
 * @ensures typeof result === 'number' */
export function any(x: unknown): number { return 1; }
/** @ensures result === 1 */
`;
  const use = (
    type: string,
    argument: string,
  ) => `${types}export function use(o: { readonly n: number }, k: { readonly c: ${type} }): number {
  const before = o.n;
  const read = ${argument};
  return Object.is(o.n, before) ? 1 : 2;
}
`;
  const of = (name: string) => [
    name,
    `Readonly<${name}>`,
    `Pick<${name}, 'n' | 'in' | 'size'>`,
    `Omit<${name}, 'z'>`,
    `Required<${name}>`,
    `Partial<${name}>`,
    `Own<${name}>`,
    `Readonly<Own<${name}>>`,
    `${name} & { readonly z: number }`,
    `${name} & Plain`,
    `Readonly<${name}> & Plain`,
  ];
  for (const argument of ['pass(k.c.in)', 'any(k.c.size)', 'any({ in: k.c.in })']) {
    for (const type of [...of('Counter'), 'Listed<Counter>', 'Renamed', 'Other', 'Same']) {
      expect((await check(use(type, argument))).verified, `${type} ${argument}`).toEqual(['pass']);
    }
    for (const type of of('Plain'))
      expect((await check(use(type, argument))).verified, `${type} ${argument}`).toEqual(['pass', 'use']);
  }
});

test('a key of an index signature is read with ?. in an argument that nothing reads', async () => {
  const code = (param: string, argument: string) => `type F = () => void;
interface O { readonly in?: F }
export function pass(f?: F): number { return 5; }
/** @ensures result === 5 */
export function use(v: ${param}): number { return pass(${argument}); }
`;
  const js = (param: string, argument: string) => `/** @param {(() => void)=} f
 * @returns {number}
 * @ensures result === 5 */
export function pass(f) { return 5; }
/** @param {${param}} v
 * @returns {number}
 * @ensures result === 5 */
export function use(v) { return pass(${argument}); }
`;
  const some = 'Record<string, { in?: () => void }>';
  for (const [param, argument] of [
    ['Record<string, O>', 'v.a.in'],
    ['{ readonly [key: string]: O }', 'v.a.in'],
    ['Readonly<Record<string, O>>', 'v.a.in'],
    ['Record<string, Record<string, F>>', 'v.a.in'],
    ['{ readonly m: Record<string, O> }', 'v.m.a.in'],
    ['Record<string, O> | undefined', 'v?.a.in'],
    ['Record<string, O> | { readonly a: O }', 'v.a.in'],
  ]) {
    expect((await check(code(param!, argument!))).verified, `${param} ${argument}`).toEqual(['pass']);
  }
  for (const [param, argument] of [
    ['Record<string, O>', 'v.a?.in'],
    ['Record<string, F>', 'v.a'],
    ['Record<string, O> | undefined', 'v?.a?.in'],
    ["Record<'a' | 'b', O>", 'v.a.in'],
    ["Readonly<Record<'a' | 'b', O>>", 'v.a.in'],
    ['{ readonly [key: string]: O; readonly a: O }', 'v.a.in'],
  ])
    expect((await check(code(param!, argument!))).verified, `${param} ${argument}`).toEqual(['pass', 'use']);
  for (const isolated of [false, true])
    for (const [argument, verified] of [
      ['v.a.in', ['pass']],
      ['v.a?.in', ['pass', 'use']],
    ] as const)
      expect((await check({ 'a.js': js(some, argument) }, { isolated })).verified, argument).toEqual(verified);
});

test('the order of two functions does not change whether a parameter is read', async () => {
  const head = (ensures: string) => `/** @decreases n
 * @requires n >= 0n
 * @ensures ${ensures} */
export function `;
  const files = (ensures: string) => {
    const reads =
      head(ensures) + 'a(n: bigint, d?: F): number { return n > 0n ? b(n - 1n, d) : d === undefined ? 1 : 2; }';
    const passes = head(ensures) + 'b(n: bigint, d?: F): number { return n > 0n ? a(n - 1n, d) : 1; }';
    const type = 'interface F { (): void; readonly k: number }';
    return [[type, reads, passes].join('\n'), [type, passes, reads].join('\n')];
  };
  for (const code of files('result === 1 || result === 2'))
    expect(await check(code)).toMatchObject({ verified: expect.arrayContaining(['a', 'b']), problems: [] });
  for (const code of files('result === 1'))
    expect(await check(code)).toMatchObject({
      verified: [],
      problems: [expect.stringMatching(/Postcondition failed$/)],
    });
});

test('a parameter that many functions pass on is judged once', async () => {
  const levels = 25;
  const chain = (last: string) =>
    Array.from({ length: levels }, (_, i) => {
      const next = `f${i + 1}(x, c)`;
      return `/** @ensures result === 1 */
export function f${i}(x: number, c?: () => void): number { return ${i + 1 < levels ? `x > 0 ? ${next} : ${next}` : last}; }`;
    }).join('\n');
  expect(await check(chain('1'))).toMatchObject({ verified: { length: levels }, problems: [] });
  // One function that reads it makes it a value in each.
  expect(await check(chain('c ? 1 : 1'))).toMatchObject({ verified: { length: levels }, problems: [] });
  expect((await check(chain('c ? 2 : 1'))).verified).toEqual([]);
});

test('a caller proves the requirements', async () => {
  const call = (n: number) => `/** @ensures result > 0 */\nexport function f(): number { return next(${n}); }\n`;
  expect(await check(next + call(0))).toEqual({ verified: ['f'], trusted: ['next'], problems: [] });
  expect(await check(next + call(-1))).toMatchObject({
    verified: [],
    problems: ['6 Precondition failed calling next'],
  });
});

test('two calls can give different results, and a contract cannot call the function', async () => {
  const same = '/** @ensures result === true */\nexport function same(): boolean { return next(1) === next(1); }\n';
  expect((await check(next + same)).problems).toEqual(['5 Postcondition failed']);
  const clause = '/** @ensures result === next(1) */\nexport function f(): number { return next(1); }\n';
  expect((await check(next + clause)).problems).toEqual(['5 Calls inside contracts are unsupported']);
});

test('a contract that no result satisfies proves nothing', async () => {
  const none = `/** @trusted
 * @ensures result > n
 * @ensures result < n */
export function none(n: number): number { return n; }
/** @ensures result === 7 */
export function f(): number { return none(1); }
`;
  expect(await check(none)).toEqual({
    verified: [],
    trusted: ['none'],
    problems: ['6 No result can satisfy the contract of none for this call'],
  });
});

test('works in JavaScript, in isolated mode and through imports', async () => {
  const js = (result: number) => `/** @trusted
 * @param {number} x
 * @returns {number}
 * @ensures result === 1 */
export const one = (x) => { switch (arguments_(x)) { default: return Number('1'); } };
/** @param {any} x */
function arguments_(x) { return x; }
/** @param {number} x
 * @returns {number}
 * @ensures result === ${result} */
export function f(x) { return one(x); }
`;
  for (const isolated of [false, true]) {
    expect(await check({ 'a.js': js(1) }, { isolated })).toMatchObject({ trusted: ['one'], problems: [] });
    expect((await check({ 'a.js': js(2) }, { isolated })).problems).toEqual(['10 Postcondition failed']);
  }
  const main = (result: number) => `import { next as n } from './b.js';
/** @ensures result > ${result} */
export function f(): number { return n(1); }
`;
  expect((await check({ 'a.ts': main(1), 'b.ts': next })).problems).toEqual([]);
  expect((await check({ 'a.ts': main(2), 'b.ts': next })).problems).toEqual(['2 Postcondition failed']);
});

test('the tag needs a contract, a result type and a function that supports it', async () => {
  const elsewhere =
    '@trusted is supported only in the last JSDoc comment before a top-level function or method with a body, or a const with an arrow function, in a TypeScript or JavaScript file';
  const cases: [string, string][] = [
    [
      '/** @trusted */\nexport function f(): number { return 1; }',
      '1 A function with @trusted needs a contract to trust. Add @requires or @ensures',
    ],
    [
      '/** @trusted\n * @ensures result === 1 */\nexport function f() { return 1; }',
      '1 A function with @trusted needs a declared result type, because its body is not read. Write it after the parameters',
    ],
    [
      '/** @trusted\n * @ensures result === 1\n * @decreases 1 */\nexport function f(): number { return 1; }',
      '3 The body of a function with @trusted is not checked, so @decreases has no effect here. Remove it',
    ],
    [
      '/** @trusted\n * @ensures result === 1 */\nexport function f(): number {\n  /** @assert true */\n  return 1;\n}',
      '4 The body of a function with @trusted is not checked, so @assert has no effect here. Remove it',
    ],
    [
      '/** Note @trusted\n * @ensures result === 1 */\nexport function f(): number { return 1; }',
      '1 Write @trusted at the start of a line of the comment',
    ],
    [
      '/** @truste\n * @ensures result === 1 */\nexport function f(): number { return 1; }',
      '1 Unknown contract tag @truste. Did you mean @trusted?',
    ],
    [
      '// @trusted\n/** @ensures result === 1 */\nexport function f(): number { return 1; }',
      '1 Contract tag @trusted is ignored in an ordinary comment. Use a JSDoc comment that starts with /**',
    ],
    [
      'export class C {\n  /** @trusted\n   * @ensures result === 1 */\n  get m(): number { return 1; }\n}',
      '2 ' + elsewhere,
    ],
    ['/** @trusted */\n/** @ensures result === 1 */\nexport function f(): number { return 1; }', '1 ' + elsewhere],
    ['/** @ensures result === 1 */\nexport const f = /** x @trusted */ (): number => 1;', '2 ' + elsewhere],
    ['/** @trusted */\nexport declare function f(): number;', '1 ' + elsewhere],
  ];
  for (const [code, problem] of cases) expect((await check(code)).problems).toContain(problem);
  const native = '/** @trusted */\nfunction one(): number\n  ensures result === 1;\n{ return 1; }\n';
  expect((await check({ 'a.vts': native })).problems).toEqual([
    '1 @trusted is unsupported in .vts files. Move the function to a .ts or .js file',
  ]);
});

test('the declared types follow the rules for the function of a package', async () => {
  const cases: [string, string][] = [
    ['(xs: number[]): number', 'it can change the array xs. Only readonly array parameters are supported'],
    ['(set: Set<string>): number', 'it can change the Set set. Declare it as ReadonlySet'],
    [
      '<D extends Date | null>(x: D): number',
      'only unconstrained type parameters and constraints such as D extends Date are supported',
    ],
    ['(x: unknown): x is string', 'type predicates are unsupported. Return a boolean instead'],
    [
      '(): number[]',
      'Expected bigint, number, boolean or string, found an array. Declare array results as readonly number[]',
    ],
  ];
  for (const [head, problem] of cases) {
    const code = `/** @trusted\n * @ensures true */\nexport function f${head} { return null as never; }\n`;
    expect(await check(code)).toEqual({ verified: [], problems: ['3 Cannot trust f: ' + problem] });
  }
  const clause = `import { requires } from '@verifyscript/core';
/** @trusted
 * @ensures result > 0 */
export function f(x: number): number { requires(x > 0); return 1; }
`;
  expect((await check(clause)).problems).toEqual([
    '4 Cannot trust f: its body is not read, so this clause has no effect. Write the contract as JSDoc tags',
  ]);
});

test('an array result cannot be a mutable array of the caller', async () => {
  const code = `/** @trusted
 * @ensures result.length === xs.length */
export function same(xs: readonly number[]): readonly number[] { return xs; }
/** @ensures result === 1 */
export function f(): number { const ys: number[] = [1]; const zs = same(ys); ys.push(2); return zs.length; }
`;
  expect((await check(code)).problems).toEqual([
    '5 A mutable local array cannot be passed to a function that returns an array. Pass a copy made with map',
  ]);
});

test('hidden type errors count in the signature and not in the body', async () => {
  const code = (outside: string, inside: string) => `/** @trusted
 * @ensures result === 1 */
export function one(${outside}
  x: number,
): number {${inside}
  return 1;
}
/** @ensures result === 1 */
export function f(): number { return one(1); }
`;
  expect(await check(code('', '\n  // @ts-expect-error\n  const y: string = 1;'))).toMatchObject({
    verified: ['f'],
    problems: [],
  });
  expect((await check(code('\n  // @ts-ignore', ''))).verified).toEqual([]);
  expect((await check('// @ts-nocheck\n' + code('', ''))).verified).toEqual([]);
  // An error that no comment hides is reported.
  expect((await check(code('', '\n  const y: string = 1;'))).problems).toEqual([
    "6 TS2322 Type 'number' is not assignable to type 'string'.",
  ]);
});

test('code that gives the function another value is reported', async () => {
  const one = '/** @trusted\n * @ensures result === 1 */\nfunction one(): number { return 1; }\n';
  const use = '/** @ensures result === 1 */\nexport function f(): number { return one(); }\n';
  // @ts-ignore hides the error that TypeScript reports for the assignment.
  const code = one + use + 'export const Part = () => {\n  // @ts-ignore\n  one = () => 2;\n  return <b />;\n};\n';
  expect((await check({ 'a.tsx': code })).verified).toEqual([]);
  expect((await check(one + use)).verified).toEqual(['f']);
});

test('the body of a function that is not trusted after all can change a built-in object', async () => {
  const code = (type: string) => `/** @trusted
 * @ensures true */
export function patch(x: ${type}): number { eval(''); Math.abs = () => 5; return 1; }
/** @ensures result === 1 */
export function f(): number { return Math.abs(-1); }
export class Part { x = 1; }
`;
  expect(await check(code('number'))).toMatchObject({ verified: ['f'], trusted: ['patch'], problems: [] });
  // An array that it can change is an error.
  expect(await check(code('number[]'))).toMatchObject({ verified: [] });
});

test('isolated mode refuses a trusted body that can change a built-in object', async () => {
  const code = (body: string, tags = '', params = '') => `/** @trusted${tags}
 * @returns {number}
 * @ensures result === 1 */
export function one(${params}) { ${body} return 1; }
/** @returns {number}
 * @ensures result === 1 */
export function f() { return Math.abs(-1); }
export class C {
  /** @returns {number}
   * @ensures result === 1 */
  m() { return Math.abs(-1); }
}
one();
`;
  const cases: [string, string, Options][] = [
    ['', '', {}],
    ['', '', { approvedContracts: ['es'] }],
    ['\n * @param {number[]} x', 'x', {}],
    ['\n * @template T\n * @param {T} x', 'x', {}],
    ['\n * @param {Foo} x', 'x', {}],
    ['', 'x', {}],
  ];
  for (const [tags, params, options] of cases) {
    const run = async (body: string, file = 'a.js') =>
      check({ [file]: code(body, tags, params) }, { ...options, isolated: true });
    for (const body of ['Math.abs = () => 5;', "eval('Math.abs = () => 5');"])
      expect(await run(body), tags + body).toMatchObject({ verified: [], problems: [expect.stringMatching(/^\d+ /)] });
    expect((await run('Math.abs(5);')).verified, tags).toEqual(['f', 'C.m']);
  }
  // A method can also use the file.
  const importing = {
    'a.js': `import { D } from './b.js';
/** @param {D} d
 * @returns {number}
 * @ensures result === 1 */
export function use(d) { return d.m(); }
`,
    'b.js': code('Math.abs = () => 5;').replace('class C', 'class D'),
  };
  expect((await check(importing, { isolated: true })).verified).toEqual([]);
});

test('a method uses a trusted contract without running the body', async () => {
  const code = `/** @trusted
 * @returns {number}
 * @ensures result === 1 */
function one() { return Number('1'); }
export class C {
  /** @returns {number}
   * @ensures result === 1 */
  m() { return one(); }
}
`;
  for (const isolated of [false, true]) {
    const report = await verifyWithAssumptions(project({ 'a.js': code }), { isolated });
    expect(report).toMatchObject({ verified: ['C.m'], trusted: ['one'], diagnostics: [] });
    expect(report.assumptions[0]?.trusted).toMatchObject([{ name: 'one', line: 4 }]);
  }
});

test('approved contracts name the file', async () => {
  const [file] = project({
    'a.ts': next + '/** @ensures result > 1 */\nexport function f(): number { return next(1); }\n',
  });
  expect(await verify([file!], { approvedContracts: [file!] })).toMatchObject({ verified: ['f'], diagnostics: [] });
  const { verified, trusted, diagnostics } = await verify([file!], { approvedContracts: ['es'] });
  expect({ verified, trusted }).toEqual({ verified: [], trusted: undefined });
  expect(diagnostics[0]!.message).toMatch(/^Cannot trust next: the contracts of .*a\.ts are not approved$/);
});

test('each proof lists the trusted functions that it can depend on', async () => {
  const code = `${next}/** @ensures result > 1 */
export function f(): number { return next(1); }
/** @ensures result > 1 */
export function g(): number { return f(); }
/** @ensures result === 1 */
export function h(): number { return 1; }
`;
  const { assumptions } = await verifyWithAssumptions(project({ 'a.ts': code }));
  const listed = assumptions.map(({ name, trusted }) => [name, trusted.map((t) => `${t.name} ${t.line}:${t.column}`)]);
  expect(listed).toEqual([
    ['f', ['next 4:1']],
    ['g', ['next 4:1']],
    ['h', []],
  ]);
  expect(assumptions[0]!.trusted[0]).toMatchObject({
    declaration: expect.stringContaining('@requires n >= 0 && n < 100'),
  });
  expect(assumptions[0]!.trusted[0]).not.toHaveProperty('package');
});

test('the report counts trusted functions apart from verified ones', () => {
  const print = (trusted?: string[]) => {
    using log = vi.spyOn(console, 'log').mockImplementation(() => {});
    printReport({ verified: ['f'], ...(trusted && { trusted }), diagnostics: [] });
    return log.mock.calls.map(([line]) => line);
  };
  expect(print(['toDate'])).toEqual([
    '✓ f',
    '? toDate is trusted, not checked',
    '1 verified, 1 trusted, 0 diagnostics',
  ]);
  expect(print()).toEqual(['✓ f', '1 verified, 0 diagnostics']);
});

test('checked exports test the contract of a trusted function at run time', async () => {
  const code = `/** @trusted
 * @requires x > 0
 * @ensures result > x */
export function up(x: number): number { return x > 5 ? x + 1 : x; }
`;
  const { diagnostics, outputs } = await compile(project({ 'a.ts': code }), { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { up } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(up(10)).toBe(11);
  expect(() => up(0)).toThrow('up precondition failed');
  expect(() => up(1)).toThrow('up postcondition failed');
});

test('a call passes a function by its name only if the function changes nothing', async () => {
  const run = `/** @trusted
 * @ensures typeof result === 'number' */
export function run(x: unknown, cb: Function, extra?: unknown): number { cb(x, extra); return 1; }
interface B { n: number }
let n = 0;
`;
  const pure = 'function g(x: number): number { return x; }';
  const refused = /^run can call g with any arguments/;
  const cases: [string, string, RegExp?][] = [
    [pure, 'run(x, g)'],
    [pure, 'run(x, g, { cb: g })'],
    ['const g = (x: unknown): boolean => typeof x == "number" || x == null || Object.is(x, 1);', 'run(x, g)'],
    ['function g(x: number): number { const y = x; if (!y) { return 1; } else return g(y) ?? 2; }', 'run(x, g)'],
    // The two pass each other, which is no recursion that needs a measure.
    ["/** @ensures typeof result === 'number' */ function g(x: number): number { return run(x, f); }", 'run(x, g)'],
    // Only the contract of the trusted function counts.
    ['/** @ensures result === 1 */ function g(x: number): number { return x; }', 'run(x, g)'],
    ['', 'run(x, f)'],
    // The trusted function can pass values that the types rule out, so code that they rule out can run.
    ['function g(x: number, b: any): number { return x ?? (b.n = 1); }', 'run(x, g, b)', refused],
    [
      'function h(x: never): number { n = 1; return x; } function g(x: number): number { return typeof x === "number" ? x : h(x); }',
      'run(x, g)',
      refused,
    ],
    [
      "function g(x: number): number { if (typeof x === 'number') return x; x satisfies never; n = 1; return 0; }",
      'run(x, g)',
      refused,
    ],
    // Each of these runs code of an object.
    ['function g(v: unknown): string { return String(v); }', 'run(x, g)', refused],
    ['function g(x: number): number { return x + 1; }', 'run(x, g)', refused],
    ['function g(x: number): boolean { return x < 1; }', 'run(x, g)', refused],
    ['function g(x: string): number { return x.length; }', 'run(x, g)', refused],
    ['async function g(x: number): Promise<number> { return x; }', 'run(x, g)', refused],
    [
      "import { requires } from '@verifyscript/core'; function g(x: number): number { requires(x > 1); return 1; }",
      'run(x, g)',
      refused,
    ],
    [
      "function g(x: number): number { if (typeof x === 'number') return x; x satisfies never; using y = x; return 0; }",
      'run(x, g)',
      /./,
    ],
    [
      "import { requires as __verifyscript_js_requires } from '@verifyscript/core'; function g(x: number): number { __verifyscript_js_requires(x > 1); return 1; }",
      'run(x, g)',
      /./,
    ],
    [
      "import { requires as __verifyscript_requires } from '@verifyscript/core'; function g(x: number): number { __verifyscript_requires(x > 1); return 1; }",
      'run(x, g)',
      refused,
    ],
    // The contract of a trusted function says nothing about arguments that it does not allow.
    ['/** @trusted\n * @ensures true */ function g(x: number): string { return String(x); }', 'run(x, g)', refused],
    [
      "/** @trusted\n * @requires typeof v !== 'object'\n * @ensures true */ function h(v: unknown): string { return String(v); } function g(x: unknown): string { return h(x); }",
      'run(x, g)',
      refused,
    ],
    [
      'function g(v: string): string;\n/** @trusted\n * @ensures true */\nfunction g(v: any): string { return v.trim(); }',
      'run(x, g)',
      refused,
    ],
    ['/** @trusted\n * @ensures true */\nfunction g(): string { return String(arguments[0]); }', 'run(x, g)', refused],
    ['/** @trusted\n * @ensures true */ function g(v: unknown): number { return 1; }', 'run(x, g)'],
    // These change something, also through a function that they call or pass.
    ['function g(x: number): number { n = x; return n; }', 'run(x, g)', refused],
    [
      'function h(x: number): number { n = x; return n; } function g(x: number): number { return h(x); }',
      'run(x, g)',
      refused,
    ],
    [
      'function h(x: number): number { n = x; return n; } function g(x: number): number { return run(x, h); }',
      'run(x, g)',
      refused,
    ],
    ['function g(b: B): void { b.n = 1; }', 'run(x, g, b)', refused],
    ['function g(d: Date): void { d.setTime(0); }', 'run(x, g)', refused],
    ['function g(x: number, y: number = (n = 1)): number { return x; }', 'run(x, g)', /./],
    ['class K { static g(): void { n = 1; } }', 'run(x, K.g)', /./],
    ['', 'run(x, Array.isArray)', /^cb of run can be a function, and this one could change/],
    ['let g = (x: number): number => x;', 'run(x, g)'],
    [
      'let g = (x: number): number => x; function set(): void { g = (y) => (n = y); }',
      'run(x, g)',
      /let g is assigned again/,
    ],
  ];
  for (const [code, call, problem] of cases) {
    const f = `
/** @ensures typeof result === 'number' */
export function f(x: number, b: B): number { return ${call}; }
`;
    const { verified, problems } = await check(run + code + f);
    expect(verified.includes('f'), code + call).toBe(!problem);
    if (problem)
      expect(
        problems.map((p) => p.replace(/^\d+ /, '')),
        code,
      ).toContainEqual(expect.stringMatching(problem));
  }
});

test('a call passes a function literal only if it changes nothing and reads only what nothing changes', async () => {
  const run = `/** @trusted
 * @ensures result === 1 */
export function run(cb: any, x?: any): number {
  for (const args of [[x], [], [{ valueOf: () => 2 }, [3]]]) try { (typeof cb === 'function' ? cb : cb?.f)?.(...args); } catch {}
  return 1;
}
interface B { n: number }
const LIMIT = 5;
let m = 0;
function same(a: unknown, b: unknown): boolean { return Object.is(a, b); }
function keep(v: number): number { return v; }
function count(): number { m += 1; return m; }
`;
  const passes = [
    'return run((v: unknown) => v);',
    'return run(function (v: unknown) { if (v === x) return LIMIT; const w = v ?? x; return w; });',
    'const y = x + 1; return run((v: unknown, w = y) => same(v, w) && u, u);',
    'return run({ f: ((v: unknown) => typeof v === "string") });',
    'return run(flag ? (v: unknown) => v : () => null);',
    'return run(() => s ?? x, () => flag);',
    'let r = 1; for (const e of xs) { r = run(() => e); } return r;',
    'const f = (y: number): number => { const r = run(() => y); return r; }; return f(x);',
    'return run(() => -1, () => -x);',
    'return run(() => keep(x), (v: any) => (v as unknown) ?? same(v, x));',
    // Another variable with the name of the parameter can change.
    'const r = run(() => x); if (flag) { let x = 1; x = 2; return x - r; } return r;',
  ];
  const params = 'x: number, u: unknown, s: string | null, flag: boolean, xs: readonly number[]';
  const good = passes
    .map((body, i) => `/** @ensures result === 1 */\nexport function f${i}(${params}): number { ${body} }\n`)
    .join('');
  const [file] = project({ 'pass.ts': run + good });
  const { verified, diagnostics } = await verify([file!]);
  expect(diagnostics.map((d) => d.message).filter((text) => !text.startsWith('m is a module variable'))).toEqual([]);
  expect(verified).toEqual(expect.arrayContaining(passes.map((_, i) => `f${i}`)));
  const passing = await import(file!);
  for (const i of passes.keys()) expect(passing[`f${i}`](3, {}, null, true, [1, 2]), passes[i]).toBe(1);

  const does = (text: string) => ` It does more in ${text}`;
  const reads = (name: string) => `so it can read ${name} only if that is a constant, a const or a parameter`;
  // The first nine write, so the claim `result === 0` is false in Node.js.
  const refused: [string, string][] = [
    ['let n = 0; const r = run(() => { n = 1; }); return n;', does('n = 1')],
    ['let n = 0; const r = run(function () { n++; }); return n;', does('n++')],
    ['let n = 0; const r = run({ f: () => { n = 1; } }); return n;', does('n = 1')],
    ['let n = 0; const r = run(flag ? () => { n = 1; } : null); return n;', does('n = 1')],
    ['let n = 0; const r = run((v: unknown, w = (n = 1)) => w); return n;', does('n = 1')],
    ['let n = 0; const r = run(() => run(() => { n = 1; })); return n;', does('() => { n = 1; }')],
    [
      'const ys: number[] = []; let i = -1; const r = run(() => { ys[++i] = 1; }); return ys.length;',
      does('ys[++i] = 1'),
    ],
    ['const ys: number[] = []; const r = run(() => ys.push(1)); return ys.length;', does('ys.push(1)')],
    ['const a = b.n; const r = run(() => { b.n = a + 1; }); return a === b.n ? 0 : 1;', does('b.n = a + 1')],
    ['const r = run(() => count()); return 0;', does('m += 1')],
    ['const r = run(async () => 1); return 0;', 'can call this function with any arguments at any time'],
    // These run code of a value.
    ['const r = run((v: any) => v + 1); return 0;', does('v + 1')],
    ['const r = run((v: any) => `${v}`); return 0;', does('`${v}`')],
    ['const r = run((v: any) => v.length); return 0;', does('v.length')],
    ['const r = run(({ a }: any) => a); return 0;', does('{ a }')],
    ['const r = run((...v: any[]) => 1); return 0;', does('...v: any[]')],
    ['const r = run((v: any) => { while (v) {} }); return 0;', does('while (v) {}')],
    ['const r = run((v: any) => f17(v, b, true)); return 0;', does('(v: any) => f17(v, b, true)')],
    // The literal can run later, so it sees another value, and what it returns can change.
    ['let n = 0; const r = run(() => n); n = 1; return 0;', reads('n')],
    ['const r = run(() => x); x = 1; return 0;', reads('x')],
    ['for (let i = 0; i < 2; i++) { const r = run(() => i); } return 0;', reads('i')],
    ['const ys = [0]; const r = run(() => ys); return ys[0]!;', 'Arrays support only .length and indexed reads'],
    ['const r = run(() => b); return 0;', 'Pass a record directly to a verified function'],
    ['const d = new Date(0); const r = run(() => d); return d.getTime();', 'The Date d that this function makes'],
    ['const r = run(() => later); const later = 1; return 0;', "Unknown or unsupported variable 'later'"],
    ['const r = run((v: number) => {\n/** @assert v > 9 */\nreturn v; }); return 0;', 'Nothing checks a comment in'],
  ];
  const bad = refused.map(
    ([body], i) =>
      `/** @ensures result === 0 */\nexport function f${i}(x: number, b: B, flag: boolean): number { ${body} }\n`,
  );
  const [wrong] = project({ 'wrong.ts': run + bad.join('') });
  const found = await verify([wrong!]);
  expect(found.verified).toEqual(['same', 'keep', 'count']);
  const problems = found.diagnostics.map((d) => d.message).join('\n');
  for (const [body, problem] of refused) expect(problems, body).toContain(problem);
  const writes = await import(wrong!);
  for (let i = 0; i < 9; i++) expect(writes[`f${i}`](3, { n: 1 }, true), refused[i]![0]).not.toBe(0);

  // Nothing is known of the literal, so its result says nothing about that of the trusted function.
  expect(
    (await check(run + '/** @ensures result === 2 */\nexport const f = (): number => run(() => 2);')).problems,
  ).toContainEqual(expect.stringMatching(/Postcondition failed$/));
  // The contract cannot name the literal.
  const other = (contract: string, body: string) => `/** @trusted
 * @ensures ${contract} */
export function run(cb: () => unknown): number { ${body} return 1; }
/** @ensures result === 1 */
export function f(v: unknown): number { return run(() => v); }
`;
  expect((await check(other('result === 1', 'cb();'))).verified).toEqual(['f']);
  expect((await check(other('cb === cb && result === 1', ''))).verified).toEqual([]);
});

test('a function literal has no code that needs a proof', async () => {
  const code = `import type { int, uint8 } from '@verifyscript/core';
/** @trusted
 * @ensures typeof result === 'number' */
export function run(cb: any, x?: any): number { cb('a'); return 1; }
/** @requires k > 0
 * @ensures result > 0 */
export function pos(k: number): number { return k; }
export function byte(k: uint8): number { return k; }
export function whole(k: int): number { return k; }
export function one(k: 1 | 2): number { return k; }
export function id(k: number): number { return k; }
/** @ensures result === 5 */
export function wrong(k: number): number { return k; }
export function isNum(x: unknown): x is number { return typeof x === 'number'; }
export function asserts(x: unknown): asserts x is number {}
/** @trusted
 * @ensures true */
export function trustNum(k: number): number { return k; }
export function forever(k: number): number { return forever(k); }
`;
  const needs = (name: string) => `Nothing proves what a call of ${name} needs in a function that this call passes`;
  const refused: [string, string][] = [
    ['run(() => pos(n))', needs('pos')],
    ['run((x = pos(0)) => x)', needs('pos')],
    ['run(() => byte(n))', needs('byte')],
    ['run(() => whole(n))', needs('whole')],
    ['run(() => one(1))', needs('one')],
    ['run((x: any) => id(x))', needs('id')],
    ['run(() => wrong(n))', 'Unverified callee wrong'],
    ['run(() => forever(n))', 'Unverified callee forever'],
    ['run((x: unknown) => x as number)', 'Nothing proves the cast x as number in'],
    ['run((x: unknown) => <number>x)', 'Nothing proves the cast <number>x in'],
    ['run(() => u!)', 'Nothing proves the cast u! in'],
    // A type in the literal proves nothing.
    ['run(() => { const y: number = w; return id(y); })', needs('id')],
    ['run((x: unknown, y: number = w) => id(y))', needs('id')],
    ['run((x: any) => { const y: number | undefined = x; return id(y ?? 0); })', needs('id')],
    ['run((x: number) => id(x))', needs('id')],
    ['run((x: unknown) => isNum(x) ? id(x) : 0)', needs('id')],
    ['run((x: unknown) => { asserts(x); return id(x); })', needs('id')],
    ['run(() => id(id(n)))', needs('id')],
    ['run((x: any) => id(x ? n : 1))', needs('id')],
    ['run(() => isNum(s) ? id(s) : 0)', needs('id')],
    ['run(() => isNum(w) ? id(w) : 0)', 'w can be something other than number'],
    ['run(() => isNum(u) ? id(u) : 0)', 'u can be undefined'],
    ['run(() => trustNum(n))', needs('trustNum') + '. There, call a trusted function only if'],
    ['run((x: number) => -x)', 'It does more in -x'],
    ['run(() => m)', 'because it comes from a destructured parameter. Store it in a const before the call'],
    ['run(n > 1 ? () => 1 : () => n)', 'n > 1 is unsupported in an argument that has a function in it. Store it in'],
  ];
  const functions = refused.map(
    ([call], i) =>
      `/** @ensures typeof result === 'number' */\nexport function f${i}(n: number, { m }: { m: number }, w: any, s: string, u?: number): number { return ${call}; }\n`,
  );
  const { verified, problems } = await check(code + functions.join(''));
  expect(verified.filter((name) => /^f\d/.test(name))).toEqual([]);
  for (const [call, problem] of refused) expect(problems.join('\n'), call).toContain(problem);
  const use = `/** @ensures typeof result === 'number' */
export function f({ m }: { m: number }, n: number): number { const k = m; const c = n > 1; return run(c ? () => id(k) : () => -k); }
`;
  expect((await check(code + use)).verified).toContain('f');
  const calls = `/** @trusted
 * @ensures result === true */
function run(cb: unknown): boolean { return true; }
export function id(k: number): number { return k; }
/** @ensures result === true */
export function f(n: number): boolean { return run((x: any) => { const y: number = x; return id(n) || id(-1) || y; }); }
`;
  for (const numericMode of ['mixed', 'safe-integer'] as const)
    expect((await check(calls, { numericMode })).verified, numericMode).toEqual(['id', 'f']);
  const js = `/** @trusted
 * @param {any} cb
 * @returns {number}
 * @ensures typeof result === 'number' */
function run(cb) { return cb('a') === 1 ? 1 : 2; }
/** @returns {number}
 * @ensures typeof result === 'number' */
export function f() { return run((/** @type {any} */ x) => CAST); }
/** @param {number} k */
export function num(k) { return k; }
`;
  for (const [cast, holds] of [
    ['/** @type {number} */ (x)', false],
    ['/** @type {unknown} */ (x)', true],
    ['{ /** @type {number} */ const y = x; return num(y); }', false],
  ] as const) {
    const { verified: found } = await check({ 'a.js': js.replace('CAST', cast) });
    expect(found.includes('f'), cast).toBe(holds);
  }
});

test('a trusted function can change a new object that a function parameter returns', async () => {
  const code = `/** @trusted
 * @ensures typeof result === 'boolean' */
function startsWithOne(xs: readonly number[], copy: (xs: readonly number[]) => number[]): boolean { return copy(xs).sort()[0] === 1; }
/** @ensures typeof result === 'boolean' */
export function use(xs: readonly number[], copy: (xs: readonly number[]) => number[]): boolean { return startsWithOne(xs, copy); }
`;
  expect(await check(code)).toMatchObject({ verified: ['use'], problems: [] });
});

test('the names of inserted calls are reserved in a file without a contract', async () => {
  const g = `export function g(v: number): number {
  if (typeof v === 'number') return v;
  v satisfies never;
  const __verifyscript_js_v: any = v;
  __verifyscript_js_v();
  return 0;
}
`;
  const { verified, problems } = await check(g);
  expect(verified).toEqual([]);
  expect(problems.join()).toContain('Reserved JSDoc helper identifier');
});

test('a trusted function is passed only if its callers see its own parameters', async () => {
  const js = (g: string) => `/** @trusted
 * @param {Function} cb
 * @returns {number}
 * @ensures result === 1 */
function run(cb) { cb({}); return 1; }
${g}
/** @returns {number}
 * @ensures result === 1 */
export function f() { return run(g); }
`;
  const g = `/** @trusted
 * @param {any} v
 * @returns {string}
 * @ensures typeof result === 'string' */
const g = (v) => 'a';`;
  const overload = `/**
 * @overload
 * @param {string} v
 * @returns {string}
 */
`;
  const escaped = `/** @trusted
 * @returns {string}
 * @ensures typeof result === 'string' */
function g() { return String(argument\\u0073[0]); }`;
  const file = join(root, 'signature.js');
  const verified = async (code: string) => {
    writeFileSync(file, js(code));
    return (await verify([file])).verified.includes('f');
  };
  expect(await verified(g)).toBe(true);
  expect(await verified(overload + g)).toBe(false);
  expect(await verified(escaped)).toBe(false);
});

test('an isolated check passes no function that reaches a trusted one', async () => {
  const code = (g: string) => `/** @trusted
 * @param {any} cb
 * @returns {number}
 * @ensures result === 1 */
function run(cb) { cb({}); return 1; }
${g}
/** @returns {number}
 * @ensures result === 1 */
export function f() { return run(g); }
`;
  const trusted = `/** @trusted
 * @returns {string}
 * @ensures typeof result === 'string' */
function g() { return String(arguments[0]); }`;
  const pure = `/** @param {unknown} x
 * @returns {unknown}
 * @ensures true */
function g(x) { return x; }`;
  const file = join(root, 'isolated-pass.js');
  const run = async (g: string) => {
    writeFileSync(file, code(g));
    return (await verify([file], { isolated: true })).verified;
  };
  expect(await run(pure)).toContain('f');
  expect(await run(trusted)).not.toContain('f');
});

test('a function that is passed inside another function counts for the checked one', async () => {
  const code = (more: string) => `/** @trusted
 * @ensures result === 1 */
export function run(cb: Function): number { cb({}); return 1; }
function g(x: unknown): unknown { return x; }
${more}
/** @ensures result === 1 */
export function f(x: number): number {
  const inner = (y: number): number => { const r = run(g); return y > 1 ? r : 1; };
  return inner(x);
}
`;
  expect((await check(code(''))).verified).toContain('f');
  const changed = await check(code('let n = 0;\n// @ts-ignore\ng = () => { n = 1; };'));
  expect(changed.verified).not.toContain('f');
});

test('a trusted function cannot write to an argument', async () => {
  const cases: [string, string?][] = [
    ['(m: M): number { m.id = 9;', 'm.id'],
    ['(m: M): number { m.next!.n++;', 'm.next!.n'],
    ['(m: any): number { delete (m as M).next;', '(m as M).next'],
    ['(m: unknown): number { (m as number[])[0] = 1;', '(m as number[])[0]'],
    ['(m: M): number { const f = () => { m.id = 9; }; f();', 'm.id'],
    ['(m: M): number { (m satisfies M).id = 9;', '(m satisfies M).id'],
    ['(m: M): number { ({ a: m.id } = { a: 9 });', 'm.id'],
    ['(m: M): number { [, ...[m.id = 3]] = [1, 9];', 'm.id'],
    ['(m: M): number { for ({ ...m.next } of [{ n: 3 }]) {}', 'm.next'],
    ['(m?: M): number { m ??= { id: 1 }; m.id = 9;', 'm.id'],
    ['(m?: M): number { m = m || { id: 1 }; m.id = 9;', 'm.id'],
    ['(m?: M): number { var m: M | undefined = (m as M) ?? { id: 1 }; m!.id = 9;', 'm!.id'],
    ['(m: M): number { var m: M; m.id = 9;', 'm.id'],
    ['({ next }: M): number { next!.n = 9;', 'next!.n'],
    ['(m: unknown): number { (m as number[]).push(1);', '(m as number[])'],
    ['(m: unknown): number { if (Array.isArray(m)) m.sort();', 'm'],
    ['(m: unknown): number { (m as { xs?: number[] }).xs?.pop();', '(m as { xs?: number[] }).xs'],
    ['(m: unknown): number { (m as [number, number]).reverse();', '(m as [number, number])'],
    ['(m: unknown): number { (m as Set<number>).add(1);', '(m as Set<number>)'],
    ['(m: unknown): number { (m as M[]).at(0)!.id = 9;', '(m as M[]).at(0)!.id'],
    ['(m: M): number { m = { id: 1 }; m.id = 9;'],
    ['(m: unknown): number { (m as number[]).slice().sort();'],
    ['(m: unknown): number { [...(m as number[])].push(1);'],
    ['(m: unknown): number { (m as { push(n: number): void }).push;'],
    ['(m: M): number { (m as any) = { id: 1 }; m.id = 9;'],
    ['(m: M): number { ({ m } = { m: { id: 1 } }); m.id = 9;'],
    ['(m: M): number { var m: M = { id: 1 }; m.id = 9;'],
    ['(m: M): number { for (var m of [{ id: 1 } as M]) m.id = 9;'],
    ['(m: M): number { [m] = [{ id: 1 }]; m.id = 9;'],
    ['(m: M): number { const c = { ...m }; c.id = 9;'],
    ['(m: M): number { const f = (m: M) => { m.id = 1; }; f({ id: 2 });'],
  ];
  for (const [code, target] of cases) {
    const { verified, problems } = await check(`interface M { id: number; next?: { n: number } }
/** @trusted
 * @ensures result === 9 */
export function bump${code} return 9; }
/** @requires m.id === 1
 * @ensures result === 1 */
export function use(m: M): number { bump(m); return m.id; }
`);
    expect(verified, code).toEqual(target ? [] : ['use']);
    if (target)
      expect(problems.join(), code).toContain(
        `Cannot trust bump: it changes ${target}, and a trusted function cannot change an argument`,
      );
  }
});

test('a write is found whatever the contract says of the parameter', async () => {
  const cases: [string, string, string][] = [
    ['m: M', '(m as W).id = 9;', 'm.id'],
    ['xs: readonly number[]', '(xs as number[])[0] = 9;', 'xs[0]'],
    ['{ n }: { readonly n: M }', '(n as W).id = 9;', 'n.id'],
  ];
  for (const [param, write, read] of cases)
    for (const claim of ['', `result !== ${read} + 1 && `]) {
      const { verified, problems } = await check(`interface M { readonly id: number }
type W = { id: number };
/** @trusted
 * @ensures ${claim}result === 9 */
export function bump(${param}): number { ${write} return 9; }
/** @ensures result === 9 */
export function use(${param}): number { return bump(${param.startsWith('{') ? '{ n }' : param.split(':')[0]}); }
`);
      expect(verified, write + claim).toEqual([]);
      expect(problems.join(), write + claim).toContain('Cannot trust bump: it changes');
    }
});

test('a trusted function cannot write to an object of the module that a caller can have', async () => {
  const cases: [string, string, string?][] = [
    ['const all: Item[] = [];', 'all[0]!.id = 7;', 'all[0]!.id'],
    ['const all: Item[] = [];', 'all.push({ id: n });'],
    ['const all: Item[] = [];', 'all[0] = { id: n };'],
    ['export const all: Item[] = [];', 'all.push({ id: n });', 'all'],
    ['const all: Item[] = [];\nexport { all };', 'all[0] = { id: n };', 'all[0]'],
    ['const all: Item[] = [];\nexport const more = () => all;', 'all.pop();', 'all'],
    ['const all: Item[] = [];\nexport const more = { all };', 'all.pop();', 'all'],
    ['const all: Item[] = [];\nexport const more = all.sort();', 'all.pop();', 'all'],
    ['const all: Item[] = [];\nexport const more = () => all.length;', 'all.pop();'],
    ['const all: { items: Item[] } = { items: [] };', 'all.items.push({ id: n });', 'all.items'],
    ['const all: { items: Item[] } = { items: [] };', 'all.items = [];'],
    ['const last: Item = { id: 0 };', 'last.id = n;'],
    ['const last = { id: 0, own() { return this; } };', 'last.id = n;', 'last.id'],
    ['export const last: Item = { id: 0 };', 'last.id = n;', 'last.id'],
    ['let last: Item | undefined;', 'last!.id = n;', 'last!.id'],
    ['let last: Item | undefined;', 'last = { id: n };'],
    ['let calls = 0;', 'calls++;'],
    ['const cache = new Map<number, Item>();', 'cache.set(n, { id: n });'],
    ['const cache = new Map<number, Item>();', 'cache.get(n)!.id = 7;', 'cache.get(n)!.id'],
    ['export const cache = new Map<number, Item>();', 'cache.set(n, { id: n });', 'cache'],
    ['export const ids = new Set<number>();', 'ids.add(n);', 'ids'],
    ['const all: Item[] = [];', 'const all: Item[] = [{ id: 1 }]; all[0]!.id = 7;'],
    ['const all: Item[] = [];\nconst [first] = all;', 'first!.id = 7;', 'first!.id'],
    ['class Store { static last: Item = { id: 0 }; }', 'Store.last.id = 7;', 'Store.last.id'],
    ['const now = new Error();', 'now.message = `${n}`;'],
    ['export const all = new Float64Array(2);', 'all[0] = 7;', 'all[0]'],
  ];
  for (const [code, body, target] of cases) {
    const { verified, problems } = await check(`interface Item { id: number }
${code}
/** @trusted
 * @ensures result === n */
export function g(n: number): number { ${body} return n; }
/** @requires o.length > 0
 * @ensures result */
export function f(o: readonly Item[]): boolean { const a = o[0]!.id; g(1); return Object.is(o[0]!.id, a); }
`);
    expect(verified, code + body).toEqual(target ? [] : ['f']);
    if (target)
      expect(problems.join(), code + body).toContain(
        `Cannot trust g: it changes ${target}, and a trusted function cannot change an object that a caller can have too`,
      );
  }
});

test('a trusted function cannot write to an object of another module', async () => {
  for (const [load, target] of [
    ["import { last } from './b.js';", 'last.id'],
    ["import * as b from './b.js';", 'b.last.id'],
  ])
    expect(
      await check({
        'a.ts': `${load}
/** @trusted
 * @ensures result === n */
export function g(n: number): number { ${target} = 7; return n; }
/** @ensures result */
export function f(o: { readonly id: number }): boolean { const a = o.id; g(1); return Object.is(o.id, a); }
`,
        'b.ts': 'export const last = { id: 0 };\n',
      }),
    ).toMatchObject({
      verified: [],
      problems: expect.arrayContaining([expect.stringContaining(`it changes ${target},`)]),
    });
});

test('a trusted function cannot write to an object that the module shares', async () => {
  const cases: [string, string, string?][] = [
    ['const stash: Item[] = [];', 'stash[0]!.id = 7;', 'stash[0]!.id'],
    ['const stash: Item[] = [];', 'stash[0]!.id++;', 'stash[0]!.id'],
    ['const stash: Item[] = [];', '[stash[0]!.id] = [7];', 'stash[0]!.id'],
    ['export const stash: Item[] = [];', 'stash.push({ id: 1 });', 'stash'],
    ['const stash: Item[] = []; export { stash as items };', 'stash.sort();', 'stash'],
    ['const stash: Item[] = []; export const all = (): readonly Item[] => stash;', 'stash.pop();', 'stash'],
    ['const one = { id: 1 }; const other: Item = one;', 'other.id = 7;', 'other.id'],
    ["import { shared } from './b.js';", 'shared.id = 7;', 'shared.id'],
    // Only this file can hold these.
    ['const calls: number[] = [];', 'calls.push(n);'],
    ['const cache: Record<string, number> = {};', "cache['a'] = n;"],
    ['const memo = new Map<string, number>();', "memo.set('a', n);"],
    ['', 'const own: Item = { id: 1 }; own.id = n; const xs = [own]; xs.push(own);'],
  ];
  for (const [module, code, target] of cases) {
    const { verified, trusted, problems } = await check({
      'a.ts': `${module}
interface Item { id: number }
/** @trusted
 * @ensures result === n */
export function bump(n: number): number { ${code} return n; }
/** @requires items.length > 0
 * @ensures result */
export function same(items: readonly Item[]): boolean { const id = items[0]!.id; const n = bump(1); return n === 1 && Object.is(items[0]!.id, id); }
`,
      'b.ts': 'export const shared = { id: 1 };',
    });
    expect(trusted ?? [], module + code).toHaveLength(target ? 0 : 1);
    if (target)
      expect(problems.join(), module + code).toContain(
        `Cannot trust bump: it changes ${target}, and a trusted function cannot change an object that a caller can have too`,
      );
    expect(verified, module + code).toEqual(target ? [] : ['same']);
  }
});

test('a trusted export accepts a whole type parameter and returns a named readonly record', async () => {
  const code = `interface Size { readonly width:number }
  /** @trusted
   * @ensures Object.is(result, x) */
  export function same<T>(x:T):T { return x; }
  /** @trusted
   * @ensures result.width > 0 */
  export function measure(s:string):Size { return {width:s.length+1}; }
  /** @ensures Object.is(result,x) */
  export function pass<T>(x:T):T {return same(x);}
  /** @ensures result > 0 */
  export function width(s:string):number {const result=measure(s);return result.width;}`;
  const report = await check(code);
  expect(report.problems).toEqual([]);
  expect(report.verified).toEqual(['pass', 'width']);
  expect((await check(code.replace('result > 0', 'result > 1'))).verified).toEqual(['pass']);
  expect((await check(code.replace('interface Size', 'type Size ='))).verified).toEqual(['pass', 'width']);
  expect((await check(code.replace('readonly width', 'width'))).verified).toEqual(['pass', 'width']);
  expect((await check(code.replace('Object.is(result,x)', 'result === x'))).verified).toEqual(['width']);
  expect((await compile(project({ 'a.ts': code }), { checkedExports: true })).diagnostics).toEqual([]);
});
test.each([
  'interface Options { readonly start?: bigint | undefined }',
  'type Options = { readonly start?: bigint | undefined }',
])('trusted calls can return %s', async (type) => {
  const source = `${type}
let options: Options = {};
/** @trusted
 * @ensures result.start === undefined || result.start >= 0n */
export function getOptions(): Options { return options; }
/** @ensures result >= 0n */
export function start(): bigint { return getOptions().start ?? 0n; }
/** @ensures result */
export function same(): boolean {
  const a = getOptions();
  const b = getOptions();
  return a.start === b.start;
}`;
  const report = await check(source);
  expect(report.problems).toEqual([expect.stringContaining('Postcondition failed')]);
  expect(report.verified).toEqual(['start']);
});

test('a trusted result read checks the precondition on its branch only', async () => {
  const report = await check(`
interface Options { readonly start?: number | undefined }
let options: Options = {};
/** @trusted
 * @requires allow */
export function getOptions(allow: boolean): Options { return options; }
/** @ensures true */
export function safe(allow: boolean): number {
  return allow ? getOptions(allow).start ?? 0 : 0;
}
/** @ensures true */
export function unsafe(allow: boolean): number {
  return getOptions(allow).start ?? 0;
}`);
  expect(report.problems).toEqual([expect.stringContaining('Precondition failed')]);
  expect(report.verified).toEqual(['safe']);
});

test('a named trusted result without readonly fields has to be a new object', async () => {
  const text = (value: string) => `
interface Options { start?: number | undefined }
const options: Options = {};
/** @trusted
 * @ensures true */
export function getOptions(): Options { return ${value}; }`;
  expect((await check(text('{}'))).problems).toEqual([]);
  expect((await check(text('options'))).problems).toEqual([expect.stringContaining('Return a new object in place')]);
});

test('a class checks scalar arguments and lists the trusted helper in its assumptions', async () => {
  const body = `/** @trusted
 * @requires n >= 0n
 * @ensures result === n + 1n */
function next(n: bigint): bigint { return BigInt(String(n + 1n)); }
export class Box {
  n: bigint = 0n;
  /** @ensures result === 2n */
  good(): bigint { return next(1n); }
  /** @ensures result === 3n */
  wrong(): bigint { return next(1n); }
  /** @ensures true */
  illegal(): bigint { return next(-1n); }
}`;
  const report = await verifyWithAssumptions(project({ 'a.ts': body }));
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    'Precondition failed calling next',
  ]);
  expect(report.verified).toEqual(['Box.good']);
  expect(report.trusted).toEqual(['next']);
  expect(report.mayThrow).toEqual(['Box.good']);
  expect(report.assumptions[0]?.trusted).toMatchObject([{ name: 'next', line: 4 }]);
  expect((await check(body, { approvedContracts: [] })).verified).toEqual([]);
});

test('a trusted helper may throw while a method has broken an invariant', async () => {
  const body = `/** @trusted
 * @ensures result === 1n */
function one(): bigint { if (Math.random() > 0.5) throw new Error(); return 1n; }
/** @invariant this.n >= 0 */
export class Box {
  n: number = 0;
  /** @ensures result === 1n */
  bad(): bigint { this.n = -1; const v = one(); this.n = 0; return v; }
  /** @ensures result === 1n */
  good(): bigint { this.n = -1; this.n = 0; return one(); }
}`;
  const report = await check(body);
  expect(report.problems).toEqual(['8 The class invariant of Box can be broken where this throws']);
  expect(report.verified).toContain('Box.good');
  expect(report.verified).not.toContain('Box.bad');
});

test('a trusted helper assumes no writes but may read through a shared reference', async () => {
  const code = `/** @trusted
 * @ensures result === 1n */
function one(): bigint { return 1n; }
export class Box {
  n: bigint = 0n;
  /** @writes none
   * @ensures this.n === old(this.n) && result === 1n */
  good(): bigint { return one(); }
  /** @reads none
   * @ensures result === 1n */
  bad(): bigint { return one(); }
}`;
  const report = await check(code);
  expect(report.verified).toEqual(['Box.good']);
  expect(report.problems.join()).toContain('Cannot name the object in a read of any field');
});

test('methods cannot assume extra facts about trusted calls, or prove a claim with impossible results', async () => {
  const body = (clause: string) => `/** @trusted
 * @returns {number}
 * @ensures ${clause} */
function choose() { return Math.random(); }
export class Box {
  /** @returns {boolean}
   * @ensures result */
  test() { return choose() === choose(); }
}`;
  for (const isolated of [false, true]) {
    const run = (clause: string) => check({ 'a.js': body(clause) }, { isolated });
    expect((await run('result >= 0')).problems).toEqual(['7 Postcondition failed']);
    expect((await run('result < 0 && result > 0')).problems.join()).toContain(
      'No result can satisfy the contract of choose',
    );
    expect((await check({ 'a.js': body('result === 1') }, { isolated, approvedContracts: [] })).verified).toEqual([]);
  }
});

test('a trusted helper cannot take the receiver or be shadowed in a method', async () => {
  for (const isolated of [false, true]) {
    const run = (param: string, call: string) =>
      check(
        {
          'a.js': `/** @trusted
 * ${param}
 * @returns {number}
 * @ensures result === 1 */
function one(${param ? 'o' : ''}) { return 1; }
export class Box {
  /** @returns {number}
   * @ensures result === 1 */
  test() { ${call} }
}`,
        },
        { isolated },
      );
    expect((await run('@param {Box} o', 'return one(this);')).verified).toEqual([]);
    expect((await run('', 'const one = () => 2; return one();')).verified).toEqual([]);
  }
});

test('nested options on trusted results and arguments', async () => {
  const code = `
interface Options {
  readonly start?: number | undefined;
  readonly locale?: { readonly options?: { readonly start?: number | undefined } | undefined } | undefined;
}
let options: Options = {};

/** @trusted
 * @ensures true */
export function getOptions(): Options { return options; }

/** @ensures true */
export function start(o?: Options): number {
  return o?.start ?? o?.locale?.options?.start ?? getOptions().start ?? 0;
}
`;
  expect(await check(code)).toMatchObject({ problems: [], verified: ['start'] });
  const wrong = await check(
    code.replace('@ensures true */\nexport function start', '@ensures result === 0 */\nexport function start'),
  );
  expect(wrong.problems).toEqual([expect.stringContaining('Postcondition failed')]);
  const alias = await check(
    code.replace(/return o\?.*;/, 'const a = getOptions(); return a.locale?.options?.start ?? 0;'),
  );
  expect(alias.verified).toEqual([]);
  expect(alias.problems).toHaveLength(1);
  for (const read of ['getOptions().locale?.options?.start ?? 0', 'getOptions().locale === undefined ? 0 : 1']) {
    const unsupported = await check(code.replace(/return o\?.*;/, 'return ' + read + ';'));
    expect(unsupported.verified, read).toEqual([]);
    expect(unsupported.problems, read).toHaveLength(1);
  }
});

test('trusted instance method contracts are reported and used at calls', async () => {
  const code = `export class Store {
    /** @trusted
     * @ensures result >= 0 */
    size(): number { return Number('1'); }
    /** @ensures result >= 0 */
    count(): number { return this.size(); }
  }`;
  for (const isolated of [false, true]) {
    const paths = project(
      isolated
        ? { 'a.js': code.replaceAll('(): number', '()').replaceAll('@ensures', '@returns {number} @ensures') }
        : { 'a.ts': code },
    );
    const report = await verifyWithAssumptions(paths, { isolated, approvedContracts: paths });
    expect(report).toMatchObject({ verified: ['Store.count'], trusted: ['Store.size'], diagnostics: [] });
    expect(report.assumptions[0]?.trusted).toMatchObject([{ name: 'Store.size', line: 4, file: paths[0] }]);
    const denied = await verify(paths, { isolated, approvedContracts: ['es'] });
    expect(denied.verified).toEqual([]);
    expect(denied.trusted).toBeUndefined();
    expect(denied.diagnostics[0]?.message).toContain('not approved');
  }
});

test('trusted instance method writes change just the named fields', async () => {
  const code = `export class Store {
    x: number = 0;
    y: number = 0;
    /** @trusted
     * @reads none
     * @writes this.x
     * @preserves this.y
     * @ensures this.x >= 0 */
    reset(): void { this.x = Number('1'); }
    /** @ensures this.x >= 0 && Object.is(this.y, old(this.y)) */
    clear(): void { this.reset(); }
  }`;
  const report = await check(code);
  expect(report).toMatchObject({ verified: ['Store.clear'], trusted: ['Store.reset'], problems: [] });
});

test('trusted instance method calls check requirements, invariants and satisfiability', async () => {
  const code = `/** @invariant this.x >= 0 */
  export class C {
    x: number = 0;
    /** @trusted
     * @writes this.x
     * @requires n >= 0
     * @ensures result >= 0 */
    set(n: number): number { this.x = n; return Number('1'); }
    /** @ensures this.x >= 0 */
    reset(): number { return this.set(0); }
  }`;
  expect(await check(code)).toEqual({ verified: ['C.constructor', 'C.reset'], trusted: ['C.set'], problems: [] });
  for (const [source, message] of [
    [code.replace('set(0)', 'set(-1)'), 'Precondition failed calling C.set'],
    [code.replace('return this.set', 'this.x = -1; return this.set'), 'invariant at call'],
    [code.replace('result >= 0', 'result !== result && result === result'), 'No result can satisfy'],
    [code.replace('@ensures this.x >= 0', '@ensures Object.is(this.x, old(this.x))'), 'Postcondition failed'],
    [code.replace('@writes this.x', '@writes this.x\n     * @preserves this.x'), 'both write and preserve'],
    [code.replace('return this.set(0);', 'try { return this.set(0); } catch { return -1; }'), 'unsupported with try'],
  ] as const) {
    const report = await check(source);
    expect(report.verified).not.toContain('C.reset');
    expect(report.problems.join(' ')).toContain(message);
  }
});

test('a trusted method can list an opaque native field without exposing its implementation', async () => {
  const code = `export class Store {
    native = { count: () => 1 };
    /** @trusted
     * @reads this.native
     * @writes none
     * @ensures result >= 0 */
    size(): number { return this.native.count(); }
    /** @reads this.native
     * @ensures result >= 0 */
    read(): number { return this.size(); }
  }`;
  expect(await check(code)).toEqual({ verified: ['Store.read'], trusted: ['Store.size'], problems: [] });
  const denied = await check(code.replace('/** @reads this.native', '/** @reads none'));
  expect(denied.verified).toEqual([]);
  expect(denied.problems.join(' ')).toContain('Undeclared read of this.native');
});

test('a trusted function cannot change an argument with a built-in method', async () => {
  const cases: [body: string, target?: string][] = [
    ['(x as Date).setTime(0);', '(x as Date)'],
    ...['setFullYear', 'setUTCHours', 'setMinutes', 'setYear'].map((name): [string, string] => [
      `(x as Date & { setYear(y: number): void }).${name}(0);`,
      '(x as Date & { setYear(y: number): void })',
    ]),
    ['(x as Map<number, number>).set(1, 2);', '(x as Map<number, number>)'],
    ['(x as Map<number, number>).delete(1);', '(x as Map<number, number>)'],
    ['(x as Set<number>).add(1);', '(x as Set<number>)'],
    ['(x as Set<number>).clear();', '(x as Set<number>)'],
    ...['fill(1)', 'copyWithin(0, 1)', 'reverse()', 'sort()', 'push(1)', 'pop()', 'splice(0)'].map(
      (call): [string, string] => [`(x as number[]).${call};`, '(x as number[])'],
    ),
    ...['set([1])', 'fill(1)', 'copyWithin(0, 1)', 'reverse()', 'sort()'].map((call): [string, string] => [
      `(x as Float64Array).${call};`,
      '(x as Float64Array)',
    ]),
    ['(x as Uint8Array).set([1]);', '(x as Uint8Array)'],
    ['(x as DataView).setInt8(0, 1);', '(x as DataView)'],
    // Another type that has the method.
    ['(x as { setTime(time: number): void }).setTime(0);', '(x as { setTime(time: number): void })'],
    ['class Day extends Date {} (x as Day).setTime(0);', '(x as Day)'],
    ['(x as Date | Map<string, number>).valueOf(); if (x instanceof Date) x.setTime(0);', 'x'],
    ['(x as any).setTime(0);', '(x as any)'],
    ['(x as any).add(0);', '(x as any)'],
    // Another way to call it.
    ["(x as Date)['setTime'](0);", '(x as Date)'],
    ['Date.prototype.setTime.call(x as Date, 0);', 'x as Date'],
    ['Array.prototype.push.apply(x as number[], [1]);', 'x as number[]'],
    ['Object.assign(x, { a: 1 });', 'x'],
    ["Object.defineProperty(x, 'a', { value: 1 });", 'x'],
    ["Reflect.set(x, 'a', 1);", 'x'],
    ["Reflect.deleteProperty(x, 'a');", 'x'],
    // Another name for the argument.
    ['const d = x as Date; d.setTime(0);', 'd'],
    ['const o = x as { at: Date }; const { at } = o; at.setTime(0);', 'at'],
    ['for (const d of x as Date[]) d.setTime(0);', 'd'],
    ['const o = x as { n: number }; o.n = 1;', 'o.n'],
    // These change no argument.
    ['new Date(+(x as Date)).setTime(0);'],
    ['const d = new Date(x as Date); d.setTime(0);'],
    ['const m = new Map(x as Map<number, number>); m.set(1, 2);'],
    ['const xs = (x as number[]).slice(); xs.sort(); xs.push(1);'],
    ['Object.assign({}, x);'],
    ['class Own { n = 0; push(n: number) { this.n = n; } } new Own().push(1);'],
    ['const o = { ...x } as { n: number }; o.n = 1;'],
    ['let o = x as { n: number }; o = { n: 1 }; o.n = 2;'],
    ['(x as Date).getTime(); (x as Map<number, number>).get(1); (x as number[]).concat(1);'],
  ];
  for (const [body, target] of cases) {
    const { verified, problems } = await check(`/** @trusted
 * @ensures true */
export function zap(x: object): void { ${body} }
/** @requires d.getTime() === 5
 * @ensures result === 5 */
export function keep(d: Date): number { zap(d); return d.getTime(); }
`);
    expect(verified, body).toEqual(target ? [] : ['keep']);
    if (target)
      expect(problems.join(), body).toContain(
        `Cannot trust zap: it changes ${target}, and a trusted function cannot change an argument`,
      );
  }
});

test('a trusted function can change only its own objects of the module with a built-in method', async () => {
  for (const [code, body, target] of [
    ['export const day = new Date(0);', 'day.setTime(n);', 'day'],
    ['const day = new Date(0);', 'day.setTime(n);'],
    ['const day = new Date(0);\nexport const get = () => day;', 'day.setTime(n);', 'day'],
    ['export const buffer = new Float64Array(8);', 'buffer.fill(n);', 'buffer'],
    ['const buffer = new Float64Array(8);', 'buffer.fill(n); buffer.set([n]);'],
    ['const all = new Uint8Array(8);\nconst buffer = new Uint8Array(all.buffer);', 'buffer.fill(n);', 'buffer'],
  ]) {
    const { trusted, problems } = await check(`${code}
/** @trusted
 * @ensures result === n */
export function g(n: number): number { ${body} return n; }
/** @ensures result === 1 */
export function f(): number { return g(1); }
`);
    expect(trusted ?? [], code! + body).toEqual(target ? [] : ['g']);
    if (target)
      expect(problems.join(), code! + body).toContain(
        `Cannot trust g: it changes ${target}, and a trusted function cannot change an object that a caller can have too`,
      );
  }
});

test('a trusted function of an isolated check cannot change an argument', async () => {
  const run = (body: string, fn = `export function zap(x) { ${body} }`) =>
    check(
      {
        'a.js': `/** @trusted
 * @param {unknown} x
 * @returns {void}
 * @ensures true */
${fn}
/** @param {Date} d
 * @returns {number}
 * @requires d.getTime() === 5
 * @ensures result === 5 */
export function keep(d) { zap(d); return d.getTime(); }
`,
      },
      { isolated: true },
    );
  expect(await run('new Date(Number(x)).setTime(0);')).toMatchObject({ verified: ['keep'], problems: [] });
  for (const [result, target] of [
    [await run('/** @type {Date} */ (x).setTime(0);'), '(x)'],
    [await run('if (x instanceof Date) x.setTime(0);'), 'x'],
    [await run('', 'export const zap = (x) => { const d = /** @type {any} */ (x); d.setTime(0); };'), 'd'],
  ] as const) {
    expect(result.verified).toEqual([]);
    expect(result.problems.join()).toContain(
      `Cannot trust zap: it changes ${target}, and a trusted function cannot change an argument`,
    );
  }
});

test('an async trusted function can change only what its caller forgets at the await', async () => {
  const source = (type: string, change: string, body: string, params = '') => `import { z } from 'zod';
const S = z.object({ n: z.number().min(5) });
/** @trusted
 * @requires true */
async function zap(x: ${type}): Promise<void> { ${change} }
async function pass(x: { readonly n: number }): Promise<void> { await PASS(x); }
/** @ensures result */
export async function f(${params}): Promise<boolean> { ${body} }
`;
  const run = async (type: string, change: string, body: string, params?: string) => {
    // `pass` is there only if it can call `zap`.
    const pass = (line: string) => (body.includes('pass(') ? line.replace('PASS', 'zap') : '');
    const code = source(type, change, body, params).replace(/^async function pass.*\n/m, pass);
    const { verified, diagnostics } = await verify(project({ 'a.ts': code }, folder));
    return { verified, problems: diagnostics.map((d) => d.message) };
  };
  // An array, a Map or a Set that the caller made keeps its values, so each of these claims would be a wrong proof.
  for (const [type, change, body] of [
    ['readonly number[]', '(x as number[]).fill(0);', 'const xs = [5]; await zap(xs); return xs[0] === 5;'],
    ['readonly number[]', '(x as number[]).pop();', 'const xs = [5]; await zap(xs); return xs.length === 1;'],
    ['readonly number[]', "Reflect.set(x, 'length', 0);", 'const xs = [5]; await zap(xs); return xs.length === 1;'],
    ['readonly number[]', 'Object.assign(x, [0]);', 'const xs = [5]; await zap(xs); return xs[0] === 5;'],
    [
      'ReadonlyMap<string, number>',
      '(x as Map<string, number>).clear();',
      "const m = new Map<string, number>(); m.set('a', 5); await zap(m); return m.get('a') === 5;",
    ],
    [
      'ReadonlySet<string>',
      "(x as Set<string>).delete('a');",
      "const s = new Set<string>(); s.add('a'); await zap(s); return s.has('a');",
    ],
    ['unknown', "Reflect.set(x as { n: number }, 'length', 0);", 'await zap(1); return true;'],
    ['object', "Reflect.set(x, 'length', 0);", 'return true;'],
  ] as const) {
    const { verified, problems } = await run(type, change, body);
    expect(problems.join(), change).toContain('Cannot trust zap: it changes ');
    expect(verified, change).toEqual(body === 'return true;' ? ['f'] : []);
  }
  // A caller forgets the fields of an object, and cannot read a Date or a typed array after an await.
  const record = ['{ readonly n: number }', "Reflect.set(x, 'n', 0);"] as const;
  expect(await run(...record, 'await zap(x); return true;', 'x: { readonly n: number }')).toMatchObject({
    verified: ['f'],
    problems: [],
  });
  for (const [type, change, read] of [
    [...record, 'x.n'],
    ['Date', 'x.setTime(0);', 'x.getTime()'],
    ['Uint8Array', 'x.fill(1);', 'x.length'],
  ] as const) {
    const { verified, problems } = await run(
      type,
      change,
      `const before = ${read}; await zap(x); return before === ${read};`,
      `x: ${type}`,
    );
    expect(verified, type).toEqual([]);
    expect(problems.join(), type).not.toContain('Cannot trust');
    expect(problems, type).toHaveLength(1);
  }
  // The result of a parse stays as it is.
  for (const call of ['zap', 'pass']) {
    const body = `const s = S.parse(x); await ${call}(s); return s.n >= 5;`;
    const { verified, problems } = await run(...record, body, 'x: unknown');
    expect(verified, call).not.toContain('f');
    expect(problems.join(), call).toContain(
      'zap is trusted and changes an argument, and s is expected to stay as it is parsed',
    );
    expect((await run(record[0], 'JSON.stringify(x);', body, 'x: unknown')).verified, call).toContain('f');
  }
});

test.each(['{ x: number }', '{ readonly x: number }'])('a trusted function in JavaScript returns %s', async (type) => {
  const code = `/**
 * @trusted
 * @param {number} x
 * @returns {${type}}
 * @ensures Object.is(result.x, x)
 */
export function make(x) { return { x }; }
/**
 * @param {number} x
 * @returns {${type}}
 * @ensures Object.is(result.x, x)
 */
export function forward(x) { return make(x); }
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
export function read(x) { const p = make(x); return p.x; }`;
  for (const isolated of [false, true]) {
    const { verified, problems } = await check({ 'a.js': code }, { isolated });
    expect({ verified, problems }).toEqual({ verified: ['forward', 'read'], problems: [] });
    const wrong = code.replaceAll('Object.is(result, x)', 'Object.is(result, 1)');
    expect((await check({ 'a.js': wrong }, { isolated })).verified).toEqual(['forward']);
  }
});

const fields = `import type { uint8 } from '@verifyscript/core';
interface In { deep: number }
interface P { id: uint8; in: In; nil: number | null }
const stash: P[] = [{ id: 1, in: { deep: 1 }, nil: null }];
/** @trusted
 * @ensures result.in.deep > 0 */
export function make(x: number): P { `;
const madeNew = 'return { id: 1, in: { deep: x * x + 1 }, nil: null }; }\n';

test.each([
  ['the contract', 'result > 0', 'const p = make(1); return p.in.deep;', 'result > 1'],
  ['the range of a field', 'result <= 255', 'const p = make(1); return p.id;', 'result <= 254'],
  [
    'nothing about two calls',
    'result >= 0',
    'const p = make(1); const q = make(1); return p.in.deep === q.in.deep ? 0 : 1;',
    'result === 0',
  ],
])('a trusted result with fields that can change gives %s', async (_, claim, body, wrong) => {
  const text = (ensures: string) =>
    `${fields}${madeNew}/** @ensures ${ensures} */\nexport function use(): number { ${body} }`;
  expect(await check(text(claim))).toMatchObject({ verified: ['use'], problems: [] });
  expect(await check(text(wrong))).toMatchObject({
    verified: [],
    problems: [expect.stringContaining('Postcondition failed')],
  });
});

test.each([
  ['a stored object', 'const p = stash[0]!; return p; }'],
  ['a stored object in one branch', `if (x > 0) return stash[0]!; ${madeNew}`],
  ['a stored object in a field', 'return { id: 1, in: stash[0]!.in, nil: null }; }'],
  ['a copy with a stored object', 'return { ...stash[0]! }; }'],
])('a trusted function cannot return %s that other code can change', async (_, body) => {
  const { verified, problems } = await check(
    `${fields}${body}\n/** @ensures result > 0 */\nexport function use(): number { const p = make(1); return p.in.deep; }`,
  );
  expect(verified).toEqual([]);
  expect(problems[0]).toContain('Cannot trust make: Other code can have this object too and change its fields');
});

test('a type in a comment of a TypeScript file has no effect (#1899)', async () => {
  // TypeScript infers string, number and boolean for each of these.
  const wrong = `/** @returns {'a' | 'b'}
 * @ensures true
 * @trusted */
const text = (x: string) => x;
/** @ensures result === 'a' || result === 'b' */
export function texts(x: string): string { return text(x); }
/** @returns {1 | 2}
 * @ensures true
 * @trusted */
function number(x: number) { return x; }
/** @ensures result === 1 || result === 2 */
export function numbers(x: number): number { return number(x); }
/** @param {'a' | 'b'} x
 * @ensures result === 'a' || result === 'b' */
export function parameter(x = 'a') { return x; }
/** @ensures result <= 255 */
export function local(x: number): number {
  /** @type {uint8} */
  const y = x;
  return y;
}
export class A {
  k = 'a';
  /** @returns {'a' | 'b'}
   * @ensures true
   * @trusted */
  s() { return this.k; }
  /** @ensures result === 'a' || result === 'b' */
  get(): string { return this.s(); }
  /** @param {'a' | 'b'} x
   * @ensures result === 'a' || result === 'b' */
  p(x = 'a') { return x; }
}
export class B {
  n = 0;
  constructor(x: number) {
    /** @type {uint8} */
    this.n = x;
  }
  /** @ensures result <= 255 */
  get(): number { return this.n; }
}`;
  expect((await check(wrong)).verified).toEqual([]);
  const right = `/**
 * @param {Array<number>} v1 first vector
 * @param {Array<number>} v2 second vector
 * @returns {Array<number>} cross product
 * @ensures Object.is(result, v1[0] * v2[1] - v2[0] * v1[1])
 */
export function crossProduct(v1: [number, number], v2: [number, number]) {
  return v1[0] * v2[1] - v2[0] * v1[1];
}`;
  expect(await check(right)).toMatchObject({ verified: ['crossProduct'], problems: [] });
  // Such a type counts in JavaScript, so the body has to give it.
  const script = "/** @returns {'a'}\n * @ensures result === 'a' */\nexport function f() { return 'b'; }";
  expect((await check({ 'a.js': script })).verified).toEqual([]);
});

test('a method uses the approved scalar contract of an imported helper', async () => {
  const helper = `/** @trusted
 * @ensures Object.is(result, value / 2) */
export function half(value: number): number { return value / 2; }`;
  const caller = `import { half as divide } from './trusted-half.js';
export class QuarterParser {
  /** @ensures Object.is(result, value / 2) */
  set(value: number): number { return divide(value); }
}`;
  const [file, trusted] = project({ 'caller.ts': caller, 'trusted-half.ts': helper });
  const report = await verifyWithAssumptions([file!]);
  expect(report).toMatchObject({ verified: ['QuarterParser.set'], diagnostics: [] });
  expect(report.assumptions[0]?.trusted).toMatchObject([{ name: 'half', file: trusted, line: 3 }]);
  expect((await verify([file!], { approvedContracts: [file!] })).verified).toEqual([]);
  const array = await check({
    'caller.ts': caller.replace('divide(value)', 'divide([value])'),
    'trusted-half.ts': helper.replace('value: number', 'value: readonly number[]').replaceAll('value /', 'value[0]! /'),
  });
  expect(array.verified).toEqual([]);
  expect(array.problems.join()).toContain('required scalar parameters');
  const wrong = await check({ 'caller.ts': caller.replace('Object.is', '!Object.is'), 'trusted-half.ts': helper });
  expect(wrong.problems).toEqual(['3 Postcondition failed']);
});
