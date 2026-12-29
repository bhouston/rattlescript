import { expect, test } from 'vitest';
import { findPromiseCounterexample, replayPromises, type PromiseProperty } from '../packages/core/src/promise-order.js';

function requests(guarded: boolean, deliveries: string[]): PromiseProperty {
  return async (schedule) => {
    let latest: string;
    let displayed: string | undefined;
    const load = (id: string) => {
      latest = id;
      return schedule(id, Promise.resolve(id)).then((value) => {
        deliveries.push(value);
        if (!guarded || latest === id) displayed = value;
      });
    };
    await Promise.all([load('old'), load('new')]);
    return displayed === 'new';
  };
}

test('reverse delivery reproduces the stale response and the guard handles both orders', async () => {
  const log: string[] = [];
  const broken = requests(false, log);
  const finding = await findPromiseCounterexample(broken);
  expect(finding).toEqual({ status: 'failed', trace: ['new', 'old'], runs: 2 });
  expect(log).toEqual(['old', 'new', 'new', 'old']);
  log.length = 0;
  expect(await replayPromises(broken, finding.trace)).toEqual({ ...finding, runs: 1 });
  expect(log).toEqual(['new', 'old']);
  log.length = 0;
  expect(await findPromiseCounterexample(requests(true, log))).toMatchObject({ status: 'passed', runs: 2 });
  expect(log).toEqual(['old', 'new', 'new', 'old']);
});

test('seeded permutations after both endpoints replay in a fresh batch', async () => {
  const labels = ['a', 'b', 'c'];
  const run = async () => {
    const traces: string[] = [];
    const property: PromiseProperty = async (schedule) => {
      const events: string[] = [];
      await Promise.all(labels.map((id) => schedule(id, Promise.resolve(id)).then((value) => events.push(value))));
      traces.push(events.join(''));
      return true;
    };
    const result = await findPromiseCounterexample(property, { seed: 114, numRuns: 8 });
    expect(result.runs).toBe(8);
    expect(traces.slice(0, 2)).toEqual(['abc', 'cba']);
    expect(new Set(traces).size).toBeGreaterThan(2);
    expect(result.trace.join('')).toBe(traces[7]);
    await replayPromises(property, result.trace);
    expect(traces[8]).toBe(traces[7]);
    return traces;
  };
  expect(await run()).toEqual(await run());
});

test('delivery waits for the chosen task and propagates rejections in order', async () => {
  const log: string[] = [];
  const property: PromiseProperty = async (schedule) => {
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = schedule('first', Promise.reject(new Error('first'))).catch((error: Error) =>
      log.push(error.message),
    );
    const later = schedule('later', delayed).then(() => log.push('later'));
    queueMicrotask(release);
    await Promise.all([first, later]);
    return true;
  };
  expect((await replayPromises(property, ['later', 'first'])).status).toBe('passed');
  expect(log).toEqual(['later', 'first']);
});

test('a timeout reports only released labels and never delivers a late result', async () => {
  let complete!: () => void;
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const log: string[] = [];
  const result = await findPromiseCounterexample(
    async (schedule) => {
      const done = schedule('done', Promise.resolve('done')).then((value) => log.push(value));
      const stalled = schedule('pending', pending).then(() => log.push('late'));
      await Promise.all([done, stalled]);
      return false;
    },
    { timeout: 100 },
  );
  expect(result).toEqual({ status: 'timeout', trace: ['done'], runs: 1 });
  complete();
  await new Promise((resolve) => setImmediate(resolve));
  expect(log).toEqual(['done']);
});

test('invalid schedules, invalid limits and exceptions are rejected', async () => {
  for (const trace of [['old'], ['old', 'old'], ['new', 'unknown']]) {
    await expect(replayPromises(requests(false, []), trace)).rejects.toThrow(/permutation/);
  }
  await expect(findPromiseCounterexample(requests(false, []), { maxTasks: 1 })).rejects.toThrow(/task limit/);
  for (const options of [{ numRuns: 0 }, { timeout: Infinity }, { maxTasks: 0.5 }, { seed: -1 }]) {
    await expect(findPromiseCounterexample(requests(false, []), options)).rejects.toThrow(RangeError);
  }
  await expect(
    findPromiseCounterexample(async (schedule) => {
      await Promise.all([schedule('x', Promise.resolve()), schedule('x', Promise.resolve())]);
      return true;
    }),
  ).rejects.toThrow(/distinct/);
  await expect(
    findPromiseCounterexample(async (schedule) => {
      await schedule('x', Promise.resolve());
      await schedule('y', Promise.resolve());
      return true;
    }),
  ).rejects.toThrow(/first await/);
  await expect(
    findPromiseCounterexample(async (schedule) => {
      await schedule('x', Promise.reject(new Error('unhandled task')));
      return true;
    }),
  ).rejects.toThrow('unhandled task');
});
