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

## What the contracts cover

We kept the original code for 139 functions and changed 24.

The proofs cover chart helpers and selectors. For example, `selectMargin` returns all four margins from the layout in the chart state. `getActiveCartesianCoordinate` returns the origin if no tick has the active index, and preserves the pointer's vertical coordinate for a matching tick in a horizontal chart.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The study covers helpers and selectors. Functions that return JSX account for many of the [remaining components](https://github.com/bhouston/verifyscript/issues/813).
