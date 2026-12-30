---
title: 'Recipes for buffers, bit masks and Three.js'
sidebar_label: 'Buffers, masks and Three.js'
---

# Recipes for buffers, bit masks and Three.js

These recipes are for numeric and graphics code: named numeric limits, layout arithmetic, scans of an array, bit masks, typed array views, lists of update ranges, and the checks of the annotated Three.js fork.

## Name numeric limits in contracts

Use `@requires uintRange(n, Uint32.MAX_VALUE)` for an unsigned 32-bit input or `@ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE` for signed 16-bit bounds. These names work in `.vts` contract clauses, JavaScript contract comments and contract packs. They need no imports and create no runtime globals.

| Names                                                 | Meaning of `MIN_VALUE` and `MAX_VALUE`                              |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` | Inclusive integer endpoints as numbers                              |
| `Int64`, `Uint64`                                     | Exact endpoints as bigint literals, for bigint expressions only     |
| `Float16`, `Float32`, `Float64`                       | Smallest positive subnormal and largest finite number, respectively |

Use `-Float64.MAX_VALUE` for the most negative finite double.

**Limits.**

- A limit expands to a literal. It does not change the arithmetic mode or round a value to that format.
- A file whose contracts use a limit cannot declare or import a value with one of these names, such as a class called `Int32`, and neither can a global declaration file.
- The usual restrictions on literals apply. For example, `@range` and `@elements` accept safe integer bounds, including `Number.MAX_SAFE_INTEGER`.

## Check bounded integer layout calculations

`@requires uintRange(n, Uint32.MAX_VALUE)` means that `n` is an integer in the inclusive range from zero to 4,294,967,295. The limit is a safe integer literal or a [named limit](#name-numeric-limits-in-contracts). A contract such as `@ensures result % 16 === 0`, together with `@ensures result >= n` and `@ensures result < n + 16`, proves minimal alignment.

As a whole precondition on a parameter of a function, `uintRange` also selects exact integer arithmetic. The parameter is a safe integer, and a result or an annotated local of type `number` must be one too. VerifyScript proves that no operation on such integers leaves the safe range, in the body and in the contract.

**Limits.**

- Declare `@returns {float64}` for a result that can be a fraction. A parameter without a range keeps its declared type.
- A call checks the range of each argument and uses the body of the called function together with its guarantees. In isolated mode the called function must be in the same file and have a contract of its own.
- Anywhere else in a contract, such as in a class invariant, on a field or on `result`, `uintRange` is an ordinary condition.
- In TypeScript code, import `uintRange` from `@verifyscript/core`.

## Prove dense array reductions

Four contract functions describe an array of floating-point numbers:

| Function                | Value                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `noNaN(array)`          | True if no element is `NaN`                                                                |
| `someAtLeast(array, k)` | True if an element is greater than or equal to `k`                                         |
| `firstMinimum(array)`   | The smallest element, or `Infinity` for an empty array. The first of equal elements counts |
| `firstMaximum(array)`   | The largest element, or `-Infinity` for an empty array. The first of equal elements counts |

For example, `@ensures result === someAtLeast(array, Uint16.MAX_VALUE)` describes a threshold test, for a forward or a reverse scan that returns on a match. `@requires noNaN(array)` with `@ensures Object.is(result, firstMinimum(array))` describes a forward scan that keeps the smaller element. Because the first of equal elements counts, `Object.is` also fixes the sign of a zero result. Write `result === firstMinimum(array)` if the sign does not matter.

**Limits.**

- A scan for an extremum must visit the elements from first to last. Its accumulator must start with the first element at index 1, or with the value for an empty array at index 0.
- The argument must be the name of an array parameter or local whose elements are `number` in float64 mode, or `float64` or `float32`.
- Array elements must be ordinary data properties, with no holes.
- In TypeScript code, import these functions from `@verifyscript/core`.

## Verify layer masks and camera constants

Methods can use the [32-bit operators](../numbers.md#32-bit-operators) and their compound assignments, also with locals and branches. For example, `@ensures ((this.mask ^ old(this.mask)) & ~(1 << layer)) === 0` requires every other bit to stay unchanged.

Isolated methods can reference named constants from relative JavaScript imports. VerifyScript reads the declaration without executing the module.

**Limits.**

- A method with field permissions must write `this.mask = this.mask | bit` instead of `this.mask |= bit`.
- Signed results and unsigned results differ when bit 31 is set.
- An imported constant must be a string or boolean literal, or a closed expression over numeric literals, constants of `Math` such as `Math.PI`, parentheses and basic arithmetic.

## Verify fixed-size Float64Array operations

In isolated float64 mode, use `@requires disjointFloat64(this.input, this.output)` to assume two stable, non-overlapping standard `Float64Array` views. The first is the input: at every return, all its elements must have the values they had at the start, whatever name or object the method writes through. Without a declared result type, the method returns the second. Specify both lengths with literal equalities such as `@requires this.input.length === 6` and `@requires this.output.length === 3`. See [LinearInterpolant](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/interpolants/LinearInterpolant.js) for a complete contract.

The checker tracks each cell. Numeric snapshots can describe intermediate expressions, and a call to a method, also an inherited one, expands its body and checks its preconditions.

Two more forms cover a single view:

- **Write in place.** A void method with one `@param {Float64Array} buffer` can write in place. Use a fixed length and offsets, then specify the destination and untouched cells with `old(buffer[i])` and literal indices. Iterations see earlier writes, including overlaps. The Three.js PropertyMixer contracts check all 15 cells for two three-component layouts.
- **One receiver view.** Use `@requires float64View(this.array)` for one writable receiver view, with a fixed length, item size and index. A postcondition such as `@ensures Object.is(this.array[0], old(this.array[0]))` checks that a write to a different vertex leaves the first component untouched. A precondition such as `@requires this.normalized === false` can exclude a normalization branch.

**Limits.**

- The caller must exclude concurrent writes, resizing, detachment and custom accessors.
- Every index must be an integer inside the view.
- A loop such as `for (let i = 0; i !== stride; ++i)` needs no invariant if it runs at most 64 times and literal equalities give the values that decide this. It cannot use `break` or `continue`.
- If a loop with an invariant writes a view, the invariant must also state the elements of the input, for example with `Object.is(this.input[0], first)` and `const first = this.input[0]` before the loop.
- If an untyped field can hold either an ordinary `Array` or a `Float64Array` and the class stores both, `float64View` limits the proof to calls with a `Float64Array`. A caller must establish the same layout with an explicit precondition.
- These contract functions accept no other typed arrays, and conflicting declarations are unsupported. Without them, a method can [use the elements of any typed array in a field](fields.md#use-a-typed-array-in-a-field).

## Check interleaved views and update ranges

A single view can use `@requires float64View(this.data.array)` with fixed stride, offset, index and length. The checker recognizes a getter that directly returns this view. Verify the selected cells and unchanged neighbors with `old(this.data.array[0])` and other fixed indices.

For a list of ranges, use these contracts:

| Contract                                                                           | Meaning                                                                             |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `@requires writableRanges(this.updateRanges)`                                      | The field is a stable ordinary array that the method can append to                  |
| `@ensures appendedRange(this.updateRanges, start, count)`                          | The method appends one record with these numeric fields, prefix unchanged           |
| `@ensures appended(this.updateRanges, {start, count}, {start: next, count: size})` | The method appends these records in order, compared field by field with `Object.is` |
| `@ensures this.updateRanges.length === 0`                                          | The method clears the list                                                          |

An append also requires room, as in `@requires this.updateRanges.length < Uint32.MAX_VALUE` for one record or `this.updateRanges.length + 2 <= Uint32.MAX_VALUE` for two. The method can also contain branches, calls and loops with an invariant, and one `push` can take several records.

The [bounded queue](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/queue.js) uses `@invariant boundedSequence(this.items, this.capacity)`. Download it and run `vsc check --isolated queue.js`. Each method assumes the invariant at entry and must preserve it on exit: an append needs room for the entire suffix, a shift needs a nonempty queue, and a clear resets the same array in place.

**Limits.**

- A method can change such an array only with `push`, `shift` and an assignment of a length that is at most the old one, or store a new array with `this.items = []`. It cannot read the elements.
- Each record is an object literal with numeric fields. The order in which its fields are enumerated is outside the contract.
- `appended`, `appendedRange` and `shifted` compare with the array at entry, so they work only in `@ensures`.
- The contract can also name a getter of `this` that only returns the field.
- Two fields can hold the same array unless a precondition such as `@requires this.a !== this.b` excludes it.
- A class with a `boundedSequence` invariant needs a constructor, and every member needs a contract. The constructor takes a `validCapacity` integer from zero through 4,294,967,295 and creates a new empty array.
- The model assumes ordinary writable receiver fields and exclusive control of an extensible dense array with writable length, writable and configurable indexed data properties, and standard `push` and `shift`. The caller must exclude holes, proxies, inherited or indexed setters, subclass overrides and outside mutation. VerifyScript does not enforce ownership at runtime.
- Lengths and capacity are exact integers, and payloads are binary64 values.

## Check Three.js contracts

From the root of the [Three.js study branch](https://github.com/bhouston/three.js/tree/proofscript-math), run

```sh
cd verification
npm ci
npm run check
```

The command discovers tagged JavaScript files throughout Three.js `src`, reports math and non-math counts separately, and compares verified names with the declarations that carry postconditions. The [verification report](https://github.com/bhouston/three.js/blob/proofscript-math/verification/threejs-formal-verification.md) records the counterexamples, fixes, proof assumptions and open issues.

To check a single file and follow its method calls, run

```sh
npm run vsc -- check --isolated ../src/math/Vector3.js
```

A passing declaration establishes only its stated contracts under the documented assumptions. For example, `Vector3.lengthSq` excludes NaN coordinates, checks the binary64 sum of squares and guarantees a nonnegative result, and overflow to infinity is allowed. `Vector3.crossVectors` specifies each component using the original inputs, even when an input is the destination. None of these guarantees a general error bound against real arithmetic.

For a comparison by declaration, open `coverage/three/changes.md` after `npm run check`. The fork’s study workflow also publishes the `three-coverage` artifact. Its `results.json` records the fork revision, counts by file and directory, and the status of each inventoried declaration.

**Limits.**

- The denominator counts top-level function declarations and methods of top-level classes, including static methods. It excludes constructors and nested functions, which the inventory lists as exclusions.
- Getter and setter coverage is reported separately.
- For the eligible coverage percentage, divide verified declarations by all entries except exclusions.
