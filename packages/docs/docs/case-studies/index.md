---
title: Case studies
---

# Case studies

The 35 studies below cover **2,201 verified functions and methods**, and each one describes the bugs found, the contracts and the remaining limits.

**Upstream CI** means the project checks contracts on pull requests. A **study branch** lives on our fork.

| Project                                       | Integration                                                                         | Verified functions and methods | Bugs found                                                                                               |
| --------------------------------------------- | ----------------------------------------------------------------------------------- | -----------------------------: | -------------------------------------------------------------------------------------------------------- |
| [Axios](axios.md)                             | [Study branch](https://github.com/bhouston/axios/tree/verifyscript-contracts)       |                      33 of 599 | No bugs found.                                                                                           |
| [axios-eventsource](axios-eventsource.md)     | [Upstream CI](https://github.com/bhouston/axios-eventsource)                        |                        7 of 30 | Reconnect delays, event IDs, abort listeners, stream locks and authentication were mishandled.           |
| [clidoc](clidoc.md)                           | [Upstream CI](https://github.com/bhouston/clidoc)                                   |                       11 of 49 | No bugs found.                                                                                           |
| [Color.js](colorjs.md)                        | [Study branch](https://github.com/bhouston/color.js/tree/verifyscript-contracts)    |                      20 of 388 | Rounding lost small values, sign copying mishandled zero, and binary search overflowed at large offsets. |
| [D3 Array](d3-array.md)                       | [Study branch](https://github.com/bhouston/d3-array/tree/verifyscript-contracts)    |                      23 of 151 | The median index selected the wrong value when observations were missing.                                |
| [D3 Ease](d3-ease.md)                         | [Study branch](https://github.com/bhouston/d3-ease/tree/verifyscript-contracts)     |                       25 of 50 | No bugs found.                                                                                           |
| [date-fns](date-fns.md)                       | [Study branch](https://github.com/bhouston/date-fns/tree/rattlescript-contracts)    |                     142 of 360 | A skipped day broke 14 functions and duration formatting lost weeks.                                     |
| [Day.js](dayjs.md)                            | [Study branch](https://github.com/bhouston/dayjs/tree/verifyscript-contracts)       |                      51 of 523 | Negative durations lost their sign and eight Arabic locales marked noon as morning.                      |
| [es-toolkit](es-toolkit.md)                   | [Study branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts)  |                     169 of 643 | An index check accepted a string index for an empty array.                                               |
| [Express](express.md)                         | [Study branch](https://github.com/bhouston/express/tree/verifyscript-contracts)     |                      15 of 124 | No bugs found.                                                                                           |
| [Fastify](fastify.md)                         | [Study branch](https://github.com/bhouston/fastify/tree/verifyscript-contracts)     |                      18 of 533 | A fractional reply status differed from the HTTP status sent.                                            |
| [fastify-file-router](fastify-file-router.md) | [Upstream CI](https://github.com/bhouston/fastify-file-router)                      |                        9 of 30 | The router mishandled exclusions, mount paths and HTTP method names.                                     |
| [glMatrix](gl-matrix.md)                      | [Study branch](https://github.com/bhouston/gl-matrix/tree/verifyscript-contracts)   |                      38 of 306 | Overlapping buffers corrupted eight matrix operations and interpolation missed its endpoint.             |
| [HDRify](hdrify.md)                           | [Upstream CI](https://github.com/bhouston/hdrify)                                   |                      46 of 580 | PIZ lost half the bytes in a UINT channel.                                                               |
| [Hono](hono.md)                               | [Study branch](https://github.com/bhouston/hono/tree/rattlescript-contracts)        |                      37 of 567 | No bugs found.                                                                                           |
| [humanize-units](humanize-units.md)           | [Upstream CI](https://github.com/bhouston/humanize-units)                           |                         2 of 5 | Conversions lost signs, used linear scales for areas and put two prefixes on kilograms.                  |
| [ies-tools](ies-tools.md)                     | [Upstream CI](https://github.com/bhouston/ies-tools)                                |                      21 of 102 | A logarithmic chart could loop forever.                                                                  |
| [Immer](immer.md)                             | [Study branch](https://github.com/bhouston/immer/tree/verifyscript-contracts)       |                      13 of 197 | The index helper accepted 4,294,967,295. No public impact was established.                               |
| [jest-gpu](jest-gpu.md)                       | [Upstream CI](https://github.com/bhouston/jest-gpu)                                 |                        5 of 26 | Failed unmapping leaked a staging buffer.                                                                |
| [Koa](koa.md)                                 | [Study branch](https://github.com/bhouston/koa/tree/verifyscript-contracts)         |                      13 of 174 | No bugs found.                                                                                           |
| [lodash](lodash.md)                           | [Study branch](https://github.com/bhouston/lodash/tree/rattlescript-contracts)      |                     108 of 478 | `lastIndexOf` returned an out-of-bounds index.                                                           |
| [node-prewarm](node-prewarm.md)               | [Upstream CI](https://github.com/bhouston/node-prewarm)                             |                        7 of 18 | The probe could use the wrong port or hang past the listen timeout.                                      |
| [node-semver](node-semver.md)                 | [Study branch](https://github.com/bhouston/node-semver/tree/verifyscript-contracts) |                      18 of 141 | Distinct large numeric prerelease identifiers compared equal.                                            |
| [nodemon](nodemon.md)                         | [Study branch](https://github.com/bhouston/nodemon/tree/verifyscript-contracts)     |                      14 of 200 | Quoted words swallowed CLI options and identical ignore rules sorted before themselves.                  |
| [PixiJS](pixijs.md)                           | [Study branch](https://github.com/bhouston/pixijs/tree/rattlescript-contracts)      |                   105 of 2,763 | Empty rectangles passed containment checks and query strings changed asset formats.                      |
| [Ramda](ramda.md)                             | [Study branch](https://github.com/bhouston/ramda/tree/verifyscript-contracts)       |                      54 of 606 | Large moduli changed remainders and reduction failed on a null-prototype iterable.                       |
| [Recharts](recharts.md)                       | [Study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts)    |                   173 of 1,167 | Interpolation missed its endpoint and zoom windows could be too narrow.                                  |
| [tanstack-router-ga4](tanstack-router-ga4.md) | [Upstream CI](https://github.com/bhouston/tanstack-router-ga4)                      |                        4 of 11 | Page views could reach a previous analytics stream.                                                      |
| [Three.js](threejs.md)                        | [Study branch](https://github.com/bhouston/three.js/tree/proofscript-math)          |                   908 of 3,909 | Aliasing broke 41 methods and large angles stalled ellipse sampling.                                     |
| [tween.js](tweenjs.md)                        | [Study branch](https://github.com/bhouston/tween.js/tree/verifyscript-contracts)    |                      42 of 191 | Bézier interpolation returned NaN at the first point with 172 control values.                            |
| [Underscore](underscore.md)                   | [Study branch](https://github.com/bhouston/underscore/tree/verifyscript-contracts)  |                       6 of 193 | A range dropped its last value and a backward search returned an excluded index.                         |
| [VerifyScript](verifyscript.md)               | [Upstream CI](https://github.com/bhouston/verifyscript)                             |                    43 of 1,891 | Moving one function raised coverage from 50% to 100%.                                                    |
| [vitest-gpu](vitest-gpu.md)                   | [Upstream CI](https://github.com/bhouston/vitest-gpu)                               |                        5 of 25 | No bugs found.                                                                                           |
| [yargs-file-commands](yargs-file-commands.md) | [Upstream CI](https://github.com/bhouston/yargs-file-commands)                      |                        5 of 25 | Hidden commands and test fixtures were discovered, and array exports lost handlers.                      |
| [zstdify](zstdify.md)                         | [Upstream CI](https://github.com/bhouston/zstdify)                                  |                      11 of 172 | A 64-byte dictionary limit allowed 256 bytes.                                                            |

## How much the contracts rule out

A proof says that a function meets its contract. It does not say whether the contract would catch a wrong result. [`vsc check --review`](../ai-agents.md#review-the-contract) measures that for 33 of the projects: **1,275 verified: 467 exact (172 repeat the body), 544 loose, 25 inconclusive, 239 unsupported**.

- An **exact** contract allows only one result for each permitted input. It can still state the wrong rule, and one that repeats the body also repeats its mistakes.
- A **loose** contract allows two results for some input. That can be deliberate.
- For the others, the solver gave up or the review does not cover the function, for example because it returns an object or can throw.

| Project             | Verified | Exact | Of these, repeat the body | Loose | Inconclusive | Unsupported |
| ------------------- | -------: | ----: | ------------------------: | ----: | -----------: | ----------: |
| Axios               |       33 |    13 |                         2 |    18 |            1 |           1 |
| axios-eventsource   |        7 |     3 |                         0 |     1 |            0 |           3 |
| clidoc              |       11 |     0 |                         0 |    11 |            0 |           0 |
| Color.js            |       20 |     5 |                         1 |    14 |            0 |           1 |
| D3 Array            |       23 |    11 |                         3 |     8 |            0 |           4 |
| D3 Ease             |       25 |     1 |                         1 |    24 |            0 |           0 |
| date-fns            |      154 |    14 |                         1 |   125 |           14 |           1 |
| Day.js              |       51 |    25 |                         7 |    24 |            0 |           2 |
| es-toolkit          |      182 |    67 |                        40 |    81 |            0 |          34 |
| Express             |       15 |    10 |                         2 |     5 |            0 |           0 |
| Fastify             |       18 |    12 |                         0 |     6 |            0 |           0 |
| fastify-file-router |        9 |     4 |                         1 |     2 |            0 |           3 |
| glMatrix            |       38 |    11 |                         8 |    27 |            0 |           0 |
| HDRify              |       46 |    16 |                         4 |    24 |            0 |           6 |
| Hono                |       37 |    11 |                         3 |    21 |            2 |           3 |
| humanize-units      |        2 |     1 |                         0 |     0 |            0 |           1 |
| ies-tools           |       21 |     8 |                         1 |     7 |            0 |           6 |
| Immer               |       13 |     7 |                         4 |     2 |            0 |           4 |
| jest-gpu            |        5 |     1 |                         0 |     0 |            1 |           3 |
| Koa                 |       13 |     9 |                         4 |     4 |            0 |           0 |
| lodash              |      108 |    42 |                        12 |    44 |            2 |          20 |
| node-prewarm        |        7 |     4 |                         0 |     2 |            1 |           0 |
| node-semver         |       18 |    15 |                         4 |     3 |            0 |           0 |
| nodemon             |       14 |    12 |                         0 |     2 |            0 |           0 |
| PixiJS              |      105 |    12 |                         3 |    11 |            1 |          81 |
| Ramda               |       54 |    39 |                        10 |    11 |            1 |           3 |
| Recharts            |      173 |    95 |                        53 |    27 |            1 |          50 |
| tanstack-router-ga4 |        4 |     2 |                         0 |     0 |            0 |           2 |
| tween.js            |       42 |     4 |                         4 |    35 |            0 |           3 |
| Underscore          |        6 |     5 |                         3 |     1 |            0 |           0 |
| vitest-gpu          |        5 |     1 |                         0 |     0 |            1 |           3 |
| yargs-file-commands |        5 |     3 |                         1 |     0 |            0 |           2 |
| zstdify             |       11 |     4 |                         0 |     4 |            0 |           3 |

The [study run](https://github.com/bhouston/verifyscript/actions/runs/52618529649) has the status of each function, with an example for each loose contract, in `strength.json`. The totals for date-fns and es-toolkit include helpers outside their inventories, so they are higher than in the table above.

## Which changes could extend coverage?

A function can fail several checks. Counting the first diagnostic overstates the benefit of fixing it. For example, accepting `ArrayLike<T>` as a dense array in an exploratory copy of es-toolkit removed the first obstacle for 30 functions. None verified and 22 next needed nullable arrays. A real array-like object can have holes and a fractional length.

The [blocker survey](https://github.com/bhouston/verifyscript/issues/813) measured groups of changes together. The table orders candidates by the upper bound in those probes. Each row counts functions with no other known obstacle. The projects used different inventories, and the bounds do not contribute to the proof totals above.

| Project                     | Changes to investigate together                                                                                              |   Upper bound |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------: |
| [PixiJS](pixijs.md)         | Resolve class dependencies, strict type errors, receiver identities and allocations before base classes and optional members |   910 methods |
| [Recharts](recharts.md)     | Read optional, nested and union records, return records and follow array expressions                                         | 165 functions |
| [Hono](hono.md)             | Model platform objects, application records and the classes that use both                                                    |  31 functions |
| [es-toolkit](es-toolkit.md) | Combine typed callbacks with map and set operations and array expressions in the collection helpers                          |  18 functions |

Start with a small group of callers and their dependencies. In PixiJS the bound was just 59 before resolving base classes, then 531 with them. The [study artifacts](https://github.com/bhouston/verifyscript/actions/runs/52666500754) show how to check a change against actual contracts. Compare the names in `baseline.json` and `expanded.json`. PixiJS retains all 103 baseline names among 105 expanded proofs. The separate warning for the replacement of `Rectangle.containsRect` remains.

## Reproduce the results

The [study runner](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) pins the source revisions and commands for 33 projects. The [Study coverage run](https://github.com/bhouston/verifyscript/actions/runs/52608270666) provides a JSON artifact for each project.

- For the 15 forks on `verifyscript-contracts`, `fork.json` records the checks on the branch. The runner counts function bodies in the listed production paths, including arrows, callbacks and methods. Some forks extract helpers from larger functions. Their reports explain what changed.
- For the other 18 projects, compare `baseline.json` and `expanded.json` to see the effect of the additional contracts.
- The [Three.js study](threejs.md#run-it-yourself) checks its full inventory separately. [VerifyScript](verifyscript.md#run-it-yourself) checks its own core and CLI helpers with `pnpm check:core`.

Each explicitly contracted function counts once. We exclude unannotated helpers that the CLI verifies while checking a caller. Each proof covers the stated properties for inputs that meet its preconditions. Reports distinguish bugs observed in runtime examples from failures of a proof.

Across date-fns, es-toolkit, Hono, PixiJS and Recharts, we verified 626 of 5,500 functions.
