---
title: How much the contracts rule out
---

# How much the contracts rule out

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

The [study run](https://github.com/bhouston/verifyscript/actions/runs/52618529649) has the status of each function, with an example for each loose contract, in `strength.json`. The totals for date-fns and es-toolkit include helpers outside their inventories, so they are higher than on the pages of these projects.
