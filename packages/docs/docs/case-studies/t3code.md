---
title: Formal Verification of T3 Code
sidebar_label: T3 Code
---

# Formal Verification of T3 Code

[T3 Code](https://github.com/pingdotgg/t3code) is a graphical interface for AI coding agents, such as Codex and Claude Code. We used VerifyScript to formally check contracts on **265 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/t3code.git
cd t3code
pnpm install --ignore-scripts --frozen-lockfile
pnpm verify
```

## Example contract

[`countBelow`](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/markdownScriptPunctuationAutolinks.ts) finds a place in a sorted list with a binary search. The contract says that every number before the result is below the value, and that no number from there on is.

```ts
/**
 * How many of the ascending numbers are below `value`.
 * @requires sorted.length <= 1073741823
 * @requires sorted.every((x, i) => sorted.every((y, j) => implies(i < j, x <= y)))
 * @ensures allBeforeAreBelow: sorted.every((x, i) => implies(i < result, x < value))
 * @ensures allFromThereAreNot: sorted.every((x, i) => implies(i >= result, !(x < value)))
 */
```

## Bugs found

| Bug                                                                                                                                                                              | Affected                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Folding Latin accents changes other scripts.** The Greek word `άλφα` loses its accent.                                                                                         | `foldLatinDiacritics`                                                                                                                                                                            |
| **Equivalent spellings of a Latin letter give different folder and branch names.** The letter `Ǣ` gives the folder `project`, but `Æ` followed by a combining macron gives `ae`. | `foldLatinDiacritics`, `foldLatinLowercase`, `foldSearchText`, `newProjectFolderName`, `sanitizeBranchFragment`, `formatGeneratedBranchName`, `sanitizeFeatureBranchName`, `branchNameFromTitle` |
| **A duration of almost one second shows 1000 milliseconds.** 999.5 to 999.9 milliseconds give `1000ms`, and 1,000 give `1s`.                                                     | `formatDuration`                                                                                                                                                                                 |

### Folding Latin accents changes other scripts

**The contract.** The comment on [`foldLatinDiacritics`](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/path.ts) says that “other scripts pass through.”

**The error.** VerifyScript generates the Greek word `άλφα`. The function decomposes every letter in the text and removes combining marks. That turns the accented Greek alpha into a plain alpha.

```ts
foldLatinDiacritics('άλφα'); // "αλφα"
```

**The correct behavior.** Keep `"άλφα"` unchanged.

### Two spellings of one letter give different names

**The contract.** `foldLatinDiacritics` promises to turn accented Latin letters into ASCII. The table in [`path.ts`](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/path.ts) maps `Æ` to `AE`. Adding a macron should still give `AE`.

**The error.** VerifyScript generates `Ǣ`, the single character for `Æ` with a macron. The function looks up letters in the table before it separates accents. By the time it sees `Æ`, the lookup is over.

```ts
foldLatinDiacritics('Ǣ'); // "Æ"
foldLatinDiacritics('Æ\u0304'); // "AE"
newProjectFolderName('Ǣ'); // "project"
newProjectFolderName('Æ\u0304'); // "ae"
branchNameFromTitle('Ǣ'); // null
branchNameFromTitle('Æ\u0304'); // "ae"
```

The [branch name helpers](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/git.ts) drop the remaining non-ASCII letter or reject the title. The search helpers compose both spellings before folding, so both give `æ`.

**The correct behavior.** Both spellings should fold to `AE` and give `ae` in searches, folder names and branch titles.

### A duration of almost one second shows 1000 milliseconds

**The contract.** `formatDuration` rounds first and picks the unit afterwards. Its comment says: “Choose the unit after rounding so 59.5 seconds never renders as "60s".”

**The error.** The rule holds for seconds, but not for milliseconds.

```ts
formatDuration(999.6); // "1000ms"
formatDuration(1000); // "1s"
```

[`orchestrationTiming.ts`](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/orchestrationTiming.ts) compares the time with 1,000 before it rounds it. The generated inputs of VerifyScript find 999.7. [`orchestrationTimingCopy.ts`](https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/orchestrationTimingCopy.ts) holds a translated copy of the function with the same comparison. Most callers pass whole milliseconds, so few users see it. The project [corrected the same mistake](https://github.com/pingdotgg/t3code/pull/29377) in another formatter of its diagnostics.

**The correct behavior.** `"1s"`.

## Suspected bugs

| Suspicion                                                                                 | Affected       | Why it is not certain                                                                      |
| ----------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| **The flag `--__proto__` disappears.** `parseCliArgs("--__proto__=x")` gives no flags.    | `parseCliArgs` | Nobody calls the function with this flag, and no text says what should happen.             |
| **Two spellings of ten kilobytes.** 10,235 bytes give `10.0 KB`, and 10,240 give `10 KB`. | `formatBytes`  | The tests and the comments do not say whether a size that rounds to ten keeps its decimal. |

## Why coverage stops here

Of the 270 declarations the command verifies, 264 have a nontrivial postcondition. The remaining diagnostic concerns the exported `WRAPPED_VENDOR_NAMES` object, which other modules can change.

The study covers `packages/shared/src`. T3 Code uses Effect 4 schemas for messages between the server and the apps. The verifier supports [readonly record parameters](../contracts.md#effect-4-input-records) with optional scalar fields, required nested records and selected `Pick` fields. Optional nested records, schema results and decoder calls remain outside that support ([#3208](https://github.com/bhouston/verifyscript/issues/3208)).

The checks assume the declared types of inputs from outside each group. Text positions generally need to be integers within the string, and `countBelow` needs a sorted list. The command palette assumes that a thread’s project title and environment label stay stable while matching a query. Three contracts assume that callbacks have no side effects. The verification project uses `noUncheckedIndexedAccess` to match the workspace packages.
