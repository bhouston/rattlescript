---
title: 'humanize-units: 1 of 2 functions in the checked file'
---

# humanize-units: 1 of 2 functions in the checked file

[humanize-units](https://github.com/bhouston/humanize-units) formats numbers with a unit chosen from a table. With thresholds of 1,000 for kilometres and 1 for metres, it formats 1,500 as `1.5km`. What happens if a custom table gives metres a threshold of −1?

- **Verified:** 1 of 2 functions in the selected file (50%). Three other project files were outside the check.
- **Found:** one input validation bug. A positive distance of 50 could appear as `-50m` or `0m`, depending on the scale.

## How it was integrated

We added JSDoc contracts to `selectUnit` in [humanizeUnit.ts](https://github.com/bhouston/humanize-units/blob/e321f6de9dc61dba0284963d3872554a35487530/src/humanizeUnit.ts). The root `verify` script runs `rts check` with RattleScript 0.0.16 and the project's own TypeScript configuration. Run these commands from the root of [revision e321f6de](https://github.com/bhouston/humanize-units/tree/e321f6de9dc61dba0284963d3872554a35487530) with Node.js 26 and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm test
```

The check reported `1 verified, 0 diagnostics` and marked `selectUnit` as a function that may throw. All 72 tests passed.

## What it found

### A positive distance comes out negative

**The contract.** The table must contain at least one entry. On a normal return, the selected scale must be finite and nonnegative. The first two clauses of the final contract express those requirements.

```ts
/**
 * @requires units.length > 0
 * @ensures Number.isFinite(result.value) && result.value >= 0
 */
```

The remaining clauses require the first entry to win when its threshold fits. If the selected threshold exceeds the magnitude of the input, its scale and label must match the last entry, the fallback.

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

## Where the contracts and the fix are

[PR #74](https://github.com/bhouston/humanize-units/pull/74) added the original contract and CI check. [PR #76](https://github.com/bhouston/humanize-units/pull/76) added validation, strengthened the contract and tested negative values, both infinities, `NaN` and zero.

## Limits of this study

The proof covers the selection helper on normal returns. It does not establish that every intermediate threshold is chosen correctly, that invalid inputs throw, or that the public formatter prints the right string. The regression tests call the public formatter to check rejection and the zero fallback.
