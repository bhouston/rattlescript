---
title: Verifying humanize-units with VerifyScript
sidebar_label: humanize-units
---

# Verifying humanize-units with VerifyScript

[humanize-units](https://github.com/bhouston/humanize-units) formats numbers with a unit chosen from a table. With thresholds of 1,000 for kilometres and 1 for metres, it formats 1,500 as `1.5km`. What happens if a custom table gives metres a threshold of −1?

We verified contracts on **2 of 5 functions**, `selectUnit` and `scaleValue`.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Checking the selection rule

At [0707b77](https://github.com/bhouston/humanize-units/tree/0707b770f327468752e23ef4a97aee9c181fd74c), the project verified one of three functions. [PR #82](https://github.com/bhouston/humanize-units/pull/82) extracted the scaling calculation and added three clauses to check intermediate entries in `selectUnit`.

```text
 * @ensures units.every(unit => Number.isFinite(unit.value) && unit.value >= 0)
 * @ensures result.value === (units.find(unit => Math.abs(value) >= unit.value)?.value ?? units[units.length - 1].value)
 * @ensures result.unit === (units.find(unit => Math.abs(value) >= unit.value)?.unit ?? units[units.length - 1].unit)
```

All six postconditions verified. On a normal return, every scale is valid and the returned scale and label match the first entry whose threshold fits, or the last entry when none fits. Changing `find` to `findLast` in the implementation made the scale check fail. For example, for a value of 50 and thresholds of 100, 10 and 1, both 10 and 1 fit. The correct scale is 10.

The new `scaleValue` contract checks that a zero threshold leaves the value unchanged and a positive threshold divides it by the scale. Replacing the fallback divisor 1 with 2 failed for a value of 1 and a scale of 0. Both the pinned VerifyScript 0.0.19 and [9d27becb](https://github.com/bhouston/verifyscript/commit/9d27becb) reproduced the two checks and rejected both mutations.

## Bugs found

### A positive distance comes out negative

**The contract.** The table must contain at least one entry. On a normal return, the selected scale must be finite and nonnegative. The first two clauses in the repository express those requirements.

```ts
/**
 * @requires units.length > 0
 * @ensures Number.isFinite(result.value) && result.value >= 0
 */
```

The remaining clauses in the repository require the first entry to win when its threshold fits. If the selected threshold exceeds the magnitude of the input, its scale and label must match the last entry, the fallback.

**The error.** An invalid threshold could change the sign of a distance or silently turn it into zero.

Run this example after `pnpm build` with the [original code](https://github.com/bhouston/humanize-units/tree/86de3ba13c0d2b1f77beada7ed0b97b765a2d1f0).

```js
import { humanizeUnit } from './dist/index.js';

for (const value of [-1, Infinity, NaN, 0]) {
  console.log(humanizeUnit(50, { units: [{ value, unit: 'm' }] }));
}
```

| Scale      | Original output | Expected behavior       |
| ---------- | --------------- | ----------------------- |
| `-1`       | `-50m`          | Throw `RangeError`      |
| `Infinity` | `0m`            | Throw `RangeError`      |
| `NaN`      | `50m`           | Throw `RangeError`      |
| `0`        | `50m`           | Keep the unscaled value |

The formatter divided by the selected threshold. A negative divisor reversed the sign. Infinity reduced the value to zero. The expression `targetUnit.value || 1` silently treated `NaN` like the intentional zero fallback.

**The correct behavior.** Reject negative and non-finite thresholds before choosing a unit. Keep zero as an explicit way to leave the value unscaled. The fix checks the whole table, so an invalid entry also fails when another entry would have won.

### A thousand square metres becomes a square kilometre

**The contract.** A unit conversion should preserve the quantity before rounding. A kilometre contains 1,000 metres, so a square kilometre contains 1,000,000 square metres and a cubic kilometre contains 1,000,000,000 cubic metres.

**The error.** The square and cubic helpers used the same scale as the length helper.

```js
import { humanizeArea, humanizeVolume } from './dist/index.js';

humanizeArea(1000); // '1km^2'
humanizeVolume(1000); // '1km^3'
```

The [two helpers](https://github.com/bhouston/humanize-units/blob/e321f6de9dc61dba0284963d3872554a35487530/src/helpers.ts) reuse the linear SI table. The selector correctly picks `k` at 1,000. The formatter divides by 1,000 and appends `m^2` or `m^3`. That changes the meaning of the prefix.

**The correct behavior.** Both calls can keep the original unit and display `1000m^2` and `1000m^3`. A table for square metres should square the scale for each prefix. A table for cubic metres should cube it. [PR #84](https://github.com/bhouston/humanize-units/pull/84) applies these thresholds to area, volume, volume flow and molar volume. The table builder scales the decimal exponent. Cubing `1e-9` directly gives `1.0000000000000002e-27`, just above the input for one cubic nanometre. A regression test checks that `humanizeVolume(1e-27)` returns `1nm^3`.

### Kilograms pick up a second prefix

On the same baseline, `humanizeMassFlowRate(1000)` returned `1kkg/s`. The table inserted a kilo prefix before the existing kilogram symbol. The density helper made the same mistake. Both functions accept kilogram inputs, so [PR #81](https://github.com/bhouston/humanize-units/pull/81) expresses the thresholds for grams in kilograms. The same flow rate now renders as `1Mg/s`, and `humanizeDensity(0.001)` returns `1g/m^3`.

Regression tests caught both table errors. The selector's contract alone cannot tell whether the caller supplied the right table.

## Where the contracts and the fix are

[PR #74](https://github.com/bhouston/humanize-units/pull/74) added the original contract and CI check. [PR #76](https://github.com/bhouston/humanize-units/pull/76) added validation, strengthened the contract and tested negative values, both infinities, `NaN` and zero.

## Limits to further coverage

The proof covers selection and scaling on normal returns. The helper factory, the new table builder and the public formatter remain unchecked. The postconditions leave open which inputs throw and whether the public formatter prints the right string. The regression tests call the public formatter to check rejection and the zero fallback.
