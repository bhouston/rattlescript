---
title: Formal Verification of pi
sidebar_label: pi
---

# Formal Verification of pi

[pi](https://github.com/earendil-works/pi) is an AI coding agent for the terminal. We previously verified contracts on **191 of 2,004 functions and methods** in five of its folders and found that the edit tool refuses text that is unique in a file, that panels of equal weight get very different sizes, and that inline formulas join a number and a fraction.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 191 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  100 |                56 |                13 |              5 |   109 |        29 |      35 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/pi.git
cd pi
npm ci --ignore-scripts
npm run verify
```

The batch review reproduced 156 of the 191 contract proofs and left 35 unmatched.

## Example contract

[`sliceHead`](https://github.com/bhouston/pi/blob/verifyscript-contracts/packages/coding-agent/src/core/tools/truncate.ts) shortens the output of a tool without half of an emoji at the end. The contract says that the result is the start of the text, that it is not longer than the limit, and that it leaves out at most one unit that would fit.

```ts
/**
 * Returns at most the first `maxUnits` UTF-16 code units of `text`, without splitting a surrogate pair.
 * @ensures head: result === text.slice(0, result.length)
 * @ensures limit: result.length <= Math.max(0, maxUnits)
 * @ensures most: result.length + 1 >= Math.min(text.length, maxUnits)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                         | Affected                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **The edit tool refuses text that is unique in the file.** `"foo "` occurs once in `foo bar\nfood\n`, but the tool finds two occurrences ([known](https://github.com/earendil-works/pi/issues/8628)).                       | `applyEditsToNormalizedContent`                               |
| **Panels of equal weight get very different sizes.** Two panels with `grow: 1` in 80 columns get 53 and 27 ([known](https://github.com/earendil-works/pi/issues/10138)).                                                    | `HStack.render`, `allocateStackSizes`, `renderLayoutFrame`    |
| **An inline formula joins a number and the fraction or root beside it.** `2\frac{1}{2}` becomes `21/2`, and `\sqrt{2}3` becomes `√23`.                                                                                      | `renderLatex`, `Markdown.render`                              |
| **An inline fraction or root loses its parentheses under a power.** `\frac{a}{b}^2` becomes `a/b²`, which reads as a divided by b².                                                                                         | `renderLatex`, `Markdown.render`                              |
| **The degree of a root reads as the exponent of the text before it.** `x\sqrt[n]{8}` becomes `xⁿ√8`.                                                                                                                        | `renderLatex`, `Markdown.render`                              |
| **`parseKey` does not know two sequences of Home and End.** `matchesKey` accepts `\x1b[1~` as `home` and `\x1b[4~` as `end`, but `parseKey` returns `undefined` for both.                                                   | `parseKey`                                                    |
| **An image that fits exactly gets one row too many.** An image of 35 × 21 pixels needs 3 rows at a width of 10 cells, but gets 4.                                                                                           | `calculateImageRows`, `calculateImageCellSize`, `renderImage` |
| **Cursor sequences swallow the visible text after them.** `\x1b[2AHello Tom` becomes `ello Tom` ([known](https://github.com/earendil-works/pi/issues/12872)).                                                               | `stripTerminalSequences`, `visibleWidth`, `extractAnsiCode`   |
| **Removing the escape sequences of a program leaves a part of them in the text.** `\x1b[10dHello` becomes `dHello`.                                                                                                         | `stripAnsi`                                                   |
| **A tab indents Markdown by three columns instead of four.** A list item below `10. ten` that starts with a tab loses its level, and a code block that starts with a tab becomes a paragraph.                               | `Markdown.render`                                             |
| **A table with an empty column is one column too wide.** In a width of 11, every row of `\| aaaa \| \|` breaks into two lines.                                                                                              | `Markdown.render`                                             |
| **Jumping back from the start of a line does not move.** With the cursor on an `a` in column 0, the jump back to `a` finds this same `a`, not the one in the line above.                                                    | `Editor.handleInput`                                          |
| **The position of an overlay is one column off for some percentages.** With 100 free columns, `29%` gives column 28 and `57%` gives 56.                                                                                     | `TuiMainScreen.showOverlay`, `TuiAltScreen.showOverlay`       |
| **A click in an input with another prompt puts the cursor in the wrong place.** With an empty prompt, a click behind the third letter puts it behind the first ([known](https://github.com/earendil-works/pi/issues/9778)). | `Input.handleMouse`                                           |
| **A very long, thin image is refused.** An image of 4000 × 1 pixels shrinks to 2000 × 1, but one of 5000 × 1 gives `null`.                                                                                                  | `resizeImage`, `resizeImageInProcess`                         |
| **Links in the changelog with `%20` do not work.** `docs/my%20file.md` becomes `docs/my%2520file.md`.                                                                                                                       | `normalizeChangelogLinks`                                     |
| **A size of almost 1 MB shows 1024 KB.** 1,048,525 bytes give `1024.0KB`, but 1,048,576 give `1.0MB`.                                                                                                                       | `formatSize`                                                  |
| **A duration of almost a minute shows 60 seconds.** 59,950 ms give `60.0s`, but 60,000 give `1m 0s`.                                                                                                                        | `formatToolDuration`                                          |
| **A text that is cut at the limit of bytes reports the limit of lines.** `abcd\n` with a limit of 4 bytes reports `lines`, although 2,000 lines are allowed ([known](https://github.com/earendil-works/pi/issues/13112)).   | `truncateHead`, `truncateTail`                                |
| **A delay with a fraction waits a full minute.** The first retry with a delay of 1500.5 ms waits 60,000 ms. This input is unusual.                                                                                          | `retryDelayMs`                                                |
| **The color of an underline becomes blinking text in the next line.** This happens if a text with the sequence `\x1b[58;5;9m` is wrapped. This input is unusual.                                                            | `wrapTextWithAnsi`                                            |
| **Two JPEG files with the same content give different results.** A marker with a fill byte, which the standard allows, gives no dimensions. This input is unusual.                                                          | `getJpegDimensions`, `getImageDimensions`                     |
| **Names of built-in members count as LaTeX commands.** `\constructor` shows `function Object() { [native code] }`. This input is unusual.                                                                                   | `renderLatex`, `Markdown.render`                              |
| **Deleting a character near ten pasted texts leaves half a marker.** If the text shrinks `[paste #10 …]` to `[paste #1 …]`, the cursor stays behind by one, and a wrong character disappears. This input is unusual.        | `Editor.handleInput`                                          |
| **A damaged WebP file stops the program.** A chunk with an impossible size makes the search for the orientation run forever. This input is unusual ([known](https://github.com/earendil-works/pi/issues/10348)).            | `resizeImage`, `resizeImageInProcess`, `applyExifOrientation` |

### The edit tool refuses text that is unique in the file

**The contract.** The tool asks the model for text that “must be unique in the original file”. If the old text occurs exactly once, the edit must replace it.

**The error.** The tool removes spaces at the end of each line and replaces typographic quotes before it counts. The search finds the exact text, but the count works on the changed text.

```ts
applyEditsToNormalizedContent('foo bar\nfood\n', [{ oldText: 'foo ', newText: 'baz ' }], 'a.txt');
// Error: Found 2 occurrences of the text in a.txt. The text must be unique.
```

The space of `foo ` is removed, so `foo` also matches in `food`. In the same way, `say "hi"` counts twice if `say “hi”` with curly quotes is elsewhere in the file.

**The correct behavior.** The result is `baz bar\nfood\n`. If the exact text is found, the exact occurrences count.

### Panels of equal weight get very different sizes

**The contract.** Two entries with the same weight, the same start size and no limits get sizes that differ by at most one cell.

**The error.** `distribute` calculates the share of each panel from the space that is left after the panels before it, but divides by the weight of all panels.

```ts
const panels = [
  { component: left, grow: 1, basis: 0 },
  { component: right, grow: 1, basis: 0 },
];
new HStack(panels).render(80);
// left gets 53 columns and right gets 27
```

The first panel gets 40 of 80 columns, the second only 20 of the 40 that are left, and the rest is shared in the same way. Three equal panels in 90 columns get 42, 29 and 19. Panels with the weights 1 and 3 get 25 and 55. The same happens when panels shrink.

**The correct behavior.** Two equal panels get 40 columns each, three get 30 each, and the weights 1 and 3 give 20 and 60.

### An inline formula joins a number and the fraction beside it

**The contract.** `formatFraction` puts parentheses around parts with several signs, so that the value of the formula stays the same.

**The error.** Only the inside of the fraction is protected. Nothing separates the fraction from the text beside it.

```ts
renderLatex('2\\frac{1}{2}'); // "21/2"
renderLatex('\\frac{1}{2}\\frac{3}{4}'); // "1/23/4"
renderLatex('\\sqrt{2}3'); // "√23"
renderLatex('\\frac{a}{b}^2'); // "a/b²"
```

Two and a half becomes twenty-one halves. The last line is the second bug of the table: the power belongs to the whole fraction, but the text shows it on b.

**The correct behavior.** The texts keep the value, as in `2 1/2`, `(1/2)(3/4)`, `√2·3` and `(a/b)²`.

### `parseKey` does not know two sequences of Home and End

**The contract.** If `matchesKey(data, "home")` is true, then `parseKey(data)` returns `"home"`.

**The error.** `matchesKey` reads a table with four sequences for Home. `parseKey` compares with a list of its own that lacks some of them.

```ts
matchesKey('\x1b[1~', 'home'); // true
parseKey('\x1b[1~'); // undefined
matchesKey('\x1b[4~', 'end'); // true
parseKey('\x1b[4~'); // undefined
```

The Linux console and `screen` send these sequences.

**The correct behavior.** `parseKey` returns `"home"` and `"end"`.

### An image that fits exactly gets one row too many

**The contract.** The number of rows is the smallest one that holds the scaled image.

**The error.** The scale is calculated as a fraction and then multiplied again. The rounding error of these steps moves a whole number just above itself, and `Math.ceil` adds a row.

```ts
calculateImageRows({ widthPx: 35, heightPx: 21 }, 10); // 4
```

With cells of 9 × 18 pixels, the image is 90 pixels wide and 54 pixels high, which is exactly 3 rows.

**The correct behavior.** The result is `3`. A multiplication before the division avoids the error.

## Suspected bugs

| Suspected bug                                                                                                                                     | Affected                               | Why we are not sure                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------- |
| **An old text of spaces inserts text.** If the old text of an edit is three spaces, the edit of a file with the text `a` succeeds and gives `Xa`. | `applyEditsToNormalizedContent`        | Only the empty text is documented as an error.                   |
| **The range of a read shows its end before its start.** Line 5 with a limit of 0 gives `:5-4`.                                                    | `formatReadLineRange`                  | A limit of 0 may never occur.                                    |
| **Two frontmatter marks with four dashes count as frontmatter.** A text that starts with `----` loses its first part.                             | `parseFrontmatter`, `stripFrontmatter` | Such files are rare, and the parser may be simple on purpose.    |
| **Letters after the number of an HTML entity are ignored.** `&#65abc;` becomes `A`.                                                               | `decodeHtmlEntityAt`                   | The input comes from a highlighter that writes no such entities. |
| **Thai and Lao vowels in a link address change.** The output replaces the letter for “am” with two letters, also inside the address of a link.    | `normalizeTerminalOutput`              | Addresses mostly encode these letters.                           |
| **A wide character in a width of one column gives empty lines.**                                                                                  | `wrapTextWithAnsi`                     | No correct output fits in this width.                            |
| **The number of removed characters is one too small.** This happens if the cut keeps half an emoji out of the text.                               | `truncateForSummary`                   | The number is only information for the model.                    |
| **The size of the context leaves out tokens that were written to the cache.**                                                                     | `isContextOverflow`                    | We do not know which providers report them apart from the input. |

## Why coverage stops here

Most of this code draws a terminal. Its components are classes with fields that hold other components, lists and timers. One member of the layout components has a constant symbol as its name, and VerifyScript then checks no method of the class, nor of the classes that extend it. Support for these classes would extend coverage the most. Support for lists of objects, promises and tables that the program calculates would follow.

The table lists all 1,813 functions that are not verified. Each counts once, under the first message that VerifyScript reports for it with a contract. Callbacks and local functions without a message of their own count with the function around them. The last three rows are not limits of the language: these functions call a function from another row, need more than the solver decides, or have no claim that says more than their code.

| Limitation                                                                                                                                            | Functions | Example                   | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classes with a member whose name is a constant symbol, such as the layout components, and the classes that extend them                                | 287       | `setFocus`                | [#2481](https://github.com/bhouston/verifyscript/issues/2481), [#2604](https://github.com/bhouston/verifyscript/issues/2604)                                                                                                                                                                                                                                                             |
| Objects that a function changes and returns, inner fields with `?.`, and local functions with a pattern as a parameter                                | 156       | `getLayoutBoxesAt`        | [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2808](https://github.com/bhouston/verifyscript/issues/2808), [#3001](https://github.com/bhouston/verifyscript/issues/3001)                                                                                                                               |
| Module constants with a segmenter, a calculated table or a parser, or that a call can change                                                          | 149       | `oklabToLinearSrgb`       | [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2648](https://github.com/bhouston/verifyscript/issues/2648), [#2785](https://github.com/bhouston/verifyscript/issues/2785)                                                                                                                                                                                              |
| Functions that return a promise other than a simple value, or wait for an unchecked call                                                              | 140       | `fetchWithRetry`          | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                               |
| Arrays of objects or of arrays that a function returns, sorts or changes                                                                              | 139       | `distribute`              | [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2793](https://github.com/bhouston/verifyscript/issues/2793)                                                                                                                               |
| Functions in an object or an argument instead of a declaration                                                                                        | 86        | `withClientIdentity`      | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                            |
| Built-in objects such as `AbortSignal`, `Buffer` and `URL`                                                                                            | 83        | `getPngDimensions`        | [#2591](https://github.com/bhouston/verifyscript/issues/2591), [#2592](https://github.com/bhouston/verifyscript/issues/2592), [#2868](https://github.com/bhouston/verifyscript/issues/2868)                                                                                                                                                                                              |
| Functions of Node or another package without a contract, and values of their types                                                                    | 72        | `canonicalizePath`        | On purpose                                                                                                                                                                                                                                                                                                                                                                               |
| Functions that write to the terminal, change a variable of the function around them, or contain other statements that are not supported               | 68        | `clearLine`               | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2778](https://github.com/bhouston/verifyscript/issues/2778)                                                                                                                                                                                                                                                               |
| Fields of a class that can be an object, a list or a timer, or `undefined`                                                                            | 59        | `getText`                 | [#2603](https://github.com/bhouston/verifyscript/issues/2603), [#2609](https://github.com/bhouston/verifyscript/issues/2609), [#2649](https://github.com/bhouston/verifyscript/issues/2649), [#2724](https://github.com/bhouston/verifyscript/issues/2724), [#2973](https://github.com/bhouston/verifyscript/issues/2973)                                                                |
| Functions that call a method of an object parameter, or a function parameter that can change something                                                | 54        | `fuzzyFilter`             | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2635](https://github.com/bhouston/verifyscript/issues/2635)                                                                                                                                                                                                                                                               |
| Maps and sets with objects or arrays as values, or without written types                                                                              | 43        | `createFileOps`           | [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631), [#2632](https://github.com/bhouston/verifyscript/issues/2632)                                                                                                                                                                                              |
| Two types with a field of the same name but another type                                                                                              | 43        | `applyQuoteStyle`         | [#2633](https://github.com/bhouston/verifyscript/issues/2633), [#2959](https://github.com/bhouston/verifyscript/issues/2959)                                                                                                                                                                                                                                                             |
| Unions of objects inside another object or list, and values of the type `unknown`                                                                     | 37        | `assertChatModel`         | [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2645](https://github.com/bhouston/verifyscript/issues/2645)                                                                                                                                                                                                                                                             |
| Methods of JavaScript such as `codePointAt`, `JSON.parse` and `Object.getPrototypeOf`, powers with a fraction, and texts of numbers with a fraction   | 36        | `srgbToLinear`            | [#2488](https://github.com/bhouston/verifyscript/issues/2488), [#2556](https://github.com/bhouston/verifyscript/issues/2556), [#2575](https://github.com/bhouston/verifyscript/issues/2575), [#2676](https://github.com/bhouston/verifyscript/issues/2676), [#2807](https://github.com/bhouston/verifyscript/issues/2807), [#2857](https://github.com/bhouston/verifyscript/issues/2857) |
| Regular expressions with the flag `u` or `v`, a lookahead or a group in a repeated part                                                               | 31        | `normalizeTerminalOutput` | [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2417](https://github.com/bhouston/verifyscript/issues/2417), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2570](https://github.com/bhouston/verifyscript/issues/2570), [#3134](https://github.com/bhouston/verifyscript/issues/3134), [#3136](https://github.com/bhouston/verifyscript/issues/3136) |
| Functions with an optional parameter beside an object that can change, and methods that return an object from a field                                 | 19        | `createToolDefinition`    | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2973](https://github.com/bhouston/verifyscript/issues/2973)                                                                                                                                                                                              |
| Array callbacks that call a function with several statements or are a named function                                                                  | 18        | `normalizeForFuzzyMatch`  | [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2640](https://github.com/bhouston/verifyscript/issues/2640)                                                                                                                                                                                              |
| Module variables with an object                                                                                                                       | 18        | `getCapabilities`         | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2967](https://github.com/bhouston/verifyscript/issues/2967)                                                                                                                                                                                                                                                             |
| Default values that are an object or a constant from another place                                                                                    | 16        | `resolvePath`             | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2647](https://github.com/bhouston/verifyscript/issues/2647)                                                                                                                                                                                              |
| Classes that extend a class of Node or a generic class of the project                                                                                 | 13        | `process`                 | [#2603](https://github.com/bhouston/verifyscript/issues/2603)                                                                                                                                                                                                                                                                                                                            |
| Functions in files that import a JSON file with code or data, directly or through another file                                                        | 12        | `shouldCompact`           | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                                                                                                                                                                                                                            |
| Class fields that come from an options parameter with the default `{}`                                                                                | 10        | `getPaddingX`             | [#3137](https://github.com/bhouston/verifyscript/issues/3137)                                                                                                                                                                                                                                                                                                                            |
| Local functions that read an array of the function around them or change its variables                                                                | 9         | `read16`                  | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                              |
| Functions that read `process`                                                                                                                         | 8         | `getNativeClipboard`      | [#2627](https://github.com/bhouston/verifyscript/issues/2627), [#2947](https://github.com/bhouston/verifyscript/issues/2947)                                                                                                                                                                                                                                                             |
| Generator functions                                                                                                                                   | 2         | `segmentGraphemes`        | [#2282](https://github.com/bhouston/verifyscript/issues/2282)                                                                                                                                                                                                                                                                                                                            |
| Functions that call a function or create an object that is not verified                                                                               | 165       | `rgbToOkhsl`              | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                              |
| Functions whose claim or range of integers the solver does not decide                                                                                 | 28        | `parseNoProxyEntry`       | [#2596](https://github.com/bhouston/verifyscript/issues/2596), [#2653](https://github.com/bhouston/verifyscript/issues/2653)                                                                                                                                                                                                                                                             |
| Small functions without a claim that says more than their code, one whose claim fails because of a bug above, and callbacks inside verified functions | 12        | `clampSize`               | Not a limitation                                                                                                                                                                                                                                                                                                                                                                         |

In the [size example](https://github.com/bhouston/verifyscript/issues/3138), a missing or nonfinite value selects an `int` fallback. Otherwise the function returns `Math.max(0, Math.floor(value))`. VerifyScript proves that the result is nonnegative whenever the fallback is nonnegative.

A file that imports JSON data also stops the check of every file that is connected to it by imports. The tools, their output and the summaries of long sessions reach the model catalog this way, so the study has no contracts in `compaction.ts`, `render-utils.ts` and most files with a tool ([#2202](https://github.com/bhouston/verifyscript/issues/2202)).

Some limits only changed the code or this table:

- A written data field with the name of a method, or with the name of a field of another class, stops the contracts of that class. The branch renames four such fields ([#2959](https://github.com/bhouston/verifyscript/issues/2959), [#2971](https://github.com/bhouston/verifyscript/issues/2971)).
- VerifyScript crashes if a list holds texts from a type with thousands of values. The names of keys are such a type with 6,306 values. To fill the table, we gave one function outside the five folders a simpler type ([#3135](https://github.com/bhouston/verifyscript/issues/3135)).
- A group inside a repeated group of a regular expression can have any value, so VerifyScript reports a wrong counterexample for a true claim about it ([#3134](https://github.com/bhouston/verifyscript/issues/3134)).

## Scope

We studied five folders with much calculation and parsing: `packages/tui/src`, which draws the terminal, `packages/ai/src/utils`, and `packages/coding-agent/src/utils`, `packages/coding-agent/src/core/tools` and `packages/coding-agent/src/core/compaction`. The total counts the functions of these folders. We did not study the rest of the project, such as the agent loop, the providers of the models, the extensions and the apps.

The contracts cover escape sequences, keys, sizes and image commands of the terminal, shortened texts, line endings and line ranges of the edit tool, the repair of JSON texts, image headers, paths, versions, and the stored values of the components. Of the 191 contracts, 19 allow only one result for each permitted input, and 4 of these repeat the body. 109 allow more than one result. For the other 63, the review of VerifyScript gives no answer. The weakest contracts are those of the functions that recognize sequences and image formats. They mostly say which inputs do not match.

A `@requires` clause limits some numbers, for example to lengths of up to one billion. The one of `retryDelayMs` also excludes delays with a fraction because of the bug above. Code without a contract calls functions with a `@requires` clause in 82 places, and nothing checks these calls. The check needs no assumptions about imported packages.

The branch rewrites some code without a change in behavior:

- Parameters, fields and results that hold whole numbers have the type `int`, which is another name for `number`.
- `getReplacementLineRange` names its result type and takes a readonly list, as `startsWith` does.
- `ansiCodeLength`, `isEscaped`, `getLineEndingAt`, `isSpanOpenTagStart` and `repairJson` read a character with `charAt`. `isControlCharacter` and `escapeControlCharacter` use `charCodeAt`.
- Four regular expressions use the flag `u` instead of `v`, and two that need `v` are created with `new RegExp`.
- The signature of a PNG file is frozen, and `detectSupportedImageMimeType` copies it. The table of the keypad holds numbers instead of constants.
- `normalizeWindowsShellPath`, `getKittyImageRowsFromControls`, `parseModifyOtherKeysSequence` and `parseUnmodifiedKittyPrintableCodepoint` treat a missing part of a match as an empty text, which never happens.
- `sliceHead`, `sliceTail` and `detectSupportedImageMimeType` test an index before they use it.
- `splitLinesForCounting`, `ownedSlice`, `stripBom` and `hasUnsafeGitInstallPart` use a slice, an optional parameter, a local or a loop with an index.
- Four fields that only one file uses have other names: in `Spacer`, `WheelScrollAccelerator`, `SettingsList` and the search of `TuiAltScreen`.

We ran the tests of the three packages before and after these changes, with the same results. In `packages/tui`, 1,224 tests pass and one is skipped. In `packages/ai`, 1,205 tests pass and 9 fail, and in `packages/coding-agent`, 1,313 pass and 44 fail. In these two packages, 113 and 214 test files also fail without our changes, because we did not build the project and its model data is not in the repository. The type check of the files with contracts passes.

[`verifyscript.test.mjs`](https://github.com/bhouston/pi/blob/verifyscript-contracts/verifyscript.test.mjs) calls 31 properties with generated inputs, mostly for functions that VerifyScript cannot verify. It finds no failure, which proves nothing.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 156 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 100 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
