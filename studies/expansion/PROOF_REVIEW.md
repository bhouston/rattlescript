# Study review evidence

## Comparing check settings

Each trial starts with the same source files and contracts. We compare regular checking with modular checking, then try modular checking with each of two assumptions and with both together. The trials use the contracts available before the project-specific expansions. The study tables include the reviewed additions. An incomplete check supplies no proof count.

Modular checking can split independent modules into batches. A single batch keeps all files together. `assumeStableGlobals` rules out changes to globals and built-ins through parameters in unrelated modules. `assumeNoExternalAliasing` rules out mutation of checked instances through external aliases in unrelated modules. Either assumption makes every proof in that run conditional, including callers. See [CLI configuration](../../packages/docs/docs/case-studies/../config.md).

Of the 73 projects with complete five-way results in CI, 11 split into multiple batches. Modular checking recovered one proof on Axios. The regular check also proved it on a retry. Using both assumptions together gave the same proof count as modular checking alone and moved all 2,069 core proofs to the conditional level. The single-assumption runs varied by one solver timeout each on glMatrix and God’s Eye View.

The studies use `modular: true` for [Leaflet](../../packages/docs/docs/case-studies/leaflet.md), [Matter.js](../../packages/docs/docs/case-studies/matterjs.md) and [Axios](../../packages/docs/docs/case-studies/axios.md). Leaflet and Matter.js used less peak memory. Axios avoided a timeout in the first comparison. We leave both extra assumptions off. A library can accept two references to the same object even when its own code never creates an alias.

## Proof levels and contract strength

The two [proof levels](../../packages/docs/docs/case-studies/../verification.md#proof-levels) describe what a proof relies on. **Core** counts proofs without extra assumptions. **Under assumptions** includes isolated checks and proofs that depend on trusted contracts.

[Contract strength](../../packages/docs/docs/case-studies/../ai-agents.md#review-the-contract) describes what the contract says about the result. An exact contract allows one result for each input. We split exact contracts into **independent** and **repeated** according to whether they repeat the implementation. A **loose** contract allows several results for some input. **Undecided** includes unsupported and inconclusive reviews.

These tables use the batch review of the study inventories. The [glMatrix](../../packages/docs/docs/case-studies/gl-matrix.md) row also includes a focused review of its three vector scaling functions. Individual project reviews in the scope sections can cover different sets of functions, including helpers. Read the two breakdowns separately. Each counts the same functions with nontrivial postconditions once. **Missing** counts study proofs without a matching result in the review run. Add it to either breakdown to recover the study total. A missing proof can reflect a failed check or an incomplete run.

These historical reviews predate the restoration of the original bugs. They record the evidence from that experiment. Consult each study page for the outcome of the published verification command. The Three.js retry list contained 903 entries. Its breakdown covers that list alone. The reader command discovers 920 annotated declarations in the source.

| Project             | Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ------------------- | ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
| Anime.js            |    0 |                82 |                10 |              7 |    56 |         9 |       9 |
| Archify             |    0 |               128 |                24 |             10 |    87 |         7 |       0 |
| Astryx              |   60 |                59 |                14 |              3 |    94 |         8 |      69 |
| Axios               |    0 |                43 |                12 |              3 |    28 |         0 |       0 |
| Chart.js            |   72 |               110 |                25 |             12 |   145 |         0 |       5 |
| chroma.js           |    0 |                62 |                 4 |              1 |    43 |        14 |       0 |
| Color.js            |    0 |                28 |                 4 |              1 |    20 |         3 |       0 |
| cron-parser         |   21 |                31 |                19 |              1 |    20 |        12 |       0 |
| D3 Array            |    0 |                27 |                 9 |              4 |     8 |         6 |       0 |
| D3 Ease             |   17 |                 9 |                 0 |              1 |    25 |         0 |       0 |
| date-fns            |    9 |               153 |                14 |              3 |   143 |         2 |       0 |
| Day.js              |    0 |                97 |                53 |              7 |    36 |         1 |       0 |
| decimal.js          |    0 |                41 |                10 |              0 |    23 |         8 |       0 |
| DeepSeek Harness    |   65 |                23 |                22 |              4 |    45 |        17 |       9 |
| es-toolkit          |  143 |                49 |                33 |             38 |   101 |        20 |       0 |
| Excalidraw          |  101 |                61 |                23 |             60 |    76 |         3 |      97 |
| Express             |    0 |                15 |                 8 |              2 |     5 |         0 |       0 |
| Fabric.js           |   60 |               124 |                23 |              9 |   131 |        21 |       0 |
| Fastify             |    0 |                20 |                13 |              1 |     6 |         0 |       0 |
| fflate              |   35 |                10 |                17 |              1 |    25 |         2 |       2 |
| Floating UI         |   32 |                21 |                14 |              3 |    32 |         4 |      18 |
| Formal JavaScript   |   12 |                10 |                 3 |              1 |    17 |         1 |       0 |
| Fuse.js             |   32 |                16 |                15 |              5 |    20 |         8 |       1 |
| glMatrix            |    0 |               240 |                 3 |              8 |    45 |       184 |       0 |
| gltf-progressive    |   25 |                 9 |                 5 |              0 |    28 |         1 |       2 |
| God's Eye View      |    0 |               138 |                10 |              2 |   121 |         5 |       0 |
| Hono                |   42 |                 3 |                 9 |              3 |    30 |         3 |       0 |
| HyperFrames         |  253 |               164 |                22 |             26 |   341 |        28 |      63 |
| Immer               |    0 |                13 |                 3 |              4 |     2 |         4 |       0 |
| jsdiff              |   35 |                19 |                21 |              1 |    24 |         8 |       0 |
| Koa                 |   12 |                 1 |                 5 |              4 |     4 |         0 |       0 |
| Leaflet             |    0 |                67 |                17 |              1 |    46 |         3 |       0 |
| lodash              |   41 |                73 |                31 |             12 |    49 |        22 |       0 |
| Luxon               |    0 |                67 |                15 |              3 |    24 |        25 |       7 |
| Math.js             |    0 |               160 |                21 |             11 |   109 |        19 |       0 |
| Matter.js           |    0 |                76 |                20 |              2 |    28 |        26 |       0 |
| Moment.js           |    0 |               393 |               139 |             14 |   236 |         4 |       0 |
| Motion              |   34 |                26 |                 2 |              6 |    50 |         2 |      55 |
| node-semver         |    0 |                19 |                11 |              4 |     3 |         1 |       0 |
| nodemon             |    0 |                15 |                12 |              0 |     3 |         0 |       0 |
| OpenClaw            |  115 |                63 |                34 |             17 |   119 |         8 |      72 |
| OpenCode            |  102 |                45 |                54 |              2 |    79 |        12 |      70 |
| OpenLayers          |    0 |               346 |                 6 |              8 |    63 |       269 |      60 |
| OpenSpec            |   87 |                36 |                15 |              0 |    69 |        39 |      18 |
| Orca                |  116 |                65 |                26 |             12 |   128 |        15 |      28 |
| pi                  |  100 |                56 |                13 |              5 |   109 |        29 |      35 |
| PixiJS              |   22 |                 8 |                 9 |              3 |    14 |         4 |      76 |
| PlayCanvas          |    0 |               383 |                 9 |              4 |    64 |       306 |      54 |
| Pretext             |   31 |                37 |                17 |              3 |    44 |         4 |       0 |
| qs                  |    0 |                29 |                16 |              1 |    12 |         0 |       1 |
| Ramda               |    0 |                72 |                33 |             15 |    17 |         7 |       0 |
| React               |    0 |               305 |                39 |             76 |   145 |        45 |       0 |
| React Three Fiber   |    0 |                 0 |                 0 |              0 |     0 |         0 |      32 |
| Recharts            |   77 |                30 |                34 |             35 |    33 |         5 |      95 |
| Recordly            |   66 |               120 |                25 |              6 |   144 |        11 |      19 |
| Simple Statistics   |    0 |                75 |                 6 |              0 |    63 |         6 |       0 |
| T3 Code             |  182 |                83 |                32 |             12 |   201 |        20 |       0 |
| Three.js            |    0 |               688 |                23 |             18 |     5 |       642 |     215 |
| TLA-ts              |  132 |               198 |                96 |              4 |   215 |        15 |       0 |
| TradingAgents       |   43 |                49 |                 4 |              3 |    73 |        12 |      44 |
| Turf                |   36 |                20 |                15 |             18 |    15 |         8 |      10 |
| tween.js            |   23 |                22 |                 0 |              4 |    38 |         3 |       0 |
| Underscore          |    0 |                 7 |                 3 |              3 |     1 |         0 |       0 |
| Understand-Anything |   85 |                29 |                22 |              3 |    60 |        29 |       0 |
| uuid                |   21 |                10 |                16 |              0 |     8 |         7 |       0 |
| validator.js        |  207 |                64 |               102 |             15 |   147 |         7 |       9 |
| World Monitor       |  171 |               122 |                24 |              7 |   241 |        21 |      21 |
| axios-eventsource   |    3 |                 4 |                 4 |              0 |     3 |         0 |       0 |
| Behave-Graph        |    1 |                 5 |                 2 |              0 |     4 |         0 |       0 |
| clidoc              |   13 |                 2 |                 0 |              1 |    14 |         0 |       0 |
| fastify-file-router |    7 |                 2 |                 3 |              1 |     2 |         3 |       0 |
| HDRify              |   27 |                21 |                15 |              3 |    27 |         3 |       0 |
| humanize-units      |    0 |                 2 |                 2 |              0 |     0 |         0 |       0 |
| ies-tools           |   14 |                24 |                 8 |              5 |    19 |         6 |       0 |
| jest-gpu            |    2 |                 4 |                 2 |              0 |     0 |         4 |       0 |
| node-prewarm        |    2 |                 6 |                 5 |              0 |     3 |         0 |       0 |
| tanstack-router-ga4 |    4 |                 1 |                 3 |              0 |     1 |         1 |       0 |
| Threeify            |    2 |                 8 |                 3 |              0 |     7 |         0 |       0 |
| VerifyScript        |   19 |                24 |                27 |              1 |     8 |         7 |       0 |
| vitest-gpu          |    2 |                 4 |                 2 |              0 |     0 |         4 |       0 |
| yargs-file-commands |    5 |                 0 |                 2 |              1 |     0 |         2 |       0 |
| zstdify             |    8 |                 7 |                 8 |              0 |     6 |         1 |       0 |
