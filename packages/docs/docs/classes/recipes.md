---
title: 'Recipes for buffers, bit masks and Three.js'
sidebar_label: 'Buffers, masks and Three.js'
---

# Recipes for buffers, bit masks and Three.js

These recipes are for numeric and graphics code.

## Name numeric limits in contracts

Use `@requires uintRange(n, Uint32.MAX_VALUE)` for an unsigned 32-bit input or `@ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE` for signed 16-bit bounds. These names work in every contract. They need no imports and create no runtime globals.

| Names                                                 | Meaning of `MIN_VALUE` and `MAX_VALUE`                              |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` | Inclusive integer endpoints as numbers                              |
| `Int64`, `Uint64`                                     | Exact endpoints as bigint literals, for bigint expressions only     |
| `Float16`, `Float32`, `Float64`                       | Smallest positive subnormal and largest finite number, respectively |

A limit expands to a literal. It does not change the arithmetic mode or round a value to that format. A file whose contracts use a limit cannot declare or import a value with one of these names, such as a class called `Int32`.

## Check bounded integer layout calculations

`@requires uintRange(n, Uint32.MAX_VALUE)` means that `n` is an integer from zero to 4,294,967,295. A contract such as `@ensures result % 16 === 0`, together with `@ensures result >= n` and `@ensures result < n + 16`, proves minimal alignment.

As a whole precondition on a parameter of a function, `uintRange` also selects exact integer arithmetic. The parameter is a safe integer, and a result of type `number` must be one too. VerifyScript proves that no operation on such integers leaves the safe range.

Declare `@returns {float64}` for a result that can be a fraction. In TypeScript code, import `uintRange` from `@verifyscript/core`.

## Prove dense array reductions

Four contract functions describe an array of floating-point numbers:

| Function                | Value                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `noNaN(array)`          | True if no element is `NaN`                                                                |
| `someAtLeast(array, k)` | True if an element is greater than or equal to `k`                                         |
| `firstMinimum(array)`   | The smallest element, or `Infinity` for an empty array. The first of equal elements counts |
| `firstMaximum(array)`   | The largest element, or `-Infinity` for an empty array. The first of equal elements counts |

For example, `@ensures result === someAtLeast(array, Uint16.MAX_VALUE)` describes a threshold test. `@requires noNaN(array)` with `@ensures Object.is(result, firstMinimum(array))` describes a forward scan that keeps the smaller element.

**Limits.**

- A scan for an extremum must visit the elements from first to last.
- The argument must be the name of an array parameter or local whose elements are `number` in float64 mode, or `float64` or `float32`.
- In TypeScript code, import these functions from `@verifyscript/core`.

## Verify layer masks and camera constants

Methods can use the [32-bit operators](../numbers.md#32-bit-operators) and their compound assignments. For example, `@ensures ((this.mask ^ old(this.mask)) & ~(1 << layer)) === 0` requires every other bit to stay unchanged.

Isolated methods can use named constants from relative JavaScript imports. The constant must be a string or boolean literal, or arithmetic over numeric literals and constants of `Math` such as `Math.PI`.

A method with `@reads` or `@writes` must write `this.mask = this.mask | bit` instead of `this.mask |= bit`.

## Verify fixed-size Float64Array operations

In isolated float64 mode, use `@requires disjointFloat64(this.input, this.output)` to assume two `Float64Array` views that do not overlap. The first is the input: at every return, all its elements must have the values they had at the start. State both lengths with literal equalities such as `@requires this.input.length === 6` and `@requires this.output.length === 3`. See [LinearInterpolant](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/interpolants/LinearInterpolant.js) for a complete contract.

Two more forms cover a single view:

- **Write in place.** A void method with one `@param {Float64Array} buffer` can write in place. Use a fixed length and offsets, then specify the destination and untouched cells with `old(buffer[i])` and literal indices.
- **One receiver view.** Use `@requires float64View(this.array)` for one writable receiver view, with a fixed length, item size and index. A postcondition such as `@ensures Object.is(this.array[0], old(this.array[0]))` checks that a write to a different vertex leaves the first component untouched.

**Limits.**

- The caller must exclude concurrent writes, resizing, detachment and custom accessors. VerifyScript does not check this.
- Every index must be an integer inside the view.
- A loop needs no invariant if it runs at most 64 times and literal equalities fix the count.
- These contract functions accept no other typed arrays. Without them, a method can [use the elements of any typed array in a field](fields.md#use-a-typed-array-in-a-field).

## Check interleaved views and update ranges

A single view can use `@requires float64View(this.data.array)` with fixed stride, offset, index and length. The checker recognizes a getter that directly returns this view. Verify the selected cells and unchanged neighbors with `old(this.data.array[0])` and other fixed indices.

For a list of ranges, use these contracts:

| Contract                                                                           | Meaning                                                                             |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `@requires writableRanges(this.updateRanges)`                                      | The field is a stable ordinary array that the method can append to                  |
| `@ensures appendedRange(this.updateRanges, start, count)`                          | The method appends one record with these numeric fields, prefix unchanged           |
| `@ensures appended(this.updateRanges, {start, count}, {start: next, count: size})` | The method appends these records in order, compared field by field with `Object.is` |
| `@ensures this.updateRanges.length === 0`                                          | The method clears the list                                                          |

An append also requires room, as in `@requires this.updateRanges.length < Uint32.MAX_VALUE`.

The [bounded queue](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/queue.js) uses `@invariant boundedSequence(this.items, this.capacity)`. Download it and run `vsc check --isolated queue.js`.

**Limits.**

- A method can change such an array only with `push`, `shift` and an assignment of a length that is at most the old one, or store a new array with `this.items = []`. It cannot read the elements.
- `appended`, `appendedRange` and `shifted` compare with the array at entry, so they work only in `@ensures`.
- Two fields can hold the same array unless a precondition such as `@requires this.a !== this.b` excludes it.
- The proof assumes that the method alone controls an ordinary dense array with standard `push` and `shift`. The caller must exclude holes, proxies, setters, subclass overrides and changes from outside. VerifyScript does not enforce this at run time.

## Check Three.js contracts

From the root of the [Three.js study branch](https://github.com/bhouston/three.js/tree/proofscript-math), run

```sh
cd verification
npm ci
npm run check
```

The command checks the tagged JavaScript files in Three.js `src`. The [verification report](https://github.com/bhouston/three.js/blob/proofscript-math/verification/threejs-formal-verification.md) records the counterexamples, fixes, proof assumptions and open issues.

To check a single file and follow its method calls, run

```sh
npm run vsc -- check --isolated ../src/math/Vector3.js
```

A passing declaration establishes only its stated contracts under the documented assumptions. For example, `Vector3.lengthSq` excludes NaN coordinates and guarantees a nonnegative result, and overflow to infinity is allowed. None of these contracts guarantees an error bound against real arithmetic.
