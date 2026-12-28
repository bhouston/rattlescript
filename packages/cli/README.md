# @rattlescript/cli

[![npm version](https://img.shields.io/npm/v/%40rattlescript%2Fcli)](https://www.npmjs.com/package/@rattlescript/cli)
[![npm downloads](https://img.shields.io/npm/dw/%40rattlescript%2Fcli)](https://www.npmjs.com/package/@rattlescript/cli)
[![CI](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/bhouston/rattlescript/blob/main/LICENSE)
[![Documentation](https://img.shields.io/badge/docs-CLI-blue)](https://bhouston.github.io/rattlescript/docs/cli)
[![Discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white)](https://discord.gg/vSYc5CfRWH)

Use `rts` to check contracts in JavaScript and TypeScript from your terminal or CI. When a contract fails, RattleScript shows you an input that breaks it.

[Playground](https://bhouston.github.io/rattlescript/playground) · [Tutorial](https://bhouston.github.io/rattlescript/docs/tutorial) · [CLI reference](https://bhouston.github.io/rattlescript/docs/cli) · [GitHub](https://github.com/bhouston/rattlescript)

## Check your first contract

Save this as `checkout.js`. The `@ensures` comment says that the amount due must never be negative.

```js
/**
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}
```

```console
$ npm install -g @rattlescript/cli
$ rts check checkout.js
checkout.js:8:13  Postcondition failed
  8 |  * @ensures result >= 0n
    |             ^
  Counterexample  price = 1, coupon = 1, credit = 1, $result = -1
0 verified, 1 diagnostics
```

`@requires` limits the coupon and the credit to the price, so each is valid alone. Used together, they make the shop owe the customer. Stop at zero instead:

```js
export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

```console
$ rts check checkout.js
✓ amountDue
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

RattleScript is an **experimental** static verifier for a subset of JavaScript and TypeScript. It runs the Z3 solver locally. JSDoc contracts are comments, so they add no runtime cost. It needs Node.js 22.12 or later.

## Commands

```sh
rts check                          # check the functions with contracts in the project of the nearest tsconfig.json
rts check --all                    # check the other functions too
rts check file.js                  # check a JavaScript, TypeScript or .rts file
rts check --isolated file.js       # check only the annotated functions in an existing .js file
rts check --watch file.js          # check again whenever a file changes
rts check --format github file.js  # also annotate failures in GitHub Actions
rts check --json file.js           # print the report as JSON
rts check --warn-number-types      # also list the numbers without a type such as int or float64
rts build file.rts                 # verify a .rts module, then write JavaScript and .d.ts files with its contracts to build/
rts build --checked-exports file.js # verify a module, then write a copy to build/ whose exports check their contracts
```

With a `tsconfig.json`, `rts` uses your `paths`, `lib`, `types` and other settings. See [TypeScript projects](https://bhouston.github.io/rattlescript/docs/tsconfig).

The exit code is 0 when everything passes, 1 for a failed, unsupported or inconclusive check, and 2 for a usage or configuration error. `build` writes nothing if a check fails.

Use `@requires` for what callers must provide and `@ensures` for what the function guarantees. The [JSDoc guide](https://bhouston.github.io/rattlescript/docs/jsdoc) covers loops, arrays and TypeScript. The [`.rts` guide](https://bhouston.github.io/rattlescript/docs/rts) covers modules that compile to JavaScript.

Calls to a package are checked against the JSDoc contracts in its type declarations. `rts build` writes these contracts for your own modules. See [library contracts](https://bhouston.github.io/rattlescript/docs/contracts).

Most async code, most mutation of shared objects and calls to libraries without contracts are not supported. Read [what is supported](https://bhouston.github.io/rattlescript/docs/supported) before starting on a large file.

To call the verifier from Node.js, use [`@rattlescript/core`](https://www.npmjs.com/package/@rattlescript/core).

## What "verified" means

The solver found no permitted input that breaks the stated contract or the built-in checks, under [these assumptions](https://bhouston.github.io/rattlescript/docs/verification#what-you-still-have-to-trust). A weak contract can still pass on wrong code, so keep your tests. You are trusting the translator, Z3, any library contracts used, the JavaScript emitter and the runtime. If you get a wrong "verified" result, please [report it](https://github.com/bhouston/rattlescript/security/policy).

RattleScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle). It is an independent project, not affiliated with or endorsed by Anthropic, and unlike Rattle it has no verified backend.
