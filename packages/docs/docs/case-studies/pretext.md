---
title: Formal Verification of Pretext
sidebar_label: Pretext
---

# Formal Verification of Pretext

[Pretext](https://github.com/chenglou/pretext) calculates how a browser wraps a text into lines, and how high the text is, without a layout by the browser. We verified contracts on **68 of 228 functions and methods** and found that text with emoji measures too wide if the font size is written as `calc(24px / 2)` or `12PX`.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 68 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   31 |                37 |                17 |              3 |    44 |         4 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/pretext.git
cd pretext
bun install --frozen-lockfile
bun run verify
```

The batch review reproduced all 68 contract proofs.

## Example contract

[`findPreparedLineStart`](https://github.com/bhouston/pretext/blob/verifyscript-contracts/src/line-break.ts) finds the piece of text that the next line starts with. The contract says that a line never starts with a space or a soft hyphen that takes no room there, and that a line keeps its place if it can start where the last one ended.

```ts
/**
 * @requires 0 <= start && start < segmentCount && segmentCount <= segmentFlags.length
 * @ensures inText: result === -1 || start <= result && result < segmentCount
 * @ensures renderable: implies(result >= 0, segmentFlags[result] < DROPPED && segmentFlags[result] % 16 !== SPACE && segmentFlags[result] % 16 !== SOFT_HYPHEN || segmentFlags[result] % 16 === HARD_BREAK)
 * @ensures content: implies(segmentFlags[start] < DROPPED && segmentFlags[start] % 16 !== SPACE && segmentFlags[start] % 16 !== SOFT_HYPHEN && segmentFlags[start] % 16 !== HARD_BREAK, result === start)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                           | Affected                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Emoji are measured too wide if the font size is not a plain number of `px`.** In Chrome on macOS with a high-resolution screen, `Nice 😀😀😀` in `calc(24px / 2) Arial` needs 2 lines at a width of 64 pixels. The page shows 1 line, and so does Pretext for `12px Arial`. | `prepare`, `prepareWithSegments`, `prepareRichInline` |

### Emoji are measured too wide if the font size is not a plain number of `px`

On macOS with a high-resolution screen, the canvas of Chrome measures a small emoji wider than the page draws it. Pretext subtracts the difference.

**The contract.** A text is as wide in Pretext as on the page. We checked this with generated inputs, because VerifyScript cannot check the function that reads the font size. The inputs write one font size as `12px`, `12PX` and `calc(24px / 2)`. With `12px` no input fails.

**The error.** `parseFontSize` takes the first number in front of `px`, which is 24 in `calc(24px / 2)`, and uses 16 if it finds none, as in `12PX`. Pretext then compares the width of an emoji with this size. The emoji is 15 pixels wide in the canvas, so it seems right for a font of 16 or 24 pixels, and Pretext does not correct it.

| Font                   | Width in Pretext | Width on the page | Lines in Pretext at 64 pixels | Lines on the page |
| ---------------------- | ---------------- | ----------------- | ----------------------------- | ----------------- |
| `12px Arial`           | 63.34            | 63.34             | 1                             | 1                 |
| `12PX Arial`           | 72.34            | 63.34             | 2                             | 1                 |
| `calc(24px / 2) Arial` | 72.34            | 63.34             | 2                             | 1                 |

These are the results for `Nice 😀😀😀` in Chrome 159 with 2 device pixels per CSS pixel.

**The correct behavior.** All three fonts are the same font. The documentation asks for a size in `px` and says that `font` has the format of the `font` of a canvas, which accepts all three. CSS does not distinguish `px` and `PX`.

## Why coverage stops here

Pretext prepares a text once and keeps the result in one record, with a list for each fact about the pieces of the text. Many of these lists are `null` if the text does not need them. The functions that measure and lay out the text take this record, so support for lists that can be `null` would extend the coverage the most. The tables of Unicode data are typed arrays inside records, which stops the functions that read them and their callers.

The table lists all 160 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                       | Functions | Example                | Issue                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The prepared text: a record with lists or rows of lists that can be `null`, and parameters and results with an intersection type | 37        | `countPreparedLines`   | [#2486](https://github.com/bhouston/verifyscript/issues/2486), [#2487](https://github.com/bhouston/verifyscript/issues/2487), [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2285](https://github.com/bhouston/verifyscript/issues/2285) |
| The measurements of a font: a record that changes and holds maps, a canvas and lists that can be `null`                          | 29        | `getSegmentMetrics`    | [#2486](https://github.com/bhouston/verifyscript/issues/2486), [#1651](https://github.com/bhouston/verifyscript/issues/1651), [#2411](https://github.com/bhouston/verifyscript/issues/2411)                                                                |
| Typed arrays in a field of a record, and functions that create, return or change a typed array                                   | 28        | `findGraphemeEnds`     | [#1654](https://github.com/bhouston/verifyscript/issues/1654), [#2062](https://github.com/bhouston/verifyscript/issues/2062), [#2063](https://github.com/bhouston/verifyscript/issues/2063), [#2140](https://github.com/bhouston/verifyscript/issues/2140) |
| Module variables that change, such as caches and tables that are unpacked at the first use                                       | 14        | `getBlinkLineBreaks`   | [#2166](https://github.com/bhouston/verifyscript/issues/2166)                                                                                                                                                                                              |
| Calls of a function that is not verified for one of the other reasons                                                            | 14        | `isComplexContext`     | Follows from the other rows                                                                                                                                                                                                                                |
| The canvas, the page and `navigator`                                                                                             | 12        | `hasFamily`            | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1859](https://github.com/bhouston/verifyscript/issues/1859)                                                                                                                               |
| Functions inside another function, and callbacks                                                                                 | 12        | `walkLineRanges`       | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                |
| Regular expressions with the flag `u`, with groups, as a result, or with a callback in `replace`                                 | 5         | `textMayContainEmoji`  | [#1586](https://github.com/bhouston/verifyscript/issues/1586), [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2426](https://github.com/bhouston/verifyscript/issues/2426)                                                                |
| `codePointAt`                                                                                                                    | 4         | `needsComplexTextPath` | [#2488](https://github.com/bhouston/verifyscript/issues/2488)                                                                                                                                                                                              |
| `Intl.Segmenter`                                                                                                                 | 3         | `getWordSegmenter`     | [#1735](https://github.com/bhouston/verifyscript/issues/1735), [#2289](https://github.com/bhouston/verifyscript/issues/2289)                                                                                                                               |
| The range of `Math.round(x)` as an argument of the type `int`                                                                    | 2         | `getTabAdvance`        | [#2489](https://github.com/bhouston/verifyscript/issues/2489)                                                                                                                                                                                              |

Other limitations made us rewrite code or drop a claim:

- A contract for an empty list fails with a wrong counterexample if the function adds up the list in a loop and compares the sum with a number ([#2485](https://github.com/bhouston/verifyscript/issues/2485)). `vsc replay` reports that the input does not reproduce the failure. This affects `addUpTo`.
- A module constant that is calculated from imported constants has an unknown value ([#2490](https://github.com/bhouston/verifyscript/issues/2490)). The branch moves `BREAK_AFTER_KINDS` to the file of the constants that it combines.
- `2 ** -17` is not supported, so the branch writes `1 / 131072`.
- `i++` as a value inside a condition has to become a separate statement.
- The type declarations of Bun change the standard library, which VerifyScript [rejects on purpose](../tsconfig.md#declarations-that-are-rejected). The check uses a `tsconfig` file without them.

## Scope

The total covers all functions in `src`. It leaves out the tests, the test data and the generated tables of Unicode data there, and everything outside `src`: the pages, the harness that compares Pretext with browsers, the text samples and the scripts. We tried every function in `src`.

The contracts cover line starts and line ends, white space, the kinds of text segments, letter spacing, tab stops, the kerning of fullwidth marks, and the classes of characters. Many of them are small functions that the larger ones call. The functions that walk through the lines of a text are not verified.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 20 of the 68 contracts allow only one result, and 3 of these repeat the body. 40 allow more than one, because they state only part of the behavior. The review gives no answer for the other 8.

The function `hasProperty` looks up Unicode properties with regular expressions. VerifyScript does not check it and takes its contract as given. The contract says which characters below U+0370 are combining marks, and that the two zero-width joiners are not.

Some verified functions are calculations that the branch moves out of a larger function, and the original functions call them. The 341 tests of the project pass before and after these changes. The branch also checks the public functions with generated inputs and a simple canvas: every way to lay out a text gives the same lines, a wider box never needs more lines, and paragraphs prepared apart have as many lines as the whole text.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 68 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 31 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
