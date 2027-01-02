---
title: Formal Verification of humanize-units
sidebar_label: humanize-units
---

# Formal Verification of humanize-units

[humanize-units](https://github.com/bhouston/humanize-units) formats numbers with a unit chosen from a table of thresholds, so 1,500 with kilometres at 1,000 and metres at 1 becomes `1.5km`. We verified contracts on **2 of 5 functions**, `selectUnit` and `scaleValue`, and found that conversions lost signs, used linear scales for areas and volumes, and put two prefixes on kilograms.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 2 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                 2 |                 2 |              0 |     0 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/humanize-units.git
cd humanize-units
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/humanize-units/pull/92) run this command on pull requests and verify 2 functions.

## Example contract

Three clauses of `selectUnit` check the entries of the table and the selection rule.

```text
 * @ensures units.every(unit => Number.isFinite(unit.value) && unit.value >= 0)
 * @ensures result.value === (units.find(unit => Math.abs(value) >= unit.value)?.value ?? units[units.length - 1].value)
 * @ensures result.unit === (units.find(unit => Math.abs(value) >= unit.value)?.unit ?? units[units.length - 1].unit)
```

On a normal return, every scale is valid and the returned scale and label match the first entry whose threshold fits, or the last entry when none fits. Changing `find` to `findLast` in the implementation makes the scale check fail. For example, for a value of 50 and thresholds of 100, 10 and 1, both 10 and 1 fit, and the correct scale is 10.

The `scaleValue` contract checks that a zero threshold leaves the value unchanged and a positive threshold divides it by the scale. Replacing the fallback divisor 1 with 2 fails for a value of 1 and a scale of 0.

## Bugs found

| Bug                                                                                               | Affected                                                                          |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **A value changes its sign or becomes zero.** Negative and infinite unit thresholds are accepted. | `humanizeUnit`                                                                    |
| **Areas and volumes are scaled like lengths.** 1,000 m² is written as `1km^2`.                    | `humanizeArea`, `humanizeMolarVolume`, `humanizeVolume`, `humanizeVolumeFlowRate` |
| **Kilograms get a second prefix.** 1,000 kg/s is written as `1kkg/s`.                             | `humanizeDensity`, `humanizeMassFlowRate`                                         |

### A positive distance comes out negative

**The contract.** The table must contain at least one entry. On a normal return, the selected scale must be finite and nonnegative.

```ts
/**
 * @requires units.length > 0
 * @ensures Number.isFinite(result.value) && result.value >= 0
 */
```

**The error.** An invalid threshold could change the sign of a distance or silently turn it into zero. This example illustrates the failure in the [unit formatter](https://github.com/bhouston/humanize-units/tree/main).

```js
import { humanizeUnit } from './dist/index.js';

for (const value of [-1, Infinity, NaN, 0]) {
  console.log(humanizeUnit(50, { units: [{ value, unit: 'm' }] }));
}
```

| Scale      | Output | Expected behavior       |
| ---------- | ------ | ----------------------- |
| `-1`       | `-50m` | Throw `RangeError`      |
| `Infinity` | `0m`   | Throw `RangeError`      |
| `NaN`      | `50m`  | Throw `RangeError`      |
| `0`        | `50m`  | Keep the unscaled value |

The formatter divided by the selected threshold. A negative divisor reversed the sign. Infinity reduced the value to zero. The expression `targetUnit.value || 1` silently treated `NaN` like the intentional zero fallback.

**The correct behavior.** Negative and non-finite thresholds are rejected before a unit is chosen. Zero stays as an explicit way to leave the value unscaled. The fix checks the whole table, so an invalid entry also fails when another entry would have won.

### A thousand square metres becomes a square kilometre

**The contract.** A unit conversion should preserve the quantity before rounding. A kilometre contains 1,000 metres, so a square kilometre contains 1,000,000 square metres and a cubic kilometre contains 1,000,000,000 cubic metres.

**The error.** The [square and cubic helpers](https://github.com/bhouston/humanize-units/blob/main/src/helpers.ts) reused the linear SI table. The selector correctly picked `k` at 1,000, and the formatter divided by 1,000 and appended `m^2` or `m^3`.

```js
import { humanizeArea, humanizeVolume } from './dist/index.js';

humanizeArea(1000); // '1km^2'
humanizeVolume(1000); // '1km^3'
```

**The correct behavior.** Both calls keep the original unit and display `1000m^2` and `1000m^3`. A table for square metres squares the scale for each prefix, and a table for cubic metres cubes it. [PR #84](https://github.com/bhouston/humanize-units/pull/84) applies these thresholds to area, volume, volume flow and molar volume. The table builder scales the decimal exponent, because cubing `1e-9` directly gives `1.0000000000000002e-27`, just above the input for one cubic nanometre. A regression test checks that `humanizeVolume(1e-27)` returns `1nm^3`.

### Kilograms pick up a second prefix

**The error.** `humanizeMassFlowRate(1000)` returned `1kkg/s`. The table inserted a kilo prefix before the existing kilogram symbol. The density helper made the same mistake.

**The correct behavior.** Both functions accept kilogram inputs, so [PR #81](https://github.com/bhouston/humanize-units/pull/81) expresses the thresholds for grams in kilograms. The same flow rate renders as `1Mg/s`, and `humanizeDensity(0.001)` returns `1g/m^3`.

Regression tests caught both table errors. The selector's contract alone cannot tell whether the caller supplied the right table.

## Why coverage stops here

The proof covers selection and scaling on normal returns. The postconditions leave open which inputs throw and whether the public formatter prints the right text. The regression tests call the public formatter to check rejection and the zero fallback.

Each of the three other functions stops at a construct of its own.

The table lists all 3 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                            | Functions | Example        | Issue                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------- | --------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A function as a result                                                                                                | 1         | `createHelper` | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| The contents of a constant table of objects, and powers of ten that are no safe integer or have a calculated exponent | 1         | `metricPowers` | [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2676](https://github.com/bhouston/verifyscript/issues/2676), [#2945](https://github.com/bhouston/verifyscript/issues/2945) |
| A list that a pattern takes from one of two objects, and `Intl.NumberFormat`                                          | 1         | `humanizeUnit` | [#2803](https://github.com/bhouston/verifyscript/issues/2803), [#2946](https://github.com/bhouston/verifyscript/issues/2946)                                                                |

## Where the contracts and fixes are

- **The contracts:** [PR #74](https://github.com/bhouston/humanize-units/pull/74) has the first contract and the CI check, and [PR #82](https://github.com/bhouston/humanize-units/pull/82) has the `scaleValue` contract and the full selection rule.
- **The fixes:** [PR #76](https://github.com/bhouston/humanize-units/pull/76) validates thresholds, strengthens the contract and tests negative values, both infinities, `NaN` and zero. [PR #84](https://github.com/bhouston/humanize-units/pull/84) and [PR #81](https://github.com/bhouston/humanize-units/pull/81) correct the tables.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project.

The [source contracts](https://github.com/bhouston/humanize-units/blob/main/src/humanizeUnit.ts) require a scale of one to preserve the value, including the sign of zero. They also check that scaling NaN produces NaN.

## Scope

The total counts the functions in `src`. The helpers for each quantity, such as `humanizeArea`, are results of `createHelper` and do not count as functions of their own. The total leaves out callbacks and functions inside other functions.

The review flags three uses outside verified code. For example, the caller of [`selectUnit`](https://github.com/bhouston/humanize-units/blob/main/src/humanizeUnit.ts#L137) must supply at least one unit. The contract does not establish that the caller builds a nonempty table.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 2 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
