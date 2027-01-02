---
title: Formal Verification of God's Eye View
sidebar_label: God's Eye View
---

# Formal Verification of God's Eye View

[God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) is a web application that shows live public data feeds on a 3D globe. We used VerifyScript to formally check contracts on **138 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/gods-eye-view.git
cd gods-eye-view
npm ci
npm run verify
```

## Example contract

A search in the [rail timetable](https://github.com/bhouston/gods-eye-view/blob/verifyscript-case-study/src/data/railSchedule.js) finds the runs that can be active at a time. The start times are sorted. The contract says that the run before the result starts at or before this time, and that the run at the result starts later.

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

**The contract.** ADS-B sends a position in two halves, an even and an odd message. Each decoded latitude must lie between −90° and 90°. The study checks this property on [`globalLatitude`](https://github.com/bhouston/gods-eye-view/blob/verifyscript-case-study/src/sdr/adsbDecoder.js), the calculation extracted from `decodeGlobalCpr`.

```text
@ensures latitude: -90 <= result && result <= 90
```

VerifyScript reports an abstract counterexample. The contract of `positiveModulo` bounds its result but leaves several values possible, so the solver's exact numbers may differ from an execution. For a concrete example, use an even frame with encoded latitude 36825 and an odd frame with 114855, received one millisecond earlier. Both longitudes can be zero. The original decoder computes a latitude index of −36. The helper call `globalLatitude(-36, 60, 36825)` gives 145.6857°, the same result as the original calculation.

**The error.** The code subtracts 360 from a latitude of 270 or more, but accepts a latitude between 90 and 270. We called the original code with made-up messages that have correct checksums. The first two messages do not belong together. The next messages come from 10.5° north, 20.5° east.

| Messages                                | Latitude after them | Rejected positions |
| --------------------------------------- | ------------------- | ------------------ |
| The pair that does not belong together  | 145.6857            | 0                  |
| First, second and third correct message | 145.6857            | 2                  |
| Fourth correct message                  | 10.5000             | 2                  |

Without the first pair, the second correct message already gives 10.5000. The application does not draw a latitude outside the globe, so it shows no position in this time.

**The correct behavior.** The decoder ignores such a pair, as the two sibling functions do. `decodeLocalCpr` and the decoder for surface positions return `null` for a latitude outside -90 to 90.

### A train stays active after its arrival

**The contract.** The documentation of `activeTrips` in [`railSchedule.js`](https://github.com/bhouston/gods-eye-view/blob/verifyscript-case-study/src/data/railSchedule.js) says that a trip runs “from the departure at the first stop to the arrival at the last, shifted by realtime delays”. A property with generated timetables compares this with the stop times of `tripStops` and fails:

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

The command reports 136 verified declarations and two diagnostics. One concerns the return type in `geoDistance.js`. The other gives an [abstract model for the latitude failure](#a-decoded-latitude-can-be-outside-the-globe) in `globalLatitude`.

The study checks calculations on small inputs and excludes map rendering, live requests and layer state. For two differences of inverse angles, a lower bound of −0.001 radians needs an [explicit runtime accuracy assumption](../numbers.md#inverse-angles-on-a-known-runtime) ([#2551](https://github.com/bhouston/verifyscript/issues/2551)). The default proofs do not make this assumption.
