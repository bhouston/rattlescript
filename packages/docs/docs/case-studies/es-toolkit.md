---
title: Verifying es-toolkit with VerifyScript
sidebar_label: es-toolkit
---

# Verifying es-toolkit with VerifyScript

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. We verified contracts on **164 of 643 functions and methods** and found that `pullAt` can delete the wrong property when it gets a string index.

## Bugs found

### A string index can make pullAt delete a different property

**The contract.** We tried to prove that an empty array has no valid index. VerifyScript found that [`isIndex("1", 0)`](https://github.com/bhouston/es-toolkit/blob/0318d0625483e1d5979f52306fc4216258ce1aa3/src/compat/_internal/isIndex.ts) returns `true`. The numeric check respects the length. The string check looks only at the digits.

**The error.** [`pullAt`](https://github.com/bhouston/es-toolkit/blob/0318d0625483e1d5979f52306fc4216258ce1aa3/src/compat/array/pullAt.ts) reads the requested property, then converts the string to a number for deletion. Beyond the safe integer range, two keys can round to the same number. The TypeScript overloads specify numeric indexes, so this example uses the JavaScript API.

```js
import { pullAt } from './src/compat/array/pullAt.ts';

const items = [];
items['9007199254740992'] = 'neighbor';
items['9007199254740993'] = 'target';
pullAt(items, '9007199254740993'); // ['target']
items['9007199254740992']; // undefined
items['9007199254740993']; // 'target'
```

**The correct behavior.** The same call with Lodash 4.18.1 removes the target and preserves its neighbor.

### Averaging two equal finite numbers can return infinity

**The error.** `mean([1e308, 1e308])` and `median([1e308, 1e308])` both return `Infinity`, and so do `meanBy` and `medianBy` with `x => x`. Adding the values overflows before division by two. The contracts on `mean` and `meanBy` cover only empty arrays.

**The correct behavior.** The mean of two equal finite numbers is that number. With `1e307` the four functions all return the expected value.

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/set/every.ts)

```ts
/**
 * @ensures result === [...set].every((value) => doesMatch(value, value, set))
 */
```

For a pure predicate, checking every value in a set must give the same answer as checking its entries in an array. The callback receives the value twice because a set uses its values as keys.

## How it was integrated

The [study branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts) adds contracts and number types and rewrites 16 functions. Its `verify` script checks `tsconfig.json`. This page describes it at [0318d06](https://github.com/bhouston/es-toolkit/tree/0318d0625483e1d5979f52306fc4216258ce1aa3).

The denominator is the [saved inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/es-toolkit.json) of 641 entries plus the empty functions `noop` and `asyncNoop`, which it [excludes](https://github.com/bhouston/verifyscript/blob/main/studies/projects/README.md#all-of-es-toolkit). A full project run verifies 177 functions with zero diagnostics, including 13 private helpers outside the inventory.

## Run it yourself

```sh
yarn install --immutable
yarn verify
```

## Limits to further coverage

The check flags 23 calls where unchecked code must meet a precondition. The `every` contract assumes a pure predicate. A [callback that changes a captured variable](https://github.com/bhouston/verifyscript/issues/491), such as a counter of visited entries, falls outside that model.
