---
title: Verifying ies-tools with VerifyScript
sidebar_label: ies-tools
---

# Verifying ies-tools with VerifyScript

[ies-tools](https://github.com/bhouston/ies-tools) works with IES photometric files, which describe how much light a fixture emits in different directions. It converts the measurements and plots them on charts.

We added and verified contracts on **14 of 102 functions**. VerifyScript checks imperial length and illuminance conversions as well as the metric cases.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/ies-tools/pull/204/files) for the implementation.

### Additional study contracts

CI verifies 10 functions. The study adds 4 more with the following annotations.

In `packages/core/src/charts.ts`, `wrapped` computes `((angle % 360) + 360) % 360`. For example, −90° becomes 270°. VerifyScript uses the [precondition](../numbers.md#integer-division) to prove that the dividend is a safe integer at each step. The result is in range and differs from the input by a whole number of turns. This proof covers integer degrees from −720 to 720. Callers that pass fractional degrees remain unchecked.

The validator returns one of its options, the text formatter removes carriage returns and line feeds, and any nonzero spacing comes from the first two angles. The spacing check leaves open whether later angles are equally spaced.

```ts
// charts.ts, wrapped
/**
 * @requires Number.isSafeInteger(angle) && angle >= -720 && angle <= 720
 * @ensures result >= 0 && result < 360
 * @ensures (angle - result) % 360 === 0
 */

// charts.ts, choice
/** @ensures result === value && options.includes(result) */

// photometry.ts, flat
/** @ensures !result.includes('\r') && !result.includes('\n') */

// photometry.ts, spacing
/** @ensures result === 0 || (angles.length >= 2 && result === angles[1] - angles[0]) */
```

## Bugs found

**Contract.** The chart input validator `finite` returns the original finite value inside the requested interval, given ordered bounds. The chart also needs a strictly positive lower limit before taking a logarithm.

**Error.** In `logTicks(Number.MIN_VALUE)`, dividing the smallest positive number by 1,000 produced zero. The first exponent was `Math.log10(0)`, or negative infinity. Adding one to it never changed it. Even a finite input could hang the chart.

**Correction.** Clamp the lower limit to at least `Number.MIN_VALUE` and handle very large ranges in stages. The [regression test](https://github.com/bhouston/ies-tools/pull/202/files) expects a single tick at `Number.MIN_VALUE`.

## Limits to further coverage

The conversion and validation contracts leave the termination of the tick loop open.
