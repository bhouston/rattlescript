---
title: Formal Verification of Excalidraw
sidebar_label: Excalidraw
---

# Formal Verification of Excalidraw

[Excalidraw](https://github.com/excalidraw/excalidraw) is a whiteboard for drawings with a hand-drawn look, as an app and as a React component. We previously verified contracts on **259 of 6,685 functions and methods** and found that the resize cursor disappears over some rotated elements, that a cell without digits puts `NaN` into a chart, and that two different objects can count as equal.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 259 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  101 |                61 |                23 |             60 |    76 |         3 |      97 |

97 study proofs have no matching result in the review run.

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/excalidraw.git
cd excalidraw
pnpm install --frozen-lockfile
pnpm verify
```

The batch check did not finish. The table retains the previous review.

## Example contract

[`rangeIntersection`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/math/src/range.ts) returns the part that two ranges share. Excalidraw uses it to find the overlap of two sides, for example when it snaps an element to others. The contract says when there is no shared part, that the result is inside both ranges, and that its ends come from the given ranges.

```ts
/**
 * @ensures none: (result === null) === !(Math.max(a[0], b[0]) <= Math.min(a[1], b[1]))
 * @ensures inside: implies(result !== null, a[0] <= result[0] && b[0] <= result[0] && result[1] <= a[1] && result[1] <= b[1] && result[0] <= result[1])
 * @ensures tight: implies(result !== null, (result[0] === a[0] || result[0] === b[0]) && (result[1] === a[1] || result[1] === b[1]))
 */
export const rangeIntersection = (a: InclusiveRange, b: InclusiveRange): InclusiveRange | null => {
  const [a0, a1] = a;
  const [b0, b1] = b;
  const rangeStart = Math.max(a0, b0);
  const rangeEnd = Math.min(a1, b1);

  if (rangeStart <= rangeEnd) {
    return [rangeStart, rangeEnd];
  }

  return null;
};
```

## Bugs found

| Bug                                                                                                                                                                                                                                            | Affected                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **The resize cursor disappears over some rotated elements.** For a rectangle with the angle −45°, `getCursorForResizingElement` returns an empty text. A rectangle with the angle 270° has the right cursor.                                   | `getCursorForResizingElement`    |
| **A chart gets a value that is not a number.** `tryParseSpreadsheet("a\t1\nb\t...\nc\t3")` accepts the cell `...` as a number and returns `NaN` for it. ([known](https://github.com/excalidraw/excalidraw/issues/13069))                       | `tryParseSpreadsheet`            |
| **Two different objects are equal if a value is `undefined`.** `isShallowEqual({ a: undefined }, { b: 1 })` returns `true`, so `updateStable` keeps the old object.                                                                            | `isShallowEqual`, `updateStable` |
| **A call during a flush is lost.** If the function that `throttleRAF` wraps calls the wrapped function again, `flush` drops these arguments. The same call in an animation frame works.                                                        | `throttleRAF`                    |
| **A cached result is returned for other options.** After `f({ a: 1, b: 2 })`, the call `f({ a: 1 })` returns the result of the first call. ([known](https://github.com/excalidraw/excalidraw/pull/13029))                                      | `memoize`                        |
| **A transparent hex color stays without its `#`.** `normalizeInputColor("ffffff00")` returns `"ffffff00"`, which is not a color in CSS. `"ffffff80"` becomes `"#ffffff80"`.                                                                    | `normalizeInputColor`            |
| **Numbers just below a million are shown as `1000k`.** `nFormatter(999999, 1)` returns `"1000k"`, and `nFormatter(1000000, 1)` returns `"1M"`.                                                                                                 | `nFormatter`                     |
| **The crossing point depends on the order of two segments.** If the second segment starts on the first one, the result is `null`. With the segments exchanged, it is the point. ([known](https://github.com/excalidraw/excalidraw/pull/11704)) | `segmentsIntersectAt`            |
| **Removing an unknown value from the heap removes another one.** After `remove(99)` on a heap with 1, 2 and 3, only 1 and 2 are left. ([known](https://github.com/excalidraw/excalidraw/issues/13031))                                         | `BinaryHeap.remove`              |
| **A link to another site counts as local.** `isLocalLink("//example.com")` returns `true`, and `toValidURL` puts the address of the own site in front of it. ([known](https://github.com/excalidraw/excalidraw/issues/6901))                   | `isLocalLink`, `toValidURL`      |
| **A point on the side of a triangle counts as inside.** The documentation says that the function returns `false` there.                                                                                                                        | `triangleIncludesPoint`          |
| **Rounding up changes a number that is already round.** `round(1, 0, "ceil")` returns 2. ([known](https://github.com/excalidraw/excalidraw/pull/13104))                                                                                        | `round`                          |

### The resize cursor disappears over some rotated elements

**The contract.** [`getCursorForResizingElement`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/element/src/resizeTest.ts) turns the cursor of a side with the element. There are four cursors, so the calculated index has to be between 0 and 3.

**The error.** VerifyScript gives the index −1. The function calculates `(index + steps) % 4`, and this remainder is negative for a negative angle.

```js
const element = (angle) => ({ type: 'rectangle', width: 10, height: 10, angle });

getCursorForResizingElement({ element: element(0), transformHandleType: 'n' }); // 'ns-resize'
getCursorForResizingElement({ element: element(-Math.PI / 4), transformHandleType: 'n' }); // ''
getCursorForResizingElement({ element: element(-Math.PI / 2), transformHandleType: 'n' }); // ''
getCursorForResizingElement({ element: element((3 * Math.PI) / 2), transformHandleType: 'n' }); // 'ew-resize'
```

The editor itself stores angles from 0 to 360°. A drawing from another program can have a negative angle, and Excalidraw keeps it when it loads the drawing.

**The correct behavior.** The angles −90° and 270° mean the same, so both return `'ew-resize'`.

### A chart gets a value that is not a number

**The contract.** [`tryParseNumber`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/excalidraw/charts/charts.parse.ts) returns the number in a cell, or `null` if the cell has no number. The result must not be `NaN`.

**The error.** VerifyScript refutes this. The function accepts any text of digits, points and commas, so a cell with only `...` or `,` passes the test, and `parseFloat` returns `NaN`.

```js
tryParseSpreadsheet('a\t1\nb\t...\nc\t3');
// { ok: true, data: { title: null, labels: ['a', 'b', 'c'], series: [{ title: null, values: [1, NaN, 3] }] } }
```

**The correct behavior.** The cell is not a number, so the table has no column of numbers and no chart.

### Two different objects are equal if a value is `undefined`

**The contract.** [`isShallowEqual`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/common/src/utils.ts) compares two objects by their keys and values. If they are equal, every key of the first object is also a key of the second one.

**The error.** VerifyScript gives two objects with one key each and different names. The function compares the number of keys and then reads each key of the first object in the second one. A missing key reads as `undefined`.

```js
isShallowEqual({ a: undefined }, { b: 1 }); // true
isShallowEqual({ b: 1 }, { a: undefined }); // false
updateStable({ a: undefined }, { b: 1 }); // { a: undefined }
```

**The correct behavior.** Both comparisons return `false`, and `updateStable` returns the new object.

### A call during a flush is lost

**The contract.** [`throttleRAF`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/common/src/utils.ts) keeps the arguments of the last call and passes them on in the next animation frame. `flush` passes them on at once. Arguments that arrive during `flush` have to wait for the next frame.

**The error.** VerifyScript refutes this for any arguments. `flush` calls the function first and deletes the stored arguments afterwards, so it also deletes new ones. `debounce` in the same file takes the arguments before it calls the function.

```js
const seen = [];
const draw = throttleRAF((step) => {
  seen.push(step);
  if (step === 1) draw(2);
});

draw(1);
draw.flush();
// After the next frames: seen is [1]. Without flush(), it is [1, 2].
```

**The correct behavior.** The second call also runs, and `seen` is `[1, 2]`.

### The crossing point depends on the order of two segments

**The contract.** [`segmentsIntersectAt`](https://github.com/bhouston/excalidraw/blob/verifyscript-contracts/packages/math/src/segment.ts) returns the point at which two segments meet. If the start of a segment is on the other one, this point is the result.

**The error.** VerifyScript gives a second segment that starts on the first one. The function returns `null` early for this position, although its last condition accepts it.

```js
const a = [
  [0, 0],
  [10, 0],
];
const b = [
  [5, 0],
  [5, 5],
];

segmentsIntersectAt(a, b); // null
segmentsIntersectAt(b, a); // [5, 0]
```

**The correct behavior.** Both calls return `[5, 0]`.

## Suspected bugs

| Suspected bug                                                                                                                   | Affected                   | Why we are not sure                                                            |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `isRightAngleRads(0)` and `isRightAngleRads(Math.PI)` return `true`.                                                            | `isRightAngleRads`         | The callers may want every multiple of 90°.                                    |
| `canBecomePolygon` accepts three points in one line. Its comment says that three points must not be in one line.                | `canBecomePolygon`         | The code compares only the first and the last point, which can be on purpose.  |
| The start arrowhead has no effect on the padding of the canvas. The condition reads `endArrowhead` twice.                       | `getCanvasPadding`         | The function is internal, and we did not see an arrowhead that is cut off.     |
| The length of a stroke counts its last piece twice. Two points at a distance of 10 have the length 20.                          | `runLength`                | The function is internal, and only the smoothing of the laser pointer uses it. |
| In the color picker, an arrow key passes `undefined` as the new color if the current color is not in the list of custom colors. | `colorPickerKeyNavHandler` | We called the handler directly and did not find the way there in the editor.   |
| `updateObject({ a: 1, b: 2 }, { a: undefined, b: 3 })` sets `a` to `undefined`. Alone, an `undefined` value changes nothing.    | `updateObject`             | The function promises only that it skips updates without a change.             |
| `generateKeyBetween` returns a key that its own check rejects, if the next key comes directly after the smallest one.           | `generateKeyBetween`       | The input is extreme. No drawing gets there by itself.                         |
| `simplify` returns a single point twice.                                                                                        | `simplify`                 | A line with one point is not useful.                                           |

## Why coverage stops here

Half of the functions are callbacks, or functions inside components and hooks. Most of the others work on whole elements, the state of the editor, the canvas or the DOM. The verified functions are the ones that work on numbers, strings and small records.

The table lists all 6,426 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                         | Functions | Example                               | Issue                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------- | --------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A callback, or a function inside or returned by another function                                   | 3,246     | `forEach` and `useCallback` callbacks | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1675](https://github.com/bhouston/verifyscript/issues/1675)                                                                                                                                                                                              |
| A type of an element or of the app state: a union, an optional or unknown field, or a generic type | 651       | `newElement`                          | [#654](https://github.com/bhouston/verifyscript/issues/654), [#1844](https://github.com/bhouston/verifyscript/issues/1844), [#2013](https://github.com/bhouston/verifyscript/issues/2013), [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#2012](https://github.com/bhouston/verifyscript/issues/2012) |
| Points as tuples in arrays, arrays of objects, or an array as the result                           | 421       | `getSegmentsOnCurve`                  | [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#1716](https://github.com/bhouston/verifyscript/issues/1716), [#1896](https://github.com/bhouston/verifyscript/issues/1896), [#598](https://github.com/bhouston/verifyscript/issues/598), [#1583](https://github.com/bhouston/verifyscript/issues/1583) |
| A method or field that other code may replace                                                      | 403       | `Scene`                               | [By design](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                             |
| JSX                                                                                                | 375       | `Island`                              | [By design](../supported/files.md#jsx)                                                                                                                                                                                                                                                                                  |
| An arrow function in a class field                                                                 | 353       | `App`                                 | [#2499](https://github.com/bhouston/verifyscript/issues/2499)                                                                                                                                                                                                                                                           |
| A function in an object literal, or a function expression that a call receives                     | 322       | `perform` of an action                | [#1841](https://github.com/bhouston/verifyscript/issues/1841), [#1575](https://github.com/bhouston/verifyscript/issues/1575)                                                                                                                                                                                            |
| A value of another module, or state of the module                                                  | 112       | `getFontString`                       | [#1719](https://github.com/bhouston/verifyscript/issues/1719), [#1876](https://github.com/bhouston/verifyscript/issues/1876), [#2166](https://github.com/bhouston/verifyscript/issues/2166), [#1928](https://github.com/bhouston/verifyscript/issues/1928)                                                              |
| The canvas, the DOM and typed arrays                                                               | 103       | `renderElement`                       | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1858](https://github.com/bhouston/verifyscript/issues/1858), [#2152](https://github.com/bhouston/verifyscript/issues/2152), [#2062](https://github.com/bhouston/verifyscript/issues/2062)                                                              |
| Asynchronous functions                                                                             | 74        | `exportToBlob`                        | [#1660](https://github.com/bhouston/verifyscript/issues/1660), [#1871](https://github.com/bhouston/verifyscript/issues/1871)                                                                                                                                                                                            |
| A class with parameter properties                                                                  | 71        | `Delta`                               | [By design](../unsupported.md#parameter-properties)                                                                                                                                                                                                                                                                     |
| A form of expression or loop, such as optional chaining or `new`                                   | 51        | `getSelectedGroupIds`                 | [#1491](https://github.com/bhouston/verifyscript/issues/1491), [#1629](https://github.com/bhouston/verifyscript/issues/1629), [#1632](https://github.com/bhouston/verifyscript/issues/1632)                                                                                                                             |
| Maps, sets and dictionaries of objects                                                             | 47        | `getElbowArrowData`                   | [#1582](https://github.com/bhouston/verifyscript/issues/1582), [#1863](https://github.com/bhouston/verifyscript/issues/1863), [#1864](https://github.com/bhouston/verifyscript/issues/1864), [#2195](https://github.com/bhouston/verifyscript/issues/2195)                                                              |
| A type or function of another package                                                              | 47        | `isTransparent`                       | [#2203](https://github.com/bhouston/verifyscript/issues/2203), [#2204](https://github.com/bhouston/verifyscript/issues/2204)                                                                                                                                                                                            |
| A file that reaches an import of a stylesheet                                                      | 43        | `getDialogSize`                       | [#2500](https://github.com/bhouston/verifyscript/issues/2500)                                                                                                                                                                                                                                                           |
| Forms of regular expressions and strings                                                           | 37        | `hasRTLChars`                         | [#1931](https://github.com/bhouston/verifyscript/issues/1931), [#1993](https://github.com/bhouston/verifyscript/issues/1993), [#1936](https://github.com/bhouston/verifyscript/issues/1936)                                                                                                                             |
| A function as a parameter or result                                                                | 34        | `memoize`                             | [#1675](https://github.com/bhouston/verifyscript/issues/1675), [#1871](https://github.com/bhouston/verifyscript/issues/1871)                                                                                                                                                                                            |
| Arithmetic that the solver leaves undecided                                                        | 24        | `roundToStep`                         | [#1577](https://github.com/bhouston/verifyscript/issues/1577), [#1642](https://github.com/bhouston/verifyscript/issues/1642), [#1848](https://github.com/bhouston/verifyscript/issues/1848), [#2408](https://github.com/bhouston/verifyscript/issues/2408)                                                              |
| A file that reaches an import of JSON                                                              | 12        | `setLanguage`                         | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                                                                                                                                                           |

A function that calls a blocked function is in the row of that function. A narrower parameter type, such as only the fields that a function reads, moved many functions out of the second row.

## Scope

The count covers all functions in the published packages: `common`, `element`, `fractional-indexing`, `history`, `laser-pointer`, `math`, `sloppy`, `utils` and `excalidraw`. It leaves out the app at excalidraw.com, examples, tests, translations and generated WebAssembly modules. To find the blockers, we gave every function at the top level of a file and every class method a trivial contract in a copy of the branch.

The contracts cover points, vectors, ranges, colors, keys, bounds, the types of elements, headings, arrowheads, resizing, cropping, sticky notes, bucket fill, zoom, scroll, charts and the minimap. Some of them state only a part of the behavior or repeat the formula of the function. A `@requires` that is narrower than the documentation names a known limit, such as finite numbers.

The branch gives many functions a plain record as a parameter, with only the fields that they read. The packages import each other by relative paths there, and stand-ins replace three modules with global types or WebAssembly while the check runs. The tests of the project give the same results before and after these changes: 3,364 pass.

VerifyScript cannot check most of the functions with bugs as a whole, so each contract there describes the calculation in question on a small model. VerifyScript refuted it, and we confirmed each bug by calling the original function.

## Comparing check settings

With a 4 GiB heap, regular checking, modular checking and modular checking with no external aliases all stopped while looking for writes to fields. None returned a complete report. See [#3860](https://github.com/bhouston/verifyscript/issues/3860#issuecomment-8305853386).
