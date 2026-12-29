---
description: Install VerifyScript, add a JSDoc contract to a JavaScript or TypeScript function and use the vsc command to check it locally.
slug: /
---

# Get started

VerifyScript is a JSDoc-powered [formal verification](formal-verification.md) tool for JavaScript and TypeScript inspired by [Anthropic’s Rattle](https://github.com/anthropics/rattle). Write a contract in a comment and the checker looks for an input that breaks it. A precondition (`@requires`) says what callers must provide. A postcondition (`@ensures`) says what the function promises for every permitted input.

See [which language features VerifyScript supports](supported.md). You need Node.js 22.12 or later.

```sh
npm install -g verifyscript
```

This adds the `vsc` command, which you run on files much like `tsc`.

## Check a function

Save this as `discount.js`. The coupon and the price are in cents.

```js
/**
 * Apply a fixed discount to a price in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @returns {bigint}
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 */
export function discount(price, coupon) {
  return price - coupon;
}
```

```text
$ vsc discount.js
discount.js:7:13  Postcondition failed
  7 |  * @ensures result >= 0n && result <= price
    |             ^
  Counterexample  price = 0, coupon = 1, $result = -1
0 verified, 1 diagnostics
```

A coupon worth more than the price makes the result negative. Return zero in that case:

```js
return coupon >= price ? 0n : price - coupon;
```

```text
$ vsc discount.js
✓ discount
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

The contract is a comment, so it adds no runtime cost. To see failures as you type, [set up your editor](editor.md).

## Install it in a project

You can also install the command in a project and add it to the `package.json` scripts:

```sh
npm install --save-dev verifyscript
npm pkg set scripts.verify="vsc check"
npm run verify -- discount.js
```

## Find the command you need

| I want to…                                              | Start with                                                                                                                                                             | Then read                                                                            |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Check one annotated function in a mixed JavaScript file | `vsc check --isolated file.js` checks only the functions with contracts.                                                                                               | [What isolated mode skips](supported.md#default-and-isolated-mode)                   |
| Check a TypeScript file                                 | `vsc check file.ts` checks the file as a whole. Every function in it should be typed and supported.                                                                    | [JSDoc on TypeScript](jsdoc.md#check-a-typescript-function)                          |
| Check a project                                         | `vsc check` without files uses the nearest `tsconfig.json`. It checks the functions with contracts and what their proofs use.                                          | [Which files are checked](tsconfig.md#which-files-are-checked)                       |
| Understand a failure                                    | A `Counterexample` lists inputs you can run. A `Solver model (may be abstract)` is a state the program might never reach. `Inconclusive` is neither a proof nor a bug. | [Diagnostics](diagnostics.md)                                                        |
| Reproduce a failure in trusted code                     | `vsc replay file.ts` runs supported scalar counterexamples on exported functions in Node.                                                                              | [Replay outcomes](cli-guide.md#replay-a-counterexample)                              |
| Find a useful guarantee or loop invariant               | `vsc suggest --ensures --loops file.ts` checks candidate annotations without editing the source.                                                                       | [Review the suggestions](diagnostics.md#suggest-postconditions-and-loop-annotations) |
| Check which promises got a proof                        | `vsc check --clause-coverage file.ts` reports each explicit clause. Use `--require-clause-coverage` to enforce it in CI.                                               | [Clause coverage](diagnostics.md#find-clauses-that-did-not-get-a-proof)              |
| Keep a failing example                                  | `vsc check --gen-tests pages.test.mjs pages.js` writes the failing input to a Node test. `node --test` runs it.                                                        | [Tutorial, step 4](tutorial.md#4-keep-it-as-a-regression-test)                       |
| Review a suspiciously easy pass                         | `vsc check --review file.ts` tries trivial replacements, such as returning a constant. A line marked `allowed` means the contract would accept that replacement.       | [Review a contract](ai-agents.md#review-the-contract)                                |

## Where to go next

- The [tutorial](tutorial.md) finds a bug, fixes it, strengthens a weak contract and sets up CI.
- [Will it work on my code?](supported.md) lists what is supported and what to do about the rest.
- [Use it with AI agents](ai-agents.md) covers the workflow and has contract patterns to copy. Give your agent the [VerifyScript skill (SKILL.md)](https://github.com/bhouston/verifyscript/blob/main/skills/verifyscript/SKILL.md) to use that workflow in your project.
- [Common functions](common-functions.md) has complete examples to copy.
- The [JSDoc guide](jsdoc.md) covers arrays, loops, helpers and TypeScript.
- [VerifyScript modules](vts.md) (`.vts`) put contracts in the syntax and compile to JavaScript and `.d.ts` files.

## Before you rely on a result

A verified function meets the contract you wrote, within the checker's model. The contract can still miss something, and the checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust). The [FAQ](faq.md) answers the common questions, including [who makes VerifyScript](faq.md#is-this-made-by-anthropic).
