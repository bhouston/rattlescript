import { expect, it } from 'vitest';
import { findCommandCounterexample, replayCommands, type CommandModel } from '../packages/core/src/model-commands.js';

type Account = { balance: number };
const bank = (fixed = false): CommandModel<Account, Account> => ({
  setup: () => ({ model: { balance: 0 }, real: { balance: 0 } }),
  commands: {
    deposit: {
      run(m, r) {
        m.balance++;
        r.balance++;
      },
    },
    withdraw: {
      enabled: (m) => m.balance > 0,
      run(m, r) {
        if (m.balance <= 0) throw Error('Illegal withdrawal');
        m.balance--;
        if (fixed) r.balance--;
      },
    },
  },
  matches: (m, r) => m.balance === r.balance,
});

it('finds the first difference and replays it on the repaired implementation', () => {
  const failure = findCommandCounterexample(bank());
  expect(failure).toEqual({ trace: ['deposit', 'withdraw'], step: 2, seed: 114 });
  const trace = failure!.trace;
  expect(replayCommands(bank(), [...trace, 'deposit'])).toEqual({ status: 'diverged', step: 2 });
  expect(replayCommands(bank(true), trace)).toEqual({ status: 'matched' });
  expect(findCommandCounterexample(bank(true))).toBeUndefined();
  expect(findCommandCounterexample(bank(), { maxSteps: 1 })).toBeUndefined();
});

it('removes a redundant command, retaining the prerequisite on fresh state', () => {
  const test = bank();
  const runs: string[][] = [];
  const setup = test.setup;
  test.setup = () => {
    runs.push([]);
    return setup();
  };
  test.commands = { inspect: { run() {} }, ...test.commands };
  for (const [name, command] of Object.entries(test.commands)) {
    const run = command.run;
    command.run = (model, real) => {
      runs.at(-1)!.push(name);
      run(model, real);
    };
  }
  const search = () => findCommandCounterexample(test, { seed: 114, maxSteps: 3, numRuns: 2 });
  const failure = search();
  expect(runs[0]).toEqual(['inspect', 'deposit', 'withdraw']);
  expect(failure?.trace).toEqual(['deposit', 'withdraw']);
  expect(runs).toContainEqual([]); // deleting the deposit disables the withdrawal
  expect(search()).toEqual(failure);
});

it('an unknown, inherited or disabled operation cannot run', () => {
  for (const name of ['unknown', 'constructor', 'withdraw']) {
    expect(replayCommands(bank(), [name])).toEqual({ status: 'illegal', step: 1 });
  }
  const test = bank();
  delete test.commands.deposit;
  expect(findCommandCounterexample(test)).toBeUndefined();
});

it('rejects invalid limits and asynchronous callbacks, and propagates exceptions', () => {
  for (const options of [{ numRuns: 0 }, { seed: -1 }, { seed: 2 ** 32 }, { maxSteps: 1.5 }]) {
    expect(() => findCommandCounterexample(bank(), options)).toThrow(RangeError);
  }
  const test = bank();
  const replay = () => replayCommands(test, ['deposit']);
  Object.assign(test.commands.deposit, { run: () => Promise.resolve() });
  expect(replay).toThrow(/synchronous/);
  test.commands.deposit.run = () => {
    throw Error('unavailable');
  };
  expect(replay).toThrow('unavailable');
});
