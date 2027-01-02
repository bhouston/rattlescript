---
title: Formal Verification of zstdify
sidebar_label: zstdify
---

# Formal Verification of zstdify

[zstdify](https://github.com/bhouston/zstdify) compresses and decompresses data with Zstandard in JavaScript and can train a dictionary from examples. We verified contracts on **15 of 172 functions** and found that a 64-byte dictionary limit returned 256 bytes.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 15 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    8 |                 7 |                 8 |              0 |     6 |         1 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/zstdify.git
cd zstdify
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/zstdify/pull/25) run this command on pull requests and verify 15 functions.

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

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/zstdify`.

The contracts ([#16](https://github.com/bhouston/zstdify/pull/16/files), [#19](https://github.com/bhouston/zstdify/pull/19), [#20](https://github.com/bhouston/zstdify/pull/20)) also require that conversion from Huffman weights to bit counts preserves the number of symbols and that the strategy selector chooses the fast path for level 3. Changing the cutoff from `level <= 3` to `level < 3` returns `lazy` at level 3 and fails the contract.

The [source contracts](https://github.com/bhouston/zstdify/tree/main/packages/zstdify/src) check that `readU32LE` reconstructs an unsigned integer from four available bytes. For table sizes 32, 64, 128, 256 and 512, the FSE step is odd and smaller than the table.

## Why coverage stops here

Most of zstdify works on typed arrays. VerifyScript checks many functions that read or fill a typed array parameter, but none that uses a typed array in a field of an object, in a list or in a union. The history window, the decoding tables and the sequences are such objects. Most functions that parse input also throw a `ZstdError`, whose constructor takes a code. Support for both would extend coverage the most.

The table lists all 157 functions and methods that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                                                       | Functions | Example                   | Issue                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A typed array in a field that the function uses, in a list or a tuple, or in a union, also with `null`                                                                           | 29        | `appendToHistoryWindow`   | [#2689](https://github.com/bhouston/verifyscript/issues/2689), [#2768](https://github.com/bhouston/verifyscript/issues/2768), [#3017](https://github.com/bhouston/verifyscript/issues/3017), [#3018](https://github.com/bhouston/verifyscript/issues/3018) |
| A function that fills a typed array or changes an object, and returns a new object or has a parameter that is a list of objects, an `ArrayLike` or an object that can be missing | 28        | `buildFSEDecodeTable`     | [#2412](https://github.com/bhouston/verifyscript/issues/2412), [#2780](https://github.com/bhouston/verifyscript/issues/2780), [#2978](https://github.com/bhouston/verifyscript/issues/2978), [#3020](https://github.com/bhouston/verifyscript/issues/3020) |
| Helpers without contracts, including byte readers that need offset bounds                                                                                                        | 20        | `readU24LE`               | None                                                                                                                                                                                                                                                       |
| Errors of the class `ZstdError`, whose constructor takes a code                                                                                                                  | 24        | `parseBlockHeader`        | [#2459](https://github.com/bhouston/verifyscript/issues/2459)                                                                                                                                                                                              |
| An optional parameter or one with a default, in a function that changes something, and an optional typed array                                                                   | 20        | `compress`                | [#2410](https://github.com/bhouston/verifyscript/issues/2410), [#3018](https://github.com/bhouston/verifyscript/issues/3018)                                                                                                                               |
| `set`, `fill` and `subarray` of a typed array, and a typed array from a list                                                                                                     | 9         | `copyLiterals`            | [#2140](https://github.com/bhouston/verifyscript/issues/2140), [#2613](https://github.com/bhouston/verifyscript/issues/2613), [#3025](https://github.com/bhouston/verifyscript/issues/3025)                                                                |
| Calls of a function that is not verified for one of the other reasons                                                                                                            | 8         | `validateContentChecksum` | Follows from the other rows                                                                                                                                                                                                                                |
| Typed arrays and caches in a variable of the module, and a field with a typed array that a method passes on                                                                      | 5         | `getHeader`               | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#3034](https://github.com/bhouston/verifyscript/issues/3034)                                                                                                                               |
| `++` inside another expression, `push` with several values, and a tuple from a local list                                                                                        | 5         | `BitReader.readByte`      | [#2682](https://github.com/bhouston/verifyscript/issues/2682), [#3027](https://github.com/bhouston/verifyscript/issues/3027), [#3035](https://github.com/bhouston/verifyscript/issues/3035)                                                                |
| Loops and arithmetic that the solver leaves undecided                                                                                                                            | 5         | `decodeVarint`            | [#3031](https://github.com/bhouston/verifyscript/issues/3031)                                                                                                                                                                                              |
| Bitwise OR and XOR of bigints, and a shift by a variable count                                                                                                                   | 4         | `xxh64`                   | [#2578](https://github.com/bhouston/verifyscript/issues/2578), [#3036](https://github.com/bhouston/verifyscript/issues/3036)                                                                                                                               |

## Scope

The total of 172 counts top-level functions, methods, getters and setters. It leaves out 18 functions inside another function, callbacks and constructors. Most of them need support for closures ([#491](https://github.com/bhouston/verifyscript/issues/491)).

The [reverse reader](https://github.com/bhouston/zstdify/blob/main/packages/zstdify/src/bitstream/bitReaderReverse.ts) has two cases. `readU32LEFast` and the [FSE reader](https://github.com/bhouston/zstdify/blob/main/packages/zstdify/src/entropy/fse.ts) require four available bytes. Their contracts identify each byte of the unsigned little-endian result. For integer offsets from 0 through 4,294,967,299, `readU32LEBounded` puts the first available byte in the low eight bits, clears the high byte when fewer than four bytes remain and returns zero at or past the end. The 64-bit reader remains unchecked.

The [dictionary hash](https://github.com/bhouston/zstdify/blob/main/packages/zstdify/src/dictionary/generateDictionary.ts) stays in the unsigned 32-bit range. Empty input returns the FNV-1a initial value, 2,166,136,261. The contract leaves the exact hash of nonempty input open.

The review flags 39 uses outside verified code. For example, the dictionary parser checks for at least eight bytes before calling [`readU32LE`](https://github.com/bhouston/zstdify/blob/main/packages/zstdify/src/dictionary/compressorDictionary.ts#L16) at offset zero. This supplies the four bytes the reader needs, but the proof of the reader does not cover the parser.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 11 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 5 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
