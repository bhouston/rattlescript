---
title: Verifying ies-tools with VerifyScript
sidebar_label: ies-tools
---

# Verifying ies-tools with VerifyScript

[ies-tools](https://github.com/bhouston/ies-tools) works with IES photometric files, which describe how much light a fixture emits in different directions. It converts the measurements and plots them on charts.

We added and verified contracts on **14 of 102 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/ies-tools/pull/204/files) for the implementation.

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
