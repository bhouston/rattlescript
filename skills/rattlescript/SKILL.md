---
name: rattlescript
description: Write and check contracts on JavaScript or TypeScript functions with RattleScript (the `rts` command). Use when a project has @rattlescript/cli or @requires/@ensures JSDoc tags, when asked to verify or prove a function, or when writing small pure logic such as ranges, indices, rounding or money where edge cases matter.
---

# RattleScript

RattleScript statically checks contracts in JSDoc comments and reports an input that breaks them. It handles a subset of JavaScript and TypeScript. It is experimental. If the `rts` command is missing, install it with `npm install -g @rattlescript/cli`, or use `npx rts` if the project already depends on that package.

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

## Workflow

1. Pick small synchronous functions that compute a value. Put logic that is mixed with I/O in its own function first.
2. Write the contract from the request, before reading or writing the implementation.
3. Run `rts check --isolated --json <file.js>`. For TypeScript or a fully typed module, leave out `--isolated`.
4. Act on each diagnostic using the table below. Repeat until the exit code is 0.
5. Run `rts check --isolated --review <file.js>`. A replacement marked `allowed` usually means a missing `@ensures`.
6. Run the project's tests. Verification does not replace them.
7. Report the contract, every `@requires` and who guarantees it, and anything not checked.

Exit codes: 0 verified, 1 failed check, 2 usage error.

## React to a diagnostic

| Diagnostic                                  | Action                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `counterexample` without `abstract`         | Run the function on those inputs. If the result is wrong, fix the code. If it is right, the contract misstates the intent. |
| `counterexample` with `"abstract": true`    | The state may be unreachable. Strengthen the loop invariant or the helper's `@ensures`.                                    |
| `Precondition failed calling f`             | Handle the case in the caller. Do not delete the helper's `@requires`.                                                     |
| `Unsafe integer arithmetic`                 | Add a realistic upper bound, or use `bigint`.                                                                              |
| `NaN` in the counterexample                 | Use `int`, or require `Number.isFinite(x)` if callers guarantee it.                                                        |
| `Inconclusive solver result`                | Not a proof and not a bug. Simplify the function or tighten realistic bounds. A rerun gives the same answer.               |
| `Unsupported ...`, `Expected ...`, `TS....` | Outside the subset. Use `--isolated`, or extract a pure function. If that is not reasonable, report it as not checked.     |

## Rules

- Never add a `@requires`, loosen or delete an `@ensures`, or narrow a type only to make a check pass. If the contract really is wrong, change it and tell the user what changed and why.
- Never restate the implementation. `@ensures result === Math.floor(items / perPage)` above a function that returns the same expression proves nothing useful.
- Prefer promises a caller cares about: the range, what stays unchanged, what "not found" means, that nothing is lost, rounding bounded from both sides.
- Never rewrite working code only to suit the checker without saying so.
- Never add `@trusted` to a function only to make a check pass. It makes RattleScript assume the contract without reading the body. Ask first, test the function, and name each one that the report lists as trusted.
- Never call a function verified if it was unsupported, inconclusive, unchecked, or edited after the last check.
- "Verified" means the stated contract holds within the tool's model. Do not say "correct" or "bug-free".

## Syntax

- One expression per tag. `result` is the return value. Name a clause with `@ensures name: expression`.
- `implies(a, b)` for conditional promises. `xs.every((x) => ...)` and `xs.some((x) => ...)` over arrays.
- Types: `int` (safe integer), `number` (any JavaScript number, including NaN), `bigint`, `boolean`, `string`, `readonly int[]`. A scalar can include `null` or `undefined`, as in `int | null`. Compare it or use `??` before you use the value.
- For `Unsupported loop`, write a `/** ... */` comment with `@invariant expression` and `@decreases expression` tags on its own line directly before the loop. `/** @assert expression */` on its own line before a statement, or before the closing brace of a block, states a fact that must hold there. Do not import `invariant` or `assert`.
- For an `Inconclusive solver result` that needs a fact with a proof of its own, state a lemma: a top-level `function` with `@lemma` alone on a line of its comment, `@requires`, `@ensures`, a `void` result and the proof as its body. It can call itself with `@decreases`. Use it with `/** @lemma name(a, b) */` on its own line before a statement. Never call it in code. Not in classes or with `--isolated`.
- Recursion needs `@decreases expression`. `old(this.count)` is a field's value on entry to a class method.
- `try`, `catch` and `throw new RangeError(...)` are supported. An `async` function is supported with `await` of a `Promise<T>` parameter or of a call of a checked async function, or of a function with `@trusted` or of a package that returns `Promise<T>` and has a contract, or with `const [a, b] = await Promise.all([f(x), g(y)])` and `await Promise.all(xs.map((x) => f(x)))`. It can read the objects and arrays that it gets, but every `await` forgets their fields and elements, so read them into constants first. The result of `S.parse(x)` keeps its facts. Its `@ensures` reads them in `old(...)`. An `async` method of a class can also write fields. Each class `@invariant` has to hold at every `await`, and afterwards only the invariants are known, so write `this.x = await e` or test the fields again after the `await`. State what the object keeps in the `@invariant`, not in `@ensures`.
- Not supported: `?.`, arrays of objects in class methods, changing parameters, most library calls, `Promise.race`, `.then` and promises in locals.
- An isolated function can call only helpers that have contracts, in the same file.
- `rts check --gen-tests name.test.mjs file.js` saves counterexamples as Node tests, for exported functions in the default mode. The file must not exist yet.

## More

- Supported features and workarounds: https://bhouston.github.io/rattlescript/docs/supported
- Contract patterns: https://bhouston.github.io/rattlescript/docs/ai-agents#contract-patterns
- JSDoc guide: https://bhouston.github.io/rattlescript/docs/jsdoc
