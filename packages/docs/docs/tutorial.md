---
description: Catch a pagination bug with a JSDoc contract, turn a counterexample into a regression test and run VerifyScript in CI.
---

# Tutorial: catch a bug in five minutes

You will write a small function, state what it must do, get an input that breaks it, and keep the check in CI. You need Node.js 22.12 or later and no knowledge of formal verification.

## 1. Install

Start in an empty folder.

```sh
npm init -y
npm pkg set type=module
npm install -g verifyscript
```

The [Z3](https://github.com/Z3Prover/z3) solver is installed with it and runs on your machine.

## 2. Write a contract

Suppose a list shows `perPage` items at a time and you need the number of pages. Save this as `pages.js`.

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

The contract is a comment, so it does not change how the function runs.

- `@requires` says what callers must provide. The checker only considers inputs that satisfy it.
- `@ensures` says what the function promises. `result` is the return value. `everyItemFits` is an optional name that shows up in failures.
- `int` means a [safe integer](numbers.md#narrow-your-numbers). Plain `number` also allows fractions, infinities and NaN.

## 3. Read the counterexample

```text
$ vsc pages.js
pages.js:8:28  Postcondition failed [everyItemFits]
  8 |  * @ensures everyItemFits: result * perPage >= items
    |                            ^
  Counterexample  items = 4, perPage = 3, $result = 1
0 verified, 1 diagnostics
```

The caret points at the broken promise. With 4 items and 3 per page, the function returns 1 page, which leaves one item out. The solver may choose different numbers on your machine.

## 4. Keep it as a regression test

`--gen-tests` writes the failing input to a Node test.

```sh
vsc check --gen-tests pages.test.mjs pages.js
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
$ vsc pages.js
✓ pageCount
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

It verifies. This is the whole report of a successful check:

- `✓ pageCount` names a function that verified.
- `2 preconditions, 1 postcondition` counts the `@requires` and `@ensures` clauses of the function.
- `0 return refinements` counts result types with a range of their own, such as `uint8`. There are none here.
- `built-in checks passed` means that no permitted input reaches a failure such as a division by zero or an array index out of bounds.
- `number defaults to float64` says how a plain `number` is read: as in JavaScript, with fractions, infinities and NaN.
- `1 verified, 0 diagnostics` is the total for the run.

The function met the stated guarantees for permitted inputs in the [verifier's model](verification.md#what-you-still-have-to-trust). Try `--review` to see whether a simpler, wrong answer would also pass.

Here one does. The regression test passes too, and the function is still wrong: 20 items at 10 per page gives 3 pages, and the last one is empty. The checker proved what you wrote, and you did not write enough.

## 6. Strengthen the contract

`--review` helps you notice a weak contract. It asks whether a much simpler function would also pass.

```text
$ vsc check --review pages.js
✓ pageCount
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
  pageCount: return items — allowed (differs from implementation)
4 alternative returns checked
1 verified, 0 diagnostics
```

A function that returns `items`, one page per item, satisfies the contract. Nothing says that pages should not be wasted. Add a second promise below the first:

```text
 * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
```

If there is a last page, the pages before it must not already hold everything. Check again.

```text
$ vsc pages.js
pages.js:9:26  Postcondition failed [noEmptyPage]
  9 |  * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
    |                          ^
  Counterexample  items = 0, perPage = 1, $result = 1
0 verified, 1 diagnostics
```

An empty list gets one empty page. If your interface wants that, the contract is where to say so. Here it is a bug, and rounding up fixes it.

```js
return Math.ceil(items / perPage);
```

```text
$ vsc check --review pages.js
✓ pageCount
  2 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
4 alternative returns checked
1 verified, 0 diagnostics
```

Both promises hold for every permitted `items` and `perPage`, and none of the simple replacements pass. The review tries only a few replacements, so a clean review does not prove a contract complete.

While you edit, `vsc check --watch pages.js` checks again after each save. Press Ctrl-C to stop it. To see a failure under the line that causes it as you type, [set up your editor](editor.md).

**You can stop here.** You have written a contract, read a counterexample, saved it as a test and verified a fix. The next two steps are for a project you already have: checking a file that holds other code, and running the check in CI.

## 7. Check an existing file

Real files contain code VerifyScript cannot check. Add this function to the end of `pages.js`:

```js
export async function load(url) {
  return (await fetch(url)).json();
}
```

The default check needs every function in the file to be typed and supported. Here it stops before verifying anything.

```text
$ vsc pages.js
pages.js:15:28  TS7006 Parameter 'url' implicitly has an 'any' type.
  15 | export async function load(url) {
     |                            ^
pages.js:16:17  TS2304 Cannot find name 'fetch'.
  16 |   return (await fetch(url)).json();
     |                 ^
0 verified, 2 diagnostics, 2 not checked
```

Use `--isolated` for existing JavaScript files. It checks only the functions that carry a contract and ignores the rest.

```text
$ vsc check --isolated pages.js
✓ pageCount
  2 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

Isolation has a cost. An isolated function can use [classes and named helpers from relative modules](classes/isolated.md#check-a-function-with-a-class-argument). Package helpers remain unsupported, and `--gen-tests` skips isolated functions. [Supported JavaScript](supported.md#default-and-isolated-mode) compares the two modes.

## 8. Run it in CI

The command exits with 0 when everything verifies, 1 when a check fails and 2 for a usage error. In GitHub Actions, `--format github` also marks each failure on the line that caused it. Save this as `.github/workflows/verify.yml`:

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
      - run: npm install -g verifyscript
      - run: vsc check --isolated --format github pages.js
      - run: node --test
```

Keep the tests. They run the code you ship, and VerifyScript checks a [model of it](verification.md#what-you-still-have-to-trust).

The repository also has an action that installs the CLI for you. This example pins the action to the first VerifyScript commit and installs the latest CLI.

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

The action needs Node.js 22.12 or later from `actions/setup-node`. `files` accepts globs, but paths cannot contain spaces and `**` needs bash 4 or later. It installs the latest CLI unless you set `version`.

Omit `files` and `args` to check the current TypeScript project. The action writes a job summary and four outputs. Read the percentage as `${{ steps.verify.outputs.coverage }}`, for example.

- `checked` counts functions submitted for verification, including failures.
- `verified` counts the subset that passed. A function can pass built-in checks without an explicit postcondition.
- `trusted` counts functions whose contracts were assumed.
- `coverage` is 100 × verified / (checked + trusted + skipped), or zero for an empty scope. Skipped includes the checker's unchecked functions and those left out without contracts. Project checks include top-level functions, arrow functions, function expressions assigned to variables, and class methods and accessors in unannotated source files. They exclude test files without contracts. Explicit file lists limit the scope. For example, `--isolated` selects annotated code.

`minimum-coverage` accepts a percentage from 0 (default) to 100. The action compares the full percentage before truncating the output to two decimal places. Verification errors always fail the step.

If you use a coding agent, [install the VerifyScript skill](ai-agents.md#install-the-skill). The [SKILL.md file](https://github.com/bhouston/verifyscript/blob/main/skills/verifyscript/SKILL.md) explains how to write contracts, investigate failures and set up the GitHub Action. The [badge guide](https://github.com/bhouston/verifyscript/blob/main/badge/README.md) shows how to publish the coverage output in your README.

## Next

- [Check a TypeScript project](tsconfig.md#which-files-are-checked) with `vsc check`, and see which functions it covers
- [See failures in your editor](editor.md)
- [Common functions](common-functions.md) to copy, such as totals, paging and clamping
- [Will it work on my code?](supported.md)
- [Write JSDoc contracts](jsdoc.md) for arrays, strings, loops and helpers
- [Contract patterns](ai-agents.md#contract-patterns) to copy
- [Read a harder failure](diagnostics.md)
