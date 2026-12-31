---
description: Catch a pagination bug with a JSDoc contract, turn a counterexample into a regression test and run VerifyScript in CI.
---

# Tutorial: catch a bug in five minutes

Find a pagination bug, turn the failing input into a regression test and run the check in CI. You need Node.js 22.12 or later.

## 1. Install

Start in an empty folder.

```sh
npm init -y
npm pkg set type=module
npm install --save-dev verifyscript
npm pkg set scripts.verify="vsc check"
```

This installs VerifyScript as a development dependency and adds a `verify` script to `package.json` that runs its `vsc` command.

## 2. Write a contract

A list shows `perPage` items at a time and you need the number of pages. Save this as `pages.js`.

```js
/**
 * How many pages does it take to show every item?
 * @param {int} items
 * @param {int} perPage
 * @returns {int}
 * @requires 0 <= items && items <= 1000000
 * @requires 1 <= perPage && perPage <= 100
 * @ensures everyItemFits: result * perPage >= items
 */
export function pageCount(items, perPage) {
  return Math.floor(items / perPage);
}
```

- `@requires` says what callers must provide. The checker only considers inputs that satisfy it.
- `@ensures` says what the function promises. `result` is the return value. `everyItemFits` is an optional name that shows up in failures.
- `int` means a [safe integer](numbers.md#narrow-your-numbers). Plain `number` also allows fractions, infinities and NaN.

The contract is a comment, so it does not change how the function runs.

## 3. Read the counterexample

Check the file. Everything after `--` goes to `vsc check`. The outputs on this page leave out the lines that npm adds.

```text
$ npm run verify -- pages.js
pages.js:8:28  Postcondition failed [everyItemFits]
  8 |  * @ensures everyItemFits: result * perPage >= items
    |                            ^
  Counterexample  items = 4, perPage = 3, $result = 1
0 verified, 1 diagnostics
```

With 4 items and 3 per page, the function returns 1 page, which leaves one item out. The solver may choose different numbers on your machine.

## 4. Keep it as a regression test

`--gen-tests` writes the failing input to a Node test.

```sh
npm run verify -- --gen-tests pages.test.mjs pages.js
node --test
```

The first command prints the same failure and creates `pages.test.mjs`:

<!-- prettier-ignore -->
```js
import test from 'node:test';
import assert from 'node:assert/strict';

import { "pageCount" as subject0 } from "./pages.js";
test("pageCount(4, 3)", () => {
  const result = subject0(4, 3);
  assert.ok(((result * 3) >= 4));
});
```

The test fails too, because it runs the real function. VerifyScript never overwrites a test file, so choose a new name each time.

## 5. Fix it, badly

A quick fix is to add one page. Change the return line:

```js
return Math.floor(items / perPage) + 1;
```

```text
$ npm run verify -- pages.js
✓ pageCount
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

It verifies, and the regression test passes. The function is still wrong: 20 items at 10 per page gives 3 pages, and the last one is empty. The checker proved what you wrote, and you did not write enough.

The report reads as follows:

- `2 preconditions, 1 postcondition` counts the `@requires` and `@ensures` clauses.
- `0 return refinements` counts result types with a range of their own, such as `uint8`.
- `built-in checks passed` means that no permitted input reaches a failure such as a division by zero or an array index out of bounds.
- `number defaults to float64` says how a plain `number` is read: as in JavaScript, with fractions, infinities and NaN.

## 6. Strengthen the contract

`--review` asks whether the contract allows two different results for one input, and whether a much simpler function would also pass.

```text
$ npm run verify -- --review pages.js
✓ pageCount   loose
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
    items = 0, perPage = 1 allows both 0 and 1
    return items is allowed
1 verified: 1 loose
0 exact without repeating the body (0%)
1 verified, 0 diagnostics
```

For an empty list, the contract allows no page and one page. A function that returns `items`, one page per item, satisfies it too. Add a second promise below the first: if there is a last page, the pages before it must not already hold everything.

```text
 * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
```

```text
$ npm run verify -- pages.js
pages.js:9:26  Postcondition failed [noEmptyPage]
  9 |  * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
    |                          ^
  Counterexample  items = 0, perPage = 1, $result = 1
0 verified, 1 diagnostics
```

An empty list gets one empty page. Rounding up fixes it.

```js
return Math.ceil(items / perPage);
```

```text
$ npm run verify -- --review pages.js
✓ pageCount   exact
  2 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
1 verified: 1 exact
1 exact without repeating the body (100%)
1 verified, 0 diagnostics
```

Both promises hold for every permitted `items` and `perPage`, and `exact` says that no other result satisfies them. Whether they state the right rule is still for you to decide. See [how to read the review](ai-agents.md#review-the-contract).

While you edit, `npm run verify -- --watch pages.js` checks again after each save, or [set up your editor](editor.md) to see failures as you type.

**You can stop here.** The next two steps are for a project you already have: checking a file that holds other code, and running the check in CI.

## 7. Check an existing file

You can adopt VerifyScript incrementally: start with one function in a file that you already have and grow coverage over time.

Real files contain code VerifyScript cannot check. Add this function to the end of `pages.js`:

```js
export async function load(url) {
  return (await fetch(url)).json();
}
```

The default check needs every function in the file to be typed and supported, so it stops before verifying anything.

```text
$ npm run verify -- pages.js
pages.js:15:28  TS7006 Parameter 'url' implicitly has an 'any' type.
  15 | export async function load(url) {
     |                            ^
pages.js:16:17  TS2304 Cannot find name 'fetch'.
  16 |   return (await fetch(url)).json();
     |                 ^
0 verified, 2 diagnostics, 2 not checked
```

`--isolated` checks only the functions that carry a contract and ignores the rest.

```text
$ npm run verify -- --isolated pages.js
✓ pageCount
  2 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

An isolated function can use [classes and named helpers from relative modules](classes/isolated.md#check-a-function-with-a-class-argument), but not package helpers, and `--gen-tests` skips isolated functions. [Supported JavaScript](supported.md#default-and-isolated-mode) compares the two modes.

## 8. Run it in CI

Put the option and the file in the script, so that `npm run verify` checks the same thing for everyone. List more files there as you add contracts.

```sh
npm pkg set scripts.verify="vsc check --isolated pages.js"
```

The command exits with 1 when a check fails. `--format github` marks each failure on the line that caused it. Save this as `.github/workflows/verify.yml`:

```yaml
name: verify
on: [push, pull_request]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: 22
      - run: npm ci
      - run: npm run verify -- --format github
      - run: node --test
```

Keep the tests. They run the code you ship, and VerifyScript checks a [model of it](verification.md#what-you-still-have-to-trust).

### Use the GitHub Action

The repository also has an action that installs the CLI, runs the check and reports verified coverage.

```yaml
- uses: actions/setup-node@v6
  with:
    node-version: 22
- uses: bhouston/verifyscript@8070c897436387b8fdd6a9b997508828d232bf3d
  id: verify
  with:
    version: latest
    files: src/pages.js src/prices.js
    args: --isolated
    minimum-coverage: 80
```

The action writes a job summary and these outputs, which you read as `${{ steps.verify.outputs.coverage }}`, for example.

| Output                                  | Meaning                                                                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `checked`                               | Functions submitted for verification, including failures                                      |
| `verified`                              | The subset that passed. A function can pass built-in checks without an explicit postcondition |
| `trusted`                               | Functions whose contracts were assumed                                                        |
| `core`, `conditional`                   | Verified functions at each [proof level](verification.md#proof-levels)                        |
| `core-coverage`, `conditional-coverage` | Percentage at each level using the same denominator as total coverage                         |
| `coverage`                              | 100 × verified / (checked + trusted + skipped), or zero for an empty scope                    |

With `--review` in `args`, the summary also shows [how much the contracts rule out](ai-agents.md#review-the-contract), and the outputs `exact`, `loose`, `none`, `inconclusive` and `unsupported` count the verified functions with each status. The `independent` output counts exact contracts where the review found no repetition of the body. The `independent-share` output gives that count as a percentage of all verified functions, including those outside the review’s scope. It is zero if none verified. Use an action revision with these outputs as well as a CLI release that supports them.

Details:

- The action needs Node.js 22.12 or later from `actions/setup-node`. It installs the latest CLI unless you set `version`.
- `files` accepts globs, but paths cannot contain spaces and `**` needs bash 4 or later. Omit `files` and `args` to check the current TypeScript project.
- `minimum-coverage` accepts a percentage from 0 (default) to 100 and is compared before the output is truncated to two decimal places. Verification errors always fail the step.
- Skipped includes the checker's unchecked functions and those left out without contracts. Project checks include top-level functions, arrow functions, function expressions assigned to variables, and class methods and accessors in unannotated source files. They exclude test files without contracts. Explicit file lists limit the scope: `--isolated` selects annotated code.

The [badge guide](https://github.com/bhouston/verifyscript/blob/main/badge/README.md) shows how to publish the coverage output in your README. If you use a coding agent, [install the VerifyScript skill](ai-agents.md#install-the-skill), which also covers the action.

## Next

- [Check a TypeScript project](tsconfig.md#which-files-are-checked) with `vsc check`, and see which functions it covers
- [See failures in your editor](editor.md)
- [Common functions](common-functions.md) to copy, such as totals, paging and clamping
- [Will it work on my code?](supported.md)
- [Write JSDoc contracts](jsdoc.md) for arrays, strings, loops and helpers
- [Contract patterns](ai-agents.md#contract-patterns) to copy
- [Read a harder failure](diagnostics.md)
