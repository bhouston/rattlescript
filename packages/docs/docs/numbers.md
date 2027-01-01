# Numeric modes

VerifyScript treats `number` as a 64-bit floating-point value unless a type narrows it.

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

Give each number the narrowest type that is true for it. Your contracts get shorter and more code verifies. For example, `a % b` needs integers.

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

Run `vsc check --warn-number-types`:

```text
pages.ts:4:23  Warning: count has the type number. Declare it as int, uint32, float32 or another numeric type, or as float64 if it can be any number
1 declaration without a numeric type
```

Take the type from the table above. A count is whole and never negative, so `count: number` becomes:

```ts
import type { int, NonNegativeInteger } from '@verifyscript/core';

/** @ensures result >= 0 */
export function pages(count: NonNegativeInteger): int {
  return Math.ceil(count / 10);
}
```

A failed check also suggests a type if a parameter with the type `number` is the reason, as in `Declare i as int if it is always whole`. If the solver gives up and the preconditions say that a number is whole, the report names the type that says the same, such as `uint8` for `Number.isInteger(a) && 0 <= a && a <= 255`.

**Details of the warning**

- It covers the parameters, results, fields and typed variables of functions, methods and classes with a contract, and the types and constants that they use. `float64` counts as a numeric type.
- A variable without a type, such as `let total = 0`, is listed if it gets other values later. A loop counter such as `i` and `const n = xs.length` are not: their types follow from their values.
- It leaves out functions without a contract, functions with `@numeric` or `@trusted`, and the types of packages.
- A warning changes neither the results nor the exit code. With `--json`, `warnings` lists them, so a CI job can fail if the list is not empty.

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

Every type of number allows both signs of zero. Use the names directly in JSDoc, and import them from `@verifyscript/core` in TypeScript. Native modules have `int`, `float32` and `float64` in scope. Save this as `sample.js` and run `vsc check sample.js`.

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

The checker tests each type at verified call sites, annotated local writes and return values. The types emit as `number` in declarations, and nothing wraps, clamps or rounds at run time. Increasing a byte that holds 255 by one and storing it back into a byte fails, and `0.1` needs rounding before it can be passed as a `float32`.

**Locals, constants and collections**

- In JavaScript, annotate a local with `/** @type {uint8} */` on the preceding line to check its initializer and later writes. The comment must start on its own line, or stand directly before the name as in `for (let /** @type {uint8} */ i = 0; ...)`. TypeScript ignores a comment that follows `{` or `;` on the same line, so the checker rejects a type there. In a TypeScript file, write `let i: uint8 = 0`. A type in a comment has no effect there, as in TypeScript itself.
- The checker rejects these types where no check covers them: in a cast such as `/** @type {uint8} */ (x)`, in `@satisfies`, in a JSDoc comment before the last one, unless the last one replaces the type, and on a getter that has no contract, unless it returns a field of the same type.
- A module constant with such a type needs a value of that type. Only `--isolated` checks and class methods that import the constant accept the type. Elsewhere, leave it out.
- Use `readonly uint8[]` for a dense, stable array of bytes. The verifier checks the element constraint across the whole array at calls. These annotations do not describe a mutable typed array or its storage conversions.
- When the checker cannot enforce a range on a local array or object, it rejects the annotation, as in `const xs: uint8[] = []` and an alias such as `const color: { readonly r: uint8 } = input`. Use `int[]` or `{ r: int }` and check the range where you need it. A range declared on a parameter or result is still checked.
- A checked top-level function can accept a `ReadonlyMap<string, uint8>` or a `ReadonlySet<uint32>`. Its caller must prove the range for every entry, and checked exports also test the entries at run time. A local made with `new Map<string, uint8>()` or `new Set<uint32>()` proves the range of each key and value written with `set` or `add`, including replacements. A lookup or deletion can use a key outside that range. Use a readonly collection parameter to promise a range to a caller.

### Class methods and editors

In isolated mode, put an explicit contract such as `@ensures` on each method you want checked. On supported scalar methods, use `@type` on a class field or its constructor assignment. The verifier assumes the field type on entry and checks writes within the method.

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

Changing the assignment to `this.red = value + 1` fails the field check at `value = 255`, even if you also change the postcondition to expect the increment.

- Constructors without a contract and arbitrary external writes remain outside the proof.
- Simple read-only methods can take readonly arrays. Fixed buffer checks require known safe values for integer offsets. Strided Float64Array stores accept `NonNegativeInteger` indices.
- Specialized checks reject annotations they cannot enforce.

To enable the short names in TypeScript-aware editors, add `"@verifyscript/core/jsdoc"` to `compilerOptions.types` in your JavaScript project, or use qualified types such as `@param {import('@verifyscript/core').uint8} value`. Editors see aliases of `number`, so run VerifyScript to check the ranges. Do not declare typedefs of your own with these names.

## Mix integers and floats

Use `int` for an index and `float64` for data that can include fractions, NaN or infinities. You can use both in one function without a CLI flag, as `sample` above does. The [native example](https://github.com/bhouston/verifyscript/blob/main/examples/native/samples.vts) sums binary64 values using an integer loop counter and termination measure. These rules apply:

- A safe integer literal such as `2` starts as an `int`. A decimal point or exponent selects binary64, so `2.0` forces floating-point arithmetic. An integer token like `9007199254740993` that would silently round is rejected.
- Integer division with `/` produces binary64, except [inside rounding](#integer-division). Mixing `int` and a float promotes the integer exactly.
- JavaScript evaluates arithmetic on two `float32` values in binary64. A `float32` destination requires a representable result, or explicit rounding with `Math.fround`.
- An `int` destination requires proof that the value is a safe integer. A guard or precondition such as `Number.isSafeInteger(x)` can establish this. Neither widening nor narrowing changes the sign of zero.
- An integer overflow fails even when a later operation would bring the value back into range. For instance, `(9007199254740991 + 2) - 9007199254740991` fails at the addition.
- Readonly arrays support these scalar element types. Indices, bounded quantifier limits and loop measures can stay integer-valued while the data uses floats.

## Integer division

`Math.floor(a / b)`, `Math.ceil(a / b)`, `Math.trunc(a / b)` and `Math.round(a / b)` on two safe integers are integer division in every numeric mode. The repository has a [binary search](https://github.com/bhouston/verifyscript/blob/main/examples/search.js) that uses `Math.floor((lo + hi) / 2)` over `readonly number[]`, with `@numeric int` making plain numbers safe integers. Download it and run `vsc check search.js`. The midpoint `(lo + hi) >>> 1` fails without `@requires values.length < 2147483648`, since the sum can exceed 32 bits.

- The divisor must be nonzero. The result is a safe integer with JavaScript's sign of zero, so `Math.trunc(-1 / 2)` is `-0`.
- In mixed functions, the quotient can also be held in a constant, as in `const q = a / b` followed by `Math.trunc(q)`.
- An operator on 32 bits rounds the quotient too, as in `(a / b) | 0`. It cuts off the fraction, wraps to 32 bits and gives 0 for a zero divisor.
- `Math.floor`, `Math.ceil` and `Math.trunc` are exact. `Math.round` is exact for a literal divisor and for |a| ≤ 2⁵². For another divisor and a larger |a|, the binary64 quotient can reach the next half integer, so the checker only knows the result to within 1, and a counterexample can be abstract.

### Remainder

For two safe integers, `a % b` follows JavaScript's truncated remainder: the result has the sign of `a`, including `-0` for a negative dividend with zero remainder. The checker requires proof that `b !== 0`, including in mixed mode. It does not model the NaN produced by a zero divisor.

- For a floating-point `x`, `x % 1` is the exact fraction of `x` with its sign, so `-1.5 % 1` is `-0.5` and `-2 % 1` is `-0`. NaN and the infinities give NaN. `x % 1 === 0` is therefore the same test as `Number.isInteger(x)`, and either can prove the other.
- The divisor of another floating-point remainder can be any number. The result has the sign of `x`, also if it is zero, and its size is below the size of the divisor. So `((x % 180) + 180) % 180` lies in [0, 180) for every finite `x`, and `x % size` lies in [0, `size`) for a finite `x` from 0 and a positive `size`. A zero divisor gives NaN, and an infinite one gives a finite `x` itself. The result is exact for a literal power of two from 1 to 2⁶⁴, as in `x % 2`, and for any other divisor where `|x|` is less than twice its size. Beyond that the checker knows only the sign and the range, so it does not prove that `x % 3` is whole for a whole `x`, and a counterexample can be abstract.
- For an expression such as `Math.round(seconds) % 60`, the checker first proves that the rounded value is a safe integer, and then uses integer remainder. This works with a positive safe integer literal divisor and a direct call to `Math.round`, `Math.trunc`, `Math.floor` or `Math.ceil`. For example, `Math.round(-61.4) % 60` is `-1` and `Math.round(-120) % 60` is `-0`.
- A parameter can stay typed as `number`. In [normalizing an angle](https://github.com/bhouston/verifyscript/blob/main/examples/normalize-angle.ts), `Number.isSafeInteger(angle)` and bounds of −360 through 360 prove that `((angle % 180) + 180) % 180` lies in [0, 180) and differs from the input by a multiple of 180. With those bounds the checker treats the angle as an integer. The bounds on the result hold for a fractional angle too, but the last property does not, because the sum can round to 180.

### Exact division

- In safe-integer mode, a function body can divide by a positive integer literal when the dividend is an exact multiple. For example, both divisions in `u % 2 === 0 ? u / 2 : -(u + 1) / 2` are exact. Each division must pass a divisibility check on every path that reaches it. This form is unavailable in contracts and array callbacks. Use explicit rounding for fractional quotients.
- Multiplying or dividing by a positive power-of-two literal is exact unless it overflows or underflows. A safe integer scaled by at most 2⁶⁴ either way does neither, so the checker proves `a / 2 * 2 === a` for an `int` without floating-point reasoning. For a binary64 `a` the claim fails: halving a value below 2⁻¹⁰²¹ can round.
- Multiplying or dividing a `float32` or integer value by `1` returns it unchanged, and `Math.fround` returns a `float32` value unchanged.

## 32-bit operators

`&`, `|`, `^`, `~`, `<<`, `>>` and `>>>` and their compound assignments, such as `flags |= mask`, accept any number, including fractions, NaN and infinities, and follow JavaScript exactly.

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
- The result is an `int` from −2³¹ to 2³¹ − 1, or from 0 to 2³² − 1 for `>>>`. It is never `-0`. In `--float64` mode it is a `float64` with the same value.
- `Math.imul(a, b)` converts its operands in the same way, also in a hash such as `Math.imul(id + 0x9E3779B9, 0x85EBCA6B)` of any number `id`. The result is the low 32 bits of the product as a signed integer, so `Math.imul(0x7fffffff, 2)` is `-2`.
- Sums, differences and products of the results can be used in further masks and shifts, as in a bit count that starts with `v - ((v >>> 1) & 0x55555555)`. The checker follows the 32 bits if each value is whole, as in `@requires (v | 0) === v`, and below 2⁵³.
- In a bit count, require `(v | 0) === v` or convert the input first with `v |= 0`. With `v = -16.999999999999996`, the difference `v - ((v >>> 1) & 0x55555555)` rounds to −1431655777. Its low two bits are both 1, so this pair would count as three bits.
- Bytes can be put together with shifts. For bytes `a` and `b`, `(a | (b << 8)) === a + b * 256` is known, because the operands of `|` have no bit in common. With `-(2 ** k)` as a literal mask, as in `size & -32768`, the result is the multiple of the power just below.
- The sign matters in a comparison. `(1 << 31) === ((1 << 31) >>> 0)` is false, because the left side is −2147483648 and the right side is 2147483648. For the same reason, a function that returns `uint32` needs a final `>>> 0`.

On a `bigint`, use `x & 0xffn` to keep the low eight bits. A literal mask of the form 2ᵏ − 1 gives a result from zero through the mask even for a negative input. `|` and `^` use all the bits of both operands, including the sign. Other masks and `~` are unsupported on a `bigint`, which has [shifts of its own](#bigint-shifts-and-conversions).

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
- `Number(x)` of a number and `BigInt(x)` of a `bigint` give `x` itself, also for `NaN` and `-0`.
- `Number(x)` of a string with 1 to 15 digits is exact in a comparison with a whole number. Any other string gives [a number that the proof does not know](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), like `parseFloat(x)`.
- `BigInt(x)` of a string needs proof that the text is an integer, or reports `BigInt(x) throws a SyntaxError unless the text x is an integer`. Test it first, as in `/^-?[0-9]+$/.test(x)`. The result is exact for decimal digits, also after a minus sign. JavaScript also takes white space around the digits, a plus sign, `0x`, `0o` and `0b`, and gives `0n` for an empty text. The proof knows those values only for a literal in the function or its contracts.
- `Number(b)` gives `1` for `true` and positive zero for `false`. For a boolean converted to a `bigint`, write `b ? 1n : 0n`.

## Check floating-point code

Fractions round as they do at runtime. Adding `0.1` and `0.2` produces `0.30000000000000004`, so a postcondition `result === 0.3` on that sum fails. Save the next example as `clamp-unit.vts` and run `vsc check clamp-unit.vts`. It permits infinities, excludes NaN, and requires a finite result in the unit interval.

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

JavaScript's [Number type](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type) uses IEEE 754 binary64. For code without numeric annotations, select a default with the CLI, or with the API as in `{ numericMode: 'float64' }` passed to `verify` or `compile`. Explicit numeric annotations take precedence.

| Mode                                                                                                                        | Input domain                                                              | Arithmetic                                                         |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `--safe-integer`                                                                                                            | Safe integers                                                             | Checks that intermediate results stay in range                     |
| Default for isolated checks (`--float64`), except functions with readonly arrays or string parameters, which use mixed mode | All binary64 values, including NaN, infinities, subnormals and both zeros | Rounds each supported operation to nearest, with ties to even      |
| Default for modules (`--mixed`)                                                                                             | Plain `number` accepts every binary64 value                               | [Integer and float rules per expression](#mix-integers-and-floats) |

The selected default applies to imported functions too. With `--isolated`, `--mixed` checks only functions, and reports each class with contracts as unsupported. All modes emit ordinary JavaScript.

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

### Supported operations

- `+`, `-`, `*`, `/`, comparisons, numeric `Object.is`, `Number.isFinite`, `Number.isNaN`, `Number.isInteger`, `Number.isSafeInteger`, `Math.abs`, `Math.sign`, and nonempty `Math.min` and `Math.max`.
- `Math.sqrt(x)`, modeled as correctly rounded IEEE 754 square root. Executable code requires `x >= 0` except for a direct sum of squares `Math.sqrt(a ** 2 + b ** 2)`. In that form either square can be NaN, which propagates to the result. Contracts can also use square root on negative inputs, which yields NaN.
- `Math.PI`, `Math.E`, `Math.LN2`, `Math.LN10`, `Math.LOG2E`, `Math.LOG10E`, `Math.SQRT2` and `Math.SQRT1_2`, each as its exact binary64 value.
- `Math.floor`, `Math.ceil`, `Math.trunc`, and `Math.round`, in binary64. `Math.round` breaks ties toward positive infinity and preserves negative zero for `-0.5`.
- The global `isNaN(x)` and `isFinite(x)`, which are the same as `Number.isNaN(x)` and `Number.isFinite(x)` for a number. For a value of another type they convert it first, which is unsupported. Test `typeof x === 'number'` before the call.
- Numeric `x || y`, which evaluates the fallback for either signed zero or NaN.
- `x ** 2`. JavaScript lets an engine approximate a power, so the result is not known to equal `x * x`. It is NaN for NaN, `0` for either zero, `Infinity` for either infinity, and otherwise an unknown number from `0` to `Infinity`. The checker trusts squares of inputs from −1 to 1 to stay at or below 1. The same base gives the same square. Write `x * x` if the exact value matters.
- `x ** 3` preserves both signed zeros, both infinities and NaN. Other results are abstract.
- `2 ** x` and `Math.pow(2, x)`. For a whole `x` from -1,074 to 1,023 the result is exact, because the power is a binary64 value and engines return it. It is NaN for NaN, `Infinity` for `Infinity` and `0` for `-Infinity`. Any other power is an unknown number: from `0` to `1` for a negative `x`, and above `0.5` for a positive one. The same exponent gives the same power.
- For any other finite literal base above 1, `base ** x` is 1 at either zero, NaN at NaN, zero at negative infinity and infinity at positive infinity. For finite nonzero exponents the checker uses bounds that allow host approximation.
- The ES pack assumes that `Math.pow(x, 3)` is finite for `-1e100 <= x && x <= 1e100`. A larger finite input can overflow. The checker bounds `Math.log2` using the binary exponent for positive normal inputs. For example, it assumes `9 < result && result < 11` at 1024.
- `Math.sin`, `Math.cos`, `Math.acos`, `Math.atan`, `Math.tan`, `Math.atan2`, `Math.log10` and two-argument `Math.hypot`, as deterministic abstract functions. Contracts can compare a result with the same call on identical arguments. Executable calls use the ES pack, which is always loaded, for domain checks and range guarantees. For example, `Math.atan2(0, x) === 0` for positive `x`.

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

The converse does not hold, because the square of a small difference such as `1e-200` is `0`.

Bounds for a value in `[0, 1)` times a constant come from the rounded endpoints:

- `Math.floor(Math.random() * 6) + 1` verifies with `@ensures 1 <= result && result <= 6`. Later arithmetic with constants and rounding by `Math.floor`, `Math.ceil`, `Math.trunc` or `Math.round` keep the bounds.
- `Math.floor(t * n)` with `0 <= t && t < 1` and a safe integer `n >= 1` is a whole number from 0 to `n - 1`. So `xs[Math.floor(Math.random() * xs.length)]` is in bounds if `xs` is not empty.

### Select a default for each function

Plain `number` means `float64` by default. Use a leading JSDoc comment `/** @numeric int */` or `/** @numeric float64 */` to choose the meaning of `number` for one function. Explicit types override the default. A local without a type can hold any number, also if it starts at an integer, as in `let total = 0`. The same is true for the elements of an array that starts with integers, as in `const sizes = [1]`, and for the fields of the objects in one.

The checker still treats such a value as an integer if it only gets integers, as in `i++`, or if the code needs one, for example as an index. It then reports a value that may not be a safe integer. Where arithmetic on such a local can leave the safe range, the checker treats it as a `float64` as well, unless the code needs an integer or you pass `--require-certificates`. Where `number` means an integer, as with `@numeric int`, it reports the arithmetic instead. The accumulator of a `reduce` can start at an integer and hold any number too. Declare a local as `int` if it must always be an integer.

### Migrate integer proofs

A plain `number` parameter can be fractional or NaN. For example, `0 <= x && x <= 1` permits `0.1`, which breaks `(x + 1) - 1 === x`. Declare such parameters as `int`. An integer-only project can select `--safe-integer` or `{ numericMode: 'safe-integer' }` during migration.

## Intervals and error budgets

Two tools state how far a floating-point result can be from the exact one. [Advanced numerical examples](numbers-advanced.md) shows both.

- [`verifyBounds`](numbers-advanced.md#binary64-intervals-and-error-budgets) checks one arithmetic expression against a range for each input.
- [Error predicates](numbers-advanced.md#error-guarantees-on-methods) such as `withinMidpoint` go in the contract of a function or method.

## Limits

- By default the model supplies no trigonometric identities or accuracy bounds, and counterexamples that involve the trigonometric functions can be abstract.
- For unannotated functions, `--float64` rejects unsupported Math methods, arrays, library object parameters and quantified expressions. Termination measures must use `bigint`.
- If the solver gives no answer on a possible violation, the checker retries in a fresh solver, and then with floating-point arguments fixed to values that satisfy the preconditions, which can only find a counterexample. Otherwise the diagnostic remains inconclusive.
- Proofs about bits have no linear certificates, so `--require-certificates` rejects them.
- Relating `x | 0` to a fractional `x`, as in `(x | 0) === Math.floor(x)`, can take several seconds or reach the solver limit. Masks and shifts of the same inputs do not.
- Complex conversions between numeric types can reach the solver limit. Proofs about `Number(x)` and `BigInt(x)` are fastest for an `int` and after `Number.isSafeInteger(x)`.

## Small angles on a known runtime

Set `smallAngleTrigImplementation` in the core API only if you have independent evidence that **both** sine and cosine on the named runtime differ from their real values by at most 2⁻⁵² in absolute value for inputs in `[−2⁻¹⁰, 2⁻¹⁰]` radians. Give the runtime and version as a string. The verifier trusts this claim. It does not test the runtime. The assumption appears as `smallAngleTrig` in proof evidence.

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

The real cosine differs from one by at most `x²/2`. Allowing for implementation error gives a conservative lower bound of `1 − 2⁻²⁰`. For sine, the real error from replacing sine by its argument is at most `|x|³/6`, so the verifier uses the binary64 endpoints `x ± 2 ** -32`. Executable calls outside the interval retain their ordinary abstract ranges. Nonfinite inputs still fail the call precondition. No identity between rounded sine and cosine is assumed.
