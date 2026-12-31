---
description: Install VerifyScript, add a JSDoc contract to a JavaScript or TypeScript function and use the vsc command to check it locally.
slug: /
---

# Get started

Write a contract in a JSDoc comment. VerifyScript uses [formal verification](formal-verification.md) to look for inputs that break it without running your JavaScript or TypeScript code.

Start with one function. You can leave functions without contracts unchanged.

## Let your agent set it up

Give your coding agent this prompt. The [setup guide](agent-setup.md) tells it how to install VerifyScript, check a few functions and report what it finds.

```text
Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup
```

## Check a function

Use Node.js 22.12 or later. Run these commands in your project to install VerifyScript and add a `verify` script to `package.json`.

```sh
npm install --save-dev verifyscript
npm pkg set scripts.verify="vsc check"
```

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
$ npm run verify -- discount.js
discount.js:7:13  Postcondition failed
  7 |  * @ensures result >= 0n && result <= price
    |             ^
  Counterexample  price = 0, coupon = 1, $result = -1
0 verified, 1 diagnostics
```

`@requires` sets the conditions callers must meet. `@ensures` states what the function must return. Here, a one-cent coupon on a zero-cent purchase produces a negative price. Return zero when the coupon covers the price.

```js
return coupon >= price ? 0n : price - coupon;
```

```text
$ npm run verify -- discount.js
✓ discount
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

JSDoc contracts add no runtime cost.

## Where to go next

- The [tutorial](tutorial.md) finds a bug, fixes it, strengthens a weak contract and sets up CI.
- [Will it work on my code?](supported.md) lists what is supported and what to do about the rest.
- [Common functions](common-functions.md) has complete examples to copy.
- The [JSDoc guide](jsdoc.md) covers arrays, loops, helpers and TypeScript.
- [See failures in your editor](editor.md) as you type.
- [Use it with AI agents](ai-agents.md) covers the workflow and the [VerifyScript skill (SKILL.md)](https://github.com/bhouston/verifyscript/blob/main/skills/verifyscript/SKILL.md) for your agent.
- [VerifyScript modules](vts.md) (`.vts`) put contracts in the syntax and compile to JavaScript and `.d.ts` files.

## Find the command you need

Use these commands in `package.json` scripts. In a terminal, prefix each command with `npx`.

| I want to…                                | Start with                                      | Then read                                                                            |
| ----------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| Check annotated functions in a mixed file | `vsc check --isolated file.js`                  | [What isolated mode skips](supported.md#default-and-isolated-mode)                   |
| Check a TypeScript file                   | `vsc check file.ts`                             | [JSDoc on TypeScript](jsdoc.md#check-a-typescript-function)                          |
| Check a project                           | `vsc check`                                     | [Which files are checked](tsconfig.md#which-files-are-checked)                       |
| Understand a failure                      | A `Counterexample` lists inputs you can run     | [Diagnostics](diagnostics.md)                                                        |
| Reproduce a failure in trusted code       | `vsc replay file.ts`                            | [Replay outcomes](cli-guide.md#replay-a-counterexample)                              |
| Find a guarantee or loop invariant        | `vsc suggest --ensures --loops file.ts`         | [Review the suggestions](diagnostics.md#suggest-postconditions-and-loop-annotations) |
| See which promises got a proof            | `vsc check --clause-coverage file.ts`           | [Clause coverage](diagnostics.md#find-clauses-that-did-not-get-a-proof)              |
| Keep a failing example as a test          | `vsc check --gen-tests pages.test.mjs pages.js` | [Tutorial, step 4](tutorial.md#4-keep-it-as-a-regression-test)                       |
| See if a contract allows wrong results    | `vsc check --review file.ts`                    | [Review a contract](ai-agents.md#review-the-contract)                                |

## Check your project

In a TypeScript project, `npm run verify` checks functions with contracts and the code their proofs depend on. For JavaScript, list the files to check and use `--isolated` to skip functions without contracts.

```json
{
  "scripts": {
    "verify": "vsc check --isolated src/discount.js src/cart.js"
  }
}
```

## Before you rely on a result

A verified function meets the contract you wrote, within the checker's model. The contract can still miss something, and the checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust) and the [FAQ](faq.md), including [who makes VerifyScript](faq.md#is-this-made-by-anthropic).
