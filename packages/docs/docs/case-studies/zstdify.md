---
title: Formal Verification of zstdify
sidebar_label: zstdify
---

# Formal Verification of zstdify

[zstdify](https://github.com/bhouston/zstdify) compresses and decompresses data with Zstandard in JavaScript and can train a dictionary from examples. We used VerifyScript to formally check contracts on **15 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/zstdify.git
cd zstdify
pnpm install --frozen-lockfile
pnpm verify
```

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

## Why coverage stops here

`readU32LEFast` and the FSE reader require four available bytes. Their proofs leave callers such as the dictionary parser responsible for supplying enough input. Building a decoding table also combines writes with array-like inputs and lists of objects ([#2780](https://github.com/bhouston/verifyscript/issues/2780), [#2978](https://github.com/bhouston/verifyscript/issues/2978)).
