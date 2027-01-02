---
title: Formal Verification of jsdiff
sidebar_label: jsdiff
---

# Formal Verification of jsdiff

[jsdiff](https://github.com/kpdecker/jsdiff), published on npm as `diff`, compares texts and creates, parses and applies patches. We verified contracts on **54 of 176 functions and methods** and found that patch emails with Windows line endings do not parse, that a patch can add a stray carriage return to a file, and that the option `oneChangePerToken` changes the context of a patch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 54 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   35 |                19 |                21 |              1 |    24 |         8 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/jsdiff.git
cd jsdiff
yarn install --immutable
yarn verify
```

The batch review reproduced all 54 contract proofs.

## Example contract

[`longestCommonPrefix`](https://github.com/bhouston/jsdiff/blob/verifyscript-contracts/src/util/string.ts) returns the text that two strings have in common at the start. The last clause says that no longer text would do.

```ts
/**
 * @ensures startsFirst: str1.startsWith(result)
 * @ensures startsSecond: result.length <= str2.length && forall(0, result.length, (i) => str1[i] === str2[i])
 * @ensures longest: result.length === str1.length || result.length === str2.length || str1[result.length] !== str2[result.length]
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                                                                                     | Affected                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **Some lines of patches with Windows line endings are misread.** The separator `---` and the signature line `-- ` that `git format-patch` writes cause an error. For a patch that only changes the mode of `run.sh`, the new file name is `'b/run.sh\r'`. (known: [separators](https://github.com/kpdecker/jsdiff/pull/783), [file names](https://github.com/kpdecker/jsdiff/pull/770)) | `parsePatch`, `applyPatch`, `applyPatches`              |
| **A Windows patch without a newline at the end is not converted.** `applyPatch` returns a text with an extra carriage return at the end, or `false`. ([known](https://github.com/kpdecker/jsdiff/pull/772))                                                                                                                                                                             | `applyPatch`, `applyPatches`                            |
| **`oneChangePerToken` changes the context of a patch.** The patch has one line of context in place of four, and changes that are far apart land in one hunk.                                                                                                                                                                                                                            | `structuredPatch`, `createPatch`, `createTwoFilesPatch` |
| **A worse match is accepted where a better one is refused.** With `fuzzFactor: 2`, a hunk with an insertion does not apply if the context after it differs. It does apply if the text also has an extra line.                                                                                                                                                                           | `applyPatch`, `applyPatches`                            |
| **`diffWords` writes an accent twice.** With `intlSegmenter`, an accent that follows a space appears twice in the result. `'abc \u0300X'` has 6 characters and comes back with 7. An accent after a space is unusual. ([known](https://github.com/kpdecker/jsdiff/pull/765))                                                                                                            | `diffWords`                                             |

### Some lines of patches with Windows line endings are misread

**The contract.** `parsePatch` accepts patches with Windows line endings, where a carriage return follows each line. The signature line of an email is then `-- ` with a carriage return, and it has to end the patch as well.

**The error.** The parser compares the line with exactly three characters, and VerifyScript refutes the contract with `"-- \r"`. The parser reads the line as a deletion. In the same way, it reads the separator `---` with a carriage return as the header of a file without a name, and keeps the carriage return in the names of a `diff --git` line.

```js
const patch = '--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n-- \n2.50.1\n';
parsePatch(patch).length; // 1
parsePatch(patch.replace(/\n/g, '\r\n'));
// Error: Hunk at line 3 has more lines than expected (expected 1 old lines and 1 new lines)
```

**The correct behavior.** Both patches parse to the same change.

### A Windows patch without a newline at the end is not converted

**The contract.** The documentation says that `applyPatch` converts a patch “as if the line endings in the patch were the same as those in the source file”. A line of a Windows patch must become the same line of the Unix patch.

**The error.** VerifyScript refutes this for a line before `\ No newline at end of file`. The conversion leaves such a line alone, because a carriage return there can belong to the file. It does not notice that the marker line ends with a carriage return too, so the whole patch has Windows line endings.

```js
const patch = '--- f\n+++ f\n@@ -1,2 +1,3 @@\n a\n b\n+c\n\\ No newline at end of file\n';
applyPatch('a\nb\n', patch); // 'a\nb\nc'
applyPatch('a\nb\n', patch.replace(/\n/g, '\r\n')); // 'a\nb\nc\r'
```

**The correct behavior.** Both calls return `'a\nb\nc'`.

### `oneChangePerToken` changes the context of a patch

**The contract.** The documentation lists `oneChangePerToken` as an option of `structuredPatch`, `createPatch` and `createTwoFilesPatch`, and `context` as the number of context lines. A change after `run` equal lines gets `Math.min(run, context)` of them as context.

**The error.** VerifyScript refutes this for 3 equal lines and a context of 2, where the result is 1. The code looks only at the entry before a change. With `oneChangePerToken`, this entry holds a single line.

```js
const before = '1\n2\n3\n4\n5\n';
const after = '1\n2\n3\n4\nX\n';
structuredPatch('f', 'f', before, after, '', '', {}).hunks[0].lines;
// [' 1', ' 2', ' 3', ' 4', '-5', '+X']
structuredPatch('f', 'f', before, after, '', '', { oneChangePerToken: true }).hunks[0].lines;
// [' 4', '-5', '+X']
```

**The correct behavior.** Both calls return the same lines.

### A worse match is accepted where a better one is refused

**The contract.** The documentation says that “the context lines _immediately_ before and after an insertion must match exactly”, for any `fuzzFactor`. After an insertion, this duty has to last until the next line of context.

**The error.** VerifyScript refutes this for a deletion that does not match at first. [`applyPatch`](https://github.com/bhouston/jsdiff/blob/verifyscript-contracts/src/patch/apply.ts) then skips a line of the text, and forgets the duty.

```js
const hunk = '@@ -1,3 +1,3 @@\n a\n+x\n-b\n c\n';
applyPatch('a\nb\nC\n', hunk, { fuzzFactor: 2 }); // false, because C is not c
applyPatch('a\nq\nb\nC\n', hunk, { fuzzFactor: 2 }); // 'a\nx\nq\nC\n'
```

**The correct behavior.** The second call returns `false` as well.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                   | Affected                                                | Why we are not sure                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **A patch made with `ignoreWhitespace` does not apply to its own old text.** It takes equal lines from the new text, and `\ No newline at end of file` can land in the middle of a hunk. ([known](https://github.com/kpdecker/jsdiff/pull/754)) | `createPatch`, `createTwoFilesPatch`, `structuredPatch` | A maintainer doubts that patches should accept the option at all.                        |
| **A space at the end of a file name is lost.** Git writes the name `x ` as `--- a/x ` with a tab after the space, and the result is `a/x`. ([known](https://github.com/kpdecker/jsdiff/pull/777))                                               | `parsePatch`                                            | A comment in the code keeps such trimming for another header line on purpose.            |
| **A hunk that ends too early becomes a deletion.** `applyPatch('a\n', '@@ -1,1 +1,1 @@\n-a\n')` returns an empty text. With counts of 2, such a hunk causes an error.                                                                           | `applyPatch`, `parsePatch`                              | The project accepts a missing line on purpose if the header has no counts.               |
| **A line such as `@@ x` counts as a hunk.** Its position is `NaN`.                                                                                                                                                                              | `parsePatch`                                            | Such a patch is invalid, and the documentation does not promise an error.                |
| **A header with `-0` and no count gives a patch with `--1`.** `parsePatch` reads `@@ -0 +1 @@`, and `formatPatch` writes `@@ --1,0 +1,1 @@`.                                                                                                    | `parsePatch`, `formatPatch`                             | The header is invalid.                                                                   |
| **`ignoreNewlineAtEof` does not ignore a Windows line ending.** `diffLines('a\r\nb\r\n', 'a\r\nb', { ignoreNewlineAtEof: true })` reports the last line as changed. ([known](https://github.com/kpdecker/jsdiff/pull/798))                      | `diffLines`                                             | The documentation speaks of a newline character, and the carriage return is another one. |
| **A removed newline removes the newline of another line.** `applyPatch('b\nc\n', createPatch('f', 'b\n', 'b'))` returns `'b\nc'`.                                                                                                               | `applyPatch`                                            | The tests expect that extra lines are ignored in a similar case.                         |

## Why coverage stops here

The largest part of jsdiff is a generic class for the diff algorithm with local functions, and functions that pass callbacks. Support for closures would extend coverage the most, followed by arrays of a type parameter in classes.

The table lists all 122 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                 | Functions | Example                                | Issue                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closures, callbacks and local functions                                                                                                    | 54        | `applyHunk`                            | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                       |
| Methods of the diff classes, with arrays of a type parameter, options of an intersection type and suppressed type errors in the base class | 29        | `Diff.join`                            | [#2281](https://github.com/bhouston/verifyscript/issues/2281), [#2285](https://github.com/bhouston/verifyscript/issues/2285), [on purpose](../tsconfig.md#suppressed-type-errors) for type errors |
| A module constant that holds an instance of a class                                                                                        | 9         | `diffLines`                            | [#2284](https://github.com/bhouston/verifyscript/issues/2284)                                                                                                                                     |
| A parameter that is an object, an array of objects or a text                                                                               | 8         | `formatPatch`                          | [#2286](https://github.com/bhouston/verifyscript/issues/2286), [#2287](https://github.com/bhouston/verifyscript/issues/2287)                                                                      |
| A parameter of the type `Intl.Segmenter`                                                                                                   | 6         | `leadingWs`                            | [#2289](https://github.com/bhouston/verifyscript/issues/2289)                                                                                                                                     |
| Options that can also be a function, and unions of option types                                                                            | 4         | `structuredPatch`                      | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                       |
| Untyped values, `call` on a built-in method and an index signature                                                                         | 3         | `canonicalize`                         | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [on purpose](../supported/older-javascript.md#call-apply-and-bind) for `call`                                                      |
| `TextEncoder`, `TextDecoder` and `JSON.stringify`                                                                                          | 3         | `quoteFileNameIfNeeded`                | [#2290](https://github.com/bhouston/verifyscript/issues/2290), [#1861](https://github.com/bhouston/verifyscript/issues/1861)                                                                      |
| Arrays of tuples in a result and `pop` on a local array                                                                                    | 3         | `parsePatch`                           | [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#2288](https://github.com/bhouston/verifyscript/issues/2288)                                                                      |
| An options parameter with the default `{}`                                                                                                 | 1         | `applyStructuredPatch`                 | [#1897](https://github.com/bhouston/verifyscript/issues/1897)                                                                                                                                     |
| Generator functions                                                                                                                        | 1         | the iterator in `distance-iterator.ts` | [#2282](https://github.com/bhouston/verifyscript/issues/2282)                                                                                                                                     |
| A callback that has an effect, and module variables that change                                                                            | 1         | `enqueueTask`                          | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2166](https://github.com/bhouston/verifyscript/issues/2166)                                                                        |

Other limitations made us rewrite code or drop a claim:

- `text.indexOf(' b/', 1)` is not known to return a position where the text occurs ([#2283](https://github.com/bhouston/verifyscript/issues/2283)). The contract is on a loop with `startsWith` instead.
- `Number('0')` is not known to be 0 ([#1847](https://github.com/bhouston/verifyscript/issues/1847)), so the contract of `getLineCount` only covers a range without a count.
- A loop variable declared above the loop ([#1680](https://github.com/bhouston/verifyscript/issues/1680)) and `throw Error()` without `new` ([#2061](https://github.com/bhouston/verifyscript/issues/2061)) need a small rewrite.
- An at sign in a contract has to be written as `\x40` ([#1631](https://github.com/bhouston/verifyscript/issues/1631)).

## Scope

The total covers the folder `src`. We tried every function in it.

The contracts cover common prefixes and suffixes, line endings, the lines and ranges of a hunk, file headers, quoted file names, the reversal of a patch, XML escaping and small steps of the diff algorithms. They do not show that a diff is correct or minimal as a whole. Many of the verified functions are calculations that the branch moves out of a larger function, and the original functions call them. The 423 tests of the project pass before and after these changes. We did not run its browser tests.

Many contracts state part of the behavior, such as a range or the result for a special value. A clause that is narrower than the documentation names a known limit. Two small functions are trusted: one builds an error text and one decodes UTF-8. Their contracts claim nothing. Some functions with a `@requires` are called from code without a contract, where nothing checks the requirement.

Each contract for a bug looks at the calculation alone, in a small model that is not part of the branch. We read the code before we wrote these contracts and suspected most of the bugs then. We confirmed each bug by calling the original library. Reports in the project gave us more bugs, which we do not list because contracts did not lead to them.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 54 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 35 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
