---
title: Verifying ies-tools with VerifyScript
sidebar_label: ies-tools
---

# Verifying ies-tools with VerifyScript

[ies-tools](https://github.com/bhouston/ies-tools) converts and charts IES photometric files, which describe how much light a fixture emits in different directions. We verified contracts on **21 of 102 functions** and found that a logarithmic chart could loop forever.

## Bugs found

| Bug                                                                                             | Affected                        |
| ----------------------------------------------------------------------------------------------- | ------------------------------- |
| **Chart ticks never finish.** This happens for tiny or infinite maximums and very many decades. | `illuminanceLegend`, `logTicks` |

### A logarithmic chart loops forever

**The contract.** The chart input validator [`finite`](https://github.com/bhouston/ies-tools/blob/main/packages/core/src/charts.ts) returns the original finite value inside the requested interval, given ordered bounds. The chart also needs a strictly positive lower limit before taking a logarithm.

```ts
/**
 * @requires min <= max
 * @ensures result === value
 * @ensures Number.isFinite(result)
 * @ensures result >= min
 * @ensures result <= max
 */
```

**The error.** In `logTicks(Number.MIN_VALUE)`, dividing the smallest positive number by 1,000 produced zero. The first exponent was `Math.log10(0)`, or negative infinity. Adding one to it never changed it, so a finite input could hang the chart.

**The correct behavior.** The lower limit is clamped to at least `Number.MIN_VALUE`, and very large ranges are handled in stages. The [regression test](https://github.com/bhouston/ies-tools/pull/202/files) expects a single tick at `Number.MIN_VALUE`.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

The contracts ([#204](https://github.com/bhouston/ies-tools/pull/204/files), [#208](https://github.com/bhouston/ies-tools/pull/208)) include checks of radians, linear interpolation, the tolerance for classifying luminous dimensions, ratios and rounded percentages. For example, `ratio` must return `null` when the denominator is zero, and changing `whole > 0` to `whole >= 0` fails that postcondition.

The [study contracts](https://github.com/bhouston/ies-tools/tree/main/packages/core/src) check angle wrapping for integer inputs from −360 to 360 degrees, dimension scaling, spacing, option selection, line flattening and the final source position for nonempty input.

## Run it yourself

```sh
git clone https://github.com/bhouston/ies-tools.git
cd ies-tools
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 21 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The conversion and validation contracts leave the termination of the tick loop open. Chart labels depend on exponential and precision formatting ([#1419](https://github.com/bhouston/verifyscript/issues/1419)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 8 of the 21 contracts allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 7 allow more than one result for some input. The review gives no answer for the other 6.
