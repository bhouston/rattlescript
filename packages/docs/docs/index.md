---
description: Install VerifyScript, add a JSDoc contract to a JavaScript or TypeScript function and use the vsc command to check it locally.
slug: /
---

# Get started

VerifyScript is a [formal verification](formal-verification.md) tool for JavaScript and TypeScript, inspired by [Anthropic’s Rattle](https://github.com/anthropics/rattle): you write a contract in a JSDoc comment and the checker looks for an input that breaks it.

It is designed to be adopted incrementally. Start with one function in an existing project and grow coverage over time. Functions without contracts stay as they are.

## Let your agent set it up

To skip the reading, open your project and give your coding agent this prompt. It follows [these instructions](agent-setup.md) to install VerifyScript, verify a few functions and report what it found.

```text
Set up VerifyScript in this project and start verifying it. Follow https://verifyscript.org/docs/agent-setup and report any bugs you find.
```

## Check a function

In your project, install VerifyScript as a development dependency and add a script that runs its `vsc` command to `package.json`:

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

The precondition (`@requires`) says what callers must provide. The postcondition (`@ensures`) says what the function promises for every permitted input. Here a coupon worth more than the price makes the result negative. Return zero in that case:

```js
return coupon >= price ? 0n : price - coupon;
```

```text
$ npm run verify -- discount.js
✓ discount
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

The contract is a comment, so it adds no runtime cost. You need Node.js 22.12 or later.

## Where to go next

- The [tutorial](tutorial.md) finds a bug, fixes it, strengthens a weak contract and sets up CI.
- [Will it work on my code?](supported.md) lists what is supported and what to do about the rest.
- [Common functions](common-functions.md) has complete examples to copy.
- The [JSDoc guide](jsdoc.md) covers arrays, loops, helpers and TypeScript.
- [See failures in your editor](editor.md) as you type.
- [Use it with AI agents](ai-agents.md) covers the workflow and the [VerifyScript skill (SKILL.md)](https://github.com/bhouston/verifyscript/blob/main/skills/verifyscript/SKILL.md) for your agent.
- [VerifyScript modules](vts.md) (`.vts`) put contracts in the syntax and compile to JavaScript and `.d.ts` files.

## Find the command you need

These are commands for a `package.json` script. To run one directly in a terminal, put `npx` in front of it.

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

In a TypeScript project, `npm run verify` without files checks the functions with contracts and what their proofs use. In a JavaScript project, name the files with contracts in the script and add `--isolated`, which ignores the functions without contracts:

```json
{
  "scripts": {
    "verify": "vsc check --isolated src/discount.js src/cart.js"
  }
}
```

You do not need to cover the whole project. Add contracts as you write or fix functions, and the check covers more over time.

## Before you rely on a result

A verified function meets the contract you wrote, within the checker's model. The contract can still miss something, and the checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust) and the [FAQ](faq.md), including [who makes VerifyScript](faq.md#is-this-made-by-anthropic).
