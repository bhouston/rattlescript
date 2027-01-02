---
title: Formal Verification of Turf
sidebar_label: Turf
---

# Formal Verification of Turf

[Turf](https://github.com/Turfjs/turf) is a library for spatial analysis of GeoJSON data, with one package for each operation. We previously verified contracts on **66 of 773 functions and methods** and found that mean directions to the west and south are wrong, that reducers skip items, and that a second search for the nearest point returns the distance of the first one.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 66 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   36 |                20 |                15 |             18 |    15 |         8 |      10 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/turf.git
cd turf
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced 56 of the 66 contract proofs and left 10 unmatched.

## Example contract

[`bitCode`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-bbox-clip/lib/lineclip.ts) tells on which sides of a box a point lies, for the clipping of lines and polygons. The contract says that the code is 0 exactly for the points inside the box or on its edge.

```ts
/**
 * @requires p.length >= 2 && bbox.length >= 4
 * @requires p.every((x) => !Number.isNaN(x)) && bbox.every((x) => !Number.isNaN(x))
 * @ensures 0 <= result && result <= 10
 * @ensures (result === 0) === (bbox[0] <= p[0] && p[0] <= bbox[2] && bbox[1] <= p[1] && p[1] <= bbox[3])
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                  | Affected                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Lines to the west or south get a wrong mean direction.** A planar line due west has the bearing −270, and a line due south has the bearing 0, which is north. ([known](https://github.com/Turfjs/turf/issues/3218))                                | `directionalMean`                                 |
| **Distances with an odd `p` are zero or `NaN`.** `pNormDistance(point([1, 0]), point([0, 1]), 3)` returns 0. ([known](https://github.com/Turfjs/turf/pull/3198))                                                                                     | `pNormDistance`, `distanceWeight`, `moranIndex`   |
| **Reducers without an initial value skip items.** `lineReduce` never calls the callback for a `MultiLineString` with three lines, and returns the last line.                                                                                         | `lineReduce`, `geomReduce`                        |
| **A second search returns the old distance.** The function writes `dist` into the points of its caller, and the next call with these points keeps that value. ([known](https://github.com/Turfjs/turf/pull/3197))                                    | `nearestPointToLine`                              |
| **Weights cancel out in the median center.** A point with the weight 100 has the same effect as a point with the weight 1. ([known](https://github.com/Turfjs/turf/pull/3199))                                                                       | `centerMedian`                                    |
| **Interpolation gives `NaN` at a data point.** A grid point at the place of a known value has no value. ([known](https://github.com/Turfjs/turf/issues/1601))                                                                                        | `interpolate`                                     |
| **A border point of a cluster counts as core.** For four points in a row and `minPoints: 3`, one end is `"edge"` and the other end is `"core"`. ([known](https://github.com/Turfjs/turf/pull/3195))                                                  | `clustersDbscan`                                  |
| **A point at a vertex is not on the line.** A `MultiPoint` with one point at a middle vertex and one point outside does not cross the line. ([known](https://github.com/Turfjs/turf/pull/3249))                                                      | `booleanCrosses`                                  |
| **A comparison of several lines with several points throws.** One line and two points are enough. ([known](https://github.com/Turfjs/turf/pull/3189))                                                                                                | `booleanTouches`                                  |
| **A convex polygon is concave in one direction.** A square with one more vertex on an edge gives `true`, and `false` with its ring in reverse. ([known](https://github.com/Turfjs/turf/pull/3245))                                                   | `booleanConcave`                                  |
| **The ellipse around a tall group of points throws an error.** The points `[0, 2]`, `[0, -2]`, `[1, 0]` and `[-1, 0]` give “xSemiAxis is required”. The same points with x and y exchanged work. ([known](https://github.com/Turfjs/turf/pull/3247)) | `standardDeviationalEllipse`                      |
| **A point with the weight 0 counts with the weight 1.** One far point with the weight 0 makes an axis of the ellipse 19 degrees long. With the weight `1e-12` it is 2 degrees. ([known](https://github.com/Turfjs/turf/pull/3200))                   | `standardDeviationalEllipse`                      |
| **Reversed chunks reverse the line of the caller.** After a call with `reverse: true`, the coordinates of the input are in the other order. ([known](https://github.com/Turfjs/turf/pull/3238))                                                      | `lineChunk`                                       |
| **A reused options object carries results over.** The second polygon gets the properties of the first one, and 50 points get the number of clusters of an earlier call with 2 points.                                                                | `polygonToLine`, `clustersKmeans`                 |
| **A rotation limit of 0 still turns the line.** The function calculates the direction of the previous part with the tangent where it needs the arctangent. ([known](https://github.com/Turfjs/turf/issues/2893))                                     | `randomLineString`                                |
| **Negative indexes fail for a `MultiPolygon`.** `findSegment` returns a line without coordinates, and `findPoint` throws an error. This needs a negative index. ([known](https://github.com/Turfjs/turf/pull/3256))                                  | `findSegment`, `findPoint`                        |
| **A repeated point turns coordinates into `NaN`.** This needs two equal points in a row. ([known](https://github.com/Turfjs/turf/issues/1946))                                                                                                       | `lineOffset`                                      |
| **A repeated point makes a line meet points far away.** `[0, 5]` is not disjoint from the line `[[0, 0], [0, 0], [1, 0]]`. This needs two equal points in a row. ([known](https://github.com/Turfjs/turf/pull/3227))                                 | `booleanDisjoint`, `booleanIntersects`            |
| **A box with heights is read as a flat box.** A point in the middle of a polygon with such a `bbox` is outside. This needs a `bbox` member with six numbers. ([known](https://github.com/Turfjs/turf/pull/3215))                                     | `booleanPointInPolygon`, `center`, `geojsonRbush` |
| **A sample that is larger than the collection loses items.** A sample of 3 from 2 points has 1 point. This needs a number above the size of the collection. ([known](https://github.com/Turfjs/turf/pull/3246))                                      | `sample`                                          |
| **The distance with `p = Infinity` is 1.** The documentation allows this value, and the distance from `[0, 0]` to `[3, 4]` is 4. This needs an infinite `p`. ([known](https://github.com/Turfjs/turf/pull/3198))                                     | `pNormDistance`, `distanceWeight`, `moranIndex`   |

### Lines to the west or south get a wrong mean direction

**The contract.** The documentation measures `cartesianAngle` from due east, counterclockwise. The angle has to lie between −180 and 180, because [`bearingToCartesian`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-directional-mean/index.ts) in the same file expects and returns that range.

**The error.** VerifyScript refutes the range for the second quadrant, where an angle of 96 becomes 276. It also refutes the direction for a cosine of zero and a negative sine, which is due south.

```js
const mean = (end) => directionalMean(featureCollection([lineString([[0, 0], end])]), { planar: true }).properties;

mean([-1, 0]); // cartesianAngle 360, bearingAngle -270
mean([0, -1]); // cartesianAngle 90, bearingAngle 0
mean([-1, 1]); // cartesianAngle 315, bearingAngle -225
```

**The correct behavior.** The three lines have the angles 180, −90 and 135, and the bearings −90, 180 and −45.

### Distances with an odd `p` are zero or `NaN`

**The contract.** [`pNormDistance`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-distance-weight/index.ts) calculates the Minkowski distance for any `p` from 1. The sum below the root must not be negative.

**The error.** VerifyScript gives two points with the sum −0.369. The function raises the differences to the power `p` without their absolute values, so negative differences subtract from the sum.

```js
pNormDistance(point([0, 0]), point([1, 1]), 3); // NaN
pNormDistance(point([1, 1]), point([0, 0]), 3); // 1.26
pNormDistance(point([1, 0]), point([0, 1]), 3); // 0
```

**The correct behavior.** All three calls return about 1.26.

### Reducers without an initial value skip items

**The contract.** The documentation of [`lineReduce` and `geomReduce`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-meta/index.ts) says that the first call receives the first two items if there is no initial value. The callback has to run for every item except the first.

**The error.** VerifyScript refutes this for the second line of a feature. Both functions recognize the first item by the index of its feature, which all lines of a `MultiLineString` share.

```js
const lines = multiLineString([
  [
    [0, 0],
    [1, 1],
  ],
  [
    [2, 2],
    [3, 3],
  ],
  [
    [4, 4],
    [5, 5],
  ],
]);
let calls = 0;
lineReduce(lines, (previous) => {
  calls++;
  return previous;
}); // the last line
calls; // 0
```

**The correct behavior.** The callback runs twice, and the result is the first line. `segmentReduce`, `flattenReduce` and `coordReduce` work this way.

### A second search returns the old distance

**The contract.** The documentation of [`nearestPointToLine`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-nearest-point-to-line/index.ts) says that the returned point has a `dist` property with its distance to the line.

**The error.** VerifyScript refutes this for a point that already has the property. The function puts the new distance first and the properties of the point over it. A comment lists this order, so a property of the caller may win on purpose. But the function also writes the result into the input, so its own earlier result wins too.

```js
const points = featureCollection([point([0, 0]), point([5, 5])]);
nearestPointToLine(
  points,
  lineString([
    [1, 1],
    [-1, 1],
  ]),
).properties.dist; // 111.21
nearestPointToLine(
  points,
  lineString([
    [1, 2],
    [-1, 2],
  ]),
).properties.dist; // 111.21
```

**The correct behavior.** The second call returns 222.42, as it does for new points.

### Weights cancel out in the median center

**The contract.** The documentation of [`centerMedian`](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-center-median/index.ts) says that the center can be weighted. At the same distance, a point with a larger weight needs a larger share in the next candidate.

**The error.** VerifyScript refutes this for the weights 3.06 and 49 at the distance 3. The share is the weight divided by the product of weight and distance, so the weight disappears.

```js
const center = (w) =>
  centerMedian(
    featureCollection([
      point([0, 0], { w: 1 }),
      point([10, 0], { w: 1 }),
      point([5, 4], { w: 1 }),
      point([5, 9], { w }),
    ]),
    { weight: 'w', counter: 50 },
  ).geometry.coordinates;

center(1); // about [5, 4]
center(100); // about [5, 4]
```

**The correct behavior.** The weight 100 is larger than the other weights together, so the center moves to `[5, 9]`.

## Suspected bugs

| Suspected bug                                                                                                                                                         | Affected                     | Why we are not sure                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Two crossing lines give the same kink twice.** The lines `[[0, 0], [2, 2]]` and `[[0, 2], [2, 0]]` in one `MultiLineString` give two points at `[1, 1]`.            | `kinks`                      | A test of the project expects a repeated point.                                                             |
| **The major axis of a wide ellipse is the shorter one.** The points `[2, 0]`, `[-2, 0]`, `[0, 1]` and `[0, -1]` give 1 for `semiMajorAxis` and 2 for `semiMinorAxis`. | `standardDeviationalEllipse` | The documentation does not explain the two properties. The names may describe the axes before the rotation. |
| **A negative angle stays negative in degrees.** `radiansToDegrees(-1)` returns −57.3. The documentation gives a result between 0 and 360.                             | `radiansToDegrees`           | Other functions of Turf use the negative result, so the documentation may be wrong.                         |

## Why coverage stops here

Almost every public function of Turf takes GeoJSON objects. Positions, lines and polygons are arrays of arrays, and most parameters accept a feature or a geometry. VerifyScript supports neither yet, so the contracts cover the helpers that work with single positions and numbers. Support for arrays of arrays would extend coverage the most.

The table lists all 707 functions that are not verified. Each counts once, under the first blocker that VerifyScript reports. The 290 callbacks and local functions count with the function around them.

| Limitation                                                                                       | Functions | Example             | Issue                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------ | --------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arrays of arrays, and arrays of objects that hold arrays                                         | 152       | `lineString`        | [#1896](https://github.com/bhouston/verifyscript/issues/1896), [#1716](https://github.com/bhouston/verifyscript/issues/1716), [#1844](https://github.com/bhouston/verifyscript/issues/1844)                                                                                                                             |
| GeoJSON objects as parameters, and unions of them without a tag                                  | 119       | `bbox`              | [#654](https://github.com/bhouston/verifyscript/issues/654)                                                                                                                                                                                                                                                             |
| Classes that hold arrays of objects, that other functions change or that call imported functions | 94        | `EdgeRing.push`     | [#598](https://github.com/bhouston/verifyscript/issues/598), [#1663](https://github.com/bhouston/verifyscript/issues/1663), [#1901](https://github.com/bhouston/verifyscript/issues/1901), [#1902](https://github.com/bhouston/verifyscript/issues/1902), [#1907](https://github.com/bhouston/verifyscript/issues/1907) |
| An options parameter with the default `{}`                                                       | 79        | `along`             | [#1897](https://github.com/bhouston/verifyscript/issues/1897)                                                                                                                                                                                                                                                           |
| Type parameters in a union, as in `G \| Feature<G>`                                              | 65        | `getGeom`           | [#1898](https://github.com/bhouston/verifyscript/issues/1898)                                                                                                                                                                                                                                                           |
| Changing an object or array in place, and some loops and declarations                            | 44        | `truncateCoords`    | [#1628](https://github.com/bhouston/verifyscript/issues/1628), [#1900](https://github.com/bhouston/verifyscript/issues/1900), [#1903](https://github.com/bhouston/verifyscript/issues/1903)                                                                                                                             |
| Functions with a `@ts-expect-error` comment, and their callers                                   | 43        | `coordReduce`       | [#1659](https://github.com/bhouston/verifyscript/issues/1659)                                                                                                                                                                                                                                                           |
| Functions that call or pass a function                                                           | 33        | `featureEach`       | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                             |
| Values of the type `any`, and objects with free keys                                             | 31        | `isNumber`          | [#1655](https://github.com/bhouston/verifyscript/issues/1655)                                                                                                                                                                                                                                                           |
| The remainder of a number with a fraction, as in `bearing % 360`                                 | 13        | `degreesToRadians`  | [#1425](https://github.com/bhouston/verifyscript/issues/1425)                                                                                                                                                                                                                                                           |
| Formulas with quotients, squares, roots and tangents                                             | 12        | `convertToMercator` | [#1643](https://github.com/bhouston/verifyscript/issues/1643), [#1904](https://github.com/bhouston/verifyscript/issues/1904), [#1906](https://github.com/bhouston/verifyscript/issues/1906)                                                                                                                             |
| The type of a GeoJSON box, a union of two tuples                                                 | 11        | `square`            | [#1895](https://github.com/bhouston/verifyscript/issues/1895)                                                                                                                                                                                                                                                           |
| Imported packages without contracts                                                              | 7         | `difference`        | By design                                                                                                                                                                                                                                                                                                               |
| A table of factors that the module exports                                                       | 4         | `lengthToRadians`   | By design                                                                                                                                                                                                                                                                                                               |

Imported packages need a contract before a function can rely on them. The table of factors is exported and not frozen, so other code could change it.

Two more limitations changed our work. A wrong type in a JSDoc comment replaces the TypeScript type, so the branch corrects the comment of `crossProduct` ([#1899](https://github.com/bhouston/verifyscript/issues/1899)). The text of a number is supported only for safe integers, so the contracts for the keys and labels of positions and nodes cover only those ([#1577](https://github.com/bhouston/verifyscript/issues/1577)).

## Scope

We tried every function in the `index.ts` and `lib` files of the packages, without benchmarks, tests and type tests. The contracts cover the comparison of positions and boxes, the position of a point relative to a line, vector helpers, the interpolation of contour lines, Bézier weights, the order of events in the sweep line, costs in the path search and random positions.

Some of this code comes from other projects. The branch checks parts of the copies of [lineclip](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-bbox-clip/lib/lineclip.ts), [javascript-astar](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-shortest-path/lib/javascript-astar.ts), [simplify](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-simplify/lib/simplify.ts), [sweepline-intersections](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-line-intersect/lib/sweeplineIntersections.ts), [simplepolygon](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-unkink-polygon/lib/simplepolygon.ts) and a [spline](https://github.com/bhouston/turf/blob/verifyscript-contracts/packages/turf-bezier-spline/lib/spline.ts).

The branch moves a few local functions to the top level, returns new values directly and gives private functions wider parameter types. In `turf-meta`, it replaces the comments that hide type errors by casts to `any`, and VerifyScript trusts these casts. The tests of the project give the same results before and after these changes: 2552 of 2556 pass. The other four differ in the last digits on the Node version that we used.

Many contracts state a formula or a part of the behavior. A `@requires` that is narrower than the documentation names a known limit, such as a segment of zero length in `booleanDisjoint`. We noticed most of the bugs while we read the code to write its contracts. VerifyScript cannot check these functions as a whole, so each contract describes the calculation in question on a small model with single numbers. VerifyScript refuted it, and we confirmed the bug by calling the original function.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 56 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 36 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
