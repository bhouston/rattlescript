---
title: Formal Verification of Chart.js
sidebar_label: Chart.js
---

# Formal Verification of Chart.js

[Chart.js](https://github.com/chartjs/Chart.js) draws charts on a canvas. We used VerifyScript to formally check contracts on **187 functions and methods** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/Chart.js.git
cd Chart.js
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`floatBarEnds`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/controllers/controller.math.ts) finds which end of a floating bar is closer to zero. The first two clauses say that the bounds are in order and that they are the given values.

```ts
/**
 * @requires !Number.isNaN(startValue) && !Number.isNaN(endValue)
 * @ensures order: result.min <= result.max && Math.abs(result.start) <= Math.abs(result.end)
 * @ensures ends: result.min === startValue && result.max === endValue || result.min === endValue && result.max === startValue
 * @ensures same: result.start === result.min && result.end === result.max || result.start === result.max && result.end === result.min
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                 | Affected                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Hidden slices do not follow their data.** In a pie chart with the first two slices hidden, `data.unshift(9)` hides only the third slice after the update. The two hidden values are then in the second and third slice. ([known](https://github.com/chartjs/Chart.js/pull/12754))                                 | `Chart.update`, `Chart.getDataVisibility` |
| **The hover mode `index` misses points on a reversed axis.** In a line chart of 101 labels on 400 pixels, it finds nothing exactly on a point if the x axis has `reverse: true`. With `axis: 'x'`, the modes `point` and `dataset` have the same problem. ([known](https://github.com/chartjs/Chart.js/pull/12626)) | `Chart.getElementsAtEventForMode`         |
| **Areas in horizontal charts fill to the wrong side.** With `indexAxis: 'y'`, `fill: 'start'` and `fill: 'end'` fill to the pixel of the bottom or top, taken as an x position. ([known](https://github.com/chartjs/Chart.js/issues/12846)) ([known](https://github.com/chartjs/Chart.js/pull/12779))               | `Filler`                                  |
| **Radar labels overlap with `display: 'auto'`.** A wide label stays visible on top of a narrow one.                                                                                                                                                                                                                 | `RadialLinearScale`                       |
| **The first label of a reversed axis is cut off.** With `reverse: true`, the long first label of a category axis reaches 43 pixels over the right side of the chart. Without `reverse` it fits. ([known](https://github.com/chartjs/Chart.js/pull/12814))                                                           | `CategoryScale`                           |
| **Min-max decimation can lose the end of the data.** On a chart 500.5 pixels wide, the last point and a peak close to it are gone. ([known](https://github.com/chartjs/Chart.js/pull/12341))                                                                                                                        | `Decimation`                              |
| **LTTB decimation throws for a gap.** A single `NaN` among the y values can end in a `TypeError`. The documentation uses `NaN` for missing data. ([known](https://github.com/chartjs/Chart.js/pull/12710)) ([known](https://github.com/chartjs/Chart.js/pull/12833))                                                | `Decimation`                              |
| **Label backdrops disappear without automatic skipping.** With `autoSkip: false`, `maxTicksLimit: 5` and 20 labels, the boxes behind the labels from the sixth on have the size `NaN`. ([known](https://github.com/chartjs/Chart.js/pull/12825))                                                                    | `CategoryScale`                           |
| **A very long first label makes a radar chart disappear.** With a label of 100 characters on 400 pixels, the center of the chart is at `Infinity`. This needs an unusually long label.                                                                                                                              | `RadialLinearScale`                       |
| **An axis with `stackWeight: 0` lies outside the chart.** Two stacked axes with the weights 0 and 2 reach from 32 to 511 pixels on a chart of 300 pixels. This needs an unusual weight.                                                                                                                             | `layouts`                                 |

### Hidden slices do not follow their data

**The contract.** The hidden slices are stored by index. If a value is added in front of them, each stored index has to grow by one. The update reads the indexes in ascending order and writes each new one into the same object, so a new index must not reach one that is still to be read.

**The error.** VerifyScript refutes this for the indexes 0 and 1. Moving 0 to 1 overwrites the entry of 1, so [`moveNumericKeys`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/core/core.controller.js) loses one hidden slice. A second contract shows that the entry of a removed value can move to a value that stays. If the third of four slices is hidden and `splice(1, 2)` removes it, the first slice is hidden.

```js
chart.toggleDataVisibility(0);
chart.toggleDataVisibility(1);
chart.update();
chart.data.datasets[0].data.unshift(9);
chart.update();
[0, 1, 2, 3].map((i) => chart.getDataVisibility(i)); // [true, true, false, true]
```

**The correct behavior.** The result is `[true, false, false, true]`.

### The hover mode `index` misses points on a reversed axis

**The contract.** The elements in a range of values go from the ones found for its lower end to the ones found for its upper end. The result has to contain both.

**The error.** The proof needs the lower end to come first. On a reversed axis it comes last, and VerifyScript shows a range that starts after its end. [`binarySearch`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/core/core.interaction.ts) then returns an empty range. This happens if several points are within reach of the pointer.

```js
const { x, y } = chart.getDatasetMeta(0).data[50];
const event = { type: 'mousemove', native: true, x, y };
chart.getElementsAtEventForMode(event, 'index', { intersect: true }, false); // [], with reverse: true
```

**The correct behavior.** The result has a point at this position. Without `reverse` it is the point with the index 49, whose hit area reaches this far.

### Areas in horizontal charts fill to the wrong side

**The contract.** `start` and `end` are the ends of the value axis. On a horizontal axis these are the left and the right side.

**The error.** VerifyScript refutes this. [`_getTargetPixel`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/plugins/plugin.filler/filler.options.ts) always takes the bottom or the top of the scale. On a chart of 500 by 300 pixels, whose area goes from 20 to 494, `start` fills to `x = 300` and `end` to `x = 272`.

**The correct behavior.** The areas reach to `x = 20` and `x = 494`.

### Radar labels overlap with `display: 'auto'`

**The contract.** The documentation says that “the label is hidden if it overlaps with another label”. Two rectangles that share an area have to count as overlapping.

**The error.** [`isNotOverlapped`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/scales/scale.radialLinear.js) only looks for corners of the new label inside the last visible one. VerifyScript finds a wide label that covers a narrow one without a corner inside it. A radar chart of 400 by 400 pixels with 60 labels that alternate between `P26` and `Product number 27` shows both of these labels, and they share 18 by 8 pixels.

**The correct behavior.** The second label is hidden.

### Min-max decimation can lose the end of the data

**The contract.** The decimation works on columns of pixels and writes the points of a column when the next one starts. The last point must be alone in its column, or nothing writes the points before it.

**The error.** VerifyScript refutes this for a width that is not a whole number. The last point is then in the same column as the points before it, and [`minMaxDecimation`](https://github.com/bhouston/Chart.js/blob/verifyscript-case-study/src/plugins/plugin.decimation.js) returns without them. Responsive charts can have such a width. We used 10,010 points on a chart 500.5 pixels wide, with a value of 99 at the position 10,005.

**The correct behavior.** The result ends with the last point and contains the peak, as it does at 500 pixels.

## Suspected bugs

| Suspected bug                                                                                                                                          | Affected        | Why we are not sure                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **`clip` with only some sides removes the dataset.** `clip: { left: 5 }` gives a clip area with the height `NaN`.                                      | `Chart.draw`    | The example in the documentation names all four sides, and so does the type.                                                 |
| **`ticks.count: 1` gives two ticks.** A scale from 0 to 11 has ticks at both ends.                                                                     | `LinearScale`   | The documentation calls the option “the number of ticks to generate”. Both ends of a scale may always get a tick on purpose. |
| **A negative `grace` moves both ends down.** For values from 10 to 20, `grace: -2` gives a scale from 8 to 20.                                         | `LinearScale`   | The documentation does not mention negative values.                                                                          |
| **`max: 0` with only positive values gives an empty scale.** For the bars 1 and 2, the y axis goes from 0 to 0, and the pixel of every value is `NaN`. | `LinearScale`   | The setting leaves no range to draw. But the project's tests say that the ends of a scale are never equal.                   |
| **The same `min` and `max` gives `NaN` positions.** With both at 5.5, the labels also have 20 decimals.                                                | `LinearScale`   | The settings leave no range to draw.                                                                                         |
| **Three easing functions miss their ends.** `easeInSine(1)` and `easeInBack(1)` are slightly below 1, and `easeOutBack(0)` is slightly above 0.        | `easingEffects` | The difference is a rounding error, and an animation sets the exact value at its end.                                        |

## Why coverage stops here

The whole-project check can reach the [one-hour survey limit](https://github.com/bhouston/verifyscript/issues/4219). While tracing writes through aliases, the verifier revisits [the same possible origins](https://github.com/bhouston/verifyscript/issues/4349) and [repeats searches that found no shared work](https://github.com/bhouston/verifyscript/issues/4351).

The study checks calculations extracted from rendering and layout code in `src`. It leaves the scheduling of updates outside those proofs. For example, `debounced` retains state between calls through a closure ([#491](https://github.com/bhouston/verifyscript/issues/491)).
