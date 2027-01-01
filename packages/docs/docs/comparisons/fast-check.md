---
sidebar_label: fast-check
---

# VerifyScript versus fast-check

[fast-check](https://fast-check.dev/docs/get-started/) runs a property on generated JavaScript values. You choose how to generate inputs. When a test fails, fast-check tries to shrink the input and reports a seed and path for replay. A passing run covers the examples it tried. VerifyScript can prove a contract for every input allowed by its model, report a counterexample or leave a check inconclusive.

## Can a percentage fall outside 0 to 100?

Save this as `percent.ts`. The part cannot exceed the whole. What happens when the two are equal?

```ts
/**
 * @requires 0 <= part && part <= whole && whole > 0
 * @ensures 0 <= result && result <= 100
 */
export function percent(part: number, whole: number): number {
  return (part / whole) * 100;
}
```

### fast-check

Install with `npm install --save-dev fast-check`. Save this as `percent-test.mjs` and run `node percent-test.mjs` with Node.js 24 or later.

```js
import * as fc from 'fast-check';
import { percent } from './percent.ts';

const positive = fc.double({ min: Number.MIN_VALUE, noNaN: true });
await fc.assert(
  fc.property(positive, (x) => {
    const result = percent(x, x);
    return 0 <= result && result <= 100;
  }),
  { seed: 114, examples: [[Infinity]] },
);
```

The explicit example makes the failure deterministic: Infinity divided by itself produces NaN, which fails the comparison. Without the example, fast-check has to generate that input.

### VerifyScript

Run `vsc check percent.ts`. The checker reads the contract directly and considers unequal arguments too.

```text
Counterexample  part = Infinity, whole = Infinity, $result = NaN
```

If the whole represents a finite count from 1 to 10,000, replace the contract with the following and run the same command again.

```ts
/**
 * @requires 0 <= part && part <= whole && 1 <= whole && whole <= 10000
 * @ensures 0 <= result && result <= 100
 */
```

The quotient stays in the closed interval from zero to one, even after rounding. Multiplying by 100 preserves the promised bounds. To test the same domain in fast-check, generate the whole first and choose a part between zero and that whole. Keep a separate case for equality.

## What carries over

Use boundary examples from either tool as regression tests. `vsc check` does not execute the source file.

## Dependent inputs

Suppose a checkout charges for the first item regardless of which item the customer selected. [Generate the cart](../generated-inputs.md) first, then choose an index within its bounds. This avoids discarding empty carts or trying invalid indices.

In fast-check, use `chain` to choose an index that depends on the length. Save this as `cart.mjs` and run `node cart.mjs` after installing fast-check.

```js
import * as fc from 'fast-check';

const item = fc.record({ price: fc.integer({ min: 1, max: 500 }) });
const order = fc.array(item, { minLength: 1, maxLength: 8 }).chain((items) =>
  fc.record({
    items: fc.constant(items),
    selected: fc.integer({ min: 0, max: items.length - 1 }),
  }),
);
await fc.assert(
  fc.property(order, ({ items, selected }) => items[0].price === items[selected].price),
  { seed: 114 },
);
```

The [VerifyScript version](../generated-inputs.md) shows two ways to catch the bug. Give `vsc check` the bounds in a contract and it can generate a two-item cart priced at 1 and 500. Or write a trusted test with `findCounterexample`. The example generator uses the default seed of 114 and produces prices of 310, 439 and 444 on the first trial. The customer chose index 1, so charging 310 instead of 439 breaks the property.

## Smaller counterexamples

Try `vsc replay bill.ts` on the [billing example](../generated-inputs.md#check-a-contract) if you trust the file. With index 1, the checker can reduce the prices from `[1, 500]` to `[1, 2]`. A single item would leave the index out of bounds, and two equal prices would hide the bug.

Save this as `price.ts` and run `vsc replay price.ts` on this trusted file.

```ts
type Item = { price: bigint };
/**
 * @requires xs.length >= 1 && xs[0].price >= 0n
 * @ensures small: result <= 10n
 */
export function price(xs: Item[]): bigint {
  return xs[0].price;
}
```

A single item priced at `11n` is enough to break `small`. During replay, VerifyScript tries to make an array in the counterexample smaller and keeps a reduction only when the same clause still fails.

VerifyScript can shrink one dense array of up to eight scalars or flat records with required scalar fields. See [replay limits](../cli-guide.md#replay-a-counterexample). In fast-check, shrinking follows the generator used to construct a value. This also works for properties written entirely in JavaScript without a contract.

## Command sequences

fast-check has [model-based testing](https://fast-check.dev/docs/guides/model-based-testing/). In VerifyScript, [`findCommandCounterexample`](../api.md#test-command-sequences) runs command sequences on an implementation and a model in Node, and reports a sequence after which they differ.

## Promise order

fast-check has a [scheduler](https://fast-check.dev/docs/guides/race-conditions/) for race conditions. In VerifyScript, [`findPromiseCounterexample`](../supported/async.md#test-promise-order) tries the orders in which a batch of promises can complete.

Both helpers run trusted code in Node. They are tests, not proofs. See also [static checking of async code](../supported/async.md).
