---
title: Verifying HDRify with VerifyScript
sidebar_label: HDRify
---

# Verifying HDRify with VerifyScript

[HDRify](https://github.com/bhouston/hdrify) reads and writes high dynamic range images in JavaScript. It converts formats such as OpenEXR and Radiance HDR through a common representation of the pixels.

We added and verified contracts on **32 of 580 functions**. VerifyScript checks the EXR block height for each compression mode and the inverse of signed integer packing.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/hdrify`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/hdrify/pull/297/files) for the implementation.

### Additional study contracts

CI verifies 28 functions. The study adds 4 more with the following annotations.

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

## Bugs found

**Contract.** In an OpenEXR PIZ block, a HALF sample occupies one 16-bit word. UINT and FLOAT each occupy two. The verified `wordsPerSample` helper states this for every successful return.

```ts
/**
 * @ensures result === 1 || result === 2
 * @ensures (result === 1) === (pixelType === 1)
 */
```

**Error.** Fill an 8 by 8 UINT channel with `0x12345678`, compress it, then decompress it. Only 128 of the 256 bytes came back. The codec used the first channel's width throughout the block and treated only FLOAT as 32 bits. A separate failure occurred on a one-pixel row with HALF, UINT and FLOAT channels. The UINT row began at byte 2, where a `Uint32Array` cannot start.

**Correction.** Use each channel's own width and copy misaligned rows into aligned storage. The [round-trip tests and contracts](https://github.com/bhouston/hdrify/pull/295/files) cover both examples.

## Limits to further coverage

The contracts cover individual encoding steps. A complete image round trip also depends on channel order, row alignment and compression.
