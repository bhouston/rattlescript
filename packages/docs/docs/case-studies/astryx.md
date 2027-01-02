---
title: Formal Verification of Astryx
sidebar_label: Astryx
---

# Formal Verification of Astryx

[Astryx](https://github.com/meta/astryx) is a design system with React components, charts and a Markdown renderer. We previously verified contracts on **188 of 2,470 functions and methods** in the code for charts, dates, tables, Markdown and similar calculations. We found 11 bugs. For example, while a Markdown text streams in, everything after `a[0]` disappears from the line, and a list item that starts with `*` shows an extra star at its end.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 188 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   60 |                59 |                14 |              3 |    94 |         8 |      69 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/astryx.git
cd astryx
pnpm install --frozen-lockfile
pnpm verify
```

If you install without scripts, run `pnpm generate:i18n-runtime` before the check. It writes the message files that the code imports.

The batch review reproduced 119 of the 188 contract proofs and left 69 unmatched.

## Example contract

[`plainDateAddMonths`](https://github.com/bhouston/astryx/blob/verifyscript-contracts/packages/core/src/utils/plainDate.ts) moves a date by months for all of the calendars and date fields. The contract says that it moves by exactly `n` months, that the day never grows, and that days up to 28 stay the same.

```ts
/**
 * @requires 1 <= pd.year && pd.year <= 9999 && 1 <= pd.month && pd.month <= 12 && 1 <= pd.day && pd.day <= 31 && Math.abs(n) <= 100000 && pd.year * 12 + pd.month - 1 + n >= 12
 * @ensures month: 1 <= result.month && result.month <= 12
 * @ensures moved: result.year * 12 + result.month === pd.year * 12 + pd.month + n
 * @ensures clamped: 1 <= result.day && result.day <= pd.day
 * @ensures common: implies(pd.day <= 28, result.day === pd.day)
 */
export function plainDateAddMonths(pd: PlainDate, n: int): PlainDate {
```

The last part of the precondition keeps the result in the year 1 or later, because Astryx has no dates before it.

## Bugs found

| Bug                                                                                                                                                                                                                                                  | Affected                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Text after a closed bracket disappears while Markdown streams.** `The first item is a[0]. Next` shows only `The first item is a` until the line ends. The task `- [ ] Buy milk` is an empty item.                                                  | `trimStreamingArtifacts`                              |
| **A star is added to a line while Markdown streams.** The list item `* First item` shows `First item*`, and `2 * 3 is 6` shows `2 * 3 is 6*`.                                                                                                        | `trimStreamingArtifacts`                              |
| **Two headings get the same id.** The headings `Setup`, `Setup` and `Setup 1` get `setup`, `setup-1` and `setup-1`, so a link to the third one goes to the second.                                                                                   | `uniqueSlug`, `parseOutlineFromMarkdown`              |
| **A day that does not exist becomes another date.** `parseDateInput('2/30/26', 'en-US')` gives March 2, 2026. For `2/30/2026`, it gives `null`. The project has [a report](https://github.com/meta/astryx/issues/15481) about years with two digits. | `parseDateInput`                                      |
| **A shortened label of an axis has no ellipsis.** `Walla Walla` becomes `Walla`, but `Walla Wella` becomes `Walla We…`.                                                                                                                              | `fitLines`, `planCategoryLabels`                      |
| **An escaped pipe at the end of a table row is lost.** If the row has no closing pipe, the last cell shows a backslash in place of the pipe.                                                                                                         | `splitTableRow`, `parseMarkdown`                      |
| **Typing the start of a Greek option does not select it.** `ΑΣ` does not find `ΑΣΠΡΟ`, although `Α` and `ΑΣΠ` do.                                                                                                                                    | `typeaheadPrefixMatch`, `findTypeaheadMatch`          |
| **A web address without a host becomes a link.** With `autolink: 'gfm'`, `https://...` links to `https://`, and `www...` links to `http://www`.                                                                                                      | `scanAutolinksInText`, `parseInline`, `parseMarkdown` |
| **An email address that ends in a hyphen becomes a link.** With `autolink: 'gfm'`, `a@b.co-` links to `mailto:a@b.co-`.                                                                                                                              | `scanAutolinksInText`, `parseInline`, `parseMarkdown` |
| **A number field changes very small and very large numbers.** The field shows `3.3333333333333335e-7`, but reads it back as `3.33333333333333e-7`. `5e-324` becomes 0.                                                                               | `parseLocaleNumber`                                   |
| **A chart does not format dates before the year 100.** The label for `0050-03-12` is the raw text instead of `Mar 12`.                                                                                                                               | `toDate`, `shortDate`, `monthYear`                    |

The last three need unusual inputs. We ran all of the examples with the original code. VerifyScript cannot verify these functions yet, for the reasons [below](#why-coverage-stops-here). We found the bugs while we wrote contracts for them, and its generated inputs confirm each one.

### Text after a bracket disappears while it streams

**The contract.** `<Markdown isStreaming>` hides syntax that is not complete yet, such as `[link` without its end. A bracket that is already closed and not followed by `(` is ordinary text, so the line stays as it is:

```text
trimStreamingArtifacts('a[0] ' + rest) === 'a[0] ' + rest
```

**The error.**

```ts
import { trimStreamingArtifacts } from '@astryxdesign/core/Markdown/utils';

trimStreamingArtifacts('The first item is a[0]. Next'); // 'The first item is a'
trimStreamingArtifacts('- [ ] Buy milk'); // '- '
trimStreamingArtifacts('see [1] for the rest'); // 'see '
```

The function looks for `](` and `)` after the last `[`. If they are missing, it removes everything from the bracket on. It never looks for a `]` that closes the bracket. The text comes back when the next line starts.

**The correct behavior.** The documentation says "Strip trailing incomplete inline syntax". `a[0]` and `[ ]` are complete. The tests of the project cover only brackets that are still open.

### A star appears at the end of a line while it streams

**The contract.** A list item without emphasis shows its own text:

```text
trimStreamingArtifacts('* ' + item) === '* ' + item
```

**The error.**

```ts
trimStreamingArtifacts('* First item'); // '* First item*'
trimStreamingArtifacts('2 * 3 is 6'); // '2 * 3 is 6*'
trimStreamingArtifacts('`a * b` is'); // '`a * b` is*'
```

The function closes `**bold` before its end arrives, so that the text is bold at once. For this, it counts all of the stars in the line. It also counts the star of a list item, a star between spaces and a star in code.

**The correct behavior.** A star with a space after it cannot open emphasis in Markdown, so nothing has to be closed.

### Two headings get the same id

**The contract.** The result is not in use yet, and no later call gives it again:

```text
ids.length === new Set(ids).size
```

**The error.** The generated inputs give the headings `Setup`, `Setup`, `Setup 1`:

```ts
import { parseOutlineFromMarkdown } from '@astryxdesign/core/Outline';

parseOutlineFromMarkdown('# Setup\n\n# Setup\n\n# Setup 1').map((item) => item.id);
// ['setup', 'setup-1', 'setup-1']
```

The function counts how often it saw each slug, but it does not record the slugs that it makes itself.

**The correct behavior.** The documentation says "Disambiguate repeated slugs". `uniqueHeadingSlug` in the same folder tests each new slug and gives `setup-1-1` for the third heading.

### A day that does not exist becomes another date

**The contract.** The result is a date that was typed, or `null`:

```text
implies(day > getDaysInMonth(2000 + year, month), parseDateInput(`${month}/${day}/${year}`, 'en-US') === null)
```

**The error.**

```ts
import { parseDateInput } from '@astryxdesign/core/utils';

parseDateInput('2/30/26', 'en-US'); // { year: 2026, month: 3, day: 2 }
parseDateInput('Feb 30, 26', 'en-US'); // { year: 2026, month: 3, day: 2 }
parseDateInput('2/30/2026', 'en-US'); // null
```

The patterns for typed dates need a year with four digits. Everything else goes to `new Date(text)`, which counts on into the next month.

**The correct behavior.** The function rejects the same day if the year has four digits. A [report about years with two digits](https://github.com/meta/astryx/issues/15481) is closed, and a [later change](https://github.com/meta/astryx/pull/15514) corrects the date fields. The exported function still gives these results.

### A shortened label looks complete

**The contract.** If the label is shortened, its last line says so:

```text
implies(result.shortened && result.lines.length > 0, result.lines[result.lines.length - 1].endsWith('…'))
```

**The error.** Two labels share an axis of 160 pixels, with one line for each label. The label `Walla Walla` becomes `Walla`. The reader cannot see that a word is missing. If the other category is `Walla`, both labels are the same.

If the second word is equal to the first one, `fitLines` takes the first word for the whole rest of the text. This fits, so nothing is cut and no ellipsis is added.

**The correct behavior.** The documentation says that text past the last line "ends the last drawn line with an ellipsis".

## Suspected bugs

| Suspected bug                                                                                                                                     | Affected                          | Why we are not sure                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A stored panel size is overwritten.** If `autoSaveId` changes, the current size is saved under the new name, and the size stored there is lost. | `createResizable`, `useResizable` | The documentation does not say what happens if the name changes.                                                                                                      |
| **A line that contains a pipe ends a paragraph.** `use a \| b here` between two lines of text starts a new paragraph.                             | `isBlockStart`                    | The parser does not promise to follow CommonMark in every detail. The same is true for `~~` in code, for the hashes in `## foo ##` and for a task after three spaces. |
| **`hello 5` is a date.** `parseDateInput` gives May 1, 2001.                                                                                      | `parseDateInput`                  | The function passes unknown texts to `new Date` on purpose.                                                                                                           |
| **A panel snaps to a size outside of its limits.**                                                                                                | `clampSize`                       | Only snap points outside of the limits cause this. They can be a mistake of the caller.                                                                               |
| **Changes in words with accents are marked in parts.** The comparison by words takes only `a` to `z`, digits and `_` as letters.                  | `diffInlineRanges`                | The result is correct but harder to read.                                                                                                                             |
| **`2:30 foo` is a time.**                                                                                                                         | `parseTimeInput`                  | The parser may accept more text than it needs on purpose.                                                                                                             |

## Why coverage stops here

Most of these functions work between React and the browser. They take elements and events, call hooks, or keep state in a function that they return. Support for functions inside other functions would extend the coverage the most, because nearly half of the total are such functions. After that come elements as parameters, and arrays of objects that hold lists or optional objects.

The table lists all 2,282 functions that are not verified. Many have more than one blocker, and the table counts them once.

| Limitation                                                                                                       | Functions | Example                         | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks. A callback is checked only as a part of the function around it | 1,126     | `indexAt` in `createRowOffsets` | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                           |
| Elements, events and other objects of the browser as parameters                                                  | 228       | `readLabelMetrics`              | [#2660](https://github.com/bhouston/verifyscript/issues/2660), [#2661](https://github.com/bhouston/verifyscript/issues/2661), [#2706](https://github.com/bhouston/verifyscript/issues/2706), [#2710](https://github.com/bhouston/verifyscript/issues/2710), [#2245](https://github.com/bhouston/verifyscript/issues/2245)                                                                                                                             |
| Arrays of objects with lists, unions or optional objects in them, and sorting them                               | 168       | `fitLines`                      | [#598](https://github.com/bhouston/verifyscript/issues/598), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2671](https://github.com/bhouston/verifyscript/issues/2671), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2775](https://github.com/bhouston/verifyscript/issues/2775) |
| Module constants that are not made of literals: tables of objects, calculated values and `WeakMap`               | 148       | `chooseTimeStep`                | [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2784](https://github.com/bhouston/verifyscript/issues/2784), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2843](https://github.com/bhouston/verifyscript/issues/2843). For exported constants with the type `ReadonlySet`: [#3201](https://github.com/bhouston/verifyscript/issues/3201)          |
| Objects with a list, a function, a union or an optional object in a field                                        | 102       | `matchReferenceImage`           | [#2814](https://github.com/bhouston/verifyscript/issues/2814), [#2992](https://github.com/bhouston/verifyscript/issues/2992), [#2666](https://github.com/bhouston/verifyscript/issues/2666), [#2991](https://github.com/bhouston/verifyscript/issues/2991), [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                              |
| Function parameters that change something, and functions in a field of a parameter                               | 82        | `mergeRefs`                     | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2694](https://github.com/bhouston/verifyscript/issues/2694), [#2754](https://github.com/bhouston/verifyscript/issues/2754), [#2838](https://github.com/bhouston/verifyscript/issues/2838)                                                                                                                                                                                              |
| Values of the type `unknown`, `any` or a type parameter                                                          | 77        | `fromRemarkNode`                | [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2673](https://github.com/bhouston/verifyscript/issues/2673), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2771](https://github.com/bhouston/verifyscript/issues/2771)                                                                                                                             |
| `Intl` objects and their options                                                                                 | 64        | `formatEditableNumber`          | [#2289](https://github.com/bhouston/verifyscript/issues/2289), [#2648](https://github.com/bhouston/verifyscript/issues/2648), [#2803](https://github.com/bhouston/verifyscript/issues/2803), [#2888](https://github.com/bhouston/verifyscript/issues/2888)                                                                                                                                                                                            |
| `Map` and `Set` with lists, objects or functions, and `WeakMap` as a parameter                                   | 53        | `outerStackEnds`                | [#2559](https://github.com/bhouston/verifyscript/issues/2559), [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631), [#2709](https://github.com/bhouston/verifyscript/issues/2709)                                                                                                                             |
| Regular expressions: `exec` with a constant, groups in `replace`, a calculated replacement and the flag `u`      | 48        | `foldForTypeahead`              | [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2834](https://github.com/bhouston/verifyscript/issues/2834)                                                              |
| Hooks of React, which are generic or have no contract, and one function without any effect                       | 45        | `useMonthGrid`                  | [#3200](https://github.com/bhouston/verifyscript/issues/3200)                                                                                                                                                                                                                                                                                                                                                                                         |
| Texts with a type of their own, such as `ISODateString`                                                          | 20        | `plainDateFromISO`              | [#2458](https://github.com/bhouston/verifyscript/issues/2458), [#2665](https://github.com/bhouston/verifyscript/issues/2665), [#2670](https://github.com/bhouston/verifyscript/issues/2670)                                                                                                                                                                                                                                                           |
| Module variables that change                                                                                     | 20        | `probeEngine`                   | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2967](https://github.com/bhouston/verifyscript/issues/2967)                                                                                                                                                                                                                                                                                                                          |
| `window`, `navigator`, `globalThis` and `JSON.stringify`                                                         | 20        | `getCanvasDPR`                  | [#2662](https://github.com/bhouston/verifyscript/issues/2662), [#2712](https://github.com/bhouston/verifyscript/issues/2712), [#2774](https://github.com/bhouston/verifyscript/issues/2774), [#2857](https://github.com/bhouston/verifyscript/issues/2857)                                                                                                                                                                                            |
| Loops that end only because a set of used names is finite, or whose proof ends without an answer, and `for (;;)` | 19        | `uniqueHeadingSlug`             | [#2989](https://github.com/bhouston/verifyscript/issues/2989), [#3202](https://github.com/bhouston/verifyscript/issues/3202)                                                                                                                                                                                                                                                                                                                          |
| Default values that are calculated                                                                               | 14        | `planRelease`                   | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2921](https://github.com/bhouston/verifyscript/issues/2921)                                                                                                                                                                                                                                                           |
| `new Date()` without an argument, a changed `Date` and lists of new dates                                        | 12        | `plainDateAddDays`              | [#2878](https://github.com/bhouston/verifyscript/issues/2878), [#2879](https://github.com/bhouston/verifyscript/issues/2879)                                                                                                                                                                                                                                                                                                                          |
| Positions outside of a text, and `codePointAt`                                                                   | 11        | `splitTableRow`                 | [#2439](https://github.com/bhouston/verifyscript/issues/2439), [#2488](https://github.com/bhouston/verifyscript/issues/2488), [#2544](https://github.com/bhouston/verifyscript/issues/2544)                                                                                                                                                                                                                                                           |
| Functions that change an object parameter and take a pattern, or return the object                               | 9         | `diffTexts`                     | [#2360](https://github.com/bhouston/verifyscript/issues/2360), [#2412](https://github.com/bhouston/verifyscript/issues/2412), [#2793](https://github.com/bhouston/verifyscript/issues/2793)                                                                                                                                                                                                                                                           |
| Async functions that return objects                                                                              | 7         | `tokenizeAsync`                 | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598)                                                                                                                                                                                                                                                                                                                          |
| `Iterable` parameters and generators                                                                             | 6         | `lockSelection`                 | [#2282](https://github.com/bhouston/verifyscript/issues/2282), [#2769](https://github.com/bhouston/verifyscript/issues/2769)                                                                                                                                                                                                                                                                                                                          |
| The text of a number with decimals, a calculated power of ten and `parseInt`                                     | 3         | `niceStep`                      | [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2676](https://github.com/bhouston/verifyscript/issues/2676)                                                                                                                                                                                                                                                                                                                          |

Other limitations made us rewrite code or drop a claim:

- `a ||= b` for a local variable is not supported ([#3205](https://github.com/bhouston/verifyscript/issues/3205)). The branch writes `a = a || b`.
- The match of a pattern with a quantifier, such as `/^ *>/`, is not known to have a character ([#3203](https://github.com/bhouston/verifyscript/issues/3203)).
- `text[i]` outside of the text counts as an error, as for an array. Code that compares the `undefined` there has to test the length first.
- A `Date` that a function makes cannot be passed to a function that returns an object ([#3204](https://github.com/bhouston/verifyscript/issues/3204)).
- A parameter cannot have the name `result` ([#2538](https://github.com/bhouston/verifyscript/issues/2538)).
- A callback of an array has to be an arrow function, so `every(Number.isFinite)` is written out.

The contract of `parseHex` says that empty input gives `null`. It leaves the color channels unconstrained. In the [two-digit example](https://github.com/bhouston/verifyscript/issues/3206), VerifyScript proves that parsing two lowercase hexadecimal digits in base 16 gives a value from 0 to 255. For an arbitrary `text.slice(0, 2)` the parse can fail or include a sign. The checker bounds the magnitude of a non-`NaN` result by 255 in base 16 and 99 in base 10.

## Scope

Astryx has far more functions than one study covers, so we chose the folders with the most calculation and parsing. The total covers the `.ts` files, without tests and generated files, of these parts:

- `packages/charts/src` and `packages/vega/src`
- in `packages/core/src`: `utils`, `Markdown`, `Resizable`, `DateInput`, `Table`, `CodeBlock`, `i18n`, `virtualization`, `Calendar`, `CodeDiff`, `TimeInput`, `NumberInput` and `Timestamp`

We worked through every function there. The components themselves (`.tsx`), the themes, the hooks for gestures and motion, `packages/richtext` and the other packages were not studied. No function of `packages/vega` is verified, because they read values of the type `unknown`, call function parameters or use constants that are not made of literals.

The contracts cover the room for the labels of an axis, time ticks and bars, dates and their order, months and weeks, the wheels for dates and times, column widths, the visible rows of long lists, sizes of panels, the lines of a diff, colors, and small parts of the Markdown parser.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 21 of the 188 contracts allow only one result, and 3 of these repeat the body. 111 allow more than one, because they state only part of the behavior. The review gives no answer for the other 56.

The branch rewrites some code so that VerifyScript can check it:

- Whole numbers have the type `int`, which is another name for `number`. The type exists only for the check.
- `expandShorthand` adds the characters in a loop in place of `split`, `map` and `join`. `toGLFloats` tests each channel by name and returns a new array.
- `resizableModel.ts` calls `match` in place of `exec` for two patterns.
- `joinPieces` writes out `||=`, two parameters are called `parsed` in place of `result`, and some calculated values get a name.

We ran the 8,651 tests of the project for these folders. 8,552 pass before and after these changes. The same 99 fail in both runs, because the `Temporal` object of Node.js 26.3 does not support every calendar yet. The branch also checks functions with generated inputs, which are samples and not a proof. Eleven of these properties fail, one for each bug above.

## Comparing check settings

With an 8 GiB heap, [regular, modular and no-external-alias checking](https://github.com/bhouston/verifyscript/actions/runs/53265651948) each verified 120 functions, including 119 eligible contracts. Modular checking kept all files in one batch. Assuming no external aliases made all 60 eligible core proofs conditional. The job reached its time limit before completing the stable-globals comparisons. See [#4157](https://github.com/bhouston/verifyscript/issues/4157).
