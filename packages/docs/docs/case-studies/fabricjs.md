---
title: Formal Verification of Fabric.js
sidebar_label: Fabric.js
---

# Formal Verification of Fabric.js

[Fabric.js](https://github.com/fabricjs/fabric.js) draws shapes, text and images on an HTML canvas and lets people move, scale and edit them. We verified contracts on **184 of 2,064 functions and methods** and found 41 bugs. For example, an animation with a duration of 0 ends at `NaN`, a rotated canvas leaves out visible objects, and a filter for resizing shows only a part of the image.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 184 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   60 |               124 |                23 |              9 |   131 |        21 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/fabric.js.git
cd fabric.js
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 184 contract proofs.

## Example contract

[`snapToAngle`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/controls/calc.ts) turns an object to a multiple of its `snapAngle` while a person rotates it. The contract says that the result is the angle itself, or that it is nearer than the threshold.

```ts
/**
 * The angle, snapped to a multiple of snapAngle that is nearer than the threshold
 * @requires Math.abs(angle) <= 1000000 && snapAngle >= 0.001 && snapAngle <= 360 && snapThreshold > 0
 * @ensures near: result === angle || Math.abs(angle - result) < snapThreshold
 */
export function snapToAngle(angle: number, snapAngle: number, snapThreshold: number): number {
  const rightAngleLocked = Math.ceil(angle / snapAngle) * snapAngle;
  const leftAngleLocked = Math.floor(angle / snapAngle) * snapAngle;
  if (Math.abs(angle - leftAngleLocked) < snapThreshold) {
    return leftAngleLocked;
  }
  if (Math.abs(angle - rightAngleLocked) < snapThreshold) {
    return rightAngleLocked;
  }
  return angle;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                          | Affected                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **An animation with a duration of 0 ends at `NaN`.** The rectangle of `rect.animate({ left: 100 }, { duration: 0 })` ends with a `left` of `NaN`, and a color becomes `rgba(NaN,NaN,NaN,NaN)`.                                                                               | `animate`, `animateColor`, `FabricObject.animate`                                                          |
| **Exponential easing starts far below the start value.** `easeOutExpo(0, 0, 100, 1000)` is -200, and `easeInOutExpo(500, 0, 100, 1000)` is -150.                                                                                                                             | `easeOutExpo`, `easeInOutExpo`                                                                             |
| **A rotated canvas leaves out objects that are visible.** With a viewport that is rotated by 45 degrees, a rectangle inside a canvas of 100×100 is not drawn.                                                                                                                | `StaticCanvas.calcViewportBoundaries`, `ObjectGeometry.isOnScreen`                                         |
| **Resizing with `sliceHack` shows only a part of the image.** At half the size, the result has only the top left quarter of the image. This is the filter for the 2D canvas.                                                                                                 | `Resize.sliceByTwo`, `Resize.applyTo2d`                                                                    |
| **Some arcs are exported to SVG as their counterpart.** A counterclockwise arc from 0 to 90 degrees covers three quarters of the circle on the canvas and one quarter in the SVG file. An arc from 90 to 0 degrees is also wrong, and one from 0 to 0 becomes a full circle. | `Circle._toSVG`, `Circle.toSVG`                                                                            |
| **Clicks in mirrored text set the cursor at the wrong place.** With `flipX`, a click in front of the first letter of `abcdef` sets the cursor behind the last one. In a second line, the position is negative.                                                               | `ITextClickBehavior.getSelectionStartFromPointer`                                                          |
| **The blur of the 2D canvas mixes both sides of the image.** At the right edge, the filter also reads pixels of the next row. The right edge of an image with a red left half and a blue right half becomes red in part. In the last row, the edge becomes transparent.      | `Blur.applyTo2d`                                                                                           |
| **Enlarging an image with `lanczos` makes it transparent.** This happens on the 2D canvas with a scale of 2 or 3.                                                                                                                                                            | `Resize.lanczosResize`, `Resize.applyTo2d`                                                                 |
| **Enlarging an image with `bilinear` loses the last rows.** A red image of 100×100 at double size has transparent pixels at the bottom.                                                                                                                                      | `Resize.bilinearFiltering`, `Resize.applyTo2d`                                                             |
| **Reducing an image with `hermite` mixes in pixels that are too far away.** The test for the distance is `w > 1 && w < -1`, which is never true.                                                                                                                             | `Resize.hermiteFastResize`, `Resize.applyTo2d`                                                             |
| **A color matrix with `colorsOnly: false` limits colors too early.** On the 2D canvas, the result is limited to 255 before the part for the opacity is added. A matrix that doubles red and subtracts the opacity makes red black. WebGL keeps it red.                       | `ColorMatrix.applyTo2d`                                                                                    |
| **A group that is rotated changes its size.** After a rotation by 90 degrees and `triggerLayout()`, a group with outlines of the kind `strokeUniform` is 320×80 in place of 320×120.                                                                                         | `Group.triggerLayout`, `getObjectBounds`                                                                   |
| **A wide object that is turned does not count as partly visible.** `isPartiallyOnScreen()` is `false` for a square of 1000×1000 that is rotated by 45 degrees and covers the canvas.                                                                                         | `ObjectGeometry.isPartiallyOnScreen`                                                                       |
| **Moving an object reports a change where there is none.** `sendObjectBackwards(object, true)` returns `true` for an object that does not overlap another one, and nothing moves. `bringObjectForward` and `moveObjectTo` do the same.                                       | `Collection.sendObjectBackwards`, `Collection.bringObjectForward`, `Collection.moveObjectTo`               |
| **`selectWord` selects nothing at the start of the text.** `new IText('hello world').selectWord(0)` gives the selection 0 to 0. From 1 it selects `hello`.                                                                                                                   | `ITextBehavior.selectWord`, `ITextBehavior.searchWordBoundary`                                             |
| **Pasting text at the start of a styled line loses the style.** Inserting `xy` before the red text `abc` gives two letters without a style. One letter gets the red color.                                                                                                   | `ITextBehavior.insertCharStyleObject`, `ITextBehavior.insertChars`                                         |
| **Styles cannot be set or read without an end index.** `setSelectionStyles({ fill: 'red' }, 1)` changes nothing, although the documentation gives the end index a default.                                                                                                   | `StyledText.setSelectionStyles`, `StyledText.getSelectionStyles`                                           |
| **`cleanStyle` spreads a style to the whole text.** If the first letter has `underline: false` and the second one `true`, both are underlined afterwards. An offset or a stroke width of 0 is lost in the same way.                                                          | `StyledText.cleanStyle`                                                                                    |
| **The event `selection:changed` comes before the change.** In the handler for `setSelectionStart(3)`, `selectionStart` is still 0. `selectAll()` fires the event after the change.                                                                                           | `IText.setSelectionStart`, `IText.setSelectionEnd`                                                         |
| **The export to SVG stops if a clip path has its own clip path.** `toSVG()` throws `Cannot read properties of undefined`. The canvas draws such an object.                                                                                                                   | `FabricObject.toSVG`, `FabricObjectSVGExportMixin.getSvgCommons`                                           |
| **A resized image is exported to SVG in the size of the filter's result.** An image of 100×100 with a scale of 0.25 and a `resizeFilter` gets a width of 25 in the file, and the scale makes it smaller again. If the image is cropped, the crop is missing.                 | `FabricImage._toSVG`, `FabricImage.hasCrop`                                                                |
| **An opacity in percent is read as a number.** `opacity="50%"` in an SVG file gives an opacity of 50, and `stop-opacity="50%"` gives a color with an alpha value of 50.                                                                                                      | `loadSVGFromString`, `loadSVGFromURL`                                                                      |
| **A `<use>` element places a scaled element at the wrong position.** With `transform="scale(2)"` on the referenced element, the position (50, 20) of `<use>` becomes (100, 40).                                                                                              | `parseUseDirectives`, `loadSVGFromString`                                                                  |
| **A `<use>` element with a missing target stops all later ones.** `<use href="#missing"/>` in front of a valid `<use>` gives an empty result.                                                                                                                                | `parseUseDirectives`, `loadSVGFromString`                                                                  |
| **CSS rules apply to elements outside of their parent.** The rule `.x rect { fill: red }` also colors a rectangle in a group with another class.                                                                                                                             | `loadSVGFromString`, `doesSomeParentMatch`                                                                 |
| **A colon cuts off a value in a `style` attribute.** `style="font-family:'A:B'"` gives the font `'A`.                                                                                                                                                                        | `parseStyleString`, `loadSVGFromString`                                                                    |
| **The shorthand `font` replaces a later font size.** `style="font:10px Arial;font-size:20px"` gives a size of 10.                                                                                                                                                            | `parseAttributes`, `loadSVGFromString`                                                                     |
| **Hidden SVG elements become visible.** `style="visibility:hidden;display:inline"` gives a visible object, because the second value replaces the first one. The attribute `visibility="hidden"` has no effect at all.                                                        | `parseAttributes`, `loadSVGFromString`                                                                     |
| **The name `constructor` as a color stops the program.** `new Color('constructor')` throws `color.match is not a function`. Every other unknown name gives black. The same text as a fill in an SVG file stops the import.                                                   | `Color`, `loadSVGFromString`                                                                               |
| **A dot of the pencil is not shown while the mouse button is down.** The dot appears when the button is released. The code moves both points apart to make the dot visible, but they are the same object.                                                                    | `PencilBrush._render`, `PencilBrush.onMouseDown`                                                           |
| **The pencil always leaves out the second to last point.** Of the points (0, 0), (50, 0), (100, 0), (100, 50) and (100, 100), `decimatePoints` removes (100, 50) with a distance of 10.                                                                                      | `PencilBrush.decimatePoints`                                                                               |
| **Snapping puts an object with an outline next to the line.** If a rectangle with a stroke width of 10 is resized to a guideline at 213, its edge ends at 212.73.                                                                                                            | `AligningGuidelines.scalingOrResizing`, `collectVerticalPoint`, `collectHorizontalPoint`                   |
| **Resizing a cropped image can move the crop out of the image.** For an image of 100×100 with a crop from 50 to 100 and a `scaleY` of 2, dragging the right edge gives a crop that ends at 116.67.                                                                           | `changeWidthAndScaleToCover`, `changeHeightAndScaleToCover`                                                |
| **Text on a path moves off the path with a large negative offset.** With `pathStartOffset: -400` on a path with a length of 300, the first letter stays at the start and the others follow at 216.                                                                           | `FabricText.measureLine`                                                                                   |
| **`setZoom` gives another zoom in a rotated viewport.** After a rotation by 90 degrees, `setZoom(2)` gives a zoom of 2.236.                                                                                                                                                  | `StaticCanvas.setZoom`, `StaticCanvas.zoomToPoint`                                                         |
| **The background of the selection is too large in a rotated viewport.** With `selectionBackgroundColor` and a viewport that is rotated by 1 radian, the background of a rectangle of 60×40 covers 122×132 pixels in place of about 66×72.                                    | `InteractiveFabricObject.drawSelectionBackground`                                                          |
| **A click changes the anchor of a control.** If a control with the name `ml` gets a `Point` as its `transformAnchorPoint`, a click on the control sets the `x` of this point to the text `right`.                                                                            | `SelectableCanvas._getOriginFromCorner`                                                                    |
| **Converting saved data changes the data.** The wrapper for the old origins removes `originX` and `originY` from its input and keeps the old position. Loading the same data twice moves the object from 100 to 125.                                                         | `originUpdaterWrapper`, `installOriginWrapperUpdater`                                                      |
| **A line and a polygon with a repeated corner are reported as coincident.** The line has no point in common with the polygon.                                                                                                                                                | `Intersection.intersectLinePolygon`, `Intersection.intersectLineLine`, `Intersection.intersectSegmentLine` |
| **The progress of a value is `NaN` if the start equals the end.** An animation from 5 to 5 passes `NaN` as the second argument to `onChange`.                                                                                                                                | `ValueAnimation.calculate`, `ArrayAnimation.calculate`, `animate`                                          |
| **`util.sin` is not exact for -180 degrees.** `util.sin(-Math.PI)` is -1.2246467991473532e-16, and `util.sin(Math.PI)` is 0.                                                                                                                                                 | `sin`                                                                                                      |

### An animation without a duration ends at NaN

**The contract.** [`AnimationBase`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/util/animation/AnimationBase.ts) and the easing functions divide the time that has passed by the duration. The quotient must be a number:

```text
@requires 0 <= timeElapsed && timeElapsed <= duration && duration <= 1000000
@ensures number: !Number.isNaN(result)
Counterexample  timeElapsed = 0, duration = 0, $result = NaN
```

**The error.** With a duration of 0, this is 0 / 0. The end value comes from the easing function, so the object gets `NaN` as its position.

```js
const rect = new Rect({ width: 10, height: 10 });
rect.animate({ left: 100 }, { duration: 0, onComplete: () => console.log(rect.left) }); // NaN
```

**The correct behavior.** The object is at the end value, 100, as it is with a duration of 50.

### Exponential easing jumps below the start

**The contract.** An easing starts at the start value. For a change from 0 to 1, [`easeOutExpo`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/util/animation/easing.ts) has to begin at 0:

```text
@requires 0 <= t && t <= 1
@ensures start: t !== 0 || result === 0
Solver model  t = 0, $result = -2
```

**The error.** The minus sign is in front of the whole sum, `-(Math.pow(2, -10 * t) + 1)`, and not only in front of the power. The value therefore starts two changes below the start value. `easeInOutExpo` has the same mistake in its second half.

```js
util.ease.easeOutExpo(0, 0, 100, 1000); // -200
util.ease.easeOutExpo(500, 0, 100, 1000); // -103.125
util.ease.easeOutExpo(1000, 0, 100, 1000); // 100
util.ease.easeInOutExpo(500, 0, 100, 1000); // -150
```

**The correct behavior.** The first result is 0, as with `easeOutCubic`, and the last one is 50, the middle of the change.

### A rotated canvas leaves out visible objects

**The contract.** [`StaticCanvas.calcViewportBoundaries`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/canvas/StaticCanvas.ts) gives the corners of the visible area. Objects outside of it are not drawn. The lower edge must include every corner of the canvas:

```text
@ensures corner: result >= d * height
Counterexample  width = 1000, height = 1000, b = -10, d = 10, $result = 0
```

**The error.** The code transforms only two opposite corners of the canvas and takes the smallest and largest coordinates. In a rotated viewport, the other two corners reach further. With an angle of 45 degrees, the calculated area has a height of 0.

```js
const canvas = new StaticCanvas(undefined, { width: 100, height: 100 });
const rect = new Rect({
  left: 0,
  top: 30,
  width: 10,
  height: 10,
  strokeWidth: 0,
  originX: 'center',
  originY: 'center',
});
canvas.add(rect);
canvas.setViewportTransform([0.7071, 0.7071, -0.7071, 0.7071, 50, 50]);
rect.isOnScreen(); // false
```

**The correct behavior.** The center of the rectangle is at (28.8, 71.2) on the canvas, so `isOnScreen()` is `true` and the rectangle is drawn.

### A filter for resizing shows a part of the image

**The contract.** [`Resize.sliceByTwo`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/filters/Resize.ts) halves an image in steps. The first step has to read the whole image:

```text
@requires oW >= 1 && oW <= 1000
@ensures wholeImage: result === oW
Counterexample  oW = 1, $result = 0.5
```

**The error.** The code halves the width and the height before the first copy and uses the results for the source as well. The first step reads only the top left quarter.

```js
// image: 100×100, the left half is red and the right half is blue
image.applyFilters([new filters.Resize({ resizeType: 'sliceHack', scaleX: 0.5, scaleY: 0.5 })]);
// pixel (45, 25) of the 50×50 result: [255, 0, 0, 255], which is red
```

**The correct behavior.** The pixel is blue, as with the types `hermite`, `bilinear` and `lanczos`.

### An arc is exported as its counterpart

**The contract.** A circle with a start and an end angle is an arc. An SVG path needs a flag that says whether the arc is longer than half a turn. The flag depends on the direction:

```text
@requires startAngle < endAngle && endAngle < 360
@ensures largeArc: result === (counterClockwise ? (360 - (endAngle - startAngle) > 180 ? 1 : 0) : (endAngle - startAngle > 180 ? 1 : 0))
Counterexample  startAngle = 0, endAngle = 1, counterClockwise = true, $result = 0
```

**The error.** [`Circle._toSVG`](https://github.com/bhouston/fabric.js/blob/verifyscript-contracts/packages/core/src/shapes/Circle.ts) sets the flag from the difference of the angles and ignores `counterClockwise`.

```js
new Circle({
  radius: 50,
  startAngle: 0,
  endAngle: 90,
  counterClockwise: true,
}).toSVG(); // … d="M 50 0 A 50 50 0 0 0 0 50" …
```

**The correct behavior.** The canvas draws three quarters of the circle, which needs the large arc, `A 50 50 0 1 0 0 50`. The exported path draws the other quarter.

## Suspected bugs

| Suspected bug                                                                                                                                                                          | Affected                                                                                     | Why we are not sure                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **The background of text from right to left is exported beside the text.** With `direction: 'rtl'` and `textAlign: 'right'`, the rectangle in the SVG file starts where the text ends. | `TextSVGExportMixin._setSVGTextLineBg`, `FabricText.toSVG`                                   | The documentation calls the property `direction` experimental and not supported yet.         |
| **`scaleToWidth` does not give the width.** A rectangle of 100×100 with a stroke width of 1 has a width of 202 after `scaleToWidth(200)`.                                              | `ObjectGeometry.scaleToWidth`, `ObjectGeometry.scaleToHeight`                                | The tests of the project use a stroke width of 0, so the outline may be left out on purpose. |
| **Snapping of the rotation goes down only.** With a `snapAngle` of 45, 44 degrees become 0, and 46 become 45.                                                                          | `rotationWithSnapping`                                                                       | The documentation says that the threshold is the whole angle by default.                     |
| **`qrDecompose` gives `NaN` for a matrix that removes the width.** `qrDecompose([0, 0, 0, 1, 0, 0])` has a `scaleY` of `NaN`.                                                          | `qrDecompose`                                                                                | Such a matrix has no unique parts, and the objects have a smallest scale.                    |
| **A point beyond the end of a curve is not on it.** `getPointOnPath` continues a curve beyond its end and stops at the end of a line.                                                  | `getPointOnPath`                                                                             | The documentation does not say what happens with a larger distance.                          |
| **Moving an object that is not on the canvas adds it.** `bringObjectForward(other)` puts the object into the list without the event `object:added`.                                    | `Collection.bringObjectForward`, `Collection.sendObjectBackwards`, `Collection.moveObjectTo` | The caller breaks an expectation of the function.                                            |

## Why coverage stops here

Most of Fabric.js consists of classes for objects and canvases that use the browser. The object classes get their first values from `Object.assign`, and `Group` extends a class that a function creates. A contract on a method needs both in a form that the verifier can follow, also for the classes that a method uses. A simple method such as `FabricObject.hasStroke` therefore cannot be checked. We moved calculations into small files without these classes and verified them there. Support for fields that `Object.assign` sets would extend the coverage the most.

| Limitation                                                                                          | Functions | Example                   | Issue                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------- | --------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A callback, or a function inside or returned by another function                                    | 404       | `Collection.add`          | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| DOM elements, canvas, WebGL and browser events                                                      | 384       | `Circle._render`          | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1638](https://github.com/bhouston/verifyscript/issues/1638), [#1858](https://github.com/bhouston/verifyscript/issues/1858) |
| A class whose fields get their first values from `Object.assign`, and the classes that use it       | 272       | `FabricObject.hasStroke`  | [#2479](https://github.com/bhouston/verifyscript/issues/2479)                                                                                                                               |
| A parameter that is an object of a Fabric.js class, whose constructor leaves fields without a value | 156       | `Control.getVisibility`   | [#1838](https://github.com/bhouston/verifyscript/issues/1838), [#2236](https://github.com/bhouston/verifyscript/issues/2236)                                                                |
| A class whose base class is the result of a function, and the classes that use it                   | 127       | `Textbox.getMinWidth`     | [#2480](https://github.com/bhouston/verifyscript/issues/2480)                                                                                                                               |
| Tuples as fields, arrays of arrays, of objects and of parts of a path, and new objects              | 125       | `makePathSimpler`         | [#598](https://github.com/bhouston/verifyscript/issues/598), [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1716](https://github.com/bhouston/verifyscript/issues/1716)   |
| Values of any type, dictionaries, partial types and generic functions                               | 124       | `CommonMethods.get`       | [#598](https://github.com/bhouston/verifyscript/issues/598), [#1635](https://github.com/bhouston/verifyscript/issues/1635), [#2012](https://github.com/bhouston/verifyscript/issues/2012)   |
| A new `Point`, whose constructor takes numbers or an object, and arrays of points                   | 105       | `createVector`            | [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#1842](https://github.com/bhouston/verifyscript/issues/1842)                                                                |
| Async functions and promises                                                                        | 33        | `FabricImage.fromURL`     | [#1660](https://github.com/bhouston/verifyscript/issues/1660)                                                                                                                               |
| A parameter that is one of several tuples or classes                                                | 25        | `isAbsMoveToCmd`          | [#654](https://github.com/bhouston/verifyscript/issues/654), [#1895](https://github.com/bhouston/verifyscript/issues/1895)                                                                  |
| A function as a parameter or a result                                                               | 22        | `wrapWithFireEvent`       | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1675](https://github.com/bhouston/verifyscript/issues/1675)                                                                  |
| A method in an object literal                                                                       | 20        | `straighten`              | [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                                                                               |
| A regular expression that is built from a text, returned, or read with groups                       | 19        | `reRGBa`                  | [#1727](https://github.com/bhouston/verifyscript/issues/1727), [#1931](https://github.com/bhouston/verifyscript/issues/1931)                                                                |
| A script without types, in the folder `benchmarks`                                                  | 18        | `findCrossPoints`         | By design                                                                                                                                                                                   |
| A result that needs a bound of `t / d`, `Math.pow`, `Math.sqrt`, `Math.asin` or `Math.random`       | 15        | `easeOutCubic`            | [#1643](https://github.com/bhouston/verifyscript/issues/1643), [#1851](https://github.com/bhouston/verifyscript/issues/1851), [#2482](https://github.com/bhouston/verifyscript/issues/2482) |
| An empty function without a result to promise                                                       | 12        | `noop`                    | By design                                                                                                                                                                                   |
| State and tables of a module that other code can change                                             | 11        | `uid`                     | [#1719](https://github.com/bhouston/verifyscript/issues/1719), [#2166](https://github.com/bhouston/verifyscript/issues/2166)                                                                |
| A number from or to a text, such as `parseFloat` in a contract and `toString(16)`                   | 6         | `hexify`                  | [#1577](https://github.com/bhouston/verifyscript/issues/1577), [#1578](https://github.com/bhouston/verifyscript/issues/1578)                                                                |
| A JSON import in a connected file                                                                   | 1         | `NodeGLProbe.isSupported` | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                               |
| A class with a computed member name                                                                 | 1         | `ClassRegistry.has`       | [#2481](https://github.com/bhouston/verifyscript/issues/2481)                                                                                                                               |

Each function counts once, under the first cause.

Other limitations made us rewrite code or drop a claim:

- The JSON import in `version.ts` stops the contracts of all connected files ([#2202](https://github.com/bhouston/verifyscript/issues/2202)), and so do comments that turn off type errors ([#1659](https://github.com/bhouston/verifyscript/issues/1659)).
- `parsePointsAttribute` stops the verifier with an internal error, because its loop reads a split text and fills a list ([#2274](https://github.com/bhouston/verifyscript/issues/2274)).
- A number type with a hidden mark is refused as a parameter ([#2285](https://github.com/bhouston/verifyscript/issues/2285)). We made `TDegree` and `TRadian` plain numbers.
- The solver does not find out that `t / d` is 1 for equal numbers ([#1851](https://github.com/bhouston/verifyscript/issues/1851)) or at most 1 for `t <= d` ([#1643](https://github.com/bhouston/verifyscript/issues/1643)). It also does not know that `Math.pow(x, 3)` is a number for a finite `x` ([#2482](https://github.com/bhouston/verifyscript/issues/2482)). Most contracts for easing functions therefore state the value at the start, and the circular and elastic ones have none.

## Scope

The contracts cover control handlers, easing functions, the layout and the selection of text, crops and sizes of images, color filters, points and vectors, transform matrices, curves of paths, and values from SVG files. Most of these calculations were part of methods that use a canvas. We moved them into functions of their own, and the methods call them.

The total covers the folder `src` of all eight packages, including 54 functions of the scripts in `packages/core/src/benchmarks`. It leaves out tests, templates and build scripts. The folder `extensions` has no functions of its own.

Many contracts state a range or a special value and not the exact result. Most of the ones for easing functions only give the value at the start, so a function that always returns the start value would pass as well. Many `@requires` clauses also set limits for the inputs, such as a duration from 1 to 1,000,000,000 milliseconds.

The counterexamples above come from contracts on the calculations inside the functions. Where a function on the branch has a contract, a `@requires` clause excludes the input. We confirmed every bug by calling the original code in Chrome.

The project's tests give the same results with and without our changes in Chrome with hardware rendering: 2,269 pass, and one test for finding objects by pixels fails in both cases. We did not run the end-to-end tests.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 184 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 60 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
