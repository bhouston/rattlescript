---
title: Formal Verification of Astryx
sidebar_label: Astryx
---

# Formal Verification of Astryx

[Astryx](https://github.com/meta/astryx) is a design system with React components, charts and a Markdown renderer. We used VerifyScript to formally check contracts on **188 functions and methods** and found **11 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/astryx.git
cd astryx
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`plainDateAddMonths`](https://github.com/bhouston/astryx/blob/verifyscript-case-study/packages/core/src/utils/plainDate.ts) moves a date by months for all of the calendars and date fields. The contract says that it moves by exactly `n` months, that the day never grows, and that days up to 28 stay the same.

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

The study covers selected TypeScript modules for charts and data processing. It excludes tests and generated files. React hooks and callbacks can retain browser state across calls ([#3200](https://github.com/bhouston/verifyscript/issues/3200), [#491](https://github.com/bhouston/verifyscript/issues/491)). In `fitLines`, handling several possible shapes of lists complicates reasoning about the elements ([#2679](https://github.com/bhouston/verifyscript/issues/2679)).
