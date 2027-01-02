---
title: Formal Verification of D3 Array
sidebar_label: D3 Array
---

# Formal Verification of D3 Array

[D3 Array](https://github.com/d3/d3-array) provides the comparison and statistics functions exported by D3. We used VerifyScript to formally check contracts on **27 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/d3-array.git
cd d3-array
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

For numeric inputs, [ascending](https://github.com/bhouston/d3-array/blob/verifyscript-case-study/src/ascending.js) and [descending](https://github.com/bhouston/d3-array/blob/verifyscript-case-study/src/descending.js) return the corresponding order and give `NaN` exactly when an operand is `NaN`. The contract for ascending order includes the following clauses.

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

We compared two [quantile functions](https://github.com/bhouston/d3-array/blob/verifyscript-case-study/src/quantile.js) in Node. With three distinct observations, the median must be the middle observation.

```js
import quantile, { quantileIndex } from './src/quantile.js';

const values = [1, 2, 3, null, null];
quantile(values, 0.5); // 2
const index = quantileIndex(values, 0.5); // 2
values[index]; // 3
```

`quantile` filters missing values before computing the rank. `quantileIndex` computes the rank from all five positions. It selects rank 2 instead of rank 1. This runtime check exercises the selection algorithm outside the proofs below.

## Why coverage stops here

The behavior of grouping and search depends on caller-supplied functions. For example, `regroup` uses a key function and `bisector` creates functions that retain an accessor or comparator ([#491](https://github.com/bhouston/verifyscript/issues/491)). The proofs of individual calculations do not establish the behavior of arbitrary callbacks.
