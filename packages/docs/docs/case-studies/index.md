---
title: Case studies
---

# Case studies

Each study says what was checked, what failed and what was left unproved. Pick one by what you want to do.

## Learn the workflow

| Study                   | Code                                       | Result                                                                                          |
| ----------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [Checkout](checkout.md) | Five small functions written for this site | Five planted bugs that a few ordinary tests miss, each with a counterexample and a verified fix |

Start here to see how contracts work: a promise in a comment, an input that breaks it, a fix and a passing check.

## Reproduce a surprising result

| Result                                                                          | Code                 | Where                                                                                  |
| ------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| The midpoint of 1 and 5 comes out as 4 when a method writes into its own input  | Three.js, unmodified | [Three.js](threejs.md)                                                                 |
| `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array    | lodash-es 4.18.1     | [lodash](lodash.md#a-bug-in-lastindexof)                                               |
| `getDaysInMonth(new Date(1844, 11, 10))` returns 1 in the time zone Asia/Manila | date-fns v4.4.0      | [Five open-source projects](open-source.md#a-failed-proof-that-pointed-at-a-real-case) |

Each page has the call to run.

## Estimate adoption effort

These studies add contracts to code that was never written for a verifier, and count how much of it verifies.

| Study                                       | Code                                                                                        | Result                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Five open-source projects](open-source.md) | Annotated forks of date-fns, es-toolkit, PixiJS, Hono and Recharts, each checked as a whole | 530 of 5,500 functions verified, 396 of them with the original code                                                                                                                                   |
| [lodash](lodash.md)                         | An annotated fork of a real library                                                         | 104 of 478 functions verified, 53 of them resting on 11 trusted helpers, 20 changed lines of code, and one bug found in `lastIndexOf`, with a [fix pending](lodash.md#a-bug-in-lastindexof) in lodash |
| [Three.js](threejs.md)                      | An annotated fork of a real library                                                         | 881 of 3,909 eligible declarations (22.5%) verified                                                                                                                                                   |

These numbers describe these projects. [Will it work on my code?](../supported.md) helps with yours.

## Supporting evidence

The [inventories](inventories.md) hold the tables behind these studies, and two smaller checks:

- [A fixed sample](inventories.md#a-fixed-sample). Twelve functions from d3-ease, simple-statistics and lodash-es, chosen before we looked at their implementations. Seven verified, four used unsupported constructs, and the study found no new upstream bugs.
- [RattleScript itself](inventories.md#checking-its-own-helpers). CI checks arithmetic and validation helpers in this project: 27 of 1,148 declarations verified.
