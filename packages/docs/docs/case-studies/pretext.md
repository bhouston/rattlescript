---
title: Formal Verification of Pretext
sidebar_label: Pretext
---

# Formal Verification of Pretext

[Pretext](https://github.com/chenglou/pretext) calculates how a browser wraps a text into lines, and how high the text is, without a layout by the browser. We used VerifyScript to formally check contracts on **68 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/pretext.git
cd pretext
bun install --frozen-lockfile
bun run verify
```

## Example contract

[`findPreparedLineStart`](https://github.com/bhouston/pretext/blob/verifyscript-case-study/src/line-break.ts) finds the piece of text that the next line starts with. The contract says that a line never starts with a space or a soft hyphen that takes no room there, and that a line keeps its place if it can start where the last one ended.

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

A prepared text stores several parallel lists in a single record. The result type of `countPreparedLines` combines fields from different types ([#2197](https://github.com/bhouston/verifyscript/issues/2197)). The callback in `walkLineRanges` can depend on state outside the line calculation ([#491](https://github.com/bhouston/verifyscript/issues/491)).
