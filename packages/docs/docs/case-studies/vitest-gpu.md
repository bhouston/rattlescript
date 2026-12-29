---
title: Verifying vitest-gpu with VerifyScript
sidebar_label: vitest-gpu
---

# Verifying vitest-gpu with VerifyScript

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest and can compare rendered pixels with a reference image. We verified contracts on **5 of 25 functions and accessors** and found no bugs.

## Bugs found

We found no bugs.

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

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/vitest-environment-webgpu-node`. GitHub Actions checks pull requests.

The [helper contracts](https://github.com/bhouston/vitest-gpu/pull/124/files) cover three functions. The [canvas getter contracts](https://github.com/bhouston/vitest-gpu/pull/128/files) require `clientWidth` to return `this.width` and `clientHeight` to return `this.height`. When we changed the width getter to return the height, VerifyScript found a canvas with width 1 and height 0.

## Run it yourself

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The getter checks cover the dimensions independently of the device limits. The DOM and `@webgpu/types` disagree about `maxStorageBuffersInVertexStage`, and VerifyScript [isolates that declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) from these getters.
