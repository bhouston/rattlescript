---
title: Case studies
---

# Case studies

We used VerifyScript to find **609 bugs in 73 of 82 projects**. Each study lists the bugs, the functions they affect and the limits of the contracts.

We count a mistake once, even if it affects several functions. We reproduce each bug through the original project’s public API. We list suspected bugs separately and exclude them from the totals.

## Open source case studies

The study forks keep the original bugs. The verification command checks the annotated code, so it can exit with errors and show counterexamples alongside successful proofs. Some bugs came to light while we were writing the contracts and have no corresponding failing clause. Several failures can also point to one mistake. Use the public examples on each page to reproduce the findings.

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
