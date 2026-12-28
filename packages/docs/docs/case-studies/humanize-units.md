---
title: 'humanize-units: 1 of 3 functions'
---

# humanize-units: 1 of 3 functions

[humanize-units](https://github.com/bhouston/humanize-units) formats numbers with a unit chosen from a table. With thresholds of 1,000 for kilometres and 1 for metres, it formats 1,500 as `1.5km`. What happens if a custom table gives metres a threshold of −1?

- **Verified** 1 of 3 functions (33%) across the project. The earlier study counted only the two functions in `humanizeUnit.ts`.
- **Found** two bugs. A bad scale could turn a positive distance into a negative distance or zero. The area and volume helpers apply a length conversion to square and cubic metres.

## How it was integrated

We added JSDoc contracts to `selectUnit` in [humanizeUnit.ts](https://github.com/bhouston/humanize-units/blob/e321f6de9dc61dba0284963d3872554a35487530/src/humanizeUnit.ts). The root `verify` script pins RattleScript 0.0.16. We ran 0.0.18 explicitly with the same TypeScript configuration. Run these commands from the root of [revision e321f6de](https://github.com/bhouston/humanize-units/tree/e321f6de9dc61dba0284963d3872554a35487530) with Node.js 26 and pnpm.

```sh
pnpm install --frozen-lockfile --ignore-scripts
npx --yes --package=@rattlescript/cli@0.0.18 rts check -p .
pnpm test
```

The check reported `1 verified, 0 diagnostics` and marked `selectUnit` as a function that may throw. The public formatter and the helper factory also count toward project coverage. All 72 tests passed.

## Checking the selection rule

The original contract covers the first entry and the fallback. We added three more clauses locally to check **every possible match**, including intermediate entries. To repeat the stronger check, insert these after `@requires units.length > 0` in the comment on `selectUnit` and repeat the project command.

```text
 * @ensures units.every(unit => Number.isFinite(unit.value) && unit.value >= 0)
 * @ensures result.value === (units.find(unit => Math.abs(value) >= unit.value)?.value ?? units[units.length - 1].value)
 * @ensures result.unit === (units.find(unit => Math.abs(value) >= unit.value)?.unit ?? units[units.length - 1].unit)
```

All six postconditions verified. On a normal return, every scale is valid and the returned scale and label match the first entry whose threshold fits, or the last entry when none fits. Changing `find` to `findLast` in the implementation made the scale check fail. For example, for a value of 50 and thresholds of 100, 10 and 1, both 10 and 1 fit. The correct scale is 10.

## What it found

### A positive distance comes out negative

**The contract.** The table must contain at least one entry. On a normal return, the selected scale must be finite and nonnegative. The first two clauses in the repository express those requirements.

```ts
/**
 * @requires units.length > 0
 * @ensures Number.isFinite(result.value) && result.value >= 0
 */
```

The remaining clauses in the repository require the first entry to win when its threshold fits. If the selected threshold exceeds the magnitude of the input, its scale and label must match the last entry, the fallback.

**The error.** An early contract compared the returned threshold with the fallback using `===`. The solver supplied a possible table with just one entry whose threshold was `NaN`. Even a fallback compared with itself fails that equality. Checking only the label let the proof pass, but left an important question open. What number would the formatter display?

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

The formatter divided by the selected threshold. A negative divisor reversed the sign. Infinity reduced the value to zero. The expression `targetUnit.value || 1` silently treated `NaN` like the intentional zero fallback. Running the formatter exposed those effects. The solver had pointed to the invalid table entry.

**The correct behavior.** Reject negative and non-finite thresholds before choosing a unit. Keep zero as an explicit way to leave the value unscaled. The fix checks the whole table, so an invalid entry also fails when another entry would have won.

### A thousand square metres becomes a square kilometre

**The contract.** A unit conversion should preserve the quantity before rounding. A kilometre contains 1,000 metres, so a square kilometre contains 1,000,000 square metres and a cubic kilometre contains 1,000,000,000 cubic metres.

**The error.** We reproduced this second bug by running the public helpers during the 0.0.18 review. From the measured revision, run `pnpm build` and then try these calls in a JavaScript module.

```js
import { humanizeArea, humanizeVolume } from './dist/index.js';

humanizeArea(1000); // '1km^2'
humanizeVolume(1000); // '1km^3'
```

The [two helpers](https://github.com/bhouston/humanize-units/blob/e321f6de9dc61dba0284963d3872554a35487530/src/helpers.ts) reuse the linear SI table. The selector correctly picks `k` at 1,000. The formatter divides by 1,000 and appends `m^2` or `m^3`. That changes the meaning of the prefix.

**The correct behavior.** Both calls can keep the original unit and display `1000m^2` and `1000m^3`. A table for square metres should square the scale for each prefix. A table for cubic metres should cube it. This issue is present at the measured revision. The selector's contract alone cannot tell whether the caller supplied the right table.

## Where the contracts and the fix are

[PR #74](https://github.com/bhouston/humanize-units/pull/74) added the original contract and CI check. [PR #76](https://github.com/bhouston/humanize-units/pull/76) added validation, strengthened the contract and tested negative values, both infinities, `NaN` and zero.

## Limits of this study

The proof covers the selection helper on normal returns. The postconditions leave open which inputs throw and whether the public formatter prints the right string. The regression tests call the public formatter to check rejection and the zero fallback.
