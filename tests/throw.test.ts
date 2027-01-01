import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import {
  compile,
  createVerificationSession,
  generateLinearProof,
  replayLinearProof,
  reviewContracts,
  verify,
  verifyWithEvidence,
  verifyWithTests,
  type Options,
} from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-throw-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = '.ts') {
  const file = join(dir, 'case' + ++id + ext);
  const names = 'assert, decreases, ensures, invariant, requires, type int';
  writeFileSync(file, (ext === '.ts' ? `import { ${names} } from '@verifyscript/core';\n` : '') + text);
  return file;
}
async function check(text: string, options: Options = {}, ext = '.ts') {
  const { verified, mayThrow, diagnostics } = await verify([fixture(text, ext)], options);
  return { verified, mayThrow, messages: diagnostics.map((d) => d.message) };
}

const truncate = `
  export function truncate(s: string, n: int): string {
    ensures((result: string) => result.length <= n);
    if (n < 0) throw new RangeError('n');
    return s.length > n ? s.slice(0, n) : s;
  }`;

/** A function that returns only positive numbers, and one that a caller has to look into. */
const positive = `
  function positive(n: int): int {
    ensures((r: int) => r === n && r > 0);
    if (n <= 0) throw new RangeError(\`Expected a positive number, got \${n}\`);
    return n;
  }
  function guard(n: int): int {
    if (n <= 0) throw new RangeError('Expected ' + n + ' to be positive');
    return n;
  }`;

test.each(['mixed', 'safe-integer'] as const)(
  'a guard that throws holds afterwards in %s mode',
  async (numericMode) => {
    expect(await check(truncate, { numericMode })).toEqual({
      verified: ['truncate'],
      mayThrow: ['truncate'],
      messages: [],
    });
  },
);

test('a message can contain any number in float64 mode', async () => {
  const body = `export function root(x: number): number {
      ensures((r: number) => r >= 0);
      if (!(x >= 0)) throw new RangeError(\`Expected \${x} to be \${x >= 0}\` + x);
      return x;
    }`;
  for (const numericMode of ['float64', 'mixed'] as const)
    expect(await check(body, { numericMode })).toEqual({ verified: ['root'], mayThrow: ['root'], messages: [] });
});

test('a caller knows the guarantee and the guard only after a normal return', async () => {
  const report = await check(`${positive}
    export function summary(n: int): int { ensures((r: int) => n > 0); const m = positive(n); return m; }
    export function expanded(n: int): int { ensures((r: int) => n > 0); const m = guard(n); return m; }
    export function branch(n: int, b: boolean): int {
      ensures((r: int) => !b || n > 0);
      return b ? guard(n) : n;
    }
    export function short(n: int, b: boolean): boolean {
      ensures((r: boolean) => !b || n > 0);
      return b && positive(n) > 0;
    }
    export function pure(n: int): int { ensures((r: int) => r === n); return n; }`);
  const throwing = ['positive', 'guard', 'summary', 'expanded', 'branch', 'short'];
  expect(report).toEqual({ verified: [...throwing, 'pure'], mayThrow: throwing, messages: [] });
});

// Each function breaks its contract on the inputs given, by returning normally.
test.each([
  [
    'an inexact guard',
    `export function f(n: int): int { ensures((r: int) => r > 0); if (n < 0) throw new Error('n'); return n; }`,
    [0],
    (r: number) => r > 0,
  ],
  [
    'a guard on one branch',
    `export function f(n: int, b: boolean): int {
      ensures((r: int) => r > 0);
      if (b) { if (n <= 0) throw new Error('n'); }
      return n;
    }`,
    [-1, false],
    (r: number) => r > 0,
  ],
  [
    'a callee that always throws for the argument on another path',
    `export function f(n: int): int {
      ensures((r: int) => r > 100);
      let m = 200;
      if (n > 0) { m = positive(-1); }
      return n > 0 ? m : n;
    }`,
    [0],
    (r: number) => r > 100,
  ],
  [
    'a callee in the operand that did not run',
    `export function f(n: int, b: boolean): boolean {
      ensures((r: boolean) => n > 0);
      return b || guard(n) > 0;
    }`,
    [-1, true],
    () => false,
  ],
  [
    'a loop that throws only in some iterations',
    `export function f(n: int): int {
      requires(n >= 0 && n < 100);
      ensures((r: int) => r > 0);
      let i = 0;
      while (i < n) {
        invariant(0 <= i && i <= n);
        decreases(n - i);
        if (i === 50) throw new Error('i');
        i = i + 1;
      }
      return i;
    }`,
    [0],
    (r: number) => r > 0,
  ],
  [
    'a loop that ends with break before a call that throws',
    `export function f(n: int): int {
      requires(n >= 0 && n < 100);
      ensures((r: int) => r > 0);
      let i = 0;
      while (i < n) {
        invariant(0 <= i && i <= n);
        decreases(n - i);
        if (i === 0) break;
        i = positive(i) + 1;
      }
      return i;
    }`,
    [1],
    (r: number) => r > 0,
  ],
] as const)('rejects %s', async (_, source, args, holds) => {
  const { verified, messages } = await check(positive + source);
  expect(verified).toEqual(['positive', 'guard']);
  expect(messages).toEqual(['Postcondition failed']);
  // Node agrees: the call returns, and its result breaks the contract.
  const markers = 'const requires = () => {}, ensures = requires, invariant = requires, decreases = requires;\n';
  const { f } = evaluate(markers + ts.transpile(positive + source, { target: ts.ScriptTarget.ES2022 }), 'f');
  expect(holds(f(...args))).toBe(false);
});

test('the checks of a message and of the code before a call still apply', async () => {
  const report = await check(`${positive}
    export function message(xs: readonly number[]): number {
      ensures((r: number) => r === 1);
      if (xs.length === 0) throw new Error(\`first \${xs[0]}\`);
      return 1;
    }
    export function index(n: int, xs: readonly int[]): int {
      requires(n < xs.length);
      ensures((r: int) => r > 0);
      const x = xs[n];
      const m = positive(n);
      return m;
    }`);
  expect(report).toMatchObject({
    verified: ['positive', 'guard'],
    messages: ['Array index out of bounds', 'Array index out of bounds'],
  });
});

test('the fields of a record are evaluated in the order of the source', async () => {
  const report = await check(`${positive}
    type P = { readonly b: int; readonly a: int };
    function use(p: P): int { ensures((r: int) => r === p.b); return p.b; }
    export function lateRead(n: int, xs: readonly int[]): { readonly b: int; readonly a: int } { requires(n < xs.length); return { b: positive(n), a: xs[n] }; }
    export function lateArgument(n: int, xs: readonly int[]): int {
      requires(n < xs.length);
      return use({ b: positive(n), a: xs[n] });
    }
    export function earlyRead(n: int, xs: readonly int[]): { readonly b: int; readonly a: int } { requires(n < xs.length); return { a: xs[n], b: positive(n) }; }
    export function earlyArgument(n: int, xs: readonly int[]): int {
      requires(n < xs.length);
      return use({ a: xs[n], b: positive(n) });
    }`);
  expect(report).toMatchObject({
    verified: ['positive', 'guard', 'use', 'lateRead', 'lateArgument'],
    messages: ['Array index out of bounds', 'Array index out of bounds'],
  });
});

test('a function that cannot return is not verified, and neither is its caller', async () => {
  const report = await check(`
    export function never(n: int): int { ensures((r: int) => r > 0 && r < 0); throw new Error('n'); }
    export function both(n: int): int {
      ensures((r: int) => r > 0 && r < 0);
      if (n < 5 || n >= 5) throw new Error('n');
      return n;
    }
    export function permitted(n: int): int {
      requires(n > 5);
      ensures((r: int) => r > 0 && r < 0);
      if (n > 0) throw new Error('n');
      return n;
    }
    export function caller(n: int): int { ensures((r: int) => r > 100); if (n > 0) { const m = both(n); } return n; }
    export function nothing(n: int): void { throw new Error('n'); }`);
  const always = 'Every path throws, so there is no result to check';
  const vacuous = 'Every permitted input throws, so the postconditions say nothing';
  expect(report).toEqual({
    verified: [],
    mayThrow: undefined,
    messages: [always, vacuous, vacuous, 'Unverified callee both', always],
  });
});

test('loops and recursion that throw keep their other obligations', async () => {
  const report = await check(`
    export function find(xs: readonly int[], x: int): int {
      ensures((r: int) => r >= 0 && r < xs.length && xs[r] === x);
      for (let i = 0; i < xs.length; i++) { if (xs[i] === x) return i; }
      throw new Error('missing');
    }
    export function half(n: bigint): bigint {
      decreases(n < 0n ? 0n : n);
      ensures((r: bigint) => r * 2n === n && n >= 0n);
      if (n < 0n) throw new RangeError('odd');
      if (n === 0n) return 0n;
      const rest = half(n - 2n);
      return rest + 1n;
    }
    export function forever(n: int): int {
      ensures((r: int) => r > 0);
      if (n > 0) return n;
      const m = forever(n);
      return m;
    }
    export function stuck(n: int): int {
      ensures((r: int) => r > 0);
      let i = 0;
      while (i < 1) { invariant(i <= 1); decreases(1 - i); if (n <= 0) throw new Error('n'); }
      return n;
    }`);
  expect(report).toEqual({
    verified: ['find', 'half'],
    mayThrow: ['find', 'half'],
    messages: ['Recursive call to forever requires decreases', 'Loop measure did not strictly decrease'],
  });
});

const only = 'Throw a new standard error with at most a message, as in throw new RangeError(message)';
test.each([
  [`throw 'n';`, only],
  [`throw n;`, only],
  [`throw String('n');`, only],
  [`throw Error('n', { cause: n });`, only],
  [`throw new Error('n', { cause: n });`, only],
  [`throw new Error(...['n']);`, only],
  [`throw new AggregateError([], 'n');`, only],
  [`throw new Date();`, only],
  [`const RangeError = n; throw new RangeError('n');`, /TS2351|TS18046|not constructable/],
  [`throw new Error('n'.big());`, 'String method big is unsupported'],
  [
    `const m = n; requires(m > 0);`,
    'Unsupported statement: ExpressionStatement. Put requires, ensures and decreases first.',
  ],
])('rejects %s', async (body, message) => {
  const { verified, messages } = await check(`export function f(n: int): int { if (n < 0) { ${body} } return 1; }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toMatch(message);
});

test('a standard error without new is the same as one with it', async () => {
  const source = (limit: number) => `/** @param {number} n
 * @returns {number}
 * @ensures result >= ${limit} */
export function check(n) {
  if (!(n >= 0)) throw RangeError('negative ' + n);
  return n;
}`;
  for (const isolated of [false, true]) {
    expect(await check(source(0), { isolated }, '.js')).toEqual({
      verified: ['check'],
      mayThrow: ['check'],
      messages: [],
    });
    expect(await check(source(1), { isolated }, '.js')).toMatchObject({
      verified: [],
      messages: ['Postcondition failed'],
    });
    // A class of the module needs new.
    const own = 'class RangeError extends Error {}\n' + source(0);
    expect((await check(own, { isolated }, '.js')).verified).toEqual([]);
  }
});

const coded = 'interface Coded extends Error { code: number }\n';
test('an error in a local can get fields before it is thrown', async () => {
  const report = await check(`${positive}${coded}
    export function f(x: number): number {
      ensures((r: number) => r >= 0);
      if (!(x >= 0)) { const e = new Error(\`bad \${x}\`) as Coded; e.code = 7; throw e; }
      return x;
    }
    export function wrong(x: number): number {
      ensures((r: number) => r === 5);
      const e = Error('n') as Coded;
      if (x > 0) { e.code = 7; throw e; }
      return 6;
    }
    export function value(xs: readonly number[]): number {
      const e: Partial<Coded> = new Error('n');
      e.code = xs[0];
      if (xs.length > 0) throw e;
      return 1;
    }
    export class Counter {
      /** @ensures result >= 0 */
      next(x: number): number {
        if (!(x >= 0)) { const e = new Error('n') as Coded; e.code = 7; throw e; }
        return x;
      }
    }`);
  expect(report).toMatchObject({
    verified: ['positive', 'guard', 'f', 'Counter.next'],
    messages: ['Postcondition failed', 'Array index out of bounds'],
  });
});

test('the creation of an error in a local can reach the catch', async () => {
  const source = (before: string, after: string) => `${coded}export function f(): int {
    ensures((r: int) => r === 1);
    let n: int = 0;
    try { ${before} const e = new Error('n') as Coded; ${after} e.code = 5; throw e; } catch { return n; }
  }`;
  expect((await check(source('n = 1;', ''))).verified).toEqual(['f']);
  expect(await check(source('', 'n = 1;'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('an error in a local in JavaScript', async () => {
  const source = `/** @param {number} x
 * @returns {number}
 * @ensures result >= 0 */
export function f(x) {
  if (!(x >= 0)) {
    /** @type {Error & { code?: number }} */
    const e = new TypeError('n');
    e.name = 'InputError';
    e.code = 7;
    throw e;
  }
  return x;
}`;
  for (const isolated of [false, true])
    expect(await check(source, { isolated }, '.js')).toEqual({ verified: ['f'], mayThrow: ['f'], messages: [] });
});

test.each([
  'e.code = 7; return e.code;',
  'const g = e; if (x > 1) throw e; return 7;',
  '(e as any).__proto__ = null; if (x > 1) throw e; return 7;',
  'const h = () => { throw e; }; if (x > 1) h(); return 7;',
  'e.code += 1; if (x > 1) throw e; return 7;',
  'if (e instanceof Error) throw e; return 7;',
  "e['code'] = 1; if (x > 1) throw e; return 7;",
])('an error in a local has no other use: %s', async (body) => {
  const { verified, messages } = await check(
    `${coded}export function f(x: number): number { const e = new Error('n') as Coded; ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual([
    'The only uses of an error in a local are throw e and a write of a field, as in e.code = 1',
  ]);
});

test('a class of the module is not a standard error', async () => {
  const report = await check(`class RangeError { }
    export function f(n: int): int { if (n < 0) throw new RangeError(); return 1; }`);
  expect(report.verified).toEqual([]);
});

test('nothing that a proof relies on can throw', async () => {
  const report = await check(
    `function positive(n: int): int ensures result === n && result > 0; { if (n <= 0) throw new Error('n'); return n; }
    lemma function lie(n: int): void ensures n > 0; { if (n <= 0) throw new Error('n'); }
    function useLemma(n: int): int ensures n > 0; { lie(n); return n; }
    spec function broken(n: int): boolean { throw new Error('n'); }
    function asserted(n: int): int ensures n > 0; { assert positive(n) > 0; return n; }
    function nested(n: int, b: boolean): int ensures !b || n > 0; { if (b) { assert 1 + positive(n) > 1; } return n; }
    function ghosts(n: int): int ensures n > 0; { ghost const m = positive(n); return n; }
    function contract(n: int): int requires positive(n) > 0; ensures n > 0; { return n; }
    function test(n: int): int { let i = 1; while (positive(i) < n) invariant i > 0; decreases n - i; { i = i + 1; } return i; }
    function callback(xs: readonly int[]): boolean ensures !result || xs.length > 0; { return xs.every((x) => positive(x) > 0); }`,
    {},
    '.vts',
  );
  // The condition of a loop runs.
  expect(report.verified).toEqual(['positive', 'test']);
  const asserted = 'An assertion cannot call positive, which may throw';
  const inside = 'Calls inside contracts are unsupported';
  expect(report.messages.toSorted()).toEqual(
    [
      'A lemma cannot throw. It has to prove its guarantee on every path',
      'A specification must contain one return expression and use scalar or array parameters',
      'Array callbacks can only call specification functions in contracts',
      'Unverified callee lie',
      asserted,
      asserted,
      inside,
      inside,
    ].toSorted(),
  );
});

const checked = (body: string) => `/**
 * @param {number} n
 * @returns {number}
 * @ensures result >= 0
 */
export function root(n) { ${body} }
`;

test('isolated functions and methods can throw, and a method can call a function that throws', async () => {
  const throwing = `if (!(n >= 0)) throw new RangeError('n ' + n); return n;`;
  const ok = await check(checked(throwing), { isolated: true }, '.js');
  expect(ok).toEqual({ verified: ['root'], mayThrow: ['root'], messages: [] });
  const wrong = await check(checked(throwing.replace('0', '-1')), { isolated: true }, '.js');
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const cases = [
    ['return root(n);', undefined],
    ['this.count = -1; const m = root(n); this.count = 0; return m;', undefined],
    ['this.count = -1; const m = via(n); this.count = 0; return m;', undefined],
    ['return Math.max(root(n), 0);', undefined],
    ['this.count = root(n) + 1; return 1;', 'This statement does more after the call of root'],
    ['const m = root(n); return m - 1;', 'Postcondition failed'],
  ] as const;
  const via = '\n/** @param {number} n @returns {number} */\nfunction via(n) { return root(n); }\n';
  const modes = [{}, { numericMode: 'float64' }, { numericMode: 'safe-integer' }] as const;
  for (const [body, message] of cases)
    for (const options of modes.flatMap((mode) => [mode, { ...mode, isolated: true }])) {
      const report = await check(
        `${checked(throwing)}${via}export class Counter {
          count = 0;
          ${checked(body).replace('export function root', 'next')}
        }`,
        options,
        '.js',
      );
      if (message) {
        expect(report.verified).not.toContain('Counter.next');
        expect(report.messages).toContainEqual(expect.stringContaining(message));
      } else {
        expect(report.verified).toContain('Counter.next');
        expect(report.mayThrow).toContain('Counter.next');
      }
    }
});

test('the invariant of a class holds where a function that a method calls throws', async () => {
  const source = (body: string) => `${checked('if (!(n >= 0)) throw new RangeError(); return n;')}
/** @invariant this.count >= 0 */
export class Counter {
  constructor() { this.count = 0; }
  ${checked(body).replace('export function root', 'next')}
}`;
  const kept = await check(
    source('const m = root(n); this.count = -1; this.count = 0; return m;'),
    { isolated: true },
    '.js',
  );
  expect(kept.verified).toContain('Counter.next');
  const broken = await check(
    source('this.count = -1; const m = root(n); this.count = 0; return m;'),
    { isolated: true },
    '.js',
  );
  expect(broken.verified).not.toContain('Counter.next');
  expect(broken.messages).toEqual(['The class invariant of Counter can be broken where this throws']);
});

test('evidence, review and linear proofs cover functions that throw', async () => {
  const file = fixture(positive);
  const { evidence, mayThrow } = await verifyWithEvidence([file]);
  expect(mayThrow).toEqual(['positive', 'guard']);
  expect(evidence[0]!.goals.map((goal) => goal.result)).toEqual(['unsat', 'sat', 'unsat']);
  // A constant fails the contract for the inputs that throw, so a review would call every alternative rejected.
  expect((await reviewContracts([file])).review).toEqual([]);
  const { proof, diagnostics } = await generateLinearProof([file]);
  expect(diagnostics).toEqual([]);
  expect(await replayLinearProof([file], proof)).toMatchObject({ verified: ['positive', 'guard'], mayThrow });
});

test('a session checks the callers again when a callee starts to throw', async () => {
  const caller = (body: string) => `
    function helper(n: int): int { ensures((r: int) => r === n); ${body} return n; }
    export function f(n: int): int { ensures((r: int) => r === n); const m = helper(n); return m; }`;
  const file = fixture(caller(''));
  const text = (body: string) =>
    writeFileSync(file, `import { ensures, type int } from '@verifyscript/core';\n${caller(body)}`);
  text('');
  const session = createVerificationSession();
  expect((await session.verify([file])).mayThrow).toBeUndefined();
  text(`if (n < 0) throw new Error('n');`);
  const throwing = { verified: ['helper', 'f'], mayThrow: ['helper', 'f'] };
  expect(await session.verify([file])).toMatchObject({ ...throwing, checked: 2 });
  expect(await session.verify([file])).toMatchObject({ ...throwing, reused: 2 });
});

test('a generated test fails on a wrong result and skips an input that throws', async () => {
  const source = (guard: string) => `/**
 * @param {bigint} n
 * @returns {bigint}
 * @requires n >= -1n && n <= 0n
 * @ensures result > 0n
 */
export function f(n) { if (${guard}) throw new RangeError('n'); return n + 1n; }
`;
  const file = fixture(source('n > 0n'), '.js');
  const output = join(dir, 'replay.test.mjs');
  const { tests } = await verifyWithTests([file], output);
  writeFileSync(output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', output], { encoding: 'utf8' });
  const before = run();
  expect(before.status).toBe(1);
  expect(before.stdout).toContain('AssertionError');
  writeFileSync(file, source('n < 0n'));
  const after = run();
  expect(after.status).toBe(0);
  expect(after.stdout).toMatch(/# pass 0\n# fail 0\n[^]*# skipped 1/);
});

test('a build keeps the throw and declares the contract', async () => {
  const source = `
    export function positive(n: int): int ensures result === n && result > 0; {
      if (n <= 0) throw new RangeError(\`n: \${n}\`);
      return n;
    }
    export function same(n: int): int ensures result === n; { return n; }`;
  for (const checkedExports of [false, true]) {
    const { outputs, diagnostics, mayThrow } = await compile([fixture(source, '.vts')], { checkedExports });
    expect(diagnostics).toEqual([]);
    expect(mayThrow).toEqual(['positive']);
    const { positive: compiled } = evaluate(outputs[0]!.javascript, 'positive');
    expect(compiled(2)).toBe(2);
    expect(() => compiled(-1)).toThrow(new RangeError('n: -1'));
    expect(outputs[0]!.declarations.match(/@ensures.*|@requires.*/g)).toEqual([
      '@ensures result === n && result > 0',
      '@ensures result === n',
    ]);
  }
});

test('discarded JSON.parse evaluates the text and can throw', async () => {
  const source = `/** @ensures target: result === true || result === false */
export function isJSON(value:string):boolean {
 try { JSON.parse(value); return true; } catch { return false; }
}`;
  expect(await verify([fixture(source)])).toMatchObject({ verified: ['isJSON'], diagnostics: [] });
  for (const claim of ['result', '!result']) {
    expect(
      (await verify([fixture(source.replace('result === true || result === false', claim))])).diagnostics,
    ).toMatchObject([
      { line: 2, clause: 'target', message: 'Postcondition failed', counterexample: { value: expect.any(String) } },
    ]);
  }
  expect((await verify([fixture(source.replace('parse(value)', 'parse(value, () => 1)'))])).diagnostics).toMatchObject([
    { message: expect.stringContaining('Unsupported statement') },
  ]);
});

test('the CLI says which verified functions may throw', () => {
  const file = fixture(positive + `export function id(n: int): int { ensures((r: int) => r === n); return n; }`);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', resolve('packages/cli/src/cli.ts'), 'check', ...args, file], {
      encoding: 'utf8',
    }).stdout;
  const line = '\n  May throw. Its postconditions hold whenever it returns\n';
  expect(run()).toContain('✓ positive' + line);
  expect(run()).not.toContain('✓ id' + line);
  expect(JSON.parse(run('--json'))).toMatchObject({
    verified: ['positive', 'guard', 'id'],
    mayThrow: ['positive', 'guard'],
  });
});

test('a standalone throwing helper ends the path after evaluating its argument', async () => {
  const source = `function fail(reason:string):never { throw new Error(reason); }
  /** @ensures result === value */
  export function textOf(value:unknown):string {
    if (typeof value !== 'string') fail('not a text');
    return value;
  }`;
  expect(await check(source)).toEqual({ verified: ['textOf'], mayThrow: ['textOf'], messages: [] });
  expect((await check(source.replace('return value;', "return '';"))).messages).toContain('Postcondition failed');
  expect(
    (
      await check(
        source.replace('value:unknown', 'value:unknown, messages:string[]').replace("'not a text'", 'messages[0]'),
      )
    ).messages,
  ).toContain('Array index out of bounds');
});

test('the text of an exhaustive throw can stringify the excluded string', async () => {
  const source = `/** @ensures target: result === 'r' || result === 'n' */
export function f(convention: 'remix' | 'next'): string {
  if (convention === 'remix') return 'r';
  if (convention === 'next') return 'n';
  throw new Error(\`Invalid convention "\${String(convention)}"\`);
}`;
  expect(await verify([fixture(source)])).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await verify([fixture(source.replace("result === 'n'", "result === 'r'"))])).diagnostics).toMatchObject([
    {
      line: 2,
      message: 'Postcondition failed',
      clause: 'target',
      counterexample: { convention: expect.stringContaining('next') },
    },
  ]);
});
