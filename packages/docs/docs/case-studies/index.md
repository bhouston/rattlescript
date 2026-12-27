---
title: Case studies
---

# Case studies

Six uses of RattleScript, from a small constructed example to a large existing codebase. Each one says what was checked, what failed and what was left unproved.

| Study                                            | Code                                                                                        | Result                                                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [Checkout](checkout.md)                          | Five small functions written for this site                                                  | Five planted bugs that a few ordinary tests miss, each with a counterexample and a verified fix                                       |
| [Three.js](threejs.md)                           | An annotated fork of a real library                                                         | Wrong results when a method writes into its own input, and 881 of 3,909 eligible declarations (22.5%) verified                        |
| [Five open-source projects](open-source.md)      | Annotated forks of date-fns, es-toolkit, PixiJS, Hono and Recharts, each checked as a whole | 530 of 5,500 functions verified, 396 of them with the original code                                                                   |
| [lodash](lodash.md)                              | An annotated fork of a real library                                                         | 104 of 478 functions verified, 53 of them resting on 11 trusted helpers, 20 changed lines of code, and one bug found in `lastIndexOf` |
| [A fixed library sample](#a-fixed-sample)        | Twelve functions from d3-ease, simple-statistics and lodash-es                              | Seven verified, four used unsupported constructs, no new upstream bugs                                                                |
| [RattleScript itself](#checking-its-own-helpers) | Arithmetic and validation helpers in this project                                           | 27 of 1,148 declarations verified                                                                                                     |

Start with the checkout example to see how contracts work. Read the Three.js study to see how they behave on code that was never written for a verifier.

## A fixed sample

To avoid picking only code that works, we chose twelve functions from three npm packages before looking at their implementations. The function bodies are unchanged copies of the published source. The results are from RattleScript 0.0.11.

| Package                 | Selected | Verified | Unsupported | No contract |
| ----------------------- | -------: | -------: | ----------: | ----------: |
| d3-ease 3.0.1           |        4 |        3 |           1 |           0 |
| simple-statistics 7.8.8 |        4 |        1 |           3 |           0 |
| lodash-es 4.17.21       |        4 |        3 |           0 |           1 |
| Total                   |       12 |        7 |           4 |           1 |

The seven that verified are `linear`, `quadIn`, `quadOut`, `sign`, `identity`, `eq` and `defaultTo`. Their contracts are modest: the easing functions are checked at the start, midpoint and end, `sign` only at -1, 0 and 1, `identity` and `eq` only for boolean inputs, and `defaultTo` only for a `NaN` value.

The most common blocker was array parameters in `float64` mode, the mode the study fixed in advance. The other, in `quadInOut`, was an assignment used as a value. The function without a contract is `isNil`. **The study found no new bugs in these packages.** We also planted one bug in each verified function, and the solver found all seven.

Twelve functions are too few to estimate how much of a package RattleScript can handle. The [full report](https://github.com/bhouston/rattlescript/blob/main/studies/libraries/README.md) has the protocol, every blocker and the commands to rerun it.

## Checking its own helpers

CI runs RattleScript on some of its own production code: interval arithmetic, range checks, time budgets and `float32` rounding. At tag [v0.0.11](https://github.com/bhouston/rattlescript/tree/v0.0.11), it verifies 22 of 1,125 declarations in the core package and 5 of 23 in the CLI.

Those 27 proofs contain 135 separate goals. For 50 of them, a second checker confirmed a linear arithmetic certificate, so they do not rest on the solver's answer alone. A further 7 only needed one valid input, which was replayed independently. The other 78 rely on the solver.

This does not verify RattleScript. The parser, the translation to solver queries, the compiler and the rest of the certificate checker are trusted. [How verification works](../verification.md#how-rattlescript-checks-its-own-arithmetic) explains the self-check. Run it from a checkout with `pnpm check:core`.
