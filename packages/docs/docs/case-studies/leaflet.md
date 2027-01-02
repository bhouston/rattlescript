---
title: Formal Verification of Leaflet
sidebar_label: Leaflet
---

# Formal Verification of Leaflet

[Leaflet](https://github.com/Leaflet/Leaflet) is a library for interactive maps. We verified contracts on **67 of 946 functions and methods** and found that moving the map with a duration of 0 still animates it, and that three unusual inputs give wrong results.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 67 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                67 |                17 |              1 |    46 |         3 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/Leaflet.git
cd Leaflet
npm ci
npm run verify
```

The batch review reproduced all 67 contract proofs.

## Example contract

[`GridLayer`](https://github.com/bhouston/Leaflet/blob/verifyscript-contracts/src/layer/tile/GridLayer.js) calculates which tiles cover the visible pixels. The contract says that the last tile reaches the end of the range, and that no tile after it is needed.

```js
/**
 * The last tile of the given size that contains pixels before `max`.
 * @numeric int
 * @param {number} max
 * @param {number} size
 * @returns {number}
 * @requires Math.abs(max) <= 1e12 && 1 <= size && size <= 100000
 * @ensures ends: (result + 1) * size >= max
 * @ensures closest: result * size < max
 */
function lastTile(max, size) {
  return Math.ceil(max / size) - 1;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                | Affected                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| **A duration of 0 acts like no duration.** `panBy([100, 0], { duration: 0 })` takes 0.25 seconds, and `flyTo` with `duration: 0` takes about two seconds ([known](https://github.com/Leaflet/Leaflet/pull/10758)). | `Map.panBy`, `Map.panTo`, `Map.setView`, `Map.panInside`, `Map.flyTo`, `Map.flyToBounds` |
| **The center of a polygon on one line can be off.** For points on a line from (0, 0) to (0.9, 0.3), the center is (0.5, 0.17) and not the middle. This needs a polygon without an area.                            | `Polygon.getCenter`                                                                      |
| **A position with an infinite coordinate does not equal itself.** `Point.equals` and `Bounds.equals` handle this case. This needs unusual input, such as bounds without a limit to the west.                       | `LatLng.equals`, `LatLngBounds.equals`                                                   |
| **A transformation with a scale of 0 ignores the scale.** The point (1, 2) stays away from the origin. This needs unusual input.                                                                                   | `Transformation.transform`                                                               |

### A duration of 0 still animates the map

**The contract.** The documentation of [`Map.panBy`](https://github.com/bhouston/Leaflet/blob/verifyscript-contracts/src/map/Map.js) calls `duration` the “duration of animated panning, in seconds”. For flights it says that an explicit `duration` takes precedence. So a given duration must be used:

```text
@ensures explicit: implies(duration !== undefined && duration >= 0, result === duration)
Counterexample  duration = 0, $result = 0.25
```

**The error.** The code reads the option with `options.duration || 0.25`, which also replaces 0. `flyTo` uses the automatic duration of the flight in the same way.

```js
map.panBy([100, 0], { duration: 0 }); // moveend after 0.25 seconds
map.flyTo([40, 40], 6, { duration: 0 }); // moveend after 2 seconds
map.flyTo([40, 40], 6, { duration: 0.001 }); // moveend at once
```

**The correct behavior.** The map moves at once. The animation class `PosAnimation` already supports a duration of 0, because it uses `duration ?? 0.25`.

### The center of a polygon on one line is off

**The contract.** A comment in [`polygonCenter`](https://github.com/bhouston/Leaflet/blob/verifyscript-contracts/src/geometry/PolyUtil.js) says that the area is 0 when all points lie on one line, and that the function then takes the middle. A contract for three points on the line y = 3x fails:

```text
@ensures flat: result === 0
Counterexample  p1.x = 0.1, p1.y = 0.30000000000000004, …, $result = -2.7755575615628914e-17
```

**The error.** Rounding makes the area slightly different from 0. The function then divides two rounding errors by each other.

```js
// a map with the CRS SimpleCRS
new Polygon([
  [0, 0],
  [0.1 * 3, 0.1],
  [0.2 * 3, 0.2],
  [0.3 * 3, 0.3],
])
  .addTo(map)
  .getCenter();
// LatLng(0.5, 0.166667)
new Polygon([
  [0, 0],
  [3, 1],
  [6, 2],
  [9, 3],
])
  .addTo(map)
  .getCenter();
// LatLng(4.5, 1.5)
```

**The correct behavior.** The center is (0.45, 0.15), as for the same polygon at ten times the size. A test of the project expects the middle for a polygon without an area.

### An infinite position does not equal itself

**The contract.** `equals` promises `true` for a point “at the same position (within a small margin of error)”.

```text
@ensures same: implies(lat === otherLat && lng === otherLng, result)
Counterexample  lat = -Infinity, …, otherLat = -Infinity, …, $result = false
```

**The error.** [`LatLng.equals`](https://github.com/bhouston/Leaflet/blob/verifyscript-contracts/src/geo/LatLng.js) compares the difference with the margin, and the difference of two infinite numbers is `NaN`.

```js
const position = new LatLng(0, -Infinity);
position.equals(position); // false
const world = new LatLngBounds([
  [-Infinity, -180],
  [Infinity, 180],
]);
world.equals(world); // false
```

**The correct behavior.** Both calls return `true`. Leaflet accepts infinite coordinates and tests that it does.

### A scale of 0 is ignored

**The contract.** [`Transformation.transform`](https://github.com/bhouston/Leaflet/blob/verifyscript-contracts/src/geometry/Transformation.js) returns a transformed point, “optionally multiplied by the given scale”. A scale of 0 must give 0:

```text
@ensures zero: implies(scale === 0, Math.abs(result) === 0)
Counterexample  value = 1.113605710900071e-308, …, scale = 0, $result = 2.0237e-320
```

**The error.** The code sets the default with `scale ||= 1`.

```js
const transformation = new Transformation(2, 5, -1, 10);
transformation.transform(new Point(1, 2), 0); // Point(7, 8)
transformation.transform(new Point(1, 2), 1e-9); // Point(7e-9, 8e-9)
```

**The correct behavior.** The result is (0, 0).

## Suspected bugs

| Suspected bug                                                                                                                                                                                                           | Affected                             | Why we are not sure                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A straight line or a point zooms in when the padding leaves no room.** On a map of 400 by 300 pixels, `fitBounds([[0, 0], [0, 90]], { padding: [0, 200] })` goes to the maximum zoom. A box goes to the minimum zoom. | `Map.getBoundsZoom`, `Map.fitBounds` | A comment and a test expect the minimum zoom, but the maintainer [closed a report](https://github.com/Leaflet/Leaflet/issues/10742) as contrived.             |
| **Padding with a ratio below -0.5 makes bounds grow again.** For bounds from 10 to 20, `pad(-2)` gives 0 to 30.                                                                                                         | `Bounds.pad`, `LatLngBounds.pad`     | The documentation says that negative values retract the bounds, but the maintainer [does not see a problem](https://github.com/Leaflet/Leaflet/issues/10784). |
| **A layer with one zoom level asks for tiles that do not exist.** With `minZoom: 5`, `maxZoom: 5` and `detectRetina: true`, a high-resolution screen loads tiles of zoom 6.                                             | `TileLayer.getTileUrl`               | The maintainer [closed a report](https://github.com/Leaflet/Leaflet/issues/10745) as contrived.                                                               |
| **The zoom levels of a grid layer have no stacking order.** The code calculates `z-index` from `maxZoom`, which is undefined by default, so the style stays empty.                                                      | `GridLayer`                          | We did not find a case where a wrong tile is visible.                                                                                                         |
| **The distance to a latitude beyond a pole can be `NaN`.** This happens from (100, 0) to (80, 180).                                                                                                                     | `LatLng.distanceTo`                  | Leaflet accepts the latitude 100, but no such place exists.                                                                                                   |
| **Bounds around a pole are far too wide.** `new LatLng(90, 0).toBounds(1000)` has longitudes of ±73,353,009,022,433.                                                                                                    | `LatLng.toBounds`                    | The documentation does not mention the poles, and no longitude is correct there.                                                                              |
| **A pinch that starts with both pointers on one spot has no valid scale.** The code divides by their first distance, which is 0.                                                                                        | `PinchZoomHandler`                   | We did not produce this case with real pointers.                                                                                                              |

## Why coverage stops here

Most of Leaflet consists of classes with options. Their common base class reads the options that a subclass inherits before its constructor sets them. VerifyScript refuses every method of such a class, so this blocks 633 functions. The points and bounds have another blocker. `new Point(point)` returns the same object, and VerifyScript does not know the instances of a class whose constructor returns a value.

We moved calculations out of these methods into small functions in the same file, and the methods use them. Support for these two kinds of constructors would extend coverage the most. Many of the methods also use the DOM, callbacks or other objects, so it would not be enough for all of them.

| Limitation                                                                                       | Functions | Example                               | Issue                                                                                                                        |
| ------------------------------------------------------------------------------------------------ | --------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A class whose base class reads inherited options before the constructor sets them                | 633       | `Map.setView`                         | [#2047](https://github.com/bhouston/verifyscript/issues/2047)                                                                |
| A callback, or a function inside or returned by another function                                 | 81        | `throttle`                            | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| A class whose constructor can return an existing object, such as `Point`, `Bounds` and `LatLng`  | 72        | `Point.add`                           | [#1839](https://github.com/bhouston/verifyscript/issues/1839)                                                                |
| DOM elements, events and other browser objects                                                   | 35        | `DomUtil.setPosition`                 | [#1637](https://github.com/bhouston/verifyscript/issues/1637)                                                                |
| A static method that uses `this` or `super`                                                      | 15        | `CRS.latLngToPoint`                   | [#1840](https://github.com/bhouston/verifyscript/issues/1840)                                                                |
| An array of class instances or of arrays                                                         | 13        | `LineUtil.simplify`                   | [#1842](https://github.com/bhouston/verifyscript/issues/1842), [#1843](https://github.com/bhouston/verifyscript/issues/1843) |
| Parameters and results with union types, type predicates, index types or types from another file | 12        | `asFeature`                           | [#1844](https://github.com/bhouston/verifyscript/issues/1844)                                                                |
| A method in an object literal                                                                    | 6         | `SphericalMercatorProjection.project` | [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                |
| Module state that a function changes                                                             | 4         | `Util.stamp`                          | [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                |
| A regular expression in a private constant                                                       | 4         | `Util.template`                       | [#1493](https://github.com/bhouston/verifyscript/issues/1493)                                                                |
| An inconclusive proof about a rounded product or a sum of products                               | 2         | `haversineDistance`                   |                                                                                                                              |
| A power with a variable exponent                                                                 | 1         | `Util.formatNum`                      | [#1657](https://github.com/bhouston/verifyscript/issues/1657)                                                                |
| An empty function without a result to promise                                                    | 1         | `removedFn`                           | By design                                                                                                                    |

Each function counts once, under the first cause.

Other limitations made us rewrite code or drop a claim:

- `2 ** zoom` is unsupported, but `Math.pow(2, zoom)` verifies ([#1657](https://github.com/bhouston/verifyscript/issues/1657)).
- `Math.LN2` ([#1845](https://github.com/bhouston/verifyscript/issues/1845)), a unary plus on text ([#1846](https://github.com/bhouston/verifyscript/issues/1846)) and `%` with a variable divisor of decimal numbers ([#1848](https://github.com/bhouston/verifyscript/issues/1848)) are unsupported.
- The middle of a range is undecided as `(min + max) / 2` and verifies as `(min + max) * 0.5` ([#1849](https://github.com/bhouston/verifyscript/issues/1849)).
- Proofs are undecided for the quotient of two equal numbers ([#1851](https://github.com/bhouston/verifyscript/issues/1851)), for a lower limit of a length ([#1855](https://github.com/bhouston/verifyscript/issues/1855)), for the end of a movement back to a limit ([#1865](https://github.com/bhouston/verifyscript/issues/1865)) and for `Math.round` of a quotient ([#1850](https://github.com/bhouston/verifyscript/issues/1850)).
- A function cannot use a namespace import with `--isolated` ([#1875](https://github.com/bhouston/verifyscript/issues/1875)).
- A contract with a name, such as `@ensures zero: …`, is refused in a function that another checked file imports ([#1679](https://github.com/bhouston/verifyscript/issues/1679)).

## Scope

The contracts cover calculations that the public methods use: points, bounds, line clipping, transformations, scales and zoom levels, tile ranges, animation times, and the positions of popups, overlays and icons. They do not cover the methods as a whole.

`@numeric int` marks a function whose contract covers whole pixels or tiles only. Leaflet also uses these functions with fractions of a pixel. Several contracts state a range or a special value and not the exact result, such as the ones for distances and easing.

The counterexamples above come from contracts on such calculations. Where a function on the branch has a contract, a `@requires` clause excludes the input. We confirmed every bug by calling the original code, in a browser where it needs one.

All 1,611 tests of the project pass with and without our changes, in Chromium with hardware rendering.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 67 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. The modular run split the files into two groups of 16. Peak resident memory fell from 2,474 MiB to 1,651 MiB. The [repeat check](https://github.com/bhouston/verifyscript/actions/runs/53263646312) confirmed the modular default. See [how to interpret these checks](index.md#comparing-check-settings).
