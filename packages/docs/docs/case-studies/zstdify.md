---
title: Verifying zstdify with VerifyScript
sidebar_label: zstdify
---

# Verifying zstdify with VerifyScript

[zstdify](https://github.com/bhouston/zstdify) compresses and decompresses data with Zstandard in JavaScript. It can train a dictionary from examples to compress similar inputs more efficiently.

We added and verified contracts on **7 of 172 functions**. VerifyScript checks byte arrays and histograms for element-by-element equality.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/zstdify`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/zstdify/pull/16/files) for the implementation.

### Additional study contracts

CI verifies 6 functions. The study adds 1 more with the following annotations.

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

## Bugs found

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

**Correction.** Apply the upper bound last, with `Math.min(target, Math.max(256, proposed))`. The example returns 64. The [fix and tests](https://github.com/bhouston/zstdify/pull/14/files) also reject `NaN` training options. A `NaN` split could silently discard samples.

## Limits to further coverage

The zstdify little-endian readers still reach [a solver limit](https://github.com/bhouston/verifyscript/issues/1295) in the default numeric mode when checking a byte at `offset + 1` with a `number` offset.
