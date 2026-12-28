---
title: Case studies
---

# Case studies

Each study adds contracts to code that was not written for a verifier, and reports two results: how much of the code verifies, and which bugs the work found. Each page has the same form: how RattleScript was integrated, what it verified, the bugs, or two or three of them, each with the contract, the error and the correct behavior, and where the contracts and fixes are.

| Project                                                | How it was integrated                                     | Verified                                    | Bugs found                                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Three.js](threejs.md)                                 | JSDoc contracts on a fork, each source file checked alone | 881 of 3,909 eligible declarations (22.5%)  | 41 methods that give a wrong result when an input is also the output, 2 other wrong results with ordinary numbers, and 26 cases with mostly extreme numbers |
| [lodash](lodash.md)                                    | JSDoc contracts on a fork, one project file               | 104 of 478 functions (22%)                  | 1: [`lastIndexOf` returns an index outside the array](lodash.md#lastindexof-returns-an-index-outside-the-array)                                             |
| [axios-eventsource](axios-eventsource.md)              | JSDoc on TypeScript in the client package                 | 5 of 29 functions in selected files (17%)   | 4 reconnect bugs involving delays, event IDs and abort listeners                                                                                            |
| [humanize-units](humanize-units.md)                    | JSDoc on the TypeScript unit selector                     | 1 of 2 functions in the selected file (50%) | 1 validation bug let invalid scales turn positive distances negative or zero                                                                                |
| [date-fns](open-source.md#date-fns)                    | Contracts on a fork, the project's own `tsconfig.json`    | 120 of 360 functions (33%)                  | 1: [`getDaysInMonth` returns 1 for a month of 30 days](open-source.md#getdaysinmonth-returns-1-for-a-month-of-30-days)                                      |
| [es-toolkit](open-source.md#es-toolkit)                | Contracts on a fork, the project's own `tsconfig.json`    | 154 of 643 functions (24%)                  | 0                                                                                                                                                           |
| [PixiJS](open-source.md#pixijs)                        | Contracts on a fork, the project's own `tsconfig.json`    | 94 of 2,763 functions and methods (3%)      | 0                                                                                                                                                           |
| [Hono](open-source.md#hono)                            | Contracts on a fork, the project's own `tsconfig.json`    | 28 of 567 functions and methods (5%)        | 0                                                                                                                                                           |
| [Recharts](open-source.md#recharts)                    | Contracts on a fork, the project's own `tsconfig.json`    | 134 of 1,167 functions and methods (11%)    | 0                                                                                                                                                           |
| [HDRify](ci.md#hdrify)                                 | JSDoc in CI                                               | 26 of 580 functions                         | PIZ lost half the bytes of a UINT channel. Mixed rows could throw.                                                                                          |
| [zstdify](ci.md#zstdify)                               | JSDoc in CI                                               | 4 of 172 functions                          | A 64-byte limit allowed 256 bytes.                                                                                                                          |
| [ies-tools](ci.md#ies-tools)                           | JSDoc in CI                                               | 9 of 102 functions                          | A logarithmic chart could loop forever.                                                                                                                     |
| [node-prewarm](ci.md#node-prewarm)                     | JSDoc in CI                                               | 4 of 17 functions                           | The probe and the child could use different ports.                                                                                                          |
| [yargs-file-commands](ci.md#yargs-file-commands)       | JSDoc in CI                                               | 5 of 26 functions                           | Hidden commands ran and array exports lost handlers.                                                                                                        |
| [fastify-file-router](ci.md#fastify-file-router)       | JSDoc in CI                                               | 6 of 29 functions                           | Excluded routes could be registered. Mounts gained a second slash.                                                                                          |
| [jest-gpu](ci.md#jest-gpu)                             | JSDoc in CI                                               | 3 of 26 functions                           | An unmap failure leaked a staging buffer.                                                                                                                   |
| [tanstack-router-ga4](ci.md#tanstack-router-ga4)       | JSDoc in CI                                               | 3 of 10 functions                           | Page views could reach a previously configured stream.                                                                                                      |
| [RattleScript](ci.md#rattlescripts-own-coverage-check) | Self-check in CI                                          | 32 of 1,744 declarations                    | Moving an unverified function could raise coverage to 100%.                                                                                                 |
| [Checkout](checkout.md)                                | Five functions written for this site, with contracts      | 5 of 5 functions                            | 5 that we planted. A worked example, not someone else's code                                                                                                |

The Three.js results are called findings on their page, because the maintainers of Three.js may not consider each case a bug. The projects from date-fns through Recharts share [one page](open-source.md): together, 530 of their 5,500 functions verify.

The axios-eventsource and humanize-units studies count functions in the files selected by each check. Both projects merged the contracts and fixes. The [CI case studies](ci.md) use a project-wide count and include a [stream lock bug](ci.md#axios-eventsource) in axios-eventsource. The other library studies link to forks with their changes.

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

- [A fixed sample](inventories.md#a-fixed-sample). Twelve functions from d3-ease, simple-statistics and lodash-es, chosen before we looked at their implementations. Seven verified, four used unsupported constructs, and the study found no new bugs in these packages.
- [RattleScript itself](inventories.md#checking-its-own-helpers). The earlier v0.0.11 inventory counted 27 proofs among 1,148 declarations.
