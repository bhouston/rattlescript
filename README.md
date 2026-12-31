<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="packages/docs/static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/verifyscript"><img src="https://img.shields.io/npm/v/verifyscript" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/verifyscript"><img src="https://img.shields.io/npm/dw/verifyscript" alt="npm downloads"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml"><img src="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Verified IR, core and CLI declarations"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Test line coverage"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://verifyscript.org/"><img src="https://img.shields.io/badge/docs-VerifyScript-blue" alt="Documentation"></a>
  <a href="https://discord.gg/vSYc5CfRWH"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&amp;logoColor=white" alt="Discord"></a>
</p>
<br/>

# VerifyScript

VerifyScript checks JSDoc contracts in JavaScript and TypeScript. It uses formal verification to look for inputs that break a contract without running your code.

[Playground](https://verifyscript.org/playground) · [Tutorial](https://verifyscript.org/docs/tutorial) · [Case studies](https://verifyscript.org/docs/case-studies) · [Documentation](https://verifyscript.org/) · [FAQ](https://verifyscript.org/docs/faq)

Start with one function. To have a coding agent set up VerifyScript, open your project and give it this prompt.

```text
Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup
```

## Check your first contract

Run these commands to install VerifyScript and add a `verify` script to `package.json`.

```sh
npm install --save-dev verifyscript
npm pkg set scripts.verify="vsc check"
```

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
$ npm run verify -- checkout.js
checkout.js:8:13  Postcondition failed
  8 |  * @ensures result >= 0n
    |             ^
  Counterexample  price = 1, coupon = 1, credit = 1, $result = -1
0 verified, 1 diagnostics
```

`@requires` limits the coupon and the credit to the price, so each is valid alone. Used together, they make the shop owe the customer.

Keep the comment and stop at zero in the function body:

```js
export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

```console
$ npm run verify -- checkout.js
✓ amountDue
  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

VerifyScript runs locally on Node.js 22.12 or later. It checks a [subset of JavaScript and TypeScript](https://verifyscript.org/docs/supported). JSDoc contracts add no runtime cost.

## Why formal verification?

- **A test checks one input. A proof covers them all.** State a rule in a contract. VerifyScript proves that it holds for every input you allow, within its [model of JavaScript](https://verifyscript.org/docs/verification), or it gives you the input that breaks it.
- **AI makes it practical.** Writing contracts by hand was slow and tedious, so few teams did it. Coding agents are excellent at thinking in proofs. Your agent writes the contracts, and VerifyScript checks its work.
- **It finds the bugs your tests miss.** Formal verification complements unit tests. We added contracts to widely used projects that have test suites of their own, such as lodash, date-fns and Three.js, and found [hundreds of bugs](https://verifyscript.org/docs/case-studies). Tests run the code you ship, so keep them.
- **Types describe shapes. Contracts describe values.** The buggy `amountDue` passes strict type checking. A contract can state `result >= 0n` or `coupon <= price`.

Read more about [why to use formal verification](https://verifyscript.org/docs/formal-verification) and how to [use it with AI agents](https://verifyscript.org/docs/ai-agents).

## Use it in your project

- **TypeScript:** the same tags work, with types taken from the signature. `vsc check` reads your [`tsconfig.json`](https://verifyscript.org/docs/tsconfig).
- **Existing JavaScript:** `vsc check --isolated file.js` checks only the functions that carry contracts.
- **Numbers:** plain `number` includes fractions, NaN and infinities. Declare the [narrowest type](https://verifyscript.org/docs/numbers#narrow-your-numbers) that is true, such as `int` or `uint8`.
- **Libraries:** calls to [packages you import](https://verifyscript.org/docs/contracts#contracts-of-packages) are checked against the contracts in their type declarations.
- **Editor and CI:** [see failures in your editor](https://verifyscript.org/docs/editor), annotate pull requests with `--format github` and [add a verified coverage badge](badge/README.md).

The [`verifyscript` README](packages/cli/README.md) lists the main commands and shows a config file.

## What it can check

VerifyScript checks a subset of JavaScript and TypeScript: functions, classes and async code that use numbers, bigints, booleans, strings, records, arrays, `Map` and `Set`. Built-in checks cover array bounds, safe integer overflow and `bigint` division by zero, even without a contract.

Calls to libraries without contracts are not supported, and neither are some combinations of shared writes and `await`. A check that exhausts the solver’s budget fails as inconclusive.

[Supported JavaScript](https://verifyscript.org/docs/supported) has the full list, and the [comparisons](https://verifyscript.org/docs/comparisons) set VerifyScript beside other verifiers and fast-check.

## What "verified" means

Under [these assumptions](https://verifyscript.org/docs/verification#what-you-still-have-to-trust), the solver ruled out every permitted input that could break the contract or a built-in check. A weak contract can still let bugs through. For example, an `amountDue` that always returns `0n` satisfies the contract above. Add `@ensures coupon + credit > price || result === price - coupon - credit` to rule that out.

You are trusting VerifyScript's translation of your code, Z3, any library contracts used and the JavaScript runtime. A wrong "verified" result is a serious bug. Please [report it](SECURITY.md).

## Relationship to Rattle

VerifyScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle). It is an independent project, not affiliated with or endorsed by Anthropic, and unlike Rattle it has no verified backend. See the [detailed comparison](https://verifyscript.org/docs/verification#how-it-compares-with-rattle).

## Packages and contributing

| Package                                                         | Use it to                                                                    | Guide                                                |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------- |
| [`verifyscript`](packages/cli)                                  | Check files in a terminal or CI                                              | [CLI reference](https://verifyscript.org/docs/cli)   |
| [`@verifyscript/core`](packages/core)                           | Call `verify` and `compile` from Node.js                                     | [API guide](https://verifyscript.org/docs/api)       |
| [`@verifyscript/typescript-plugin`](packages/typescript-plugin) | See failed contracts as you edit                                             | [Editor setup](https://verifyscript.org/docs/editor) |
| [`@verifyscript/ir`](packages/ir)                               | Build on the intermediate language and its engine. Any release can change it | [Overview](https://verifyscript.org/docs/internals)  |

Browse the [examples](examples/README.md), or read [CONTRIBUTING.md](CONTRIBUTING.md) and the [internals](https://verifyscript.org/docs/internals) to work on the verifier. Reports of [unsupported syntax](https://github.com/bhouston/verifyscript/issues/new/choose) you need are useful too.
