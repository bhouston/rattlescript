---
title: Formal Verification of Archify
sidebar_label: Archify
---

# Formal Verification of Archify

[Archify](https://github.com/tt-a1i/archify) lets AI agents draw architecture, workflow, sequence and other diagrams from JSON, and checks the layout of each diagram. We verified contracts on **128 of 1,778 functions and methods** and found that a label on a connector with two points sits near the start instead of the middle, so that a valid diagram is rejected, that a rounding error reports a diagram of the requested text size as too small, and that an output file with a reserved Windows name is accepted.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 128 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               128 |                24 |             10 |    87 |         7 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/archify.git
cd archify
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 128 contract proofs.

## Example contract

[`portHasCornerClearance`](https://github.com/bhouston/archify/blob/verifyscript-contracts/archify/renderers/shared/geometry.mjs) decides whether a connector may touch a card at a point, which must not be too close to a corner. The contract says that an accepted point always lies between the ends of the side.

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

**The error.** VerifyScript refutes this with the points `[1, 1]` and `[2, 2]`. For two points, [`labelPoint`](https://github.com/bhouston/archify/blob/verifyscript-contracts/archify/renderers/shared/geometry.mjs) takes the average of the two x coordinates, but the y coordinate of the first point. The test uses a horizontal line, where both are the same.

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

**The error.** The inputs that VerifyScript generates refute this for a font of 11, a requested size of 7.5 and a canvas 1,556 units wide. [The function](https://github.com/bhouston/archify/blob/verifyscript-contracts/archify/renderers/shared/desktop-readability.mjs) multiplies the width by a quotient, divides it again, and compares the rounded result with the exact limit. The layout code for architecture diagrams adds a small margin at the same place.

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

**The error.** The pattern in [`validatePortablePath`](https://github.com/bhouston/archify/blob/verifyscript-contracts/archify/renderers/shared/portable-path.mjs) requires a dot or the end directly after the name. The function `windowsDeviceName` of the same project removes the spaces first. VerifyScript verifies that it recognizes `con .html`. `vsc check` cannot check `validatePortablePath` itself yet, because the function normalizes the text.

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

More than half of the functions are inside another function. The larger modules, such as the ones that place labels or bake style sheets into an SVG, consist of one long function with many small ones that share its variables. Support for closures would extend coverage the most. After it come objects with fields of any kind, because diagrams are JSON without declared types and the renderers add fields to copies of them.

The table lists all 1,650 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                           | Functions | Example                     | Issue                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                                     | 998       | `isEnglishTag`              | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                               |
| Objects without a fixed set of fields: spread, optional chaining on JSON, calculated keys, and results with nested objects or arrays | 182       | `relationshipSubject`       | [#1491](https://github.com/bhouston/verifyscript/issues/1491), [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#1946](https://github.com/bhouston/verifyscript/issues/1946), [#2012](https://github.com/bhouston/verifyscript/issues/2012), [#2195](https://github.com/bhouston/verifyscript/issues/2195) |
| Files, processes, hashes, web addresses and promises of Node.js                                                                      | 132       | `captureRegularFileBinding` | [#1660](https://github.com/bhouston/verifyscript/issues/1660), [#2448](https://github.com/bhouston/verifyscript/issues/2448), by design for modules without a contract                                                                                                                                                    |
| Regular expressions with groups, lazy quantifiers, lookahead or the flag `u`, and the parts of a match                               | 84        | `parseSvgLength`            | [#1586](https://github.com/bhouston/verifyscript/issues/1586), [#1727](https://github.com/bhouston/verifyscript/issues/1727), [#1932](https://github.com/bhouston/verifyscript/issues/1932), [#1943](https://github.com/bhouston/verifyscript/issues/1943), [#2415](https://github.com/bhouston/verifyscript/issues/2415) |
| Tables of a module with unknown contents, module variables that change, and functions that read them                                 | 72        | `fittedNodeFontSize`        | [#1581](https://github.com/bhouston/verifyscript/issues/1581), [#1719](https://github.com/bhouston/verifyscript/issues/1719), [#1743](https://github.com/bhouston/verifyscript/issues/1743), [#2011](https://github.com/bhouston/verifyscript/issues/2011)                                                                |
| Maps and sets that hold objects, or that a function builds or returns                                                                | 43        | `automaticPortSpread`       | [#1581](https://github.com/bhouston/verifyscript/issues/1581), [#2001](https://github.com/bhouston/verifyscript/issues/2001)                                                                                                                                                                                              |
| Calls of a function that is not verified for one of the other reasons                                                                | 39        | `connectorPath`             | Follows from the other rows                                                                                                                                                                                                                                                                                               |
| A function as a parameter, as a field or as the argument of an array method                                                          | 33        | `roundedPath`               | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1929](https://github.com/bhouston/verifyscript/issues/1929)                                                                                                                                                                                                |
| Numbers: a fraction as text, and undecided formulas such as a cross product near zero                                                | 21        | `collinearForward`          | [#1577](https://github.com/bhouston/verifyscript/issues/1577), [#1849](https://github.com/bhouston/verifyscript/issues/1849)                                                                                                                                                                                              |
| Callbacks and methods outside a function, and generator functions                                                                    | 18        | `attrEntries`               | [#1575](https://github.com/bhouston/verifyscript/issues/1575), [#2282](https://github.com/bhouston/verifyscript/issues/2282)                                                                                                                                                                                              |
| Pairs of numbers: array patterns as parameters, a read at a calculated index, and results with pairs                                 | 17        | `mergeBorderOverlaps`       | [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#1716](https://github.com/bhouston/verifyscript/issues/1716), [#2407](https://github.com/bhouston/verifyscript/issues/2407)                                                                                                                               |
| Texts: `for...of` over a text, `toLocaleLowerCase`, `normalize`, and `encodeURIComponent` in a callback                              | 11        | `cardTextWidth`             | [#1661](https://github.com/bhouston/verifyscript/issues/1661), [#2464](https://github.com/bhouston/verifyscript/issues/2464), [#2522](https://github.com/bhouston/verifyscript/issues/2522), [#2523](https://github.com/bhouston/verifyscript/issues/2523)                                                                |

Other limitations made us rewrite code or drop a claim:

- `points.every(Number.isFinite)` has to become an arrow function ([#2419](https://github.com/bhouston/verifyscript/issues/2419)).
- Two values cannot be exchanged with `[left, right] = [right, left]` ([#1707](https://github.com/bhouston/verifyscript/issues/1707)).
- The flag `u` of a regular expression is not supported ([#2415](https://github.com/bhouston/verifyscript/issues/2415)). The branch leaves it out of four patterns that mean the same without it.
- `Number(part)` in the callback of `map` is refused, although it is accepted elsewhere ([#2413](https://github.com/bhouston/verifyscript/issues/2413)).
- After four replacements in a text, the claim that no `<` is left is undecided ([#1590](https://github.com/bhouston/verifyscript/issues/1590)). The contract of `escapeHtml` covers only the apostrophe.
- `Math.round(value * 100) / 100` is not known to equal a whole `value` ([#2524](https://github.com/bhouston/verifyscript/issues/2524)). The contracts for rounded coordinates state only the sign.

## Scope

The total covers the folder `archify/renderers/shared`, which all renderers use. It holds the geometry, the routing checks, text fitting, the scanning of SVG and HTML, style sheets, paths, output files and brand marks. It leaves out the generated files in this folder. We worked through every other function there. We did not study the renderers of the single diagram types, the scripts, the viewer in the browser and the module for code analysis.

[`vsc check --review`](../ai-agents.md#review-the-contract) looks at how much each contract states. 30 of the 128 contracts allow only one result for each permitted input, and 7 of these repeat the body of the function. 76 allow more than one result, because they state only part of the behavior. The review gives no answer for the other 22.

The branch moves small functions out of larger ones where they use no variables of the outer function, and the original code calls them. The tests of the project give the same results before and after these changes: 6,538 pass, 258 browser tests are skipped, and one test fails on our computer with the original code too.

The file `verifyscript.test.mjs` on the branch states 52 more properties, most of them of functions that `vsc check` cannot verify yet, and checks them with generated inputs from VerifyScript. They do not add to the number of verified functions.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 128 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
