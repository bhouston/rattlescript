import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import type { Solver } from 'z3-solver';
import { getContext } from '../packages/core/src/engine.js';
import { limitSolver, resourceCount } from '../packages/core/src/solver-limits.js';
import { createVerificationSession, verify, type Options, type QueryTiming } from '../packages/core/src/verify.js';
import { sharedContext } from './shared-context.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-limits-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
// True, but not settled by a few hundred thousand solver steps.
const hard = join(directory, 'cubes.rts');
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
  const paths = ['examples/native/samples.rts'];
  const cold = await session.verify(paths, { onQuery: (event) => events.push(event) });
  expect(cold.diagnostics).toEqual([]);
  expect(events).toContainEqual(
    expect.objectContaining({ functionName: 'sample', goal: 1, category: 'feasibility', outcome: 'sat' }),
  );
  expect(events.some((event) => event.outcome === 'unsat' && event.category === 'obligation')).toBe(true);
  for (const event of events) {
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(event.timeoutMs).toBeGreaterThan(0);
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
    return events.map(({ strategy, outcome, resources }) => ({ strategy, outcome, resources }));
  };
  const first = await work();
  await verify(['examples/native/samples.rts']);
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
  const paths = ['examples/native/samples.rts'];
  for (const options of [{ queryTimeoutMs: 50000 }, { queryResourceLimit: 500000 }, { queryResourceLimit: 600000 }]) {
    const events: QueryTiming[] = [];
    const result = await session.verify(paths, { ...options, onQuery: (e) => events.push(e) });
    expect(result.diagnostics).toEqual([]);
    expect(result.reused).toBe(0);
    const { queryTimeoutMs: timeoutMs = 60000, queryResourceLimit: resourceLimit = 8000000 } = options as Options;
    expect(events).toContainEqual(expect.objectContaining({ strategy: 'solver', timeoutMs, resourceLimit }));
  }
  for (const name of ['queryTimeoutMs', 'queryResourceLimit'])
    for (const value of [0, -1, 1.5, NaN, Infinity, 2147483648])
      await expect(session.verify(paths, { [name]: value })).rejects.toThrow(name);
});

test('a resource limit stops the same query at the same step whatever ran before', async () => {
  const first = await trace({ queryResourceLimit: 200000 });
  expect(first.report.verified).toEqual([]);
  expect(first.report.diagnostics.map((d) => d.message)).toEqual([
    'Inconclusive solver result for Postcondition failed. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help',
  ]);
  expect(first.main).toMatchObject({ outcome: 'unknown', resourceLimit: 200000, resources: 200000 });
  // The context counts every query, but each check has its own limit.
  await verify(['examples/native/samples.rts']);
  const second = await trace({ queryResourceLimit: 200000 });
  expect(second.report).toEqual(first.report);
  expect(second.main.resources).toBe(200000);
});

test('the time limit is reported separately from the resource limit', async () => {
  const { report, main } = await trace({ queryResourceLimit: 2147483647, queryTimeoutMs: 50 });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Inconclusive solver result for Postcondition failed. The solver used its processor time before its resource limit. Tighter bounds may help',
  ]);
  expect(main.outcome).toBe('unknown');
  expect(main.resources).toBeLessThan(main.resourceLimit);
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
  const spy = vi.spyOn(ctx.Solver.prototype, 'set').mockImplementation(function (
    this: Solver,
    key: unknown,
    value?: unknown,
  ) {
    return Reflect.apply(set, this, [key, key === 'rlimit' ? 1 : value]);
  });
  try {
    const report = await verify([file], { isolated: true });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/^Inconclusive solver result/)]);
  } finally {
    spy.mockRestore();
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
