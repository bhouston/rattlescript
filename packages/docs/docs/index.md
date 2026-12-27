---
slug: /
---

# Get started

RattleScript checks JavaScript and TypeScript functions against contracts you write in a comment, and reports an input that breaks them. A precondition (`@requires`) says what callers must provide. A postcondition (`@ensures`) says what the function promises for every permitted input.

It is experimental and handles a [subset of the language](supported.md). You need Node.js 22.12 or later.

```sh
npm install -g @rattlescript/cli
```

This adds the `rts` command, which you run on files much like `tsc`. You can also install it in a project and add it to the `package.json` scripts:

```sh
npm install --save-dev @rattlescript/cli
npm pkg set scripts.verify="rts check"
npm run verify -- discount.js
```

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
$ rts check discount.js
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
$ rts check discount.js
✓ discount
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

The contract is a comment, so it adds no runtime cost. In an existing file that also has code RattleScript cannot check, use `rts check --isolated file.js`.

## Where to go next

- The [tutorial](tutorial.md) finds a bug, fixes it, strengthens a weak contract and sets up CI.
- [Will it work on my code?](supported.md) lists what is supported and what to do about the rest.
- [Use it with AI agents](ai-agents.md) covers the workflow and has contract patterns to copy.
- [Common functions](common-functions.md) has complete examples to copy.
- The [JSDoc guide](jsdoc.md) covers arrays, loops, helpers and TypeScript.
- [RattleScript modules](rts.md) (`.rts`) put contracts in the syntax and compile to JavaScript and `.d.ts` files.

To work on RattleScript itself, follow the [contributing guide](https://github.com/bhouston/rattlescript/blob/main/CONTRIBUTING.md).

## Before you rely on a result

A verified function meets the contract you wrote, within the checker's model. The contract can still miss something, and the checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust).

RattleScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle), a research preview of a Rust-like language whose verified backend carries proofs from its intermediate representation to x86-64 executables. RattleScript is an independent project, not affiliated with or endorsed by Anthropic, and has no verified backend. The [comparison](verification.md#how-it-compares-with-rattle) explains the difference.
