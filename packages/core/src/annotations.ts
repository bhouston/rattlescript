// Type-only proof annotations. These have no runtime representation.
/** Pure callback with no precondition and a result strictly greater than its argument. */
export type IncreasingBigInt = (value: bigint) => bigint;
/** Pure step increasing its first argument for every read-only context. */
export type GrowingStep<T> = (value: bigint, context: T) => bigint;
/**
 * A JavaScript number treated as a safe integer, including in mixed numeric mode.
 */
export type int = number;
/**
 * An IEEE 754 binary64 number, including infinities, signed zeros and NaN.
 */
export type float64 = number;
/**
 * A number already rounded to binary32 precision. Use `Math.fround` to round a computed value.
 */
export type float32 = number;
/** A safe integer in [0, 255]. */
export type uint8 = number;
/** A safe integer in [0, 4294967295]. */
export type uint32 = number;
/** A safe integer greater than or equal to zero. */
export type NonNegativeInteger = number;
/** A finite binary64 number. */
export type FiniteNumber = number;
/** A binary64 number in [0, 1]. */
export type NormalizedFloat = number;

/**
 * Declare a precondition before the first executable statement.
 *
 * The verifier assumes this condition inside the function and checks it at each
 * verified call. In ordinary JavaScript or TypeScript this helper also checks it at runtime.
 *
 * @param condition - Condition the caller must establish.
 * @throws Error if the condition is false at runtime.
 * @ensures accepted: condition
 */
export function requires(condition: boolean): void {
  if (!condition) throw new Error('Precondition failed');
}

/**
 * Declare a guarantee that must hold on every return path.
 *
 * @param _predicate - An arrow function whose argument is the returned value.
 * The verifier checks it statically. The runtime helper never calls it.
 * @typeParam T - Return type of the annotated function.
 * @example
 * ```ts
 * import { requires, ensures } from '@verifyscript/core';
 *
 * export function discount(price: bigint, coupon: bigint): bigint {
 *   requires(price >= 0n && coupon >= 0n);
 *   ensures((result: bigint) => result >= 0n && result <= price);
 *   ensures((result: bigint) => coupon >= price || result + coupon === price);
 *   ensures((result: bigint) => coupon < price || result === 0n);
 *   return coupon >= price ? 0n : price - coupon;
 * }
 * ```
 */
export function ensures<T>(_predicate: (result: T) => boolean): void {}

/**
 * Require a fact to hold at this point in the function.
 *
 * @param condition - Expression to prove on every path reaching the assertion.
 * @throws Error if the condition is false at runtime.
 * @ensures holds: condition
 */
export function assert(condition: boolean): asserts condition {
  if (!condition) throw new Error('Assertion failed');
}

/**
 * State a loop invariant at the start of a loop body.
 *
 * The verifier checks the condition at entry and after each iteration.
 * @param condition - Fact that must hold before the next loop test.
 * @throws Error if a runtime call receives a false condition.
 * @ensures holds: condition
 */
export function invariant(condition: boolean): void {
  if (!condition) throw new Error('Loop invariant failed');
}

/**
 * Use a lemma at this point of a function. A `@lemma name(a, b)` comment before a statement stands for this call,
 * and only that form is read: the verifier proves the preconditions of the lemma there and then relies on its
 * guarantees.
 *
 * @param _proof - The call of the lemma.
 * The runtime helper performs no check.
 */
export function lemma(_proof: unknown): void {}

/**
 * Provide a termination measure for a loop or recursive function.
 *
 * @param _measure - Integer expression the verifier checks for progress.
 * The runtime helper performs no check.
 */
export function decreases(_measure: bigint | number): void {}

/**
 * Check whether a predicate holds for every integer in a half-open interval.
 *
 * @param lower - Inclusive safe integer bound.
 * @param upper - Exclusive safe integer bound.
 * @param test - Predicate evaluated in ascending order until the first failure.
 * @returns True when every index passes, including when the interval is empty.
 * @throws RangeError if either bound is not a safe integer at runtime.
 */
export function forall(lower: number, upper: number, test: (i: number) => boolean): boolean {
  if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper))
    throw new RangeError('Expected safe integer bounds');
  for (let i = lower; i < upper; i++) if (!test(i)) return false;
  return true;
}

/**
 * Check whether a predicate holds for at least one integer in a half-open interval.
 *
 * @param lower - Inclusive safe integer bound.
 * @param upper - Exclusive safe integer bound.
 * @param test - Predicate evaluated in ascending order until the first match.
 * @returns False when no index matches, including when the interval is empty.
 * @throws RangeError if either bound is not a safe integer at runtime.
 */
export function exists(lower: number, upper: number, test: (i: number) => boolean): boolean {
  return !forall(lower, upper, (i) => !test(i));
}

/**
 * Check whether a number is an integer from zero to a limit.
 *
 * As a whole precondition on a parameter, it also makes the function an integer function: the
 * verifier computes with that parameter in exact safe integers instead of binary64.
 *
 * @param value - Number to test. Negative zero is in the range.
 * @param limit - Inclusive bound. A contract needs a safe integer literal or a limit such as `Uint32.MAX_VALUE`.
 * @returns True when the value is an integer in the range.
 * @ensures bounded: result === (Number.isSafeInteger(value) && value >= 0 && value <= limit)
 */
export function uintRange(value: number, limit: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

/**
 * Check whether a number can be the length of an array: an integer from 0 to 4294967295.
 *
 * @param value - Number to test.
 * @returns True when the value is an integer in the range.
 * @ensures length: result === (Number.isSafeInteger(value) && value >= 0 && value <= 4294967295)
 */
export function validCapacity(value: number): boolean {
  return uintRange(value, 0xffffffff);
}

/**
 * Check that a value is an ordinary dense array that a method can extend, shift and clear in place.
 *
 * As a precondition on a field, it also declares that the field holds an array of records. It cannot
 * tell a proxy from an array.
 *
 * @param values - Array to test.
 * @returns True when the array has no holes, a writable length, the standard `push` and `shift`, and only
 * elements that can be changed and removed.
 */
export function writableRanges(values: readonly unknown[]): boolean {
  return (
    Array.isArray(values) &&
    Object.isExtensible(values) &&
    values.push === Array.prototype.push &&
    values.shift === Array.prototype.shift &&
    Object.getOwnPropertyDescriptor(values, 'length')!.writable === true &&
    Array.from(values, (_, i) => Object.getOwnPropertyDescriptor(values, i)).every(
      (element) => !!element?.writable && !!element.configurable,
    )
  );
}

/**
 * Check that an array satisfies {@link writableRanges} and has no more elements than a capacity.
 *
 * @param values - Array to test.
 * @param capacity - Largest number of elements. It must satisfy {@link validCapacity}.
 * @returns True when the capacity is valid and the array fits.
 */
export function boundedSequence(values: readonly unknown[], capacity: number): boolean {
  return writableRanges(values) && validCapacity(capacity) && values.length <= capacity;
}

/**
 * Check that an array has no NaN element.
 *
 * @param values - Array to test.
 * @returns True when no element is NaN.
 * @ensures finiteOrInfinite: result === values.every(x => !Number.isNaN(x))
 */
export function noNaN(values: readonly number[]): boolean {
  return !values.some(Number.isNaN);
}

/**
 * Check whether an element of an array reaches a limit.
 *
 * @param values - Array to test.
 * @param limit - Smallest value that counts.
 * @returns True when an element is greater than or equal to the limit. False for an empty array.
 * @ensures threshold: result === !values.every(x => !(x >= limit))
 */
export function someAtLeast(values: readonly number[], limit: number): boolean {
  return values.some((x) => x >= limit);
}

/**
 * Find the smallest element of an array. The first of several equal elements wins, so the sign of zero is exact.
 *
 * @param values - Array to search. A NaN element is never selected.
 * @returns The first smallest element, or `Infinity` for an empty array.
 * @ensures empty: values.length !== 0 || result === Infinity
 */
export function firstMinimum(values: readonly number[]): number {
  return values.reduce((best, x) => (x < best ? x : best), Infinity);
}

/**
 * Find the largest element of an array. The first of several equal elements wins, so the sign of zero is exact.
 *
 * @param values - Array to search. A NaN element is never selected.
 * @returns The first largest element, or `-Infinity` for an empty array.
 * @ensures empty: values.length !== 0 || result === -Infinity
 */
export function firstMaximum(values: readonly number[]): number {
  return values.reduce((best, x) => (x > best ? x : best), -Infinity);
}

/**
 * Check the data property assumptions of an isolated method on an ordinary object.
 *
 * Use the field lists from {@link Assumptions.fields} in a runtime test. This helper
 * checks descriptors only. It cannot establish the absence of proxies or future mutations.
 *
 * @param target - Object whose own properties should be checked.
 * @param fields - Keys read or written by the method. Writes require writable properties.
 * @throws TypeError for missing properties, accessors or writes to read-only fields.
 * @example
 * ```ts
 * import { assertDataFields } from '@verifyscript/core';
 *
 * assertDataFields({ x: 1, y: 2 }, { read: ['x'], write: ['y'] });
 * ```
 */
export function assertDataFields(
  target: object,
  fields: { read?: readonly PropertyKey[]; write?: readonly PropertyKey[] },
): void {
  const { read = [], write = [] } = fields;
  function check(key: PropertyKey, writable: boolean) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value'))
      throw new TypeError(`Expected an own data property for ${String(key)}`);
    if (writable && !descriptor.writable) throw new TypeError(`Expected a writable data property for ${String(key)}`);
  }
  for (const key of read) check(key, false);
  for (const key of write) check(key, true);
}

export { withinAbsolute, withinRelative, withinUlps, withinMidpoint } from './error-budget.js';
