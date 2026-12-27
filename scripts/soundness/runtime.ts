// Run-time meaning of the contract helpers. The replayed modules import this
// file in place of @rattlescript/core.
export { withinAbsolute, withinRelative, withinUlps, withinMidpoint } from '../../packages/core/src/error-budget.js';
export {
  boundedSequence,
  firstMaximum,
  firstMinimum,
  noNaN,
  someAtLeast,
  uintRange,
  validCapacity,
  writableRanges,
} from '../../packages/core/src/annotations.js';

/** `error` is the first violation or the exhausted budget. The code that runs can catch what it throws. */
export const state: { active: boolean; ticks: number; error?: Error } = { active: false, ticks: 0 };
/** A promise of the checker that did not hold while the code ran. */
export class Violation extends Error {
  constructor(message: string) {
    super(message);
    state.error ??= this;
  }
}
export function tick() {
  if (++state.ticks > 20_000) throw (state.error ??= tick.budget);
}
tick.budget = new Error('Step budget exhausted');

/** Runs at the start of every top-level function to check nested calls. */
export function enter(contract: () => { requires?: ((...a: unknown[]) => unknown)[] }, self: unknown, args: unknown[]) {
  tick();
  if (!state.active) return;
  state.active = false;
  try {
    for (const test of contract().requires ?? [])
      if (test.apply(self, args) !== true) throw new Violation('called a function without its precondition: ' + test);
  } finally {
    state.active = true;
  }
}
function promise(condition: boolean, message: string) {
  if (state.active && !condition) throw new Violation(message);
}
export const requires = () => {};
export const ensures = () => {};
export const decreases = () => {};
export const assert = (condition: boolean) => promise(condition, 'an assertion is false');
export const invariant = (condition: boolean) => promise(condition, 'a loop invariant is false');
export function forall(lower: number, upper: number, test: (i: number) => boolean) {
  for (let i = lower; i < upper; i++) {
    tick();
    if (!test(i)) return false;
  }
  return true;
}
export const exists = (lower: number, upper: number, test: (i: number) => boolean) =>
  !forall(lower, upper, (i) => !test(i));
export const implies = (condition: boolean, consequence: boolean) => !condition || consequence;
const unsigned = (bits: number) => ({ MIN_VALUE: 0, MAX_VALUE: 2 ** bits - 1 });
const signed = (bits: number) => ({ MIN_VALUE: -(2 ** (bits - 1)), MAX_VALUE: 2 ** (bits - 1) - 1 });
export const Uint8 = unsigned(8);
export const Uint16 = unsigned(16);
export const Uint32 = unsigned(32);
export const Int8 = signed(8);
export const Int16 = signed(16);
export const Int32 = signed(32);
