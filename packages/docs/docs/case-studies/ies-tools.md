---
title: Formal Verification of ies-tools
sidebar_label: ies-tools
---

# Formal Verification of ies-tools

[ies-tools](https://github.com/bhouston/ies-tools) converts and charts IES photometric files, which describe how much light a fixture emits in different directions. We used VerifyScript to formally check contracts on **38 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/ies-tools.git
cd ies-tools
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

For `finite`, the caller must supply ordered bounds. If the function returns, its result must be finite, within those bounds and equal to the input. Returning a value clipped to the nearest bound would violate the first guarantee.

```ts
/**
 * @requires min <= max
 * @ensures result === value
 * @ensures Number.isFinite(result)
 * @ensures result >= min
 * @ensures result <= max
 */
```

## Bugs found

| Bug                                                                                             | Affected                        |
| ----------------------------------------------------------------------------------------------- | ------------------------------- |
| **Chart ticks never finish.** This happens for tiny or infinite maximums and very many decades. | `illuminanceLegend`, `logTicks` |

### A logarithmic chart loops forever

**The contract.** The chart input validator [`finite`](https://github.com/bhouston/ies-tools/blob/main/packages/core/src/charts.ts) returns the original finite value inside the requested interval, given ordered bounds. The chart also needs a strictly positive lower limit before taking a logarithm.

**The error.** In `logTicks(Number.MIN_VALUE)`, dividing the smallest positive number by 1,000 produced zero. The first exponent was `Math.log10(0)`, or negative infinity. Adding one to it never changed it, so a finite input could hang the chart.

**The correct behavior.** The lower limit is clamped to at least `Number.MIN_VALUE`, and very large ranges are handled in stages. The [regression test](https://github.com/bhouston/ies-tools/pull/202/files) expects a single tick at `Number.MIN_VALUE`.

## Why coverage stops here

The caller of `finite` must supply a minimum no greater than the maximum. Profile validation also reads properties declared in a class constructor ([#2425](https://github.com/bhouston/verifyscript/issues/2425)), and `diagnoseIES` relies on module constants calculated from other values ([#2785](https://github.com/bhouston/verifyscript/issues/2785)).
