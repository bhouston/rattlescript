---
title: Formal Verification of OpenCode
sidebar_label: OpenCode
---

# Formal Verification of OpenCode

[OpenCode](https://github.com/anomalyco/opencode) is an AI coding agent for the terminal. We previously verified contracts on **217 of 2,252 functions and methods** in five of its folders and found that inline formulas lose the parentheses of a fraction, that patches change the line endings of Windows files, and that some languages select the wrong translation.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 217 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  102 |                45 |                54 |              2 |    79 |        12 |      70 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/opencode.git
cd opencode
bun install --frozen-lockfile
bun run verify
```

The batch review reproduced 147 of the 217 contract proofs and left 70 unmatched.

## Example contract

[`centeredSpanStart`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/packages/merman/src/core/geometry.ts) places a label in the middle of a free range of a diagram. The contract says that a label that fits stays inside the range, and that the space on both sides differs by at most one cell.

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

`linear` in [`inline.ts`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/packages/latex/src/inline.ts) turns the fraction into a row with a slash and appends the exponent to the row. We could write no honest contract for this case.

**The correct behavior.** `(a/b)²`.

### A patch changes the line endings of Windows files

**The contract.** A patch changes the lines that it names and keeps the others. The edit tool of the project documents that it preserves existing LF and CRLF line endings.

**The error.** The file `a`, `b`, `d` has CRLF line endings, and the patch replaces `b` by `c` with `a` as context.

```ts
derive('a', chunks, 'a\r\nb\r\nd\r\n').content; // "a\nc\nd\r\n"
```

The search ignores the `\r` at the end of a line, but the replacement in [`patch.ts`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/packages/util/src/patch.ts) writes the lines of the patch, which have none.

**The correct behavior.** `"a\r\nc\r\nd\r\n"`.

### Simplified Chinese in Hong Kong selects Traditional Chinese

**The contract.** `Hans` in a language tag stands for the simplified script and `Hant` for the traditional one. The site itself uses `zh-Hans` and `zh-Hant` as the tags of its two translations.

**The error.** `match` in [`index.ts`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/packages/locale/src/index.ts) looks for `-hk`, `-tw` and `-mo` and never for `hans`.

```ts
detectFromLanguages(['zh-Hans']); // "zh"
detectFromLanguages(['zh-Hans-HK']); // "zht"
```

**The correct behavior.** `zh` for both. The region matters only for a tag without a script.

### A color inside delimiters or a matrix makes a formula fail

**The contract.** `\color` applies to the rest of its group, so it ends where the group ends.

**The error.** [`parser.ts`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/packages/latex/src/parser.ts) reads the rest of the row without the end of the surrounding construct. It reads on to `\right`, `&` or `\end` and stops there with an error.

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

Most of this code draws and arranges diagrams. It keeps nodes and edges in maps, changes them step by step and writes characters into a grid. VerifyScript checks the calculations with coordinates below that level, but few functions that work on a whole diagram. Support for maps of unions and arrays, for generators, and for changing objects with arrays inside would extend coverage the most.

The table lists all 2,035 functions that are not verified. Each counts once, under the first message that VerifyScript reports for it with a contract. Callbacks and local functions without a message of their own count with the function around them. The last three rows are not limits of the language: these functions call a function from another row, need more than the solver decides, or have no claim that says more than their code.

| Limitation                                                                                                                      | Functions | Example                         | Issue                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Maps and sets whose values are arrays, sets, other maps, objects that the function creates, or unions of objects                | 178       | `avoidNodeObstacles`            | [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631)                                                                                                                                                                                                              |
| Generator functions, above all the ones passed to `Effect.gen` and `Effect.fn`, with the functions inside them                  | 173       | `trim`                          | [#2282](https://github.com/bhouston/verifyscript/issues/2282)                                                                                                                                                                                                                                                                             |
| Members of a namespace                                                                                                          | 129       | `tryAcquireLockDir`             | [On purpose](../unsupported.md#namespaces)                                                                                                                                                                                                                                                                                                |
| Objects that can change, if two of their types have a field of the same name that is optional or of another type in one of them | 125       | `separateTopLevelItems`         | [#2633](https://github.com/bhouston/verifyscript/issues/2633)                                                                                                                                                                                                                                                                             |
| Functions that take an instance of a generic class, such as the drawing grid                                                    | 108       | `drawNode`                      | [#2634](https://github.com/bhouston/verifyscript/issues/2634), [#2635](https://github.com/bhouston/verifyscript/issues/2635)                                                                                                                                                                                                              |
| Array methods on objects, such as `flatMap` and `sort`, and new objects with arrays inside another call or array                | 89        | `orderBranches`                 | [#2636](https://github.com/bhouston/verifyscript/issues/2636), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2638](https://github.com/bhouston/verifyscript/issues/2638)                                                                                                                                               |
| Functions that change an object with a field that holds an array of objects                                                     | 87        | `findBodySafePath`              | [#2639](https://github.com/bhouston/verifyscript/issues/2639)                                                                                                                                                                                                                                                                             |
| Array callbacks that call a function with several statements, are a named function, or search an array inside an element        | 85        | `pointIsContact`                | [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2640](https://github.com/bhouston/verifyscript/issues/2640)                                                                                                                                               |
| Results without a written type that are an object, and parameters with an intersection or `Extract` type                        | 83        | `activityCalendar`              | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2641](https://github.com/bhouston/verifyscript/issues/2641)                                                                                                                                               |
| Maps and sets created from an array, without written types                                                                      | 71        | `layerCrossings`                | [#2632](https://github.com/bhouston/verifyscript/issues/2632)                                                                                                                                                                                                                                                                             |
| Functions of Node, Effect or another package without a contract, and values of their types                                      | 70        | `collectStream`                 | On purpose                                                                                                                                                                                                                                                                                                                                |
| Results that are an array of arrays, or an array of objects without a written type                                              | 63        | `encode`                        | [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2643](https://github.com/bhouston/verifyscript/issues/2643)                                                                                                                                                                                                              |
| Imports through the `imports` map of the package                                                                                | 59        | `marqueeTextParts`              | [#2484](https://github.com/bhouston/verifyscript/issues/2484)                                                                                                                                                                                                                                                                             |
| Unions of objects inside another object or list, and values of the type `unknown`                                               | 57        | `scriptLabel`                   | [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2645](https://github.com/bhouston/verifyscript/issues/2645)                                                                                                                                                                                                              |
| Functions that call a function parameter that can change something, such as one that draws a cell                               | 51        | `createDelayedPresence`         | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                               |
| Maps and sets with objects as keys, or that a function changes or returns                                                       | 50        | `routeFlowchartEdges`           | [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2562](https://github.com/bhouston/verifyscript/issues/2562)                                                                                                                                                                                                              |
| Classes with parameter properties, mostly the LaTeX parser and the drawing canvas                                               | 48        | `parseRow`                      | [On purpose](../unsupported.md#parameter-properties)                                                                                                                                                                                                                                                                                      |
| Imported classes: a new error of such a class, or a static method                                                               | 45        | `parseMermaidFlowchartDiagram`  | [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#2646](https://github.com/bhouston/verifyscript/issues/2646)                                                                                                                                                                                                              |
| Default values that are a function, an empty array or a constant object, or in a function that changes an object                | 38        | `measureDiagramLabelWidth`      | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2647](https://github.com/bhouston/verifyscript/issues/2647)                                                                                                                                               |
| Module constants that hold an `Intl.Segmenter`, a calculated regular expression or an object that other files can change        | 34        | `wordmark`                      | [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2648](https://github.com/bhouston/verifyscript/issues/2648). Objects that other files can change are refused on purpose.                                                                                                                                                 |
| Functions in a top-level array, object or call instead of a declaration                                                         | 33        | `setup`                         | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                             |
| Built-in objects as parameters, such as `AbortSignal`                                                                           | 29        | `waitForAbort`                  | [#2592](https://github.com/bhouston/verifyscript/issues/2592)                                                                                                                                                                                                                                                                             |
| Other members of classes, mostly with arrays of objects or a base class from a package                                          | 27        | `conflicts`                     | [#2603](https://github.com/bhouston/verifyscript/issues/2603), [#2649](https://github.com/bhouston/verifyscript/issues/2649)                                                                                                                                                                                                              |
| Objects copied with a spread inside a list, and objects of an array that a function changes                                     | 24        | `translateTransitionPlans`      | [#1628](https://github.com/bhouston/verifyscript/issues/1628), [#2492](https://github.com/bhouston/verifyscript/issues/2492), [#2650](https://github.com/bhouston/verifyscript/issues/2650)                                                                                                                                               |
| Objects used as a dictionary, such as `Record<string, string>`                                                                  | 20        | `negateSymbol`                  | [#2651](https://github.com/bhouston/verifyscript/issues/2651)                                                                                                                                                                                                                                                                             |
| Regular expressions with word boundaries, the `u` flag or a repeated part before another part                                   | 13        | `titlecase`                     | [#2239](https://github.com/bhouston/verifyscript/issues/2239), [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2417](https://github.com/bhouston/verifyscript/issues/2417)                                                                                                                                               |
| Functions that return a promise, await a value other than a checked call, or take an async function                             | 11        | `openUrl`                       | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2652](https://github.com/bhouston/verifyscript/issues/2652). Type parameters are refused on purpose, because their values can be promises. |
| Local functions that read an array of the function around them                                                                  | 11        | `dataCodewords`                 | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                               |
| Other constructs, none of which stops more than 12 functions                                                                    | 127       | `routeIntersectsUnrelatedState` | Many different ones                                                                                                                                                                                                                                                                                                                       |
| Functions that call a function that is not verified                                                                             | 52        | `sameDirectory`                 | Follows from the other rows                                                                                                                                                                                                                                                                                                               |
| Functions whose claim or range of integers the solver does not decide                                                           | 25        | `diagramBoundsFromPoints`       | [#2596](https://github.com/bhouston/verifyscript/issues/2596), [#2653](https://github.com/bhouston/verifyscript/issues/2653)                                                                                                                                                                                                              |
| Functions without a claim that says more than their code, and callbacks inside verified functions                               | 20        | `turnSteps`                     | Not a limitation                                                                                                                                                                                                                                                                                                                          |

For example, VerifyScript does not decide that a trimmed line of a text is a part of that text ([#2596](https://github.com/bhouston/verifyscript/issues/2596)). It also does not know the length of a lowercase text ([#2366](https://github.com/bhouston/verifyscript/issues/2366)), so the contracts of the functions that detect a diagram say little.

Two rules only changed the code. VerifyScript refuses `satisfies` in a return statement ([#2595](https://github.com/bhouston/verifyscript/issues/2595)). It also reports `value[1]` as an error on purpose if the text can be shorter, although JavaScript gives `undefined` there.

## Scope

We studied five folders with much calculation and parsing: `packages/util/src`, `packages/locale/src`, `packages/latex/src`, `packages/tui/src/util` and `packages/merman/src`, which draws Mermaid diagrams. The total counts the functions of these folders. We did not study the rest of the project, such as the agent, the server and the apps.

The contracts cover coordinates, ranges and routes of diagrams, the shortening of texts, paths, locales, durations, session steps, patches, QR codes and the small functions of the parsers. Of the 217 contracts, 75 allow only one result for each permitted input, and 4 of these repeat the body. 95 allow more than one result. For the other 47, the review of VerifyScript gives no answer. The weakest contracts are those of the functions that detect the kind of a diagram. They only say that a text that is empty or too short is not one.

The contracts for coordinates hold for whole numbers up to a limit that the `@requires` clause names, mostly one million. A `@requires` also excludes the limits 0 and 1 of the shortening functions with the bugs above. Code without a contract calls functions with a `@requires` clause in 164 places, and nothing checks these calls.

[`verifyscript.d.ts`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/verifyscript.d.ts) holds two assumptions about imported packages. The width of a text from `string-width` is a whole number that is at least 0, and `decodeHTMLStrict` from `entities` returns a text without `&` unchanged.

The branch rewrites some code without a change in behavior:

- Parameters, fields and results that hold whole numbers have the type `int`, which is another name for `number`.
- `split`, `parse`, `parseMachinePath`, `toLineRange` and `parsePathLineSuffix` name their result types.
- The list of locales and two tables for QR codes are frozen. The byte order mark is a literal. Some constants and return values lose `satisfies` or `as const`.
- `pathViaLane`, `orthogonalPath`, `isMachinePath` and `join` store a result in a local before they use it.
- `coordinate` picks a field by name, `pathThrough` writes a point as a literal, and `advanceCoordinate` and `arrowHeadX` add or subtract instead of multiplying by a sign.
- `parse` and `formatRef` for model names use `slice` and template texts. Three reads of an element use `charAt`, `at` or an index.
- Two imports from another package of the workspace are relative.

We ran the tests of the studied folders before and after these changes, with the same results: all 249 tests of `packages/util`, 5 of `packages/locale`, 144 of `packages/latex` and 504 of `packages/merman`, and the 121 tests in `test/util` and `test/highlights.test.ts` of `packages/tui`. We did not run the other tests of the project. The type checks of the five packages pass too.

[`verifyscript.test.mjs`](https://github.com/bhouston/opencode/blob/verifyscript-contracts/verifyscript.test.mjs) calls 35 properties with generated inputs, mostly for functions that VerifyScript cannot verify. It finds no failure, which proves nothing.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 147 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 102 core proofs conditional. The client and study configurations differ in several options. Aligning the JavaScript target and module setting exposed a mismatch in typeRoots and recovered no proofs. See [#4259](https://github.com/bhouston/verifyscript/issues/4259). See [how to interpret these checks](index.md#comparing-check-settings).
