<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="https://raw.githubusercontent.com/bhouston/verifyscript/main/packages/docs/static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/verifyscript"><img src="https://img.shields.io/npm/v/verifyscript" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/verifyscript"><img src="https://img.shields.io/npm/dw/verifyscript" alt="npm downloads"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml"><img src="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Monorepo verification coverage (IR, core and CLI)" title="Monorepo verification coverage (IR, core and CLI)"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Monorepo test line coverage" title="Monorepo test line coverage"></a>
  <a href="https://github.com/bhouston/verifyscript/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://verifyscript.org/docs/cli"><img src="https://img.shields.io/badge/docs-CLI-blue" alt="Documentation"></a>
  <a href="https://discord.gg/vSYc5CfRWH"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&amp;logoColor=white" alt="Discord"></a>
</p>
<br/>

# verifyscript

Use `vsc` to check JavaScript and TypeScript contracts from your terminal or CI. A counterexample shows which inputs break a contract.

[Playground](https://verifyscript.org/playground) · [Tutorial](https://verifyscript.org/docs/tutorial) · [Case studies](https://verifyscript.org/docs/case-studies) · [CLI reference](https://verifyscript.org/docs/cli) · [GitHub](https://github.com/bhouston/verifyscript)

Start with one function. To have a coding agent set up VerifyScript, open your project and give it this prompt.

```text
Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup
```

## Check your first contract

Run these commands to install `verifyscript` and add a `verify` script to `package.json`.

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

`@requires` limits the coupon and the credit to the price, so each is valid alone. Used together, they make the shop owe the customer. Stop at zero instead:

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
- **It finds the bugs your tests miss.** Formal verification complements unit tests. We added contracts to widely used projects that have test suites of their own, such as lodash, date-fns and Three.js, and found [hundreds of bugs](https://verifyscript.org/docs/case-studies).

Read more about [why to use formal verification](https://verifyscript.org/docs/formal-verification).

## Commands

Use these in `package.json` scripts. To run one directly in a terminal, put `npx` in front.

```sh
vsc check                          # check the functions with contracts in the project of the nearest tsconfig.json
vsc check --all                    # check the other functions too
vsc check file.js                  # check a JavaScript, TypeScript or .vts file
vsc check --isolated file.js       # check only the annotated functions in an existing .js file
vsc check --watch file.js          # check again whenever a file changes
vsc check --format github file.js  # also annotate failures in GitHub Actions
vsc check --json file.js           # print the report as JSON
vsc check --warn-number-types      # also list the numbers without a type such as int or float64
vsc check --review file.js         # see whether a contract allows wrong results
vsc check --clause-coverage file.js # see which promises got a proof
vsc replay file.js                 # run a counterexample in Node, for code you trust
vsc suggest --ensures --loops file.js # suggest guarantees and loop invariants
vsc build file.vts                 # verify a .vts module, then write JavaScript and .d.ts files with its contracts to build/
vsc build --checked-exports file.js # verify a module, then write a copy to build/ whose exports check their contracts
```

With a `tsconfig.json`, `vsc` uses your `paths`, `lib`, `types` and other settings. See [TypeScript projects](https://verifyscript.org/docs/tsconfig).

The exit code is 0 when everything passes, 1 for a failed, unsupported or inconclusive check, and 2 for a usage or configuration error. `build` writes nothing if a check fails.

Use `@requires` for what callers must provide and `@ensures` for what the function guarantees. The [JSDoc guide](https://verifyscript.org/docs/jsdoc) covers loops, arrays and TypeScript. The [`.vts` guide](https://verifyscript.org/docs/vts) covers modules that compile to JavaScript.

Calls to a package are checked against the JSDoc contracts in its type declarations. `vsc build` writes these contracts for your own modules. See [library contracts](https://verifyscript.org/docs/contracts).

Calls to libraries without contracts and some combinations of shared writes and `await` are not supported. Read [what is supported](https://verifyscript.org/docs/supported) before starting on a large file.

To call the verifier from Node.js, use [`@verifyscript/core`](https://www.npmjs.com/package/@verifyscript/core).

## What "verified" means

The solver found no permitted input that breaks the stated contract or the built-in checks, under [these assumptions](https://verifyscript.org/docs/verification#what-you-still-have-to-trust). A weak contract can still pass on wrong code, so keep your tests. You are trusting the translator, Z3, any library contracts used, the JavaScript emitter and the runtime. If you get a wrong "verified" result, please [report it](https://github.com/bhouston/verifyscript/security/policy).

VerifyScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle). It is an independent project, not affiliated with or endorsed by Anthropic, and unlike Rattle it has no verified backend.
