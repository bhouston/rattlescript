---
title: Verifying zstdify with VerifyScript
sidebar_label: zstdify
---

# Verifying zstdify with VerifyScript

[zstdify](https://github.com/bhouston/zstdify) compresses and decompresses data with Zstandard in JavaScript and can train a dictionary from examples. We verified contracts on **11 of 172 functions** and found that a 64-byte dictionary limit returned 256 bytes.

## Bugs found

| Bug                                                                                           | Affected             |
| --------------------------------------------------------------------------------------------- | -------------------- |
| **A dictionary is larger than its limit.** With `shrink`, a maximum of 64 bytes can give 256. | `generateDictionary` |
| **`NaN` options are accepted.** The samples can be ignored and filler bytes returned.         | `generateDictionary` |

### A 64-byte dictionary limit returns 256 bytes

**The contract.** Shrinking a dictionary with a positive integer size limit must return a positive size within that limit.

```ts
/**
 * @requires Number.isInteger(target) && target > 0 && proposed >= 0
 * @ensures result > 0 && result <= target
 */
```

**The error.** This call returned 256. The preferred minimum size overrode the caller's maximum.

```ts
generateDictionary([new Uint8Array([1])], { maxDictSize: 64, shrink: true }).length;
```

**The correct behavior.** The upper bound applies last, with `Math.min(target, Math.max(256, proposed))`, and the example returns 64. The [fix and tests](https://github.com/bhouston/zstdify/pull/14/files) also reject `NaN` training options. A `NaN` split could silently discard samples.

## Example contract

When both positions are safe integers in range, `readU16LE` must use the byte at `offset` as the low byte and the byte at `offset + 1` as the high byte.

```ts
/**
 * @requires Number.isSafeInteger(offset) && offset >= 0 && offset < data.length
 * @requires Number.isSafeInteger(offset + 1) && offset + 1 < data.length
 * @ensures result === (data[offset] | (data[offset + 1] << 8))
 */
```

Swapping the two bytes violates the postcondition. With offset 0 and input `[1, 0]`, the original reader returned 1 and the mutation returned 256.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/zstdify`. GitHub Actions checks pull requests.

The contracts ([#16](https://github.com/bhouston/zstdify/pull/16/files), [#19](https://github.com/bhouston/zstdify/pull/19), [#20](https://github.com/bhouston/zstdify/pull/20)) also require that conversion from Huffman weights to bit counts preserves the number of symbols and that the strategy selector chooses the fast path for level 3. Changing the cutoff from `level <= 3` to `level < 3` returns `lazy` at level 3 and fails the contract.

The [study contracts](https://github.com/bhouston/zstdify/tree/main/packages/zstdify/src) check that `readU32LE` reconstructs an unsigned integer from four available bytes. For table sizes 32, 64, 128, 256 and 512, the FSE step is odd and smaller than the table.

## Run it yourself

```sh
git clone https://github.com/bhouston/zstdify.git
cd zstdify
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 11 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The 16-bit and 32-bit readers require complete input. Truncated buffers and the 64-bit reader remain unchecked.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 4 of the 11 contracts allow only one result for each permitted input. Another 4 allow more than one result for some input. The review gives no answer for the other 3.
