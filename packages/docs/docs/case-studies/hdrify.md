---
title: Formal Verification of HDRify
sidebar_label: HDRify
---

# Formal Verification of HDRify

[HDRify](https://github.com/bhouston/hdrify) reads, writes and converts high dynamic range images such as OpenEXR and Radiance HDR in JavaScript. We used VerifyScript to formally check contracts on **48 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/hdrify.git
cd hdrify
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

The first clause limits `wordsPerSample` to two possible answers. The second selects one word exactly when `pixelType` is 1 (HALF). Together they require two words for every other accepted pixel type.

```ts
/**
 * @ensures result === 1 || result === 2
 * @ensures (result === 1) === (pixelType === 1)
 */
```

## Bugs found

| Bug                                                                                                                                                          | Affected  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| **PIZ compression uses the width of the first channel for all of them.** A UINT channel loses half its bytes, and files that mix channel types fail to load. | `readExr` |
| **A row with an odd width and mixed channel types throws.** A 32-bit channel can start at an address that its array type does not allow.                     | `readExr` |

### PIZ loses half the bytes of a UINT channel

**The contract.** In an OpenEXR PIZ block, a HALF sample occupies one 16-bit word. UINT and FLOAT each occupy two. The verified `wordsPerSample` helper states this for every successful return.

**The error.** Fill an 8 by 8 UINT channel with `0x12345678`, compress it, then decompress it. Only 128 of the 256 bytes came back. The codec used the first channel's width throughout the block and treated only FLOAT as 32 bits. A separate failure occurred on a one-pixel row with HALF, UINT and FLOAT channels. The UINT row began at byte 2, where a `Uint32Array` cannot start.

**The correct behavior.** Each channel uses its own width, and misaligned rows are copied into aligned storage. The [round-trip tests and contracts](https://github.com/bhouston/hdrify/pull/295/files) cover both examples.

## Why coverage stops here

The encoding checks cover individual steps of an image pipeline. A resize callback that uses `lanczosKernel` must supply a finite argument ([#491](https://github.com/bhouston/verifyscript/issues/491)). The PXR24 compressor also combines array writes with array-like inputs ([#2780](https://github.com/bhouston/verifyscript/issues/2780), [#2978](https://github.com/bhouston/verifyscript/issues/2978)). The proofs leave complete image round trips unchecked.
