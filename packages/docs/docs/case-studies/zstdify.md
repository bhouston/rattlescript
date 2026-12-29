---
title: Verifying zstdify with VerifyScript
sidebar_label: zstdify
---

# Verifying zstdify with VerifyScript

[zstdify](https://github.com/bhouston/zstdify) compresses and decompresses data with Zstandard in JavaScript. It can train a dictionary from examples to compress similar inputs more efficiently.

We added and verified contracts on **9 of 172 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/zstdify`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

The earlier study listed seven functions. At [446dba3](https://github.com/bhouston/zstdify/tree/446dba34a8a08c2b550c192f73c3e368b45bae15), with the [existing contracts](https://github.com/bhouston/zstdify/pull/16/files), both VerifyScript 0.0.19 and [9d27becb](https://github.com/bhouston/verifyscript/commit/9d27becb) verified six. After [PR #19](https://github.com/bhouston/zstdify/pull/19), both verified eight.

Conversion from Huffman weights to bit counts must preserve the number of symbols. The strategy selector must choose the fast path for level 3. Changing the cutoff from `level <= 3` to `level < 3` returned `lazy` at level 3 and failed the contract on both versions.

## Checking a two-byte read

[PR #20](https://github.com/bhouston/zstdify/pull/20) added the ninth contract and pinned [VerifyScript 0.0.20](https://github.com/bhouston/verifyscript/releases/tag/v0.0.20). When both positions are safe integers in range, `readU16LE` must use the byte at `offset` as the low byte and the byte at `offset + 1` as the high byte.

```ts
/**
 * @requires Number.isSafeInteger(offset) && offset >= 0 && offset < data.length
 * @requires Number.isSafeInteger(offset + 1) && offset + 1 < data.length
 * @ensures result === (data[offset] | (data[offset + 1] << 8))
 */
```

Version 0.0.19 reached [the solver limit](https://github.com/bhouston/verifyscript/issues/1295) while checking the second read. Version 0.0.20 verified all nine functions under the default budget.

Swapping the two bytes made the general postcondition inconclusive. Restricting the same check to offset 0 and the two input bytes `[1, 0]` produced a counterexample. The original reader returned 1 and the mutation returned 256.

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

The proof assumes that both bytes are present. It leaves the behavior on truncated input and the 32-bit and 64-bit readers unchecked.
