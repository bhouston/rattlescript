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

`@requires` limits the coupon and the credit to the price, so each is valid alone. Used together, they make the shop owe the customer. To confirm the result in Node before fixing it, run [`npx vsc replay checkout.js`](https://verifyscript.org/docs/cli-guide#replay-a-counterexample). This executes the module and its dependencies, so only replay code you trust.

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

When [an AI agent writes code](https://verifyscript.org/docs/ai-agents), review the contract first. VerifyScript can then check the implementation against it. Read more about [why to use formal verification](https://verifyscript.org/docs/formal-verification).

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

Plain `number` means a real JavaScript number, including fractions, NaN and infinities. Declare the [narrowest type](https://verifyscript.org/docs/numbers#narrow-your-numbers) that is true, such as `int` for safe integers or `uint8` for bytes. Built-in checks cover array bounds, safe integer overflow and `bigint` division by zero, even when a function has no `@ensures`.

To share project settings, add [`verify.config.ts` or `verify.config.js`](https://verifyscript.org/docs/config) and run `npx vsc`. CLI flags override the defaults. Config files execute as code. Use `--no-config` to skip them.

In an existing JavaScript file, `vsc check --isolated file.js` checks only the functions that carry contracts. In a TypeScript project, `vsc check` without files uses your [`tsconfig.json`](https://verifyscript.org/docs/tsconfig) and checks the functions with contracts and the code that their proofs use. Add `--watch` to check again whenever a file changes, or [see failures in your editor](https://verifyscript.org/docs/editor). Failed checks exit with code 1, and `--format github` adds annotations to pull requests in GitHub Actions. [Add a verified coverage badge](badge/README.md) to your README. The [JSDoc guide](https://verifyscript.org/docs/jsdoc) covers loops, arrays and helper functions.

In a monorepo, point `--project` at the package that contains your code. For example, from the workspace root, run this to check the files selected by `packages/core/tsconfig.json`:

```sh
vsc check --project packages/core
```

## Or write a `.vts` module

VerifyScript modules put the clauses in the syntax. `vsc build checkout.vts` verifies the module, then writes plain JavaScript and a `.d.ts` file to `build/`, with the contracts as JSDoc comments. It writes nothing if a check fails.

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

VerifyScript also reads contracts from the type declarations of [packages you import](https://verifyscript.org/docs/contracts#contracts-of-packages), so a project that installs the built module gets checked calls. Other callers are not checked unless you turn on [runtime validation](https://verifyscript.org/docs/vts/publishing#validate-callers-of-a-native-module). See the [`.vts` guide](https://verifyscript.org/docs/vts).

## What it can check

- **Supported code** includes functions that use numbers, bigints, booleans, strings, records, arrays, `Map` and `Set`. [Async functions](https://verifyscript.org/docs/supported/async) can write fields and array elements, and [async methods](https://verifyscript.org/docs/classes/rules#async-methods) can update their receiver. Some loops need an invariant in a [comment before the loop](https://verifyscript.org/docs/jsdoc#loop-invariants-and-assertions).
- **Limits** include calls to libraries without contracts and some combinations of shared writes and `await`. For example, an async function that changes a caller’s array cannot also use `Promise.all`. If unsupported code is reported as verified, please [report the soundness bug](SECURITY.md).
- **Inconclusive checks** can occur when hard arithmetic, especially floating point, exhausts the solver’s budget. These checks fail.

[Supported JavaScript](https://verifyscript.org/docs/supported) has the full list. The [Three.js case study](https://verifyscript.org/docs/case-studies/threejs) shows what happens on a large codebase. The [comparisons](https://verifyscript.org/docs/comparisons) set VerifyScript beside other verifiers and fast-check.

## What "verified" means

Under [these assumptions](https://verifyscript.org/docs/verification#what-you-still-have-to-trust), the solver ruled out every permitted input that could break the contract or a built-in check. A weak contract can still let bugs through. For example, an `amountDue` that always returns `0n` satisfies the contract above. Add `@ensures coupon + credit > price || result === price - coupon - credit` to rule that out.

You are trusting VerifyScript's translation of your code, Z3, any library contracts used, the JavaScript emitter for `.vts` files, and the JavaScript runtime. A wrong "verified" result is a serious bug. Please [report it](SECURITY.md).

## Relationship to Rattle

VerifyScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle), a research preview of a Rust-like language whose verified backend carries proofs from its intermediate representation to x86-64 executables. VerifyScript is an independent project, not affiliated with or endorsed by Anthropic. It borrows the idea of contracts beside code and has no verified backend. See the [detailed comparison](https://verifyscript.org/docs/verification#how-it-compares-with-rattle).

## Packages and contributing

| Package                                                         | Use it to                                                                    | Guide                                                |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------- |
| [`verifyscript`](packages/cli)                                  | Check files and build `.vts` modules in a terminal or CI                     | [CLI reference](https://verifyscript.org/docs/cli)   |
| [`@verifyscript/core`](packages/core)                           | Call `verify` and `compile` from Node.js                                     | [API guide](https://verifyscript.org/docs/api)       |
| [`@verifyscript/typescript-plugin`](packages/typescript-plugin) | See failed contracts as you edit                                             | [Editor setup](https://verifyscript.org/docs/editor) |
| [`@verifyscript/ir`](packages/ir)                               | Build on the intermediate language and its engine. Any release can change it | [Overview](https://verifyscript.org/docs/internals)  |

Browse the [examples](examples/README.md), or read [CONTRIBUTING.md](CONTRIBUTING.md) and the [internals](https://verifyscript.org/docs/internals) to work on the verifier. Reports of [unsupported syntax](https://github.com/bhouston/verifyscript/issues/new/choose) you need are useful too.
