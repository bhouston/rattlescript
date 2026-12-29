---
title: 'Recipes for buffers, bit masks and Three.js'
sidebar_label: 'Buffers, masks and Three.js'
---

# Recipes for buffers, bit masks and Three.js

These recipes are for numeric and graphics code: typed array views, bit masks, named numeric limits, scans of an array, layout arithmetic, lists of update ranges, and the checks of the annotated Three.js fork.

This page belongs to the guide to [class methods](../classes.md), which starts with a first example.

## Verify fixed-size Float64Array operations

In isolated float64 mode, use `@requires disjointFloat64(this.input, this.output)` to assume two stable, non-overlapping standard Float64Array views. The first is the input. At every return, all its elements must have the values they had at the start, whatever name or object the method writes through. Without a declared result type, the method returns the second. Exclude concurrent writes, resizing, detachment and custom accessors. Specify both lengths with literal equalities such as `@requires this.input.length === 6` and `@requires this.output.length === 3`.

The checker tracks each cell symbolically. A loop such as `for (let i = 0; i !== stride; ++i)` needs no invariant if it runs at most 64 times and literal equalities give the values that decide this. It cannot use `break` or `continue`. If a loop with an invariant writes a view, the invariant must also state the elements of the input, for example with `Object.is(this.input[0], first)` and `const first = this.input[0]` before the loop. Every index must be an integer inside the view. Numeric snapshots can describe intermediate expressions. A call to a method, also an inherited one, expands its body and checks its preconditions. See [LinearInterpolant](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/interpolants/LinearInterpolant.js) for a complete contract.

A void method with one `@param {Float64Array} buffer` can write in place. Use a fixed length and offsets, then specify the destination and untouched cells with `old(buffer[i])` and literal indices. Iterations see earlier writes, including overlaps. The Three.js PropertyMixer contracts check all 15 cells for two three-component layouts.

Use `@requires float64View(this.array)` for one writable receiver view. If an untyped field can hold either an ordinary `Array` or a `Float64Array` and the class stores both, this precondition limits the proof to calls with a `Float64Array`. A caller must establish the same layout with an explicit precondition. Other typed arrays and conflicting declarations remain unsupported. Supply a fixed length, item size and index. A precondition such as `@requires this.normalized === false` can exclude a normalization branch. A postcondition such as `@ensures Object.is(this.array[0], old(this.array[0]))` checks that a write to a different vertex leaves the first component untouched.

## Check interleaved views and update ranges

A single view can use `@requires float64View(this.data.array)` with fixed stride, offset, index and length. The checker recognizes a getter that directly returns this view. Verify the selected cells and unchanged neighbors with `old(this.data.array[0])` and other fixed indices.

For range lists, `@requires writableRanges(this.updateRanges)` assumes a stable ordinary extensible array with writable length, configurable entries and standard push semantics. Exclude holes, proxies and indexed setters. The contract can also name a getter of `this` that only returns the field. Appending also requires `this.updateRanges.length < Uint32.MAX_VALUE`. The contract `@ensures appendedRange(this.updateRanges, start, count)` checks an in-place append of one record with exact numeric fields and an unchanged prefix. The method can also contain branches, calls and loops with an invariant. A clear operation can specify `@ensures this.updateRanges.length === 0`.

For several pushes, specify the entire suffix with `@ensures appended(this.updateRanges, {start, count}, {start: next, count: size})` and require `this.updateRanges.length + 2 <= Uint32.MAX_VALUE`. Each record is an object literal with numeric fields, and one `push` can take several. The checker compares each field with `Object.is`, in sequence order. Field enumeration order is outside the contract. A method can change such an array only with `push`, `shift` and an assignment to `length`, or store a new array with `this.items = []`. It cannot read the elements. `appended`, `appendedRange` and `shifted` compare with the array at entry, so they work only in `@ensures`. Two fields can hold the same array unless a precondition such as `@requires this.a !== this.b` excludes it.

The [bounded queue](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/queue.js) uses `@invariant boundedSequence(this.items, this.capacity)`. Download it and run `vsc check --isolated queue.js`. The constructor takes a `validCapacity` integer from zero through 4,294,967,295 and creates a fresh empty array. Each method assumes the invariant at entry and must preserve it on exit. An append needs room for the entire suffix. A shift needs a nonempty queue. A clear resets the same array in place. A class with such an invariant needs a constructor, and every member needs a contract. Check the whole class for diagnostics before relying on its invariant.

This model assumes ordinary writable receiver fields and exclusive control of an extensible dense array with writable length, writable and configurable indexed data properties, and standard `push` and `shift`. Exclude proxies, inherited setters, subclass overrides and outside mutation. The verifier models lengths and capacity as exact integers and payloads as binary64 values. It does not enforce ownership at runtime.

## Verify layer masks and camera constants

Methods can use the [32-bit operators](../numbers.md#32-bit-operators) and their compound assignments, also with locals and branches. A method with field permissions must write `this.mask = this.mask | bit` instead of `this.mask |= bit`. For example, `@ensures ((this.mask ^ old(this.mask)) & ~(1 << layer)) === 0` requires every other bit to stay unchanged. Signed results and unsigned results differ when bit 31 is set.

Isolated methods can reference named constants from relative JavaScript imports when the exported constant is a closed expression over numeric literals, `Math.PI`, parentheses and basic arithmetic. VerifyScript reads the declaration without executing the module.

## Name numeric limits in contracts

Use `@requires uintRange(n, Uint32.MAX_VALUE)` for an unsigned 32-bit input or `@ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE` for signed 16-bit bounds. VerifyScript reserves these names in native `.vts` contract clauses, JavaScript contract comments and contract packs. They need no imports and create no runtime globals. A file whose contracts use a limit cannot declare or import a value with one of these names, such as a class called `Int32`, and neither can a global declaration file. Literal bounds still work.

| Names                                                 | Meaning of `MIN_VALUE` and `MAX_VALUE`                              |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` | Inclusive integer endpoints as numbers                              |
| `Int64`, `Uint64`                                     | Exact endpoints as bigint literals, for bigint expressions only     |
| `Float16`, `Float32`, `Float64`                       | Smallest positive subnormal and largest finite number, respectively |

Use `-Float64.MAX_VALUE` for the most negative finite double. A limit expands to a literal and does not change the arithmetic mode or round a value to that format. The usual restrictions on literals still apply. For example, `@range` and `@elements` accept safe integer bounds, including `Number.MAX_SAFE_INTEGER`.

## Prove dense array reductions

Four contract functions describe an array of floating-point numbers:

| Function                | Value                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `noNaN(array)`          | True if no element is `NaN`                                                                |
| `someAtLeast(array, k)` | True if an element is greater than or equal to `k`                                         |
| `firstMinimum(array)`   | The smallest element, or `Infinity` for an empty array. The first of equal elements counts |
| `firstMaximum(array)`   | The largest element, or `-Infinity` for an empty array. The first of equal elements counts |

For example, `@ensures result === someAtLeast(array, Uint16.MAX_VALUE)` describes a threshold test. VerifyScript verifies it for a forward or a reverse scan that returns on a match. `@requires noNaN(array)` with `@ensures Object.is(result, firstMinimum(array))` describes a forward scan that keeps the smaller element. Because the first of equal elements counts, `Object.is` also fixes the sign of a zero result. Write `result === firstMinimum(array)` if the sign does not matter.

A scan for an extremum must visit the elements from first to last, and its accumulator must start with the first element at index 1 or with the value for an empty array at index 0. The argument must be the name of an array parameter or local whose elements are `number` in float64 mode, or `float64` or `float32`. Other preconditions, parameters and locals can be used as in any function. In TypeScript code, import these functions from `@verifyscript/core`. Array elements must be ordinary data properties, with no holes.

## Check bounded integer layout calculations

`@requires uintRange(n, Uint32.MAX_VALUE)` means that `n` is an integer in the inclusive range from zero to 4,294,967,295. The limit is a safe integer literal or a [named limit](#name-numeric-limits-in-contracts). A contract such as `@ensures result % 16 === 0`, together with `@ensures result >= n` and `@ensures result < n + 16`, proves minimal alignment.

As a whole precondition on a parameter of a function, `uintRange` also selects exact integer arithmetic. The parameter is a safe integer, and a result or an annotated local of type `number` must be one too. VerifyScript proves that no operation on such integers leaves the safe range, in the body and in the contract. Declare `@returns {float64}` for a result that can be a fraction. A parameter without a range keeps its declared type.

Such a function can use everything else that a checked function can: other preconditions, locals, branches, loops, numeric constants of the module and imported numeric constants. A call checks the range of each argument and uses the body of the called function together with its guarantees. In isolated mode the called function must be in the same file and have a contract of its own.

Anywhere else in a contract, such as in a class invariant, on a field or on `result`, `uintRange` is an ordinary condition. In TypeScript code, import it from `@verifyscript/core`.

## Check Three.js contracts

The [verification report](https://github.com/bhouston/verifyscript/blob/main/packages/three/threejs-formal-verification.md) records the counterexamples, fixes, proof assumptions and open issues.

The submodule pins the [annotated Three.js fork](https://github.com/bhouston/three.js/tree/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7). From a checkout with dependencies installed, run

```sh
git submodule update --init --depth 1 submodules/three.js
pnpm check:three
```

To check a single file and follow its method calls, run

```sh
pnpm vsc check --isolated submodules/three.js/src/math/Vector3.js
```

The command discovers tagged JavaScript files throughout Three.js `src`, reports math and non-math counts separately, and compares verified names with the declarations carrying postconditions. The denominator counts top-level function declarations and methods of top-level classes, including static methods. It excludes constructors and nested functions. Getter and setter coverage is reported separately. A passing declaration establishes only its stated contracts under the documented assumptions.

For example, `Vector3.lengthSq` excludes NaN coordinates, checks the binary64 sum of squares and guarantees a nonnegative result. Overflow to infinity is allowed. `Vector3.crossVectors` specifies each component using the original inputs, even when an input is the destination. The interpolation checks distinguish endpoint behavior from the rounded calculation between endpoints. None of these guarantees a general error bound against real arithmetic.

For a declaration-level comparison, open `coverage/three/changes.md` after `pnpm check:three`. CI also publishes the `three-coverage` artifact. Its `results.json` records the fork revision, counts by file and directory, and the status of each inventoried declaration. The inventory includes constructors and static members as exclusions. For the eligible coverage percentage, divide verified declarations by all entries except exclusions.

Start with a missing contract. State a property that callers need, then verify the original method and deliberately break the implementation in a test copy. Check that the mutation fails for the expected reason. Count gains against the previous baseline before updating it. A wrapper proof, an adapted fixture and a runtime example each provide useful evidence without adding a directly verified declaration.
