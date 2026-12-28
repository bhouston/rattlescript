---
title: Bugs found while adding contracts to CI
---

# Bugs found while adding contracts to CI

A compression library promised a dictionary of at most 64 bytes and returned 256. A chart could loop forever on the smallest positive JavaScript number. A router registered a route that the application had excluded.

The nine cases below came from projects where adding contracts led us to a bug. We selected them for that reason, so the study cannot estimate how often verification finds bugs. The work included reading the callers, trying boundary values and running tests. Each example separates the part that RattleScript verifies from the behavior checked by a regression test.

## How they were integrated

We added JSDoc contracts to production functions and a `pnpm verify` command to each repository. A GitHub Action runs the check on pull requests. The default branch also publishes a verified coverage badge.

We checked the same eleven revisions with [RattleScript 0.0.18](https://github.com/bhouston/rattlescript/releases/tag/v0.0.18). The checker verified **89 of 1,067 functions** with no diagnostics, matching 0.0.17. Adding nine contracts in local copies raised the count to **98 of 1,067**. The first column links to the measured revisions. The second count includes the extra contracts shown below. The last two projects let us compare coverage where the work found no runtime bug.

| Project revision                                                                                                                | Project directory                         |                                                         In the repository | With extra contracts |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------: | -------------------: |
| [HDRify `3e6a9e06`](https://github.com/bhouston/hdrify/tree/3e6a9e0636c817dff667b5763d15f854a4ddb8b7)                           | `packages/hdrify`                         |            [28 of 580](https://github.com/bhouston/hdrify/pull/297/files) |            32 of 580 |
| [zstdify `8bf6142a`](https://github.com/bhouston/zstdify/tree/8bf6142aa0b25bcff0a458f2210420a0cc698dbe)                         | `packages/zstdify`                        |             [6 of 172](https://github.com/bhouston/zstdify/pull/16/files) |             7 of 172 |
| [ies-tools `33b84555`](https://github.com/bhouston/ies-tools/tree/33b84555e4a6935a7c67ee5e8dc6741d99f88a68)                     | `packages/core`                           |         [10 of 102](https://github.com/bhouston/ies-tools/pull/204/files) |            14 of 102 |
| [node-prewarm `a0639342`](https://github.com/bhouston/node-prewarm/tree/a063934242e0fbd7f0c267218291170073d836e9)               | `.`                                       |         [6 of 17](https://github.com/bhouston/node-prewarm/pull/86/files) |              6 of 17 |
| [axios-eventsource `71cc4b42`](https://github.com/bhouston/axios-eventsource/tree/71cc4b4207a3af42d2c1219378a397c0c918c752)     | `packages/axios-eventsource`              |   [6 of 30](https://github.com/bhouston/axios-eventsource/pull/108/files) |              6 of 30 |
| [yargs-file-commands `d9f5ee39`](https://github.com/bhouston/yargs-file-commands/tree/d9f5ee393e151e470822bce26fc2b45724662b2a) | `packages/yargs-file-commands`            | [5 of 25](https://github.com/bhouston/yargs-file-commands/pull/114/files) |              5 of 25 |
| [fastify-file-router `007669f5`](https://github.com/bhouston/fastify-file-router/tree/007669f5f227f071b4be8dc647d287601effffcf) | `packages/fastify-file-router`            | [8 of 30](https://github.com/bhouston/fastify-file-router/pull/114/files) |              8 of 30 |
| [jest-gpu `f2f8c8be`](https://github.com/bhouston/jest-gpu/tree/f2f8c8be38ccc7821cc98c841767f11b6847ce01)                       | `packages/jest-environment-webgpu-node`   |             [3 of 26](https://github.com/bhouston/jest-gpu/pull/83/files) |              3 of 26 |
| [tanstack-router-ga4 `6919469f`](https://github.com/bhouston/tanstack-router-ga4/tree/6919469fe638180f95e19f236d8ad8bf8432a3e0) | `packages/tanstack-router-ga4`            | [4 of 11](https://github.com/bhouston/tanstack-router-ga4/pull/100/files) |              4 of 11 |
| [clidoc `398cee83`](https://github.com/bhouston/clidoc/tree/398cee83977ed22833a96639c72662d7cc365f96)                           | `packages/core`                           |             [10 of 49](https://github.com/bhouston/clidoc/pull/246/files) |             10 of 49 |
| [vitest-gpu `5c8e7e61`](https://github.com/bhouston/vitest-gpu/tree/5c8e7e61c9bdc077e076c566d9628a9700a1ab4f)                   | `packages/vitest-environment-webgpu-node` |          [3 of 25](https://github.com/bhouston/vitest-gpu/pull/124/files) |              3 of 25 |

The count covers the TypeScript project named in each row, excluding tests left out by the checker. A function with several postconditions counts once. A proof with preconditions still leaves a question for each unchecked caller. Does it supply values that meet those preconditions?

## Nine additional proofs

We changed only JSDoc comments in the three projects below. We checked the same additions with both versions. Eight also verified with 0.0.17. The ninth, [wrapping a chart angle](#ies-tools-from-10-to-14), needs the new support for integer remainders.

To reproduce these counts, add each comment immediately above the named function, add the loop invariant where indicated and repeat the project check. The [commands](#where-the-contracts-and-fixes-are) below use the same numeric modes as CI.

### HDRify, from 28 to 32

In `packages/hdrify/src`, the first two checks cover OpenEXR channel names and the number of compressed blocks. The other two check a JPEG XL signature comparison and the context index for decoding a permutation. The prefix test succeeds exactly when the input is long enough and all the corresponding bytes match.

```ts
// exr/exrChannelSemantics.ts, normalizeChannelName
/** @ensures !/[^a-z0-9]/.test(result) */

// exr/writeExrOffsetTable.ts, getBlockCount
/**
 * @requires height > 0 && height <= 2147483647
 * @ensures result >= 1 && result <= height
 * @ensures compression !== PIZ_COMPRESSION || result === Math.ceil(height / 32)
 */

// jxl/jxlContainer.ts, hasPrefix
/** @ensures result === (data.length >= prefix.length && forall(0, prefix.length, i => data[i] === prefix[i])) */

// jxl/jxlEntropy.ts, permutationContext
/**
 * @requires x >= 0 && x <= 4294967295
 * @ensures result >= 0 && result <= 7 && (result === 0) === (x === 0)
 */
```

### zstdify, from 6 to 7

In `packages/zstdify/src/entropy/huffman.ts`, `weightsToNumBits` produces one bit count per symbol. A zero weight gives a zero count. The loop invariant states the same conversion for the prefix already written.

```ts
// Above weightsToNumBits
/**
 * @ensures result.length === weights.length
 * @ensures forall(0, weights.length, k => Object.is(result[k], weights[k] ? maxNumBits + 1 - weights[k] : 0))
 */

// Above its for loop
/**
 * @invariant 0 <= i && i <= weights.length && result.length === i
 * @invariant forall(0, i, k => Object.is(result[k], weights[k] ? maxNumBits + 1 - weights[k] : 0))
 */
```

### ies-tools, from 10 to 14

In `packages/core/src/charts.ts`, `wrapped` computes `((angle % 360) + 360) % 360`. For example, −90° becomes 270°. Version 0.0.17 rejected the remainder because `angle` has type `number`. Version 0.0.18 uses the [precondition](../numbers.md#integer-division) to prove that the dividend is a safe integer at each step. The result is in range and differs from the input by a whole number of turns. This proof covers integer degrees from −720 to 720. Callers that pass fractional degrees remain unchecked.

The validator returns one of its options, the text formatter removes carriage returns and line feeds, and any nonzero spacing comes from the first two angles. The spacing check leaves open whether later angles are equally spaced.

```ts
// charts.ts, wrapped
/**
 * @requires Number.isSafeInteger(angle) && angle >= -720 && angle <= 720
 * @ensures result >= 0 && result < 360
 * @ensures (angle - result) % 360 === 0
 */

// charts.ts, choice
/** @ensures result === value && options.includes(result) */

// photometry.ts, flat
/** @ensures !result.includes('\r') && !result.includes('\n') */

// photometry.ts, spacing
/** @ensures result === 0 || (angles.length >= 2 && result === angles[1] - angles[0]) */
```

We also tried a deliberately wrong postcondition for each of the nine functions. RattleScript verified none. Eight produced counterexamples. For example, changing the lower bound on `wrapped` to `result > 0` failed at 0°. The wrong claim about `spacing` reached the solver limit. These deliberately wrong claims test the contracts. They add no bugs to the count.

## What still stops a proof

A simple getter can now read a [numeric constructor parameter property](../unsupported.md#parameter-properties). In jest-gpu and vitest-gpu, the canvas passes `this` to its context during initialization. The [type check](../tsconfig.md) therefore keeps the full dependency. Asking the checker to prove `result === this.width` on `clientWidth` in either project still reports TS2717. The DOM and `@webgpu/types` disagree on whether `maxStorageBuffersInVertexStage` can be `undefined`.

The zstdify little-endian readers still reach a solver limit in the default numeric mode when checking a byte at `offset + 1` with a `number` offset.

## What changed with 0.0.17

A higher count and a stronger contract measure different things. In yargs-file-commands we replaced a proof about filtering one name with a proof about the entire `segmentPath` result. In jest-gpu and vitest-gpu we kept the same three functions. The canvas contract now proves that adding two required flags preserves every other bit across the nonnegative 31-bit range.

- **HDRify** verifies the EXR block height for each compression mode and the inverse of signed integer packing.
- **zstdify** checks byte arrays and histograms for element-by-element equality.
- **ies-tools** verifies imperial length and illuminance conversions as well as the metric cases.
- **node-prewarm** verifies properties of formatted sizes and durations. The checks cover units and suffixes. They leave the exact decimal digits of `toFixed` to runtime tests.
- **axios-eventsource** verifies the order and limits of reconnect delays. A successful media type match also implies enough input characters for `text/event-stream`.
- **fastify-file-router** proves that merging literal dots cannot add segments or leave an empty segment. Optional suffix expansion produces two variants per input up to the JavaScript array length limit.
- **tanstack-router-ga4** verifies that the loader URL uses the expected endpoint with no unescaped `&` or `#` in the ID on normal return.
- **clidoc** verifies that usage text keeps the flag name and that readable route names stay within the length and character limits. Its fallback hash and schema validation remain outside these proofs.

## What it found

### HDRify

**Contract.** In an OpenEXR PIZ block, a HALF sample occupies one 16-bit word. UINT and FLOAT each occupy two. The verified `wordsPerSample` helper states this for every successful return.

```ts
/**
 * @ensures result === 1 || result === 2
 * @ensures (result === 1) === (pixelType === 1)
 */
```

**Error.** Fill an 8 by 8 UINT channel with `0x12345678`, compress it, then decompress it. Only 128 of the 256 bytes came back. The codec used the first channel's width throughout the block and treated only FLOAT as 32 bits. A separate failure occurred on a one-pixel row with HALF, UINT and FLOAT channels. The UINT row began at byte 2, where a `Uint32Array` cannot start.

**Correction.** Use each channel's own width and copy misaligned rows into aligned storage. The [round-trip tests and contracts](https://github.com/bhouston/hdrify/pull/295/files) cover both examples. We also exchanged a 65 by 31 image with OpenEXR 3.5.4 in both directions. All 20,150 sample bytes agreed. The proof covers the width calculation. The round trips exercise the codec.

### zstdify

**Contract.** Shrinking a dictionary with a positive integer size limit must return a positive size within that limit.

```ts
/**
 * @requires Number.isInteger(target) && target > 0 && proposed >= 0
 * @ensures result > 0 && result <= target
 */
```

**Error.** This call returned 256. The preferred minimum size overrode the caller's maximum.

```ts
generateDictionary([new Uint8Array([1])], { maxDictSize: 64, shrink: true }).length;
```

**Correction.** Apply the upper bound last, with `Math.min(target, Math.max(256, proposed))`. The example returns 64. The [fix and tests](https://github.com/bhouston/zstdify/pull/14/files) also reject `NaN` training options. A `NaN` split could silently discard samples. The proof covers the size helper. The tests check the trained dictionary.

### ies-tools

**Contract.** The chart input validator `finite` returns the original finite value inside the requested interval, given ordered bounds. The chart also needs a strictly positive lower limit before taking a logarithm.

**Error.** In `logTicks(Number.MIN_VALUE)`, dividing the smallest positive number by 1,000 produced zero. The first exponent was `Math.log10(0)`, or negative infinity. Adding one to it never changed it. Even a finite input could hang the chart.

**Correction.** Clamp the lower limit to at least `Number.MIN_VALUE` and handle very large ranges in stages. The [regression test](https://github.com/bhouston/ies-tools/pull/202/files) expects a single tick at `Number.MIN_VALUE`. The proof checks the validator. The test checks that the loop finishes and returns the right tick.

### node-prewarm

**Contract.** A valid port is an integer from 1 through 65,535. A timeout in seconds must satisfy `seconds > 0 && seconds <= 2147483.647`. That upper bound keeps the delay within a signed 32-bit millisecond timer.

**Error.** With `PORT=1234oops`, the probe tried port 1234 while the child received the malformed string. The CLI also accepted `--port 1.5`. An oversized shutdown timeout could fire after just one millisecond.

**Correction.** Validate both API and CLI inputs before clearing the cache or spawning a child. Pass the same validated port to the child and the probe. The [contracts and tests](https://github.com/bhouston/node-prewarm/pull/84/files) cover the predicates and the rejection paths respectively. The tests also check timer cleanup and rounding 119.9 seconds to two minutes.

### axios-eventsource

**Contract.** If opening a response stream fails, the caller must still be able to read it. This is a resource ownership rule. The [verified helpers](axios-eventsource.md) cover parsing and retry decisions.

**Error.** An invalid encoding made the decoder constructor throw after the client had locked the response stream. The caller could no longer acquire a reader.

**Correction.** [Construct the decoder](https://github.com/bhouston/axios-eventsource/pull/100/files) before taking the lock and release the reader in a `finally` block. A regression test checks that `stream.locked` is false after the error. The [reconnect study](axios-eventsource.md) shows why an ordered pair of delays could still violate the caller’s maximum. It also reports a new case where the client loses an event ID sent in a separate block.

A [separate authentication test](https://github.com/bhouston/axios-eventsource/pull/105/files) exposed a difference between runtimes. Passing `demo:⚡` directly to `btoa` threw, and `démo:secret` produced different bytes depending on which encoder ran. The client now encodes credentials as UTF-8 before Base64 conversion.

### yargs-file-commands

**Contract.** A hidden entry satisfies `name.startsWith('.')`. The scanner must skip it before loading a command or descending into a directory.

**Error.** A dot-prefixed JavaScript file or a command inside a hidden directory could be loaded. A global ignore expression could skip every other match because `RegExp.test` advances `lastIndex`. An absolute command root ending in `/./` could produce a command named after an ancestor. Array exports also lost aliases and handlers.

**Correction.** Check the entry name before recursion, test each ignore rule independently and normalize the root. Preserve each command's aliases and handler. The [proofs and regression tests](https://github.com/bhouston/yargs-file-commands/pull/111/files) distinguish classifying a name from discovering commands on disk.

The [second pass](https://github.com/bhouston/yargs-file-commands/pull/114/files) found another command that should never have been registered. At the root, `command.js` became a command called `js`. The parser now removes the extension before filtering markers. With no name left, the loader rejects the entry. The contract excludes empty segments, dots and the literal marker `command` from every returned segment.

### fastify-file-router

**Contract.** If a mount starts and ends with a slash and the route has no leading slash, `buildUrl` must return `mount + routePath`.

**Error.** Joining `/api/` and `health` produced `/api//health`. A global exclusion pattern could let the second of two matching routes through. A filename containing the literal text `__LITERAL_DOT__` changed because the parser used that text as a temporary marker.

**Correction.** The verified join returns `/api/health`. The [regression tests](https://github.com/bhouston/fastify-file-router/pull/112/files) also check that each route starts with an independent pattern match and literal filename text survives parsing.

### jest-gpu

**Contract.** For a four-byte pixel, `rowLayout` returns `width * 4` packed bytes and the smallest multiple of 256 large enough to hold them. A width of 65 therefore needs 260 bytes before padding and 512 after it. The staging buffer must also be destroyed when readback fails.

**Error.** A simulated backend failure in `unmap()` left the destruction count at zero. The exception skipped the next cleanup call.

**Correction.** A nested `finally` destroys the buffer even if unmapping throws. The [regression test](https://github.com/bhouston/jest-gpu/pull/81/files) observes one destruction and the original exception. RattleScript verifies the row layout, usage flags and channel order. Cleanup is tested with an injected failure.

### tanstack-router-ga4

**Contract.** Each automatic page view must target the active measurement ID. The verified event builder ensures `result.send_to === measurementId`.

**Error.** Configure stream A, switch to stream B and navigate. The automatic event omitted `send_to`, which left previously configured destinations in the [default group](https://developers.google.com/tag-platform/gtagjs/routing). An unrelated script mentioning the loader URL in a query parameter could also prevent the real loader from starting.

**Correction.** Send the automatic page view to B explicitly. Match the actual loader URL and encode the ID as one query value. The [tests and contracts](https://github.com/bhouston/tanstack-router-ga4/pull/98/files) check the event object and the calls made by the integration. Delivery by the external analytics service is outside the proof.

## Where the contracts and fixes are

Each correction above links to the changed files and regression tests. To reproduce a count, check out the linked revision and run the following from its repository root. Replace `packages/hdrify` with the directory in the table. Keep `--safe-integer` for HDRify, jest-gpu and vitest-gpu only.

```sh
pnpm install --frozen-lockfile --ignore-scripts
npx --yes --package=@rattlescript/cli@0.0.18 rts check --project packages/hdrify --safe-integer --json
```

Running the CLI explicitly selects 0.0.18 even where the repository pins an earlier release. For a successful check, the `verified` array names the verified functions. Add its length, the number of trusted functions, `unchecked` and `withoutContract` for the denominator. Missing counts are zero. The [GitHub Action](../tutorial.md#8-run-it-in-ci) reports the percentage directly.

## RattleScript's own coverage check {#rattlescripts-own-coverage-check}

RattleScript uses a separate inventory of core and CLI declarations. [The release](https://github.com/bhouston/rattlescript/tree/v0.0.17) verified 32 of 1,753. The [next self-check](https://github.com/bhouston/rattlescript/tree/c4c50541a3ee092be137f6dd0c3b974b6b18a19c) verified 33 of 1,754. The [additional proof](https://github.com/bhouston/rattlescript/pull/1227/files) checks the difference between two 32-bit solver counters even when the counter wraps around. For example, advancing from 4,294,967,295 to zero costs one step.

**Contract.** Moving a function between source files without changing it should leave project coverage unchanged.

**Error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**Correction.** [The CLI regression tests](https://github.com/bhouston/rattlescript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection. These tests exercise the coverage report. The self-check does not prove its own accuracy.
