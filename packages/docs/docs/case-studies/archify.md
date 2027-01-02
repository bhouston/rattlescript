---
title: Formal Verification of Archify
sidebar_label: Archify
---

# Formal Verification of Archify

[Archify](https://github.com/tt-a1i/archify) lets AI agents draw architecture, workflow, sequence and other diagrams from JSON, and checks the layout of each diagram. We used VerifyScript to formally check contracts on **128 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/archify.git
cd archify
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`portHasCornerClearance`](https://github.com/bhouston/archify/blob/verifyscript-case-study/archify/renderers/shared/geometry.mjs) decides whether a connector may touch a card at a point, which must not be too close to a corner. The contract says that an accepted point always lies between the ends of the side.

```js
/**
 * @requires rect.height >= 0 && rect.width >= 0
 * @ensures sides: implies(side !== 'left' && side !== 'right' && side !== 'top' && side !== 'bottom', !result)
 * @ensures vertical: implies(result && (side === 'left' || side === 'right'), rect.y <= point[1] && point[1] <= rect.y + rect.height)
 * @ensures horizontal: implies(result && (side === 'top' || side === 'bottom'), rect.x <= point[0] && point[0] <= rect.x + rect.width)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                                                                                       | Affected                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **The label of a connector with two points sits near its start.** For a connector from `[100, 100]` to `[100, 400]`, the label is at height 90. It belongs at 240, just above the middle. The command `inspect` rejects a valid diagram for this reason, because the label overlaps the component above it. ([known](https://github.com/tt-a1i/archify/issues/544) for workflow diagrams) | `labelPoint`                                                                                   |
| **A diagram that reaches the requested text size exactly can fail the check.** A waterfall diagram with a layout 1,415 units wide projects its text to 7.499999999999998 pixels instead of 7.5, and the report says that the target is not met. The smallest readable font for a canvas 1,356 units wide projects to 5.999999999999999 pixels, below the limit of 6.                      | `declaredWideReadabilityBudget`, `meetsDesktopReadabilityFloor`, `minimumReadableSourceTextPx` |
| **An output path with a reserved Windows name is accepted if a space follows the name.** The path `con.html` is refused, and `con .html` is not. Such a name is unusual.                                                                                                                                                                                                                  | `validatePortablePath`                                                                         |

### The label of a connector with two points sits near its start

**The contract.** The label of a straight connector lies 10 pixels above the middle of the line. A test of the project describes it as “the midpoint lifted 10px”.

**The error.** VerifyScript refutes this with the points `[1, 1]` and `[2, 2]`. For two points, [`labelPoint`](https://github.com/bhouston/archify/blob/verifyscript-case-study/archify/renderers/shared/geometry.mjs) takes the average of the two x coordinates, but the y coordinate of the first point. The test uses a horizontal line, where both are the same.

```js
labelPoint({}, [
  [100, 100],
  [100, 400],
]);
// [100, 90]
labelPoint({}, [
  [100, 400],
  [100, 100],
]);
// [100, 390]
```

In an architecture diagram with one component 400 pixels above another, the label `reads` ends up beside the upper component, and Archify stops with an error:

```txt
Label "reads" overlaps component "top".
```

**The correct behavior.** Both calls return `[100, 240]`. The function returns this point for the first segment of a longer connector.

### A diagram that reaches the requested text size exactly can fail the check

**The contract.** `declaredWideReadabilityBudget` calculates the width that the page needs to show the smallest text at the requested size. At this width, the text has to have at least the requested size.

**The error.** The inputs that VerifyScript generates refute this for a font of 11, a requested size of 7.5 and a canvas 1,556 units wide. [The function](https://github.com/bhouston/archify/blob/verifyscript-case-study/archify/renderers/shared/desktop-readability.mjs) multiplies the width by a quotient, divides it again, and compares the rounded result with the exact limit. The layout code for architecture diagrams adds a small margin at the same place.

```js
declaredWideReadabilityBudget({
  viewBoxWidth: 1744,
  viewBoxHeight: 308,
  minimumSourceTextPx: 12.5,
  requestedMinimumTextPx: 7.5,
});
// projectedMinimumTextPx: 7.499999999999998, requestedTargetMet: false
```

The command `archify check --json` prints the same result for a waterfall diagram with this canvas. One unit less gives 7.5 and `requestedTargetMet: true`.

**The correct behavior.** The target is met, because 12.5 · 1046.4 / 1744 is 7.5.

### An output path with a reserved Windows name is accepted if a space follows the name

**The contract.** The documentation says that `meta.output` cannot contain a DOS device name. Windows ignores spaces in front of the extension, so `con .html` is such a name too.

**The error.** The pattern in [`validatePortablePath`](https://github.com/bhouston/archify/blob/verifyscript-case-study/archify/renderers/shared/portable-path.mjs) requires a dot or the end directly after the name. The function `windowsDeviceName` of the same project removes the spaces first. VerifyScript verifies that it recognizes `con .html`. `vsc check` cannot check `validatePortablePath` itself yet, because the function normalizes the text.

```js
validatePortablePath('con.html', { profile: 'output' });
// throws portable-path/windows-reserved-name
validatePortablePath('con .html', { profile: 'output' });
// 'con .html'
```

**The correct behavior.** Both calls throw.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                       | Affected                                            | Why we are not sure                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Some external addresses in the CSS of an SVG are not reported.** The check that a file loads nothing from other hosts refuses `url("https://e.test/a.png")`, but accepts the same with `a'b.png` or `a(1).png`.                   | `assertCamoSafeSvg`                                 | The commands of Archify call it only for files that Archify itself creates.                                                         |
| **An empty setting shortens the time for fetching a brand mark.** With `ARCHIFY_BRAND_CAPTURE_TIMEOUT_MS=''`, a request to a server that does not answer stops after 0.1 seconds. Without the variable, it stops after 4.5 seconds. | `captureBrandReference`, `prepareDiagramBrandMarks` | The documentation names only the range of 100 to 30,000 milliseconds. Other settings of the project treat an empty text as not set. |

## Why coverage stops here

The command reports 127 verified declarations and one diagnostic. The exported object `nodeTextFit` can change outside the module. Treating its properties as constants would require an assumption about callers.

The study covers `archify/renderers/shared`. Label placement and SVG rendering use callbacks such as `isEnglishTag` ([#491](https://github.com/bhouston/verifyscript/issues/491)). In `relationshipSubject`, the verifier also has to resolve a computed key on an object with named fields ([#2195](https://github.com/bhouston/verifyscript/issues/2195)).
