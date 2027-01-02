---
title: Formal Verification of DeepSeek Harness
sidebar_label: DeepSeek Harness
---

# Formal Verification of DeepSeek Harness

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) runs AI agents that edit files, search code and work on a schedule, with a web interface and a desktop application. We used VerifyScript to formally check contracts on **97 functions and methods** and found **7 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/deepseek-harness.git
cd deepseek-harness
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`weekStartDay`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/util/time/src/rrule.ts) finds the first day of a week for repeating schedules. Days count from January 1, 1970, a Thursday. The contract says that the result is at most six days earlier and falls on the chosen weekday, also for days before 1970. Exactly one day meets both conditions.

```ts
/**
 * Return the epoch day of the week start at or before an epoch day; epoch day 0 is a Thursday.
 * @numeric int
 * @requires Math.abs(day) <= 100_000_000
 * @requires 0 <= weekStart && weekStart <= 6
 * @ensures day - 6 <= result && result <= day
 * @ensures (((result + 3) % 7) + 7) % 7 === weekStart
 */
function weekStartDay(day: number, weekStart: number): number {
  return day - ((((day + 3 - weekStart) % 7) + 7) % 7);
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                              | Affected                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **A dragged file loses the part of its name after the last dot.** With the type `application/pdf`, `Report v1.2` becomes `Report v1.pdf`. With `text/markdown`, `Dr. Smith notes` becomes `Dr.md`.                                                                               | `resolveDragFileName`                 |
| **An edit removes the byte order mark of a file.** In a file that starts with the bytes `EF BB BF`, replacing `two` with `three` also deletes these three bytes. The line endings stay as they are.                                                                              | `localFileOperation`, `fileOperation` |
| **One file name that is not valid UTF-8 makes a whole search fail.** ripgrep reports such a path as `bytes`. The search ends with `SEARCH_FAILED`, and the matches in all other files are lost.                                                                                  | `parseGrepMatches`                    |
| **An empty front matter block removes text from a README.** From `---`, `---`, `# Title`, `Text`, `---`, `More`, each on its own line, only `More` is left. Without the last rule, the empty block stays in the text.                                                            | `markdownOf`, `readPackageDocument`   |
| **A search in capital letters does not find a Greek word.** The query `ΚΟΣ` does not find `ΚΟΣΤΑΣ` in a list of substrings. The query `κοσ` finds it.                                                                                                                            | `foldText`, `TextSearchIndex.search`  |
| **Shortened output drops a character without counting it.** If the end of an output that is kept starts with the character U+FEFF, `TextRetainer` leaves it out. For `ab\uFEFFc` and 4 bytes, the text is `c` and the report says that 2 bytes are missing. 5 bytes are missing. | `TextRetainer.finish`                 |
| **Two different JSON objects count as equal.** `deepEqualJson(JSON.parse('{"__proto__":{}}'), { a: 1 })` returns `true`. With the arguments swapped, it returns `false`.                                                                                                         | `deepEqualJson`                       |

### A dragged file loses the part of its name after the last dot

**The contract.** The documentation says that a “known conflicting suffix” is replaced by the one of the file type. A suffix that is not a known file type is part of the name, so the result has to start with the whole name.

**The error.** [`resolveDragFileName`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/util/file-drag/src/index.ts) takes everything after the last dot as a suffix, and never tests whether a file type uses it. VerifyScript refutes the contract for the calculation of the suffix. The whole function calls the package `mime` through an object, which a contract cannot describe.

```ts
resolveDragFileName({ name: 'Report v1.2', mediaType: 'application/pdf' });
// 'Report v1.pdf'
resolveDragFileName({ name: '2026.12.30 minutes', mediaType: 'text/plain' });
// '2026.12.txt'
```

**The correct behavior.** The names are `Report v1.2.pdf` and `2026.12.30 minutes.txt`.

### An edit removes the byte order mark of a file

**The contract.** The tool `edit` replaces one text with another. Everything outside the match stays the same. The function keeps this promise for line endings, which it restores after the edit.

**The error.** [`fileOperation`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/util/file-operations/src/index.ts) reads the file with `TextDecoder`, which removes a byte order mark, and writes the text back without one. VerifyScript refutes that the decoded text equals the stored one. A patch reads its files in the same way.

```ts
// a.txt contains '\uFEFFone\r\ntwo\r\n'
await localFileOperation({
  op: 'edit',
  path,
  display: path,
  edit: { oldString: 'two', newString: 'three', replaceAll: false },
});
// a.txt contains 'one\r\nthree\r\n'
```

**The correct behavior.** The file contains `\uFEFFone\r\nthree\r\n`. Some Windows programs need the mark to read a file as UTF-8.

### One file name that is not valid UTF-8 makes a whole search fail

**The contract.** ripgrep describes each path and each line with `text`, or with `bytes` if it is not valid UTF-8. The documentation of `parseRecord` says that a line with `bytes` gets a placeholder “rather than failing the whole search”. A path with `bytes` needs a result too.

**The error.** [`parseRecord`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/fs/tool-fs-search/src/grep.ts) reads only the `text` of a path. VerifyScript refutes that a path with `text` or `bytes` always gives a name.

```ts
parseGrepMatches(
  '{"type":"match","data":{"path":{"bytes":"/y50eHQ="},"lines":{"text":"hello\\n"},"line_number":1,"absolute_offset":0,"submatches":[]}}\n',
);
// SearchError: grep received malformed ripgrep --json output (a match record has no path text)
```

**The correct behavior.** The search returns the matches of the other files, and this match with a placeholder for the path.

### An empty front matter block removes text from a README

**The contract.** `markdownOf` returns the Markdown text without a leading front matter block. If the text starts with the lines `---` and `---`, the block is empty and the result is everything after the second line.

**The error.** The regular expression in [`markdownOf`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/util/plugin-detail/src/document.ts) needs a line break before the closing `---` that is not the one after the opening `---`. It continues to the next horizontal rule. VerifyScript finds a counterexample for the same search in a text.

```ts
markdownOf(new TextEncoder().encode('---\n---\n# Title\n\nText\n\n---\nMore\n'));
// 'More\n'
```

**The correct behavior.** The result is `# Title\n\nText\n\n---\nMore\n`.

### A search in capital letters does not find a Greek word

**The contract.** `foldText` prepares texts for a search that ignores upper and lower case. If a text contains a query, the folded text contains the folded query.

**The error.** JavaScript turns `Σ` into `ς` at the end of a word and into `σ` elsewhere. [`foldText`](https://github.com/bhouston/deepseek-harness/blob/verifyscript-case-study/packages/util/text-search/src/index.ts) keeps this difference, so the end of a query does not match the middle of a word. The contract cannot be checked, because the function uses `normalize` and Unicode properties in regular expressions.

```ts
const index = new TextSearchIndex(['ΚΟΣΤΑΣ'], (text) => ({ substring: [text] }));
index.search('ΚΟΣ'); // []
index.search('κοσ'); // ['ΚΟΣΤΑΣ']
```

**The correct behavior.** Both queries find `ΚΟΣΤΑΣ`.

## Suspected bugs

| Suspected bug                                                                                                                                                                         | Affected                                           | Why we are not sure                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **An edit accepts a text that occurs twice, if the two places overlap.** The text `aa` occurs at two places in `aaa`, and the tool replaces the first one.                            | `matchOffsets`, `fileOperation`                    | The tool promises to do nothing if the text is not unique. It does not say whether places that overlap count.                              |
| **The last part of an output counts as dropped although it is kept.** With a limit of 5 bytes, `push('aaaaa')` and `push('bbb')` keep `aabbb`. The second call returns `kept: false`. | `TextRetainer.push`                                | The flag `truncated` and the final report are correct.                                                                                     |
| **Some absolute paths do not survive the way to an address and back.** On Linux, `/x:` becomes `x:` and `/C:/x` becomes `C:/x`. The root `/` gives no path at all.                    | `absoluteFileAddress`, `parseFileAddress`          | Such names are rare, and the root is not a file.                                                                                           |
| **An empty environment variable counts as set.** With an empty `XDG_DATA_DIRS`, the standard folders for applications are missing. An empty `LC_ALL` hides the language in `LANG`.    | `desktopDataDirectories`, `nativeFileApplications` | The standards say that an empty variable counts as not set. A test of the project uses an empty `XDG_DATA_DIRS` to switch the folders off. |
| **Version `1.0b1` of a macOS application counts as higher than `1.0`.** `Number('0b1')` is 1. Version `1.0b2` counts as equal to `1.0`.                                               | `nativeFileApplications`                           | The documentation says only that a part that is not a number counts as 0.                                                                  |
| **An address that means “any address” goes through the proxy.** `isLoopbackHost` is `true` for `0.0.0.0` and `::`, and `false` for `::ffff:0:0`, which is `0.0.0.0` written as IPv6.  | `isLoopbackHost`, `proxyForUrl`                    | Few programs write the address this way.                                                                                                   |

## Why coverage stops here

The study covers `packages/schedule`, `packages/util` and `packages/fs`. It excludes the agent loop, models and user interfaces. Patch parsing involves arrays of records ([#598](https://github.com/bhouston/verifyscript/issues/598)), while `literalEdit` uses callbacks inside the surrounding operation ([#491](https://github.com/bhouston/verifyscript/issues/491)).
