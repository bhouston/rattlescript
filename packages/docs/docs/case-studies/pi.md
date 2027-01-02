---
title: Formal Verification of pi
sidebar_label: pi
---

# Formal Verification of pi

[pi](https://github.com/earendil-works/pi) is an AI coding agent for the terminal. We used VerifyScript to formally check contracts on **191 functions and methods** and found **25 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/pi.git
cd pi
npm ci --ignore-scripts
npm run verify
```

## Example contract

[`sliceHead`](https://github.com/bhouston/pi/blob/verifyscript-case-study/packages/coding-agent/src/core/tools/truncate.ts) shortens the output of a tool without half of an emoji at the end. The contract says that the result is the start of the text, that it is not longer than the limit, and that it leaves out at most one unit that would fit.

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

Terminal rendering relies on callbacks that change local state, as in `clearLine` ([#491](https://github.com/bhouston/verifyscript/issues/491)). Calculated lookup tables also affect color conversion in `oklabToLinearSrgb` ([#2785](https://github.com/bhouston/verifyscript/issues/2785)). Some length bounds stop at one billion, and `retryDelayMs` excludes fractional delays.
