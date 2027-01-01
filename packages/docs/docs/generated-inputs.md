---
sidebar_label: Generated inputs
---

# Test a contract with generated inputs

`vsc test` calls your exported functions with generated inputs and checks each result against the contract. It finds failures by running the code, so a run without a failure proves nothing.

**Use only trusted files.** The command imports the module and executes the contracts, the exported functions and their dependencies with your permissions in a separate Node process. The timeout limits execution time. It provides no sandbox. Only testing and replay execute your code. `vsc check` never loads the module.

## Check a contract

An order contains a list of items and the index of the item to bill. The index must be valid for that list. Here the function always bills the first item. Save this as `bill.ts` and run `vsc check bill.ts`.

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

The checker also tries generated inputs of its own: short arrays of numeric records within the bounds of the preconditions, and seeded inputs when solving is inconclusive. It evaluates them without importing your source, and the solver must confirm each candidate against the original postcondition. Missing a failure proves nothing. A model marked abstract still needs confirmation on the real function.

## Run the function on generated inputs

```sh
vsc test bill.ts --seed 114 --inputs 100
vsc test bill.ts --json --timeout 5000
```

The command reads the JSDoc preconditions and postconditions. It does not check the function body or follow imports. Node must be able to import the file directly, including any TypeScript dependencies.

- **Inputs.** It samples primitive types, literal unions, optional arguments, arrays and plain records. It draws numbers inside the bounds of the preconditions, also between parameters as in `a <= b`, and tries the bounds themselves. It discards calls that fail a precondition.
- **Clauses.** Keep clauses self-contained. They can use the parameters, `result`, `old`, `implies` and JavaScript globals. Use `old(xs.length)` to refer to the length before the call.
- **Failures.** A failure prints the input, the failed clause, the result and the seed. The command tries smaller inputs before it reports. It flags a possible wrong proof if the checker proves a failing function.
- **Exit code.** The command exits with code 1 for a failure, an exception or a timeout. A run that finds no failure reports the number of inputs tried, and lists skipped functions with their reasons.

The defaults are 100 accepted inputs, seed 114 and 5000 milliseconds per function. Reuse the seed and input count for the same input sequence. A failure that needs one exact value can take a few thousand inputs, so use `--inputs 5000` for functions that calculate with fractions. Use `--json` for individual observations.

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

The defaults are seed 114 and 100 attempts. Pass a third argument such as `{ seed: 114, numRuns: 200, accepts: order => order.items.length > 1 }` to choose a seed, change the budget or reject inputs before the property runs. Rejected inputs count toward the budget. An `undefined` result means that no attempted input exposed a failure. Exceptions propagate to the caller.
