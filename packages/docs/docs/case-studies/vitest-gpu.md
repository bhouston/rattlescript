---
title: Verifying vitest-gpu with VerifyScript
sidebar_label: vitest-gpu
---

# Verifying vitest-gpu with VerifyScript

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest and can compare rendered pixels with a reference image. We verified contracts on **5 of 25 functions and accessors** and found no bugs.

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

## Additional study guarantees

The [additional study contracts](https://github.com/bhouston/vitest-gpu/blob/main/packages/vitest-environment-webgpu-node/src/canvas.ts) establish the exact padding for each row and the largest width whose aligned stride fits an unsigned 32-bit `bytesPerRow` field, **1,073,741,760 pixels**. This is a limit of the field. A device can impose a smaller texture limit.

They also prove that `canvasUsage` leaves the requested flags unchanged exactly when both copy-source and render-attachment access are present. `readbackOrder` returns `undefined` for every format outside the four linear and sRGB variants of RGBA8 and BGRA8.

## Run it yourself

```sh
git clone https://github.com/bhouston/vitest-gpu.git
cd vitest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 5 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The DOM and WebGPU declarations disagree about the type of `maxStorageBuffersInVertexStage`. Adding a contract that relates the rectangle returned by [`getBoundingClientRect()`](https://github.com/bhouston/verifyscript/issues/1417) to the canvas dimensions exposes that conflict and prevents verification of both dimension getters.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 1 of the 5 contracts allows only one result for each permitted input. The review gives no answer for the other 4.
