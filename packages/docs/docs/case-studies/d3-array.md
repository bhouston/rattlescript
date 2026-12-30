---
title: Verifying D3 Array with VerifyScript
sidebar_label: D3 Array
---

# Verifying D3 Array with VerifyScript

[D3 Array](https://github.com/d3/d3-array) provides the comparison and statistics functions exported by D3. We verified **23 of 151 functions and methods**.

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

For numeric inputs, [ascending](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/ascending.js) and [descending](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/descending.js) return the corresponding order and give `NaN` exactly when an operand is `NaN`. The contract for ascending order includes the following clauses.

```js
/**
 * @ensures (result === -1) === (a < b)
 * @ensures (result === 1) === (a > b)
 * @ensures (result === 0) === (a === b)
 * @ensures Number.isNaN(result) === (Number.isNaN(a) || Number.isNaN(b))
 */
```

The [number converter](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/number.js) maps `null` to `NaN` and preserves numbers, including signed zero. The [identity function](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/identity.js) preserves its input under `Object.is`. These checks leave the generator that filters missing values and the comparator passed to quickselect outside the proof.

## Aggregations and callbacks

The [count loop](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/count.js) returns an integer between zero and the input length. The minimum and maximum helpers never return `NaN`, and their index helpers return either −1 or a valid index. Other proofs cover empty inputs to sum, mean and variance, the length of an extent or pair, pair contents, singleton groups, and the treatment of `NaN` by `ascendingDefined`.

For [every](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/every.js) and [some](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/src/some.js), the loop agrees with the corresponding array method for a pure, deterministic predicate. The check passes the element, index and original array to the predicate. The filtered array cannot exceed the input length. These proofs assume dense number arrays with standard iterators.

## Coverage and limits

We inventoried 139 functions in the original source, including 42 nested functions and callbacks. The study branch separates nine aggregation loops from their optional accessor paths and three predicate loops from their runtime type checks. This adds 12 helpers to the denominator. Each helper counts once. The exported wrappers and optional accessor paths remain unchecked. The branch also spells out boolean-to-number conversion in the sort comparator.

The verifier can mistake a write to a local accumulator named after its function for a reassignment of the function itself ([#1486](https://github.com/bhouston/verifyscript/issues/1486)). It also rejects a runtime `typeof` guard on a pure callback ([#1487](https://github.com/bhouston/verifyscript/issues/1487)). A callback parameter that can also be `undefined` cannot carry the required `@pure` contract here. A trial on `permute` stopped at `Array.from(keys, key => source[key])` ([#1510](https://github.com/bhouston/verifyscript/issues/1510)). A dense-array control using `keys.map` verified, but that substitution would exclude general iterables. The swap helper in quickselect also needs a way to refer to the input array's original elements after mutation.

The [comparison script](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/verifyscript-equivalence.mjs) checked 32,425 results against the unmodified source, using arrays, typed arrays, sets, accessor callbacks, missing values and numeric edge cases.

## Run it yourself

From the [study branch](https://github.com/bhouston/d3-array/tree/verifyscript-contracts), run the verifier and the separate [median reproduction](https://github.com/bhouston/d3-array/blob/verifyscript-contracts/verifyscript-repro.mjs).

```sh
vsc check --isolated --mixed -p verifyscript.tsconfig.json
node verifyscript-repro.mjs
```
