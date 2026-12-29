import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import type * as Z3Module from 'z3-solver';
import { createVerificationSession, reviewContracts, verify, type QueryTiming } from '../packages/core/src/verify.js';

type Api = Awaited<ReturnType<typeof Z3Module.init>>;
type Low = Api['Z3'];
// Give each Z3 module a small memory limit, and let a test break its calls or its start.
const control = vi.hoisted(() => ({
  modules: 0,
  heaps: [] as WeakRef<object>[],
  start: () => {},
  megabytes: 60,
  inject: undefined as ((z3: Low, em: Api['em']) => void) | undefined,
}));
vi.mock('z3-solver', async (original) => {
  const actual = await original<typeof Z3Module>();
  return {
    ...actual,
    init: async (overrides: Parameters<typeof actual.init>[0]) => {
      control.start();
      control.modules++;
      const api = await actual.init(overrides);
      control.heaps.push(new WeakRef(api.em));
      control.inject?.(api.Z3, api.em);
      const setParam = (key: string, value: unknown) =>
        api.setParam(key, key === 'memory_max_size' ? control.megabytes : value);
      return { ...api, setParam };
    },
  };
});

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-memory-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
beforeEach(async () => {
  control.start = () => {};
  control.megabytes = 60;
  control.inject = undefined;
  await discard();
}, 30000);
let count = 0;
function save(source: string) {
  const file = join(directory, `f${count++}.js`);
  writeFileSync(file, source);
  return file;
}
const light = (name: string, ...ensures: string[]) => `/** @param {number} x
 * @requires x >= 0 && x <= 10
 * @returns {number}
${ensures.map((e) => ` * @ensures ${e}\n`).join('')} */
export function ${name}(x) { return x; }
`;
// An unexpected error discards the module, so that the next check starts one with the test's settings.
async function discard() {
  const stop = new Error('stop');
  const onQuery = () => {
    throw stop;
  };
  await expect(verify([save(light('f', 'result >= 0'))], { onQuery })).rejects.toBe(stop);
  control.modules = 0;
}
// False at a = 2, b = c = 1 only just, and bit-blasting it needs more than the limit.
const heavy = (name: string) => `/** @param {float64} a
 * @param {float64} b
 * @param {float64} c
 * @requires a >= 1 && a <= 2 && b >= 1 && b <= 2 && c >= 1 && c <= 2
 * @returns {float64}
 * @ensures bound: result <= 0.8 */
export function ${name}(a, b, c) { return a * (1 / (Math.sqrt(a * a + b * b + c * c) || 1)); }
`;
const exhausted =
  'Inconclusive solver result for unproved postcondition. The solver ran out of memory while checking heavy. A smaller function may help';

test('running out of memory leaves one function inconclusive and keeps the other results', async () => {
  const file = save(
    light('good', 'result >= 0') +
      light('wrong', 'result >= 5') +
      heavy('heavy') +
      light('later', 'result >= 0') +
      light('laterWrong', 'result >= 5'),
  );
  const session = createVerificationSession();
  const report = await session.verify([file]);
  expect(report.verified).toEqual(['good', 'later']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ message: 'Postcondition failed', counterexample: expect.anything() }),
    expect.objectContaining({ message: exhausted, clause: 'bound' }),
    expect.objectContaining({ message: 'Postcondition failed', counterexample: expect.anything() }),
  ]);
  expect(report.diagnostics[1]).not.toHaveProperty('counterexample');
  expect(control.modules).toBe(2);
  // The session reuses the two proofs, never the inconclusive answer.
  const again = await session.verify([file]);
  expect(again).toMatchObject({ verified: ['good', 'later'], reused: 2, checked: 3 });
  expect(again.diagnostics[1]!.message).toBe(exhausted);
});

test('a long regular expression leaves one function inconclusive and keeps the other results', async () => {
  control.megabytes = 1500;
  const long = `/** @param {string} x
 * @returns {boolean}
 * @ensures result === result */
export function long(x) { return /^${'[aA][bB]'.repeat(1500)}$/.test(x); }
`;
  const file = save(
    light('good', 'result >= 0') + long + light('later', 'result >= 0') + light('wrong', 'result >= 5'),
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['good', 'later']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      line: 9,
      message: expect.stringMatching(
        /^Inconclusive solver result.*The solver ran out of stack space while checking long\. A smaller function/,
      ),
    }),
    expect.objectContaining({ message: 'Postcondition failed', counterexample: expect.anything() }),
  ]);
  expect(control.modules).toBe(2);
});

// Leave less room in the heap than Z3 may use, so that an allocation passes its end. Each check starts two threads with
// a stack of 21 MB, which can stay for a while after it. So `good` can need 170 MB, and `heavy` needs more than 300 MB.
test('a crash of Z3 at the end of the heap is an inconclusive result', async () => {
  control.megabytes = 1500;
  control.inject = (_, em) => {
    control.inject = undefined;
    expect(em._malloc(1_930_000_000)).toBeGreaterThan(0);
  };
  const file = save(light('good', 'result >= 0') + heavy('heavy') + light('later', 'result >= 0', 'result >= 5'));
  const report = await verify([file], { queryResourceLimit: 3_000_000 });
  expect(report.verified).toEqual(['good']);
  // The goal that reaches the end depends on what Z3 allocated before.
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(/^Inconclusive solver result.*The solver ran out of memory/),
    'Postcondition failed',
  ]);
  expect(control.modules).toBe(2);
});

// The start of a check runs on the main thread, before there is a promise to await.
test('a crash of Z3 while a check starts is an inconclusive result', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  control.inject = (_, em) => {
    control.inject = undefined;
    const { ccall } = em;
    let checks = 0;
    em.ccall = (name: string, ...rest: unknown[]) => {
      // The first check starts the threads.
      if (name !== 'async_Z3_solver_check_assumptions' || !checks++) return ccall(name, ...rest);
      const reason = 'Cannot enlarge memory arrays';
      const { PThread } = em;
      const workers = [...PThread.runningWorkers, ...PThread.unusedWorkers];
      expect(workers).not.toEqual([]);
      em.onAbort(reason);
      // A thread that ended just before must not enter the module, where the crashed one can hold a lock.
      for (const worker of workers) worker.onmessage({ data: { cmd: 'cleanupThread', thread: worker.pthread_ptr } });
      expect(PThread.unusedWorkers).toEqual([]);
      throw new Error(reason);
    };
  };
  const file = save(light('good', 'result >= 0', 'result <= 10') + light('later', 'result >= 0'));
  const report = await verify([file]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off('unhandledRejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
  expect(report.verified).toEqual(['later']);
  expect(report.diagnostics).toMatchObject([{ message: expect.stringContaining('The solver ran out of memory') }]);
});

// Some steps of Z3 look at neither the resource limit nor the time limit.
test('a check that does not end is stopped after its time limit, and leaves one function inconclusive', async () => {
  control.megabytes = 1000;
  control.inject = (_, em) => {
    control.inject = undefined;
    const { ccall } = em;
    let checks = 0;
    // The thread of the second check never answers.
    em.ccall = (name: string, ...rest: unknown[]) =>
      name === 'async_Z3_solver_check_assumptions' && ++checks === 2 ? undefined : ccall(name, ...rest);
  };
  const file = save(light('stuck', 'result >= 0') + light('later', 'result >= 0') + light('wrong', 'result >= 5'));
  const report = await verify([file], { queryTimeoutMs: 1000 });
  expect(report.verified).toEqual(['later']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Inconclusive solver result for Missing return. The solver did not stop at its time limit while checking stuck. A smaller function may help',
    'Postcondition failed',
  ]);
  expect(control.modules).toBe(2);
}, 30_000);

// End the module as Emscripten does when native code calls abort().
function abort(em: Api['em']): never {
  em.onAbort('native code called abort()');
  throw new WebAssembly.RuntimeError('Aborted(native code called abort())');
}

// Z3 allocates while it frees a solver, and aborts if that passes its memory limit.
test('running out of memory is reported as such although freeing the solver would crash', async () => {
  control.inject = (z3, em) => {
    control.inject = undefined;
    const { get_error_code: code, solver_dec_ref: free } = z3;
    let full = false;
    z3.get_error_code = (c) => {
      const result = code(c);
      full ||= result === 7;
      return result;
    };
    z3.solver_dec_ref = (...args) => {
      if (full) abort(em);
      free(...args);
    };
  };
  const report = await verify([save(light('good', 'result >= 0') + heavy('heavy') + light('later', 'result >= 0'))]);
  expect(report.verified).toEqual(['good', 'later']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([exhausted]);
  expect(control.modules).toBe(2);
});

test('an abort of Z3 leaves one function inconclusive, and the crashed module answers nothing more', async () => {
  let current = '';
  let aborted = false;
  let after = 0;
  control.inject = (z3, em) => {
    control.inject = undefined;
    const { solver_dec_ref: free, solver_check_assumptions: check } = z3;
    z3.solver_check_assumptions = (...args) => {
      if (aborted) after++;
      return check(...args);
    };
    z3.solver_dec_ref = (...args) => {
      if (current !== 'aborts') return free(...args);
      aborted = true;
      abort(em);
    };
  };
  const file = save(
    light('good', 'result >= 0', 'result <= 10') +
      light('aborts', 'result >= 0', 'result <= 10') +
      light('later', 'result >= 0') +
      light('wrong', 'result >= 5'),
  );
  const report = await verify([file], { onQuery: ({ functionName }) => (current = functionName) });
  expect(aborted).toBe(true);
  expect(report.verified).toEqual(['good', 'later']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(/^Inconclusive solver result for .*The solver crashed while checking aborts\. A smaller/),
    'Postcondition failed',
  ]);
  expect(after).toBe(0);
  expect(control.modules).toBe(2);
});

test('a caller of the inconclusive function is not verified', async () => {
  const caller = `/** @returns {float64}
 * @ensures result <= 0.8 */
export function caller() { return heavy(1, 1, 1); }
`;
  const report = await verify([save(heavy('heavy') + caller)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([exhausted, 'Unverified callee heavy']);
});

// Fail one call as Z3 does: no result, an error code, and no error in later calls.
function failOnce(z3: Low, name: 'solver_pop' | 'solver_push' | 'mk_fpa_sort_64', givenNth: number) {
  let nth = givenNth;
  const calls = z3 as unknown as Record<string, (...args: unknown[]) => unknown>;
  const { [name]: call, get_error_code: code } = calls;
  let failed = false;
  calls[name] = (...args) => {
    if (--nth) return call!(...args);
    failed = true;
    return 0;
  };
  calls.get_error_code = (...args) => (failed ? 7 : code!(...args));
  // Every other call clears the error.
  for (const [other, run] of Object.entries(calls))
    if (/^(?:solver_|mk_|model_)/.test(other) && other !== name)
      calls[other] = (...args) => {
        failed = false;
        return run(...args);
      };
}

test.each(['solver_pop', 'solver_push', 'mk_fpa_sort_64'] as const)(
  'memory that runs out in %s never proves a false contract',
  async (name) => {
    for (const nth of [1, 2, 3]) {
      await discard();
      control.inject = (z3) => {
        control.inject = undefined;
        failOnce(z3, name, nth);
      };
      const report = await verify([save(light('f', 'result >= 0', 'result >= 5') + light('g', 'result >= 0'))]);
      expect(report.verified).toEqual(['g']);
      expect(report.diagnostics.map((d) => d.message)).toEqual([
        expect.stringMatching(/^Inconclusive solver result.*The solver ran out of memory/),
      ]);
    }
  },
);

test('functions stay inconclusive when no new heap fits', async () => {
  const file = save(light('good', 'result >= 0') + heavy('heavy') + light('later', 'result >= 0'));
  control.start = () => {
    if (control.modules) throw new RangeError('WebAssembly.Memory(): could not allocate memory');
  };
  const report = await verify([file]);
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    exhausted,
    'Inconclusive solver result. The solver ran out of memory while checking later. A smaller function may help',
  ]);
});

test('running out of memory while simplifying keeps the violations found', async () => {
  const file = save(light('wrong', 'result >= 5') + light('other', 'result >= 7'));
  const onQuery = (event: QueryTiming) => {
    if (event.strategy === 'simplify') throw new Error('out of memory');
  };
  const { verified, diagnostics } = await verify([file], { onQuery });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => [d.message, Number(d.counterexample!.x) < 7])).toEqual([
    ['Postcondition failed', true],
    ['Postcondition failed', true],
  ]);
  await expect(
    verify([file], {
      onQuery: ({ strategy }) => {
        if (strategy === 'simplify') throw new Error('other');
      },
    }),
  ).rejects.toThrow('other');
});

test('a review case without memory is inconclusive', async () => {
  let queries = 0;
  const onQuery = () => {
    if (++queries === 4) throw new Error('out of memory');
  };
  const { verified, review } = await reviewContracts([save(light('f', 'result >= 0'))], { onQuery });
  expect(verified).toEqual(['f']);
  expect(review.map((item) => item.status)).toEqual(['inconclusive', 'allowed', 'equivalent']);
  expect(review[0]!.reason).toMatch(/The solver ran out of memory/);
});

test('a discarded module can be collected with its heap', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  await verify([save(light('f', 'result >= 0'))]);
  const { waitAsync } = Atomics as { waitAsync?: unknown };
  const heap = control.heaps.at(-1)!;
  expect(heap.deref() === undefined).toBe(false);
  await discard();
  await expect
    .poll(
      async () => {
        await sleep(50);
        gc();
        return heap.deref() === undefined;
      },
      { timeout: 10000 },
    )
    .toBe(true);
  expect((Atomics as { waitAsync?: unknown }).waitAsync).toBe(waitAsync);
});
