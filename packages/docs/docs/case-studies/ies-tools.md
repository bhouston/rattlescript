---
title: Verifying ies-tools with VerifyScript
sidebar_label: ies-tools
---

# Verifying ies-tools with VerifyScript

[ies-tools](https://github.com/bhouston/ies-tools) works with IES photometric files, which describe how much light a fixture emits in different directions. It converts the measurements and plots them on charts.

We added and verified contracts on **15 of 102 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

The original [contract changes](https://github.com/bhouston/ies-tools/pull/204/files) gave 10 verified functions on [bd53d4e](https://github.com/bhouston/ies-tools/tree/bd53d4e74b059198757114a6ba19008ee2892422). The previous count of 14 could not be reproduced at that revision. Both the pinned VerifyScript 0.0.19 and [9d27becb](https://github.com/bhouston/verifyscript/commit/9d27becb) checked 10 before [PR #208](https://github.com/bhouston/ies-tools/pull/208) and 15 afterward. The remaining 87 functions have no contract.

The five new checks cover radians, linear interpolation, the tolerance for classifying luminous dimensions, ratios and rounded percentages. For example, `ratio` must return `null` when the denominator is zero. Changing `whole > 0` to `whole >= 0` failed that postcondition on both versions.

## Bugs found

**Contract.** The chart input validator [`finite`](https://github.com/bhouston/ies-tools/blob/main/packages/core/src/charts.ts) returns the original finite value inside the requested interval, given ordered bounds. The chart also needs a strictly positive lower limit before taking a logarithm.

```ts
/**
 * @requires min <= max
 * @ensures result === value
 * @ensures Number.isFinite(result)
 * @ensures result >= min
 * @ensures result <= max
 */
```

**Error.** In `logTicks(Number.MIN_VALUE)`, dividing the smallest positive number by 1,000 produced zero. The first exponent was `Math.log10(0)`, or negative infinity. Adding one to it never changed it. Even a finite input could hang the chart.

**Correction.** Clamp the lower limit to at least `Number.MIN_VALUE` and handle very large ranges in stages. The [regression test](https://github.com/bhouston/ies-tools/pull/202/files) expects a single tick at `Number.MIN_VALUE`.

## Limits to further coverage

The conversion and validation contracts leave the termination of the tick loop open.
