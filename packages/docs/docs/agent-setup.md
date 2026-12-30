---
description: Instructions for a coding agent that sets up VerifyScript in an existing project, verifies the first functions and reports what it found.
---

# Set up a project with an agent

These are instructions for a coding agent. To use them, open your project and give your agent this prompt:

```text
Set up VerifyScript in this project and start verifying it. Follow https://verifyscript.org/docs/agent-setup and report any bugs you find.
```

The rest of this page is written for the agent.

## What to aim for

VerifyScript checks contracts in JSDoc comments and reports inputs that break them. It is designed to be adopted incrementally: functions without contracts stay as they are, and coverage grows over time. In the first session, set up the check, verify about five functions and report what you found. Do not try to cover the whole project.

Do not change what existing code does, unless the user asked you to fix bugs. Report a bug with an input that shows it.

## 1. Install

You need Node.js 22.12 or later. Install VerifyScript as a development dependency, not globally, with the package manager of the project:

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

## 4. Run the check

| Project                       | Command                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| TypeScript, with a `tsconfig` | `npx vsc check` checks the functions with contracts in the project                                                 |
| JavaScript                    | `npx vsc check --isolated src/pages.js src/cart.js` checks the functions with contracts in the files that you name |

Add `--json` for a [report that is easier to read](ai-agents.md#read-the-json-report) for you.

## 5. Act on each result

- **A counterexample.** Call the function with these inputs. If the result is wrong for a caller, it is a bug: report it. If the contract asks for something that nobody promised, correct the contract and say why.
- **Inconclusive.** This is neither a proof nor a bug. Use `int` for whole numbers and add bounds that the callers guarantee.
- **Unsupported.** Take the contract out again, go on with another function and list this one in the report.
- **Verified.** Run the check again with `--review`. It lists wrong results that the contract would still allow.

Never add a `@requires`, remove an `@ensures` or add `@trusted` only to make a check pass.

## 6. Add a script to package.json

Add a `verify` script to the `scripts` in `package.json`, so that people and CI run the same check. In a TypeScript project:

```json
{
  "scripts": {
    "verify": "vsc check"
  }
}
```

In a JavaScript project, name the files with contracts:

```json
{
  "scripts": {
    "verify": "vsc check --isolated src/pages.js src/cart.js"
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

Later sessions repeat steps 2 to 7 with more functions. Good moments are a new function, a bug fix and a change to code that has no contract yet. In a JavaScript project, add each new file to the `verify` script in `package.json`. The [GitHub Action](tutorial.md#use-the-github-action) reports coverage and can fail below a minimum, which you can raise as coverage grows.
