import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-callbacks-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string, extension = 'vts') {
  const file = join(dir, `callbacks${count++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string, extension = 'vts') =>
  verify([write(source, extension)], { numericMode: 'safe-integer' });
const messages = async (source: string) => (await check(source)).diagnostics.map((d) => d.message);
const messagesTs = async (source: string) => (await check(source, 'ts')).diagnostics.map((d) => d.message);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

// A small deterministic generator for differential runs.
function random(givenSeed: number) {
  let seed = givenSeed;
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const positive = `
export function allPositive(xs: readonly number[]): boolean
  ensures result === forall(0, xs.length, i => xs[i] > 0);
  ensures xs.length > 0 || result;
{ return xs.every(x => x > 0); }

export function anyZero(xs: readonly bigint[]): boolean
  ensures result === exists(0, xs.length, i => xs[i] === 0n);
  ensures xs.length > 0 || !result;
{ return xs.some((x) => x === 0n); }

export function firstNegative(xs: readonly number[]): number
  ensures -1 <= result && result < xs.length;
  ensures result === -1 || xs[result] < 0;
  ensures forall(0, result === -1 ? xs.length : result, i => xs[i] >= 0);
{ return xs.findIndex(x => x < 0); }

export function sorted(xs: readonly number[]): boolean
  ensures result === forall(1, xs.length, i => xs[i - 1] <= xs[i]);
{ return xs.every((x, i) => i === 0 || xs[i - 1] <= x); }

export function shift(xs: readonly bigint[], k: bigint): readonly bigint[]
  ensures result.length === xs.length;
  ensures result.every((y, i) => y - xs[i] === k);
{
  const ys = xs.map((x) => x + k);
  return ys;
}

export function doubled(xs: readonly number[]): readonly number[]
  requires xs.every(x => -1000000 <= x && x <= 1000000);
  ensures result.length === xs.length;
  ensures forall(0, xs.length, i => result[i] === 2 * xs[i]);
{ return xs.map(x => 2 * x); }

export function evens(xs: readonly bigint[]): boolean
  ensures result;
{
  const ys = xs.map(x => x * 2n);
  return ys.every(y => y % 2n === 0n);
}

export function pair(a: number): readonly number[]
  requires a < 100;
  ensures result.length === 2 && result[0] === a && result[1] === a + 1;
{ return [a, a + 1]; }

export function negateIf(xs: readonly bigint[], c: boolean): readonly bigint[]
  ensures result.length === xs.length;
  ensures forall(0, xs.length, i => c ? result[i] === -xs[i] : result[i] === xs[i]);
{
  if (c) return xs.map(x => -x);
  return xs;
}

export function firstPositiveOrZero(xs: readonly number[]): number
  ensures result >= 0;
{
  const k = xs.findIndex(x => x > 0);
  if (k < 0) return 0;
  return xs[k];
}

export function halfFirst(xs: readonly bigint[]): bigint
  requires xs.length > 0;
  ensures result === xs[0] / 2n;
{
  const ys = halves(xs);
  return ys[0];
}

export function halves(xs: readonly bigint[]): readonly bigint[]
  ensures result.length === xs.length;
  ensures forall(0, xs.length, i => result[i] === xs[i] / 2n);
{ return xs.map(x => x / 2n); }
`;

test('proves every, some, findIndex and map against exact quantified specifications', async () => {
  const report = await check(positive);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(12);
}, 60_000);

test('runs the emitted code on random inputs and agrees with each guarantee', async () => {
  const report = await compile([write(positive)], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  // Contracts are erased. The callbacks ship unchanged.
  expect(report.outputs[0].javascript).toContain('return xs.every(x => x > 0);');
  expect(report.outputs[0].declarations).toContain('readonly bigint[]');
  const m = await execute(report.outputs[0].javascript);
  const next = random(7);
  const small = () => Math.floor(next() * 7) - 3;
  for (let round = 0; round < 300; round++) {
    const xs = Array.from({ length: Math.floor(next() * 5) }, small);
    const bs = xs.map(BigInt);
    const k = BigInt(small());
    expect(m.allPositive(xs)).toBe(xs.length === 0 || Math.min(...xs) > 0);
    expect(m.anyZero(bs)).toBe(bs.includes(0n));
    const first = m.firstNegative(xs);
    expect(first === -1 ? xs.every((x) => x >= 0) : xs[first] < 0 && xs.slice(0, first).every((x) => x >= 0)).toBe(
      true,
    );
    expect(m.sorted(xs)).toBe(xs.every((x, i) => i === 0 || xs[i - 1] <= x));
    expect(m.shift(bs, k)).toEqual(bs.map((x) => x + k));
    expect(m.doubled(xs)).toEqual(xs.map((x) => 2 * x));
    expect(m.evens(bs)).toBe(true);
    expect(m.negateIf(bs, k > 0n)).toEqual(k > 0n ? bs.map((x) => -x) : bs);
    expect(m.firstPositiveOrZero(xs)).toBeGreaterThanOrEqual(0);
    expect(m.halves(bs)).toEqual(bs.map((x) => x / 2n));
  }
}, 60_000);

// Each claim below would pass if the encoding got the empty array, the first
// match, the map length or a callback obligation wrong. Node confirms each
// failure on a concrete input.
test.each([
  ['every is true on an empty array', 'boolean', 'ensures !result || xs.length > 0;', 'xs.every(x => x > 0)', []],
  ['some is false on an empty array', 'boolean', 'ensures xs.length > 0 || result;', 'xs.some(x => x > 0)', []],
  ['findIndex returns -1 without a match', 'number', 'ensures result >= 0;', 'xs.findIndex(x => x > 0)', []],
  [
    'findIndex returns the first match',
    'number',
    'ensures result === -1 || forall(result + 1, xs.length, i => xs[i] <= 0);',
    'xs.findIndex(x => x > 0)',
    [1, 1],
  ],
  [
    'every visits every element',
    'boolean',
    'ensures result === (xs.length === 0 || xs[0] > 0);',
    'xs.every(x => x > 0)',
    [1, -1],
  ],
  [
    'some does not stop at the first element',
    'boolean',
    'ensures result === (xs.length > 0 && xs[0] > 0);',
    'xs.some(x => x > 0)',
    [0, 1],
  ],
])(
  'rejects a wrong claim: %s',
  async (_, sort, clause, body, input) => {
    const source = `export function f(xs: readonly number[]): ${sort}\n  ${clause}\n{ return ${body}; }`;
    expect(await messages(source)).toEqual(['Postcondition failed']);
    const { f } = await execute(`export function f(xs) { return ${body}; }`);
    const result = f(input);
    const xs = input as number[];
    const holds: Record<string, boolean> = {
      'every is true on an empty array': !result || xs.length > 0,
      'some is false on an empty array': xs.length > 0 || result,
      'findIndex returns -1 without a match': result >= 0,
      'findIndex returns the first match': result === -1 || xs.slice(result + 1).every((x) => x <= 0),
      'every visits every element': result === (xs.length === 0 || xs[0] > 0),
      'some does not stop at the first element': result === (xs.length > 0 && xs[0] > 0),
    };
    expect(holds[_]).toBe(false);
  },
  30_000,
);

test('rejects wrong map lengths and elements', async () => {
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[]
      ensures result.length > 0;
    { return xs.map(x => x); }`),
  ).toEqual(['Postcondition failed']);
  expect(
    await messages(`export function f(xs: readonly bigint[]): readonly bigint[]
      ensures forall(0, xs.length, i => result[i] === xs[i]);
    { return xs.map((x, i) => i === 0 ? x : x + 1n); }`),
  ).toEqual(['Postcondition failed']);
  expect(
    await messages(`export function f(xs: readonly bigint[]): bigint
      requires xs.length > 0;
    { const ys = xs.map(x => x); return ys[1]; }`),
  ).toEqual(['Array index out of bounds']);
}, 30_000);

const refined = (body: string) =>
  check(
    `/**
 * @param {readonly uint8[]} xs
 * @returns {readonly uint8[]}
 */
export function f(xs) { return ${body}; }`,
    'js',
  );

test('checks callback obligations at every index', async () => {
  // Overflow in a map element, even though no contract mentions the result.
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[] { return xs.map(x => x * 2); }`),
  ).toEqual(['Unsafe integer arithmetic']);
  expect(
    await messages(`export function f(xs: readonly number[]): boolean { return xs.every(x => x + 1 > 0); }`),
  ).toEqual(['Unsafe integer arithmetic']);
  expect(
    await messages(`export function f(xs: readonly number[]): boolean { return xs.every((x, i) => xs[i + 1] >= x); }`),
  ).toEqual(['Array index out of bounds']);
  expect(
    await messages(`export function f(xs: readonly bigint[]): number { return xs.findIndex(x => 10n / x > 1n); }`),
  ).toEqual(['Division by zero']);
  // Elements after a short-circuit are still checked: a conservative choice.
  expect(
    await messages(
      `export function f(xs: readonly bigint[]): boolean { return xs.some(x => x === 0n || 10n / x > 1n); }`,
    ),
  ).toEqual([]);
  // Refinement element types on array results are checked for every element.
  expect((await refined('xs.map((x) => x + 1)')).diagnostics.map((d) => d.message)).toEqual([
    'Return type invariant failed: uint8[]',
  ]);
  expect((await refined('xs.map((x) => (x + 1) % 256)')).diagnostics).toEqual([]);
}, 30_000);

test('pure callback blocks preserve control flow and initializer checks', async () => {
  expect(
    await messagesTs(`
    export function f(xs: readonly bigint[]): boolean {
      return xs.every(x => { const y = x + 1n; if (y > 0n) return true; return y <= 0n; });
    }`),
  ).toEqual([]);
  expect(
    await messagesTs(`
    export function f(xs: readonly bigint[]): boolean {
      return xs.some(x => { const unused = 1n / x; return true; });
    }`),
  ).toEqual(['Division by zero']);
  expect(
    await messagesTs(`
    export function f(xs: readonly bigint[]): boolean {
      return xs.every(x => { if (x === 0n) return true; const y = 1n / x; return y === y; });
    }`),
  ).toEqual([]);
  expect(
    await messagesTs(`
    export function f(xs: readonly bigint[]): bigint {
      return xs.reduce((acc, x) => { const y = x + 1n; if (x > 0n) return acc + y; return acc; }, 0n);
    }`),
  ).toEqual([]);
  for (const method of ['every', 'some', 'findIndex', 'filter', 'map']) {
    const sort =
      method === 'map' || method === 'filter' ? 'readonly bigint[]' : method === 'findIndex' ? 'number' : 'boolean';
    const result = method === 'map' ? 'y' : 'y > 0n';
    expect(
      await messagesTs(`export function f(xs: readonly bigint[]): ${sort} {
      return xs.${method}(x => { const y = x + 1n; if (x > 0n) return ${result}; return ${result}; });
    }`),
      method,
    ).toEqual([]);
  }
  expect(
    await messagesTs(`
    import { ensures } from '@verifyscript/core';
    export function f(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r); return xs.some(x => { const y = x; return y > 0n; });
    }`),
  ).toEqual(['Postcondition failed']);
  expect(
    await messagesTs(`
    export function f(xs: readonly bigint[]): boolean {
      let n = 0n; return xs.every(x => { n = x; return true; });
    }`),
  ).toEqual(['Unsupported statement or write in array callback: n = x']);
}, 30_000);

test('callback locals evaluate once and do not duplicate the continuation', async () => {
  const source = `
    import { ensures, forall } from '@verifyscript/core';
    export function f(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r === forall(0, xs.length, i => xs[i] >= 0n));
      return xs.every(x => {
        const a: bigint = x, b = a, c = b, d = c, e = d, f = e, g = f;
        return g >= 0n;
      });
    }`;
  expect(await messagesTs(source)).toEqual([]);
  expect(
    await messagesTs(`export function f(xs: readonly bigint[]): boolean {
    return xs.every(x => { const a = x, b = a, c = b, d = c, e = d, f = e, g = f, h = 1n / g; return true; });
  }`),
  ).toEqual(['Division by zero']);
  expect(
    await messagesTs(`export function f(xs: readonly bigint[], __rts_callback_1: bigint): boolean {
      return xs.every(x => { const a: bigint = x; return a >= __rts_callback_1; });
    }`),
  ).toEqual([]);
}, 30_000);

test('callback local refinements are checked on every reachable element', async () => {
  const prefix = `import { type uint8, type int, type NormalizedFloat } from '@verifyscript/core';`;
  expect(
    await messagesTs(`${prefix}
    export function f(xs: readonly int[]): boolean {
      return xs.every(x => { if (x < 0 || x > 255) return true; const y: uint8 = x; return y >= 0; });
    }`),
  ).toEqual([]);
  expect(
    await messagesTs(`${prefix}
    export function f(xs: readonly int[]): boolean {
      return xs.every(x => { const y: uint8 = x; return true; });
    }`),
  ).toEqual(['Type invariant failed: uint8']);
  const unsafeInt = await verify(
    [
      write(
        `${prefix}
    export function f(xs: readonly number[]): boolean {
      return xs.every(x => { const y: int = x; return true; });
    }`,
        'ts',
      ),
    ],
    { numericMode: 'mixed' },
  );
  expect(unsafeInt.diagnostics.map((d) => d.message)).toContain('Conversion to int requires a safe integer');
  const normalized = await verify(
    [
      write(
        `${prefix}
    export function f(xs: readonly number[]): boolean {
      return xs.every(x => { const y: NormalizedFloat = x; return true; });
    }`,
        'ts',
      ),
    ],
    { numericMode: 'mixed' },
  );
  expect(normalized.diagnostics.map((d) => d.message)).toContain('Type invariant failed: NormalizedFloat');
  const guardedFloat = await verify(
    [
      write(
        `${prefix}
      export function f(xs: readonly number[]): boolean {
        return xs.every(x => { if (!(x >= 0 && x <= 1)) return true; const y: NormalizedFloat = x; return y <= 1; });
      }`,
        'ts',
      ),
    ],
    { numericMode: 'mixed' },
  );
  expect(guardedFloat.diagnostics).toEqual([]);
  for (const method of ['some', 'findIndex', 'filter', 'map', 'reduce']) {
    const sort =
      method === 'map' || method === 'filter'
        ? 'readonly int[]'
        : method === 'findIndex' || method === 'reduce'
          ? 'int'
          : 'boolean';
    const call =
      method === 'reduce'
        ? 'xs.reduce((a, x) => { const y: uint8 = x; return a; }, 0)'
        : `xs.${method}(x => { const y: uint8 = x; return ${method === 'map' ? 'y' : 'true'}; })`;
    expect(
      await messagesTs(`${prefix} export function f(xs: readonly int[]): ${sort} { return ${call}; }`),
      method,
    ).toContain('Type invariant failed: uint8');
  }
}, 30_000);

test('string locals in callbacks preserve control flow and reject false guarantees', async () => {
  const file = write(
    `
    import { ensures } from '@verifyscript/core';
    export function classified(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r === xs.every(x => x >= 0n));
      return xs.every(x => { const label: string = x >= 0n ? 'yes' : 'no'; return label === 'yes'; });
    }
    export function wrong(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r);
      return xs.some(x => { const label = x >= 0n ? 'yes' : 'no'; return label === 'yes'; });
    }`,
    'ts',
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['classified']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  expect(
    await messagesTs(`export function f(xs: readonly number[]): boolean {
      return xs.every(x => { const unused = 'a'[x]; return true; });
    }`),
  ).toEqual(['String index out of bounds']);
});

test('string callback locals execute correctly in emitted code and checked guards', async () => {
  const file = write(`
    export function accepted(xs: readonly bigint[]): boolean
      requires xs.every(x => x >= 0n);
    { return xs.every(x => { const label = x >= 0n ? 'yes' : 'no'; return label === 'yes'; }); }`);
  const report = await compile([file], { numericMode: 'safe-integer', checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  const { accepted } = await execute(report.outputs[0].javascript);
  expect(accepted([0n, 3n])).toBe(true);
  expect(() => accepted([-1n])).toThrow('precondition failed');
});

test('counterexample test generation remains valid with string callback locals', async () => {
  const file = write(
    `/** @param {readonly bigint[]} xs
 * @returns {boolean}
 * @ensures result
 */
export function wrong(xs) {
  return xs.some(x => { const label = x >= 0n ? 'yes' : 'no'; return label === 'yes'; });
}`,
    'js',
  );
  const report = await verifyWithTests([file], join(dir, 'generated.test.js'), { numericMode: 'safe-integer' });
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  expect(report.generation.generated).toBe(0);
  expect(report.tests).toBeUndefined();
});

test('callback blocks reject unsupported control flow and bindings', async () => {
  const cases: [string, string][] = [
    ['if (x > 0n) return true;', 'Array callback must return a value on every path'],
    ['const { length } = xs; return true;', 'Array callback locals need a simple const initializer'],
    [
      'const n: "x" = "x"; return true;',
      'Array callback locals support only primitive or built-in numeric annotations',
    ],
    ['let y = x; return true;', 'Array callbacks support only const declarations, if statements and returns'],
    ['while (x > 0n) {} return true;', 'Array callbacks support only const declarations, if statements and returns'],
    [Array(9).fill('if (x > 0n) return true;').join(' ') + ' return false;', 'Array callback has too many branches'],
  ];
  for (const [body, message] of cases) {
    expect(
      await messagesTs(`export function f(xs: readonly bigint[]): boolean {
      return xs.every(x => { ${body} });
    }`),
      body,
    ).toEqual([message]);
  }
}, 30_000);

test('callback branches combine integer and floating results', async () => {
  const file = write(
    `
    import { type float64 } from '@verifyscript/core';
    export function f(xs: readonly float64[]): readonly float64[] {
      return xs.map(x => { if (x > 0) return 1; else return x; });
    }`,
    'ts',
  );
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
});

test('callback locals preserve typed boolean conditions and branch scope', async () => {
  const file = write(
    `
    import { ensures } from '@verifyscript/core';
    export function f(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === xs.every(x => x >= 0));
      return xs.every(x => {
        const ok: boolean = x >= 0;
        if (ok) { const value: number = x; return value >= 0; }
        else { const value: number = x; return value >= 0; }
      });
    }`,
    'ts',
  );
  const report = await verify([file], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
});

test('callback locals can shadow scalar parameters only in their lexical block', async () => {
  const source = `
    import { ensures, requires } from '@verifyscript/core';
    export function outer(xs: readonly bigint[], n: bigint): boolean {
      requires(n === 7n);
      ensures((r: boolean) => r);
      return xs.every(x => { if (x > 0n) { const n = 0n; return n === 0n; } return n === 7n; });
    }
    export function parameter(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r === xs.every(x => x >= 0n));
      return xs.every(x => { if (x > 0n) { const x = 5n; if (x !== 5n) return false; } return x >= 0n; });
    }
    export function wrong(xs: readonly bigint[]): boolean {
      ensures((r: boolean) => r);
      return xs.every(x => { if (x > 0n) { const x = 5n; if (x !== 5n) return false; } return x > 0n; });
    }`;
  const report = await check(source, 'ts');
  expect(report.verified).toEqual(['outer', 'parameter']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
}, 30_000);

test('string callback locals shadow scalars without hiding captures after a block', async () => {
  const source = `
    import { ensures, requires } from '@verifyscript/core';
    export function capture(xs: readonly string[], text: string): boolean {
      requires(text === 'outer');
      ensures((r: boolean) => r);
      return xs.every(x => { if (x.length > 0) { const text: string = 'inner'; return text.length === 5; } return text === 'outer'; });
    }
    export function parameter(xs: readonly string[]): boolean {
      ensures((r: boolean) => r === xs.every(x => x.length > 0));
      return xs.every(x => { if (x.length > 0) { const x: string = ''; if (x.length !== 0) return false; } return x.length > 0; });
    }
    export function wrong(xs: readonly string[]): boolean {
      ensures((r: boolean) => r);
      return xs.every(x => { if (x.length > 0) { const x: string = ''; if (x.length !== 0) return false; } return x.length > 0; });
    }`;
  const report = await check(source, 'ts');
  expect(report.verified).toEqual(['capture', 'parameter']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
}, 30_000);

test.each([
  ['m: ReadonlyMap<bigint, bigint>', 'm'],
  ['p: { readonly value: bigint }', 'p'],
  ['ys: readonly bigint[]', 'xs'],
])('callback locals can shadow %s', async (parameter, name) => {
  const source = (ensures: string) => `import { ensures } from '@verifyscript/core';
    export function f(xs: readonly bigint[], ${parameter}): boolean {
      ensures((r: boolean) => ${ensures});
      return xs.every(x => { const ${name} = x + 1n; return ${name} === x + 1n; });
    }`;
  expect(await messagesTs(source('r'))).toEqual([]);
  expect(await messagesTs(source('!r'))).toEqual(['Postcondition failed']);
});

test('rejects callbacks outside the pure inline subset', async () => {
  const cases: [string, string][] = [
    ['xs.every(pos)', 'Expected every((x) => e) or every((x, i) => e) with one inline arrow and no thisArg'],
    [
      'xs.every((x, i, a) => a[i] > 0)',
      'Expected every((x) => e) or every((x, i) => e) with one inline arrow and no thisArg',
    ],
    [
      'xs.every(x => x > 0, null)',
      'Expected every((x) => e) or every((x, i) => e) with one inline arrow and no thisArg',
    ],
    [
      'xs.some(function (x) { return x > 0; })',
      'Expected some((x) => e) or some((x, i) => e) with one inline arrow and no thisArg',
    ],
    ['xs.every(x => { const y = x; return y > 0; })', ''],
    ['xs.every(x => pos(x))', 'Array callbacks can only call specification functions in contracts'],
    ['xs.every(xs => xs > 0)', ''],
    [
      'xs.concat(xs) === xs',
      'Unsupported array method concat. Expected every, some, find, findIndex, findLast, findLastIndex, includes, indexOf, lastIndexOf, map, flatMap, filter, slice, join or reduce',
    ],
    ['xs.map(x => x > 0)[0]', 'Array elements must be strings, bigint or numeric'],
    ['xs.every(x => { return x > 0; })', ''],
  ];
  for (const [body, message] of cases) {
    const source = `function pos(x: number): boolean { return x > 0; }
    export function f(xs: readonly number[]): boolean { return ${body}; }`;
    expect(await messages(source), body).toEqual(message ? [message] : []);
  }
  expect(
    await messages(
      `export function f(xs: readonly number[]): number { const ys = xs.map(x => x > 0); return ys.length; }`,
    ),
  ).toEqual(['Array elements must be strings, bigint or numeric']);
  expect(
    await messages(
      `export function f(xs: readonly number[]): number { let ys: readonly number[] = xs.map(x => x); ys = xs; return ys.length; }`,
    ),
  ).toEqual(['Reassign an array local with a new array, as in xs = xs.filter(predicate)']);
}, 60_000);

test('supports JSDoc contracts, TypeScript helpers and checked exports', async () => {
  const js = await check(
    `/**
 * @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @requires xs.every(x => -1000 < x && x < 1000)
 * @ensures result.length === xs.length
 * @ensures result.every((y, i) => y === xs[i] + 1)
 */
export function inc(xs) {
  return xs.map((x) => x + 1);
}`,
    'js',
  );
  expect(js.diagnostics).toEqual([]);
  const ts = await check(
    `import { ensures, requires } from '@verifyscript/core';
export function inc(xs: readonly number[]): readonly number[] {
  requires(xs.every((x) => x < 1000));
  ensures((result: readonly number[]) => result.length === xs.length);
  return xs.map((x) => x + 1);
}`,
    'ts',
  );
  expect(ts.diagnostics).toEqual([]);

  const built = await compile(
    [
      write(`export function scale(xs: readonly bigint[], k: bigint): readonly bigint[]
  requires xs.every(x => x >= 0n);
  ensures result.every((y, i) => y === xs[i] * k);
{ return xs.map(x => x * k); }`),
    ],
    { numericMode: 'safe-integer', checkedExports: true },
  );
  expect(built.diagnostics).toEqual([]);
  const { javascript } = built.outputs[0];
  expect(javascript).toContain('globalThis.Array.prototype.every.call(xs, (x) => (x >= 0n))');
  const { scale } = await execute(javascript);
  expect(scale([1n, 2n], 3n)).toEqual([3n, 6n]);
  expect(() => scale([1n, -2n], 3n)).toThrow(/precondition failed/);
}, 60_000);
