<p align="center">
  <a href="https://bhouston.github.io/rattlescript/"><img src="packages/docs/static/img/logo.svg" alt="RattleScript logo" height="88"></a>
</p>

# RattleScript

[![npm version](https://img.shields.io/npm/v/%40rattlescript%2Fcli)](https://www.npmjs.com/package/@rattlescript/cli)
[![npm downloads](https://img.shields.io/npm/dw/%40rattlescript%2Fcli)](https://www.npmjs.com/package/@rattlescript/cli)
[![CI](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml)
[![Verified core and CLI declarations](https://raw.githubusercontent.com/bhouston/rattlescript/rattlescript-badges/verified.svg)](https://github.com/bhouston/rattlescript/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Documentation](https://img.shields.io/badge/docs-RattleScript-blue)](https://bhouston.github.io/rattlescript/)
[![Discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white)](https://discord.gg/vSYc5CfRWH)

Write a contract in a comment on a JavaScript or TypeScript function. RattleScript looks for inputs that break it without running your code.

[Playground](https://bhouston.github.io/rattlescript/playground) · [Tutorial](https://bhouston.github.io/rattlescript/docs/tutorial) · [Case studies](https://bhouston.github.io/rattlescript/docs/case-studies) · [Documentation](https://bhouston.github.io/rattlescript/) · [FAQ](https://bhouston.github.io/rattlescript/docs/faq)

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

`@requires` limits the coupon and the credit to the price, so each is valid alone. Used together, they make the shop owe the customer. To confirm the result in Node before fixing it, run [`rts replay checkout.js`](packages/docs/docs/cli-guide.md#replay-a-counterexample). This executes the module and its dependencies, so only replay code you trust.

Keep the comment and stop at zero in the function body:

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

RattleScript is an **experimental** static verifier for a subset of JavaScript and TypeScript. It runs the [Z3](https://github.com/Z3Prover/z3) solver locally. JSDoc contracts are comments, so they add no runtime cost. It needs Node.js 22.12 or later.

You can also install it in a project and add it to the `package.json` scripts:

```sh
npm install --save-dev @rattlescript/cli
npm pkg set scripts.verify="rts check"
npm run verify -- checkout.js
```

## How it differs from tests and types

- **Tests** run your code on the inputs you thought of. RattleScript considers every input the contract permits, within its [model of JavaScript](packages/docs/docs/verification.md). Tests run the code you ship, so keep them.
- **TypeScript types** describe the shape of values. The buggy `amountDue` passes strict type checking. A contract can describe the values themselves, such as `result >= 0n` or `coupon <= price`.

A contract is also shorter than most implementations. When an AI agent writes the function, you can review the contract and let the checker look for inputs that break it. See [using RattleScript with AI agents](packages/docs/docs/ai-agents.md).

## Write contracts

| Tag         | Meaning                                                     |
| ----------- | ----------------------------------------------------------- |
| `@requires` | What callers must provide. Checked at calls it can see.     |
| `@ensures`  | What the function guarantees. `result` is the return value. |

The same tags work in TypeScript, with types taken from the signature:

```ts
/**
 * Apply a fixed discount to a price in cents.
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 * @ensures coupon < price || result === 0n
 */
export function discount(price: bigint, coupon: bigint): bigint {
  return coupon >= price ? 0n : price - coupon;
}
```

Plain `number` means a real JavaScript number, including fractions, NaN and infinities. Declare the [narrowest type](packages/docs/docs/numbers.md#narrow-your-numbers) that is true, such as `int` for safe integers or `uint8` for bytes. Built-in checks cover array bounds, safe integer overflow and `bigint` division by zero, even when a function has no `@ensures`.

In an existing JavaScript file, `rts check --isolated file.js` checks only the functions that carry contracts. In a TypeScript project, `rts check` without files uses your [`tsconfig.json`](https://bhouston.github.io/rattlescript/docs/tsconfig) and checks the functions with contracts and the code that their proofs use. Add `--watch` to check again whenever a file changes, or [see failures in your editor](packages/docs/docs/editor.md). Failed checks exit with code 1, and `--format github` adds annotations to pull requests in GitHub Actions. [Add a verified coverage badge](badge/README.md) to your README. The [JSDoc guide](packages/docs/docs/jsdoc.md) covers loops, arrays and helper functions.

In a monorepo, point `--project` at the package that contains your code. For example, from the workspace root, run this to check the files selected by `packages/core/tsconfig.json`:

```sh
rts check --project packages/core
```

## Or write a `.rts` module

RattleScript modules put the clauses in the syntax. `rts build checkout.rts` verifies the module, then writes plain JavaScript and a `.d.ts` file to `build/`, with the contracts as JSDoc comments. It writes nothing if a check fails.

```ts
export function amountDue(
  price: bigint,
  coupon: bigint,
  credit: bigint,
): bigint
  requires coupon >= 0n && coupon <= price;
  requires credit >= 0n && credit <= price;
  ensures result >= 0n;
{
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

RattleScript also reads contracts from the type declarations of [packages you import](packages/docs/docs/contracts.md#contracts-of-packages), so a project that installs the built module gets checked calls. Other callers are not checked unless you turn on [runtime validation](packages/docs/docs/rts/publishing.md#validate-callers-of-a-native-module). See the [`.rts` guide](packages/docs/docs/rts.md).

## What it can check today

- **Works on:** synchronous functions using numbers, bigints, booleans, strings, records, arrays, `Map` and `Set` parameters that the function only reads, local `Map` and `Set` values, and [async functions](packages/docs/docs/supported/async.md) that only read the objects and arrays they get. Branches, loops, recursion and calls between checked functions are supported. Some loops need an invariant that you write, in a [comment before the loop](packages/docs/docs/jsdoc.md#loop-invariants-and-assertions).
- **Does not work on:** most async code, JSDoc functions that return objects (TypeScript ones can), most mutation of shared objects, calls to libraries without contracts, and much of everyday application code. Unsupported code is meant to fail the check. If you see it reported as verified, that is a soundness bug. Please [report it](SECURITY.md).
- **Can give up:** hard arithmetic, especially floating point, can exhaust the solver's budget. That is reported as inconclusive and fails the check.

[Supported JavaScript](packages/docs/docs/supported.md) has the full list. The [Three.js case study](packages/docs/docs/case-studies/threejs.md) shows what happens on a large codebase.

## What "verified" means

It means the solver found no permitted input that breaks the stated contract or the built-in checks, under [these assumptions](packages/docs/docs/verification.md#what-you-still-have-to-trust). It does not mean the contract says everything you want. An `amountDue` that always returned `0n` would pass the contract above. Adding `@ensures coupon + credit > price || result === price - coupon - credit` rules that out.

You are trusting RattleScript's translation of your code, Z3, any library contracts used, the JavaScript emitter for `.rts` files, and the JavaScript runtime. A wrong "verified" result is a serious bug. Please [report it](SECURITY.md).

## Relationship to Rattle

RattleScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle), a research preview of a Rust-like language whose verified backend carries proofs from its intermediate representation to x86-64 executables. RattleScript is an independent project, not affiliated with or endorsed by Anthropic. It borrows the idea of contracts beside code and has no verified backend. See the [detailed comparison](packages/docs/docs/verification.md#how-it-compares-with-rattle).

## Packages and contributing

| Package                                                         | Use it to                                                | Guide                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| [`@rattlescript/cli`](packages/cli)                             | Check files and build `.rts` modules in a terminal or CI | [CLI reference](https://bhouston.github.io/rattlescript/docs/cli)   |
| [`@rattlescript/core`](packages/core)                           | Call `verify` and `compile` from Node.js                 | [API guide](https://bhouston.github.io/rattlescript/docs/api)       |
| [`@rattlescript/typescript-plugin`](packages/typescript-plugin) | See failed contracts as you edit                         | [Editor setup](https://bhouston.github.io/rattlescript/docs/editor) |

Browse the [examples](examples/README.md), or read [CONTRIBUTING.md](CONTRIBUTING.md) and [ARCHITECTURE.md](ARCHITECTURE.md) to work on the verifier. Reports of [unsupported syntax](https://github.com/bhouston/rattlescript/issues/new/choose) you need are useful too.
