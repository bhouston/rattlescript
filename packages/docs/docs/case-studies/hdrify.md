---
title: Verifying HDRify with VerifyScript
sidebar_label: HDRify
---

# Verifying HDRify with VerifyScript

[HDRify](https://github.com/bhouston/hdrify) reads, writes and converts high dynamic range images such as OpenEXR and Radiance HDR in JavaScript. We verified contracts on **46 of 580 functions** and found that the PIZ codec lost half the bytes of a UINT channel.

## Bugs found

| Bug                                                                                                                                                          | Affected  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| **PIZ compression uses the width of the first channel for all of them.** A UINT channel loses half its bytes, and files that mix channel types fail to load. | `readExr` |
| **A row with an odd width and mixed channel types throws.** A 32-bit channel can start at an address that its array type does not allow.                     | `readExr` |

### PIZ loses half the bytes of a UINT channel

**The contract.** In an OpenEXR PIZ block, a HALF sample occupies one 16-bit word. UINT and FLOAT each occupy two. The verified `wordsPerSample` helper states this for every successful return.

```ts
/**
 * @ensures result === 1 || result === 2
 * @ensures (result === 1) === (pixelType === 1)
 */
```

**The error.** Fill an 8 by 8 UINT channel with `0x12345678`, compress it, then decompress it. Only 128 of the 256 bytes came back. The codec used the first channel's width throughout the block and treated only FLOAT as 32 bits. A separate failure occurred on a one-pixel row with HALF, UINT and FLOAT channels. The UINT row began at byte 2, where a `Uint32Array` cannot start.

**The correct behavior.** Each channel uses its own width, and misaligned rows are copied into aligned storage. The [round-trip tests and contracts](https://github.com/bhouston/hdrify/pull/295/files) cover both examples.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc --safe-integer` against `packages/hdrify`. GitHub Actions checks pull requests.

The contracts ([#297](https://github.com/bhouston/hdrify/pull/297/files), [#301](https://github.com/bhouston/hdrify/pull/301)) cover PIZ sample widths, EXR block counts, Radiance run-length markers and three JPEG XL helpers. For example, reflecting a coordinate just outside an image maps `-1` to `0` and the width to the last column. The permutation context must reach 7 starting at 64, and lowering the cap to 6 fails for input 64.

The [study contracts](https://github.com/bhouston/hdrify/tree/main/packages/hdrify/src) check the central values of the sinc, Lanczos and triangle kernels, the support of the latter two, pixel limits, rectangle bounds and the endpoints of byte quantization.

## Run it yourself

```sh
git clone https://github.com/bhouston/hdrify.git
cd hdrify
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 46 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The contracts cover individual encoding steps. A complete image round trip also depends on channel order, row alignment and compression. The variable-length integer writer uses a loop that must emit at least one byte ([#1418](https://github.com/bhouston/verifyscript/issues/1418)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 16 of the 46 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 24 allow more than one result for some input. The review gives no answer for the other 6.
