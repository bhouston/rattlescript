import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import type { Solver } from 'z3-solver';
import { getContext } from '../packages/ir/src/engine.js';
import { limitSolver, resourceCount } from '../packages/ir/src/solver-limits.js';
import {
  createVerificationSession,
  verify,
  verifyWithEvidence,
  type Options,
  type QueryTiming,
} from '../packages/core/src/verify.js';
import { resourceDelta } from '../packages/ir/src/verified-resources.js';
import { sharedContext } from '../packages/ir/tests/shared-context.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-limits-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
// True, but not settled by a few hundred thousand solver steps.
const hard = join(directory, 'cubes.vts');
writeFileSync(
  hard,
  `export function cubes(a: bigint, b: bigint, c: bigint): boolean
     requires a > 0n && b > 0n && c > 0n;
     ensures !result;
   { return a * a * a + b * b * b === c * c * c; }`,
);
async function trace(options: Options) {
  const events: QueryTiming[] = [];
  const report = await verify([hard], { ...options, onQuery: (event) => events.push(event) });
  const main = events.findLast((event) => event.strategy === 'solver')!;
  return { report, main };
}

// This must stay the first test: it uses a context that later tests share, where earlier work can change the count.
test('Z3 takes a known number of steps on every platform', async () => {
  const ctx = await getContext();
  const sort = ctx.Float.sort64();
  const rounding = ctx.FloatRM.RNE();
  const [x, y] = ['x', 'y'].map((name) => ctx.Float.const(name, sort));
  const solver = new ctx.Solver();
  try {
    limitSolver(solver, 5_000_000);
    solver.add(x.gt(1), x.lt(1.5), y.gt(0), y.lt(0.5));
    solver.push();
    solver.add(x.add(rounding, y).ge(2));
    const before = resourceCount(solver);
    expect(await solver.check()).toBe('unsat');
    // If only this number changes after a z3-solver upgrade, recalibrate solver-limits.ts.
    expect(resourceCount(solver) - before).toBe(764906);
  } finally {
    solver.release();
  }
});

test('reports attempts and reuses completed proofs even with a different trace listener', async () => {
  const session = createVerificationSession();
  const events: QueryTiming[] = [];
  const paths = ['examples/native/samples.vts'];
  const cold = await session.verify(paths, { onQuery: (event) => events.push(event) });
  expect(cold.diagnostics).toEqual([]);
  expect(events).toContainEqual(
    expect.objectContaining({ functionName: 'sample', goal: 1, category: 'feasibility', outcome: 'sat' }),
  );
  expect(events.some((event) => event.outcome === 'unsat' && event.category === 'obligation')).toBe(true);
  for (const event of events) {
    expect(event.tactic).toMatch(/^[a-z-]+$/);
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(event.timeoutMs).toBe(10_000);
  }
  const warm = await session.verify(paths, {
    onQuery: () => {
      throw new Error('unexpected solver attempt');
    },
  });
  expect(warm.reused).toBe(cold.checked);
});

test('the work for a function does not depend on earlier checks', async () => {
  const options = { queryResourceLimit: 200_000 };
  const work = async () => {
    const events: QueryTiming[] = [];
    await verify([hard], { ...options, onQuery: (event) => events.push(event) });
    return events.map(({ strategy, tactic, outcome, resources }) => ({ strategy, tactic, outcome, resources }));
  };
  const first = await work();
  await verify(['examples/native/samples.vts']);
  expect(await work()).toEqual(first);
});

test('an ordering shows cheaply that a sum of squares is not NaN', async () => {
  const file = join(directory, 'squares.js');
  writeFileSync(
    file,
    `/**
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} r
 * @returns {boolean}
 * @ensures !result
 */
export function f(x, y, z, r) { const s = x * x + y * y + z * z; return s > r * r && Number.isNaN(s); }`,
  );
  const report = await verify([file], { numericMode: 'float64', queryResourceLimit: 10_000 });
  expect(report.diagnostics).toEqual([]);
});

test('explicit solver limits apply to main queries and invalidate session reuse', async () => {
  const session = createVerificationSession();
  const paths = ['examples/native/samples.vts'];
  for (const options of [{ queryTimeoutMs: 50000 }, { queryResourceLimit: 500000 }, { queryResourceLimit: 600000 }]) {
    const events: QueryTiming[] = [];
    const result = await session.verify(paths, { ...options, onQuery: (e) => events.push(e) });
    expect(result.diagnostics).toEqual([]);
    expect(result.reused).toBe(0);
    const { queryTimeoutMs: timeoutMs = 10000, queryResourceLimit: resourceLimit = 8000000 } = options as Options;
    expect(events).toContainEqual(
      expect.objectContaining({ strategy: 'solver', tactic: 'main-solver', timeoutMs, resourceLimit }),
    );
  }
  for (const name of ['queryTimeoutMs', 'queryResourceLimit'])
    for (const value of [0, -1, 1.5, NaN, Infinity, 2147483648])
      await expect(session.verify(paths, { [name]: value })).rejects.toThrow(name);
});

test('a resource limit stops the same query at the same step whatever ran before', async () => {
  const first = await trace({ queryResourceLimit: 200000 });
  expect(first.report.verified).toEqual([]);
  expect(first.report.diagnostics.map((d) => d.message)).toEqual([
    'Inconclusive solver result for unproved postcondition. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help',
  ]);
  expect(first.main).toMatchObject({ outcome: 'unknown', resourceLimit: 200000, resources: 200000 });
  // The context counts every query, but each check has its own limit.
  await verify(['examples/native/samples.vts']);
  const second = await trace({ queryResourceLimit: 200000 });
  expect(second.report).toEqual(first.report);
  expect(second.main.resources).toBe(200000);
});

test('the time limit is reported separately from the resource limit', async () => {
  // Let the cheap precondition check finish even on a busy worker. Only the cubic query should time out.
  const { report, main } = await trace({ queryResourceLimit: 2147483647, queryTimeoutMs: 500 });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Inconclusive solver result for unproved postcondition. The solver used its processor time before its resource limit. Tighter bounds may help',
  ]);
  expect(main.outcome).toBe('unknown');
  expect(main.resources).toBeLessThan(main.resourceLimit);
});

test('a check that is interrupted does not cancel the ones after it', async () => {
  const later = join(directory, 'later.ts');
  writeFileSync(
    later,
    Array.from(
      { length: 5 },
      (_, i) => `/** @ensures result === x + ${i}n */\nexport function f${i}(x: bigint): bigint { return x; }`,
    ).join('\n'),
  );
  for (const queryTimeoutMs of [20, 50, 100]) {
    const { diagnostics } = await verify([hard, later], { queryResourceLimit: 2147483647, queryTimeoutMs });
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics[0]!.message).toContain('used its processor time');
  }
});

// The boolean, sample and retry attempts have limits of their own. Exhaust
// each one: none may turn a false or undecided contract into a proof.
test('an exhausted attempt never proves a contract', async () => {
  const file = join(directory, 'false.js');
  writeFileSync(
    file,
    `/**
 * @param {float64} a
 * @param {float64} b
 * @param {float64} c
 * @param {float64} d
 * @returns {float64}
 * @requires Number.isFinite(a + b + c + d)
 * @ensures wrong: result > a
 */
export function f(a, b, c, d) { return Math.sqrt(a * a + b * b + c * c + d * d); }`,
  );
  const ctx = await sharedContext();
  const set = ctx.Solver.prototype.set;
  vi.spyOn(ctx.Solver.prototype, 'set').mockImplementation(function (this: Solver, key: unknown, value?: unknown) {
    return Reflect.apply(set, this, [key, key === 'rlimit' ? 1 : value]);
  });
  try {
    const report = await verify([file], { isolated: true });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/^Inconclusive solver result/)]);
  } finally {
    // sharedContext also replaced contexts.create. Restore it so later
    // resource counts do not inherit this test's terms or solver history.
    vi.restoreAllMocks();
  }
});

test('Z3 applies the resource limit to each check, not to the shared context', async () => {
  const ctx = await getContext();
  const [a, b, c] = ['a', 'b', 'c'].map((name) => ctx.Int.const(name));
  const cube = (x: typeof a) => x.mul(x).mul(x);
  const solver = new ctx.Solver();
  try {
    solver.add(a.gt(0), b.gt(0), c.gt(0), cube(a).add(cube(b)).eq(cube(c)));
    for (const limit of [1000, 1000, 50000]) {
      limitSolver(solver, limit);
      const before = resourceCount(solver);
      expect(await solver.check()).toBe('unknown');
      expect(resourceCount(solver) - before).toBe(limit);
    }
  } finally {
    solver.release();
  }
});

// These checks only find mistakes in contracts, and used most of the time of such functions.
test('simple inputs show in few steps that a contract is possible', async () => {
  const file = join(directory, 'possible.ts');
  writeFileSync(
    file,
    `type DateArg<D extends Date> = D | number | string;
/** @trusted
 * @fresh
 * @ensures date: implies(argument instanceof Date, Object.is(+result, +argument))
 * @ensures number: implies(typeof argument === 'number', Object.is(+result, +new Date(argument))) */
export function toDate<T extends Date>(argument: DateArg<T>): T { return Reflect.construct(Date, [argument]) as T; }
/** @fresh
 * @ensures implies(date instanceof Date && Number.isNaN(+date), Number.isNaN(+result)) */
export function startOfHour<T extends Date>(date: DateArg<T>): T { const d = toDate(date); d.setMinutes(0, 0, 0); return d; }
/** @ensures Number.isInteger(precision) */
export function round(value: number, precision: number): number {
  if (!Number.isInteger(precision)) throw new Error();
  const multiplier = Math.pow(10, precision);
  const scaled = value * multiplier;
  if (Math.abs(scaled) >= 2 ** 52) return value;
  const rounded = Math.round(scaled);
  return ((rounded + 0.5) / multiplier <= value ? rounded + 1 : rounded) / multiplier;
}`,
  );
  const events: QueryTiming[] = [];
  const { verified } = await verify([file], { onQuery: (event) => events.push(event) });
  expect(verified).toEqual(['startOfHour', 'round']);
  const checks = events.filter(({ message }) => /^(?:No result can|Every permitted input)/.test(message));
  // The first sample of `round` has 1 for both inputs and for the unknown Math.pow(10, 1), which is 10. The next one
  // leaves the power to the solver.
  expect(checks.map(({ functionName, strategy, outcome }) => [functionName, strategy, outcome])).toEqual([
    ['startOfHour', 'sample', 'sat'],
    ['startOfHour', 'sample', 'sat'],
    ['round', 'sample', 'unsat'],
    ['round', 'sample', 'sat'],
  ]);
  expect(checks[2]!.resources).toBeLessThan(1000);
  for (const { resources } of checks) expect(resources).toBeLessThan(100_000);
});

test('sampling a zero component finds a normal return for a fractional Date setter', async () => {
  const file = join(directory, 'zero-component.ts');
  writeFileSync(
    file,
    `type DateArg<D extends Date> = D | number | string;
/** @trusted
 * @fresh
 * @ensures date: implies(argument instanceof Date, Object.is(+result, +argument))
 * @ensures number: implies(typeof argument === 'number', Object.is(+result, +new Date(argument))) */
export function toDate<T extends Date>(argument: DateArg<T>): T { return Reflect.construct(Date, [argument]) as T; }
/** @fresh
 * @ensures implies(date instanceof Date && Math.abs(+date) <= 8.6e15 && n >= 0 && n < 24, Math.abs(+result - +date) <= 75*3600000) */
export function setHours<T extends Date>(date:DateArg<T>, n:number):T {const d=toDate(date);d.setHours(n);return d;}`,
  );
  const events: QueryTiming[] = [];
  const report = await verify([file], { onQuery: (event) => events.push(event) });
  expect(report.verified).toEqual(['setHours']);
  const checks = events.filter(({ message }) => message.startsWith('Every permitted input'));
  expect(checks.map(({ strategy, outcome }) => [strategy, outcome])).toEqual([['sample', 'sat']]);
  expect(checks[0]!.resources).toBeLessThan(100_000);
});

// The contract of `toDate` for a number is about a float64, and the goals are about a Date.
test('facts about a float64 that a goal does not name leave it provable and refutable', async () => {
  const file = join(directory, 'unrelated.ts');
  const code = (hours: number) => `import type { int } from '@verifyscript/core';
type DateArg<D extends Date> = D | number | string;
/** @trusted
 * @fresh
 * @ensures date: implies(argument instanceof Date, Object.is(+result, +argument))
 * @ensures number: implies(typeof argument === 'number', Object.is(+result, +new Date(argument))) */
export function toDate<T extends Date>(argument: DateArg<T>): T { return Reflect.construct(Date, [argument]) as T; }
/** @fresh
 * @ensures implies(date instanceof Date && Math.abs(+date) <= 8.6e15 && hours >= 0 && hours <= 23, +result >= +date - ${hours} * 3600000) */
export function setHours<T extends Date>(date: DateArg<T>, hours: int): T { const d = toDate(date); d.setHours(hours); return d; }
/** @fresh
 * @ensures implies(date instanceof Date && !Number.isNaN(+date) && !Number.isNaN(+result), +result < +date + ${hours} * 3600000) */
export function startOfHour<T extends Date>(date: DateArg<T>): T { const d = toDate(date); d.setMinutes(0, 0, 0); return d; }`;
  const run = async (hours: number) => {
    writeFileSync(file, code(hours));
    const { verified, diagnostics } = await verify([file], { queryResourceLimit: 300_000 });
    return { verified, diagnostics: diagnostics.map(({ message, counterexample }) => ({ message, counterexample })) };
  };
  expect(await run(75)).toEqual({ verified: ['setHours', 'startOfHour'], diagnostics: [] });
  const failed = {
    message: 'Postcondition failed',
    counterexample: expect.objectContaining({ date: expect.stringContaining('new Date(') }),
  };
  expect(await run(-24)).toEqual({ verified: [], diagnostics: [failed, failed] });

  writeFileSync(file, code(75).replace('hours: int', 'hours: number'));
  expect((await verify([file])).diagnostics).toEqual([]);

  // Evidence and certificates are about the goal with all of its facts, whichever attempt proved it.
  writeFileSync(file, code(75));
  const { evidence } = await verifyWithEvidence([file], { queryResourceLimit: 300_000 });
  const goals = evidence.map(({ goals }) => goals.find(({ violation }) => violation === 'Postcondition failed'));
  const proved = expect.objectContaining({
    result: 'unsat',
    support: expect.objectContaining({ used: [{ kind: 'callee', name: 'toDate' }] }),
  });
  expect(goals).toEqual([proved, proved]);
  const certified = await verify([file], { queryResourceLimit: 300_000, requireCertificates: true });
  expect(certified.verified).toEqual([]);
  expect(certified.diagnostics).toHaveLength(2);
});

test('a violation without the facts about a float64 is no counterexample', async () => {
  const file = join(directory, 'needed.ts');
  // The result is 1 only because x * x is at most 2 * x for a number from 1 to 2, which takes many steps.
  writeFileSync(
    file,
    `import type { int } from '@verifyscript/core';
/** @trusted
 * @ensures result >= 1 && result <= 2 */
function some(): number { return 1; }
/** @trusted
 * @ensures implies(x * x <= 2 * x, result === 1) */
function pick(x: number): int { return 1; }
/** @ensures result === 1 */
export function one(): int { return pick(some()); }`,
  );
  const events: QueryTiming[] = [];
  const { diagnostics } = await verify([file], { queryResourceLimit: 250_000, onQuery: (event) => events.push(event) });
  expect(events).toContainEqual(expect.objectContaining({ strategy: 'retry', outcome: 'sat' }));
  expect(diagnostics).toEqual([
    expect.objectContaining({
      message: expect.stringMatching(/^Inconclusive solver result for unproved postcondition/),
    }),
  ]);
  expect(diagnostics[0]).not.toHaveProperty('counterexample');
});

test('a missing argument can witness a guard but cannot bypass a precondition', async () => {
  const file = join(directory, 'guard.ts');
  writeFileSync(
    file,
    `/** @ensures result */
export function guard(x: any): boolean {
  if (x == null) return true;
  if (x.length === 1) throw new Error();
  return true;
}
/** @requires x != null
 * @ensures result */
export function required(x: any): boolean {
  if (x.length === 1) throw new Error();
  return true;
}`,
  );
  const events: QueryTiming[] = [];
  const { verified, diagnostics } = await verify([file], { onQuery: (event) => events.push(event) });
  expect(diagnostics).toEqual([]);
  expect(verified).toEqual(['guard', 'required']);
  const returns = events.filter((event) => event.message.startsWith('Every permitted input throws'));
  expect(returns.find((event) => event.functionName === 'guard')).toMatchObject({ strategy: 'sample', outcome: 'sat' });
  expect(returns.find((event) => event.functionName === 'required')).toMatchObject({
    strategy: 'sample',
    outcome: 'unsat',
  });
  expect(returns.findLast((event) => event.functionName === 'required')?.outcome).toBe('sat');
});

test('an impossible contract is found if that takes millions of steps', async () => {
  const file = join(directory, 'impossible.ts');
  writeFileSync(
    file,
    `/** @trusted
 * @ensures result === x / 3
 * @ensures result > x
 * @ensures x > 1 */
function third(x: number): number { return x / 3; }
/** @ensures false */
export function caller(x: number): number { return third(x); }
/** @requires x >= 1
 * @ensures false */
export function thrower(x: number): number { if (Math.floor(x) >= 1) throw new Error(); return 1; }`,
  );
  const events: QueryTiming[] = [];
  const { verified, diagnostics } = await verify([file], { onQuery: (event) => events.push(event) });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([
    'No result can satisfy the contract of third for this call',
    'Every permitted input throws, so the postconditions say nothing',
  ]);
  const steps = events.filter((event) => event.strategy === 'solver' && event.outcome === 'unsat');
  expect(Math.max(...steps.map((event) => event.resources))).toBeGreaterThan(1_000_000);
});

test('the resource budget counts steps across the 32-bit boundary', () => {
  for (const before of [0, 1, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]) {
    for (const used of [0, 1, 2, 8000000, 0xffffffff]) {
      const after = (before + used) % 2 ** 32;
      expect(resourceDelta(before, after)).toBe(used);
    }
  }
});

test('division by a finite constant preserves classifications and sign through truncation', async () => {
  const file = join(directory, 'quotient.ts');
  writeFileSync(
    file,
    `/** @ensures nan: Number.isNaN(result) === Number.isNaN(days)
 * @ensures exact: implies(!Number.isNaN(days / 7), result === Math.trunc(days / 7))
 * @ensures sign: implies(days >= 0, result >= 0) && implies(days <= 0, result <= 0)
 * @ensures integer: implies(Number.isFinite(days), Number.isInteger(result)) */
export function daysToWeeks(days: number): number {
  const result = Math.trunc(days / 7);
  return result === 0 ? 0 : result;
}`,
  );
  const events: QueryTiming[] = [];
  const report = await verify([file], { onQuery: (event) => events.push(event) });
  expect(events.every((e) => e.resources < 3_000_000)).toBe(true);
  expect(report.diagnostics).toEqual([]);
});

test('dates use integer arithmetic for decades and differences between times', async () => {
  const file = join(directory, 'times.ts');
  writeFileSync(
    file,
    `/** @ensures invalid: Number.isNaN(result) === Number.isNaN(+d)
 * @ensures lower: implies(!Number.isNaN(+d), result <= 275760 && result >= -275760) */
export function getDecade(d: Date): number { return Math.floor(d.getFullYear()/10)*10; }
/** @trusted
 * @fresh
 * @ensures valid: implies(!Number.isNaN(+result), Math.abs(+result - +d) <= 53 * 3600000) */
export function start(d: Date): Date { return new Date(+d); }
/** @ensures implies(result, Math.abs(+a - +b) <= 106 * 3600000) */
export function same(a: Date, b: Date): boolean { return +start(a) === +start(b); }`,
  );
  const report = await verify([file], { queryResourceLimit: 300_000 });
  expect(report.diagnostics).toEqual([]);
});

test('a model of a relaxed division is never itself a counterexample or proof', async () => {
  const file = join(directory, 'exact-division.ts');
  writeFileSync(
    file,
    `/** @requires x === 14
 * @ensures result === 2 */
export function correct(x:number):number { return x/7; }
/** @requires x === 14
 * @ensures result === 3 */
export function wrong(x:number):number { return x/7; }
/** @requires x === Number.MAX_VALUE
 * @ensures Number.isFinite(result) */
export function grows(x:number):number { return x/0.5; }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['correct']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('guarded binary64 hue and power in isolated mode', async () => {
  const file = join(directory, 'guarded.js');
  const hue = `/** @param {number} p
 * @param {number} q
 * @param {number} t
 * @returns {number}
 * @ensures implies(t < 0 && t + 1 >= 2 / 3, Object.is(result, p))
 */
export function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}`;
  const power = `export class Light {
  constructor() { this.intensity=1; }
  /** @param {number} power
   * @ensures implies(power >= 0, 0 <= this.intensity && this.intensity <= power)
   */
  set power(power) { this.intensity = power / Math.PI; }
}`;
  const run = async (code: string, queryResourceLimit?: number) => {
    writeFileSync(file, code);
    const events: QueryTiming[] = [];
    const report = await verify([file], {
      isolated: true,
      numericMode: 'float64',
      queryResourceLimit,
      onQuery: (e) => events.push(e),
    });
    return { ...report, steps: events.reduce((total, e) => total + e.resources, 0) };
  };
  // With z3-solver 5.5.0 these cost about 390k and 8k steps respectively.
  for (const code of [hue, power]) {
    const { verified, diagnostics, steps } = await run(code);
    expect(diagnostics).toEqual([]);
    expect(verified).toHaveLength(1);
    expect(steps).toBeLessThan(1_000_000);
  }
  for (const code of [power.replace('/ Math.PI', '* Math.PI'), hue.replace('if (t < 0) t += 1;', '')]) {
    const { diagnostics } = await run(code, 250_000);
    expect(diagnostics[0]?.message).toBe('Postcondition failed');
    expect(diagnostics[0]?.counterexample).toBeDefined();
  }
});

test('a positive scale can be a chain or a rounded product of constants', async () => {
  const file = join(directory, 'power.js');
  const code = `export class PointLight {
  constructor() { this.intensity = 1; }
  /** @ensures implies(this.intensity >= 0, result >= this.intensity)
   * @ensures implies(this.intensity <= 0, result <= this.intensity) */
  get power() { return this.intensity * 4 * Math.PI; }
  /** @param {number} power
   * @ensures implies(power >= 0, 0 <= this.intensity && this.intensity <= power) */
  set power(power) { this.intensity = power / (4 * Math.PI); }
}`;
  const run = async (source: string) => {
    writeFileSync(file, source);
    return verify([file], { isolated: true, numericMode: 'float64', queryResourceLimit: 300_000 });
  };
  expect((await run(code)).verified).toHaveLength(2);
  expect((await run(code.replace('* 4 * Math.PI', '* (Math.PI * 4)'))).verified).toHaveLength(2);
  const wrong = code.replace('* 4 * Math.PI', '* 0.25').replace('/ (4 * Math.PI)', '/ (0.25 * 2)');
  expect((await run(wrong)).verified).toEqual([]);
});

test('comparison with a scaled value preserves both infinities, zeros, NaN and subnormals', async () => {
  const file = join(directory, 'scale.ts');
  writeFileSync(
    file,
    `/** @ensures result === (x >= 0 || x === -Infinity) */
export function larger(x:number): boolean {return 2 * x >= x;}
/** @ensures result === (x <= 0 || x === Infinity) */
export function smaller(x:number): boolean {return x * 2 <= x;}
/** @requires x === -Number.MIN_VALUE
 * @ensures result === false */
export function subnormal(x:number): boolean {return x * 1.25 >= x;}
/** @requires x === 0
 * @ensures result */
export function overflow(x:number): boolean {return x * (Number.MAX_VALUE * 2) >= x;}`,
  );
  const report = await verify([file], { queryResourceLimit: 300_000 });
  expect(report.verified).toEqual(['larger', 'smaller']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('an isolated field of view and exponential interpolation use their input guards', async () => {
  const file = join(directory, 'interpolation.js');
  const fov = `class Lens {
  /** @requires !Number.isNaN(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom)
   * @ensures Object.is(result, (180 / Math.PI) * 2 * Math.atan(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom))
   */
  angle() {return (180 / Math.PI) * 2 * Math.atan(Math.tan((Math.PI / 180) * 0.5 * this.fov) / this.zoom);}
 }`;
  const damp = `/** @param {number} x
 * @param {number} y
 * @param {number} lambda
 * @param {number} dt
 * @requires Number.isFinite(x) && x >= 0 && Number.isFinite(y) && y <= 0
 * @requires Number.isFinite(lambda) && lambda >= 0 && Number.isFinite(dt) && dt >= 0
 * @ensures !Number.isNaN(result)
 */
function damp(x,y,lambda,dt) { const t=1 - Math.exp(-lambda * dt); return (1-t) * x + t * y; }`;

  const run = async (code: string) => {
    writeFileSync(file, code);
    const events: QueryTiming[] = [];
    const report = await verify([file], {
      isolated: true,
      numericMode: 'float64',
      queryResourceLimit: 300_000,
      onQuery: (e) => events.push(e),
    });
    return { ...report, events };
  };
  for (const code of [fov, damp]) {
    const { verified, diagnostics, events } = await run(code);
    expect(diagnostics).toEqual([]);
    expect(verified).toHaveLength(1);
    expect(events.reduce((sum, e) => sum + e.resources, 0)).toBeLessThan(100_000);
    const wrong = await run(code.replace('@ensures ', '@ensures !'));
    expect(wrong.verified).toEqual([]);
  }
});

test('rounded square roots compare at both sides of a power of two', async () => {
  const file = join(directory, 'root.ts');
  writeFileSync(
    file,
    `/** @ensures result === (x >= 4) */
export function guarded(x:number):boolean {return x >= 4 && Math.sqrt(x) > 1;}
/** @requires x >= 0
 * @ensures result === (x >= 1.0000000000000004) */
export function strict(x:number):boolean {return Math.sqrt(x) > 1;}
/** @requires x >= 0
 * @ensures result === (x >= 4) */
export function inclusive(x:number):boolean {return 2 <= Math.sqrt(x);}
/** @requires x === 1.0000000000000002
 * @ensures result */
export function wrong(x:number):boolean {return 1 < Math.sqrt(x);}
/** @requires x === 0.9999999999999999
 * @ensures result */
export function below(x:number):boolean {return Math.sqrt(x) >= 1;}`,
  );
  const report = await verify([file], { numericMode: 'float64', queryResourceLimit: 100_000 });
  expect(report.verified).toEqual(['guarded', 'strict', 'inclusive']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('date setters use signed and half-open bounds on fractional arguments', async () => {
  const file = join(directory, 'components.ts');
  const changes = [
    ['hours', 'd.setHours(n)', '0 <= n && n < 24', 75],
    ['minutes', 'd.setMinutes(n)', '-59 <= n && n <= 59', 75],
    ['seconds', 'd.setSeconds(n)', '0 <= n && n <= 59', 75],
    ['milliseconds', 'd.setMilliseconds(n)', '0 <= n && n <= 999', 75],
    ['day', 'd.setDate(n)', '1 <= n && n <= 31', 840],
    ['dayOfYear', 'd.setMonth(0); d.setDate(n)', '1 <= n && n <= 366', 9120],
  ] as const;
  writeFileSync(
    file,
    changes
      .map(
        ([name, body, range, hours]) => `/** @fresh
 * @ensures implies(Math.abs(+x) <= 8.6e15 && ${range}, Math.abs(+result - +x) <= ${hours} * 3600000) */
export function ${name}(x:Date, n:number):Date {
  const d = new Date(x); ${body}; return d;
}`,
      )
      .join('\n'),
  );
  const report = await verify([file], { queryResourceLimit: 300_000 });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(changes.length);
});

test('a strict bound at zero can be lost when a date setter truncates', async () => {
  const file = join(directory, 'zero.ts');
  writeFileSync(
    file,
    `/** @requires n === 0.5
 * @ensures implies(n > 0, result > 0) */
export function wrong(n:number):number {
  const d = new Date(0); d.setUTCSeconds(n); return +d;
}
/** @requires n === -0.5
 * @ensures implies(n < 0, result < 0) */
export function wrongNegative(n:number):number {
  const d = new Date(0); d.setUTCSeconds(n); return +d;
}`,
  );
  const report = await verify([file], { queryResourceLimit: 300_000 });
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('compare Date and numeric inputs through a trusted conversion with a single guard (#393)', async () => {
  const file = join(directory, 'date-order.ts');
  const conversion = `type Arg = Date | number | string;
/** @trusted
 * @fresh
 * @ensures implies(d instanceof Date, Object.is(+result, +d))
 * @ensures implies(typeof d === 'number', Object.is(+result, +new Date(d))) */
export function toDate(d:Arg):Date {return new Date(d);}
`;
  const both = "typeof a !== 'string' && typeof b !== 'string'";
  const numbers = "typeof a === 'number' && typeof b === 'number'";
  const difference = '+new Date(a) - +new Date(b)';
  const code = ['asc', 'desc']
    .map((name, i) => {
      const less = i ? 1 : -1;
      const order = `${difference} < 0 ? result === ${less} : ${difference} > 0 ? result === ${-less} : Object.is(result, ${difference})`;
      return `/** @ensures implies(${both}, ${order}) */
export function ${name}(a:Arg,b:Arg):number {
  const diff = +toDate(a) - +toDate(b);
  if(diff < 0) return ${less};
  if(diff > 0) return ${-less};
  return diff;
}`;
    })
    .join('\n');
  const relations = ['<', '>', '===']
    .map(
      (op, i) => `/** @ensures implies(${both}, result === (+new Date(a) ${op} +new Date(b))) */
export function compare${i}(a:Arg,b:Arg):boolean {return +toDate(a) ${op} +toDate(b);}`,
    )
    .join('\n');
  writeFileSync(
    file,
    conversion +
      code +
      '\n' +
      relations +
      `
/** @ensures implies(${both}, Object.is(result,${difference})) */
export function diff(a:Arg,b:Arg):number {return +toDate(a) - +toDate(b);}`,
  );
  const check = () => verify([file], { queryResourceLimit: 300_000 });
  expect((await check()).verified).toEqual(['asc', 'desc', 'compare0', 'compare1', 'compare2', 'diff']);
  writeFileSync(file, conversion + code.replaceAll(both, numbers));
  expect((await check()).verified).toEqual(['asc', 'desc']);
  writeFileSync(
    file,
    conversion +
      code.replaceAll('/** @ensures', `/** @requires ${numbers}\n * @ensures`).replaceAll('return diff;', 'return 0;'),
  );
  expect((await check()).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('different exact Date differences can round to the same binary64', async () => {
  const file = join(directory, 'rounded-dates.ts');
  writeFileSync(
    file,
    `/** @requires +a === 8640000000000000 && +b === -8640000000000000 && +c === -8639999999999999
 * @ensures result */
export function coincide(a:Date,b:Date,c:Date):boolean {return Object.is(+a - +b, +a - +c);}
/** @requires +a === 8640000000000000 && +b === -8640000000000000 && +c === -8639999999999999
 * @ensures !result */
export function wrong(a:Date,b:Date,c:Date):boolean {return Object.is(+a - +b, +a - +c);}`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['coincide']);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});
