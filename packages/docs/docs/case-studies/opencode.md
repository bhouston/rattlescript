---
title: Formal Verification of OpenCode
sidebar_label: OpenCode
---

# Formal Verification of OpenCode

[OpenCode](https://github.com/anomalyco/opencode) is an AI coding agent for the terminal. We used VerifyScript to formally check contracts on **217 functions and methods** and found **18 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/opencode.git
cd opencode
bun install --frozen-lockfile
bun run verify
```

## Example contract

[`centeredSpanStart`](https://github.com/bhouston/opencode/blob/verifyscript-case-study/packages/merman/src/core/geometry.ts) places a label in the middle of a free range of a diagram. The contract says that a label that fits stays inside the range, and that the space on both sides differs by at most one cell.

```ts
/**
 * @requires Math.abs(span.start) <= 1000000 && Math.abs(span.end) <= 1000000 && span.start <= span.end
 * @requires 0 <= width && width <= 1000000
 * @ensures fits: implies(width <= span.end - span.start + 1, result >= span.start && result + width - 1 <= span.end)
 * @ensures sameSpaceOnBothSides: (span.end - (result + width - 1)) - (result - span.start) >= 0 && (span.end - (result + width - 1)) - (result - span.start) <= 1
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                        | Affected                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **An inline fraction loses its parentheses under a power.** `\frac{a}{b}^2` becomes `a/b²`, which reads as a divided by b².                                                                                                                                                                                | `inlineLatexText`, `renderInlineLatex`            |
| **A patch changes the line endings of Windows files.** Replacing one line of a file with CRLF line endings writes that line and its context lines with LF. The rest keeps CRLF.                                                                                                                            | `derive`                                          |
| **Simplified Chinese in Hong Kong selects Traditional Chinese.** `zh-Hans-HK` and `zh-Hans-TW` give `zht`.                                                                                                                                                                                                 | `detectFromLanguages`, `detectFromAcceptLanguage` |
| **Other languages with the same first letters select the wrong translation.** `kok-IN` (Konkani) gives Korean, also with English as the second choice. `arn-CL` (Mapudungun) gives Arabic.                                                                                                                 | `detectFromLanguages`, `detectFromAcceptLanguage` |
| **A language that the browser refuses is selected.** `fi, de;q=0` gives German, although `q=0` means “not acceptable”. ([known](https://github.com/anomalyco/opencode/issues/77554))                                                                                                                       | `detectFromAcceptLanguage`                        |
| **A duration of almost a minute shows 60 seconds.** 59,950 to 59,999 milliseconds give `60.0s`, and 60,000 give `1m 0s`.                                                                                                                                                                                   | `duration`                                        |
| **Title case breaks words with accents and apostrophes.** `crème brûlée` becomes `CrèMe BrûLéE`, and `don't` becomes `Don'T`.                                                                                                                                                                              | `titlecase`                                       |
| **A color inside delimiters or a matrix makes a formula fail.** `\left(\color{red}x\right)` throws `Unexpected \right`. `\color{red}x` alone works.                                                                                                                                                        | `parseLatex`, `renderLatex`, `inlineLatexText`    |
| **A month in a Gantt chart lasts one minute.** The duration `1M` is read like `1m`. In Mermaid, `M` stands for months.                                                                                                                                                                                     | `parseMermaidGanttDiagram`                        |
| **A Git graph refuses valid commits.** After `commit id: "commit-1"`, a plain `commit` fails with `Duplicate commit id "commit-1"`, because the generated name is the same.                                                                                                                                | `parseMermaidGitGraphDiagram`                     |
| **A quoted flowchart label with `:::` stops the whole diagram.** `A["std::vector::: x"] --> B` fails with `Unsupported syntax`.                                                                                                                                                                            | `parseMermaidFlowchartDiagram`                    |
| **Labels with two quoted parts lose the outer quotes.** `"x" and "y"` is drawn as `x" and "y`.                                                                                                                                                                                                             | `stripMermaidQuotes`                              |
| **Mathematical letters outside the basic plane are cut in half.** `x^𝟐` draws two broken characters, and `𝑥` has the width 2.                                                                                                                                                                              | `parseLatex`, `renderLatex`                       |
| **A locale cookie with a broken escape throws.** `oc_locale=%E0` ends in a `URIError`. Other unknown values give `null`. This needs a damaged cookie.                                                                                                                                                      | `localeFromCookieHeader`                          |
| **A path with two slashes after the locale loses its site.** `/de//example.com/x` becomes `//example.com/x`, which a browser reads as another host. This needs an unusual path.                                                                                                                            | `strip`                                           |
| **Shortening to one character or less gives a longer text.** `truncateLeft("hello", 1)` is `…hello`, and `truncate("hello", 0)` is `hell…`. This needs a very narrow terminal. ([known](https://github.com/anomalyco/opencode/issues/37368)) ([known](https://github.com/anomalyco/opencode/issues/45183)) | `truncateLeft`, `truncate`                        |
| **Shortening a file name to 0 characters gives 9.** `getFilenameTruncated("hello.txt", 0)` is `hello.tx…`. `truncateMiddle` returns an empty text there. This needs the unusual limit 0. ([known](https://github.com/anomalyco/opencode/issues/45184))                                                     | `getFilenameTruncated`                            |
| **Names of built-in object members count as LaTeX accents.** `\toString{x}` gives `xundefined` in a line, not an error. This needs an unusual command.                                                                                                                                                     | `parseLatex`, `inlineLatexText`                   |

### An inline fraction loses its parentheses under a power

**The contract.** A script belongs to its whole base. The comment on the helper `group` says that it puts several atoms in parentheses, “so `/`, `^` and `√` take all of it”.

**The error.** The base of a script does not go through `group`.

```ts
inlineLatexText('\\frac{a}{b}^2'); // "a/b²"
```

`linear` in [`inline.ts`](https://github.com/bhouston/opencode/blob/verifyscript-case-study/packages/latex/src/inline.ts) turns the fraction into a row with a slash and appends the exponent to the row. We could write no honest contract for this case.

**The correct behavior.** `(a/b)²`.

### A patch changes the line endings of Windows files

**The contract.** A patch changes the lines that it names and keeps the others. The edit tool of the project documents that it preserves existing LF and CRLF line endings.

**The error.** The file `a`, `b`, `d` has CRLF line endings, and the patch replaces `b` by `c` with `a` as context.

```ts
derive('a', chunks, 'a\r\nb\r\nd\r\n').content; // "a\nc\nd\r\n"
```

The search ignores the `\r` at the end of a line, but the replacement in [`patch.ts`](https://github.com/bhouston/opencode/blob/verifyscript-case-study/packages/util/src/patch.ts) writes the lines of the patch, which have none.

**The correct behavior.** `"a\r\nc\r\nd\r\n"`.

### Simplified Chinese in Hong Kong selects Traditional Chinese

**The contract.** `Hans` in a language tag stands for the simplified script and `Hant` for the traditional one. The site itself uses `zh-Hans` and `zh-Hant` as the tags of its two translations.

**The error.** `match` in [`index.ts`](https://github.com/bhouston/opencode/blob/verifyscript-case-study/packages/locale/src/index.ts) looks for `-hk`, `-tw` and `-mo` and never for `hans`.

```ts
detectFromLanguages(['zh-Hans']); // "zh"
detectFromLanguages(['zh-Hans-HK']); // "zht"
```

**The correct behavior.** `zh` for both. The region matters only for a tag without a script.

### A color inside delimiters or a matrix makes a formula fail

**The contract.** `\color` applies to the rest of its group, so it ends where the group ends.

**The error.** [`parser.ts`](https://github.com/bhouston/opencode/blob/verifyscript-case-study/packages/latex/src/parser.ts) reads the rest of the row without the end of the surrounding construct. It reads on to `\right`, `&` or `\end` and stops there with an error.

```ts
renderLatexToString('\\left(\\color{red}x\\right)'); // LatexParseError: Unexpected \right at offset 18
```

**The correct behavior.** The same picture as `\left(x\right)`, with a red x.

## Suspected bugs

| Suspected bug                                                                                                                                                                          | Affected                      | Why we are not sure                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Splitting a patch of two files never ends.** `splitRows` does not move on at the line `diff --git` between two hunks. VerifyScript answers “Loop measure did not strictly decrease”. | `splitPatchHunks`             | The parts of the application that we found pass the patch of one file. A permission request with only a combined patch, for example from a plugin, would reach it. |
| **A negative limit keeps most of the text.** `head("hello", -1)` gives `hell`.                                                                                                         | `head`                        | The documentation does not mention negative limits.                                                                                                                |
| **A locale with a query stays in the path.** `strip("/de?x=1")` gives `/de?x=1`.                                                                                                       | `strip`                       | The parameter is called `pathname`, which has no query.                                                                                                            |
| **An impossible date moves to the next month.** A Gantt task on `2024-02-31` starts on March 2.                                                                                        | `parseMermaidGanttDiagram`    | Mermaid may accept such dates too.                                                                                                                                 |
| **`%%` inside a Gantt label starts a comment.** `Reach 50%% off :a, 2024-02-01, 1d` fails with `Unsupported syntax`.                                                                   | `parseMermaidGanttDiagram`    | Mermaid documents comments only on lines of their own, but the parser may cut them on purpose.                                                                     |
| **A second `participant A` removes the name from `A as Alice`.**                                                                                                                       | `parseMermaidSequenceDiagram` | The last declaration may win on purpose.                                                                                                                           |
| **The number of hidden lines is too small.** For 10 lines and 30 characters, the text says `(6 earlier lines)` but shows one full line and a part of another.                          | `collapseShellOutput`         | The number may count only the lines that the line limit hides.                                                                                                     |
| **Shortening in the middle cuts an emoji in half.** `truncateMiddle("a😀b😀c", 4)` contains half an emoji.                                                                             | `truncateMiddle`              | The limit counts code units. Another helper of the project avoids such cuts.                                                                                       |
| **Billions are shown as thousands of millions.** 1,000,000,000 gives `1000.0M`.                                                                                                        | `number`                      | Such token counts may never occur.                                                                                                                                 |
| **A date field accepts `1`.** It also accepts February 30.                                                                                                                             | `formValidateValue`           | The check may be meant only as a rough one.                                                                                                                        |
| **A POSIX path with a colon counts as a Windows path.** `/:a\b` becomes `/:a/b`.                                                                                                       | `comparablePath`              | Such names are very rare.                                                                                                                                          |

## Why coverage stops here

The command reports 145 verified declarations and 65 diagnostics. For instance, a write to a session identifier can supply a string outside the declared format. Some callers also rely on regular expressions that the verifier cannot show are unchanged.

The study covers selected utilities for diagrams, locales, LaTeX and the terminal. Coordinate proofs require bounded integers, usually up to one million. The shortening functions exclude limits of zero and one. Callbacks that change a diagram and local functions that share arrays, such as those in `dataCodewords`, require reasoning about captured state ([#491](https://github.com/bhouston/verifyscript/issues/491)). The check assumes that `string-width` returns a nonnegative integer and that `decodeHTMLStrict` leaves text without an ampersand unchanged.
