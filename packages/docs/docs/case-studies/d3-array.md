---
title: Formal Verification of D3 Array
sidebar_label: D3 Array
---

# Formal Verification of D3 Array

[D3 Array](https://github.com/d3/d3-array) provides the comparison and statistics functions exported by D3. We verified **27 of 151 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 27 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                27 |                 9 |              4 |     8 |         6 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/d3-array.git
cd d3-array
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 27 contract proofs.

## Example contract

For numeric inputs, [ascending](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/ascending.js) and [descending](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/descending.js) return the corresponding order and give `NaN` exactly when an operand is `NaN`. The contract for ascending order includes the following clauses.

```js
/**
 * @ensures (result === -1) === (a < b)
 * @ensures (result === 1) === (a > b)
 * @ensures (result === 0) === (a === b)
 * @ensures Number.isNaN(result) === (Number.isNaN(a) || Number.isNaN(b))
 */
```

## Bugs found

| Bug                                                                                                            | Affected                       |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Missing values are counted in the rank.** The index can point to a value that is not the median or quantile. | `medianIndex`, `quantileIndex` |

### Missing values change the median index

We compared two [quantile functions](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/quantile.js) in Node. With three distinct observations, the median must be the middle observation.

```js
import quantile, { quantileIndex } from './src/quantile.js';

const values = [1, 2, 3, null, null];
quantile(values, 0.5); // 2
const index = quantileIndex(values, 0.5); // 2
values[index]; // 3
```

`quantile` filters missing values before computing the rank. `quantileIndex` computes the rank from all five positions. It selects rank 2 instead of rank 1. This runtime check exercises the selection algorithm outside the proofs below.

## What the contracts establish

The [number converter](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/number.js) maps `null` to `NaN` and preserves numbers, including signed zero. The [identity function](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/identity.js) preserves its input under `Object.is`. These checks leave the generator that filters missing values and the comparator passed to quickselect outside the proof.

## Aggregations and callbacks

The [count loop](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/count.js) returns an integer between zero and the input length. The minimum and maximum helpers never return `NaN`, and their index helpers return either −1 or a valid index. Other proofs cover empty inputs to sum, mean and variance, the length of an extent or pair, pair contents, singleton groups, and the treatment of `NaN` by `ascendingDefined`.

For [every](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/every.js) and [some](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/some.js), the loop agrees with the corresponding array method for a pure, deterministic predicate. The check passes the element, index and original array to the predicate. The filtered array cannot exceed the input length. These proofs assume dense number arrays with standard iterators.

The [swap helper](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/quickselect.js) of quickselect exchanges two elements at valid indices. [`permute`](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/permute.js) returns the elements at the given indices, in this order, for number arrays and indices inside the array. For numbers and dates, the [helper that `superset` compares with](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/superset.js) preserves a number and gives the time of a date. [`Adder.add`](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/fsum.js) keeps at least one partial sum and adds at most one, if fewer than 32 are stored.

## Why coverage stops here

Many functions of D3 Array take an optional accessor or comparator, and others return a function or take any number of key functions. Support for optional function parameters and for closures would extend coverage the most.

The table lists all 124 functions that are not verified. Some have more than one blocker, and the table counts them once. For functions that accept any iterable, it names the blocker that is left with an array.

| Limitation                                                                                   | Functions | Example         | Issue                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------- | --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                             | 42        | `regroup`       | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| An accessor or a comparator that callers can leave out, or whose `length` the function reads | 28        | `mean`          | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2695](https://github.com/bhouston/verifyscript/issues/2695), [#2755](https://github.com/bhouston/verifyscript/issues/2755) |
| Rest parameters that hold arrays or key functions, and lists of functions                    | 14        | `rollup`        | [#2696](https://github.com/bhouston/verifyscript/issues/2696), [#2818](https://github.com/bhouston/verifyscript/issues/2818)                                                                |
| A function as a result, or as a parameter that changes an array                              | 13        | `bisector`      | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| The comma operator and `arguments`                                                           | 5         | `ticks`         | On purpose: [comma operator](../supported/older-javascript.md#labels-and-the-comma-operator), [`arguments`](../supported/older-javascript.md#arguments)                                     |
| `Symbol.iterator`, in a test whether a value is iterable or to read the values one by one    | 5         | `reverse`       | [#2819](https://github.com/bhouston/verifyscript/issues/2819)                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                        | 4         | `subset`        | Follows from the other rows                                                                                                                                                                 |
| Generators, and a function that reads one                                                    | 3         | `numbers`       | [#2282](https://github.com/bhouston/verifyscript/issues/2282)                                                                                                                               |
| A function parameter that receives the array and is passed on to another function            | 3         | `every`         | [#2820](https://github.com/bhouston/verifyscript/issues/2820)                                                                                                                               |
| `instanceof` and `new` with a class that extends `Set`                                       | 1         | `set`           | [#2495](https://github.com/bhouston/verifyscript/issues/2495), [#2594](https://github.com/bhouston/verifyscript/issues/2594)                                                                |
| The ranges of `Math.log10` and of a power of ten                                             | 1         | `tickSpec`      | [#2676](https://github.com/bhouston/verifyscript/issues/2676), [#2821](https://github.com/bhouston/verifyscript/issues/2821)                                                                |
| A comparison that is subtracted from a number                                                | 1         | `nice`          | [#2822](https://github.com/bhouston/verifyscript/issues/2822)                                                                                                                               |
| The `in` operator on an array                                                                | 1         | `arrayify`      | [#2645](https://github.com/bhouston/verifyscript/issues/2645)                                                                                                                               |
| `flatMap` on an array of arrays                                                              | 1         | `flatten`       | [#2636](https://github.com/bhouston/verifyscript/issues/2636)                                                                                                                               |
| A variable that gets its first value inside a loop                                           | 1         | `Adder.valueOf` | On purpose: TypeScript reports that the variable [can be undefined](../tsconfig.md)                                                                                                         |
| A `var` with the name of its function, and rows made with `new Array(n)` inside a loop       | 1         | `transpose`     | [#2823](https://github.com/bhouston/verifyscript/issues/2823). Arrays with holes are refused [on purpose](../supported/older-javascript.md#arrays-with-holes).                              |

## Scope

The original source has 139 functions, including 42 nested functions and callbacks. The study branch separates nine aggregation loops from their optional accessor paths and three predicate loops from their runtime type checks. This adds 12 helpers to the total. Each helper counts once. The exported wrappers and the optional accessor paths remain unchecked. The branch also spells out boolean-to-number conversion in the sort comparator.

The [comparison script](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/verifyscript-equivalence.mjs) checked 32,425 results against the unmodified source, using arrays, typed arrays, sets, accessor callbacks, missing values and numeric edge cases.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 12 of the 27 contracts allow only one result for each permitted input, and 3 of these repeat the body of the function. Another 8 allow more than one result for some input. The review gives no answer for the other 7.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 27 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
