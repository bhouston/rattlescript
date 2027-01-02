---
title: Formal Verification of God's Eye View
sidebar_label: God's Eye View
---

# Formal Verification of God's Eye View

[God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) is a web application that shows live public data feeds on a 3D globe. We studied only the parts with the most calculation and parsing. We verified contracts on **138 of 835 functions and methods** in these parts, and found that two mismatched position messages can give a latitude of 145°, and that a train without a delay report can stay active after its arrival at the last stop.

The study covers these parts of `src`:

- The folders `geo`, `share`, `render/camera` and `render/motion`.
- The modules `geoDistance.js`, `cockpitMath.js`, `cockpitOrbital.js`, `cockpitSwath.js`, `sdr/adsbDecoder.js` and `time/ageUnit.js`.
- In `data`: `aircraftMotionRegime.js`, `approxDistance.js`, `areaGeometry.js`, `distanceFormat.js`, `firmsCsv.js`, `firmsIntensity.js`, `geoImportFit.js`, `gtfsRealtime.js`, `headingDegrees.js`, `iconTrueSize.js`, `motionModel.js`, `positionPlausibility.js`, `railSchedule.js`, `railTimeZones.js`, `satellitePasses.js`, `trailContinuity.js` and `transitMovement.js`.

We tried contracts on 216 functions, in order of importance. We did not study the rest of the application.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 138 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               138 |                10 |              2 |   121 |         5 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/gods-eye-view.git
cd gods-eye-view
npm ci
npm run verify
```

The batch review reproduced all 138 contract proofs.

## Example contract

A search in the [rail timetable](https://github.com/bhouston/gods-eye-view/blob/verifyscript-contracts/src/data/railSchedule.js) finds the runs that can be active at a time. The start times are sorted. The contract says that the run before the result starts at or before this time, and that the run at the result starts later.

```js
/**
 * First index whose start is greater than `ms`.
 * @param {readonly number[]} starts
 * @param {number} ms
 * @returns {int}
 * @requires starts.length <= 1000000000
 * @ensures 0 <= result && result <= starts.length
 * @ensures result === 0 || starts[result - 1] <= ms
 * @ensures result === starts.length || !(starts[result] <= ms)
 */
function upperBound(starts, ms) {
  let lo = 0;
  let hi = starts.length;
  /**
   * @invariant 0 <= lo && lo <= hi && hi <= starts.length
   * @invariant lo === 0 || starts[lo - 1] <= ms
   * @invariant hi === starts.length || !(starts[hi] <= ms)
   */
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                 | Affected              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| **Two position messages that do not belong together can give a latitude of 145°.** The decoder keeps this position as a reference and rejects the next correct positions. This needs unusual input, such as two transmitters with the same address. | `updateAircraftTrack` |
| **A scheduled train stays active after its arrival at the last stop.** This needs a timetable with a later departure time at that stop, and no delay report for the train.                                                                          | `activeTrips`         |

### A decoded latitude can be outside the globe

**The contract.** ADS-B sends a position in two halves, an even and an odd message. A decoded latitude must be between -90° and 90°. We moved the calculation of one latitude from `decodeGlobalCpr` in [`adsbDecoder.js`](https://github.com/bhouston/gods-eye-view/blob/verifyscript-contracts/src/sdr/adsbDecoder.js) into a small function and checked this range:

```text
@ensures -90 <= result && result <= 90
Solver model  latitudeIndex = 60, zones = 59, encoded = -0, $result = 195.25423728759216
```

The generated inputs of VerifyScript also find messages for which the original function returns such a latitude.

**The error.** The code subtracts 360 from a latitude of 270 or more, but accepts a latitude between 90 and 270. We called the original code with made-up messages that have correct checksums. The first two messages do not belong together. The next messages come from 10.5° north, 20.5° east.

| Messages                                | Latitude after them | Rejected positions |
| --------------------------------------- | ------------------- | ------------------ |
| The pair that does not belong together  | 145.6857            | 0                  |
| First, second and third correct message | 145.6857            | 2                  |
| Fourth correct message                  | 10.5000             | 2                  |

Without the first pair, the second correct message already gives 10.5000. The application does not draw a latitude outside the globe, so it shows no position in this time.

**The correct behavior.** The decoder ignores such a pair, as the two sibling functions do. `decodeLocalCpr` and the decoder for surface positions return `null` for a latitude outside -90 to 90.

### A train stays active after its arrival

**The contract.** The documentation of `activeTrips` in [`railSchedule.js`](https://github.com/bhouston/gods-eye-view/blob/verifyscript-contracts/src/data/railSchedule.js) says that a trip runs “from the departure at the first stop to the arrival at the last, shifted by realtime delays”. A property with generated timetables compares this with the stop times of `tripStops` and fails:

```js
const stops = tripStops(schedule, 'T', now, delays);
const running = now >= stops[0].expectedDepartureMs && now <= stops.at(-1).expectedArrivalMs;
return running === (activeTrips(schedule, now, { delays }).length === 1);
```

**The error.** Without a delay report, the function uses the departure time of the last stop as the end of the trip. In this example, a train arrives at the last stop at 10:30, and the timetable gives that stop a departure time of 10:40.

```js
const now = Date.UTC(2026, 5, 10, 10, 35);
scheduledPosition(schedule, 'T1', now).state; // 'arrived'
activeTrips(schedule, now).length; // 1
activeTrips(schedule, now, { delays: { T1: { delaySec: 0 } } }).length; // 0
```

**The correct behavior.** The trip ends at 10:30, with and without a delay report of 0 seconds.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                     | Affected             | Why we are not sure                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **The end of a turning motion is too early.** For an icon that turns at 12° per second toward a course that also changes, `motionEndsAt` returns 15 seconds. The course still changes from 10° to 60° after that. | `motionEndsAt`       | In the layers that use such turns, the value does not decide whether the map draws a frame. We found no visible effect. |
| **A local time on a day when the clocks change can be an hour early.** 04:30 in New York on 1 November 2026 gives 03:30, and 02:30 in Berlin on 29 March 2026 gives 01:30 and not 03:30.                          | `zonedTimeToEpochMs` | The application calls this function only for noon, which was right for every time zone that we tested.                  |

## Why coverage stops here

We limited the study to a part of the application on purpose. The table explains the 78 functions that we tried and that did not verify. Each function counts once, under the first cause. A function that calls another one from the same row counts there too.

| Limitation                                                                                                                                         | Functions | Example                  | Issue                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An object or `null` as the result of a function in JavaScript                                                                                      | 12        | `areaParts`              | [#2527](https://github.com/bhouston/verifyscript/issues/2527)                                                                                                                               |
| A vector, a length or a blend of two sizes: equal products, a sum of squares with a correction, and the cosine of a latitude                       | 9         | `cross`                  | [#2546](https://github.com/bhouston/verifyscript/issues/2546), [#2547](https://github.com/bhouston/verifyscript/issues/2547), [#2548](https://github.com/bhouston/verifyscript/issues/2548) |
| A constant that is calculated from an imported constant or from a field of a constant                                                              | 6         | `parallelRadius`         | [#2490](https://github.com/bhouston/verifyscript/issues/2490), [#2528](https://github.com/bhouston/verifyscript/issues/2528)                                                                |
| The sine or cosine of an angle that is calculated with a sine                                                                                      | 6         | `lowPrecisionSun`        | Fixed on the main branch                                                                                                                                                                    |
| A type error of TypeScript: a field that can be missing and is tested with `Number.isFinite` or `Boolean`, or an object that is read by a text key | 6         | `finiteVector`           | Needs a test that TypeScript understands                                                                                                                                                    |
| A turn toward a course: a blend between two ends, and a union of two kinds of motion                                                               | 5         | `courseSlewCapDps`       | [#2549](https://github.com/bhouston/verifyscript/issues/2549), [#2550](https://github.com/bhouston/verifyscript/issues/2550)                                                                |
| A function that changes an object and returns it                                                                                                   | 5         | `copyInto`               | [#2360](https://github.com/bhouston/verifyscript/issues/2360)                                                                                                                               |
| The range of `Math.atan2`                                                                                                                          | 5         | `initialBearingRad`      | [#2408](https://github.com/bhouston/verifyscript/issues/2408)                                                                                                                               |
| `Math.acos` or `Math.asin` of a quotient                                                                                                           | 4         | `cprNl`                  | [#2551](https://github.com/bhouston/verifyscript/issues/2551)                                                                                                                               |
| The square of a decimal number, written as `x ** 2`                                                                                                | 4         | `greatCircleKm`          | [#2529](https://github.com/bhouston/verifyscript/issues/2529)                                                                                                                               |
| Rounding of a quotient or a remainder                                                                                                              | 4         | `lonCell`                | [#2552](https://github.com/bhouston/verifyscript/issues/2552)                                                                                                                               |
| A loop or a bound that needs more annotations than we wrote                                                                                        | 3         | `circleRing`             | Not a limitation                                                                                                                                                                            |
| A table of arrays or of frozen objects                                                                                                             | 2         | `searchLeapSeconds`      | [#2554](https://github.com/bhouston/verifyscript/issues/2554), [#2553](https://github.com/bhouston/verifyscript/issues/2553)                                                                |
| A default value from a constant                                                                                                                    | 2         | `firePassesFilter`       | [#2532](https://github.com/bhouston/verifyscript/issues/2532)                                                                                                                               |
| A constant that is calculated with `Math.log10`                                                                                                    | 1         | `sliderPositionForFrp`   | [#2555](https://github.com/bhouston/verifyscript/issues/2555)                                                                                                                               |
| A power with the exponent 3                                                                                                                        | 1         | `zoomTransitionProgress` | [#2556](https://github.com/bhouston/verifyscript/issues/2556)                                                                                                                               |
| An error class of the project with its own constructor                                                                                             | 1         | `asciiText`              | [#2459](https://github.com/bhouston/verifyscript/issues/2459)                                                                                                                               |
| A character that a regular expression allows, looked up in a constant text                                                                         | 1         | `layerTokenNumber`       | [#2557](https://github.com/bhouston/verifyscript/issues/2557)                                                                                                                               |
| A function inside another function                                                                                                                 | 1         | `judgeFix`               | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |

The four inverse angle examples in [#2551](https://github.com/bhouston/verifyscript/issues/2551) need different guarantees. The default checks prove that the two `Math.acos` results for the latitude and guarded quotient examples are nonnegative. For the two differences of angles, proving the lower bound of −0.001 radians needs an [explicit runtime accuracy assumption](../numbers.md#inverse-angles-on-a-known-runtime). Use `--inverse-trig-implementation` with a runtime name and version only with independent evidence that the absolute error is at most 2⁻⁴⁰ for sine and cosine in the first quadrant and for their inverses on [0, 1]. The study does not make that assumption.

Other limitations made us rewrite code or drop a claim:

- The study allows a slightly larger upper bound than `Math.PI` for `Math.acos(x)`. The ES pack bounds the result by `Math.PI` on its domain ([#2530](https://github.com/bhouston/verifyscript/issues/2530)).
- A `for` loop with the update `j = i, i += 1` is refused, so we moved `j = i` to the end of the loop ([#2531](https://github.com/bhouston/verifyscript/issues/2531)).
- A parameter default that reads a field of an earlier parameter is refused ([#2532](https://github.com/bhouston/verifyscript/issues/2532)).
- For a called function without a contract, the message says only that its name cannot be found ([#2533](https://github.com/bhouston/verifyscript/issues/2533)).
- An imported arrow function cannot be called, so we declared the vector functions with `function` ([#2215](https://github.com/bhouston/verifyscript/issues/2215)).

## Scope

The contracts cover calculations on single values, small objects and arrays. They do not cover the drawing on the map, the network requests or the state of the layers. Most contracts state a range, a special value or a relation, and not the exact result. The review of VerifyScript finds 8 contracts that allow only one result, and one of these repeats the function body. It finds 114 contracts that allow more than one result, and it cannot decide this for 16.

Several contracts limit the size of the input, for example to angles of at most a million degrees.

`src/verifyscript.test.mjs` tests 68 properties with the generated inputs of VerifyScript, also for functions without a contract. These are tests and not proofs.

We did not run the application and did not call any live service. All inputs on this page are made up. The project asks for Node 24, and we used Node 26. There, 25,776 of its 25,788 tests pass with and without our changes, 8 are skipped, and 4 fail with and without them. The 4 tests measure how much memory V8 allocates.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) compared the same inputs with five settings. Regular checking verified 138 contracts. Modular checking verified 138 contracts. Modular checking with no external aliases verified 138 contracts. Modular checking with stable globals verified 137 contracts. Modular checking with both assumptions verified 138 contracts. The solver reached the time limit on a postcondition in viewCodec.js in the stable-globals run. The study keeps the ordinary check. See [how to interpret these checks](index.md#comparing-check-settings).
