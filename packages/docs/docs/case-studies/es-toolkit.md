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

## What the contracts cover

We kept the original code for 145 functions and rewrote 16.

The contracts for `every` and `some` on a `Map` or `Set` say that the result agrees with the corresponding array method on the entries. The callback must be pure. The three search contracts are weaker. For example, `findKey` must return `undefined` if there is no match, and any key it returns other than `undefined` must match. This allows it to miss a match or return a later one.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

Generalizing the checks to more collection helpers requires support for [callbacks and closures](https://github.com/bhouston/verifyscript/issues/491).
