---
title: Formal Verification of Simple Statistics
sidebar_label: Simple Statistics
---

# Formal Verification of Simple Statistics

[Simple Statistics](https://github.com/simple-statistics/simple-statistics) provides descriptive statistics, regression, clustering and probability distributions in plain JavaScript. We verified contracts on **75 of 173 functions and methods** and found that repeated values break class breaks and density estimates, and that rounding changes the result of a permutation test.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 75 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                75 |                 6 |              0 |    63 |         6 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/simple-statistics.git
cd simple-statistics
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 75 contract proofs.

## Example contract

[`quantileSorted`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/quantile_sorted.js) accepts only a valid probability and at least one value. It returns the ends of the sample for 0 and 1, and the value itself for a constant sample, also after interpolation.

```js
/**
 * @requires x.length <= 1000000 && !Number.isNaN(p) && x.every((v) => Number.isFinite(v))
 * @ensures valid: x.length > 0 && 0 <= p && p <= 1
 * @ensures first: implies(p === 0, result === x[0])
 * @ensures last: implies(p === 1, result === x[x.length - 1])
 * @ensures constant: implies(x.every((v) => v === x[0]), result === x[0])
 */
```

## Bugs found

| Bug                                                                                                                                                          | Affected                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| **Repeated values break the class breaks.** `jenks([1, 2, 2], 3)` starts with `undefined`, and `jenks([1, 1, 1, 1], 4)` throws a `TypeError`.                | `jenks`                    |
| **A permutation test misses ties between decimals.** `permutationTest([0.2, 0.3], [0.1])` gives a p-value of about 0.33. The same data times ten gives 0.67. | `permutationTest`          |
| **The density is `NaN` when the middle half of the sample has one value.** `kernelDensityEstimation([1, 2, 2, 2, 2, 3])` returns `NaN` at every position.    | `kernelDensityEstimation`  |
| **Weights that leave one point give no line.** `weightedLinearRegression([[1, 2], [3, 4]], [1, 0])` returns `NaN` for the slope and the intercept.           | `weightedLinearRegression` |
| **A weighted quantile can be a value with weight zero.** `weightedQuantile([3, 2, 1, 4], [0.1, 0.2, 0.3, 0], 1)` returns 4.                                  | `weightedQuantile`         |
| **The quantiles of the normal distribution are out of order at the ends.** `probit(1)` returns 3.72 and `probit(0.99998)` returns 4.11.                      | `probit`                   |
| **Two features can share one key.** An item such as `{ a: "b_c", a_b: "c" }` loses one of its two features in the score. This needs unusual names.           | `BayesianClassifier.score` |
| **The gamma functions lose tiny arguments.** `gammaln(1e-17)` returns `Infinity`, and `gamma(-1e-17)` has the wrong sign. This needs extreme arguments.      | `gammaln`, `gamma`         |

### Class breaks start with `undefined` when values repeat

**The contract.** [`jenksBreaks`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/jenks_breaks.js) reads the first value of each class at the position `limit - 1`. That position has to be zero or more. The type of `jenks` promises an array of numbers, or `null` if there are more classes than values.

**The error.** The contract holds only if every limit is at least 1. VerifyScript shows the limit 0, which gives the position −1. Limits start at 0, and [`jenksMatrices`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/jenks_matrices.js) leaves some of them there when values repeat and there are almost as many classes as values.

```js
jenks([1, 2, 2], 3); // [undefined, 1, 2, 2]
jenks([3, 3, 3, 3, 9], 4); // [undefined, 3, 3, 9, 9]
jenks([1, 1, 1, 1], 4); // TypeError
```

**The correct behavior.** The breaks are numbers from the data, such as `[1, 2, 2, 2]` for the first call.

### A permutation test misses ties between decimals

**The contract.** The documentation defines the p-value as the probability of a difference “as or more extreme than what we did”. For the samples `[0.2, 0.3]` and `[0.1]`, the difference of the means is 0.15. The split into `[0.1, 0.2]` and `[0.3]` gives −0.15, so both are equally extreme.

**The error.** VerifyScript refutes that the two differences have the same size. One mean is rounded up and the other is not, so [`permutationTest`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/permutation_test.js) does not count that split.

```js
permutationTest([2, 3], [1]); // about 0.67
permutationTest([0.2, 0.3], [0.1]); // about 0.33
```

**The correct behavior.** Both calls return about 0.67. Two of the three possible splits are as extreme as the observed one.

### The density is `NaN` when the middle half of the sample is equal

**The contract.** [`kernelDensityEstimation`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/kernel_density_estimation.js) returns a probability density function. Its default bandwidth is proportional to the smaller of the standard deviation and the scaled interquartile range. That spread has to be positive if the standard deviation is.

**The error.** VerifyScript gives a standard deviation of 1 and an interquartile range of 0 as a counterexample. The bandwidth is then zero, and the density divides zero by zero.

```js
const density = kernelDensityEstimation([1, 2, 2, 2, 2, 3]);
density(2); // NaN
density(5); // NaN
```

**The correct behavior.** The density is a number. The default bandwidth of R, `bw.nrd0`, uses the standard deviation if the interquartile range is zero.

### Weights that leave one point give no line

**The contract.** The documentation of [`weightedLinearRegression`](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/weighted_linear_regression.js) says that “a weight of zero drops its observation from the fit”. For one point, the function and its sibling `linearRegression` return a flat line through it.

**The error.** The sum of squares that the slope divides by must not be zero. VerifyScript refutes this for the weights 1 and 0. The case of a single point only looks at the number of points, not at their weights.

```js
linearRegression([[1, 2]]); // { m: 0, b: 2 }
weightedLinearRegression(
  [
    [1, 2],
    [3, 4],
  ],
  [1, 0],
); // { m: NaN, b: NaN }
```

**The correct behavior.** Both calls return `{ m: 0, b: 2 }`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                                                                       | Affected                                                                                    | Why we are not sure                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The one-sample t statistic uses the population standard deviation.** `tTest([1, 3], 0)` returns 2.83. The [definition that the documentation links to](https://en.wikipedia.org/wiki/Student%27s_t-test#One-sample_t-test) and `tTestTwoSample` use the sample standard deviation, which gives 2. | `tTest`                                                                                     | A test and the example in the documentation expect the present value. An [open pull request](https://github.com/simple-statistics/simple-statistics/pull/848) proposes the change. |
| **A single value gives a single break.** `equalIntervalBreaks([1], 4)` returns `[1]`. The documentation says that the result is always one longer than the number of classes.                                                                                                                       | `equalIntervalBreaks`                                                                       | A test expects this result.                                                                                                                                                        |
| **A perfect fit to constant data has no R².** `rSquared([[0, 1], [1, 1]], () => 1)` returns `NaN`. The documentation gives 1 for a perfect fit, and one point gives 1.                                                                                                                              | `rSquared`                                                                                  | The formula divides zero by zero for constant data, and statistics packages disagree on the result.                                                                                |
| **The median of equal infinities is `NaN`.** `median([Infinity, Infinity])` subtracts one infinity from the other.                                                                                                                                                                                  | `quantileSorted`, `quantile`, `median`, `medianSorted`                                      | The documentation does not mention infinite values.                                                                                                                                |
| **Infinity is not approximately equal to itself.** `approxEqual(Infinity, Infinity)` returns `false`.                                                                                                                                                                                               | `approxEqual`                                                                               | The documented formula of the relative error gives `NaN` for this input.                                                                                                           |
| **A large product hides a zero.** `geometricMean([1e200, 1e200, 0])` returns `NaN` in place of 0.                                                                                                                                                                                                   | `geometricMean`                                                                             | The product overflows first, and the documentation offers `logAverage` for large products.                                                                                         |
| **Equal decimals count as different values.** `sampleSkewness([0.1, 0.1, 0.1])` returns −2.449, and three points above each other at 0.1 get a line with slope 10.67. The same calls with ones return `NaN`.                                                                                        | `sampleSkewness`, `sampleKurtosis`, `linearRegression`, `weightedLinearRegression`, `tTest` | The difference comes from ordinary rounding in the mean, and the documentation does not say what equal values give.                                                                |

## Why coverage stops here

Most of the remaining functions call another file with an array. The declaration files stand beside the source files, so VerifyScript cannot tell which one an import means, and `--isolated` cannot pass an array to an imported function. Support for this layout would extend coverage the most. Support for arrays of arrays comes next, because points, clusters and combinations use them.

The table lists all 98 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                          | Functions | Example                   | Issue                                                                                                                        |
| ----------------------------------------------------------------------------------- | --------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Arrays of arrays as parameters, results or locals                                   | 32        | `linearRegression`        | [#1716](https://github.com/bhouston/verifyscript/issues/1716)                                                                |
| Array arguments to an imported function, with a `.d.ts` file beside each `.js` file | 29        | `variance`                | [#1671](https://github.com/bhouston/verifyscript/issues/1671), [#1672](https://github.com/bhouston/verifyscript/issues/1672) |
| Constants that are imported or computed when the module loads                       | 8         | `gammaln`                 | [#1673](https://github.com/bhouston/verifyscript/issues/1673), [#1674](https://github.com/bhouston/verifyscript/issues/1674) |
| Writing to an array parameter                                                       | 7         | `quickselect`             | [#1687](https://github.com/bhouston/verifyscript/issues/1687)                                                                |
| Sorting, and adding fields to objects in an array                                   | 5         | `numericSort`             | [#1681](https://github.com/bhouston/verifyscript/issues/1681)                                                                |
| Long formulas with `Math.exp`, `Math.log` or `Math.pow`                             | 5         | `errorFunction`           | [#1685](https://github.com/bhouston/verifyscript/issues/1685)                                                                |
| Fields that hold an array, objects as dictionaries and sparse arrays                | 5         | `PerceptronModel.predict` | [#1670](https://github.com/bhouston/verifyscript/issues/1670)                                                                |
| Functions that return a function or test the type of one                            | 5         | `linearRegressionLine`    | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Random sources and iterables as parameters                                          | 2         | `reservoirSample`         | [#1686](https://github.com/bhouston/verifyscript/issues/1686)                                                                |

Floating-point division also limits what the contracts say. The solver often cannot decide that a quotient is at most 1 or that a product stays below its first factor ([#1643](https://github.com/bhouston/verifyscript/issues/1643)).

Other limitations made us rewrite code or drop a claim:

- Proofs that work for two numbers are undecided for array elements ([#1668](https://github.com/bhouston/verifyscript/issues/1668)) and in a loop ([#1669](https://github.com/bhouston/verifyscript/issues/1669)).
- Isolated functions cannot import a helper that has a named clause ([#1679](https://github.com/bhouston/verifyscript/issues/1679)), or use one beside a callback parameter ([#1675](https://github.com/bhouston/verifyscript/issues/1675)).
- A `for` loop needs its own variable ([#1680](https://github.com/bhouston/verifyscript/issues/1680)), and a loop that builds rows must come first in its function ([#1683](https://github.com/bhouston/verifyscript/issues/1683)).
- Correct code is reported as wrong, with an impossible model, for the number of rows ([#1684](https://github.com/bhouston/verifyscript/issues/1684)) and for a power of 1 ([#1646](https://github.com/bhouston/verifyscript/issues/1646)).

## Scope

We tried every function in `src`. The contracts cover the extremes of a sample, both binary searches behind the quantile rank, quantiles of sorted data, distances and root mean squares, the validation of weights, modes, class breaks, scalar formulas and the comparators.

Many verified functions are calculations that the branch moves out of a larger function, such as the [squared deviations](https://github.com/bhouston/simple-statistics/blob/verifyscript-contracts/src/sum_nth_power_deviations.js) behind the variance. The public functions call them. The 382 tests of the project pass before and after these changes.

Most contracts state part of the behavior, such as a range, a sign or a fixed point, and not the full formula. They assume finite numbers where the formula needs them, and samples of at most 1,000,000 values. The contracts of `logAverage` cover samples whose values all lie on one side of 1. A contract for a bug often looks at the calculation with two or three values, because VerifyScript cannot decide it for samples of any length. We called the original function with an input for each one.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 75 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
