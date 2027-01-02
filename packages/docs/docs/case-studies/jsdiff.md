---
title: Formal Verification of jsdiff
sidebar_label: jsdiff
---

# Formal Verification of jsdiff

[jsdiff](https://github.com/kpdecker/jsdiff), published on npm as `diff`, compares texts and creates, parses and applies patches. We used VerifyScript to formally check contracts on **54 functions and methods** and found **5 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/jsdiff.git
cd jsdiff
yarn install --immutable
yarn verify
```

## Example contract

[`longestCommonPrefix`](https://github.com/bhouston/jsdiff/blob/verifyscript-case-study/src/util/string.ts) returns the text that two strings have in common at the start. The last clause says that no longer text would do.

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

**The error.** VerifyScript refutes this for a deletion that does not match at first. [`applyPatch`](https://github.com/bhouston/jsdiff/blob/verifyscript-case-study/src/patch/apply.ts) then skips a line of the text, and forgets the duty.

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

The diff algorithm passes callbacks through a generic class. Local functions such as `applyHunk` need the state of their enclosing operation ([#491](https://github.com/bhouston/verifyscript/issues/491)). The checks on line ranges and hunk headers cover only parts of patch application. The study trusts two helpers for building error messages and decoding UTF-8. Neither has a postcondition.
