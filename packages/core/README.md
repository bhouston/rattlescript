<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="https://raw.githubusercontent.com/bhouston/verifyscript/main/packages/docs/static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/@verifyscript/core"><img src="https://img.shields.io/npm/v/%40verifyscript%2Fcore" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@verifyscript/core"><img src="https://img.shields.io/npm/dw/%40verifyscript%2Fcore" alt="npm downloads"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml"><img src="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Monorepo verification coverage (IR, core and CLI)" title="Monorepo verification coverage (IR, core and CLI)"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Monorepo test line coverage" title="Monorepo test line coverage"></a>
  <a href="https://github.com/bhouston/verifyscript/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://verifyscript.org/docs/api"><img src="https://img.shields.io/badge/docs-API-blue" alt="Documentation"></a>
  <a href="https://discord.gg/vSYc5CfRWH"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&amp;logoColor=white" alt="Discord"></a>
</p>
<br/>

# @verifyscript/core

Use [VerifyScript](https://github.com/bhouston/verifyscript) from Node.js to check JavaScript and TypeScript contracts. For the CLI, install [`verifyscript`](https://www.npmjs.com/package/verifyscript).

[API guide](https://verifyscript.org/docs/api) · [Tutorial](https://verifyscript.org/docs/tutorial) · [Playground](https://verifyscript.org/playground) · [GitHub](https://github.com/bhouston/verifyscript)

## Check a file from Node.js

```sh
npm install --save-dev @verifyscript/core
```

Save this as `checkout.js`:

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

Then run this from a `.mjs` file in the same folder:

```js
import { verify } from '@verifyscript/core';

const report = await verify(['checkout.js']);
console.log(report.verified);
for (const { line, message, counterexample } of report.diagnostics) {
  console.log(line, message, counterexample);
}
```

```console
[]
8 Postcondition failed { price: '1', coupon: '1', credit: '1', '$result': '-1' }
```

The coupon and the credit are each valid alone, but together they exceed the price. Keep the contract and replace the function with this and `report.verified` becomes `['amountDue']`:

```js
export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

## What is in the package

- `verify(files)` checks JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx`), TypeScript (`.ts`, `.mts`, `.cts`, `.tsx`) and `.vts` files.
- `loadProject()` reads the nearest `tsconfig.json` and returns the files and options for `verify`.
- `compile(files)` verifies `.vts` modules and returns JavaScript and declarations in memory, with the contracts as JSDoc comments. It returns no output if a check fails.
- Contracts in the type declarations of [packages you import](https://verifyscript.org/docs/contracts) are read automatically.
- `createVerificationSession()` reuses proofs between edits, for editors and watch processes.
- `requires`, `ensures`, `invariant` and other helpers state contracts inside a function body.
- Types such as `int`, `uint8` and `float32` describe numeric ranges. Add `@verifyscript/core/jsdoc` to `compilerOptions.types` so your editor recognizes them in JSDoc.

VerifyScript checks a [subset of JavaScript and TypeScript](https://verifyscript.org/docs/supported) locally on Node.js 22.12 or later.

## What "verified" means

The solver found no permitted input that breaks the stated contract or the built-in checks, under [these assumptions](https://verifyscript.org/docs/verification#what-you-still-have-to-trust). A weak contract can still pass on wrong code, so keep your tests. You are trusting the translator, Z3, any library contracts used, the JavaScript emitter and the runtime. If you get a wrong "verified" result, please [report it](https://github.com/bhouston/verifyscript/security/policy).

VerifyScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle). It is an independent project, not affiliated with or endorsed by Anthropic, and unlike Rattle it has no verified backend.
