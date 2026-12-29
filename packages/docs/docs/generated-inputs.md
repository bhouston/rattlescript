---
sidebar_label: Generated inputs
---

# Generate inputs with dependent fields

An order contains a list of items and the index of the item to bill. The index must be valid for that particular list. Here the function always bills the first item.

## Check a contract

Save this as `bill.ts` and run `vsc check bill.ts`.

```ts
import type { int } from '@verifyscript/core';
type Item = { price: number };

/**
 * @requires 1 <= items.length && items.length <= 8
 * @requires items.every(item => 1 <= item.price && item.price <= 500)
 * @requires 0 <= selected && selected < items.length
 * @ensures result === items[selected].price
 */
export function bill(items: Item[], selected: int): number {
  return items[0].price;
}
```

For prices 1 and 500 and `selected = 1`, the result is 1. The contract requires 500. Change the return expression to `items[selected].price` and check again.

The checker automatically tries short arrays of numeric records. It uses the field bounds in `every` and tries lengths from zero through eight, repeated values, and the first and last indices. It rejects inputs that fail any precondition. If solving is inconclusive, the checker can also try seeded inputs. Both searches use an internal evaluator, and the solver must confirm a candidate against the original postcondition query. Missing a failure proves nothing. The checker never imports your source.

This search covers a single numeric return expression with one postcondition, one dense array of numeric records and optional numeric index parameters. The array and index can also be fields of a record. The limit of eight flattened parameters counts each numeric column, the record identity column and each index. Other checks continue to use the solver. A model marked abstract still needs confirmation on the real function.

## Test a trusted function in Node

For custom data, call `findCounterexample` in your tests. This runs **trusted JavaScript** in your process. The first callback builds each input using an integer generator with inclusive bounds. The second callback checks the property. This example uses the same `bill.ts` as above. Save as `order.mjs` and run `node order.mjs` with a Node version that can strip TypeScript types.

```js
import { findCounterexample } from '@verifyscript/core';
import { bill } from './bill.ts';

const failure = findCounterexample(
  (integer) => {
    const items = Array.from({ length: integer(1, 8) }, () => ({ price: integer(1, 500) }));
    return { items, selected: integer(0, items.length - 1) };
  },
  ({ items, selected }) => bill(items, selected) === items[selected].price,
);
if (failure) console.log(failure.input, failure.seed, failure.trial);
```

The defaults are seed 114 and 100 attempts. Pass a third argument such as `{ seed: 114, numRuns: 200, accepts: order => order.items.length > 1 }` to choose a seed, change the budget or reject inputs before the property runs. Rejected inputs count toward the budget. The first failure includes the concrete input and the one-based trial number. Replay with the same seed and deterministic callbacks. An `undefined` result means that no attempted input exposed a failure. Exceptions propagate to the caller.
