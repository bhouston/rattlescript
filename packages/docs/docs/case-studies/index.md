---
title: Case studies
---

# Case studies

Each result counts what RattleScript verifies with the contracts shown in the study. The studies distinguish failed proofs from bugs we reproduced by reading or testing the code. Checkout is a worked example with planted bugs.

| Project                                                | How it was integrated                                     | Verified                                 | Bugs found                                                                                                                                                                                                   |
| ------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Three.js](threejs.md)                                 | JSDoc contracts on a fork, each source file checked alone | 885 of 3,909 eligible declarations       | Shared inputs can change results. See [six examples](threejs.md#shared-inputs-to-try-in-node) and [a rounding error](threejs.md#why-the-upper-bound-matters).                                                |
| [lodash](lodash.md)                                    | JSDoc contracts on a fork, one project file               | 107 of 478 functions                     | 1: [`lastIndexOf` returns an index outside the array](lodash.md#lastindexof-returns-an-index-outside-the-array)                                                                                              |
| [axios-eventsource](axios-eventsource.md)              | JSDoc on TypeScript in the client package                 | 6 of 30 functions                        | 6 reconnect bugs involving delays, event IDs and abort listeners, including a missed ID with no event data                                                                                                   |
| [humanize-units](humanize-units.md)                    | JSDoc on the TypeScript unit selector                     | 1 of 3 project functions                 | 2 bugs involving invalid scales and the conversion of area and volume                                                                                                                                        |
| [date-fns](open-source.md#date-fns)                    | Contracts on a fork, the project's own `tsconfig.json`    | 133 of 360 functions (37%)               | A skipped calendar day affects [`getDaysInMonth`](open-source.md#getdaysinmonth-returns-1-for-a-month-of-30-days) and [nine more functions](open-source.md#adding-one-month-to-november-10-gives-january-1). |
| [es-toolkit](open-source.md#es-toolkit)                | Contracts on a fork, the project's own `tsconfig.json`    | 161 of 643 functions (25%)               | 0                                                                                                                                                                                                            |
| [PixiJS](open-source.md#pixijs)                        | Contracts on a fork, the project's own `tsconfig.json`    | 99 of 2,763 functions and methods (3.6%) | With math-extras, [a zero-width rectangle contains one with positive width](open-source.md#an-empty-rectangle-contains-another-rectangle).                                                                   |
| [Hono](open-source.md#hono)                            | Contracts on a fork, the project's own `tsconfig.json`    | 32 of 567 functions and methods (6%)     | 0                                                                                                                                                                                                            |
| [Recharts](open-source.md#recharts)                    | Contracts on a fork, the project's own `tsconfig.json`    | 163 of 1,167 functions and methods (14%) | 0                                                                                                                                                                                                            |
| [HDRify](ci.md#hdrify)                                 | CI project with study annotations                         | 32 of 580 functions                      | PIZ lost half the bytes of a UINT channel. Mixed rows could throw.                                                                                                                                           |
| [zstdify](ci.md#zstdify)                               | CI project with study annotations                         | 7 of 172 functions                       | A 64-byte limit allowed 256 bytes.                                                                                                                                                                           |
| [ies-tools](ci.md#ies-tools)                           | CI project with study annotations                         | 14 of 102 functions                      | A logarithmic chart could loop forever.                                                                                                                                                                      |
| [node-prewarm](ci.md#node-prewarm)                     | JSDoc in CI                                               | 6 of 17 functions                        | The probe and the child could use different ports.                                                                                                                                                           |
| [yargs-file-commands](ci.md#yargs-file-commands)       | JSDoc in CI                                               | 5 of 25 functions                        | Hidden commands ran and array exports lost handlers.                                                                                                                                                         |
| [fastify-file-router](ci.md#fastify-file-router)       | JSDoc in CI                                               | 8 of 30 functions                        | Excluded routes could be registered. Mounts gained a second slash.                                                                                                                                           |
| [jest-gpu](ci.md#jest-gpu)                             | JSDoc in CI                                               | 3 of 26 functions                        | An unmap failure leaked a staging buffer.                                                                                                                                                                    |
| [tanstack-router-ga4](ci.md#tanstack-router-ga4)       | JSDoc in CI                                               | 4 of 11 functions                        | Page views could reach a previously configured stream.                                                                                                                                                       |
| [RattleScript](ci.md#rattlescripts-own-coverage-check) | Self-check in CI                                          | 33 of 1,799 declarations                 | Moving an unverified function could raise coverage to 100%.                                                                                                                                                  |
| [Checkout](checkout.md)                                | Five functions written for this site, with contracts      | 5 of 5 functions                         | 5 that we planted. A worked example, not someone else's code                                                                                                                                                 |

Across the [five TypeScript forks](open-source.md), **588 of 5,500 functions** verify. Of those, 436 need only comments or numeric type annotations.

The [eleven CI projects](ci.md) cover **98 of 1,067 functions** with the [study annotations](ci.md#contracts-for-the-study). They include axios-eventsource and two controls, clidoc and vitest-gpu. The CI study also covers a [stream lock bug](ci.md#axios-eventsource) in axios-eventsource.

These numbers describe these projects. [Will it work on my code?](../supported.md) helps with yours.

## Three results to reproduce

| Result                                                                          | Code                 | Where                                                                      |
| ------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------- |
| The midpoint of 1 and 5 comes out as 4 when a method writes into its own input  | Three.js, unmodified | [Three.js](threejs.md#the-midpoint-of-1-and-5-comes-out-as-4)              |
| `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array    | lodash-es 4.18.1     | [lodash](lodash.md#lastindexof-returns-an-index-outside-the-array)         |
| `getDaysInMonth(new Date(1844, 11, 10))` returns 1 in the time zone Asia/Manila | date-fns v4.4.0      | [date-fns](open-source.md#getdaysinmonth-returns-1-for-a-month-of-30-days) |

Each page has the call to run.

## Supporting evidence

The [inventories](inventories.md) hold the tables behind these studies, and two smaller checks:

- [A fixed sample](inventories.md#a-fixed-sample). Twelve functions from d3-ease, simple-statistics and lodash-es, chosen before we looked at their implementations. Eleven verify in the default numeric mode.
- [RattleScript itself](inventories.md#checking-its-own-helpers). The 33 proofs contain 163 goals, including 50 with independently checked arithmetic certificates.
