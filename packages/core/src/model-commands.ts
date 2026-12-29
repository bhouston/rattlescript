import { nextState, validSeed } from './verified-sampling.js';

/** A trusted synchronous comparison between a model and an implementation. */
export interface CommandModel<M, R> {
  /** Create fresh, independent state for every run, reduction and replay. */
  setup: () => {
    /** Reference state used to decide which operations are legal. */
    model: M;
    /** Implementation under test. */
    real: R;
  };
  /** Named operations. Keep names stable so saved traces can be replayed. */
  commands: Record<
    string,
    {
      /** Test legality before execution. Omit for an unconditional operation. */
      enabled?: (model: Readonly<M>) => boolean;
      /** Apply the same operation to the model and the implementation. */
      run: (model: M, real: R) => void;
    }
  >;
  /** Compare the observable states after each command. */
  matches: (model: Readonly<M>, real: Readonly<R>) => boolean;
}

/** Limits for a bounded command search. */
export interface CommandOptions {
  /** Unsigned 32-bit seed. Defaults to 114. */
  seed?: number;
  /** Maximum generated runs and, separately, maximum reduction attempts. Defaults to 100. */
  numRuns?: number;
  /** Maximum operations per generated run. Defaults to 16. */
  maxSteps?: number;
}

/** The first disagreement or illegal command in a replay, if any. */
export type CommandReplay =
  | {
      /** Every step was legal and the states agreed after each step. */
      status: 'matched';
    }
  | {
      /** A disabled or missing command is illegal. A false comparison means the states diverged. */
      status: 'illegal' | 'diverged';
      /** One-based position in the trace. */
      step: number;
    };

function checked(value: boolean): boolean {
  if (typeof value !== 'boolean') throw new TypeError('Expected a synchronous boolean predicate');
  return value;
}

function run<M, R>(
  test: CommandModel<M, R>,
  limit: number,
  choose: (index: number, enabled: (name: string) => boolean) => string | null | undefined,
): CommandReplay {
  const state = test.setup();
  if (!('model' in state && 'real' in state)) throw new TypeError('Expected synchronous setup of model and real');
  const { model, real } = state;
  const enabled = (name: string) => {
    if (!Object.hasOwn(test.commands, name)) return false;
    const command = test.commands[name];
    return !command.enabled || checked(command.enabled(model));
  };
  for (let i = 0; i < limit; i++) {
    const name = choose(i, enabled);
    if (name === undefined) break;
    if (name === null) return { status: 'illegal', step: i + 1 };
    const result: unknown = test.commands[name].run(model, real);
    if (result && typeof result === 'object' && 'then' in result) throw new TypeError('Expected a synchronous command');
    if (!checked(test.matches(model, real))) return { status: 'diverged', step: i + 1 };
  }
  return { status: 'matched' };
}

/** Execute a saved command trace on fresh state. Stop before the first illegal operation or after the first mismatch. */
export function replayCommands<M, R>(test: CommandModel<M, R>, trace: readonly string[]): CommandReplay {
  return run(test, trace.length, (index, enabled) => {
    const name = trace[index];
    return typeof name === 'string' && enabled(name) ? name : null;
  });
}

/**
 * Generate legal command sequences, then try deleting chunks from the shortest
 * failure found. Return its command names, one-based divergence step and seed.
 * An undefined result means the bounded tests found no mismatch. This runs
 * trusted callbacks directly and propagates exceptions. It produces no proof.
 */
export function findCommandCounterexample<M, R>(
  test: CommandModel<M, R>,
  options: CommandOptions = {},
):
  | {
      /** Command names through the first mismatch, suitable for replayCommands. */
      trace: string[];
      /** One-based position of the first mismatch in the reduced trace. */
      step: number;
      /** Seed used for the original command search. */
      seed: number;
    }
  | undefined {
  const { seed = 114, numRuns = 100, maxSteps = 16 } = options;
  if (!validSeed(seed)) throw new RangeError('Expected a uint32 seed');
  if (![numRuns, maxSteps].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new RangeError('Expected positive integer run and step limits');
  const names = Object.keys(test.commands);
  let state = seed;
  let best: string[] | undefined;
  for (let trial = 0; trial < numRuns; trial++) {
    const trace: string[] = [];
    const outcome = run(test, best ? best.length - 1 : maxSteps, (_, enabled) => {
      const choices = names.filter(enabled);
      if (!choices.length) return;
      state = nextState(state);
      const command = choices[Math.floor((state / 2 ** 32) * choices.length)];
      trace.push(command);
      return command;
    });
    if (outcome.status === 'diverged') {
      best = trace;
      if (best.length === 1) break;
    }
  }
  if (!best) return;
  let reduced: string[] = best;
  // Replaying every candidate from scratch also rechecks guards whose
  // prerequisites may have disappeared when a command was deleted.
  let attempts = 0;
  for (let size = Math.floor(reduced.length / 2); size > 0 && attempts < numRuns; size = Math.floor(size / 2)) {
    for (let i = 0; i + size <= reduced.length && attempts < numRuns;) {
      const candidate = reduced.toSpliced(i, size);
      attempts++;
      const result = replayCommands(test, candidate);
      if (result.status === 'diverged') reduced = candidate.slice(0, result.step);
      else i++;
    }
  }
  return { trace: reduced, step: reduced.length, seed };
}
