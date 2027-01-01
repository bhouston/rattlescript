---
description: Instructions for a coding agent that sets up VerifyScript in an existing project, verifies the first functions and reports what it found.
---

# Set up a project with an agent

Open your project and give your coding agent this prompt.

```text
Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup
```

The rest of this page is written for the agent.

## What to aim for

Install VerifyScript, write JSDoc contracts for about five functions, run the checks and report what you find.

Report each bug with an input that reproduces it. Preserve existing behavior unless the user asked you to fix bugs.

## 1. Install

Use Node.js 22.12 or later. Install VerifyScript as a development dependency with your project’s package manager.

```sh
npm install --save-dev verifyscript
```

In a TypeScript project, also install `@verifyscript/core` as a development dependency. It has the `int` type.

Read the [skill file](https://raw.githubusercontent.com/bhouston/verifyscript/main/skills/verifyscript/SKILL.md) for the contract syntax and the rules. If the project keeps skills or agent instructions, offer to [save it there](ai-agents.md#install-the-skill).

## 2. Choose the first functions

Look for small synchronous functions that compute a value and where a wrong answer would matter: money, rounding, ranges, indexes, page counts, dates, sizes, limits and retries. Prefer functions with callers that you can read.

Leave out functions that mostly do I/O, render or call libraries. [Will it work on my code?](supported.md) lists what is supported.

## 3. Write the contracts

Take each contract from the documentation, the callers and the tests, not from the body of the function. A contract that repeats the body also repeats its bugs.

In JavaScript, the comment also gives the types:

```js
/**
 * @param {int} items
 * @param {int} perPage
 * @returns {int}
 * @requires 0 <= items && items <= 1000000
 * @requires 1 <= perPage && perPage <= 100
 * @ensures everyItemFits: result * perPage >= items
 * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
 */
export function pageCount(items, perPage) {
  return Math.ceil(items / perPage);
}
```

In TypeScript, the signature gives the types. Use `int` for whole numbers, which are easier to prove:

```ts
import type { int } from '@verifyscript/core';

/**
 * @requires 0 <= items && items <= 1000000
 * @requires 1 <= perPage && perPage <= 100
 * @ensures everyItemFits: result * perPage >= items
 * @ensures noEmptyPage: result === 0 || (result - 1) * perPage < items
 */
export function pageCount(items: int, perPage: int): int {
  return Math.ceil(items / perPage);
}
```

`@requires` is what every caller must provide. Check that the callers do.

## 4. Configure and run the check

Prefer a [VerifyScript config file](config.md) in the package directory. Inspect and preserve any existing config. The CLI executes it and its imports, so use `--no-config` in an untrusted checkout.

For TypeScript, create `verify.config.ts` and select the project's actual tsconfig.

```ts
import { defineConfig } from 'verifyscript/config';

export default defineConfig({ project: './tsconfig.json' });
```

For JavaScript, use `verify.config.js` with the files you selected. Adjust the paths or use globs that match the intended scope.

```js
export default { files: ['src/pages.js', 'src/cart.js'], isolated: true };
```

Run `npx vsc` in that directory and confirm the report includes the intended functions. Use `npx vsc check --json` for a [machine-readable report](ai-agents.md#read-the-json-report), including when the existing config selects an exporter.

## 5. Act on each result

- **A counterexample.** Call the function with these inputs. If the result is wrong for a caller, it is a bug: report it. If the contract asks for something that nobody promised, correct the contract and say why.
- **Inconclusive.** This is neither a proof nor a bug. Use `int` for whole numbers and add bounds that the callers guarantee.
- **Unsupported.** Take the contract out again, go on with another function and list this one in the report.
- **Verified.** Run the check again with `--review`. It lists wrong results that the contract would still allow.

Never add a `@requires`, remove an `@ensures` or add `@trusted` only to make a check pass.

## 6. Add a script to package.json

Keep project settings in the config and add a short script for people and CI. If the project already uses bare `vsc` to generate an export, use `vsc check` in the script.

```json
{
  "scripts": {
    "verify": "vsc"
  }
}
```

Run it once with `npm run verify`, or the same command of the project's package manager. If the project has CI, offer to run this script there, next to the tests. Run the project's own tests, linter and formatter before you finish.

## 7. Report

Tell the user:

- each bug, with the input, the result and the expected result,
- each suspected bug, with the reason for the doubt,
- the verified functions, and in plain words what each contract promises and requires,
- the functions that you tried and could not verify, and why,
- which functions to do next.

"Verified" means that the contract holds within the [model of the checker](verification.md#what-you-still-have-to-trust). It does not mean that the function has no bugs.

## Grow the coverage

Later sessions repeat steps 2 to 7 with more functions. Good moments are a new function, a bug fix and a change to code that has no contract yet. In a JavaScript project, update `files` in the config when new files fall outside the existing globs. The [GitHub Action](cli-guide.md#use-the-github-action) reports coverage and can fail below a minimum, which you can raise as coverage grows.
