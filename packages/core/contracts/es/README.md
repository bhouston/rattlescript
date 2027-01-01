# ECMAScript contracts

The [ES pack](index.d.ts) is always loaded. It describes the supported JavaScript built-ins.

```sh
vsc check es.vts pixel.vts
```

The [audio example](../../../../examples/platform/es.vts) reads the last two bytes of a view. Its precondition establishes that both bytes exist. The signed read produces a value between −32,768 and 32,767, then the function limits the sample to the requested peak. The [date example](../../../../examples/platform/dates.vts) turns a weekday into a Monday-first column.

| File                                   | Interfaces                                                                                         |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [math.d.ts](math.d.ts)                 | `Math`                                                                                             |
| [number.d.ts](number.d.ts)             | `NumberConstructor`                                                                                |
| [date.d.ts](date.d.ts)                 | `Date`                                                                                             |
| [array-buffer.d.ts](array-buffer.d.ts) | `ArrayBuffer`, `SharedArrayBuffer`, `ArrayBufferView`                                              |
| [data-view.d.ts](data-view.d.ts)       | `DataView`                                                                                         |
| [typed-arrays.d.ts](typed-arrays.d.ts) | Signed and unsigned 8-, 16- and 32-bit arrays, `Uint8ClampedArray`, `Float32Array`, `Float64Array` |
| [bigint.d.ts](bigint.d.ts)             | `BigInt64Array`, `BigUint64Array`                                                                  |
| [regexp.d.ts](regexp.d.ts)             | `RegExpExecArray`                                                                                  |

`string`, arrays, `Map` and `Set` need no pack. See [strings](../../../docs/docs/strings.md) and [what is supported](../../../docs/docs/supported.md).

## Numbers and Math

This table describes the explicit safe-integer mode. For floating-point values, see [binary64 mode](../../../docs/docs/numbers.md#check-floating-point-code).

With `--safe-integer`, VerifyScript assumes every `number` input is a safe integer. Validate this assumption at the JavaScript boundary. A proof of `Number.isSafeInteger(x)` inside a verified function relies on this assumption. The verifier checks intermediate arithmetic even inside predicates, so testing `Number.isSafeInteger(x + 1)` still requires proof that the addition stays in range.

| Expression                                                    | Model                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `Number.MIN_SAFE_INTEGER`, `Number.MAX_SAFE_INTEGER`          | Exact inclusive bounds, −9,007,199,254,740,991 and 9,007,199,254,740,991 |
| `Number.isInteger`, `Number.isFinite`, `Number.isSafeInteger` | True for modeled numbers, false for booleans and bigints                 |
| `Number.isNaN`                                                | False for every supported input                                          |
| `Math.min`, `Math.max`                                        | Minimum or maximum of one or more safe integers                          |
| `Math.abs`, `Math.sign`                                       | Absolute value and sign                                                  |
| `Math.floor`, `Math.ceil`, `Math.round`, `Math.trunc`         | Identity on integers                                                     |
| `Math.imul`                                                   | Low 32 bits of the product of any numbers, as a signed integer           |
| `Math.clz32`                                                  | Leading zero bits in the low 32 bits, including 32 for zero              |

The safe integer bounds and `Math.abs`, `Math.sign`, `Math.min` and `Math.max` are also modeled without this pack. These expressions work in contracts. VerifyScript assumes the global objects and methods are unchanged. Signed zeros compare equally. Empty calls to `Math.min` and `Math.max` would produce infinities and are unsupported.

### Floating-point Math calls

In float64 and mixed mode, VerifyScript checks these additional calls in executable code. Every argument must exclude NaN, except for `tan`. A finite argument must also exclude both infinities. Use `Number.isFinite(x)` or `!Number.isNaN(x)` in a precondition or branch guard as appropriate.

| Method on `Math`                | Input domain            | Result guarantee                                                                                       |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `random()`                      | No arguments            | At least 0 and below 1. Each call gives an unrelated value.                                            |
| `sqrt(x)`                       | `x >= 0`                | The correctly rounded square root                                                                      |
| `pow(x, y)`                     | Finite `y`, non-NaN `x` | See [below](#powers). `x` can be NaN if `y` is 0.                                                      |
| `cbrt(x)`                       | Any non-NaN value       | Has the sign of `x`. Finite for finite `x`.                                                            |
| `hypot(x, y)`                   | Two non-NaN values      | Nonnegative. Zero if both are zero. Finite if neither exceeds 1e150 in size.                           |
| `exp(x)`                        | Any non-NaN value       | Nonnegative. At most 1 for `x <= 0`. Exactly 1 at zero.                                                |
|                                 |                         | Above 0.5 for `x >= 0`, positive for `x >= -700` and finite for `x <= 709`                             |
| `expm1(x)`                      | Any non-NaN value       | Has the sign of `x`. At least −1. Finite for `x <= 709`.                                               |
| `log(x)`, `log2(x)`, `log10(x)` | `x >= 0`                | Nonpositive for `x <= 1` and nonnegative for `x >= 1`. `-Infinity` at zero. Finite for finite `x > 0`. |
| `log1p(x)`                      | `x >= -1`               | Has the sign of `x`. `-Infinity` at −1. Finite for finite `x > -1`.                                    |
| `sin(x)`, `cos(x)`              | Finite                  | Between −1 and 1 inclusive. Exactly 0 and 1 at zero.                                                   |
| `tan(x)`                        | Any binary64 value      | Zero at either signed zero. Finite for finite `x`. Has the sign of `x` from −1.57 to 1.57.             |
| `asin(x)`                       | `-1 <= x && x <= 1`     | Has the sign of `x`. Strictly between −2 and 2 radians.                                                |
| `acos(x)`                       | `-1 <= x && x <= 1`     | From 0 to Math.PI inclusive. Below 2 for `x >= 0`, above 1 for `x <= 0`, 0 at 1.                       |
| `atan(x)`                       | Any non-NaN value       | Has the sign of `x`. Strictly between −2 and 2 radians.                                                |
| `atan2(y, x)`                   | Two non-NaN values      | Strictly between −4 and 4 radians. Has the sign of a nonzero `y`. Within 2 for `x > 0`.                |
| `sinh(x)`, `asinh(x)`           | Any non-NaN value       | Has the sign of `x`. Finite up to 709 and 1e150 in size.                                               |
| `cosh(x)`                       | Any non-NaN value       | Above 0.5. Exactly 1 at zero. Finite up to 709 in size.                                                |
| `tanh(x)`                       | Any non-NaN value       | Has the sign of `x`. Between −1 and 1 inclusive.                                                       |
| `acosh(x)`                      | `x >= 1`                | Nonnegative. Zero at 1. Below 1,000 for `x <= 1e150`.                                                  |
| `atanh(x)`                      | `-1 <= x && x <= 1`     | Has the sign of `x`. Strictly between −100 and 100 unless `x` is −1 or 1.                              |

"Has the sign of `x`" allows a zero result for any `x`.

[ECMAScript Math functions](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-function-properties-of-the-math-object) can use implementation-dependent approximations. The specification fixes only special cases, such as [Math.exp](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.exp) at zero and at the infinities. Elsewhere these contracts trust the host's approximation to preserve the listed ranges, which follow from the mathematical function and mostly leave room for error. The exact limits at 0, 1 and −1 leave none. The contracts assume no monotonicity or accuracy beyond those bounds. A bound that approximation could cross from above, such as `Math.exp(x) >= 1` for positive `x`, is widened to 0.5.

[Math.atan2](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.atan2) returns zero for a zero first argument and a positive second argument. The contract leaves the sign of that zero open.

The pack trusts [Math.acos](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.acos) to stay at or below `Math.PI` and [Math.cos](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.cos) to be nonnegative from `-Math.PI / 2` to `Math.PI / 2` inclusive. For [Math.log10](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.log10) of an argument from 0 to 1,000, it assumes a result below 4.

For a positive normal `x`, the checker also bounds [Math.log2](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.log2) by the exponent of `x`. For example, for `1024 <= x && x < 1536` it assumes a result strictly between 9 and 11.

Contracts can repeat two-argument [Math.hypot](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.hypot) and [Math.log10](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.log10) calls on identical arguments. For inputs at least 10 the pack trusts a common logarithm above 0.5.

On the first quadrant, from 0 through `Math.PI / 2`, the pack trusts [Math.sin](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.sin) to be nonnegative. For angles of magnitude at most 1.51 radians it trusts [Math.cos](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.cos) to be at least 0.06. The mathematical minimum there exceeds 0.06075. These bounds cover inverse trigonometric domains. They give no accuracy guarantee for the result of composing a function with its inverse.

A sign guarantee alone permits infinity, for example when `Math.exp` overflows or `Math.log` receives zero.

#### Powers

[Math.pow](https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-exponentiate) returns NaN for a base of 1 or −1 and an infinite exponent, so the exponent must be finite. The `**` operator has no contract here. The checker supports it for integer constants and with a finite literal base above 1 or as `x ** 2` or `x ** 3`. It handles `Math.pow(2, x)` like `2 ** x`, exactly for a whole `x` from -1,074 to 1,023 and without a precondition.

| When                                       | `Math.pow(x, y)` |
| ------------------------------------------ | ---------------- |
| `y === 0`, also for `x` NaN                | 1                |
| `y === 1`                                  | `x`              |
| `x === 1`                                  | 1                |
| `x === 0 && y > 0`                         | 0                |
| `y === 2`                                  | Nonnegative      |
| `x > 0`, or `x === 0 && y >= 0`            | Nonnegative      |
| `0 <= x && x <= 1 && y >= 0`               | At most 1        |
| `x >= 1 && y <= 0`                         | At most 1        |
| `x >= 1 && y >= 0`                         | Above 0.5        |
| `0 <= x && x <= 10 && 0 <= y && y <= 300`  | Below 1e301      |
| `0 <= x && x <= 1e100 && 0 <= y && y <= 3` | Below 1e301      |

The specification fixes the results for an exponent of 0 and for a base of 0. For a finite `x`, it leaves the powers `x ** 1` and `1 ** y` to the engine, and these contracts trust the engine to return them exactly. For an exponent of 1 the sign of a zero is not stated.

For `y === 3` and `-1e100 <= x && x <= 1e100` the result lies strictly between −1e301 and 1e301. The pack gives no general bound for negative bases because a fractional exponent gives NaN. A zero base with a negative exponent can give either infinity, since `-0 >= 0`.

### Numbers from text

`parseFloat(s)`, `parseInt(s)`, `parseInt(s, radix)`, their forms on `Number`, and `Number(s)` take a string in executable code, in float64 and mixed mode. The result can be any number: `NaN` for `''` or `'px'`, an infinity for `'Infinity'`, a negative zero for `'-0'`, and a value past the safe integers for long digits. `Number(s)` of a constant with at most 20 digits is exact. For [parseInt](https://tc39.es/ecma262/#sec-parseint) with radix 10 the checker uses up to eight decimal digit strings found in the code and contracts, each at most 20 digits and within the safe integer range. Where the input equals one of them, the result is exact. For a text of 1 to 15 decimal digits, as after `/^[0-9]{2}$/.test(s)`, a comparison of `Number(s)` or `parseInt(s, 10)` with a whole number is exact too, outside loops. So is a test such as `Number.isInteger`. With a fixed radix of 10 or 16 the checker also bounds the magnitude of the result by the length of the text, up to 15 or 13 code units respectively. For example, `parseInt(s.slice(0, 2), 16)` gives `NaN` or a number between -255 and 255. A match for `/^[0-9a-f]{2}$/` rules out both `NaN` and a negative result. `Number(s)` is negative or `-0` only if the text starts with a minus sign after white space. Otherwise two calls with the same text give unrelated values in a proof. Test the result before use:

```ts
/** @ensures result >= 0 */
export function pixels(text: string): number {
  const value = parseFloat(text);
  return value >= 0 ? value : 0;
}
```

- A parser takes a string. For `Number(x)` with an unknown argument, a saved test such as `const t = typeof x; if (t === 'string') return Number(x);` can prove that the conversion cannot throw. VerifyScript checks the value of `x` at the conversion, even if it changed after the test.
- To store the result in a `uint8`, check `Number.isInteger(value) && value >= 0 && value <= 255`.
- A contract cannot call these functions. State what the code does with the number instead.

## Dates

Pass a [Date](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-properties-of-the-date-prototype-object) as a parameter in mixed mode. Every getter returns NaN for an invalid date and for no other, so check for it before you use the value. The guarantees below hold for local and UTC getters.

| Getter                         | Result when it is not NaN                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `getTime()`, `valueOf()`       | Between −8.64e15 and 8.64e15                                                                                             |
| `getFullYear()`                | Between −271,821 and 275,760                                                                                             |
| `getMonth()`                   | A whole number from 0 to 11                                                                                              |
| `getDate()`                    | A whole number from 1 to 31                                                                                              |
| `getDay()`                     | A whole number from 0 to 6                                                                                               |
| `getHours()`                   | A whole number from 0 to 23                                                                                              |
| `getMinutes()`, `getSeconds()` | Between 0 and 59                                                                                                         |
| `getMilliseconds()`            | Between 0 and 999                                                                                                        |
| `getTimezoneOffset()`          | Between −1,560 and 1,560, from the widest offsets in [RFC 9636](https://www.rfc-editor.org/rfc/rfc9636.html#section-3.2) |

[`Date.UTC`](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.utc) returns a whole time value or NaN. A year from 1970 to 275759 gives a nonnegative result when the other arguments are omitted or in range. The ranges are 0–11 for the month, 1–31 for the day of the month, 0–23 for the hour, 0–59 for minutes and seconds, and 0–999 for milliseconds. A day such as February 31 rolls over into the next month and stays in bounds.

[`Date.now()`](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.now) and `new Date()` read the host clock in executable code. The time is a whole number, never NaN. The pack assumes that it stays at least four days inside the language limits of ±8.64e15 milliseconds, so setting local midnight keeps the time valid. This extra assumption excludes clocks set near either limit. Each call gives an unrelated value, because the clock of the host can be set back.

After a NaN check, a value marked as a whole number can be assigned to an `int`. `getTime()` and `valueOf()` give the same time value each time. For a `Date` that the function makes with `new Date(x)`, other getters give equal results for equal times. For any other `Date`, each call gives an unrelated result, so store it in a local. A NaN check on one getter also holds for the others of the same `Date`. See [Dates](../../../docs/docs/supported/dates.md) for `new Date(x)` and for what is unsupported.

The pack treats [`Temporal.ZonedDateTime.prototype.dayOfWeek`](https://tc39.es/proposal-temporal/#sec-get-temporal.zoneddatetime.prototype.dayofweek) as a stable nonnegative integer. It assumes a genuine Temporal object with an unchanged getter.

## Buffers and views

- `ArrayBuffer`, `SharedArrayBuffer` and `ArrayBufferView` expose `byteLength`. `ArrayBufferView` also exposes `byteOffset`. Every view and typed array has its `buffer`, which can be shared memory.
- `DataView` exposes `byteLength`, `byteOffset`, and the integer readers `getInt8`, `getUint8`, `getInt16`, `getUint16`, `getInt32` and `getUint32`. For a read of width `w`, the caller must establish `0 <= offset && offset <= view.byteLength - w`. Offsets are relative to the view. The optional boolean byte order argument on multibyte reads is evaluated and checked. Both orders have the same output range.
- `DataView` also has `getFloat32`, `getFloat64`, `getBigInt64` and `getBigUint64` in executable code, with the same offset rule. Pass the byte order explicitly, as in `view.getFloat64(0, false)`. A `getFloat32` result is a `float32`, and both floating-point readers can return NaN or infinity. The BigInt readers return the full signed or unsigned 64-bit range. Two reads of the same bytes are not known to be equal.
- `Float32Array`, `Float64Array`, `BigInt64Array` and `BigUint64Array` expose the same size fields as the integer arrays below. Read an element with `a.at(i)`. Indexing with `a[i]` is unsupported for these types.
- Signed and unsigned 8-, 16- and 32-bit integer typed arrays and `Uint8ClampedArray` expose `length`, `byteOffset`, `byteLength` and `BYTES_PER_ELEMENT`. Indexing requires `0 <= index && index < array.length`. The [pixel example](../../../../examples/platform/pixel.vts) proves a channel stays in range.

The model assumes valid attached buffers, stable sizes and offsets, and ordinary host implementations. Field ranges are independent. The verifier does not derive a relationship between `byteLength` and `length`. Indexed reads from a given typed array use a stable sequence of integers. DataView reads decode shared bytes within one view, using big endian by default or little endian when the flag is true. The model does not infer shared storage between different parameters. Contents must stay stable during a verified call.

## Typed array methods

The [typed array methods](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-properties-of-the-%typedarray%-prototype-object) below take one argument, and searches also take an optional start index. An index is a safe integer. A search value is a safe integer for integer arrays, a number for floating-point arrays and a bigint for BigInt arrays. Use them in executable code. The verifier checks the argument and assumes the result satisfies the method's contract.

| Call                               | What VerifyScript checks or proves                                                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `a.at(i)`                          | Requires `-a.length <= i && i < a.length`. The result is in the array's element range.                                                                                                                                                             |
| `a.indexOf(x)`, `a.lastIndexOf(x)` | Returns −1 or a valid index. An empty array, NaN, or a value outside an integer or BigInt element range gives −1. With a start index `s`, a match from `indexOf` is not before `s`, and a match from `lastIndexOf` is not after a nonnegative `s`. |
| `a.includes(x)`                    | A match implies that the array is nonempty and, for integer and BigInt arrays, that `x` is in the element range. NaN can match in a floating-point array.                                                                                          |

For example, a negative index counts from the end. The precondition rules out an `undefined` result.

```ts
export function lastSample(samples: Int16Array): number
  requires samples.length > 0;
  ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE;
{
  return samples.at(-1);
}
```

Searches compare the input directly, so a `Uint8Array` cannot match 256 even though storing 256 would wrap to zero. Supply ordinary typed arrays with the standard methods. In particular, Node's `Buffer` overrides search methods and can convert the input before searching. The model treats each method result independently and does not connect it to indexed reads or other searches. Use `a[i]` for proofs that depend on the exact value at an index.

## Regular expression matches

`RegExpExecArray` exposes [`index`](https://tc39.es/ecma262/multipage/text-processing.html#sec-regexpbuiltinexec), the nonnegative position of the match, and `input`, the string that was searched. The matched text is not modeled. The object must come from a match and stay unchanged.
