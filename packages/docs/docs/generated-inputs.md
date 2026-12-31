---
sidebar_label: Generated inputs
---

# Test a contract with generated inputs

Run `vsc test bill.ts` on the example below. **Use only trusted files.** The command imports the module and executes the contracts, the exported functions and their dependencies with your permissions in a separate Node process. The timeout limits execution time. It provides no sandbox.

```sh
vsc test bill.ts --seed 114 --inputs 100
vsc test bill.ts --json --timeout 5000
```

The command reads JSDoc preconditions and postconditions without checking the function body or following imports. It samples primitive types, literal unions, optional arguments, arrays and plain records, including local type aliases and simple interfaces. Parameters with initializers receive explicit values because the worker cannot reproduce the default binding outside the function. It draws numbers inside the bounds of the preconditions, also between parameters as in `a <= b`, and often puts one number at its bound while the others are random. It also tries numeric bounds, string literals, integers next to bounds, lengths up to 256 and repeated or shared inputs, discards calls that fail a precondition and checks each postcondition against the result. Use `old(xs.length)` to refer to the length before the call. In both preconditions and postconditions, `implies(condition, claim)` evaluates the claim only when the condition holds. Keep clauses self-contained. The worker has the parameters, `result`, `old` and JavaScript globals in scope. Node must be able to import the file directly, including any TypeScript dependencies.

Both `vsc test` and the checker can use comparisons on sums, differences, constant multiples and absolute values to guide the search, including on numeric fields of records. With `Math.abs(p.x) <= 1 && p.x + p.y <= 10`, for example, the generator tries `p.x` between −1 and 1 and uses that value to limit `p.y`. Rounding can put a sample outside a bound, so the original preconditions are checked again.

A failure prints the input, failed clause, result and seed. The command tries smaller inputs before reporting a failed clause, including shorter arrays and smaller values inside records. Shared object arguments are marked with an identity comparison such as `left === right`. It exits with code 1 for a failure, exception or timeout. It flags a possible wrong proof if the checker proves a failing function. A run that finds no failure reports the number of inputs tried. Skipped functions and their reasons appear separately. Use `--json` for individual observations. Reuse the seed and input count for a deterministic input sequence.

The defaults are 100 accepted inputs, seed 114 and 5000 milliseconds per function including module loading and shrinking. A failure that needs one exact value and an unlucky rounding can take a few thousand inputs, so use `--inputs 5000` for functions that calculate with fractions. For custom generators, use `findCounterexample` as shown below. Only testing and replay execute user code. Running `vsc check` leaves the module unloaded.

## Generate inputs with dependent fields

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

For numeric results, the checker also tries up to 16,384 inputs when solving is inconclusive. It draws numbers as `vsc test` does. Alongside them it tries booleans, short strings, short arrays of these types or numbers, and plain record fields. The limit is eight parameters after splitting records into fields.

The evaluator follows branches, switches, loops and calls to helpers with scalar arguments. It skips unsupported operations, stops after 512 statements and expressions per input, and follows at most eight nested calls. The solver must confirm both the input and the calculated result against the failing query. This matters when a loop invariant or a helper contract leaves several possible results.

The separate search in arrays of records covers a single numeric return expression with one postcondition, one dense array of numeric records and optional numeric index parameters. The array and index can also be fields of a record. The limit of eight flattened parameters counts each numeric column, the record identity column and each index. Other checks continue to use the solver. A model marked abstract still needs confirmation on the real function.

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
