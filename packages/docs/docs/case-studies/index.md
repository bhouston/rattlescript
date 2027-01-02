---
title: Case studies
---

# Case studies

We used VerifyScript to find **609 bugs in 73 of 82 projects**. Each study lists the bugs, the functions they affect and the limits of the contracts.

We count a mistake once, even if it affects several functions. We reproduce each bug through the original project’s public API. We list suspected bugs separately and exclude them from the totals.

## Open source case studies

We checked forks of 67 open-source projects. We found **569 bugs affecting 855 functions and methods** in 60 of them. Some bugs require unusual inputs or extreme values.

| Project                                       | Bugs | Functions affected | What we found                                                                                                                                           |
| --------------------------------------------- | ---: | -----------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Anime.js](animejs.md)                        |   12 |                 16 | Random numbers could leave their range, reversing did not turn many endless animations around, and a documented loop value ended an animation at once.  |
| [Archify](archify.md)                         |    3 |                  5 | The label of a connector with two points sits near the start instead of the middle, so a valid diagram is rejected.                                     |
| [Astryx](astryx.md)                           |   11 |                 16 | Text after a closed bracket disappears while Markdown streams in, and two headings can get the same id.                                                 |
| [Axios](axios.md)                             |    0 |                  0 | No bugs found.                                                                                                                                          |
| [Chart.js](chartjs.md)                        |   10 |                  8 | Hidden slices moved to other data, the hover mode `index` missed points on a reversed axis, and areas in horizontal charts filled to the wrong side.    |
| [chroma.js](chromajs.md)                      |    2 |                  6 | Mixing two ordinary colors in `hsv` or `hcg` could throw an error.                                                                                      |
| [Color.js](colorjs.md)                        |    3 |                  6 | Small numbers lost digits, sign copying mishandled zero and binary search overflowed at large offsets.                                                  |
| [cron-parser](cron-parser.md)                 |    4 |                  3 | Some hash seeds made a valid expression fail, and hashed weekdays fell on Sunday twice as often as on other days.                                       |
| [D3 Array](d3-array.md)                       |    1 |                  2 | The median index selected the wrong value when observations were missing.                                                                               |
| [D3 Ease](d3-ease.md)                         |    0 |                  0 | No bugs found.                                                                                                                                          |
| [date-fns](date-fns.md)                       |    6 |                 25 | A skipped day broke 23 functions, invalid ISO dates were accepted and duration formatting lost weeks.                                                   |
| [Day.js](dayjs.md)                            |    4 |                  3 | Negative durations lost their sign, nine locales marked noon as morning, and Swedish and Bengali dates had wrong endings.                               |
| [decimal.js](decimaljs.md)                    |    0 |                  0 | No bugs found.                                                                                                                                          |
| [DeepSeek Harness](deepseek-harness.md)       |    7 |                 10 | An edit removes the byte order mark of a file, and one file name that is not valid UTF-8 makes a whole search fail.                                     |
| [es-toolkit](es-toolkit.md)                   |    3 |                  6 | Averages of large numbers were infinite and a string index deleted the wrong property.                                                                  |
| [Excalidraw](excalidraw.md)                   |   12 |                 14 | The resize cursor disappears over some rotated elements, and a cell without digits puts `NaN` into a chart.                                             |
| [Express](express.md)                         |    0 |                  0 | No bugs found.                                                                                                                                          |
| [Fabric.js](fabricjs.md)                      |   41 |                 64 | An animation with a duration of 0 ended at `NaN`, a rotated canvas left out visible objects, and a filter for resizing showed only a part of the image. |
| [Fastify](fastify.md)                         |    0 |                  0 | No bugs found.                                                                                                                                          |
| [fflate](fflate.md)                           |    3 |                  9 | Some file names made a GZIP file unreadable, and dates from 2044 on came back 128 years too early.                                                      |
| [Floating UI](floating-ui.md)                 |   10 |                 10 | Typing in a list never reached a second item with the same label, and the up arrow in a grid could select a disabled item.                              |
| [Formal JavaScript](formaljs.md)              |    5 |                  3 | A Lean proof could rest on its own axiom, and the search could put the project that the reader named last.                                              |
| [Fuse.js](fuse.md)                            |    3 |                  4 | Highlighted ranges were shifted after characters such as `İ`, and an invalid weight turned off all weights.                                             |
| [glMatrix](gl-matrix.md)                      |    1 |                  4 | Interpolation missed its endpoint.                                                                                                                      |
| [gltf-progressive](gltf-progressive.md)       |   19 |                 15 | Textures lost their UV channel when a sharper version loaded, and a mesh could keep its most detailed version when it was far away.                     |
| [God's Eye View](gods-eye-view.md)            |    2 |                  2 | Two aircraft position messages that do not belong together can give a latitude of 145°.                                                                 |
| [Hono](hono.md)                               |    0 |                  0 | No bugs found.                                                                                                                                          |
| [HyperFrames](hyperframes.md)                 |   15 |                 17 | Some animations that fade in are read as never visible, and a bent volume curve gets louder than its own points.                                        |
| [Immer](immer.md)                             |    1 |                  1 | With the plugin for array methods, `slice` with a fraction returned empty elements.                                                                     |
| [jsdiff](jsdiff.md)                           |    5 |                  7 | Patch emails with Windows line endings did not parse, and a patch could add a stray carriage return to a file.                                          |
| [Koa](koa.md)                                 |    0 |                  0 | No bugs found.                                                                                                                                          |
| [Leaflet](leaflet.md)                         |    4 |                 10 | A duration of 0 still animated the map, and the center of a polygon on one line was off.                                                                |
| [lodash](lodash.md)                           |    1 |                  2 | `lastIndexOf` returned an out-of-bounds index.                                                                                                          |
| [Luxon](luxon.md)                             |   16 |                 25 | `DateTime.utc` changed the options of its caller, and relative times lost a hundredth.                                                                  |
| [Math.js](mathjs.md)                          |   26 |                 35 | `toString` dropped parentheses that change the value, `isPrime(2.5)` was true, and `combinations` and `coth` gave `NaN`.                                |
| [Matter.js](matterjs.md)                      |   11 |                 23 | Moving a composite left nested ones behind, and a time scale of 0 made positions `NaN`.                                                                 |
| [Moment.js](moment.md)                        |   11 |                 15 | Turkish showed the 40th day as `NaN`, and 24 locales rejected 24-hour times with a day period.                                                          |
| [Motion](motion.md)                           |   17 |                 12 | The easings `circIn` and `circOut` were swapped in animations that the browser runs.                                                                    |
| [node-semver](node-semver.md)                 |    1 |                 29 | Distinct large prerelease or build numbers compared equal.                                                                                              |
| [nodemon](nodemon.md)                         |    2 |                  2 | Quoted words swallowed CLI options and fractional milliseconds were read as seconds.                                                                    |
| [OpenClaw](openclaw.md)                       |   10 |                 12 | A cache hit rate of 57% is shown as 56.99%, and streamed answers lose words or keep text that the finished answer removes.                              |
| [OpenCode](opencode.md)                       |   18 |                 18 | An inline formula shows (a/b)² as a/b², and a patch changes the line endings of Windows files.                                                          |
| [OpenLayers](openlayers.md)                   |   11 |                 18 | The interior point of a polygon could lie outside it, simplifying a polygon with heights could give only NaN, and padding moved a rotated map.          |
| [OpenSpec](openspec.md)                       |    6 |                 11 | A change can remove a requirement, and `openspec archive` reports success but keeps it.                                                                 |
| [Orca](orca.md)                               |    4 |                  5 | An untracked folder that is a Git repository of its own gets no status in the File Explorer.                                                            |
| [pi](pi.md)                                   |   25 |                 30 | The edit tool refuses text that is unique in a file, and two panels of equal weight get 53 and 27 of 80 columns.                                        |
| [PixiJS](pixijs.md)                           |    5 |                  7 | A matrix multiplied by itself was wrong and query strings changed asset formats.                                                                        |
| [PlayCanvas](playcanvas.md)                   |   24 |                 40 | An animation could miss its exit time and loop forever, a 1D blend tree froze outside its points, and an exported texture could have no rows.           |
| [Pretext](pretext.md)                         |    1 |                  3 | Text with emoji measured too wide if the font size was written as `calc(24px / 2)` or `12PX`.                                                           |
| [qs](qs.md)                                   |    3 |                  1 | A large parameter limit and very large array indexes lost parameters.                                                                                   |
| [Ramda](ramda.md)                             |    2 |                 19 | Large moduli changed remainders and 18 functions threw on an object without `hasOwnProperty`.                                                           |
| [React](react.md)                             |    6 |                  5 | React did not warn about a caption or column outside a table although hydration then failed, and it did not retry an error in hidden content.           |
| [React Three Fiber](react-three-fiber.md)     |   11 |                 10 | Removing a prop of a light set it to 0, and the viewport size ignored the zoom of a perspective camera.                                                 |
| [Recharts](recharts.md)                       |    1 |                  1 | Interpolation missed its endpoint.                                                                                                                      |
| [Recordly](recordly.md)                       |    5 |                  5 | Chinese captions get spaces between the words, and a GIF that should play once plays twice.                                                             |
| [Simple Statistics](simple-statistics.md)     |    8 |                  9 | Repeated values broke class breaks and density estimates, and a permutation test missed ties.                                                           |
| [T3 Code](t3code.md)                          |    3 |                  9 | Two spellings of the same accented letter gave different folder and branch names.                                                                       |
| [Three.js](threejs.md)                        |   10 |                 85 | Sharing an object broke 50 methods, a scene could lose a subtree and large angles never finished.                                                       |
| [TLA-ts](tla-ts.md)                           |    2 |                  2 | Names that start with `WF_` or `SF_` give a syntax error in TLA+, and a model file with a dot in its name does not parse.                               |
| [TradingAgents](tradingagents.md)             |   15 |                 27 | A currency pair cannot be combined with a stock in dollars, and a citation such as `[e7-e7]` makes the program hang.                                    |
| [Turf](turf.md)                               |   21 |                 27 | Mean directions to the west and south were wrong, reducers skipped items, and weights had no effect.                                                    |
| [tween.js](tweenjs.md)                        |    2 |                  4 | Bézier interpolation returned `NaN` with 172 control values.                                                                                            |
| [Underscore](underscore.md)                   |    2 |                  2 | A range dropped its last value and a backward search returned an excluded index.                                                                        |
| [Understand-Anything](understand-anything.md) |   56 |                 48 | Two steps with the same name become one, and an answer of the language model is lost if one of its texts contains a code fence.                         |
| [uuid](uuid.md)                               |    1 |                  1 | The browser version of `v3` returned another UUID than the Node version for names of 256 MiB and more.                                                  |
| [validator.js](validatorjs.md)                |   35 |                 26 | `isCreditCard` accepted `5108`, and the rules for many countries rejected valid numbers or accepted invalid ones.                                       |
| [World Monitor](worldmonitor.md)              |   10 |                 21 | Bold and plain text change places in a brief, and “Bank holds rates” counts as a headline about Boeing.                                                 |

## Projects that use VerifyScript

These 15 projects check their contracts in CI. We found **40 bugs in 13 of them** while adding the contracts.

| Project                                       | Bugs | What we found                                                                            |
| --------------------------------------------- | ---: | ---------------------------------------------------------------------------------------- |
| [axios-eventsource](axios-eventsource.md)     |    8 | Event IDs were lost, reconnect delays were wrong and some credentials failed.            |
| [Behave-Graph](behave-graph.md)               |    2 | Invalid numbers bypassed the fallback and one graph value could become two.              |
| [clidoc](clidoc.md)                           |    0 | No bugs found.                                                                           |
| [fastify-file-router](fastify-file-router.md) |    2 | Excluded files could be served and a file name could change.                             |
| [HDRify](hdrify.md)                           |    2 | PIZ lost half the bytes in a UINT channel and files with mixed channels failed to load.  |
| [humanize-units](humanize-units.md)           |    3 | Conversions lost signs, used linear scales for areas and put two prefixes on kilograms.  |
| [ies-tools](ies-tools.md)                     |    1 | A logarithmic chart could loop forever.                                                  |
| [jest-gpu](jest-gpu.md)                       |    1 | Failed unmapping leaked a staging buffer.                                                |
| [node-prewarm](node-prewarm.md)               |    5 | The probe could use the wrong port, hang past its timeout or kill the application early. |
| [tanstack-router-ga4](tanstack-router-ga4.md) |    3 | Page views could reach a previous analytics stream.                                      |
| [Threeify](threeify.md)                       |    4 | Parsing lost exponents and ignored fallbacks. Large integers broke two math helpers.     |
| [VerifyScript](verifyscript.md)               |    1 | Moving one function raised coverage from 50% to 100%.                                    |
| [vitest-gpu](vitest-gpu.md)                   |    0 | No bugs found.                                                                           |
| [yargs-file-commands](yargs-file-commands.md) |    6 | Hidden files and test fixtures became commands, and array exports lost handlers.         |
| [zstdify](zstdify.md)                         |    2 | A 64-byte dictionary limit allowed 256 bytes and `NaN` options were accepted.            |

## Comparing check settings

Each trial starts with the same source files and contracts. We compare regular checking with modular checking, then try modular checking with each of two assumptions and with both together. The trials use the contracts available before the project-specific expansions. The study tables include the reviewed additions. An incomplete check supplies no proof count.

Modular checking can split independent modules into batches. A single batch keeps all files together. `assumeStableGlobals` rules out changes to globals and built-ins through parameters in unrelated modules. `assumeNoExternalAliasing` rules out mutation of checked instances through external aliases in unrelated modules. Either assumption makes every proof in that run conditional, including callers. See [CLI configuration](../config.md).

Of the 73 projects with complete five-way results in CI, 11 split into multiple batches. Modular checking recovered one proof on Axios. The regular check also proved it on a retry. Using both assumptions together gave the same proof count as modular checking alone and moved all 2,069 core proofs to the conditional level. The single-assumption runs varied by one solver timeout each on glMatrix and God’s Eye View.

The studies use `modular: true` for [Leaflet](leaflet.md), [Matter.js](matterjs.md) and [Axios](axios.md). Leaflet and Matter.js used less peak memory. Axios avoided a timeout in the first comparison. We leave both extra assumptions off. A library can accept two references to the same object even when its own code never creates an alias.

## Proof levels and contract strength

The two [proof levels](../verification.md#proof-levels) describe what a proof relies on. **Core** counts proofs without extra assumptions. **Under assumptions** includes isolated checks and proofs that depend on trusted contracts.

[Contract strength](../ai-agents.md#review-the-contract) describes what the contract says about the result. An exact contract allows one result for each input. We split exact contracts into **independent** and **repeated** according to whether they repeat the implementation. A **loose** contract allows several results for some input. **Undecided** includes unsupported and inconclusive reviews.

These tables use the batch review of the study inventories. The [glMatrix](gl-matrix.md) row also includes a focused review of its three vector scaling functions. Individual project reviews in the scope sections can cover different sets of functions, including helpers. Read the two breakdowns separately. Each counts the same functions with nontrivial postconditions once. **Missing** counts study proofs without a matching result in the review run. Add it to either breakdown to recover the study total. A missing proof can reflect a failed check or an incomplete run.

When a review does not finish, the table retains the previous measurement.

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
