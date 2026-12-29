---
title: Case studies
---

# Case studies

We found these bugs while adding contracts and verifying projects with VerifyScript. Regression tests confirmed the bugs.

**Upstream CI** means the project checks contracts on pull requests. A **study branch** lives on our fork. Follow a project link for the contracts, examples and coverage limits.

| Project                                       | Integration                                                                        | Verified functions and methods | Bugs found                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------- | -----------------------------: | ---------------------------------------------------------------------------------------------- |
| [axios-eventsource](axios-eventsource.md)     | [Upstream CI](https://github.com/bhouston/axios-eventsource)                       |                        6 of 30 | Reconnect delays, event IDs, abort listeners, stream locks and authentication were mishandled. |
| [clidoc](clidoc.md)                           | [Upstream CI](https://github.com/bhouston/clidoc)                                  |                       10 of 49 | No bugs found.                                                                                 |
| [date-fns](date-fns.md)                       | [Study branch](https://github.com/bhouston/date-fns/tree/rattlescript-contracts)   |                     133 of 360 | A skipped calendar day broke ten functions.                                                    |
| [es-toolkit](es-toolkit.md)                   | [Study branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts) |                     161 of 643 | No bugs found.                                                                                 |
| [fastify-file-router](fastify-file-router.md) | [Upstream CI](https://github.com/bhouston/fastify-file-router)                     |                        8 of 30 | Excluded routes could be registered and mounts gained a second slash.                          |
| [HDRify](hdrify.md)                           | [Upstream CI](https://github.com/bhouston/hdrify)                                  |                      32 of 580 | PIZ lost half the bytes in a UINT channel.                                                     |
| [Hono](hono.md)                               | [Study branch](https://github.com/bhouston/hono/tree/rattlescript-contracts)       |                      32 of 567 | No bugs found.                                                                                 |
| [humanize-units](humanize-units.md)           | [Upstream CI](https://github.com/bhouston/humanize-units)                          |                         1 of 3 | Invalid scales reversed signs and area and volume conversions used length scales.              |
| [ies-tools](ies-tools.md)                     | [Upstream CI](https://github.com/bhouston/ies-tools)                               |                      14 of 102 | A logarithmic chart could loop forever.                                                        |
| [jest-gpu](jest-gpu.md)                       | [Upstream CI](https://github.com/bhouston/jest-gpu)                                |                        3 of 26 | Failed unmapping leaked a staging buffer.                                                      |
| [lodash](lodash.md)                           | [Study branch](https://github.com/bhouston/lodash/tree/rattlescript-contracts)     |                     107 of 478 | `lastIndexOf` returned an out-of-bounds index.                                                 |
| [node-prewarm](node-prewarm.md)               | [Upstream CI](https://github.com/bhouston/node-prewarm)                            |                        6 of 17 | The probe and child could use different ports.                                                 |
| [PixiJS](pixijs.md)                           | [Study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts)     |                    99 of 2,763 | A zero-width rectangle could contain another rectangle.                                        |
| [Recharts](recharts.md)                       | [Study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts)   |                   163 of 1,167 | No bugs found.                                                                                 |
| [tanstack-router-ga4](tanstack-router-ga4.md) | [Upstream CI](https://github.com/bhouston/tanstack-router-ga4)                     |                        4 of 11 | Page views could reach a previous analytics stream.                                            |
| [Three.js](threejs.md)                        | [Study branch](https://github.com/bhouston/three.js/tree/proofscript-math)         |                   885 of 3,909 | Reusing inputs as outputs changed results in 41 methods.                                       |
| [VerifyScript](verifyscript.md)               | [Upstream CI](https://github.com/bhouston/verifyscript)                            |                    33 of 1,799 | Moving one function raised coverage from 50% to 100%.                                          |
| [vitest-gpu](vitest-gpu.md)                   | [Upstream CI](https://github.com/bhouston/vitest-gpu)                              |                        3 of 25 | No bugs found.                                                                                 |
| [yargs-file-commands](yargs-file-commands.md) | [Upstream CI](https://github.com/bhouston/yargs-file-commands)                     |                        5 of 25 | Hidden commands ran and array exports lost handlers.                                           |
| [zstdify](zstdify.md)                         | [Upstream CI](https://github.com/bhouston/zstdify)                                 |                       7 of 172 | A 64-byte dictionary limit allowed 256 bytes.                                                  |

Each function counts once, even if it has several contracts. The figures include the additional study contracts described on individual pages. A proof covers the stated properties for inputs that meet the preconditions.

Across date-fns, es-toolkit, Hono, PixiJS and Recharts, we verified 588 of 5,500 functions. For 436, only comments or numeric types changed.
