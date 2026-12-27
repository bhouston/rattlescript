# Numeric modes

## Narrow your numbers

A plain `number` can also be a fraction, NaN or an infinity, and the checker considers all of them. Give each number the narrowest type that is true for it. Your contracts get shorter and more code verifies. For example, `a % b` needs integers.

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

In TypeScript, import the types. They are only names for `number`, so TypeScript itself treats them alike:

```ts
import type { uint8 } from '@rattlescript/core';

export function average(a: uint8, b: uint8): uint8 {
  return Math.floor((a + b) / 2);
}
```

In JSDoc, use the names directly:

```js
/**
 * @param {uint8} a
 * @param {uint8} b
 * @returns {uint8}
 */
export function average(a, b) {
  return Math.floor((a + b) / 2);
}
```

Both check that the result is a byte, without a contract. With `number`, you have to write the same facts yourself:

```ts
/**
 * @requires Number.isInteger(a) && 0 <= a && a <= 255
 * @requires Number.isInteger(b) && 0 <= b && b <= 255
 * @ensures Number.isInteger(result) && 0 <= result && result <= 255
 */
export function average(a: number, b: number): number {
  return Math.floor((a + b) / 2);
}
```

A narrow type is a promise that callers have to keep:

- A call in checked code must show that each argument fits. Pass a value of the same type, or test it first, as in `if (Number.isSafeInteger(x))`.
- Code that is not checked can still pass any number, because the types do nothing at run time. Test input from users, files and the network.
- Integer arithmetic must stay in the safe range, so `x + 1` for an `int` needs a limit on `x`.

If a parameter with the type `number` is the reason that a check fails, the report suggests a type:

```text
pick.ts:6:13  Conversion to int requires a safe integer
  6 |   return xs[i]!;
    |             ^
  Solver model (may be abstract)  xs.length = 268435456, i = 1.0936683029334596e-303, xs[0] = NaN
  Declare i as int if it is always whole
```

If the solver gives up and the preconditions say that a number is whole, the report names the type that says the same, such as `uint8` for `Number.isInteger(a) && 0 <= a && a <= 255`.

To find the numbers that have no numeric type yet, run `rts check --warn-number-types`:

```text
pages.ts:4:23  Warning: count has the type number. Declare it as int, uint32, float32 or another numeric type, or as float64 if it can be any number
1 declaration without a numeric type
```

Look at what the number stands for, and take its type from the table above. A count is whole and never negative, so `count: number` becomes:

```ts
import type { int, NonNegativeInteger } from '@rattlescript/core';

/** @ensures result >= 0 */
export function pages(count: NonNegativeInteger): int {
  return Math.ceil(count / 10);
}
```

In short: `int` for a whole number, `uint32` for a mask or a hash, `float32` for a value from a `Float32Array`, and `float64` if every number is fine, also a fraction or NaN.

- It lists the parameters, results, fields and typed variables of functions, methods and classes with a contract, and of the types and constants that they use. `float64` counts as a numeric type.
- A variable without a type, such as `let total = 0`, is listed if it gets other values later. A counter such as `i` in `for (let i = 0; i < n; i++)` is not, and neither is `const n = xs.length`: their types follow from their values.
- It leaves out functions without a contract, even if checked code calls them, functions with `@numeric` or `@trusted`, and the types of packages.
- A warning changes neither the results nor the exit code. With `--json`, `warnings` lists them, so a CI job can fail if the list is not empty.

[All numeric types](#numeric-types-in-javascript) lists the exact ranges.

## Mix integers and floats

Use `int` for an index and `float64` for data that can include fractions, NaN or infinities. You can use both in one function without a CLI flag. This example reads a sample and rounds the scaled result once.

```ts
export function sample(values: readonly float64[], index: int, gain: float32): float32
  requires 0 <= index && index < values.length;
  ensures Object.is(result, Math.fround(values[index] * gain));
{
  return Math.fround(values[index] * gain);
}
```

Save it as `samples.rts` and run `rts build samples.rts`. The [full example](https://github.com/bhouston/rattlescript/blob/main/examples/native/samples.rts) sums binary64 values using an integer loop counter and termination measure.

| Declaration | What RattleScript checks                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `int`       | A JavaScript safe integer, including either sign of zero. Integer addition, subtraction and multiplication must each stay in range. |
| `float64`   | A JavaScript number with IEEE 754 binary64 rounding and special values.                                                             |
| `float32`   | A number representable in binary32. Use `Math.fround(x)` to request rounding.                                                       |
| `bigint`    | An arbitrary-precision integer. Implicit arithmetic with the other types is rejected.                                               |

The first three types emit as `number` in declarations. They introduce no runtime casts. External callers must satisfy the declared input types. For example, `0.1` needs rounding before it can be passed as a `float32`. The verifier checks arguments at verified call sites, annotated local writes and return values.

### Arithmetic and conversions

- In mixed functions, a safe integer literal such as `2` starts as an `int`. A decimal point or exponent selects binary64, so `2.0` forces floating-point arithmetic. An integer token like `9007199254740993` that would silently round is rejected.
- Integer division with `/` produces binary64, except inside rounding (see [below](#integer-division)). Mixing `int` and a float promotes the integer exactly. JavaScript evaluates arithmetic on two `float32` values in binary64 too. A `float32` destination requires a representable result, or explicit rounding with `Math.fround`.
- An `int` destination requires proof that the value is a safe integer. A guard or precondition such as `Number.isSafeInteger(x)` can establish this. Neither widening nor narrowing changes the sign of zero.
- An integer overflow fails even when a later operation would bring the value back into range. For instance, `(9007199254740991 + 2) - 9007199254740991` fails at the addition.
- Readonly arrays support these scalar element types. Indices, bounded quantifier limits and loop measures can stay integer-valued while the data uses floats. The only floating-point remainder is [`x % 1`](#integer-division). Complex conversions can reach the solver limit.

### Integer division

Every numeric mode checks `Math.floor(a / b)`, `Math.ceil(a / b)` and `Math.trunc(a / b)` on two safe integers as exact integer division. In mixed functions, the quotient can also be held in a constant, as in `const q = a / b` followed by `Math.trunc(q)`. The divisor must be nonzero. `Math.round(a / b)` qualifies only for a positive power-of-two literal divisor. Other rounding falls back to binary64 in mixed functions and is rejected otherwise. The result is a safe integer with JavaScript's sign of zero, so `Math.trunc(-1 / 2)` is `-0`.

For two safe integers, `a % b` follows JavaScript's truncated remainder: the result has the sign of `a`, including `-0` for a negative dividend with zero remainder. The checker requires proof that `b !== 0`, including in mixed mode; it does not model the NaN produced by a zero divisor.

The rounded binary64 quotient always equals the rounded real quotient here. An integer quotient is representable. A non-integer quotient lies at least 1/|b| from every integer, while rounding moves it by less than |a|/|b| × 2⁻⁵³ < 1/|b|. For `Math.round`, a non-power-of-two divisor can move a quotient across a half integer once |a| ≥ 2⁵².

For a floating-point `x`, `x % 1` is the exact fraction of `x` with its sign, so `-1.5 % 1` is `-0.5` and `-2 % 1` is `-0`. NaN and the infinities give NaN. `x % 1 === 0` is therefore the same test as `Number.isInteger(x)`, and either can prove the other. The divisor must be the literal `1` or a constant equal to it. Every other floating-point remainder is unsupported.

Multiplying or dividing by a positive power-of-two literal is exact unless it overflows or underflows. A safe integer scaled by at most 2⁶⁴ either way does neither, so the checker tracks `a / 2` exactly and proves `a / 2 * 2 === a` for an `int` without floating-point reasoning. For a binary64 `a` the claim fails: halving a value below 2⁻¹⁰²¹ can round. Multiplying or dividing a `float32` or integer value by `1` returns it unchanged, and `Math.fround` returns a `float32` value unchanged.

The repository has a [binary search](https://github.com/bhouston/rattlescript/blob/main/examples/search.js) you can download and check with `rts check search.js`. It uses `Math.floor((lo + hi) / 2)` over `readonly number[]`, with `@numeric int` making plain numbers safe integers. The midpoint `(lo + hi) >>> 1` fails without `@requires values.length < 2147483648`, since the sum can exceed 32 bits.

### 32-bit operators

`&`, `|`, `^`, `~`, `<<`, `>>` and `>>>` and their compound assignments, such as `flags |= mask`, accept any number, including fractions, NaN and infinities. They follow JavaScript exactly:

- Each operand is truncated toward zero and wraps modulo 2³². NaN, the infinities and both zeros count as 0.
- A shift uses the low five bits of its count, so `x << 33` equals `x << 1`.
- The result is an `int` from −2³¹ to 2³¹ − 1, or from 0 to 2³² − 1 for `>>>`. It is never `-0`. In `--float64` mode it is a `float64` with the same value.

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

The sign matters in a comparison. `(1 << 31) === ((1 << 31) >>> 0)` is false, because the left side is −2147483648 and the right side is 2147483648. For the same reason, a function that returns `uint32` needs a final `>>> 0`.

A `bigint` has [shifts of its own](#bigint-shifts-and-conversions). Its `&`, `|`, `^` and `~` are unsupported. Proofs about bits have no linear certificates, so `--require-certificates` rejects them. Relating `x | 0` to a fractional `x`, as in `(x | 0) === Math.floor(x)`, can take several seconds or reach the solver limit. Masks and shifts of the same inputs do not.

### BigInt shifts and conversions

| Code        | Result                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `x << 16n`  | `x` times 2¹⁶, exactly.                                                                                                                                                              |
| `x >> 16n`  | `x` divided by 2¹⁶ and rounded down. `-1n >> 1n` is `-1n`, while `-1n / 2n` is `0n`.                                                                                                 |
| `Number(x)` | The same integer. It needs proof that the `bigint` is a safe integer, or reports `Number(x) of a bigint requires a safe integer`. The result is never `-0`.                          |
| `BigInt(x)` | The exact integer, also beyond the safe range. It needs proof that the number `x` is an integer, or reports `BigInt(x) throws a RangeError unless x is an integer`. `-0` gives `0n`. |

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

The count of a shift must be a literal or a module constant from `0n` to `1024n`. `>>>` throws a `TypeError` for a `bigint` and is rejected. `<<=` and `>>=` follow the same rules.

JavaScript rounds `Number(x)` for a large `x`, and RattleScript rejects it instead. Compare `x` with `9007199254740991n` and `-9007199254740991n` before the call. For `BigInt(x)`, declare `x` as an `int` or test `Number.isInteger(x)`. Proofs are fastest for an `int` and after `Number.isSafeInteger(x)`. Those that need the size of a larger number can reach the solver limit.

`Number(x)` of a number and `BigInt(x)` of a `bigint` give `x` itself, also for `NaN` and `-0`. `Number(x)` of a string gives [a number that the proof does not know](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), like `parseFloat(x)`. `Number(x)` of a boolean and `BigInt(x)` of a string or boolean are unsupported. Write `b ? 1 : 0` or `b ? 1n : 0n` for a boolean, and convert a string to a `bigint` in the code that calls the checked function.

### Select a default for each function

Plain `number` means `float64` by default. Use a leading JSDoc comment `/** @numeric int */` or `/** @numeric float64 */` to choose the meaning of `number` for one function. Explicit types override the default. A local without a type can hold any number, also if it starts at an integer, as in `let total = 0`.

The checker still treats such a local as an integer if it only gets integers, as in `i++`, or if the code needs one, for example as an index. It then reports a value that may not be a safe integer. Where arithmetic on such a local can leave the safe range, the checker treats it as a `float64` as well, unless the code needs an integer or you pass `--require-certificates`. Where `number` means an integer, as with `@numeric int`, it reports the arithmetic instead. The accumulator of a `reduce` can start at an integer and hold any number too. Declare a local as `int` if it must always be an integer.

Native modules have the three type names in scope. In TypeScript, import them with `import type { int, float32, float64 } from '@rattlescript/core'`. Ordinary modules use mixed checking by default.

## Numeric types in JavaScript

Use the short names directly in JSDoc. Save this as `sample.js` and run `rts check sample.js`.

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

The index type supplies the lower bound. The explicit precondition supplies the upper bound. If you remove `Math.fround` from the return statement, the product may fall between two binary32 values.

In addition to `int`, `float32` and `float64`, the verifier recognizes these narrower domains in JSDoc and as type imports from `@rattlescript/core` in TypeScript.

| Type                 | Allowed values                                    |
| -------------------- | ------------------------------------------------- |
| `uint8`              | Safe integers from 0 to 255                       |
| `uint32`             | Safe integers from 0 to 4,294,967,295             |
| `NonNegativeInteger` | Safe integers from 0 to `Number.MAX_SAFE_INTEGER` |
| `FiniteNumber`       | Binary64 numbers excluding NaN and infinities     |
| `NormalizedFloat`    | Binary64 numbers from 0 to 1, inclusive           |

Both signs of zero are allowed. An input type is an assumption at entry and an obligation at verified calls. A return type is a guarantee the implementation must prove. Annotate a local with `/** @type {uint8} */` on the preceding line to check its initializer and later writes. The comment must start on its own line, or stand directly before the name as in `for (let /** @type {uint8} */ i = 0; ...)`. TypeScript ignores a comment that follows `{` or `;` on the same line, so the checker rejects a type there. It also rejects these types where no check covers them: in a cast such as `/** @type {uint8} */ (x)`, in `@satisfies`, in a JSDoc comment before the last one, unless the last one replaces the type, and on a getter that has no contract, unless it returns a field of the same type. A module constant with such a type needs a value of that type. Only `--isolated` checks and class methods that import the constant accept the type. Elsewhere, leave it out. For example, increasing a byte holding 255 by one fails verification when stored back into a byte. JavaScript does no automatic wrapping, clamping or rounding for these annotations.

Use `readonly uint8[]` for a dense, stable array of bytes. The verifier checks the element constraint across the whole array at calls. These annotations do not describe a mutable typed array or its storage conversions. In a local array such as `const xs: uint8[] = []`, the elements and later writes are not checked against the range. The proof does not rely on it there, and checks it where you return the array or pass it to a parameter with the range.

The keys and values of a `Map` or `Set` cannot have a type with a range, such as `ReadonlyMap<string, uint8>`. Declare `int` or `number`, and test the value where the range matters.

### Class methods and editors

In isolated mode, put an explicit contract such as `@ensures` on each method you want checked. On supported scalar methods, use `@type` on a class field or its constructor assignment. The verifier assumes the field type on entry and checks writes within the method. Constructors without a contract and arbitrary external writes remain outside the proof.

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

Changing the assignment to `this.red = value + 1` fails the field check at `value = 255`, even if you also change the postcondition to expect the increment. Simple read-only methods can take readonly arrays. Fixed buffer checks require known safe values for integer offsets. Specialized checks reject annotations they cannot enforce. Strided Float64Array stores accept `NonNegativeInteger` indices with the existing layout requirements.

To enable the short names in TypeScript-aware editors, add `"@rattlescript/core/jsdoc"` to `compilerOptions.types` in your JavaScript project, preserving any other entries. Alternatively use qualified types such as `@param {import('@rattlescript/core').uint8} value`. Editors see aliases of `number`. Run RattleScript to check the ranges. Avoid declaring competing typedefs with these names.

## Check floating-point code

JavaScript's [Number type](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type) uses IEEE 754 binary64. For code without numeric annotations, select a default with the CLI or API.

| Mode                                                                                                   | Input domain                                                              | Arithmetic                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `--safe-integer`                                                                                       | Safe integers                                                             | Checks that intermediate results stay in range                               |
| Default for isolated checks (`--float64`), except functions with readonly arrays, which use mixed mode | All binary64 values, including NaN, infinities, subnormals and both zeros | Rounds each supported operation to nearest, with ties to even                |
| Default for modules (`--mixed`)                                                                        | Plain `number` accepts every binary64 value                               | [Integer and float rules per expression](numbers.md#mix-integers-and-floats) |

### Migrating integer proofs

A plain `number` parameter can now be fractional or NaN. For example, `0 <= x && x <= 1` permits `0.1`, which breaks `(x + 1) - 1 === x`. Use `int` for indices, counters and values whose arithmetic must stay within the safe integer range. Existing integer-only projects can select `--safe-integer` or `{ numericMode: 'safe-integer' }` during migration. Explicit numeric annotations still take precedence.

The selected default applies to imported functions too. With `--isolated`, `--mixed` checks only functions, and reports each class with contracts as unsupported. All modes emit ordinary JavaScript. Use `bigint` for arbitrary-precision integer arithmetic.

Fractions round as they do at runtime. Adding `0.1` and `0.2` produces `0.30000000000000004`, so a postcondition `result === 0.3` on that sum fails.

Save the next example as `clamp-unit.rts` and run `rts check clamp-unit.rts`. It permits infinities and excludes NaN. It requires the implementation to return a finite number in the unit interval.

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

In float mode, `1 / 0` yields infinity and `0 / 0` yields NaN. Use `Number.isFinite(result)` when the output must be finite. Use `Object.is` to distinguish `-0` from `+0` or to compare NaNs. See [reciprocal.js](https://github.com/bhouston/rattlescript/blob/main/examples/float64/reciprocal.js) for JSDoc examples.

- Supported scalar operations include `+`, `-`, `*`, `/`, comparisons, numeric `Object.is`, `Number.isFinite`, `Number.isNaN`, `Number.isInteger`, `Number.isSafeInteger`, `Math.abs`, `Math.sign`, and nonempty `Math.min` and `Math.max`. The ES pack is always loaded. The model assumes correctly rounded IEEE 754 square root. Executable `Math.sqrt(x)` requires `x >= 0`. Contracts can also use square root on negative inputs, which yields NaN.
- The global `isNaN(x)` and `isFinite(x)` are the same as `Number.isNaN(x)` and `Number.isFinite(x)` for a number. For a value of another type they convert it first, which is unsupported. Test `typeof x === 'number'` before the call.
- Numeric `x || y` with floating-point operands evaluates the fallback for either signed zero or NaN. RattleScript models `Math.PI`, `Math.floor`, `Math.ceil`, `Math.trunc`, and `Math.round` in binary64. In particular, `Math.round` breaks ties toward positive infinity and preserves negative zero for `-0.5`.
- Bounds for a value in `[0, 1)` times a constant come from the rounded endpoints. For example, `Math.floor(Math.random() * 6) + 1` verifies with `@ensures 1 <= result && result <= 6`. Later arithmetic with constants and rounding by `Math.floor`, `Math.ceil`, `Math.trunc` or `Math.round` keep the bounds.
- `Math.floor(t * n)` with `0 <= t && t < 1` and a safe integer `n >= 1` is a whole number from 0 to `n - 1`. So `xs[Math.floor(Math.random() * xs.length)]` is in bounds if `xs` is not empty.
- `Math.sin`, `Math.cos`, `Math.acos`, `Math.atan`, `Math.tan`, and `Math.atan2` are deterministic abstract functions. Contracts can compare a result with the same call on identical arguments. Executable calls use the ES pack for domain checks and range guarantees. The model supplies no trigonometric identities or accuracy bounds, and counterexamples involving these functions can be abstract.
- For unannotated functions, `--float64` currently rejects remainder other than `x % 1`, unsupported Math methods, arrays, library object parameters and quantified expressions. Termination measures must use `bigint`. If the solver gives no answer on a possible violation, the checker retries once in a fresh, non-incremental solver, which can prove the goal or find a counterexample. It then retries with floating-point arguments fixed to one or to values satisfying the preconditions. Only a counterexample can be established this way. Otherwise the diagnostic remains inconclusive.
- With the API, pass `{ numericMode: 'float64' }` to `verify` or `compile`. This works with native modules, TypeScript and JSDoc JavaScript.

## Binary64 intervals and error budgets

`verifyBounds` checks one arithmetic expression against explicit input domains. Use it for small numerical kernels when a conservative range suffices. A proof covers the supplied expression and input box only. This API is separate from file verification and never changes a solver premise.

```js
import { verifyBounds } from '@rattlescript/core';

const report = verifyBounds(
  'Number.isFinite(a + b) ? (a + b) * 0.5 : a * 0.5 + b * 0.5',
  { a: 1e308, b: 1e308 },
  { kind: 'ulp', reference: 1e308, tolerance: 0 },
);
```

The result is `proved` even though `possible` includes overflow in the guard. Each input is a single JavaScript number (including NaN or infinity) or an ordered inclusive pair without NaN. Use `[-0, 0]` for both zero signs. The returned `range` gives ordered extrema and a separate `mayNaN` flag. Two NaN extrema mean that no ordered value is possible.

| Contract kind | Required fields                       | Test                                                                    |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `finite`      | None                                  | All outputs are finite                                                  |
| `between`     | Ordered finite `min` and `max`        | Inclusive numeric bounds                                                |
| `absolute`    | `reference`, `tolerance`              | Absolute difference at most the tolerance                               |
| `relative`    | Nonzero `reference`, `tolerance`      | Absolute difference at most the tolerance times the reference magnitude |
| `ulp`         | `reference`, safe integer `tolerance` | Distance in ordered binary64 encodings, with −0 and +0 one step apart   |

All error checks require finite outputs and references and an explicit finite nonnegative budget. Absolute and relative checks use exact integer multiples of the least subnormal to avoid rounding the comparison. Choose a budget justified by the application. The checker supplies no default accuracy or automatic input restrictions.

The expression language supports numeric literals, domain names, unary minus, `+`, `-`, `*`, `/`, `Math.abs`, `Math.sqrt`, `Math.sin`, `Math.cos` and a conditional guarded by `Number.isFinite(expression)`. It assumes standard binary64 operations with gradual underflow, correctly rounded square root and unmodified intrinsics. For sine and cosine the only trusted bounds are [−1, 1] for finite arguments and NaN for nonfinite arguments. No transcendental accuracy estimate is assumed.

Rounded operations are monotone on rectangles split at zero signs and infinities. The checker encloses the corner results, tracking NaN separately. It can lose correlations between repeated variables and between a guard and its branches. A proof requires the entire enclosure to satisfy the contract. A single failing output with no possible successful value gives `refuted`. Other failures to prove give `inconclusive`. The diagnostic list flags possible overflow, division by zero, tiny products or quotients (including exact subnormals), and possible cancellation from opposing terms. It inspects both branches, so a warning can concern an unreachable intermediate.

## Error guarantees on methods

Error predicates state how far a result can be from a reference. Use them in the contract of a top-level function or of a method, in the default mode and with `--isolated`. The checker runs the body and enforces the guarantee on the returned value or updated fields. A contract needs no import for them. These predicates also have runtime implementations exported by `@rattlescript/core`, and a call in code that runs is an error.

```js
class Span {
  /**
   * @return {number}
   * @requires -2 <= this.lo && this.lo <= this.hi && this.hi <= 2
   * @ensures center: withinMidpoint(result, this.lo, this.hi, 4.440892098500626e-16)
   */
  center() {
    return (this.lo + this.hi) * 0.5;
  }
}
```

`withinMidpoint(value, a, b, tolerance)` requires finite arguments and compares the value against the exact mathematical midpoint. The solver checks the real inequality `|2 value − a − b| ≤ 2 tolerance`. An additional sufficient condition speeds up the common rounded sum followed by halving. For endpoints of magnitude at most L ≤ 2¹⁰²², the sum stays finite. Rounding the sum then halving contributes at most L × 2⁻⁵³ plus three quarters of the least subnormal. Here L = 2 and a budget of 2⁻⁵¹ covers both contributions. The sufficient condition checks that the observed result equals the rounded computation. Other results still face the exact inequality.

`withinAbsolute(value, reference, tolerance)`, `withinRelative(value, reference, tolerance)` and `withinUlps(value, reference, tolerance)` use the interval API's budget definitions. The reference expression itself evaluates in binary64. All operands must be finite, and a relative reference must be nonzero. Write a finite nonnegative literal for the tolerance, with a safe integer for ULP distance. A solver that reaches its limit remains inconclusive.

For a method writing a box center into a possibly aliased target, use `@ensures withinMidpoint(target.x, old(this.min.x), old(this.max.x), 0)` to demand exactness. On the pinned Three.js Box2 this rejects an overflowing point box, the span from zero to the smallest subnormal, and the span from 1 to the next representable value. The latter has midpoint error exactly 2⁻⁵³. Run `pnpm exec vitest run tests/error-methods.test.ts` for the passing budget and negative controls.
