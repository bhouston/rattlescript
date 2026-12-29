---
title: Verifying HDRify with VerifyScript
sidebar_label: HDRify
---

# Verifying HDRify with VerifyScript

[HDRify](https://github.com/bhouston/hdrify) reads and writes high dynamic range images in JavaScript. It converts formats such as OpenEXR and Radiance HDR through a common representation of the pixels.

We added and verified contracts on **33 of 580 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc --safe-integer` against `packages/hdrify`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

The earlier study listed 32 functions. At [e03e169](https://github.com/bhouston/hdrify/tree/e03e169e48f02d5515fadc11abb9f34f818820bf), which includes the [original contracts](https://github.com/bhouston/hdrify/pull/297/files), the pinned VerifyScript 0.0.19 and [9d27becb](https://github.com/bhouston/verifyscript/commit/9d27becb) both verified 28. After [PR #301](https://github.com/bhouston/hdrify/pull/301) both verified 33. The other 547 functions are outside that count.

The new contracts cover EXR block counts, Radiance run-length markers and three JPEG XL helpers. For example, reflecting a coordinate just outside an image maps `-1` to `0` and the width to the last column. The permutation context must reach 7 starting at 64. Lowering the cap to 6 failed for input 64 on both verifier versions.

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
