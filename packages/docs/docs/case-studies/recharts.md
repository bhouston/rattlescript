---
title: Verifying Recharts with VerifyScript
sidebar_label: Recharts
---

# Verifying Recharts with VerifyScript

[Recharts](https://github.com/recharts/recharts) lets React developers build charts from components such as axes, lines and tooltips. Its layout helpers turn chart data into screen coordinates.

We added JSDoc contracts and verified **163 of 1,167 functions and methods**.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts) with the project's `tsconfig.json`. The fork adds contracts and number types and changes 24 functions. Run the following from the branch root.

```sh
npm ci
npm run verify
```

## Example contract

[`selectMargin`](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/state/selectors/containerSelectors.ts)

```ts
/**
 * @ensures same: Object.is(result.top, state.layout.margin.top) && Object.is(result.right, state.layout.margin.right) && Object.is(result.bottom, state.layout.margin.bottom) && Object.is(result.left, state.layout.margin.left)
 */
```

The selector must preserve each margin independently. If the left margin is 12 and the right is 8, swapping them violates the contract.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The study covers helpers and selectors. Functions that return JSX account for many of the [remaining components](https://github.com/bhouston/verifyscript/issues/813).
