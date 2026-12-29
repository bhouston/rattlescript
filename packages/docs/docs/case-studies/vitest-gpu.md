---
title: Verifying vitest-gpu with VerifyScript
sidebar_label: vitest-gpu
---

# Verifying vitest-gpu with VerifyScript

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest. Its screenshot matcher lets tests compare rendered pixels with a reference image.

We added and verified contracts on **5 of 25 functions and accessors**.

The count includes two [canvas getter contracts](https://github.com/bhouston/vitest-gpu/commit/4b6d08f3a2b43513a28e8e98bd99175f5a82a239) checked with the [updated verifier](https://github.com/bhouston/verifyscript/pull/1384). The original three helpers still verify. Version 0.0.19 reports a WebGPU type conflict on the getters.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/vitest-environment-webgpu-node`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/vitest-gpu/pull/124/files) for the implementation.

## Example contract

[`rowLayout`](https://github.com/bhouston/vitest-gpu/blob/main/packages/vitest-environment-webgpu-node/src/canvas.ts)

```ts
/**
 * @requires width >= 1 && width <= 4294967295
 * @ensures result.packed === width * 4
 * @ensures result.padded % 256 === 0
 * @ensures result.padded >= result.packed && result.padded - result.packed <= 252
 * @ensures (result.padded === result.packed) === (width % 64 === 0)
 */
```

A 65-pixel row needs 260 bytes. WebGPU requires a multiple of 256, so the smallest permitted stride is 512 bytes. The contract rules out both 256 and 768.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The two new checks require `clientWidth` to return `this.width` and `clientHeight` to return `this.height`. The DOM and `@webgpu/types` disagree about `maxStorageBuffersInVertexStage`. VerifyScript now [isolates that declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) from these getters. When we changed the width getter to return the height, [the verifier](https://github.com/bhouston/verifyscript/pull/1384) found a canvas with width 1 and height 0. These checks cover the dimensions independently of the device limits.
