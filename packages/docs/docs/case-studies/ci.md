---
title: Bugs found while adding contracts to CI
---

# Bugs found while adding contracts to CI

A compression library promised a dictionary of at most 64 bytes and returned 256. A chart could loop forever on the smallest positive JavaScript number. A router registered a route that the application had excluded.

These are nine projects where adding contracts led us to a bug. We selected them for that reason, so the study cannot estimate how often verification finds bugs. The work included reading the callers, trying boundary values and running tests. Each example separates the part that RattleScript verifies from the behavior checked by a regression test.

## How they were integrated

We added JSDoc contracts to production functions and a `pnpm verify` command to each repository. A GitHub Action runs the check on pull requests. The default branch also publishes a verified coverage badge.

Each revision below links to the code that we measured. We built the CLI at [11d0ea94](https://github.com/bhouston/rattlescript/tree/11d0ea943131dd7c3ba12d9c683d36a9d3851464) and ran each project's verification command with that CLI. The denominator includes functions in project files without contracts. The original badges used 0.0.16, which could omit those files. For example, zstdify had four verified functions among 20 in the files checked, but four among 172 in the package.

| Project revision                                                                                        | Project directory                       |  Verified |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------: |
| [HDRify `6335525f9879`](https://github.com/bhouston/hdrify/tree/6335525f9879)                           | `packages/hdrify`                       | 26 of 580 |
| [zstdify `2d9968f`](https://github.com/bhouston/zstdify/tree/2d9968f)                                   | `packages/zstdify`                      |  4 of 172 |
| [ies-tools `bdf2a8b`](https://github.com/bhouston/ies-tools/tree/bdf2a8b)                               | `packages/core`                         |  9 of 102 |
| [node-prewarm `c288902a2cb8`](https://github.com/bhouston/node-prewarm/tree/c288902a2cb8)               | `.`                                     |   4 of 17 |
| [axios-eventsource `d70defac9046`](https://github.com/bhouston/axios-eventsource/tree/d70defac9046)     | `packages/axios-eventsource`            |   5 of 29 |
| [yargs-file-commands `b3043d1df01c`](https://github.com/bhouston/yargs-file-commands/tree/b3043d1df01c) | `packages/yargs-file-commands`          |   5 of 26 |
| [fastify-file-router `e21f47820587`](https://github.com/bhouston/fastify-file-router/tree/e21f47820587) | `packages/fastify-file-router`          |   6 of 29 |
| [jest-gpu `804472b7d3b6`](https://github.com/bhouston/jest-gpu/tree/804472b7d3b6)                       | `packages/jest-environment-webgpu-node` |   3 of 26 |
| [tanstack-router-ga4 `deeebf291fb4`](https://github.com/bhouston/tanstack-router-ga4/tree/deeebf291fb4) | `packages/tanstack-router-ga4`          |   3 of 10 |

The count covers the TypeScript project named in each row, excluding test files left out by the checker. A function with several postconditions counts once. A proof with preconditions leaves a separate question for each unchecked caller. Does it supply values that meet those preconditions?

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

**Contract.** A retry delay must fit the timer range. The verified helper `timerDelay` preserves a valid delay, uses the fallback for a missing value or `NaN`, and clamps out-of-range values.

**Error.** Setting `maxDelayMs` to `NaN` could turn a one-second wait into a one-millisecond retry. In a separate test, an invalid encoding made the decoder constructor throw after the code had locked the response stream. The caller could no longer acquire a reader.

**Correction.** [Normalize delays](https://github.com/bhouston/axios-eventsource/pull/101/files) before calculating backoff. [Construct the decoder](https://github.com/bhouston/axios-eventsource/pull/100/files) before taking the lock and release the reader in a `finally` block. A regression test checks that `stream.locked` is false after the error. The [parser contracts](https://github.com/bhouston/axios-eventsource/pull/102/files) cover event fields and retry decisions. They make no claim about stream ownership.

### yargs-file-commands

**Contract.** A hidden entry satisfies `name.startsWith('.')`. The scanner must skip it before loading a command or descending into a directory.

**Error.** A dot-prefixed JavaScript file or a command inside a hidden directory could be loaded. A global ignore expression could skip every other match because `RegExp.test` advances `lastIndex`. An absolute command root ending in `/./` could produce a command named after an ancestor. Array exports also lost aliases and handlers.

**Correction.** Check the entry name before recursion, test each ignore rule independently and normalize the root. Preserve each command's aliases and handler. The [proofs and regression tests](https://github.com/bhouston/yargs-file-commands/pull/111/files) distinguish classifying a name from discovering commands on disk.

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

Each correction above links to the changed files, including the regression tests. To repeat a measurement, use the linked project revision, install the locked dependencies and run the study CLI from the repository root. For example, in zstdify, with `RTS` pointing to the absolute path of the built `packages/cli/dist/cli.js` file:

```sh
pnpm install --frozen-lockfile
node "$RTS" check --project packages/zstdify --json
```

Add `--safe-integer` for HDRify and jest-gpu. The `verified` array names the functions. Add its length, the number of trusted functions, `unchecked` and `withoutContract` for the total in a successful run. Missing counts are zero.

## RattleScript's own coverage check {#rattlescripts-own-coverage-check}

We also ran the action on RattleScript itself. [The self-check](https://github.com/bhouston/rattlescript/pull/1195) verified 32 of 1,744 declarations in the core and CLI at [07baa98a](https://github.com/bhouston/rattlescript/tree/07baa98a). It uses a separate declaration inventory.

**Contract.** Moving a function between source files without changing it should leave project coverage unchanged.

**Error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**Correction.** [The CLI regression tests](https://github.com/bhouston/rattlescript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection. These tests exercise the coverage report. The self-check does not prove its own accuracy.
