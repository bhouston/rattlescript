---
title: Verifying es-toolkit with VerifyScript
sidebar_label: es-toolkit
---

# Verifying es-toolkit with VerifyScript

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. Its search helpers let callers supply a predicate to choose which entries match.

We verified **163 of the 643 functions and methods** in the published count, up from 161. A counterexample in an index check led us to a case where `pullAt` deletes the wrong property.

## How it was integrated

The [original fork](https://github.com/bhouston/es-toolkit/tree/497104c91c08378854184e4347a5b55686135483) adds contracts and number types and rewrites 16 functions. The [follow-up](https://github.com/bhouston/es-toolkit/pull/2/files) changes only JSDoc. It checks that `stubArray` returns an empty array and that `hasValue` returns false on an empty map.

The [saved inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/es-toolkit.json) contains 641 entries. It [excludes the empty functions](https://github.com/bhouston/verifyscript/blob/main/studies/projects/README.md#all-of-es-toolkit) `noop` and `asyncNoop`. We include both in the denominator to match the previous 161 of 643.

All 161 previous proofs still pass. A full project run also verified 13 private helpers outside the inventory, bringing the total to **176 verified** with zero diagnostics. The verifier skipped 634 functions and found 31 more without contracts. It flagged 23 calls where unchecked code must meet a precondition.

The [fork checkout](https://github.com/bhouston/es-toolkit/tree/097e030d3b5ab1e1ca12ceb024d62956fc268205) pins VerifyScript 0.0.19. Its `verify` script checks `tsconfig.json`.

```sh
yarn install --immutable
yarn verify
```

We tested each new contract by changing its implementation in a temporary copy. All 15 changes failed a postcondition, and we reproduced each failure in JavaScript. For example, returning `[1]` from `stubArray` violates the length check.

A separate experiment with a [newer verifier](https://github.com/bhouston/verifyscript/tree/eb6cd75b1c325be51fe05ae3083e6adb8aa7ef40) also checked `isIndex`, bringing the experimental count to 164 of 643 and the project total to 177. We left the contract out of the study branch because the pinned verifier cannot handle its `PropertyKey` parameter.

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/set/every.ts)

```ts
/**
 * @ensures result === [...set].every((value) => doesMatch(value, value, set))
 */
```

For a pure predicate, checking every value in a set must give the same answer as checking its entries in an array. The callback receives the value twice because a set uses its values as keys.

## Bugs found

### A string index can make pullAt delete a different property

In the separate experiment we tried to prove that an empty array has no valid index. VerifyScript found that [`isIndex("1", 0)`](https://github.com/bhouston/es-toolkit/blob/097e030d3b5ab1e1ca12ceb024d62956fc268205/src/compat/_internal/isIndex.ts) returns `true`. The numeric check respects the length. The string check looks only at the digits.

In JavaScript, [`pullAt`](https://github.com/bhouston/es-toolkit/blob/097e030d3b5ab1e1ca12ceb024d62956fc268205/src/compat/array/pullAt.ts) reads the requested property, then converts the string to a number for deletion. Beyond the safe integer range, two keys can round to the same number. The TypeScript overloads specify numeric indexes, so this example uses the JavaScript API.

```js
import { pullAt } from './src/compat/array/pullAt.ts';

const items = [];
items['9007199254740992'] = 'neighbor';
items['9007199254740993'] = 'target';
pullAt(items, '9007199254740993'); // ['target']
items['9007199254740992']; // undefined
items['9007199254740993']; // 'target'
```

The same call with Lodash 4.18.1 removes the target and preserves its neighbor.

### Averaging two equal finite numbers can return infinity

In a separate runtime check, `mean([1e308, 1e308])` and `median([1e308, 1e308])` both returned `Infinity`. We reproduced the same result with `meanBy` and `medianBy` using `x => x`. Adding the values overflows before division by two. With `1e307` the four functions all return the expected value. The contracts on `mean` and `meanBy` cover only empty arrays.

## Limits to further coverage

Generalizing the checks to more collection helpers requires support for [callbacks and closures](https://github.com/bhouston/verifyscript/issues/491).
