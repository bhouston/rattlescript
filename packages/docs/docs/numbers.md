# Numeric modes

VerifyScript treats `number` as a 64-bit floating-point value unless a type narrows it. Give each number the narrowest type that is true for it: your contracts get shorter and more code verifies.

## Narrow your numbers

In JavaScript, `x + 1 > x` is not always true. Save this as `next.js` and run `vsc check next.js`. The check fails.

```js
/**
 * @param {number} x
 * @returns {number}
 * @ensures result > x
 */
export function next(x) {
  return x + 1;
}
```

A plain `number` is an IEEE 754 binary64 value, and three kinds of input break the guarantee:

- `NaN`. `NaN + 1` is `NaN`, and no comparison with `NaN` is true.
- `Infinity`. `Infinity + 1` is `Infinity`, which is not greater than itself.
- A large number. `2 ** 53 + 1` rounds back to `2 ** 53`.

With `@param {int} x`, the parameter is a safe integer, and the checker asks for a limit so that `x + 1` stays in the safe range, such as `@requires x < Number.MAX_SAFE_INTEGER`.

Choose the type from what the value is.

| Value                                               | Type                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| An index, count, length or position                 | `int`, or `NonNegativeInteger` if it is never negative                             |
| A byte, such as a color channel                     | `uint8`                                                                            |
| A mask, hash or other unsigned 32-bit value         | `uint32`                                                                           |
| An amount in cents, or a time in whole milliseconds | `int`, or `bigint` if a calculation can go beyond `Number.MAX_SAFE_INTEGER`        |
| A weight or an opacity from 0 to 1                  | `NormalizedFloat`                                                                  |
| A measurement that is never NaN or infinite         | `FiniteNumber`                                                                     |
| A value from a `Float32Array` or for a GPU          | `float32`                                                                          |
| Any other number                                    | `float64`, which means the same as a plain `number` but says that it is on purpose |

In TypeScript, import the types. They are only names for `number`, so TypeScript itself treats them alike. In JSDoc, use the names directly, as in `@param {uint8} a`.

```ts
import type { uint8 } from '@verifyscript/core';

export function average(a: uint8, b: uint8): uint8 {
  return Math.floor((a + b) / 2);
}
```

The checker proves that the result is a byte, without a contract. With `number`, you write `Number.isInteger(a) && 0 <= a && a <= 255` for each parameter and for the result yourself.

A narrow type is a promise that callers have to keep:

- A call in checked code must show that each argument fits. Pass a value of the same type, or test it first, as in `if (Number.isSafeInteger(x))`.
- Code that is not checked can still pass any number, because the types do nothing at run time. Test input from users, files and the network.

[Common functions](common-functions.md) has complete examples that add up fractions and clamp a number that might be NaN.

### Find numbers without a numeric type

`vsc check --warn-number-types` lists each declaration that is still a plain `number`:

```text
pages.ts:4:23  Warning: count has the type number. Declare it as int, uint32, float32 or another numeric type, or as float64 if it can be any number
1 declaration without a numeric type
```

The warning covers functions, methods and classes with a contract, and the types and constants that they use. It changes neither the results nor the exit code. With `--json`, `warnings` lists them, so a CI job can fail if the list is not empty.

A failed check also suggests a type if a parameter with the type `number` is the reason, as in `Declare i as int if it is always whole`.

## Numeric types in JavaScript

| Type                 | Allowed values                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `int`                | JavaScript safe integers. Integer addition, subtraction and multiplication must each stay in range. |
| `float64`            | Every JavaScript number, with IEEE 754 binary64 rounding and special values                         |
| `float32`            | Numbers representable in binary32. Use `Math.fround(x)` to request rounding.                        |
| `bigint`             | Arbitrary-precision integers. Implicit arithmetic with the other types is rejected.                 |
| `uint8`              | Safe integers from 0 to 255                                                                         |
| `uint32`             | Safe integers from 0 to 4,294,967,295                                                               |
| `NonNegativeInteger` | Safe integers from 0 to `Number.MAX_SAFE_INTEGER`                                                   |
| `FiniteNumber`       | Binary64 numbers excluding NaN and infinities                                                       |
| `NormalizedFloat`    | Binary64 numbers from 0 to 1, inclusive                                                             |

Use the names directly in JSDoc, and import them from `@verifyscript/core` in TypeScript. Native modules have `int`, `float32` and `float64` in scope. Save this as `sample.js` and run `vsc check sample.js`.

```js
/**
 * Scale a sample and round the result to binary32 once.
 *
 * @param {readonly float64[]} values
 * @param {NonNegativeInteger} index
 * @param {float32} gain
 * @returns {float32}
 * @requires index < values.length
 * @ensures Object.is(result, Math.fround(values[index] * gain))
 */
export function sample(values, index, gain) {
  return Math.fround(values[index] * gain);
}
```

The index type supplies the lower bound, and the precondition supplies the upper bound. If you remove `Math.fround` from the return statement, the product may fall between two binary32 values.

The checker tests each type at verified call sites, annotated local writes and return values. Nothing wraps, clamps or rounds at run time. Increasing a byte that holds 255 by one and storing it back into a byte fails, and `0.1` needs rounding before it can be passed as a `float32`.

**Locals and collections**

- In JavaScript, put `/** @type {uint8} */` on the line before a local to check its initializer and later writes. In TypeScript, write `let i: uint8 = 0`.
- The checker rejects a numeric type where no check covers it, such as in a cast `/** @type {uint8} */ (x)`, in `@satisfies`, or on a local array or object such as `const xs: uint8[] = []`. Use `int[]` there and check the range where you need it.
- Use `readonly uint8[]` for a parameter that is an array of bytes. Callers must prove the range for every element. `ReadonlyMap<string, uint8>` and `ReadonlySet<uint32>` parameters work the same way.

### Class methods and editors

Put `@type` on a class field. The verifier assumes the field type when a method starts and checks each write in the method. With `--isolated`, a method is checked only if it has a contract such as `@ensures`.

```js
class Palette {
  /** @type {uint8} */
  red = 0;

  /**
   * @param {uint8} value
   * @ensures this.red === value
   * @ensures result === this
   */
  setRed(value) {
    this.red = value;
    return this;
  }
}
```

Changing the assignment to `this.red = value + 1` fails the field check at `value = 255`. Constructors without a contract and writes from unchecked code remain outside the proof.

To use the short names in a TypeScript-aware editor, add `"@verifyscript/core/jsdoc"` to `compilerOptions.types` in your JavaScript project, or write `@param {import('@verifyscript/core').uint8} value`. Editors see aliases of `number`, so run VerifyScript to check the ranges. Do not declare typedefs of your own with these names.

## Mix integers and floats

Use `int` for an index and `float64` for data that can include fractions, NaN or infinities. One function can use both, as `sample` above does. These rules apply:

- A safe integer literal such as `2` is an `int`. A decimal point or exponent makes it binary64, as in `2.0`. An integer literal that would silently round, such as `9007199254740993`, is rejected.
- Dividing two integers with `/` gives a binary64 value, except [inside rounding](#integer-division). Mixing an `int` and a float converts the integer exactly.
- Arithmetic on two `float32` values is evaluated in binary64, as in JavaScript. Storing the result as a `float32` requires a representable value or `Math.fround`.
- Storing a value as an `int` requires proof that it is a safe integer, for example from `Number.isSafeInteger(x)`.
- An integer overflow fails even when a later operation would bring the value back into range. For instance, `(9007199254740991 + 2) - 9007199254740991` fails at the addition.

## Integer division

`Math.floor(a / b)`, `Math.ceil(a / b)`, `Math.trunc(a / b)` and `Math.round(a / b)` on two safe integers are integer division in every numeric mode. The repository has a [binary search](https://github.com/bhouston/verifyscript/blob/main/examples/search.js) that uses `Math.floor((lo + hi) / 2)`.

- The divisor must be nonzero. The result is a safe integer with JavaScript's sign of zero, so `Math.trunc(-1 / 2)` is `-0`.
- `(a / b) | 0` rounds the quotient too. It cuts off the fraction, wraps to 32 bits and gives 0 for a zero divisor.
- `Math.floor`, `Math.ceil` and `Math.trunc` are exact. `Math.round` is exact for a literal divisor and for |a| ≤ 2⁵². Otherwise the checker only knows the result to within 1, and a counterexample can be abstract.

### Remainder

For two safe integers, `a % b` follows JavaScript: the result has the sign of `a`, including `-0`. The checker requires proof that `b !== 0`.

For a floating-point `x`:

- `x % 1` is the exact fraction of `x` with its sign, so `x % 1 === 0` is the same test as `Number.isInteger(x)`.
- With another divisor, the result has the sign of `x` and its size is below the size of the divisor. So `((x % 180) + 180) % 180` lies in [0, 180) for every finite `x`. A zero divisor gives NaN.
- The value is exact for a literal power of two from 1 to 2⁶⁴, as in `x % 2`, and where `|x|` is less than twice the size of the divisor. Beyond that the checker knows only the sign and the range. It does not prove that `x % 3` is whole for a whole `x`, and a counterexample can be abstract.
- `Math.round(seconds) % 60` uses integer remainder, because the rounded value is a safe integer. This needs a direct call to `Math.round`, `Math.trunc`, `Math.floor` or `Math.ceil` and a positive integer literal as the divisor.

[Normalizing an angle](https://github.com/bhouston/verifyscript/blob/main/examples/normalize-angle.ts) is a complete example.

### Exact division

- Where `number` means a safe integer, code can divide by a positive integer literal if the dividend is an exact multiple on every path, as in `u % 2 === 0 ? u / 2 : -(u + 1) / 2`. This form is unavailable in contracts and array callbacks. Use explicit rounding for fractional quotients.
- Multiplying or dividing an `int` by a positive power-of-two literal up to 2⁶⁴ is exact, so the checker proves `a / 2 * 2 === a`. For a binary64 `a` the claim fails, because halving a very small value can round.

## 32-bit operators

`&`, `|`, `^`, `~`, `<<`, `>>` and `>>>` and their compound assignments, such as `flags |= mask`, accept any number and follow JavaScript exactly.

```js
/**
 * @param {number} flags
 * @param {number} mask
 * @ensures (result & mask) === 0
 * @ensures ((result ^ flags) & ~mask) === 0
 */
export function clear(flags, mask) {
  return flags & ~mask;
}
```

- Each operand is truncated toward zero and wraps modulo 2³². NaN, the infinities and both zeros count as 0.
- A shift uses the low five bits of its count, so `x << 33` equals `x << 1`.
- The result is an `int` from −2³¹ to 2³¹ − 1, or from 0 to 2³² − 1 for `>>>`. It is never `-0`.
- `Math.imul(a, b)` converts its operands in the same way and gives the low 32 bits of the product as a signed integer, so `Math.imul(0x7fffffff, 2)` is `-2`.
- Sums, differences and products of the results can be used in further masks and shifts, as in a bit count that starts with `v - ((v >>> 1) & 0x55555555)`. The checker follows the 32 bits only if each value is whole and below 2⁵³. Require `(v | 0) === v`, or convert the input first with `v |= 0`.
- Bytes can be put together with shifts. For bytes `a` and `b`, `(a | (b << 8)) === a + b * 256` is known.
- The sign matters in a comparison. `(1 << 31) === ((1 << 31) >>> 0)` is false, because the left side is −2147483648 and the right side is 2147483648. For the same reason, a function that returns `uint32` needs a final `>>> 0`.

On a `bigint`, a literal mask of the form 2ᵏ − 1, as in `x & 0xffn`, keeps the low bits and gives a result from zero through the mask. `|` and `^` use all the bits of both operands, including the sign. Other masks and `~` are unsupported on a `bigint`, which has [shifts of its own](#bigint-shifts-and-conversions).

## BigInt shifts and conversions

A `bigint` shifts by a bounded count, and converts to and from a number where the conversion is exact.

```js
/**
 * @param {bigint} address
 * @requires 0n <= address && address < 1n << 48n
 * @ensures 0 <= result && result < 65536
 */
export function high(address) {
  return Number(address >> 32n);
}
```

| Code        | Result                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `x << 16n`  | `x` times 2¹⁶, exactly.                                                                                                                                                              |
| `x >> 16n`  | `x` divided by 2¹⁶ and rounded down. `-1n >> 1n` is `-1n`, while `-1n / 2n` is `0n`.                                                                                                 |
| `Number(x)` | The same integer. It needs proof that the `bigint` is a safe integer, or reports `Number(x) of a bigint requires a safe integer`. The result is never `-0`.                          |
| `BigInt(x)` | The exact integer, also beyond the safe range. It needs proof that the number `x` is an integer, or reports `BigInt(x) throws a RangeError unless x is an integer`. `-0` gives `0n`. |

- `BigInt.asUintN(bits, x)` keeps the low bits of `x`. `BigInt.asIntN(bits, x)` reads them as signed two’s complement. Give a literal width from 0 to 1024. Both return `0n` at width zero.
- For `x << n`, `x >> n` and `2n ** n`, prove that `n` is between `0n` and `1024n` inclusive. `<<=` and `>>=` follow the same rules. `>>>` throws a `TypeError` for a `bigint` and is rejected.
- JavaScript rounds `Number(x)` for a large `x`, and VerifyScript rejects it instead. Compare `x` with `9007199254740991n` and `-9007199254740991n` before the call.
- For `BigInt(x)`, declare `x` as an `int` or test `Number.isInteger(x)`.
- `BigInt(x)` of a string needs proof that the text is an integer, or reports `BigInt(x) throws a SyntaxError unless the text x is an integer`. Test it first, as in `/^-?[0-9]+$/.test(x)`.
- `Number(x)` of a string with 1 to 15 digits is exact in a comparison with a whole number. Any other string gives [a number that the proof does not know](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), like `parseFloat(x)`.
- `Number(b)` gives `1` for `true` and positive zero for `false`. For a boolean converted to a `bigint`, write `b ? 1n : 0n`.

## Check floating-point code

Fractions round as they do at run time. Adding `0.1` and `0.2` produces `0.30000000000000004`, so a postcondition `result === 0.3` on that sum fails. Save the next example as `clamp-unit.vts` and run `vsc check clamp-unit.vts`. It permits infinities, excludes NaN, and requires a finite result in the unit interval.

```text
// Accept infinities, exclude NaN, and guarantee a finite normalized result.
export function clampUnit(x: number): number
  requires !Number.isNaN(x);
  ensures Number.isFinite(result);
  ensures 0 <= result && result <= 1;
  ensures x < 0 || x > 1 || result === x;
{
  return Math.min(1, Math.max(0, x));
}
```

`1 / 0` yields infinity and `0 / 0` yields NaN. Use `Number.isFinite(result)` when the output must be finite, and `Object.is` to distinguish `-0` from `+0` or to compare NaNs. See [reciprocal.js](https://github.com/bhouston/verifyscript/blob/main/examples/float64/reciprocal.js) for JSDoc examples.

### Supported operations

- `+`, `-`, `*`, `/`, comparisons, numeric `Object.is`, `Number.isFinite`, `Number.isNaN`, `Number.isInteger`, `Number.isSafeInteger`, `Math.abs`, `Math.sign`, and nonempty `Math.min` and `Math.max`.
- `Math.floor`, `Math.ceil`, `Math.trunc` and `Math.round`. `Math.round` breaks ties toward positive infinity.
- `Math.sqrt(x)`, as a correctly rounded square root. Code that runs must prove `x >= 0`, except in a sum of squares `Math.sqrt(a ** 2 + b ** 2)`.
- `Math.PI`, `Math.E`, `Math.LN2`, `Math.LN10`, `Math.LOG2E`, `Math.LOG10E`, `Math.SQRT2` and `Math.SQRT1_2`, each as its exact binary64 value.
- The global `isNaN(x)` and `isFinite(x)` for a number. Test `typeof x === 'number'` before the call if `x` can have another type.
- Numeric `x || y`, which evaluates the fallback for either zero or NaN.
- `x ** 2`. JavaScript lets an engine approximate a power, so the result is not known to equal `x * x`. It is NaN for NaN, `0` for either zero, `Infinity` for either infinity, and otherwise an unknown number from `0` to `Infinity`. The checker trusts squares of inputs from −1 to 1 to stay at or below 1. Write `x * x` if the exact value matters.
- `2 ** x` and `Math.pow(2, x)`, which are exact for a whole `x` from -1,074 to 1,023. Any other power of 2 is an unknown number. For another finite literal base above 1, `base ** x` is known at zero, NaN and the infinities, and bounded elsewhere.
- `Math.sin`, `Math.cos`, `Math.acos`, `Math.atan`, `Math.tan`, `Math.atan2`, `Math.log10` and two-argument `Math.hypot`, as unknown functions that give the same result for the same arguments. The ES pack, which is always loaded, supplies and assumes their domain checks and ranges, for example `Math.atan2(0, x) === 0` for positive `x`. It also assumes that `Math.pow(x, 3)` is finite for `-1e100 <= x && x <= 1e100`, and bounds `Math.log2` for positive normal inputs.

A test for zero follows the operands of `+`, `-`, `*`, `x ** 2`, `Math.abs` and `Math.sqrt`. So a contract can say that the distance of a point to itself is zero. It has to require finite coordinates, because `Infinity - Infinity` is NaN:

```js
/**
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @returns {number}
 * @ensures implies(ax === bx && ay === by && Number.isFinite(ax) && Number.isFinite(ay), result === 0)
 */
export function squaredDistance(ax, ay, bx, by) {
  const x = bx - ax;
  const y = by - ay;
  return x * x + y * y;
}
```

Bounds for a value in `[0, 1)` times a constant come from the rounded endpoints:

- `Math.floor(Math.random() * 6) + 1` verifies with `@ensures 1 <= result && result <= 6`.
- `xs[Math.floor(Math.random() * xs.length)]` is in bounds if `xs` is not empty.

### Choose a rounding method

A string union can select `floor`, `ceil`, `round` or `trunc`. VerifyScript checks that the key selects one of the listed methods. For a negative fraction between -1 and 0, rounding up produces negative zero.

```ts
/** @requires -1 < x && x < 0
 * @ensures method === 'ceil' ? Object.is(result, -0) : result === -1 */
export function roundNegative(method: 'floor' | 'ceil', x: number): number {
  return Math[method](x);
}
```

Replacing `-0` with `0` in the postcondition fails for `roundNegative('ceil', -0.5)`. Both zeros compare equal with `===`. Use `Object.is` when the sign matters.

### Select a default for each function

Plain `number` means `float64`. A leading JSDoc comment `/** @numeric int */` or `/** @numeric float64 */` chooses the meaning of `number` for one function. Explicit types take precedence.

A local without a type can hold any number, also if it starts at an integer, as in `let total = 0`. The checker still treats it as an integer if it only gets integers, as in `i++`, or if the code needs one, for example as an index. Declare a local as `int` if it must always be an integer.

The CLI and the API, as in `{ numericMode: 'float64' }` passed to `verify` or `compile`, select a default for all code without numeric annotations. The default also applies to imported functions.

| Mode                                                                                                                        | Input domain                                                              | Arithmetic                                                         |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `--safe-integer`                                                                                                            | Safe integers                                                             | Checks that intermediate results stay in range                     |
| Default for isolated checks (`--float64`), except functions with readonly arrays or string parameters, which use mixed mode | All binary64 values, including NaN, infinities, subnormals and both zeros | Rounds each supported operation to nearest, with ties to even      |
| Default for modules (`--mixed`)                                                                                             | Plain `number` accepts every binary64 value                               | [Integer and float rules per expression](#mix-integers-and-floats) |

With `--isolated`, `--mixed` checks only functions, and reports each class with contracts as unsupported.

A project whose contracts were written for integers can select `--safe-integer` or `{ numericMode: 'safe-integer' }` while you declare its parameters as `int`. A plain `number` parameter can be fractional or NaN: `0 <= x && x <= 1` permits `0.1`, which breaks `(x + 1) - 1 === x`.

## Intervals and error budgets

Two tools state how far a floating-point result can be from the exact one. [Advanced numerical examples](numbers-advanced.md) shows both.

- [`verifyBounds`](numbers-advanced.md#binary64-intervals-and-error-budgets) checks one arithmetic expression against a range for each input.
- [Error predicates](numbers-advanced.md#error-guarantees-on-methods) such as `withinMidpoint` go in the contract of a function or method.

## Limits

- The model supplies no trigonometric identities or accuracy bounds by default, and counterexamples that involve the trigonometric functions can be abstract.
- For unannotated functions, `--float64` rejects unsupported Math methods, arrays, library object parameters and quantified expressions. Termination measures must use `bigint`.
- Floating-point proofs can reach the solver limit, and the diagnostic is then inconclusive. Relating `x | 0` to a fractional `x`, as in `(x | 0) === Math.floor(x)`, and conversions between numeric types are common causes. Proofs about `Number(x)` and `BigInt(x)` are fastest for an `int` and after `Number.isSafeInteger(x)`.
- Proofs about bits have no linear certificates, so `--require-certificates` rejects them.

## Inverse angles on a known runtime

Use `--inverse-trig-implementation "runtime and version"` with `vsc check` or set `inverseTrigImplementation` in the core API only if you have independent evidence of the following accuracy. The absolute error must be at most 2⁻⁴⁰ for `sin` and `cos` from zero through `Math.PI / 2` radians and for `asin` and `acos` on [0, 1]. VerifyScript records the name and bound in `inverseTrig` in the proof evidence. It does not measure the runtime.

For example, reducing a first-quadrant cosine increases its inverse angle in real arithmetic. The accuracy assumption leaves room for both function errors and rounding in this calculation.

```ts
/**
 * @requires 0 <= altitude && altitude <= 1000000 && 0 <= x && x <= 1.5707963
 * @ensures result >= -0.001
 */
export function rise(altitude: number, x: number) {
  return Math.acos((6371 * Math.cos(x)) / (6371 + altitude)) - x;
}
```

For sine the direction reverses. The same lower bound holds for `x - Math.asin((6371 / (6371 + altitude)) * Math.sin(x))`.

## Small angles on a known runtime

Set `smallAngleTrigImplementation` in the core API only if you have independent evidence that **both** sine and cosine on the named runtime differ from their real values by at most 2⁻⁵² in absolute value for inputs in `[−2⁻¹⁰, 2⁻¹⁰]` radians. Give the runtime and version as a string. The verifier trusts this claim and does not test the runtime. The assumption appears as `smallAngleTrig` in proof evidence.

```js
const report = await verifyWithEvidence(['angles.ts'], {
  smallAngleTrigImplementation: 'example runtime v1',
});
```

For example, with that assumption the following contract verifies. Raising the lower bound to `0.9999999` fails at the edge of the interval.

```ts
/**
 * @requires -0.0009765625 <= x && x <= 0.0009765625
 * @ensures result >= 0.9999990463256836
 */
export function near(x: number): number {
  return Math.cos(x);
}
```

Calls outside the interval keep their ordinary unknown ranges, and nonfinite inputs still fail the call precondition.
