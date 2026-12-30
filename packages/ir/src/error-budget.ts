import { validBounds, validBudget, inBounds } from './verified-es.js';

/** Required finiteness, inclusive bounds or error budget. */
export type BoundContract =
  | {
      /** Condition to check. */
      kind: 'finite';
    }
  | {
      /** Condition to check. */
      kind: 'between';
      /** Inclusive lower bound. */
      min: number;
      /** Inclusive upper bound. */
      max: number;
    }
  | {
      /** Condition to check. */
      kind: 'absolute' | 'relative' | 'ulp';
      /** Expected result. */
      reference: number;
      /** Maximum permitted error in the selected metric. */
      tolerance: number;
    };

const sign = 1n << 63n;
const unit = 1n << 1074n;
const bits = new DataView(new ArrayBuffer(8));

function encoding(value: number) {
  bits.setFloat64(0, value);
  return bits.getBigUint64(0);
}

// Monotone bit rank, with -0 immediately below +0.
export function rank(value: number) {
  const word = encoding(value);
  return word >= sign ? ~word + sign : word;
}

// Exact signed multiples of the least subnormal. Subtracting endpoints or
// multiplying a relative budget in binary64 could round a failure into a pass.
function units(value: number) {
  const word = encoding(Math.abs(value));
  const exponent = word >> 52n;
  const magnitude = exponent === 0n ? word : ((word & ((1n << 52n) - 1n)) + (1n << 52n)) << (exponent - 1n);
  return value < 0 ? -magnitude : magnitude;
}
function abs(value: bigint) {
  return value < 0n ? -value : value;
}

export function predicate(contract: BoundContract) {
  if (contract.kind === 'finite') return Number.isFinite;
  if (contract.kind === 'between') {
    const { min, max } = contract;
    if (!validBounds(min, max)) throw new Error('Expected ordered finite bounds');
    return (x: number) => inBounds(x, min, max);
  }
  const { reference, tolerance, kind } = contract;
  if (!validBudget(reference, tolerance)) throw new Error('Expected finite reference and finite nonnegative tolerance');
  if (kind === 'ulp') {
    if (!Number.isSafeInteger(tolerance)) throw new Error('Expected a safe integer ULP tolerance');
    return (x: number) => Number.isFinite(x) && abs(rank(x) - rank(reference)) <= BigInt(tolerance);
  }
  if (kind === 'absolute')
    return (x: number) => Number.isFinite(x) && abs(units(x) - units(reference)) <= units(tolerance);
  if (kind !== 'relative' || reference === 0) throw new Error('Expected relative contract with nonzero reference');
  return (x: number) =>
    Number.isFinite(x) && abs(units(x) - units(reference)) * unit <= units(tolerance) * abs(units(reference));
}

export const errorChecks = ['withinAbsolute', 'withinRelative', 'withinUlps', 'withinMidpoint'];

/** Compare the output against the exact midpoint of two binary64 coordinates. */
export function withinMidpoint(actual: number, lo: number, hi: number, tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Expected a finite nonnegative tolerance');
  return (
    [actual, lo, hi].every(Number.isFinite) && abs(2n * units(actual) - units(lo) - units(hi)) <= 2n * units(tolerance)
  );
}

/** Compare finite numbers using an absolute error budget without rounding the difference. */
export function withinAbsolute(actual: number, reference: number, tolerance: number) {
  return Number.isFinite(reference) && predicate({ kind: 'absolute', reference, tolerance })(actual);
}

/** Compare finite numbers using a relative budget scaled by the magnitude of a nonzero reference. */
export function withinRelative(actual: number, reference: number, tolerance: number) {
  return Number.isFinite(reference) && reference !== 0 && predicate({ kind: 'relative', reference, tolerance })(actual);
}

/** Compare finite numbers in binary64 encoding steps, counting the two zero signs as adjacent. */
export function withinUlps(actual: number, reference: number, tolerance: number) {
  return Number.isFinite(reference) && predicate({ kind: 'ulp', reference, tolerance })(actual);
}
