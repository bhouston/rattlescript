---
title: Formal Verification of OpenLayers
sidebar_label: OpenLayers
---

# Formal Verification of OpenLayers

[OpenLayers](https://github.com/openlayers/openlayers) shows interactive maps on web pages and reads many geographic file formats. We used VerifyScript to formally check contracts on **406 functions and methods** and found **11 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/openlayers.git
cd openlayers
npm ci
npm run verify
```

## Example contract

[`wrap`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/math.js) brings a number into a range, for example a longitude into the range from -180 to 180. The contract says that the result is in the range, and that a number that is already there stays the same.

```js
/**
 * Wraps a number between some minimum and maximum values.
 * @param {number} n The number to wrap.
 * @param {number} min The minimum of the range (inclusive).
 * @param {number} max The maximum of the range (exclusive).
 * @return {number} The wrapped number.
 * @numeric int
 * @requires Math.abs(n) <= 40000000 && Math.abs(min) <= 40000000 && Math.abs(max) <= 40000000 && min < max
 * @ensures min <= result && result < max
 * @ensures implies(min <= n && n < max, result === n)
 */
export function wrap(n, min, max) {
  if (n >= min && n < max) {
    return n;
  }
  const range = max - min;
  return ((((n - min) % range) + range) % range) + min;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                         | Affected                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **The distance to a circle is measured to its center.** For a circle with radius 10 at (0, 0) and a point at (16, 0), the closest point to (12, 0) is the point, although the circle is closer.                             | `GeometryCollection.getClosestPoint`, `VectorSource.getClosestFeatureToCoordinate` |
| **The interior point of a polygon can lie outside it.** This happens when a horizontal edge has the same y as the center of the extent.                                                                                     | `Polygon.getInteriorPoint`, `MultiPolygon.getInteriorPoints`                       |
| **Simplifying a polygon with heights and a tolerance of 0 gives only `NaN`.** A polygon without heights and a line with heights keep their coordinates.                                                                     | `Polygon.simplify`, `MultiPolygon.simplify`                                        |
| **Setting the padding moves the content of a rotated map.** In a map without rotation, the content stays in place.                                                                                                          | `View.padding`                                                                     |
| **A projection in radians has the wrong length of a unit.** One radian on the sphere is 6,370,997 meters, and the result is 1,013,975.66.                                                                                   | `Projection.getMetersPerUnit`                                                      |
| **The altitude modes of the IGC format are swapped.** The mode for GPS gives the pressure altitude, and the mode for the barometer gives the GPS altitude ([known](https://github.com/openlayers/openlayers/issues/17829)). | `IGC.readFeature`, `IGC.readFeatures`                                              |
| **An IGC file is read with the columns of the file before it.** After a file with extra digits for the position, a file without them gives `NaN` ([known](https://github.com/openlayers/openlayers/issues/17825)).          | `IGC.readFeature`, `IGC.readFeatures`                                              |
| **Reading the same TopoJSON object twice gives other coordinates.** The first call changes the object ([known](https://github.com/openlayers/openlayers/issues/17828)).                                                     | `TopoJSON.readFeatures`                                                            |
| **A small number in a WebGL style stops the layer.** The factor 0.0000001 becomes `1e-7.0` in the shader, which does not compile. This needs a number below 0.000001.                                                       | `numberToGlsl`                                                                     |
| **A polyline with a factor of 10,000,000 comes back with other coordinates.** This needs an unusually large factor. The usual one is 100,000.                                                                               | `Polyline.writeGeometry`, `Polyline.writeFeature`, `Polyline.writeFeatures`        |
| **Texts that only start with a boolean are read as one.** `10` and `trueish` give `true`, and `20` gives `false`. This needs an invalid file.                                                                               | `KML.readFeature`, `KML.readFeatures`, `WMSCapabilities.read`                      |

### The interior point of a polygon lies outside

**The contract.** [`Polygon.getInteriorPoint`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/geom/Polygon.js) returns “an interior point of the polygon”, with the length of the horizontal line through it. The code calculates where that line crosses each edge. A contract for one crossing fails:

```text
@ensures !Number.isNaN(result)
Counterexample  y = 1, x1 = 1, y1 = 1, x2 = 1, y2 = 1, $result = NaN
```

**The error.** For a horizontal edge at the height of the line, [`getInteriorPointOfArray`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/geom/flat/interiorpoint.js) divides 0 by 0. The `NaN` stays in the sorted list of crossings, so no part of the line is accepted. The code then takes the center of the extent, which does not have to be inside.

```js
const polygon = new Polygon([
  [
    [0, 4],
    [0, 0],
    [4, 0],
    [4, 2],
    [1, 2],
    [1, 4],
    [0, 4],
  ],
]);
polygon.getInteriorPoint().getCoordinates(); // [2, 2, -Infinity]
polygon.intersectsCoordinate([2, 2]); // false
```

**The correct behavior.** A point inside the polygon, such as (0.5, 2). With a height of 4.1 in place of 4, the result is (0.5, 2.05) with a length of 1.

### The distance to a circle is measured to its center

**The contract.** `getClosestPoint` returns “the closest point of the geometry to the passed point”. A collection compares the squared distances that its parts report. A point on a circle must report 0:

```text
@requires x === radius
@ensures result === 0
Counterexample  x = 1, radius = 1, $result = 1
```

**The error.** [`Circle.closestPointXY`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/geom/Circle.js) finds the right point on the circle, but it returns the squared distance to the center. Every other geometry returns the distance to the point that it found.

```js
const circle = new Circle([0, 0], 10);
const point = new Point([16, 0]);
circle.getClosestPoint([12, 0]); // [10, 0]
new GeometryCollection([point, circle]).getClosestPoint([12, 0]); // [16, 0]
```

**The correct behavior.** The collection returns (10, 0), at a distance of 2. The point at (16, 0) is at a distance of 4. A vector source with these two features also returns the wrong one as the closest feature.

### Simplifying a polygon with heights gives only NaN

**The contract.** `simplify` takes a tolerance and returns a simplified geometry. A polygon is rounded to a grid with the size of the tolerance. The rounding must give a number:

```text
@requires 0 <= tolerance
@ensures !Number.isNaN(result)
Counterexample  value = 5e-324, tolerance = 0, $result = NaN
```

**The error.** [`snap`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/geom/flat/simplify.js) calculates `tolerance * Math.round(value / tolerance)`, which is 0 times infinity for a tolerance of 0.

```js
const ring = [
  [0, 0, 5],
  [10, 0, 5],
  [10, 10, 5],
  [0, 0, 5],
];
new Polygon([ring]).simplify(0).getCoordinates();
// [[[NaN, NaN], [NaN, NaN], [NaN, NaN], [NaN, NaN]]]
new LineString(ring).simplify(0).getCoordinates();
// [[0, 0], [10, 0], [10, 10], [0, 0]]
```

**The correct behavior.** The coordinates stay as they are, as for a line, or for a polygon without heights.

### Setting the padding moves the content of a rotated map

**The contract.** The setter of [`View.padding`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/View.js) moves the center of the view by the same distance as the padding, so that the content stays in place. The two movements must cancel for every rotation:

```text
@requires -1 <= cosAngle && cosAngle <= 1
@ensures result === 0
Counterexample  left = 2.0722615e-317, cosAngle = 0, $result = 1.036131e-317
```

**The error.** The setter moves the center along the axes of the map, and [the state of the view](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/View.js) moves it back along the rotated axes.

```js
const view = new View({ center: [0, 0], resolution: 1, rotation: Math.PI / 2 });
view.setViewportSize([200, 100]);
view.padding = [0, 0, 0, 100];
view.getState().center; // [50, -50]
```

**The correct behavior.** The center of the visible map stays at (0, 0), as it does with a rotation of 0.

### A small number in a WebGL style stops the layer

**The contract.** [`numberToGlsl`](https://github.com/bhouston/openlayers/blob/verifyscript-case-study/src/ol/expr/gpu.js) writes a number as text for a shader, always with a decimal point. VerifyScript asks for a whole number, because other numbers can have an exponent:

```text
Number to string conversion requires a safe integer
Counterexample  v = 0.31678509632022506
```

**The error.** The code adds `.0` if the text has no point. JavaScript writes numbers below 0.000001 with an exponent, so 0.0000001 becomes `1e-7.0`.

```js
new WebGLVectorLayer({
  source,
  style: {
    'circle-radius': ['*', ['get', 'population'], 0.0000001],
    'circle-fill-color': 'red',
  },
});
// Fragment shader compilation failed: ERROR: 0:177: '.0' : syntax error
```

**The correct behavior.** The layer draws the circles, as it does with a factor of 0.000001. `1e-7` is a valid number in a shader without the added `.0`.

## Suspected bugs

| Suspected bug                                                                                                                                                  | Affected                                                                          | Why we are not sure                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A repeated point breaks the offset of a line.** The points (0, 0), (10, 0), (10, 0), (20, 0) with an offset of 5 give `NaN` for the third point.             | `offsetLineString`                                                                | The function is internal, and a [discussion in the project](https://github.com/openlayers/openlayers/pull/17319) says that drawing removes repeated points first. |
| **A repeated point hides a corner of a line.** The straight part of (0, 0), (10, 0), (10, 0), (10, 10) for a label is the whole line and not the first half.   | `matchingChunk`                                                                   | The function is internal, and the maintainers [expect valid lines](https://github.com/openlayers/openlayers/issues/17749).                                        |
| **The longitude 180 is not wrapped.** `wrapX` keeps (180, 0) and changes (540, 0) to (-180, 0). A comment calls the upper limit exclusive.                     | `wrapX`                                                                           | The function is internal, and both values name the same place.                                                                                                    |
| **Coordinates of different lengths can be equal.** `equals([1, 2], [1, 2, 3])` is `true`, and with the arguments exchanged it is `false`.                      | `equals`                                                                          | The function in `ol/coordinate` is internal and may expect equal lengths.                                                                                         |
| **The tiles below a tile are wrong if the tile size changes.** With tile sizes of 512 and 256, a tile covers 16 tiles of the next level, and the result has 4. | `TileGrid.getTileCoordChildTileRange`, `TileGrid.forEachTileCoordParentTileRange` | The methods are not part of the documented API, and the project does not use them in this case.                                                                   |
| **`upAndDown(1)` is 0.** The documentation promises “the same general behavior” as `inAndOut`, which ends at 1.                                                | `upAndDown`                                                                       | The name and an example of the project use the function to go up and down again.                                                                                  |
| **Adding collections changes other parameters.** `?key=a%26b%3D1` becomes `?key=a&b=1`.                                                                        | `appendCollectionsQueryParam`                                                     | The function is internal, and few addresses contain such a value.                                                                                                 |
| **A range in an address loses its zeros.** `{01-03}` gives 1, 2 and 3.                                                                                         | `expandUrl`                                                                       | The documentation shows only a range of letters, `{a-f}`.                                                                                                         |
| **Parameters are added after the fragment.** `http://x.com/a#frag` becomes `http://x.com/a#frag?k=1`.                                                          | `appendParams`                                                                    | The function is internal, and an address of a map service has no fragment.                                                                                        |

## Why coverage stops here

The command reports 194 verified declarations and 91 diagnostics. Several checks stop at the same read of `paletteTextures_` in `TileLayer.removeHelper`. The verifier cannot establish that the constructor has initialized the field by then. This accounts for many diagnostics outside that file.

The contracts marked `@numeric int` or `{int}` cover whole numbers. OpenLayers also calls `wrap` with fractional degrees. Array operations on stored objects ([#598](https://github.com/bhouston/verifyscript/issues/598)) and the callbacks in `Collection.forEach` ([#491](https://github.com/bhouston/verifyscript/issues/491)) complicate checks on the surrounding collections.
