---
sidebar_label: fast-check
---

# VerifyScript versus fast-check

[fast-check](https://fast-check.dev/docs/get-started/) runs a property on generated JavaScript values. You choose how to generate inputs. When a test fails, fast-check tries to shrink the input and reports a seed and path for replay. A passing run covers the examples it tried. VerifyScript can prove a contract for every input allowed by its model, report a counterexample or leave a check inconclusive.

## Can a percentage fall outside 0 to 100?

Save this as `percent.mjs`. The part cannot exceed the whole. What happens when the two are equal?

```js
/**
 * @param {number} part
 * @param {number} whole
 * @requires 0 <= part && part <= whole && whole > 0
 * @ensures 0 <= result && result <= 100
 */
export function percent(part, whole) {
  return (part / whole) * 100;
}
```

### fast-check

Install with `npm install --save-dev fast-check`. Save this as `percent-test.mjs` and run `node percent-test.mjs`.

```js
import * as fc from 'fast-check';
import { percent } from './percent.mjs';

const positive = fc.double({ min: Number.MIN_VALUE, noNaN: true });
await fc.assert(
  fc.property(positive, (x) => {
    const result = percent(x, x);
    return 0 <= result && result <= 100;
  }),
  { seed: 114, examples: [[Infinity]] },
);
```

Using the same generated number twice tests the equality boundary on every run. The explicit example makes the failure deterministic. Infinity divided by itself produces NaN, which fails the comparison. Remove the example to let fast-check choose the inputs. A seed alone cannot guarantee that a generator will visit every boundary.

### VerifyScript

Run `vsc check percent.mjs`. The checker reads the contract directly and considers unequal arguments too.

```text
Counterexample  part = Infinity, whole = Infinity, $result = NaN
```

If the whole represents a finite count from 1 to 10,000, replace the precondition with the following and run the same command again.

```js
/**
 * @requires 0 <= part && part <= whole && 1 <= whole && whole <= 10000
 */
```

The quotient stays in the closed interval from zero to one, even after rounding. Multiplying by 100 preserves the promised bounds. To test the same domain in fast-check, generate the whole first and choose a part between zero and that whole. Keep a separate case for equality.

## What carries over

Use boundary examples from either tool as regression tests. For simple scalar arithmetic, ordinary `vsc check` tries edge values before solving and seeded inputs when the solver is inconclusive. It confirms a candidate against the contract. An unsuccessful search leaves the proof inconclusive. The checker does not execute the source file.

## Where fast-check goes further

- Generate nested arrays and records tailored to an API. Shrinking can remove unrelated entries while preserving the failure.
- Use [model-based testing](https://fast-check.dev/docs/guides/model-based-testing/) to generate and shrink sequences of operations such as deposit, withdraw and close.
- Use the [scheduler](https://fast-check.dev/docs/guides/race-conditions/) to vary when wrapped promises resolve. For example, check whether an older response can replace newer search results.

VerifyScript can reason about [async code](../supported/async.md), but it does not generate schedules to replay in Node.
