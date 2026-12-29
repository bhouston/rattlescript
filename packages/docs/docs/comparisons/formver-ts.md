---
sidebar_label: formver-ts
---

# VerifyScript versus formver-ts

[formver-ts](https://github.com/n3m6/formver-ts) is a Bun plugin that verifies TypeScript functions and can [keep checks at public entry points](https://github.com/n3m6/formver-ts/blob/a76c4eb/docs/INJECT_NOTES.md). Its `@pre` and `@post` tags correspond to VerifyScript’s `@requires` and `@ensures`.

## Protect a library export

### formver-ts

Consider a public function that clamps a value to an ordered interval. The [formver-ts example](https://github.com/n3m6/formver-ts#readme) uses `@pre` for the input order and `@post` for the result range.

```ts
/**
 * @pre low <= high
 * @post low <= result && result <= high
 */
export function clamp(x: number, low: number, high: number): number {
  if (x > high) return high;
  return x < low ? low : x;
}
```

The Bun plugin keeps the exported precondition in production. Calling `clamp(3, 10, 5)` fails at the boundary because 10 exceeds 5. The standalone `bun run verify` command checks the source without injecting guards.

### VerifyScript

Save the equivalent function as `clamp.js`. Use safe integer inputs here so every pair of bounds can be ordered.

```js
/**
 * @param {int} x
 * @param {int} low
 * @param {int} high
 * @returns {int}
 * @requires low <= high
 * @ensures low <= result && result <= high
 */
export function clamp(x, low, high) {
  if (x > high) return high;
  return x < low ? low : x;
}
```

Build a [checked export](../jsdoc.md#check-calls-at-run-time) for use by callers outside the verified project.

```sh
vsc build --checked-exports --outDir checked clamp.js
```

Import `clamp` from `checked/clamp.js`. Now `clamp(3, 10, 5)` throws a `TypeError` before the function body runs. With ordered bounds, `clamp(3, 5, 10)` returns 5.
