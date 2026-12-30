import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, reviewContracts, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

// Scalars that can be null or undefined, in functions (#271).
const dir = resolve(mkdtempSync('nullable-scalars-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  const imports = "import { decreases, ensures, invariant, requires } from '@verifyscript/core';\n";
  const types = "import type { float32, int, uint8 } from '@verifyscript/core';\n";
  writeFileSync(file, extension === '.ts' ? imports + types + text : text);
  return file;
}
async function check(text: string, extension?: string, options?: Options) {
  const { verified, diagnostics } = await verify([fixture(text, extension)], options);
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}

test('verifies functions that take, hold and return missing values', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === null || result < 0 */
    export function firstNegative(xs: readonly int[]): int | null {
      for (let i = 0; i < xs.length; i++) if (xs[i] < 0) return xs[i];
      return null;
    }
    /** @ensures result <= 0 */
    export function caller(xs: readonly int[]): int {
      const n = firstNegative(xs);
      if (n !== null && n < -5) return n;
      return n ?? 0;
    }
    /** @ensures x == null || x !== x ? Object.is(result, d) : Object.is(result, x) */
    export function defaultTo(x: number | null | undefined, d: number): number { return x == null || x !== x ? d : x; }
    /** @ensures result === (x === null || x === undefined) */
    export function isNil(x: string | null | undefined): boolean { return x == null; }
    /** @ensures Object.is(result, y === undefined ? x : y) */
    export function optional(x: number, y?: number): number { return y ?? x; }
    /** @ensures Object.is(result, x) */
    export function omits(x: number): number { return optional(x); }
    /** @ensures (result === null) === (b === undefined)
     * @ensures b === undefined || result === b + 1n */
    export function next(b: bigint | undefined): bigint | null { return b === undefined ? null : b + 1n; }
    /** @ensures b === null || result === b */
    export function early(b: boolean | null): boolean { if (b === null) return false; return b; }
    export function byte(x: uint8 | null): uint8 | null { return x === null || x === 255 ? x : x + 1; }
    /** @ensures (result === undefined) === (x < 0) */
    export function falls(x: int): int | undefined { if (x >= 0) return x; }
    /** @ensures result === undefined */
    export function bare(x: int): int | undefined { if (x > 0) return; return undefined; }
    /** @ensures result === null || result > 3 */
    export function last(xs: readonly int[]): int | null {
      let best: int | null = null;
      for (const x of xs) { invariant(best === null || best > 3); if (x > 3) best = x; }
      return best;
    }
    /** @requires n >= 0
     * @decreases n
     * @ensures result === null || result === 7 */
    export function recursive(n: int): int | null { return n === 0 ? null : recursive(n - 1) ?? 7; }
    /** @ensures result === 0 || Object.is(result, x) */
    export function nullDefault(x: number | null = null): number { return x ?? 0; }
    /** @ensures result === 0 */
    export function usesDefault(): number { return nullDefault(); }
    export function below(xs: readonly int[], m: int | null): boolean { return xs.every((x) => m === null || x < m); }
    export function present(x: int | null): int { requires(x !== null); return x!; }
  `);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(17);
});

const values: Record<string, number | null | undefined> = { null: null, undefined, NaN, '-0': -0, 0: 0, 1: 1 };
const T = 'number | null | undefined';
type Value = number | null | undefined;
const operations: Record<string, [string, (x: Value, y: Value) => unknown]> = {
  strict: ['x === y', (x, y) => x === y],
  unequal: ['x !== y', (x, y) => x !== y],
  // oxlint-disable-next-line eqeqeq -- the operator under test
  loose: ['x == y', (x, y) => x == y],
  // oxlint-disable-next-line eqeqeq -- the operator under test
  looseUnequal: ['x != y', (x, y) => x != y],
  is: ['Object.is(x, y)', (x, y) => Object.is(x, y)],
  coalesce: ['x ?? y', (x, y) => x ?? y],
  finite: ['Number.isFinite(x) || Number.isNaN(y)', (x, y) => Number.isFinite(x) || Number.isNaN(y)],
};
const shown = (value: unknown) => (Object.is(value, -0) ? '-0' : String(value));

test.each(Object.entries(operations))('%s has the results of JavaScript', async (_, [text, run]) => {
  const names = Object.keys(values);
  const clauses = names.flatMap((a) =>
    names.map((b) => {
      const result = run(values[a], values[b]);
      const same = typeof result === 'boolean' ? `result === ${result}` : `Object.is(result, ${shown(result)})`;
      return `@ensures !(Object.is(x, ${a}) && Object.is(y, ${b})) || ${same}`;
    }),
  );
  const returns = text === 'x ?? y' ? T : 'boolean';
  const { verified, messages } = await check(
    `/** ${clauses.join('\n * ')} */\nexport function f(x: ${T}, y: ${T}): ${returns} { return ${text}; }`,
  );
  expect(messages).toEqual([]);
  expect(verified).toEqual(['f']);
});

// Each body breaks its contract for the inputs of the counterexample, in the checker and in Node.
test.each<[body: string, params: string, returns: string, ensures: string, counterexample: Record<string, string>]>([
  ['return x ?? 0;', 'x: number | null', 'number', 'Object.is(result, x)', { x: 'null' }],
  ['return x == null;', 'x: number | null | undefined', 'boolean', 'result === (x === null)', { x: 'undefined' }],
  ['return x === undefined;', 'x: number | null | undefined', 'boolean', 'result || x !== null', { x: 'null' }],
  ['return x;', 'x: string | null', 'string | null', 'result !== null', { x: 'null' }],
  ["return x === 'null';", 'x: string | null', 'boolean', '!result', { x: '"null"' }],
  ['return x === null ? -0 : x;', 'x: number | null', 'number', 'x !== null || Object.is(result, 0)', { x: 'null' }],
  [
    'return x ?? y;',
    'x: number | null, y?: number',
    'number | undefined',
    'y === undefined || result === y || x !== x',
    {},
  ],
  ['if (x > 0) return 1;', 'x: int', 'int | undefined', 'result === 1', {}],
  [
    'return x === y;',
    'x: number | null, y: number | null',
    'boolean',
    'result || x !== null || y === null',
    { x: 'null' },
  ],
])('%s does not verify for %s with %s and %s', async (body, params, returns, ensures, counterexample) => {
  const { verified, diagnostics } = await check(
    `/** @ensures ${ensures} */\nexport function f(${params}): ${returns} { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample }]);
  const names = params.split(',').map((p) => p.trim().split(/[?:]/)[0]!);
  const inputs = names.map((name) => diagnostics[0]!.counterexample![name] ?? 'undefined').join(', ');
  // The strings of a counterexample are JavaScript literals.
  const holds = new Function(
    `const f = (${names.join(', ')}) => { ${body} };
    return ((${names.join(', ')}) => { const result = f(${names.join(', ')}); return ${ensures}; })(${inputs});`,
  )();
  expect(holds).toBe(false);
});

test('a type with void admits undefined', async () => {
  const f = (type: string, returns: string, body: string, ensures: string) =>
    check(`/** @ensures ${ensures} */\nexport function f(x: ${type}): ${returns} { ${body} }`);
  const failed = { verified: [], messages: ['Postcondition failed'] };
  // f(undefined) breaks each contract, and TypeScript accepts the call.
  expect(await f('string | void', 'string | void', 'return x;', 'result !== undefined')).toMatchObject(failed);
  expect(await f('number | void', 'boolean', 'return x !== undefined;', 'result')).toMatchObject(failed);
  expect(await f('boolean | void', 'boolean', 'return x === true || x === false;', 'result')).toMatchObject(failed);
  expect(await f('string | void', 'string | void', 'return x;', 'result === x')).toMatchObject({ verified: ['f'] });
  expect(await f('{ readonly k: string | void }', 'boolean', 'return x.k === undefined;', '!result')).toMatchObject(
    failed,
  );
  expect(
    await f('readonly (string | void)[]', 'boolean', 'return x.length > 0 && x[0] === undefined;', '!result'),
  ).toMatchObject(failed);
});

test('proves what a type assertion or a type predicate claims', async () => {
  const { verified, diagnostics } = await check(`
    function isNumber(x: number | null): x is number { return true; }
    export function lies(x: number | null): number { if (isNumber(x)) return x; return 0; }
    export function asserted(x: number | null): number { return x!; }
    export function captured(xs: readonly int[], m: int | undefined): boolean { return xs.every((x) => x < m!); }
    export function late(x: int | null): int { let y: int | null = x; for (let i = 0; i < 3; i++) y = null; return y!; }`);
  expect(verified).toEqual(['isNumber']);
  expect(diagnostics.map((d) => d.message)).toEqual([
    'x can be null',
    'x can be null',
    'm can be undefined',
    'y can be null',
  ]);
  expect(diagnostics[0]!.counterexample).toEqual({ x: 'null' });
});

test('evaluates both operands and keeps numeric refinements', async () => {
  const { messages } = await check(`
    export function divides(x: bigint | null, y: bigint): boolean { return x === 1n / y; }
    export function grows(x: uint8 | null): uint8 | null { return x === null ? null : x + 1; }`);
  expect(messages).toEqual(['Division by zero', 'Return type invariant failed: uint8']);
});

const first = 'Compare it with null or undefined first';
test.each([
  ['x: unknown[][] | undefined', 'number', 'return 0;', 'string beside undefined, found an array'],
  ['x: number | null', 'string', 'return `${x}`;', first],
  ['x: number | null', 'number', 'requires((x ?? f(x)) > 0); return 0;', 'Calls inside contracts are unsupported'],
  ['x: number | null', 'number', 'return x as number;', 'as is supported only on a value of type unknown or any'],
  ['x: number | null', 'number', 'let y = null; return 0;', 'Declare the type of a local that starts without a value'],
  ['xs: readonly int[]', 'int', 'return xs.reduce((a: int | null, x) => x, null) ?? 0;', 'accumulator of reduce'],
])('rejects %s with result %s in %s', async (params, returns, body, message) => {
  const { verified, messages } = await check(`export function f(${params}): ${returns} { ${body} }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('points at the type that admits a missing value', async () => {
  const { diagnostics } = await check('export function f(x: number, y: unknown[][] | null): number { return x; }');
  expect(diagnostics).toMatchObject([{ line: 3, column: 33 }]);
});

const javascript = `
/**
 * @param {number | null} x
 * @param {number} [y]
 * @returns {number | undefined}
 * @ensures x === null || Object.is(result, x)
 */
export function either(x, y) { return x ?? y; }
/**
 * @param {?int} x
 * @param {int=} y
 * @returns {int}
 * @ensures result === 0 || result === x || result === y
 */
export function sum(x, y) { return x ?? y ?? 0; }
`;
test.each<Options>([{}, { isolated: true }, { inlineCalls: true }])('checks JSDoc types with %o', async (options) => {
  const { verified, messages } = await check(javascript, '.js', options);
  expect(messages).toEqual([]);
  expect(verified).toEqual(['either', 'sum']);
});

test('checked exports accept what the type admits', async () => {
  const file = fixture(
    `export function f(x: int | null, s: string | undefined, y?: int): int | null
  requires x !== null || s === undefined;
  requires y == null || y > 0;
  ensures result === null || result === x;
{ return x; }`,
    '.vts',
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { javascript: code, declarations } = outputs[0]!;
  expect(declarations).toContain('@param {int} [y]');
  const { f } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(code));
  expect(f(null, undefined)).toBe(null);
  expect(f(3, 'a', 2)).toBe(3);
  expect(() => f(undefined, undefined)).toThrow('invalid argument x');
  expect(() => f(1, null)).toThrow('invalid argument s');
  expect(() => f(1, 'a', null)).toThrow('invalid argument y');
  expect(() => f(1, 'a', -1)).toThrow('precondition failed');
  expect(() => f(null, 'a')).toThrow('precondition failed');
});

test('compiled contracts keep the refinement of an optional parameter', async () => {
  const file = fixture(
    `type Positive = bigint where positive;
spec function positive(x: bigint): boolean { return x > 0n; }
export function f(x?: Positive): bigint ensures result > 0n; { return x ?? 1n; }`,
    '.vts',
  );
  const { outputs, diagnostics } = await compile([file], {});
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.declarations).toContain('@param {bigint} [x]');
  expect(outputs[0]!.declarations).toContain('@requires x === undefined || (x > 0n)');
  expect(await check(outputs[0]!.javascript, '.js')).toMatchObject({ verified: ['f'], messages: [] });
});

// A definition replaces the call, so a changed number type or an argument that cannot be narrowed has no JSDoc form.
const half = `spec function half(x: float64 | null, y: float64): boolean { return x === null || x !== y; }
spec function chain(x: int | null | undefined): boolean { return x === undefined || half(x, 0.25); }
spec function next(x: int): boolean { return x !== 7; }
`;
const compiled = (code: string) => compile([fixture(half + 'export function f' + code, '.vts')], {});
const conversion = 'A conversion to float64|null has no JSDoc form';
const named = 'An argument that can be null or undefined has a JSDoc form only as a name';
test.each([
  ['(x: int | null): int requires half(x, 0.25); { return 0; }', conversion],
  ['(x: int | null | undefined): int requires x === undefined || half(x, 0.25); { return 0; }', conversion],
  ['(x: int | null | undefined): int requires chain(x); { return 0; }', conversion],
  // Two names with different sorts.
  ['(y: int | null, x: float64 | null): int requires half(x, 0.25) && half(y, 0.25); { return 0; }', conversion],
  ['(x: float64 | null): int | null ensures half(result, 0.25); { return null; }', conversion],
  ['(b: boolean, x: int): int requires half(b ? x : null, 0.25); { return 0; }', named],
  ['(x: int | null): int requires half(null, 0.25); { return 0; }', named],
])('has no JSDoc form for %s', async (code, message) => {
  expect((await compiled(code)).diagnostics.map((d) => d.message)).toEqual([message]);
});

test.each([
  ['(x: float64 | null): int requires half(x, 0.25); { return 0; }', '(x === null || x !== 0.25)'],
  [
    '(x: int | null): float64 | null ensures half(result, 0.25); { return null; }',
    '(result === null || result !== 0.25)',
  ],
  [
    '(x: float64 | null): int requires forall(0, 3, (x: int) => half(x, 0.25)); { return 0; }',
    'forall(0, 3, (x) => (((x) * 1.0) === null || ((x) * 1.0) !== 0.25))',
  ],
  ['(x: int | null): int requires x === null || next(x); { return 0; }', 'x === null || (x !== 7)'],
  ['(x: int | null): int requires x !== null; requires x! > 0; { return 0; }', 'x! > 0'],
  [
    '(x: int | null, xs: readonly float64[]): int requires xs.every((x) => half(x, 0.25)); { return 0; }',
    'xs.every((x) => (x === null || x !== 0.25))',
  ],
  // Only null is added, so the argument is not converted.
  ['(x: float64): int requires half(-x, 0.25); { return 0; }', '((-x) === null || (-x) !== 0.25)'],
  ['(x: float64): int requires half(x > 0.5 ? 1.5 : x, 0.25); { return 0; }', '((x > 0.5 ? 1.5 : x) === null ||'],
  [
    '(xs: readonly float64[]): int requires xs.length > 0 && half(xs[0], 0.25); { return 0; }',
    '((xs[0]) === null || (xs[0]) !== 0.25)',
  ],
  ['(x: int): int requires x < 9 && half(x + 1, 0.25); { return 0; }', '(((x + 1) * 1.0) === null ||'],
])('compiled contracts keep the meaning of %s', async (code, clause) => {
  const { outputs, diagnostics } = await compiled(code);
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.javascript).toContain(clause);
  expect(await check(outputs[0]!.javascript, '.js')).toMatchObject({ verified: ['f'], messages: [] });
});

test('a clause of a JavaScript file can exclude null with !', async () => {
  const clause =
    '/** @param {number | null} x\n * @returns {number}\n * @requires x !== null\n * @requires x! > 0 */\n';
  const f = (body: string) => check(`${clause}export function f(x) { return ${body}; }`, '.js');
  expect(await f('1')).toMatchObject({ verified: ['f'], messages: [] });
  expect((await f('x!')).messages).toEqual([expect.stringMatching(/^TS8013/)]);
  const { messages } = await check(
    clause.replace(/ \* @requires x !== null\n/, '') + 'export function f(x) { return 1; }',
    '.js',
  );
  expect(messages).toEqual(['x can be null']);
});

test('a call that can throw keeps a missing result', async () => {
  const { verified, messages } = await check(`
    /** @ensures result === null || result > 0 */
    export function may(x: int): int | null { if (x < 0) throw new RangeError('negative'); return x === 0 ? null : x; }
    /** @ensures result >= 1 */
    export function use(x: int): int { return may(x) ?? 1; }
    /** @ensures x !== null && Object.is(result, x) */
    export function guard(x: number | null): number { if (x === null) throw new TypeError(\`Got \${x}\`); return x; }
    /** @ensures x > 0 && result === undefined */
    export function bare(x: int): int | undefined { if (x > 0) return; throw new RangeError(); }
    export function asserted(x: int): int { return may(x)!; }
    /** @ensures result === 1 */
    export function falls(x: int): int | undefined { if (x > 5) throw new Error(); if (x > 0) return 1; }
    export function wrongGuard(x?: number | null): number { if (x === null) throw new Error(); return x!; }`);
  expect(verified).toEqual(['may', 'use', 'guard', 'bare']);
  expect(messages).toEqual(['The value can be null', 'Postcondition failed', 'The value can be undefined']);
});

test('assertions and invariants in comments prove that a value is there', async () => {
  const loop = (invariant: string, body: string) =>
    `let best: int | null = 9;
/** @invariant i >= 0 && ${invariant} */
for (let i = 0; i < xs.length; i++) { ${body} } return best;`;
  const { verified, messages } = await check(`
    export function states(x: int | null): int {
      const y = x ?? 0;
      /** @assert x !== null || y === 0 */
      return y;
    }
    export function wrong(x: int | null): int {
      /** @assert x !== null */
      return 0;
    }
    export function bang(x: int | null): int {
      /** @assert x! > 0 || x! <= 0 */
      return 0;
    }
    export function keeps(xs: readonly int[]): int | null { ${loop('(best === null || best > 3)', 'best = xs[i] > 3 ? xs[i] : null;')} }
    export function loses(xs: readonly int[]): int | null { ${loop('best! > 3', 'best = null;')} }`);
  expect(verified).toEqual(['states', 'keeps']);
  expect(messages).toEqual(['Assertion failed', 'x can be null', 'best can be null']);
});

const looped = (type: string, start: string, invariant: string, body: string, end = 'x', test = 'i < 3') =>
  `export function f(n: int) {
  let x: ${type} = ${start};
  let y: int | null = 1;
  /**
   * @invariant 0 <= i && i <= 3 && ${invariant}
   * @decreases 3 - i
   */
  for (let i: int = 0; ${test}; i++) { ${body} }
  return ${end};
}`;
const ensured = (ensures: string, text: string) =>
  `/** @ensures ${ensures} */\n${text.replace('(n: int)', '(n: int): int')}`;
const maybe = 'int | undefined';

test.each([
  ['a comparison of the value', 'result >= 1', maybe, '1', 'x >= 1', 'x = 2;'],
  ['the values it can have', 'result <= 2', maybe, '1', '(x === 1 || x === 2)', 'x = 2;'],
  ['a comparison with undefined', 'true', maybe, '1', 'x !== undefined', 'x = 2;'],
  ['a comparison with null', 'true', 'int | null', '1', 'x !== null', 'x = 2;'],
  ['a repaired value', 'result >= 1', maybe, '1', 'x >= 1', 'x = undefined; if (i === n) { x = 5; continue; } x = 2;'],
  [
    'a break without the value',
    'result >= 0',
    maybe,
    '1',
    'x >= 1',
    'if (i === n) { x = undefined; break; } x = 2;',
    'x ?? 0',
  ],
  ['two locals', 'result > 1', maybe, '1', 'x >= 1 && x <= 3 && y >= 1 && y <= 3', 'x = 3; y = 2;', 'x + y'],
  [
    'a missing value',
    'result === 0',
    maybe,
    'undefined',
    'x === undefined',
    'x = undefined;',
    'x === undefined ? 0 : 1',
  ],
  // TypeScript gives x the type that it has after the test, but the invariant holds before the test too.
  [
    'the test of the loop',
    'true',
    maybe,
    'n',
    '(x === undefined || x === n)',
    'if (i === 1) x = undefined;',
    'x ?? 0',
    'x !== undefined && i < 3',
  ],
])('an invariant keeps %s', async (_, ensures, type, start, invariant, body, end?: string, loopTest?: string) => {
  const text = ensured(ensures, looped(type, start, invariant, body, end, loopTest));
  expect(await check(text)).toMatchObject({ verified: ['f'], messages: [] });
});

// Each function returns null or undefined for the argument 1.
test.each([
  [maybe, '1', 'x >= 1', 'if (i === n) { x = undefined; break; } x = 2;', 'x can be undefined'],
  [
    maybe,
    '1',
    'x !== undefined',
    'x = 2; if (i >= n) { x = undefined; continue; }',
    'Loop invariant not preserved at continue',
  ],
  [maybe, '1', 'x === 1', 'x = undefined;', 'Loop invariant not preserved'],
  [maybe, '1', 'x! >= 1', 'x = undefined;', 'x can be undefined'],
  [maybe, '1', '(i === 3 || x! >= 1)', 'x = i === 2 ? undefined : 2;', 'x can be undefined'],
  ['int | null | undefined', '1', 'x !== undefined', 'x = null;', 'The value can be null'],
  ['int | null | undefined', '1', 'x !== null', 'x = undefined;', 'The value can be undefined'],
  // TypeScript narrows x in the invariant, which is also checked before the test.
  [maybe, 'n > 5 ? 1 : undefined', 'x >= 1', '', 'x can be undefined', 'x !== undefined && i < 3'],
])(
  'an invariant about %s = %s does not hide a missing value: %s, %s',
  async (type, start, invariant, body, message, loopTest?: string) => {
    const source = looped(type, start, invariant, body, 'x!', loopTest);
    const { verified, messages } = await check(ensured('true', source));
    expect(verified).toEqual([]);
    expect(messages).toEqual([message]);
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const f = new Function(`${outputText.replace('export ', '')} return f;`)();
    expect(f(1) ?? null).toBeNull();
  },
);

test.each([
  '(x && y) > 0',
  '-(x && y) < 0',
  '((x && y) && y) > 0',
  '((x && y) || 1) > 0',
  '(x || 1) > 0',
  '(x ?? 1) > 0',
  '(b ? x : 1) > 0',
  'Math.abs(x && y) > 0',
  "`${b ? i && 1 : 2}` !== 'a'",
  '(i && 1) + 1 > 0 && xs[i && 0] > 0',
  'flag && b',
])('a clause uses the value of %s after a test', async (claim) => {
  const f = (test: string) =>
    check(`/** @requires ${test}x !== undefined && ${claim} */
export function f(x: number | null | undefined, y: number, b: boolean, i: int | null, flag: boolean | null, xs: readonly int[]): number { return y; }`);
  expect(await f('i !== null && i === 0 && xs.length > 0 && flag !== null && x !== null && ')).toMatchObject({
    verified: ['f'],
    messages: [],
  });
});

test('an operator in an invariant does not hide a missing value', async () => {
  const text = (body: string) => ensured('true', looped(maybe, '1', 'x !== undefined && (x && 5) > 0', body, 'x!'));
  expect(await check(text('x = 2;'))).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(text('x = 2; if (i >= n) x = undefined;'))).messages).toEqual(['Loop invariant not preserved']);
  expect((await check(text('x = 2; if (i >= n) { x = undefined; break; }'))).messages).toEqual(['x can be undefined']);
});

test('an assertion about a narrowed local reads its real value', async () => {
  const assertion = (claim: string) =>
    check(`export function f(n: int): int { let x: int | undefined = n; x = undefined;
/** @assert ${claim} */
return 1; }`);
  expect(await assertion('x === undefined')).toMatchObject({ verified: ['f'], messages: [] });
  expect((await assertion('x !== undefined')).messages).toEqual(['Assertion failed']);
});

test('array methods take only values that are there', async () => {
  const { verified, messages } = await check(`
    export function position(xs: readonly number[], x?: number): number { return x === undefined ? -1 : xs.indexOf(x); }
    export function append(xs: readonly int[], x: int | null): readonly int[] { if (x === null) return xs; return [...xs, x]; }
    export function from(xs: readonly int[], start?: int): readonly int[] { return xs.slice(start ?? 0); }
    export function a(xs: readonly number[], x: number | null): boolean { return xs.includes(x!); }
    export function b(xs: readonly int[], x: int | null): readonly int[] { return [...xs, x!]; }
    export function c(xs: readonly int[], end?: int): readonly int[] { return xs.slice(0, end!); }
    export function d(xs: readonly int[], end?: int): readonly int[] { return xs.slice(0, end); }`);
  expect(verified).toEqual(['position', 'append', 'from']);
  expect(messages.toSorted()).toEqual([
    'Expected number, got number|undefined. Compare it with null or undefined first',
    'end can be undefined',
    'x can be null',
    'x can be null',
  ]);
});

test('generated tests pass missing values', async () => {
  const file = fixture(
    `/** @param {number | null} x
 * @param {string | undefined} s
 * @returns {number | null}
 * @ensures result !== null */
export function f(x, s) { return s === undefined ? x : 1; }`,
    '.js',
  );
  const output = join(dir, 'generated.test.mjs');
  const { tests } = await verifyWithTests([file], output);
  expect(tests).toContain('f(null, undefined)');
  writeFileSync(output, tests!);
  const run = spawnSync(process.execPath, ['--test', output], { encoding: 'utf8' });
  expect(run.status).toBe(1);
  expect(run.stdout).toContain('AssertionError');
});

test('review tries missing values', async () => {
  const file = fixture(
    'function f(x: int | null): int | null ensures result === null || result === x; { return x; }',
    '.vts',
  );
  const { review } = await reviewContracts([file]);
  expect(review.map(({ replacement, status }) => [replacement, status])).toEqual([
    ['null', 'allowed'],
    ['0', 'rejected'],
    ['1', 'rejected'],
    ['x', 'equivalent'],
  ]);
});

test('a nullable set result admits null but a required set does not', async () => {
  const code = (result: string) => `export function f(x: number | null): ${result} { return null; }`;
  expect((await check(code('ReadonlySet<number> | null'))).verified).toEqual(['f']);
  expect((await check(code('ReadonlySet<number>'))).verified).toEqual([]);
});
