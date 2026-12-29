---
title: Verifying es-toolkit with VerifyScript
sidebar_label: es-toolkit
---

# Verifying es-toolkit with VerifyScript

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. Its search helpers let callers supply a predicate to choose which entries match.

We added JSDoc contracts and verified **161 of 643 functions and methods**.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts) with the project's `tsconfig.json`. The fork adds contracts and number types and rewrites 16 functions. Run the following from the branch root.

```sh
yarn install --immutable
yarn verify
```

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/set/every.ts)

```ts
/**
 * @ensures result === [...set].every((value) => doesMatch(value, value, set))
 */
```

For a pure predicate, checking every value in a set must give the same answer as checking its entries in an array. The callback receives the value twice because a set uses its values as keys.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

Generalizing the checks to more collection helpers requires support for [callbacks and closures](https://github.com/bhouston/verifyscript/issues/491).
