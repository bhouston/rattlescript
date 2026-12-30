---
name: verifyscript
description: Write and check contracts on JavaScript or TypeScript functions with VerifyScript (the `vsc` command). Use when a project has verifyscript or @requires/@ensures JSDoc tags, when asked to verify a function or set up verification in GitHub Actions, or when writing small pure logic such as ranges, indices, rounding or money where edge cases matter.
---

# VerifyScript

VerifyScript statically checks contracts in JSDoc comments and reports an input that breaks them. It handles a subset of JavaScript and TypeScript. If the project does not depend on `verifyscript`, install it as a development dependency with the project's package manager, as in `npm install --save-dev verifyscript`, and follow the [project configuration guide](https://verifyscript.org/docs/config). Prefer `verify.config.ts` with `export default { project: './tsconfig.json' }` or `verify.config.js` with `export default { files: ['src/**/*.js'], isolated: true }`. Adjust the scope to the project. Preserve existing settings. Review configs and imports before running them, or use `--no-config` for untrusted code. Add a `verify` script that runs `vsc` in the config directory, or `vsc check` if bare `vsc` selects an exporter. Do not install it globally. Run the other `vsc` commands below with `npx`.

```js
/**
 * How many pages does it take to show every item?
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

## Avoid test theater

Ask what wrong answer would hurt the caller. Write a guarantee that rules it out. Copying a mistake from the implementation into the contract is [test theater](https://ben3d.ca/blog/the-rise-of-test-theater). Never add exceptions for known bad behavior to raise verified coverage.

Trace each precondition back to where the input enters the program, including unchecked callers. For example, a backoff helper can prove it caps the next delay while a server-supplied retry interval bypasses it on the first wait. Test the first wait as well as the next one.

## Workflow

1. Pick small synchronous functions that compute a value. Put logic that is mixed with I/O in its own function first.
2. Derive the contract from the request, API documentation and caller needs. Flag any ambiguity in the expected behavior.
3. Run `vsc check --isolated --json <file.js>`. For TypeScript or a fully typed module, leave out `--isolated`.
4. Investigate surprising behavior even if the check passes. For a confirmed bug, capture a failing regression test and fix the cause when in scope. Otherwise report the reproducer.
5. Run `vsc check --isolated --review <file.js>`. A `loose` contract comes with an input and two allowed results. If a caller would not accept both, an `@ensures` is missing. `repeats the body` means that the contract copies the code, including its mistakes.
6. Rerun verification on the final code and run the project's tests.
7. Report the guarantee in plain words and give expected and actual behavior for confirmed bugs. Distinguish solver counterexamples from bugs found by inspecting callers or running tests. Include unresolved risks, unchecked code and who guarantees each `@requires`.

Exit codes: 0 verified, 1 failed check, 2 usage error.

## React to a diagnostic

| Diagnostic                                  | Action                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `counterexample` without `abstract`         | Reproduce the input and compare the outcome with the intended behavior. Explain any correction to the contract.                       |
| `counterexample` with `"abstract": true`    | Check reachability before claiming a bug. A missing loop invariant or helper guarantee may explain the state.                         |
| `Precondition failed calling f`             | Handle the case in the caller. Do not delete the helper's `@requires`.                                                                |
| `Unsafe integer arithmetic`                 | Check the largest reachable values. Enforce a justified bound at the boundary or use suitable arithmetic.                             |
| `NaN` or infinity in the counterexample     | Trace the value to its source. If it can reach the function, test the intended handling, including rejection or a documented default. |
| `Inconclusive solver result`                | Report the property as unresolved. Use only bounds that callers actually guarantee.                                                   |
| `Unsupported ...`, `Expected ...`, `TS....` | Check type errors first. For unsupported code, consider `--isolated` in JavaScript or report what remains unchecked.                  |

## Rules

- Never add a `@requires`, loosen or delete an `@ensures`, or narrow a type only to make a check pass. If the contract really is wrong, change it and tell the user what changed and why.
- Never restate the implementation. `@ensures result === Math.floor(items / perPage)` above a function that returns the same expression proves nothing useful.
- Prefer promises a caller cares about: the range, what stays unchanged, what "not found" means, that nothing is lost, rounding bounded from both sides.
- Never rewrite working code only to suit the checker without saying so.
- Never add `@trusted` to a function only to make a check pass. It makes VerifyScript assume the contract without reading the body. Ask first, test the function, and name each one that the report lists as trusted.
- Never call a function verified if it was unsupported, inconclusive, unchecked, or edited after the last check.
- "Verified" means the stated contract holds within the tool's model. Do not say "correct" or "bug-free".

## Syntax

- One expression per tag. `result` is the return value. Name a clause with `@ensures name: expression`.
- `implies(a, b)` for conditional promises. `xs.every((x) => ...)` and `xs.some((x) => ...)` over arrays.
- Types: `int` (safe integer), `number` (any JavaScript number, including NaN), `bigint`, `boolean`, `string`, `readonly int[]`. A scalar can include `null` or `undefined`, as in `int | null`. Compare it or use `??` before you use the value.
- Try `vsc suggest --loops file.ts` for checked invariants and measures. For named top-level TypeScript functions with `for`, `while` or `do` loops, `vsc check file.ts --init-proof file.proof.json` writes a template. Check the completed file with `vsc check file.ts --proof file.proof.json`.
- For `Unsupported loop`, write a `/** ... */` comment with `@invariant expression` and `@decreases expression` tags on its own line directly before the loop. `/** @assert expression */` on its own line before a statement, or before the closing brace of a block, states a fact that must hold there. Do not import `invariant` or `assert`.
- For an `Inconclusive solver result` that needs a fact with a proof of its own, state a lemma: a top-level `function` with `@lemma` alone on a line of its comment, `@requires`, `@ensures`, a `void` result and the proof as its body. It can call itself with `@decreases`. Use it with `/** @lemma name(a, b) */` on its own line before a statement. Use it only in proof comments. Class methods cannot use lemmas. With `--isolated`, functions can use lemmas declared in the same file.
- Recursion needs `@decreases expression`. `old(this.count)` is a field's value on entry to a class method.
- `try`, `catch` and `throw new RangeError(...)` are supported. An `async` function is supported with `await` of a `Promise<T>` parameter or of a call of a checked async function, or of a function with `@trusted` or of a package that returns `Promise<T>` and has a contract, or with `const [a, b] = await Promise.all([f(x), g(y)])` and `await Promise.all(xs.map((x) => f(x)))`. It can read the objects and arrays that it gets, but every `await` forgets their fields and elements, so read them into constants first. The result of `S.parse(x)` keeps its facts. Its `@ensures` reads them in `old(...)`. A top-level `async function*` can yield scalars to `for await (const x of steps(...))`, and its `@ensures` describes each value. An `async` method of a class can also write fields. Each class `@invariant` has to hold at every `await`, and afterwards only the invariants are known, so write `this.x = await e` or test the fields again after the `await`. State what the object keeps in the `@invariant`, not in `@ensures`.
- Use `?.` for supported reads such as `s?.length` or a field of a nullable record. In function bodies, `flatMap` supports fixed-length array literals and splitting on a nonempty string literal. A split can produce empty parts.
- Not supported: arrays of objects in class methods, most library calls, `Promise.race`, `.then` and promises in locals.
- An isolated function can call only helpers that have contracts, in the same file.
- Use `vsc replay file.ts` only on trusted code. It runs the module and dependencies with your permissions and can confirm scalar counterexamples for synchronous exports.
- `vsc check --clause-coverage file.ts` separates proved clauses from assumptions and unchecked promises. `--require-clause-coverage` enforces proof coverage in CI.
- `vsc check --gen-tests name.test.mjs file.js` saves counterexamples as Node tests, for exported functions in the default mode. The file must not exist yet.

## Run in GitHub Actions

After checkout, Node.js setup (22.12 or later) and project dependency installation, use the [VerifyScript GitHub Action](https://github.com/bhouston/verifyscript/blob/main/action.yml). For reproducible builds, pin the CLI to a published version.

```yaml
- uses: bhouston/verifyscript@8070c897436387b8fdd6a9b997508828d232bf3d
  id: verify
  with:
    version: latest
    minimum-coverage: 0
```

Omit `files` to check the current project. For a monorepo, use `args: --project packages/core` with the actual package path. Report the scope alongside `verified`, `trusted`, `checked` and `coverage`. The minimum is a percentage and defaults to zero. Verification errors still fail CI. Preserve existing thresholds and tests.

See the [CI tutorial](https://verifyscript.org/docs/tutorial#8-run-it-in-ci) for the outputs. To [publish a badge](https://github.com/bhouston/verifyscript/blob/main/badge/README.md), pass the coverage output to `bhouston/verifyscript/badge@8070c897436387b8fdd6a9b997508828d232bf3d` in a separate job with write access only on default-branch pushes.

## More

- Supported features and workarounds: https://verifyscript.org/docs/supported
- Contract patterns: https://verifyscript.org/docs/ai-agents#contract-patterns
- JSDoc guide: https://verifyscript.org/docs/jsdoc
