---
title: Formal Verification of ies-tools
sidebar_label: ies-tools
---

# Formal Verification of ies-tools

[ies-tools](https://github.com/bhouston/ies-tools) converts and charts IES photometric files, which describe how much light a fixture emits in different directions. We verified contracts on **38 of 102 functions** and found that a logarithmic chart could loop forever.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 38 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   14 |                24 |                 8 |              5 |    19 |         6 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/ies-tools.git
cd ies-tools
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/ies-tools/pull/220) run this command on pull requests and verify 38 functions.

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

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`.

The contracts ([#204](https://github.com/bhouston/ies-tools/pull/204/files), [#208](https://github.com/bhouston/ies-tools/pull/208)) include checks of radians, linear interpolation, the tolerance for classifying luminous dimensions, ratios and rounded percentages. For example, `ratio` must return `null` when the denominator is zero, and changing `whole > 0` to `whole >= 0` fails that postcondition.

The [source contracts](https://github.com/bhouston/ies-tools/tree/main/packages/core/src) check angle wrapping for integer inputs from −360 to 360 degrees, dimension scaling, spacing, option selection, line flattening and the final source position for nonempty input.

## Why coverage stops here

The blockers are spread over many small forms. The numeric code stops at powers of ten and at lists of lists, and the conversion code at module constants, at the error classes of the project and at parameters that take one of three kinds of profile.

The table lists all 64 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `packages/core/src` with the methods of its classes, but without constructors and functions inside other functions.

| Limitation                                                                                                                                         | Functions | Example                  | Issue                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A module constant whose contents are unknown: a `WeakMap`, a table with `null` or with lists, a `Map` built from a list, or an `Intl.NumberFormat` | 8         | `diagnoseIES`            | [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2803](https://github.com/bhouston/verifyscript/issues/2803), [#2987](https://github.com/bhouston/verifyscript/issues/2987), [#2988](https://github.com/bhouston/verifyscript/issues/2988) |
| Powers such as `10 ** power` and `x ** 3`, some in a `for` loop without a condition                                                                | 7         | `logTicks`               | [#2556](https://github.com/bhouston/verifyscript/issues/2556), [#2676](https://github.com/bhouston/verifyscript/issues/2676), [#2989](https://github.com/bhouston/verifyscript/issues/2989), [#2990](https://github.com/bhouston/verifyscript/issues/2990)                                                                |
| Errors of the project: functions that never return, `new` and `instanceof` with an error class, and its parameter properties                       | 7         | `validateIES`            | [#2425](https://github.com/bhouston/verifyscript/issues/2425), [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#2495](https://github.com/bhouston/verifyscript/issues/2495), [#2594](https://github.com/bhouston/verifyscript/issues/2594), [#2728](https://github.com/bhouston/verifyscript/issues/2728) |
| A profile or a document that is passed on to a parameter of several object types                                                                   | 5         | `serializeIES`           | [#2664](https://github.com/bhouston/verifyscript/issues/2664), [#2991](https://github.com/bhouston/verifyscript/issues/2991)                                                                                                                                                                                              |
| A result type that is not declared, and functions that use this result                                                                             | 5         | `isoluxParameters`       | [#2434](https://github.com/bhouston/verifyscript/issues/2434)                                                                                                                                                                                                                                                             |
| `every` on a list that is written in place                                                                                                         | 3         | `sampleIntensity`        | [#2784](https://github.com/bhouston/verifyscript/issues/2784)                                                                                                                                                                                                                                                             |
| A list that is written in place as an argument                                                                                                     | 3         | `buildIntensityCurves`   | [#2352](https://github.com/bhouston/verifyscript/issues/2352)                                                                                                                                                                                                                                                             |
| `Array.from` with a length and a callback                                                                                                          | 3         | `measuredCPlaneIndices`  | [#2540](https://github.com/bhouston/verifyscript/issues/2540)                                                                                                                                                                                                                                                             |
| A type predicate about an object                                                                                                                   | 3         | `isLDT`                  | [#2665](https://github.com/bhouston/verifyscript/issues/2665)                                                                                                                                                                                                                                                             |
| Local functions and functions as parameters                                                                                                        | 3         | `luminousShape`          | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2656](https://github.com/bhouston/verifyscript/issues/2656)                                                                                                                                                                                                |
| A pattern for a list as a parameter                                                                                                                | 2         | `orientGraphPoint`       | [#2407](https://github.com/bhouston/verifyscript/issues/2407)                                                                                                                                                                                                                                                             |
| A parameter whose type is an intersection                                                                                                          | 2         | `calculateFluxBreakdown` | [#2285](https://github.com/bhouston/verifyscript/issues/2285)                                                                                                                                                                                                                                                             |
| A loop over a list that is written in place                                                                                                        | 2         | `policyDiagnostics`      | [#2797](https://github.com/bhouston/verifyscript/issues/2797)                                                                                                                                                                                                                                                             |
| A class with parameter properties                                                                                                                  | 2         | `TokenReader.next`       | [By design](../unsupported.md#parameter-properties)                                                                                                                                                                                                                                                                       |
| A list of lists in a field, and a copy of one of its rows                                                                                          | 2         | `interpolate`            | [#2992](https://github.com/bhouston/verifyscript/issues/2992), [#2993](https://github.com/bhouston/verifyscript/issues/2993)                                                                                                                                                                                              |
| A spread of a list with a default, or of a list with a fixed length in a field                                                                     | 2         | `buildLuminanceTable`    | [#2994](https://github.com/bhouston/verifyscript/issues/2994)                                                                                                                                                                                                                                                             |
| New objects from a call or from `map` inside a new list or object                                                                                  | 2         | `illuminanceLegend`      | [#2638](https://github.com/bhouston/verifyscript/issues/2638), [#2995](https://github.com/bhouston/verifyscript/issues/2995)                                                                                                                                                                                              |
| A table that other files can change, because it is exported and not frozen                                                                         | 1         | `iesKeywordDescription`  | [By design](../supported/arrays.md#lookup-tables)                                                                                                                                                                                                                                                                         |
| `at` on a list                                                                                                                                     | 1         | `tiltFactor`             | [#2996](https://github.com/bhouston/verifyscript/issues/2996)                                                                                                                                                                                                                                                             |
| `+=` on an element of a local list                                                                                                                 | 1         | `ldtToProfile`           | [#2997](https://github.com/bhouston/verifyscript/issues/2997)                                                                                                                                                                                                                                                             |

## Scope

The contracts on conversion and validation leave the termination of the tick loop open.

The review flags 69 uses outside verified code. For example, [`finite`](https://github.com/bhouston/ies-tools/blob/main/packages/core/src/charts.ts#L58) assumes the minimum does not exceed the maximum. The caller that samples the light profile must respect this ordering.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 38 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 14 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
