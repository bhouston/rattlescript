# Example gallery

Install the `verifyscript` command with `npm install -g verifyscript`. Then save any example below and run its command on the file. The Node example `platform/buffer.rts` also needs `npm install --save-dev @types/node` and the flag `--types node`.

Every command verifies and exits with 0, except those under [See it find a bug](#see-it-find-a-bug), which fail on purpose and exit with 1.

## See it find a bug

The solver may print different inputs on your machine. Each one breaks the contract. To try a fix, edit a copy, because the tests expect the original bugs.

| Example                                        | What goes wrong                                                                               | Command                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| [failing/amount-due.js](failing/amount-due.js) | A coupon and a store credit are each valid alone. Together they make the amount due negative. | `verifyscript check amount-due.js` |
| [checkout/failing/](checkout/failing)          | Five checkout bugs that a few ordinary unit tests miss.                                       | `verifyscript check split.ts`      |
| [failing/clamp.ts](failing/clamp.ts)           | One branch returns `x` where it should return `high`.                                         | `verifyscript check clamp.ts`      |
| [failing/caller.ts](failing/caller.ts)         | A caller breaks the precondition of the function it calls. Require `balance >= 1n` to fix it. | `verifyscript check caller.ts`     |
| [failing/overflow.ts](failing/overflow.ts)     | Adding one to the largest safe integer. Require `count < 9007199254740991` to fix it.         | `verifyscript check overflow.ts`   |
| [failing/broken.rts](failing/broken.rts)       | An absolute value that is wrong for one input, `-1n`.                                         | `verifyscript check broken.rts`    |
| [failing/rounding.rts](failing/rounding.rts)   | `0.1 + 0.2` is not `0.3`.                                                                     | `verifyscript check rounding.rts`  |

## Check ordinary JavaScript and TypeScript

| Example                                      | What it shows                                                                                | Command                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------- |
| [amount-due.js](amount-due.js)               | The fixed version of the first failure above.                                                | `verifyscript check amount-due.js` |
| [discount.js](discount.js)                   | A coupon in cents, with JSDoc tags and no imports.                                           | `verifyscript check discount.js`   |
| [change.ts](change.ts)                       | The same tags in TypeScript, with types taken from the signature.                            | `verifyscript check change.ts`     |
| [checkout/checkout.js](checkout/checkout.js) | Percentages, discount shares, refunds and stock.                                             | `verifyscript check checkout.js`   |
| [checkout/split.ts](checkout/split.ts)       | Splitting a bill without losing a cent, with a record result.                                | `verifyscript check split.ts`      |
| [refund.js](refund.js)                       | Contracts as function calls instead of tags. The last one rules out always returning zero.   | `verifyscript check refund.js`     |
| [clamp.ts](clamp.ts)                         | One verified function calling another. Remove `requires(radius >= 0n)` to see the call fail. | `verifyscript check clamp.ts`      |
| [blend.ts](blend.ts)                         | Multiplying two 8-bit color channels as safe integers.                                       | `verifyscript check blend.ts`      |
| [division.ts](division.ts)                   | Quotient and remainder for negative `bigint` durations.                                      | `verifyscript check division.ts`   |

## Strings, arrays and maps

| Example                      | What it shows                                                                                       | Command                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------- |
| [truncate.js](truncate.js)   | Shortening a label with an ellipsis. Lengths count UTF-16 code units, so an emoji can count as two. | `verifyscript check truncate.js`  |
| [slug.ts](slug.ts)           | Joining two slugs keeps the slug pattern. Join with `'--'` to see it fail.                          | `verifyscript check slug.ts`      |
| [lookup.js](lookup.js)       | A bounds-checked array read.                                                                        | `verifyscript check lookup.js`    |
| [curve.js](curve.js)         | `map` and `reduce` with inline callbacks. Remove the score range to see the sum overflow.           | `verifyscript check curve.js`     |
| [positives.js](positives.js) | Building an array with `push`.                                                                      | `verifyscript check positives.js` |
| [stock.js](stock.js)         | Reading a `Map` with a fallback for a missing key.                                                  | `verifyscript check stock.js`     |
| [sample.js](sample.js)       | An integer index and floating-point data in one function.                                           | `verifyscript check sample.js`    |

## Loops

| Example                    | What it shows                                                                     | Command                          |
| -------------------------- | --------------------------------------------------------------------------------- | -------------------------------- |
| [count.js](count.js)       | Counting with `for...of` and one invariant, and a `for` loop that needs none.     | `verifyscript check count.js`    |
| [search.js](search.js)     | Binary search. The midpoint stays in bounds and the range shrinks.                | `verifyscript check search.js`   |
| [scan.ts](scan.ts)         | A `while` loop that reads an element only when the index is in bounds.            | `verifyscript check scan.ts`     |
| [transfer.ts](transfer.ts) | Two invariants and a decreasing measure. Remove the decrement to break the proof. | `verifyscript check transfer.ts` |

## VerifyScript modules

`check` verifies a `.rts` module. `build` also writes JavaScript and a `.d.ts` file to `build/`.

| Example                                      | What it shows                                                           | Command                                  |
| -------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------- |
| [native/discount.rts](native/discount.rts)   | The coupon example with clauses in the syntax.                          | `verifyscript build discount.rts`        |
| [native/arrays.rts](native/arrays.rts)       | `every`, `findIndex`, `map`, `filter` and `reduce`.                     | `verifyscript check arrays.rts`          |
| [native/build.rts](native/build.rts)         | Building an array whose contents are specified.                         | `verifyscript check build.rts`           |
| [native/inventory.rts](native/inventory.rts) | `Map` parameters and a local `Set`.                                     | `verifyscript check inventory.rts`       |
| [native/halves.rts](native/halves.rts)       | Named guarantees on a record result.                                    | `verifyscript check halves.rts`          |
| [native/first.rts](native/first.rts)         | A first-match search that also describes the elements before the match. | `verifyscript check first.rts`           |
| [native/monotone.rts](native/monotone.rts)   | A lemma proved by induction and erased from the output.                 | `verifyscript check monotone.rts`        |
| [float64/](float64)                          | Infinity, NaN and signed zero.                                          | `verifyscript check --float64 clamp.rts` |

The other files in [native/](native) cover records, callbacks, refinements and strides.

## Classes and platform APIs

| Example                                                | What it shows                                                               | Command                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------ |
| [classes/counter.ts](classes/counter.ts)               | A class invariant that every method must keep.                              | `verifyscript check counter.ts`                  |
| [isolated/queue.js](isolated/queue.js)                 | A bounded queue class, checked in isolated mode.                            | `verifyscript check --isolated queue.js`         |
| [isolated/strided-write.js](isolated/strided-write.js) | A write into one row of an interleaved buffer.                              | `verifyscript check --isolated strided-write.js` |
| [platform/](platform)                                  | Node buffers, canvas, WebGL and WebGPU, using trusted models of those APIs. | `verifyscript check --lib es2022,dom canvas.rts` |

For the reasoning behind the checkout bugs, and a larger codebase, read the [case studies](../packages/docs/docs/case-studies/index.md).
