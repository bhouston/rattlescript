---
description: Install VerifyScript, add a JSDoc contract to a JavaScript or TypeScript function and use the vsc command to check it locally.
slug: /
---

# Get started

Write a contract in a JSDoc comment. VerifyScript looks for inputs that break it, without running your code. This is [formal verification](formal-verification.md).

Start with one function. Functions without contracts stay as they are.

## Check a function

You need Node.js 22.12 or later. Install VerifyScript and add a `verify` script to `package.json`.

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

`@requires` says what callers must provide. `@ensures` says what the function promises, and `result` is its return value. The counterexample shows a one-cent coupon on a zero-cent purchase, which gives a negative price. Return zero when the coupon covers the price.

```js
return coupon >= price ? 0n : price - coupon;
```

```text
$ npm run verify -- discount.js
✓ discount
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

The contract is a comment, so it adds no runtime cost.

## Check your project

In a TypeScript project, `npm run verify` checks functions with contracts and the code their proofs depend on. For JavaScript, list the files to check and use `--isolated` to skip functions without contracts.

```json
{
  "scripts": {
    "verify": "vsc check --isolated src/discount.js src/cart.js"
  }
}
```

## Let your agent set it up

Give your coding agent this prompt. The [setup guide](agent-setup.md) tells it how to install VerifyScript, check a few functions and report what it finds.

```text
Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup
```

## Before you rely on a result

A verified function meets the contract you wrote, within the checker's model. The contract can still miss something, and the checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust) and the [FAQ](faq.md).

## Where to go next

- The [tutorial](tutorial.md) finds a bug, keeps it as a test and strengthens a weak contract.
- [Will it work on my code?](supported.md) says what is supported and what to do about the rest.
- [Common functions](common-functions.md) has complete examples to copy.
- The [CLI guide](cli-guide.md#find-the-command-you-need) lists the command for each task.
