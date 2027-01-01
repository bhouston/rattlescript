import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, reviewContracts, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

// Functions with type parameters (#392). A value of a type parameter can be any JavaScript value.
const dir = resolve(mkdtempSync('generics-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  const imports = "import { decreases, ensures, forall, invariant, requires } from '@verifyscript/core';\n";
  const types = "import type { float32, int, uint8 } from '@verifyscript/core';\n";
  writeFileSync(file, extension === '.ts' ? imports + types + text : text);
  return file;
}
async function check(text: string, extension?: string, options?: Options) {
  const { verified, diagnostics } = await verify([fixture(text, extension)], options);
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}

test('verifies functions that pass on, return and compare values of any type', async () => {
  const { verified, messages } = await check(`
    /** @ensures !(value === null) || !result */
    export function isNotNil<T>(value: T): boolean { return value != null; }
    /** @ensures Object.is(result, x ?? d) */
    export function defaultTo<T>(x: T | null | undefined, d: T): T { return x ?? d; }
    /** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
    export function head<T>(xs: readonly T[]): T | undefined { return xs.length === 0 ? undefined : xs[0]; }
    /** @ensures Object.is(result, b ? x : y) */
    export function choose<T>(b: boolean, x: T, y: T): T { let r = x; if (!b) r = y; return r; }
    /** @ensures result === xs.includes(x) */
    export function contains<T>(xs: readonly T[], x: T): boolean {
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length);
        invariant(forall(0, i, (k) => xs[k] !== x && !Object.is(xs[k], x)));
        if (xs[i] === x || Object.is(xs[i], x)) return true;
      }
      return false;
    }
    /** @ensures result === xs.every((x) => ys.includes(x)) */
    export function isSubset<T>(ys: readonly T[], xs: readonly T[]): boolean { return xs.every((x) => ys.includes(x)); }
    /** @ensures result.length === xs.length && forall(0, xs.length, (i) => Object.is(result[i], xs[i])) */
    export function copy<T>(xs: readonly T[]): readonly T[] {
      const out: T[] = [];
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length);
        invariant(out.length === i && forall(0, i, (k) => Object.is(out[k], xs[k])));
        out.push(xs[i]);
      }
      return out;
    }
    /** @ensures result.every((x) => x !== null && x !== undefined) */
    export function compact<T>(xs: readonly T[]): readonly T[] { return xs.filter((x) => x != null); }
    /** @ensures Object.is(result[xs.length], x) */
    export function append<T>(xs: readonly T[], x: T): readonly T[] { return [...xs, x]; }
    /** @ensures result === undefined || xs.includes(result) */
    export function lastPresent<T>(xs: readonly T[]): T | undefined {
      let found: T | undefined = undefined;
      for (const x of xs) if (x != null) found = x;
      return found;
    }
    /** @requires n >= 0n
     * @decreases n
     * @ensures Object.is(result, x) || Object.is(result, y) */
    export function alternate<T>(n: bigint, x: T, y: T): T { return n === 0n ? x : alternate(n - 1n, y, x); }
    /** @requires n >= 0
     * @decreases n
     * @ensures result === 0 */
    export function changes<T>(n: int, x: T): int { return n === 0 ? 0 : changes(n - 1, n); }
  `);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(12);
});

const shared = {};
const values: unknown[] = [NaN, 0, -0, 1, null, undefined, '', 'a', false, 0n, shared, Object.create(null), []];
// Each claim is proved exactly if it holds in Node for all of these values.
test.each([
  'x === x',
  'Object.is(x, x)',
  'x === x || Number.isNaN(x)',
  '(x !== x) === Number.isNaN(x)',
  'x !== y || y === x',
  'x !== y || Object.is(x, y)',
  '!Object.is(x, y) || x === y',
  '!Object.is(x, y) || x === y || Number.isNaN(y)',
  'x !== null',
  'x !== null || x !== undefined',
  '(x == null) === (x === null || x === undefined)',
  '(x != null) === (x !== null)',
  'x === null || x === undefined || Object.is(x ?? y, x)',
  'Object.is(x ?? y, x)',
  '(x ?? null) !== undefined',
  '(x ?? y) !== undefined',
  'Object.is(x, y) || x !== y',
])('proves %s exactly if it holds for every value', async (claim) => {
  const run = new Function('x', 'y', `return ${claim};`) as (x: unknown, y: unknown) => boolean;
  const holds = values.every((x) => values.every((y) => run(x, y)));
  const { verified, messages } = await check(`/** @ensures result */
    export function f<T>(x: T, y: T): boolean { return ${claim}; }`);
  expect(verified).toEqual(holds ? ['f'] : []);
  expect(messages).toEqual(holds ? [] : ['Postcondition failed']);
});

test.each([
  'xs.includes(x) === xs.indexOf(x) >= 0',
  'xs.indexOf(x) < 0 || xs.includes(x)',
  'xs.includes(x) === (xs.indexOf(x) >= 0 || (Number.isNaN(x) && xs.some((y) => Number.isNaN(y))))',
  'xs.includes(x) === xs.some((y) => y === x)',
  'xs.includes(x) === xs.some((y) => Object.is(y, x))',
  'xs.length === 0 || xs.includes(xs[0])',
  'xs.length === 0 || xs.indexOf(xs[0]) === 0',
  'xs.length === 0 || xs.indexOf(xs[0]) <= 0',
  'xs.find((y) => y === x) === undefined || xs.includes(x)',
  // An element that find returns can be undefined itself.
  '(xs.find((y) => y === x) === undefined) === (xs.findIndex((y) => y === x) === -1)',
  'xs.find((y) => y === x) !== undefined || xs.indexOf(x) === -1',
  'xs.find((y) => y === x) !== undefined || xs.indexOf(x) === -1 || x === undefined',
  'xs.find((y) => y === null) === null || !xs.some((y) => y === null)',
  'xs.find((y) => y == null) === null || !xs.some((y) => y === null)',
  'Object.is(xs.find((y) => Object.is(y, x)) ?? x, x)',
  'Object.is(xs.find((y) => y === x) ?? x, x)',
  'xs.find((y, i) => i === 1) === undefined || xs.length > 1',
])('proves %s exactly if it holds for every array', async (text) => {
  const claim = text.replace(' === xs.indexOf(x) >= 0', ' === (xs.indexOf(x) >= 0)');
  const run = new Function('xs', 'x', `return ${claim};`) as (xs: unknown[], x: unknown) => boolean;
  const arrays = [[], ...values.map((a) => [a]), ...values.flatMap((a) => values.map((b) => [a, b]))];
  const holds = arrays.every((xs) => values.every((x) => run(xs, x)));
  const { verified, messages } = await check(`/** @ensures result */
    export function f<T>(xs: readonly T[], x: T): boolean { return ${claim}; }`);
  expect(verified).toEqual(holds ? ['f'] : []);
  expect(messages).toEqual(holds ? [] : ['Postcondition failed']);
});

test.each<[body: string, ensures: string, counterexample: Record<string, string>]>([
  ['return x;', 'result === x', { x: 'NaN' }],
  ['return x;', 'result !== null', { x: 'null' }],
  ['return x ?? d;', 'Object.is(result, x)', {}],
  ['return d;', 'Object.is(result, x)', {}],
])('%s does not verify with %s', async (body, ensures, counterexample) => {
  const { verified, diagnostics } = await check(
    `/** @ensures ${ensures} */\nexport function f<T>(x: T, d: T): T { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample }]);
  // Two different numbers in a counterexample are two different values.
  const [x, d] = ['x', 'd'].map((name) => {
    const text = diagnostics[0]!.counterexample![name]!;
    return text.startsWith('value') ? JSON.stringify(text) : text;
  });
  const holds = new Function(
    `const f = (x, d) => { ${body} }; const [x, d] = [${x}, ${d}]; const result = f(x, d); return ${ensures};`,
  )();
  expect(holds).toBe(false);
});

// An undefined result means that nothing was found exactly if T leaves undefined out.
test.each<[parameter: string, holds: boolean]>([
  ['T', false],
  ['T extends object | undefined', false],
  ['T extends unknown', false],
  ['T extends string', true],
  ['T extends number', true],
  ['T extends {}', true],
  ['T extends object | null', true],
])('find with <%s> says whether there was a match: %s', async (parameter, holds) => {
  const { verified, diagnostics, messages } = await check(`
    /** @ensures result === undefined || result === x */
    export function match<${parameter}>(xs: readonly T[], x: T): T | undefined { return xs.find((y) => y === x); }
    /** @ensures (result === undefined) === (xs.findIndex((y) => y === x) === -1) */
    export function says<${parameter}>(xs: readonly T[], x: T): T | undefined { return xs.find((y) => y === x); }
    /** @ensures result !== undefined */
    export function always<${parameter}>(xs: readonly T[], x: T): T | undefined { return xs.find((y) => y === x); }`);
  expect(verified).toEqual(holds ? ['match', 'says'] : ['match']);
  expect(messages).toEqual(Array(holds ? 1 : 2).fill('Postcondition failed'));
  if (!holds) expect(diagnostics[0]!.counterexample).toMatchObject({ x: 'undefined', $result: 'undefined' });
});

test('a call of a generic find has the type of the caller', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === undefined || result === x */
    export function match<T>(xs: readonly T[], x: T): T | undefined { return xs.find((y) => y === x); }
    /** @ensures result === undefined || result === 5 */
    export function five(xs: readonly int[]): int | undefined { return match(xs, 5); }
    /** @ensures result === s */
    export function or(xs: readonly string[], s: string): string { return match(xs, s) ?? s; }
    /** @ensures result === 5 */
    export function wrong(xs: readonly int[]): int | undefined { return match(xs, 5); }
    export function missing<T>(xs: readonly T[], x: T): T { return xs.find((y) => y === x)!; }`);
  expect(verified).toEqual(['match', 'five', 'or']);
  expect(messages).toEqual(['Postcondition failed', 'The value can be undefined']);
});

// `x === x` holds if the constraint leaves NaN out.
test.each([
  ['object', true],
  ['{ readonly id: number }', true],
  ['readonly unknown[]', true],
  ['(x: number) => number', true],
  ['string | boolean', true],
  ['string', true],
  ["'a' | 'b' | null", true],
  ['bigint | undefined', true],
  ['number', false],
  ['string | number', false],
  ['1 | 2 | object', false],
  ['{}', false],
  ['unknown', false],
  ['any', false],
  ['{ a?: number }', false],
  ['{ [key: string]: number }', false],
  ['{ toFixed(): string }', false],
  ["number & { readonly brand: 'id' }", false],
])('a constraint of %s leaves NaN out: %s', async (constraint, reflexive) => {
  const { verified, messages } = await check(`/** @ensures result */
    export function f<T extends ${constraint}>(x: T): boolean { return x === x; }`);
  expect(verified).toEqual(reflexive ? ['f'] : []);
  expect(messages).toEqual(reflexive ? [] : ['Postcondition failed']);
});

const library = `
  /** @ensures Object.is(result, x) */
  export function id<T>(x: T): T { return x; }
  export function plain<T>(x: T): T { const xs: T[] = [x]; xs.push(x); return xs[1]; }
  /** @ensures Object.is(result, y) */
  export function second<T, U>(x: T, y: U): U { return id(y); }
  /** @ensures x === undefined ? Object.is(result, d) : Object.is(result, x) */
  export function or<T>(x: T | undefined, d: T): T { return x === undefined ? d : x; }
  /** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
  export function head<T>(xs: readonly T[]): T | undefined { return xs.length === 0 ? undefined : xs[0]; }
  /** @ensures result.length === xs.length + 1 && Object.is(result[xs.length], x) */
  export function append<T>(xs: readonly T[], x: T): readonly T[] { return [...xs, x]; }
  /** @ensures result === x */
  export function same<T extends object | string>(x: T): T { return x; }
`;
test('a call says about its result what the contract says for the types of the arguments', async () => {
  const { verified, messages } = await check(`${library}
    /** @ensures result === 5 */
    export function five(): int { return id(5); }
    /** @ensures Object.is(result, x) */
    export function number(x: number): number { return id(id(x)); }
    /** @ensures result === s */
    export function missing(s: string | null): string | null { return id(s); }
    export function byte(x: uint8): uint8 { return id(x); }
    export function single(x: float32): float32 { return plain(x); }
    /** @ensures result === s */
    export function text(s: string): string { return plain(s); }
    /** @ensures result === b */
    export function flag(b: boolean): boolean { return plain(b); }
    /** @ensures result === s */
    export function mixed(n: bigint, s: string): string { return second(n, s); }
    /** @ensures result === (n ?? 1) */
    export function present(n: int | undefined): int { return or(n, 1); }
    /** @ensures result === n */
    export function explicit(n: int): int { return id<number>(n); }
    /** @ensures xs.length === 0 || result === xs[0] */
    export function start(xs: readonly int[]): int { const x = head(xs); return x ?? 0; }
    /** @ensures result === 4 */
    export function grown(xs: readonly int[]): int { const ys = append(xs, 4); return ys[xs.length]; }
    /** @ensures Object.is(result, x) */
    export function forwards<U>(x: U): U { return second(1n, x); }
    /** @ensures result === x */
    export function narrower<U extends string | object>(x: U): U { return same(x); }
  `);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(21);
});

test.each([
  ['(n: number): uint8 { return id(n); }', 'Conversion to int requires a safe integer'],
  ['(n: int): uint8 { return id(n); }', 'Return type invariant failed: uint8'],
  ['(n: uint8): uint8 { return id<uint8>(n); }', 'A numeric type cannot be a type argument'],
  ['<U>(x: U): U { return same(x as never); }', 'as is supported only on a value of type unknown or any'],
  [
    '<U extends string | object | null>(x: U): U { return x === null ? x : same(x); }',
    'T of same has no value that is null, but this argument can be one',
  ],
  ['(): boolean { return id(null) === null; }', 'The arguments do not say what the type parameter T of id is'],
  ['(s: string | null): string | null { return plain(s); }', 'Arrays of a type parameter are unsupported in a call'],
  [
    '(xs: readonly int[], n: number): readonly int[] { return append(xs, n); }',
    'Expected readonly number[], got float64[]',
  ],
  ['(xs: readonly int[]): readonly int[] { return id(xs); }', 'Expected an array binding'],
])('rejects the call in %s', async (code, message) => {
  const { verified, messages } = await check(`${library}/** @ensures true */ export function f${code}`);
  expect(verified).not.toContain('f');
  expect(messages[0]).toContain(message);
});

const mirror = `/** @ensures result.length === text.length */
  export function mirror<T extends string>(text: T): T { return text.replace('a', 'b') as T; }`;
test('a cast of the result to a type parameter says only that it is a string', async () => {
  const { verified, messages } = await check(`${mirror}
    /** @ensures result.length === 3 */
    export function explicit(): string { return mirror<string>('abc'); }
    export function inferred(s: string): number { return mirror(s).length; }
    export const arrow = <T extends string>(s: T, b: boolean): T => (b ? (s.trim() as T) : s);
    /** @ensures result === 'abc' */
    export function wrong(): string { return mirror<string>('abc'); }
    /** @ensures result === text */
    export function same<T extends string>(text: T): T { return text.replace('a', 'b') as T; }`);
  expect(verified).toEqual(['mirror', 'explicit', 'inferred', 'arrow']);
  expect(messages).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test.each([
  ['text', "typeof value === 'string'", "isText<T>(value: T): boolean { return typeof value === 'string'; }"],
  [
    'array',
    'Array.isArray(value) || result === 0',
    'size<T>(value: T): number { return Array.isArray(value) ? value.length : 0; }',
  ],
  ['order', 'a < b', 'order<V>(a: V, b: V): boolean { return a < b; }'],
])('generic tests for %s', async (kind, claim, fn) => {
  const clause = kind === 'array' ? claim : 'result === (' + claim + ')';
  const code = `/** ${kind === 'order' ? "@requires typeof a === 'string' && typeof b === 'string'\n * " : ''}@ensures (${clause}) */
 export function ${fn}`;
  expect((await check(code)).messages).toEqual([]);
  expect((await check(code.replace('@ensures (', '@ensures !('))).messages).toEqual(['Postcondition failed']);
});

test('a generic comparison must prove both operands are strings', async () => {
  const code = `/** @requires typeof a === 'string'
 * @ensures true */
export function order<T>(a: T, b: T): boolean { return a < b; }`;
  const report = await check(code);
  expect(report.verified).toEqual([]);
  expect(report.messages.join(' ')).toContain('can be something other than string');
});

test('a cast to Uppercase<T> gives no unproved literal to a caller', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === text */
    export function unchanged<T extends string>(text: T): Uppercase<T> { return text as Uppercase<T>; }
    /** @ensures result === 'A' */
    export function wrong(): string { return unchanged('a'); }`);
  expect(verified).toEqual(['unchanged']);
  expect(messages).toEqual([expect.stringContaining('unchanged casts its result to a type parameter')]);
});

test('conditional result cannot swap the number and string branches', async () => {
  const { verified, messages } = await check(`
    type Inverted<T> = T extends string ? number : string;
    /** @ensures true */
    export function wrong<T extends string | number>(value: T): Inverted<T> {
      return value as unknown as Inverted<T>;
    }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('Expected bigint, number, boolean or string')]);
});

test('a cast to a branded string cannot prove the brand for a caller', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === value */
    export function brand<T extends string & { readonly tag: 'id' }>(value: string): T { return value as T; }
    /** @ensures result === 'a' */
    export function wrong(): string { return brand<'a' & { readonly tag: 'id' }>('b'); }`);
  expect(verified).toEqual(['brand']);
  expect(messages).toEqual([expect.stringContaining('brand casts its result to a type parameter')]);
});

const provesNothing = 'mirror casts its result to a type parameter, which proves nothing about that type';
const noCast = 'as is supported only on a value of type unknown or any';
test.each([
  // The type of each of these calls would be a wrong claim.
  ["(): string { return mirror('abc'); }", provesNothing],
  ["(): string { return mirror<'abc'>('abc'); }", provesNothing],
  ["(s: 'a' | 'c'): 'a' | 'c' { return mirror(s); }", provesNothing],
  ['<U extends string>(s: U): U { return mirror(s); }', provesNothing],
  ["(xs: readonly ('a' | 'c')[]): ('a' | 'c')[] { return xs.map((x) => mirror(x)); }", provesNothing],
  ['(s: string): string { const m = mirror; return m(s); }', "variable 'mirror'"],
  // Only a result can have such a cast, for a constraint that is exactly string.
  ["<T extends 'a' | 'b'>(s: T): T { return s.trim() as T; }", noCast],
  ['<T extends Name>(s: T): T { return s.trim() as T; }', noCast],
  ['<T>(s: string): T { return s as T; }', noCast],
  ['<T extends string>(s: T): T { const t = s.trim() as T; return t; }', noCast],
  ['<T extends string>(s: T): T[] { return [s.trim() as T]; }', noCast],
  ['<T extends string>(s: T): T | null { return s.trim() as T; }', noCast],
])('rejects a cast to a type parameter or its use in %s', async (code, message) => {
  const { verified, messages } = await check(`type Name = string;\n${mirror}\nexport function f${code}`);
  expect(verified).toEqual(['mirror']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('an array of int and a number give a type parameter the type number', async () => {
  const call = (name: string, claim: string, result: string, n = 'n') => `
    /** @requires xs.length > 1
     * @ensures ${claim} */
    export function ${name}(xs: readonly int[], n: number): number { const ys = append(xs, ${n}); return ${result}; }`;
  const elements = `
    /** @ensures result.length === xs.length + 1 && Object.is(result[xs.length], x)
     * @ensures xs.every((v, i) => Object.is(result[i], v)) */
    export function append<T>(xs: readonly T[], x: T): readonly T[] { return [...xs, x]; }`;
  const right = await check(
    elements +
      call('last', 'Object.is(result, n)', 'ys[xs.length]!') +
      call('fraction', 'result === 0.5', 'ys[xs.length]!', '0.5') +
      call('none', 'Number.isNaN(result)', 'ys[xs.length]!', 'NaN') +
      call('earlier', 'result === xs[1]', 'ys[1]!') +
      call('size', 'result === xs.length + 1', 'ys.length'),
  );
  expect(right.messages).toEqual([]);
  expect(right.verified).toHaveLength(6);
  const wrong = await check(
    elements +
      call('whole', 'Number.isInteger(result)', 'ys[xs.length]!') +
      call('equal', 'result === result', 'ys[xs.length]!') +
      call('earlier', 'Object.is(result, n)', 'ys[1]!') +
      call('size', 'result === xs.length', 'ys.length'),
  );
  expect(wrong.verified).toEqual(['append']);
  expect(wrong.messages).toEqual(Array(4).fill('Postcondition failed'));
});

test('a returned array with a wider element type is the same array', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === xs */
    export function same(xs: readonly int[]): readonly number[] { return xs; }
    /** @ensures result !== xs */
    export function other(xs: readonly int[]): readonly number[] { return xs; }
  `);
  expect(verified).toEqual(['same']);
  expect(messages).toEqual(['Postcondition failed']);
});

const opaque = 'is unsupported on a value of the type parameter T';
test.each([
  ['<T>(x: T): boolean', 'return !x;', 'A condition ' + opaque],
  ['<T>(x: T): number', 'return x ? 1 : 2;', 'A condition ' + opaque],
  ['<T>(x: T, y: T): T', 'return x || y;', '|| ' + opaque],
  ['<T>(x: T, y: T): boolean', 'return x == y;', '== ' + opaque],
  ['<T>(x: T | null, y: T | null): boolean', 'return x == y;', '== ' + opaque],
  ['<T extends string | number>(x: T): boolean', "return x > 'a';", '> ' + opaque],
  ['<T>(x: T): string', 'return `${x}`;', 'Conversion to string ' + opaque],
  ['<T>(x: T): T', 'throw new Error(`no ${x}`);', 'Conversion to string ' + opaque],
  ['<T>(x: T): boolean', 'return Number.isFinite(x);', 'Number.isFinite ' + opaque],
  ['<T>(x: T): boolean', "return x === 'a';", 'Expected <T>, got string. A value of a type parameter'],
  ['<U, T extends U>(x: T, y: U): boolean', 'return x === y;', 'Expected <T>, got <U>'],
  ['<T extends { m(): number }>(x: T): number', 'return x.m();', 'Declare the parameter with an object type'],
  ['<T>(x: T | string): boolean', 'return x === null;', 'can only be joined with null or undefined'],
  [
    '<T extends object>(x: T, k: keyof T): T[keyof T]',
    'return 1 as T[keyof T];',
    'Expected bigint, number, boolean or string',
  ],
  ['<T>(x: T, k: keyof T): T[keyof T]', 'return x[k];', 'Expected bigint, number, boolean or string'],
  ['<T, K extends keyof T>(x: T, k: K): T[K]', 'return x[k];', 'Expected bigint, number, boolean or string'],
  ['<T>(x: T | null = null): boolean', 'return x === null;', 'type parameter cannot have a default'],
  ['<T extends uint8>(x: T): T', 'return x;', 'Use a numeric annotation directly'],
  ['<T extends string | uint8>(x: T): T', 'return x;', 'Use a numeric annotation directly'],
  [
    '<T>(x: T): number',
    'const m = new Map<string, T>(); return m.size;',
    'Map values must be bigint, number, boolean or string',
  ],
  ['<T>(xs: readonly T[], z: T): T', 'return xs.reduce((a, x) => x, z);', 'The accumulator of reduce'],
  ['<T>(f: (x: T) => T, x: T): T', 'return f(x);', 'add @pure f to the contract'],
  ['<T>(x: T | undefined): T', 'return x!;', 'x can be undefined'],
])('rejects %s { %s }', async (signature, body, message) => {
  const { verified, messages } = await check(`/** @ensures true */ export function f${signature} { ${body} }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('a constraint that is one scalar type stands for the parameter', async () => {
  const { verified, messages } = await check(`
    /** @requires x > 0
     * @ensures result === x */
    export function positive<T extends number>(x: T): T { return x; }
    /** @ensures result === s.length */
    export function size<T extends string>(s: T): int { return s.length; }
    /** @ensures result === (s === 'a') */
    export function first<T extends 'a' | 'b'>(s: T): boolean { return s === 'a'; }
    /** @ensures result === 3 */
    export function use(): number { return positive(3); }
  `);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(4);
});

const javascript = `
/**
 * @template T
 * @param {readonly T[]} xs
 * @returns {T | undefined}
 * @ensures result === undefined || xs.includes(result)
 */
export function last(xs) { return xs.length === 0 ? undefined : xs[xs.length - 1]; }
/**
 * @template {string | object} T
 * @param {T} x
 * @returns {T}
 * @ensures result === x
 */
export const same = (x) => x;
/**
 * @param {readonly number[]} xs
 * @returns {number}
 * @ensures xs.length > 0 || result === 0
 */
export function use(xs) { return last(xs) ?? 0; }
`;
test.each<Options>([{}, { isolated: true }, { inlineCalls: true }, { numericMode: 'safe-integer' }])(
  'checks JSDoc type parameters with %o',
  async (options) => {
    const { verified, messages } = await check(javascript, '.js', options);
    expect(messages).toEqual([]);
    expect(verified).toEqual(['last', 'same', 'use']);
  },
);

test('checked exports accept every value that the proof covers', async () => {
  const file = fixture(
    `spec function is<T>(x: T, y: T): boolean { return Object.is(x, y); }
/** @template T, U the types */
export function pick<T extends string | object, U>(xs: readonly T[], x: T, y: U | null): T
  requires xs.length > 0;
  ensures result === x;
{ return x; }
export function id<T>(x: T): T ensures is(result, x); { return x; }
export function first<T>(xs: readonly T[]): T | undefined requires xs.length > 0; ensures Object.is(result, xs[0]); { return xs[0]; }
export function use(n: int): int ensures is(result, n); { return id(n); }`,
    '.vts',
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { javascript: code, declarations } = outputs[0]!;
  expect(declarations).toContain('@template {string | object} T\n * @template U the types');
  expect(declarations).toContain('export declare function id<T>(x: T): T;');
  const { pick, id, first } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(code));
  for (const x of values) {
    expect(id(x)).toBe(x);
    expect(first([x])).toBe(x);
    expect(pick(['a'], 'b', x)).toBe('b');
  }
  expect(pick([shared], shared, null)).toBe(shared);
  for (const x of [NaN, 0, null, undefined]) {
    expect(() => pick(['a'], x, 1)).toThrow('invalid argument x');
    expect(() => pick([x], 'a', 1)).toThrow('invalid argument xs');
  }
  expect(() => pick([], 'a', 1)).toThrow('precondition failed');
  // A hole.
  expect(() => first(Array<number>(1))).toThrow('invalid argument xs');
});

test('compiled contracts verify again', async () => {
  const file = fixture(
    `/** @template T */
export function same<T extends object>(x: T, y: T | undefined): T ensures result === x; { return x; }`,
    '.vts',
  );
  const { outputs } = await compile([file], {});
  expect(await check(outputs[0]!.javascript, '.js')).toMatchObject({ verified: ['same'], messages: [] });
});

test('a failure becomes a regression test and a review', async () => {
  const wrong = fixture('/** @ensures result === x */\nexport function f<T>(x: T): T { return x; }');
  const { tests } = await verifyWithTests([wrong], join(dir, 'out.test.js'));
  expect(JSON.stringify(tests)).toContain('f(NaN)');
  const loose = fixture('/** @ensures true */\nexport function f<T>(x: T, y: T): T { return x; }');
  expect(await reviewContracts([loose])).toMatchObject({
    review: [
      { replacement: 'x', status: 'equivalent' },
      { replacement: 'y', status: 'allowed' },
    ],
  });
});

test.each([
  [
    'result === false',
    'f<T>(x: T): boolean { return x === null; }',
    'Cannot compare a value whose type may name a number',
  ],
  ['result === true', 'f<T>(xs: readonly T[]): boolean { return true; }', 'Arrays of T are unsupported here'],
])('a method cannot prove %s with { %s }', async (ensures, method, message) => {
  const { verified, messages } = await check(`export class Box {\n v = 0;\n /** @ensures ${ensures} */\n ${method}\n}`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('both arms of a branch can assign one value', async () => {
  const code = `<T>(c: boolean, x: T, y: T): T { let r = y; if (c) { r = x; } else { r = x; } return r; }`;
  const right = await check(`/** @ensures Object.is(result, x) */ export function f${code}`);
  expect(right).toMatchObject({ verified: ['f'], messages: [] });
  const wrong = await check(`/** @ensures Object.is(result, y) */ export function f${code}`);
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('a predicate can say that a value is not the null or undefined beside its type parameter', async () => {
  const caller =
    '/** @ensures true */ export function g(x: number | null): number { if (some(x)) return x; return 0; }';
  const some = (body: string) => `/** @ensures true */ export function some<T>(x: T | null): x is T { ${body} }\n`;
  const claim = await check(
    `/** @ensures result === (x !== null) */ export function some<T>(x: T | null): x is T { return x !== null; }\n${caller}`,
  );
  expect(claim).toMatchObject({ verified: ['some', 'g'], messages: [] });
  expect(await check(some('return true;') + caller)).toMatchObject({
    verified: [],
    messages: ['Return type invariant failed: x is T', 'Unverified callee some'],
  });
});

test.each([
  ['<T extends 1 | 2>(x: number): x is T { return true; }', 'cannot prove that the value has this type'],
  ['<T, U extends T>(x: T): x is U { return true; }', 'cannot prove that the value has this type'],
  ['<T>(x: T): x is NonNullable<T> { return true; }', 'cannot prove that the value has this type'],
  ['<T extends E>(x: T): boolean { return x === 0; }', 'Numeric enums are unsupported'],
  ['<T extends { b: string }>({ b }: T): boolean { return b === b; }', 'a type alias of one'],
])('rejects %s', async (code, message) => {
  const { verified, messages } = await check(`enum E { A, B }\n/** @ensures true */ export function f${code}`);
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(message);
});

test('string methods and object parameters work beside a type parameter', async () => {
  const { verified, messages } = await check(`
/** @ensures result.length <= x.length */ export function trimmed<T extends string>(x: T): string { return x.trim(); }
/** @ensures Object.is(result, x) */ export function keep<T>(x: T, { b = 1 }: { b?: number }): T { return b > 1 ? x : x; }
/** @ensures result === 3 */ export function three(): number { return keep(3, { b: 1 }); }`);
  expect(messages).toEqual([]);
  expect(verified).toEqual(['trimmed', 'keep', 'three']);
  const wrong = await check(
    '/** @ensures result === x */ export function f<T extends string>(x: T): string { return x.trim(); }',
  );
  expect(wrong.messages).toEqual(['Postcondition failed']);
});

test.each([
  '<T extends string | void>(x: T): T',
  '<T extends object | void>(x: T): T',
  '<T extends object>(x: T | void): T | void',
])('void admits undefined in %s', async (signature) => {
  const { verified, messages, diagnostics } = await check(
    `/** @ensures result !== undefined */ export function f${signature} { return x; }`,
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Postcondition failed']);
  expect(diagnostics[0]?.counterexample).toMatchObject({ x: 'undefined', $result: 'undefined' });
});

// find, includes and indexOf where the elements can be null or undefined.
const searches = [
  'xs.includes(x) === xs.some((y) => Object.is(y, x))',
  'xs.includes(x) === (xs.indexOf(x) !== -1)',
  'x !== null || xs.includes(x) === xs.some((y) => y === null)',
  'x !== undefined || (xs.indexOf(x) === -1) === !xs.some((y) => y === undefined)',
  'x !== null || !xs.includes(x)',
  'x !== undefined || xs.indexOf(x) === -1',
  'xs.indexOf(x) === -1 || xs.find((y) => y === x) === x',
  '(xs.find((y) => y === x) === undefined) === (xs.indexOf(x) === -1)',
  '(xs.find((y) => y === null) === null) === xs.some((y) => y === null)',
  'xs.find((y) => y == null) !== null',
];
test.each<[parameter: string, others: unknown[]]>([
  ['T extends object | null', [null]],
  ['T extends object | undefined', [undefined]],
  ['T extends object | null | undefined', [null, undefined]],
])('proves searches with <%s> exactly if they hold', async (parameter, others) => {
  const inside = [shared, [], ...others];
  const arrays = [[], ...inside.map((a) => [a]), ...inside.flatMap((a) => inside.map((b) => [a, b]))];
  const holds = searches.map((claim) => {
    const run = new Function('xs', 'x', `return ${claim};`) as (xs: unknown[], x: unknown) => boolean;
    return arrays.every((xs) => inside.every((x) => run(xs, x)));
  });
  const functions = searches.map(
    (claim, k) =>
      `/** @ensures result */ export function f${k}<${parameter}>(xs: readonly T[], x: T): boolean { return ${claim}; }`,
  );
  const { verified, messages } = await check(functions.join('\n'));
  expect(messages.filter((message) => message !== 'Postcondition failed')).toEqual([]);
  expect(verified).toEqual(searches.flatMap((_, k) => (holds[k] ? ['f' + k] : [])));
});

test.each([
  ['T extends string | null', 'T'],
  ['T extends number | undefined', 'T'],
  ['T', '(T | null)'],
  ['T extends string', '(T | undefined)'],
])('searches with <%s> and elements %s preserve nullable values', async (parameter, element) => {
  const { verified, messages } = await check(`
    /** @ensures result === xs.includes(x) */
    export function g<${parameter}>(xs: readonly ${element}[], x: T) { return xs.includes(x); }
    /** @ensures result >= -1 */
    export function h<${parameter}>(xs: readonly ${element}[], x: T) { return xs.indexOf(x); }
    /** @ensures result */
    export function f<${parameter}>(xs: readonly ${element}[], x: T) { return xs.find((y) => y === x) === x; }`);
  expect(verified).toEqual(['g', 'h']);
  expect(messages).toEqual(['Postcondition failed']);
  const x = parameter.includes('number') ? 1 : 'a';
  const xs = element.includes('undefined') || parameter.includes('undefined') ? [undefined, x] : [null, x];
  expect(xs.includes(x)).toBe(true);
  expect(xs.indexOf(x)).toBe(1);
  expect(xs.slice(0, 1).find((y) => y === x) === x).toBe(false);
});

test('an array that a generic function made of a nullable value can be searched', async () => {
  const claims = [
    'xs.includes(x)',
    'xs.indexOf(x) === 0',
    'xs.indexOf(x) === 0 || Number.isNaN(x)',
    'xs.find((y) => y === x) === x',
    'xs.find((y) => y === x) === x || Number.isNaN(x)',
    'xs.find((y) => Object.is(y, x)) !== undefined',
    'xs.includes(undefined)',
    'xs.includes(undefined) === (x === undefined)',
  ];
  const holds = claims.map((claim) =>
    values.every((x) =>
      (new Function('xs', 'x', `return ${claim};`) as (xs: unknown[], x: unknown) => boolean)([x], x),
    ),
  );
  const functions = claims.map(
    (claim, k) =>
      `/** @ensures result */ export function f${k}<U>(x: U | undefined): boolean { const xs = one(x); return ${claim}; }`,
  );
  const { verified, messages } = await check(
    `/** @ensures result.length === 1 && Object.is(result[0], x) */
     export function one<T>(x: T): readonly T[] { return [x]; }\n` + functions.join('\n'),
  );
  expect(messages.filter((message) => message !== 'Postcondition failed')).toEqual([]);
  expect(verified).toEqual(['one', ...claims.flatMap((_, k) => (holds[k] ? ['f' + k] : []))]);
});

test('a generic local keeps the assigned value, including undefined', async () => {
  const run = (claim: string) =>
    check(`/** @ensures ${claim} */
    export function f<T>(x: T): T { let y: T; y = x; return y; }`);
  expect(await run('Object.is(result, x)')).toMatchObject({ verified: ['f'], messages: [] });
  expect(await run('result !== undefined')).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  expect(await run('result === x')).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('a conditional generic assignment may leave the local undefined', async () => {
  const result = await check(`/** @ensures Object.is(result, x) */
    export function f<T>(x: T, b: boolean): T { let y: T; if (b) y = x; return y; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages.join(' ')).toContain('used before being assigned');
});

test('an explicitly optional generic local can be reset after a direct assignment', async () => {
  const result = await check(`/** @ensures result === undefined */
    export function f<T>(x: T): T | undefined { let y: T | undefined; y = x; y = undefined; return y; }`);
  expect(result).toMatchObject({ verified: ['f'], messages: [] });
});

test('a definite assignment assertion cannot turn a skipped store into a value of T', async () => {
  const result = await check(`/** @ensures Object.is(result, x) */
    export function f<T>(x: T, b: boolean): T { let y!: T; if (b) y = x; return y; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages.join(' ')).toContain('undefined');
});

const held = `interface Holder<T> { readonly value: T }
type Sized = { readonly length: number };
/** @ensures result === 1 */
export function one<T extends Sized>(input: Holder<T> | T): number { return 1; }`;
test.each([
  ['<T extends Sized>(x: T): number', 'return one(x);', 'result === 1', true],
  ['(x: { readonly value: string }): number', 'return one(x);', 'result === 1', true],
  ['(x: string): number', 'return one<string>(x);', 'result === 1', true],
  ['<T>(x: Holder<T> | T | null | undefined): boolean', 'return x == null;', 'result === (x == null)', true],
  ['<T>(x: Holder<T> | T): boolean', "return typeof x === 'string';", "result === (typeof x === 'string')", true],
  // A value of a type parameter can be anything.
  ['<T>(x: Holder<T> | T): boolean', 'return x === null;', '!result', false],
  ['<T extends Sized>(x: Holder<T> | T): boolean', "return typeof x === 'string';", '!result', false],
  ['<T extends Sized>(x: Holder<T> | T): boolean', "return typeof x === 'object';", 'result', false],
  ['<T>(x: Holder<T> | T): boolean', 'return x === x;', 'result', false],
  ['<T>(x: Holder<T> | T, y: T): boolean', 'return x === y;', 'result', false],
])(
  'a parameter can be a type parameter or an object that holds it: %s { %s } with %s',
  async (head, body, post, ok) => {
    const { verified, messages } = await check(
      `${held}\n/** @ensures ${post} */\nexport function f${head} { ${body} }`,
    );
    expect({ verified, messages }).toEqual(
      ok ? { verified: ['one', 'f'], messages: [] } : { verified: ['one'], messages: ['Postcondition failed'] },
    );
  },
);

test.each([
  ['<T>(x: Holder<T> | T): T', 'return x as T;', 'cannot prove that the value has this type'],
  ['<T extends { type: string }>(x: Holder<T> | T): number', "(x as T).type = 'a'; return 1;", 'Assignment only'],
  ['<T extends Sized>(x: Holder<T> | T): boolean', "return 'value' in x;", 'operator in is supported only'],
])('such a parameter has no fields and is not a T: %s { %s }', async (head, body, message) => {
  const { verified, messages } = await check(`${held}\n/** @ensures true */\nexport function f${head} { ${body} }`);
  expect(verified).toEqual(['one']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('a generic class can read the length of an array of its type parameter', async () => {
  const source = `export class Tokens<T> {
    /** @ensures count: result === tokens.length */
    count(tokens: readonly T[]): number { return tokens.length; }
  }`;
  expect(await check(source)).toMatchObject({ verified: ['Tokens.count'], messages: [] });
  expect((await check(source.replace('return tokens.length;', 'return tokens[0] ? 1 : 0;'))).messages[0]).toContain(
    'Arrays of T are unsupported here',
  );
  expect((await check(source.replace('===', '!=='))).diagnostics[0]).toMatchObject({
    clause: 'count',
    message: expect.stringMatching(/^Postcondition failed/),
    counterexample: expect.any(Object),
  });
});

test('angle bracket casts cannot promise a generic string result to callers', async () => {
  const code = mirror.replace("text.replace('a', 'b') as T", "<T>text.replace('a', 'b')");
  const { verified, messages } = await check(`${code}
    export function wrong(): 'abc' { return mirror('abc'); }`);
  expect(verified).toEqual(['mirror']);
  expect(messages).toEqual([expect.stringContaining(provesNothing)]);
});

test('a result can retain a field of an unconstrained type parameter', async () => {
  const source = `interface R<T> { schema: T }
    /** @ensures same: Object.is(result.schema, route.schema) */
    export function f<T>(route: { schema: T }): R<T> { return route; }`;
  expect(await check(source)).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).diagnostics[0]).toMatchObject({
    message: expect.stringMatching(/^Postcondition failed/),
    clause: 'same',
    counterexample: expect.any(Object),
  });
});

test.each([
  ['x: { readonly a: T }', 'x.a'],
  ['{ a }: { a: T }', 'a'],
])('generic record %s keeps the NaN case', async (param, value) => {
  const source = `/** @ensures result */
 export function f<T>(${param}): boolean { return Object.is(${value},${value}); }`;
  expect(await check(source)).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(source.replace(`Object.is(${value},${value})`, `${value} === ${value}`))).messages).toEqual([
    'Postcondition failed',
  ]);
});

test('generic choices can return either input', async () => {
  const source = `/**
 * @ensures buffer !== undefined || result === text
 * @ensures buffer === undefined || result === buffer
 */
export function choose<T extends Uint8Array>(text: string, buffer?: T): string | T {
  return buffer ?? text;
}
/** @ensures value != null || Object.is(result,other) */
export function defaultTo<T, D>(value: T | null | undefined, other: D): T | D {
  return value ?? other;
}`;
  expect((await check(source)).messages).toEqual([]);
  expect(
    (await check(source.replace('result === text', 'result !== text').replace('Object.is', '!Object.is'))).verified,
  ).toEqual([]);
});

test('generic choices preserve NaN as a possible result', async () => {
  expect(
    (
      await check(`/** @ensures result === result */
  export function choose<T,D>(x:T|null,d:D):T|D {return x ?? d;}`)
    ).messages,
  ).toEqual(['Postcondition failed']);
});

test('generic unions as array elements and callback inputs', async () => {
  const source = `/** @ensures result.length === values.length */
export function filled<T, U>(values: readonly T[], value: U): Array<T | U> {
  return values.map(() => value);
}
/**
 * @pure mapper
 * @ensures result === (mapper(a) === mapper(b)) */
export function sameKey<T, U>(a: T, b: U, mapper: (value: T | U) => number): boolean {
  return mapper(a) === mapper(b);
}`;
  expect((await check(source)).messages).toEqual([]);
  expect(
    (
      await check(
        source.replace('result.length ===', 'result.length !==').replace('result === (mapper', 'result !== (mapper'),
      )
    ).verified,
  ).toEqual([]);
});

test('a checked caller cannot treat a generic key read as pure', async () => {
  const { verified, messages } = await check(`
    /** @ensures true */
    export function read<T extends object>(o: T, key: keyof T): T[keyof T] { return o[key]; }
    /** @ensures result */
    export function same<T extends { x: number, y: number }>(o: T): boolean {
      const before = o.x;
      const value = read(o, 'y');
      return Object.is(before, o.x);
    }
  `);
  expect(verified).toEqual(['read']);
  expect(messages).toEqual([
    'A generic key can select a getter with unknown effects. Pass the lookup result as a parameter',
  ]);
});

test('a generic array write still checks the index and refuses wider assignments', async () => {
  const source = 'export function clear<T>(values: T[], value: T): void { values[0] = value; }';
  expect((await check(source)).messages.join()).toContain('array index in bounds');
  expect((await check(source.replace('value: T', 'value: any'))).messages.join()).toContain(
    'Array parameter values is changed here',
  );
});
