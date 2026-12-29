---
title: Case studies
---

# Case studies

The 20 studies below cover **1,764 verified functions and methods**, up from [1,712 in the previous table](https://github.com/bhouston/verifyscript/blob/9d27becb3ff257f4353772da68c83d1d7a12b98e/packages/docs/docs/case-studies/index.md). Seventeen projects gained coverage, and three kept their previous counts. Each study describes the contracts, the bugs we reproduced and the remaining limits.

**Upstream CI** means the project checks contracts on pull requests. A **study branch** lives on our fork. Follow a project link for the contracts, examples and coverage limits.

| Project                                       | Integration                                                                        | Verified functions and methods | Bugs found                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------- | -----------------------------: | ---------------------------------------------------------------------------------------------- |
| [axios-eventsource](axios-eventsource.md)     | [Upstream CI](https://github.com/bhouston/axios-eventsource)                       |                        7 of 30 | Reconnect delays, event IDs, abort listeners, stream locks and authentication were mishandled. |
| [clidoc](clidoc.md)                           | [Upstream CI](https://github.com/bhouston/clidoc)                                  |                       11 of 49 | No bugs found.                                                                                 |
| [date-fns](date-fns.md)                       | [Study branch](https://github.com/bhouston/date-fns/tree/rattlescript-contracts)   |                     139 of 360 | A skipped day broke 14 functions and duration formatting lost weeks.                           |
| [es-toolkit](es-toolkit.md)                   | [Study branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts) |                     164 of 643 | An index check accepted a string index for an empty array.                                     |
| [fastify-file-router](fastify-file-router.md) | [Upstream CI](https://github.com/bhouston/fastify-file-router)                     |                        8 of 30 | The router mishandled exclusions, mount paths and HTTP method names.                           |
| [HDRify](hdrify.md)                           | [Upstream CI](https://github.com/bhouston/hdrify)                                  |                      33 of 580 | PIZ lost half the bytes in a UINT channel.                                                     |
| [Hono](hono.md)                               | [Study branch](https://github.com/bhouston/hono/tree/rattlescript-contracts)       |                      34 of 567 | No bugs found.                                                                                 |
| [humanize-units](humanize-units.md)           | [Upstream CI](https://github.com/bhouston/humanize-units)                          |                         2 of 5 | Conversions lost signs, used linear scales for areas and put two prefixes on kilograms.        |
| [ies-tools](ies-tools.md)                     | [Upstream CI](https://github.com/bhouston/ies-tools)                               |                      15 of 102 | A logarithmic chart could loop forever.                                                        |
| [jest-gpu](jest-gpu.md)                       | [Upstream CI](https://github.com/bhouston/jest-gpu)                                |                        5 of 26 | Failed unmapping leaked a staging buffer.                                                      |
| [lodash](lodash.md)                           | [Study branch](https://github.com/bhouston/lodash/tree/rattlescript-contracts)     |                     108 of 478 | `lastIndexOf` returned an out-of-bounds index.                                                 |
| [node-prewarm](node-prewarm.md)               | [Upstream CI](https://github.com/bhouston/node-prewarm)                            |                        7 of 18 | The probe could use the wrong port or hang past the listen timeout.                            |
| [PixiJS](pixijs.md)                           | [Study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts)     |                   103 of 2,763 | Empty rectangles passed containment checks and query strings changed asset formats.            |
| [Recharts](recharts.md)                       | [Study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts)   |                   172 of 1,167 | Interpolation missed its endpoint and zoom windows could be too narrow.                        |
| [tanstack-router-ga4](tanstack-router-ga4.md) | [Upstream CI](https://github.com/bhouston/tanstack-router-ga4)                     |                        4 of 11 | Page views could reach a previous analytics stream.                                            |
| [Three.js](threejs.md)                        | [Study branch](https://github.com/bhouston/three.js/tree/proofscript-math)         |                   898 of 3,909 | Aliasing broke 41 methods and large angles stalled ellipse sampling.                           |
| [VerifyScript](verifyscript.md)               | [Upstream CI](https://github.com/bhouston/verifyscript)                            |                    35 of 1,872 | Moving one function raised coverage from 50% to 100%.                                          |
| [vitest-gpu](vitest-gpu.md)                   | [Upstream CI](https://github.com/bhouston/vitest-gpu)                              |                        5 of 25 | No bugs found.                                                                                 |
| [yargs-file-commands](yargs-file-commands.md) | [Upstream CI](https://github.com/bhouston/yargs-file-commands)                     |                        5 of 25 | Hidden commands and test fixtures were discovered, and array exports lost handlers.            |
| [zstdify](zstdify.md)                         | [Upstream CI](https://github.com/bhouston/zstdify)                                 |                       9 of 172 | A 64-byte dictionary limit allowed 256 bytes.                                                  |

Each function counts once, even if it has several contracts. The figures cover each study as a whole. Current CI counts can differ. A proof covers the stated properties for inputs that meet the preconditions.

Across date-fns, es-toolkit, Hono, PixiJS and Recharts, we verified 612 of 5,500 functions, up from 588 in the earlier study. The earlier study counted 436 that needed only comments or numeric types.
