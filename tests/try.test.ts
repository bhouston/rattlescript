import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-try-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, options: Options = {}, ext = 'ts') {
  const file = join(dir, `case${++id}.${ext}`);
  const names = 'assert, decreases, ensures, invariant, requires, type int';
  writeFileSync(file, (ext === 'ts' ? `import { ${names} } from '@verifyscript/core';\n` : '') + text);
  const { verified, mayThrow, diagnostics } = await verify([file], options);
  return { verified, mayThrow, messages: diagnostics.map((d) => d.message) };
}

const markers = `const [requires, ensures, invariant, decreases, assert] = Array(5).fill(() => {});\n`;
const inputs = [-3, -2, -1, 0, 1, 2, 3];
/** What Node returns for each input, or undefined where it throws. */
function run(source: string, call: (module: Record<string, never>, n: number) => unknown, ...names: string[]) {
  const module = evaluate(markers + ts.transpile(source, { target: ts.ScriptTarget.ES2022 }), ...names);
  return inputs.map((n) => {
    try {
      return call(module as Record<string, never>, n);
    } catch {
      return undefined;
    }
  });
}

/** `positive` has a contract, a caller looks into `guard`, and `deep` ends with a RangeError of the engine. */
const helpers = `
  function positive(n: int): int {
    ensures((r: int) => r === n && r > 0);
    if (n <= 0) throw new RangeError('n');
    return n;
  }
  function guard(n: int): int { if (n <= 0) throw new RangeError('n'); return n; }
  function mustBePositive(n: int): void { if (n <= 0) throw new RangeError('n'); }
  function atLeastOne(n: int): void { ensures(() => n >= 1); if (n <= 0) throw new RangeError('n'); }
  function upTo5(i: int): int { ensures((r: int) => r === i + 1 && i < 5); if (i >= 5) throw new RangeError('i'); return i + 1; }
  function deep(n: int): int { requires(n >= 0); decreases(n); return n === 0 ? 0 : deep(n - 1); }
`;

// The body, what holds for its result, and what does not hold for the result in Node.
const cases: [name: string, body: string, holds: string, fails: string][] = [
  [
    'a throw is caught',
    `try { if (n < 0) throw new Error('n'); return 1; } catch { return 2; }`,
    'r === (n < 0 ? 2 : 1)',
    'r === 1',
  ],
  [
    'an assignment before the throw stays',
    `let x = 0; try { x = 1; if (n < 0) throw new Error('n'); x = 2; } catch { x = x + 10; } return x;`,
    'r === (n < 0 ? 11 : 2)',
    'r === (n < 0 ? 12 : 2)',
  ],
  [
    'an assignment that did not run',
    `let x = 0; try { x = guard(n); } catch { return x; } return x;`,
    'r === 0 || (r === n && n > 0)',
    'r === n',
  ],
  [
    'a callee with a contract can throw for any input',
    `try { return positive(n); } catch { return 0; }`,
    'r === 0 || (r === n && n > 0)',
    'r > 0',
  ],
  [
    'each statement of the block can throw',
    `let x = 0; try { x = 1; positive(n); x = 2; positive(n - 1); x = 3; } catch { return x; } return x;`,
    'r === 1 || r === 2 || r === 3',
    'r === 1 || r === 3',
  ],
  [
    'a caught value is thrown again',
    `try { return guard(n); } catch (e) { if (n < 0) throw e; return 5; }`,
    'n >= 0 && (r === 5 || (r === n && n > 0))',
    'r === n',
  ],
  ['finally runs after a return', `let x = 0; try { x = n; return x; } finally { x = 7; }`, 'r === n', 'r === 7'],
  [
    'finally overrides a return',
    `try { return n; } finally { if (n > 0) return 0; }`,
    'r === (n > 0 ? 0 : n)',
    'r === n',
  ],
  [
    'finally overrides a throw',
    `try { mustBePositive(n); return 1; } finally { if (n === 0) return 2; }`,
    'n >= 0 && r === (n === 0 ? 2 : 1)',
    'r === 1',
  ],
  [
    'finally runs after the catch',
    `let x = 0; try { try { throw new Error(); } catch { x = 1; } finally { x = x * 10; } } catch { return -1; } return x + n;`,
    'r === 10 + n',
    'r === 1 + n',
  ],
  [
    'finally runs after a throw in the catch',
    `let x = n; try { try { throw new Error(); } catch (e) { x = 1; throw e; } finally { x = x + 1; } } catch { return x; }`,
    'r === 2',
    'r === 1',
  ],
  [
    'the code after a finally runs only where the finally reaches its end',
    `let x = 0; try { x = n; } finally { if (n < 0) return -5; } return x;`,
    'r === (n < 0 ? -5 : n)',
    'r === n',
  ],
  [
    'a block and a catch that cannot run assign the same value',
    `let x = 5; try { x = n; } catch { x = n; } return x;`,
    'r === n',
    'r === 5',
  ],
  [
    'a block and its catch assign the same value',
    `let x = 5; try { mustBePositive(n); x = n; } catch { x = n; } return x;`,
    'r === n',
    'r === 5',
  ],
  [
    'the block, the catch and a return before a finally leave the same value',
    `let x = 5; try { if (n === 1) { x = n; return x; } mustBePositive(n); x = n; } catch { x = n; } finally { x = x + 1; } return x;`,
    'r === (n === 1 ? 1 : n + 1)',
    'r === (n === 1 ? 1 : 6)',
  ],
  [
    'every throw leaves the same value',
    `let x = 5; try { if (n > 0) { x = n; throw new Error(); } x = n; throw new Error(); } catch { return x; }`,
    'r === n',
    'r === 5',
  ],
  [
    'the update after a continue throws outside the try that the continue leaves',
    `let x = 1;
     try {
       for (let i = 0; i < 9; i = upTo5(i)) {
         invariant(i >= 0 && i <= 5 && x === 1); decreases(9 - i);
         try { if (i >= 5) x = 2; continue; } catch { x = 1; break; }
       }
     } catch { x = x + 10; }
     return x;`,
    'r === 1 || r === 11 || r === 12',
    'r === 1 || r === 11',
  ],
  [
    'a continue runs finally before the update',
    `let x = 9;
     for (let i = 0; i < 3; i++) {
       invariant(i >= 0 && i <= 3 && x === (i === 0 ? 9 : i - 1)); decreases(3 - i);
       try { if (i !== n) continue; } finally { x = i; }
     }
     return x;`,
    'r === 2',
    'r === 3',
  ],
  [
    'a finally replaces a continue, and the update does not run',
    `let x = 0;
     for (let i = 0; i < 3; i++) {
       invariant(i >= 0 && i <= 3 && x === 0); decreases(3 - i);
       try { continue; } finally { if (i === 1) { x = i; break; } }
     }
     return x;`,
    'r === 0 || r === 1',
    'r === 0',
  ],
  [
    'a throw in finally replaces a return',
    `try { try { return 1; } finally { if (n > 0) throw new Error(); } } catch { return 2; }`,
    'r === (n > 0 ? 2 : 1)',
    'r === 1',
  ],
  [
    'a catch does not guard itself',
    `try { try { throw new Error(); } catch { if (n > 0) throw new Error(); return 1; } } catch { return 2; }`,
    'r === (n > 0 ? 2 : 1)',
    'r === 1',
  ],
  [
    'the state after both blocks',
    `let x = 0; let y = 0; try { x = 1; mustBePositive(n); y = 1; } catch { y = 2; } return x * 10 + y;`,
    'r === 12 || (r === 11 && n > 0)',
    'r === 11',
  ],
  [
    'break runs finally',
    `let i = 0; let x = 0;
     while (i < 3) { invariant(0 <= i && i <= 3 && x === i); decreases(3 - i);
       try { if (i === n) break; } finally { x = x + 1; }
       i = i + 1; }
     return x - i;`,
    'r === 0 || (r === 1 && 0 <= n && n < 3)',
    'r === 0',
  ],
  [
    'continue runs finally',
    `let i = 0; let x = 0;
     while (i < 3) { invariant(0 <= i && i <= 3 && 0 <= x && x <= i); decreases(3 - i);
       i = i + 1;
       try { if (i > n) continue; x = x + 1; } finally { x = x + 0; } }
     return x;`,
    '0 <= r && r <= 3',
    'r === 3',
  ],
  [
    'finally replaces a throw with break',
    `let x = 0; while (x < 5) { invariant(0 <= x && x <= 5); decreases(5 - x);
       try { x = x + 1; mustBePositive(n); } finally { if (n <= 0) break; } }
     return x;`,
    '1 <= r && r <= 5',
    'r === 5',
  ],
  [
    'a throw in a loop leaves with the state of its iteration',
    `let i = 0;
     try { while (i < 5) { invariant(0 <= i && i <= 5); decreases(5 - i); if (i === n) throw new Error(); i = i + 1; } } catch { return i; }
     return 9;`,
    'r === 9 || (0 <= r && r <= 5)',
    'r === 9',
  ],
  [
    'a try inside a loop changes what the loop forgets',
    `let i = 0; let x = 0;
     while (i < 3) { invariant(0 <= i && i <= 3 && 0 <= x && x <= i); decreases(3 - i);
       try { guard(n); x = x + 1; } catch { x = 0; }
       i = i + 1; }
     return x;`,
    '0 <= r && r <= 3',
    'r === 0',
  ],
  [
    'an array keeps what the block pushed',
    `const xs: int[] = []; try { xs.push(1); mustBePositive(n); xs.push(2); } catch { xs.push(3); } return xs.length === 2 ? xs[1] : 0;`,
    'r === 0 || r === 2 || r === 3',
    'r === 2',
  ],
  ['a call as a statement checks its input', `if (n < 0) return 0; atLeastOne(n + 1); return n;`, 'r >= 0', 'r > 0'],
  ['a call as a statement can throw', `mustBePositive(n); return n;`, 'n > 0 && r === n', 'r < 3'],
  ['a guarantee without a result', `atLeastOne(n); return n;`, 'n >= 1', 'n > 1'],
  ['a call drops its result', `positive(n); return n;`, 'n > 0', 'n > 1'],
  [
    'the engine can end any call',
    `let x = 0; try { x = 1; deep(100000); x = 2; } catch { return 7; } return x;`,
    'r === 2 || r === 7',
    'r === 2',
  ],
];
const source = (body: string, post: string) => `${helpers}
  export function f(n: int): int {
    requires(n >= -100 && n <= 100);
    ensures((r: int) => ${post});
    ${body}
  }`;

test.each(cases)('%s', async (_name, body, holds, fails) => {
  const right = await check(source(body, holds));
  expect(right.messages).toEqual([]);
  const wrong = await check(source(body, fails));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toEqual(['Postcondition failed']);
  const results = run(source(body, holds), ({ f }, n) => (f as (n: number) => number)(n), 'f');
  const test = (post: string) => (r: unknown, i: number) =>
    r === undefined || (new Function('r', 'n', `return ${post}`)(r, inputs[i]) as boolean);
  expect(results.every(test(holds))).toBe(true);
  expect(results.every(test(fails))).toBe(false);
});

test('a function that catches every throw does not throw', async () => {
  const { mayThrow, verified } = await check(`${helpers}
    export function none(n: int): int { try { return guard(n); } catch { return 0; } }
    export function again(n: int): int { try { return guard(n); } catch (e) { throw e; } }
    export function inside(n: int): int { try { return 1; } catch { return guard(n); } }
    export function last(n: int): int { try { return 1; } finally { mustBePositive(n); } }
    export function open(n: int): int { try { return guard(n); } finally { mustBePositive(1); } }
    export function calls(n: int): int { return none(n); }
    export function nested(n: int): int { try { try { return guard(n); } finally { mustBePositive(n); } } catch { return 0; } }`);
  expect(verified).toHaveLength(13);
  expect(mayThrow).toEqual([
    'positive',
    'guard',
    'mustBePositive',
    'atLeastOne',
    'upTo5',
    'again',
    'inside',
    'last',
    'open',
  ]);
});

test('what the checker proves cannot throw does not reach the catch', async () => {
  const report = await check(`
    export function arithmetic(n: int, xs: readonly int[]): int {
      ensures((r: int) => r >= 0);
      requires(n >= 0 && n < 100);
      let x = -1;
      try { x = n * 2 + 1; if (xs.length > n) { x = xs[n]! < 0 ? 0 : xs[n]!; } } catch { return -5; }
      return x;
    }
    export function adds(n: bigint): bigint {
      ensures((r: bigint) => r === 0n);
      try { const m = n + 1n; return 0n; } catch { return 1n; }
    }
    export function zero(n: bigint): bigint { try { return 1n / n; } catch { return 0n; } }`);
  expect(report.verified).toEqual(['arithmetic']);
  // A bigint can be too large for the engine, so that catch can run.
  expect(report.messages).toEqual(['Postcondition failed', 'Division by zero']);
});

// The block leaves 2 in r only if the work after it throws.
const hidden = (work: string, loop = false) =>
  `let r = 1; try { r = 2; ${loop ? work : `const m = ${work};`} r = 1; } catch { return r; } return r;`;
test.each([
  ['a built-in function', hidden('Math.abs(n)')],
  ['an assertion of the code', hidden('assert(n === n);', true)],
  ['a loop over an array', hidden('for (const x of xs) { r = 2; }', true)],
])('the engine can end %s for lack of stack', async (_name, body) => {
  const text = `/** @ensures result === 1 */
export function f(n: int, xs: readonly int[]): int { ${body} }`;
  const report = await check(text);
  expect(report).toMatchObject({ verified: [], messages: [expect.stringMatching(/^Postcondition failed/)] });
  expect(overflow(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'f(1, [1, 2])')).toBe('1,2');
});

// The forms with a call inside: string methods, and arguments for records, patterns and fields that nobody reads.
const forms = (post: string, body: string) => `${helpers}
  function same<T>(x: T, i: int): T { ensures((r: T) => Object.is(r, x) && i > 0); if (i <= 0) throw new RangeError('i'); return x; }
  function at<T>(xs: readonly T[], i: int): T { requires(i < xs.length); if (i < 0) throw new RangeError('i'); return xs[i]!; }
  function need<T>(x: T, i: int): void { if (i <= 0) throw new RangeError('i'); }
  function word(n: int): string { if (n <= 0) throw new RangeError('n'); return 'ab'; }
  function read(p: { v: int; pos: { w: int } }): int { return p.v; }
  function take({ v, w = 2 }: { v: int; w?: int }): int { return v; }
  function inner({ pos: { w } }: { pos: { w: int } }): int { return w; }
  function first({ v }: { v: int; rest?: unknown; next?: unknown }): int { return v; }
  function strict({ v }: { v: int }): int { if (v <= 0) throw new RangeError('v'); return v; }
  function check({ v }: { v: int }): void { if (v <= 0) throw new RangeError('v'); }
  export function f(n: int): int {
    ensures((r: int) => ${post});
    let r = 1; try { r = 2; ${body} r = 1; } catch { return r; } return r;
  }`;
test.each([
  ...['.trim()', '.trimStart()', '.trimEnd()', '.toLowerCase()', '.toUpperCase()', '.padStart(5)', ".padEnd(5, '-')"]
    .concat(".replaceAll('a', 'b')", ".split('b')[0]")
    .map((method) => `const m = word(n)${method};`),
  `const m = 'a'.padStart(guard(n));`,
  `const m = same(n, n);`,
  `const m = same('a', n).trim();`,
  `const m = same(guard(n), 1);`,
  `same(true, n);`,
  `need(n, n);`,
  `need(guard(n), 1);`,
  `const xs: int[] = [1]; const m = at(xs, n <= 0 ? -1 : 0);`,
  `const m = word(n).toUpperCase() === 'AB' ? 1 : 0;`,
  `const m = read({ v: guard(n), pos: { w: 1 } });`,
  `const m = read({ v: 1, pos: { w: guard(n) } });`,
  `const m = take({ v: guard(n) });`,
  `const m = take({ v: 1, w: guard(n) });`,
  `const m = inner({ pos: { w: guard(n) } });`,
  `const m = first({ v: 1, rest: guard(n) });`,
  `const m = first({ v: 1, rest: { deep: [guard(n)] } });`,
  `const m = first({ next: guard(n), v: 1 });`,
  `const m = strict({ v: n });`,
  `strict({ v: n });`,
  `check({ v: n });`,
  `check({ v: guard(n) });`,
  `if (strict({ v: n }) > 0) { const m = 1; }`,
])('a throw inside this form reaches the catch: %s', async (body) => {
  const right = await check(forms('n > 0 || r === 2', body));
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  const wrong = await check(forms('r === 1', body));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toEqual(['Postcondition failed']);
  const results = run(forms('true', body), ({ f }, n) => (f as (n: number) => number)(n), 'f');
  expect(results).toEqual(inputs.map((n) => (n > 0 ? 1 : 2)));
});

test('a call that cannot throw in its contract still reaches the catch in these forms', async () => {
  const safe = [
    `const m = 'a'.trim();`,
    `const m = 'a'.padStart(n);`,
    `const m = 'a,b'.split(',')[0];`,
    `const m = read({ v: n, pos: { w: 1 } });`,
    `const m = take({ v: n });`,
    `const m = same(n, 1);`,
    `const xs: int[] = [1]; const k = xs.find((x) => x > 0);`,
    `need(n, 1);`,
    `const m = first({ v: 1, rest: positive(1) });`,
  ];
  for (const body of safe) expect((await check(forms('r === 1', body))).messages).toEqual(['Postcondition failed']);
  // The engine rejects a string of this length.
  const long = forms('true', `const m = 'a'.padStart(n < 1 ? 1 : 2 ** 30);`);
  expect(run(long, ({ f }, n) => (f as (n: number) => number)(n), 'f')).toEqual(inputs.map((n) => (n < 1 ? 1 : 2)));
});

test('a call statement can drop a result that is a number or void', async () => {
  const text = (post: string) => `${helpers}
  function maybe(n: number): number | void { if (n < 0) throw new RangeError('n'); if (n > 0) return n; return undefined; }
  export function f(n: int): int {
    ensures((r: int) => ${post});
    let r = 1; try { r = 2; maybe(n); r = 1; } catch { return r; } return r;
  }`;
  expect(await check(text('n >= 0 || r === 2'))).toMatchObject({
    verified: expect.arrayContaining(['f']),
    messages: [],
  });
  expect((await check(text('r === 1'))).messages).toEqual(['Postcondition failed']);
  expect(run(text('true'), ({ f }, n) => (f as (n: number) => number)(n), 'f')).toEqual(
    inputs.map((n) => (n < 0 ? 2 : 1)),
  );
});

test('a generic function can catch, and a value of its type parameter keeps its state', async () => {
  const text = (post: string) => `${helpers}
  export function f<T>(x: T, y: T, n: int): T {
    ensures((r: T) => ${post});
    let r = x; try { r = y; mustBePositive(n); r = x; } catch { return r; } return r;
  }`;
  expect(await check(text('n > 0 || Object.is(r, y)'))).toMatchObject({
    verified: expect.arrayContaining(['f']),
    messages: [],
  });
  expect((await check(text('Object.is(r, x)'))).messages).toEqual(['Postcondition failed']);
  const call = ({ f }: Record<string, never>, n: number) => (f as (...args: unknown[]) => string)('x', 'y', n);
  expect(run(text('true'), call, 'f')).toEqual(inputs.map((n) => (n > 0 ? 'x' : 'y')));
});

test('a try reads and assigns the names of a destructured parameter', async () => {
  const text = (post: string) => `${helpers}
  export function f({ v, w = 2 }: { v: int; w?: int }): int {
    ensures((r: int) => ${post});
    try { v = w; mustBePositive(w); v = 7; } catch { return v; } finally { w = 0; }
    return v + w;
  }`;
  const right = await check(text('r === 7 || r === w'));
  expect(right.messages).toEqual([]);
  expect((await check(text('r === 7 || r === v'))).messages).toEqual(['Postcondition failed']);
  const call = ({ f }: Record<string, never>, w: number) => (f as (p: object) => number)({ v: 9, w });
  expect(run(text('true'), call, 'f')).toEqual(inputs.map((w) => (w > 0 ? 7 : w)));
});

// A declaration file does not say that a property is a getter.
test.each([
  ['Set', 'ReadonlySet<bigint>', 'x.size', 'new Set([1n])'],
  ['Map', 'ReadonlyMap<bigint, bigint>', 'x.size', 'new Map([[1n, 1n]])'],
  ['typed array', 'Float32Array', 'x.length', 'new Float32Array(3)'],
  ['typed array in bytes', 'Uint8Array', 'x.byteLength', 'new Uint8Array(3)'],
  ['DataView', 'DataView', 'x.byteLength', 'new DataView(new ArrayBuffer(8))'],
])('the engine can end a getter of a %s for lack of stack', async (_name, type, read, value) => {
  const text = (body: string) => `/** @ensures result === 1 */
export function f(x: ${type}): int { ${body} }`;
  for (const body of [hidden(read), hidden(`if (${read} > 2) { r = 2; }`, true)]) {
    const report = await check(text(body));
    expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  }
  const code = ts.transpile(text(hidden(read)), { target: ts.ScriptTarget.ES2022 });
  expect(overflow(`const x = ${value};\n${code}`, 'f(x)')).toBe('1,2');
});

test('a field of a typed array in a method can be a getter, and plain data cannot', async () => {
  const text = (work: string) => `export class Item {
    /** @type {number} */ r = 1;
    /** @type {number} */ y = 0;
    /**
     * @param {Float32Array} x
     * @param {readonly number[]} xs
     * @ensures this.r === 1
     */
    f(x, xs) { this.r = 1; try { this.r = 2; this.y = ${work}; this.r = 1; } catch { } }
  }`;
  expect((await check(text('x.length'), {}, 'js')).messages).toEqual(['Postcondition failed']);
  for (const work of ['this.y', 'Math.PI', 'Number.MAX_SAFE_INTEGER'])
    expect((await check(text(work), {}, 'js')).verified).toEqual(['Item.f']);
  const plain = await check(`/** @ensures result === 1 */
export function f(xs: readonly int[], s: string, p: { v: int }): int {
  let r = 1; try { r = 2; const m = xs.length; const l = s.length; const k = p.v; r = 1; } catch { return r; } return r;
}`);
  expect(plain).toMatchObject({ verified: ['f'], messages: [] });
});

test('a method can join more than two ways to throw', async () => {
  const calls = (post: string) => `export class C {
  /** @type {number} */ x = 0;
  /** @param {number} n */
  g(n) { this.x = n; if (n === 2) throw new Error('t'); }
  /**
   * @param {number} n
   * @ensures ${post}
   */
  f(n) { try { this.g(n); this.g(n); } catch { this.x = 4; } }
}`;
  expect((await check(calls('n !== 0 || this.x === 0 || this.x === 4'), {}, 'js')).verified).toEqual(['C.f']);
  expect((await check(calls('n !== 0 || this.x === 4'), {}, 'js')).messages).toEqual(['Postcondition failed']);
});

test('the engine can end a getter for lack of stack', async () => {
  const text = (work: string) => `export class Item {
    /** @type {number} */ a = 1;
    get twice() { return this.a + this.a; }
    /** @ensures result === 1 */
    f() { ${hidden(work)} }
  }`;
  expect((await check(text('this.a + this.a'), {}, 'js')).verified).toEqual(['Item.f']);
  expect((await check(text('this.twice'), {}, 'js')).messages).toEqual(['Postcondition failed']);
  expect(overflow(text('this.twice'), 'new Item().f()')).toBe('1,2');
});

/**
 * The results of a call at the deepest levels of the stack, where the frames have several sizes. Compiled code has
 * frames of other sizes, and the time at which it takes over varies.
 */
function overflow(source: string, call: string) {
  const code = `${markers}${source.replaceAll(/^\s*(?:export|import .*)\s/gm, '')}
    const found = new Set();
    for (let size = 0; size < 60; size++) {
      const locals = Array.from({ length: size }, (_, i) => 'let v' + i + ' = 0;').join('');
      const probe = () => ${call};
      try { new Function('f', 'found', 'return function dive() {' + locals + 'try { dive(); } catch {} try { found.add(f()); } catch {} }')(probe, found)(); } catch {}
    }
    console.log([...found].sort().join());`;
  return spawnSync(process.execPath, ['--stack-size=100', '--jitless', '-e', code], { encoding: 'utf8' }).stdout.trim();
}

test('termination and preconditions count inside the blocks and at a call statement', async () => {
  const report = await check(`${helpers}
    export function precondition(n: int): int { try { deep(n); } catch { return 0; } return 1; }
    export function statement(n: int): int { deep(n); return 1; }
    export function handler(n: int): int { try { mustBePositive(n); } catch { deep(n); } return 1; }
    export function last(n: int): int { try { return 1; } finally { deep(n); } }
    export function forever(n: int): int { try { while (n > 0) { invariant(true); decreases(n); } } catch { } return 1; }
    export function recursive(n: int): void { try { recursive(n); } catch { } }
    export function asserted(n: int): int { try { mustBePositive(n); } catch { assert(n > 0); } return 1; }`);
  expect(report.verified).toEqual(['positive', 'guard', 'mustBePositive', 'atLeastOne', 'upTo5', 'deep']);
  expect(report.messages.toSorted()).toEqual(
    [
      ...Array<string>(4).fill('Precondition failed calling deep'),
      'Assertion failed',
      'Loop measure did not strictly decrease',
      'Recursive call to recursive requires decreases',
    ].toSorted(),
  );
});

test.each([
  [
    `try { return n; } catch (e) { return e instanceof Error ? 1 : 0; }`,
    'The caught value is unknown. The only use of it is throw e',
  ],
  [
    `try { return n; } catch (e) { const x = e; return 0; }`,
    'The caught value is unknown. The only use of it is throw e',
  ],
  [
    `try { return n; } catch { throw 'n'; }`,
    'Throw a new standard error with at most a message, as in throw new RangeError(message)',
  ],
  [`const e = new Error('n'); throw e;`, 'Every path throws, so there is no result to check'],
  [`const m = mustBePositive(n); return n;`, 'Void functions cannot be used as values'],
  [`mustBePositive?.(n); return n;`, 'Unsupported statement: ExpressionStatement'],
  [`Math.abs(n); return n;`, 'Unsupported statement: ExpressionStatement'],
])('rejects %s', async (body, message) => {
  const { verified, messages } = await check(source(body, 'true'));
  expect(verified).not.toContain('f');
  expect(messages).toEqual([message]);
});

test('a finally block cannot change an array that is returned', async () => {
  const report = await check(`
    export function late(n: int): readonly int[] {
      ensures((r: readonly int[]) => r.length === 1);
      const xs: int[] = [n];
      try { return xs; } finally { xs.push(2); }
    }
    export function early(n: int): readonly int[] {
      ensures((r: readonly int[]) => r.length === 2);
      const xs: int[] = [n];
      try { xs[0] = 1; } finally { let m = 0; m = 1; }
      xs.push(2);
      return xs;
    }`);
  expect(report.verified).toEqual(['early']);
  expect(report.messages).toEqual(['A finally block cannot write to an array in a function that returns one']);
});

test('a proof cannot rely on a try or on a call without a result', async () => {
  const report = await check(
    `function mustBePositive(n: int): void ensures n > 0; { if (n <= 0) throw new Error('n'); }
    lemma function lie(n: int): void ensures n > 0; { try { } catch { } }
    lemma function calls(n: int): void ensures n > 0; { mustBePositive(n); }
    function checked(n: int): int ensures n > 0; { mustBePositive(n); return n; }
    function broken(n: int): void ensures n > 1; { if (n <= 0) throw new Error('n'); }`,
    {},
    'vts',
  );
  expect(report.verified).toEqual(['mustBePositive', 'checked']);
  expect(report.messages.toSorted()).toEqual([
    'Calls inside contracts are unsupported',
    'Postcondition failed',
    'try is unsupported in a lemma',
  ]);
});

test('a compiled module checks the guarantee of a function without a result', async () => {
  const file = join(dir, 'guard.ts');
  writeFileSync(
    file,
    `import { ensures, type int } from '@verifyscript/core';
    export function atLeastOne(n: int): void { ensures(() => n >= 1); if (n <= 0) throw new RangeError('n'); }`,
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { atLeastOne } = evaluate(markers + outputs[0]!.javascript.replaceAll(/^import .*$/gm, ''), 'atLeastOne');
  expect(atLeastOne(1)).toBeUndefined();
  expect(() => atLeastOne(0)).toThrow(RangeError);
  expect(() => atLeastOne(0.5)).toThrow(TypeError);
});

const range = `/** @invariant this.low <= this.high */
export class Range {
  /** @type {number} */ low = 0;
  /** @type {number} */ high = 0;
  /** @param {number} n */
  half(n) { this.low = n; if (n > this.high) throw new RangeError('n'); }
`;
const method = (name: string, post: string, body: string) => `${range}
  /**
   * @param {number} n
   * @requires n >= 0
   * @ensures ${post}
   */
  ${name}(n) { ${body} }
}`;
const escapes = 'The class invariant of Range can be broken where this throws';
const store = (rest: string) =>
  `This statement does more after the call of Range.half, and ${rest} can throw. Store the result in a const first`;
test.each<[name: string, post: string, body: string, message?: string]>([
  ['a throw before the first write', 'this.low === n', `if (n > this.high) throw new RangeError('n'); this.low = n;`],
  [
    'a throw between the writes',
    'this.low === n',
    `this.low = n; if (n > this.high) throw new RangeError('n');`,
    escapes,
  ],
  ['a throw that a callee lets out', 'this.low === n', `this.half(n);`, escapes],
  [
    'a repair in the catch',
    'this.low <= this.high',
    `const low = this.low; try { this.half(n); } catch (e) { this.low = low; throw e; }`,
  ],
  [
    'no repair in the catch',
    'this.high === old(this.high)',
    `try { this.half(n); } catch { }`,
    'Precondition failed calling Range invariant at exit',
  ],
  [
    'no repair before the error goes on',
    'this.low <= this.high',
    `try { this.half(n); } catch (e) { throw e; }`,
    escapes,
  ],
  ['a repair in finally', 'this.low === 0', `try { this.half(n); } finally { this.low = 0; this.high = 1; }`],
  [
    'a write that did not happen',
    'this.high === 5',
    `const low = this.low; try { this.half(n); this.high = this.low + 5; } catch { this.low = low; }`,
    'Postcondition failed',
  ],
  [
    'a write that did happen',
    'this.high === old(this.high)',
    `this.low = 0; try { this.high = 5; this.half(n); } catch { this.low = 0; }`,
    'Postcondition failed',
  ],
])('in a method, %s', async (_name, post, body, message) => {
  for (const options of [{}, { isolated: true }]) {
    const report = await check(method('m', post, body), options, 'js');
    if (message) {
      expect(report.verified).not.toContain('Range.m');
      expect(report.messages).toContain(message);
    } else {
      // On its own, `half` breaks the invariant. Isolated mode does not check it, because it has no contract.
      const messages = 'isolated' in options ? [] : ['Precondition failed calling Range invariant at exit'];
      expect(report).toMatchObject({ verified: expect.arrayContaining(['Range.m']), messages });
      expect(report.mayThrow).toEqual(['Range.m']);
    }
  }
});

test('a method without a contract must keep the invariant where it throws', async () => {
  const report = await check(
    `/** @invariant this.low <= this.high */
export class Range {
  /** @type {number} */ low = 0;
  /** @type {number} */ high = 0;
  up() { this.low = this.high + 1; if (this.high > 3) throw new RangeError('n'); this.low = this.high; }
  down() { if (this.high > 3) throw new RangeError('n'); this.low = this.high; }
}`,
    {},
    'js',
  );
  expect(report.verified).not.toContain('Range.up');
  expect(report.messages).toEqual([escapes]);
});

test('the wrong methods break their promises in Node', () => {
  const make = (body: string) => evaluate(method('m', 'true', body), 'Range').Range;
  for (const body of [`this.low = n; if (n > this.high) throw new RangeError('n');`, `this.half(n);`]) {
    const object = new (make(body))();
    expect(() => object.m(1)).toThrow(RangeError);
    expect(object.low <= object.high).toBe(false);
  }
  const object = new (make(`try { this.half(n); this.high = 5; } catch { this.low = 0; }`))();
  object.m(1);
  expect(object.high).toBe(0);
});

test('the catch sees the fields where a called method throws, not where it returns', async () => {
  const steps = (post: string) => `export class Steps {
  /** @type {number} */ state = 0;
  /** @param {number} n */
  run(n) { this.state = 1; if (n > 0) throw new RangeError('n'); this.state = 2; }
  /**
   * @param {number} n
   * @returns {number}
   * @ensures ${post}
   */
  m(n) { this.state = 0; try { this.run(n); } catch { return this.state; } return this.state; }
}`;
  const right = await check(steps('!(n > 0) || result !== 2'), {}, 'js');
  expect(right).toMatchObject({ verified: ['Steps.m'], messages: [] });
  const wrong = await check(steps('result !== 1'), {}, 'js');
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const { Steps } = evaluate(steps('true'), 'Steps');
  expect([new Steps().m(1), new Steps().m(0)]).toEqual([1, 2]);
});

test('a block and its catch can write the same value to a field', async () => {
  const same = (post: string) => `export class Same {
  /** @type {number} */ x = 0;
  /** @param {number} n */
  run(n) { if (n > 0) throw new RangeError('n'); }
  /**
   * @param {number} n
   * @ensures ${post}
   */
  m(n) { this.x = 5; try { this.run(n); this.x = n; } catch { this.x = n; } }
}`;
  expect(await check(same('Object.is(this.x, n)'), {}, 'js')).toMatchObject({ verified: ['Same.m'], messages: [] });
  expect(await check(same('this.x === 5'), {}, 'js')).toMatchObject({
    verified: [],
    messages: ['Postcondition failed'],
  });
  const { Same } = evaluate(same('true'), 'Same');
  for (const n of [0, 1]) {
    const object = new Same();
    object.m(n);
    expect(object.x).toBe(n);
  }
});

test('a method needs the state between two effects in statements of its own', async () => {
  const again = (body: string) =>
    check(
      `${range}
  /** @param {number} n @returns {number} */
  count(n) { this.high = this.high + 1; return n; }
  /**
   * @param {number} n
   * @requires n >= 0
   * @ensures true
   */
  m(n) { ${body} }
}`
        .replace(`throw new RangeError('n'); }`, `throw new RangeError('n'); return n; }`)
        .replace('/** @invariant this.low <= this.high */', ''),
      {},
      'js',
    );
  expect((await again(`return this.half(n) + 1;`)).messages).toContain(store('the call'));
  expect((await again(`try { return this.count(n) + 1; } catch { return 0; }`)).messages).toContain(
    store('the rest').replace('half', 'count'),
  );
  expect((await again(`try { const r = this.count(n); return r + 1; } catch { return 0; }`)).verified).toContain(
    'Range.m',
  );
});

test('a constructor that throws leaves no object that a proof relies on', async () => {
  const classes = (constructor: string) => `
/** @invariant this.a > 0 */
export class Item {
  /** @type {number} */ a = 1;
  /**
   * @param {Box} box
   * @param {number} n
   */
  constructor(box, n) { ${constructor} }
}
export class Box {
  /** @type {Item | null} */ item = null;
  /**
   * @param {number} n
   * @ensures result === 1
   */
  fill(n) { try { this.item = new Item(this, n); } catch { } return 1; }
}`;
  const leak = 'The constructor can throw after this gives another object a reference to the new one';
  const wrong = await check(classes(`box.item = this; this.a = n; if (!(n > 0)) throw new RangeError('n');`), {}, 'js');
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain(leak);
  const right = await check(classes(`this.a = n; if (!(n > 0)) throw new RangeError('n');`), {}, 'js');
  expect(right).toMatchObject({ verified: expect.arrayContaining(['Box.fill']), messages: [] });
});

// Values that can be null or undefined keep that on every way out of a try.
test.each<[name: string, body: string, holds: string, fails: string]>([
  [
    'a call on the right of ?? can throw',
    `const m: int | null = n > 2 ? n : null; let r: int = 0; try { const y = m ?? guard(n); r = y; } catch { r = -1; } return r;`,
    'r === -1 || r === n || n <= 0',
    'r === n',
  ],
  [
    'the catch sees each value from before a call',
    `let x: Value = undefined; try { mustBePositive(n); x = null; mustBePositive(n - 1); x = n; } catch { return x; } return x;`,
    'r === undefined || r === null || r === n',
    'r !== null',
  ],
  [
    'the join after a catch keeps undefined',
    `let x: Value = null; try { x = guard(n); } catch { x = undefined; } return x;`,
    'r === undefined || r === n',
    'r !== undefined',
  ],
  [
    'finally reads and changes the value',
    `let x: Value = undefined; try { x = guard(n); x = null; x = guard(n - 1); } catch { } finally { if (x === null) x = -9; } return x;`,
    'r === undefined || r === -9 || r === n || r === n - 1',
    'r === undefined || r === n - 1',
  ],
  [
    'a return keeps its value where finally assigns',
    `let x: Value = null; try { return x; } finally { x = undefined; }`,
    'r === null',
    'r === undefined',
  ],
  [
    'an assignment after a check of null',
    `let x: Value = n; if (x !== null) { try { x = null; mustBePositive(n); x = guard(n); } catch { return x; } } return x;`,
    'r === null || r === n',
    'r !== null',
  ],
  [
    'a guard that throws for null',
    `const x: int | null = n > 0 ? n : null; try { present(x); } catch { return x; } return x === null ? -5 : x;`,
    'r === null || r === n',
    'r === n',
  ],
  [
    'a continue leaves through finally',
    `let x: Value = undefined; for (let i = 0; i < 3; i++) { invariant(0 <= i && i <= 3 && (i === 0 || x === null)); try { if (i === 1) continue; x = i; } finally { x = null; } } return x;`,
    'r === null',
    'r === 2',
  ],
  [
    'the update after a continue throws outside the inner try',
    `let x: int | null = null;
     try { for (let i = 0; i < 9; i = upTo5(i)) { invariant(0 <= i && i <= 9 && (x === null || x === 7)); try { if (i > 3) { x = null; continue; } x = 7; continue; } catch { x = 1; } } } catch { return x; }
     return x;`,
    'r === null || r === 7',
    'r === 7',
  ],
  [
    'an element of a local array',
    `const xs: (int | null)[] = [1]; try { xs[0] = null; mustBePositive(n); xs[0] = 2; } catch { return xs[0]; } return xs[0];`,
    'r === null || r === 2',
    'r === 2',
  ],
  [
    'a value of a local Map',
    `const m = new Map<int, int | null>(); try { m.set(0, null); mustBePositive(n); m.set(0, 2); } catch { return m.get(0); } return m.get(0);`,
    'r === undefined || r === null || r === 2',
    'r === undefined || r === 2',
  ],
])('null and undefined: %s', async (_name, body, holds, fails) => {
  const program = (post: string) =>
    `${helpers} function present(x: int | null): void { ensures(() => x !== null); if (x === null) throw new RangeError('x'); }
     export function f(n: int): Value { ensures((r: Value) => ${post}); ${body} }`.replaceAll(
      /\bValue\b/g,
      'int | null | undefined',
    );
  expect((await check(program(holds))).messages).toEqual([]);
  const wrong = await check(program(fails));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toEqual(['Postcondition failed']);
  const results = run(program(holds), ({ f }, n) => [(f as (n: number) => unknown)(n)], 'f') as [unknown][];
  const test = (post: string) =>
    results.every(([r], i) => new Function('r', 'n', `return ${post}`)(r, inputs[i]) as boolean);
  expect(test(holds)).toBe(true);
  expect(test(fails)).toBe(false);
});

test('reads of null, find and package fields inside a try', async () => {
  const folder = join(dir, 'package');
  mkdirSync(join(folder, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"name":"shop","type":"module"}');
  writeFileSync(
    join(folder, 'node_modules/acme/package.json'),
    '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
  );
  writeFileSync(
    join(folder, 'node_modules/acme/index.d.ts'),
    'export interface Options { readonly a?: bigint; readonly b: bigint | null }',
  );
  const file = join(folder, 'main.ts');
  const reached = (name: string, param: string, statement: string) => `/** @ensures result === 1n */
export function ${name}(${param}): bigint { let r = 0n; try { ${statement} r = 1n; } catch { r = 2n; } return r; }\n`;
  writeFileSync(
    file,
    `import type { Options } from 'acme';\n` +
      reached('own', 'o: { readonly a?: bigint; readonly b: bigint | null }', 'const y = o.a ?? 3n; const z = o.b;') +
      reached('optional', 'o: Options', 'const y = o.a;') +
      reached('nullable', 'o: Options', 'if (o.b === null) r = 3n;') +
      reached('find', 'xs: readonly (bigint | null)[]', 'const y = xs.find((x) => x === null);') +
      `/** @ensures true */
export function read(n: bigint | null): bigint {
  let x: bigint | null = n;
  if (x !== null) { try { x = null; own({ b: 1n }); x = 4n; } catch { return x! + 1n; } }
  return 0n;
}`,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['own']);
  expect(diagnostics.map((d) => d.message)).toEqual([...Array(3).fill('Postcondition failed'), 'x can be null']);

  const calls = await check(`${helpers}
    export function callback(xs: readonly (int | null)[]): int {
      try { const y = xs.find((x) => x !== null && guard(x) > 1); return 1; } catch { return 2; }
    }
    export function pattern({ a = guard(1) }: { readonly a?: int }): int { try { return a; } catch { return 0; } }`);
  expect(calls.messages.toSorted()).toEqual([
    'Array callbacks can only call specification functions in contracts',
    'Defaults of a destructured parameter must be constant',
  ]);
});

test('a catch can replace a standard error or rethrow the caught value', async () => {
  const source = `/** @ensures target: result === path */
export const checkPath = (path:string):string => {
 try { if(path==='') throw new Error('empty'); return path; }
 catch(e){ throw e instanceof RangeError ? new Error('range') : e; }
}`;
  expect(await check(source)).toMatchObject({ verified: ['checkPath'], mayThrow: ['checkPath'], messages: [] });
  const file = join(dir, 'conditional-error.ts');
  writeFileSync(file, source.replace('=== path', '!== path'));
  expect((await verify([file])).diagnostics).toMatchObject([
    { message: 'Postcondition failed', clause: 'target', line: 1, counterexample: { path: expect.any(String) } },
  ]);
  expect((await check(source.replace("'range'", 'String(e)'))).messages.join()).toContain('caught value is unknown');
});
