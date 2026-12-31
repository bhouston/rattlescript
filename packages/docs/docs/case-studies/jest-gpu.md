---
title: Verifying jest-gpu with VerifyScript
sidebar_label: jest-gpu
---

# Verifying jest-gpu with VerifyScript

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js, so tests can read pixels from a canvas without a browser window. We verified contracts on **5 of 26 functions and accessors** and found that a failed unmapping leaked a staging buffer.

## Bugs found

| Bug                                                                                            | Affected                                                        |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **A failed unmap leaks the staging buffer.** We reproduced it with a simulated device failure. | `HeadlessCanvas.readPixels`, `HeadlessCanvasContext.readPixels` |

### A failed unmap leaks the staging buffer

**The contract.** The readback operation must release its staging buffer exactly once, even if mapping or unmapping fails. The [cleanup assertions](https://github.com/bhouston/jest-gpu/pull/81/files) express that rule at runtime.

```ts
await expect(canvas.readPixels()).rejects.toThrow(new Error(stage + ' failed'));
expect(destroy).toHaveBeenCalledTimes(1);
```

**The error.** When `unmap()` threw, cleanup stopped before it could destroy the staging buffer.

**The correct behavior.** A nested `finally` destroys the buffer even if unmapping throws. The [regression test](https://github.com/bhouston/jest-gpu/pull/81/files) observes one destruction and the original exception.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/jest-environment-webgpu-node`. GitHub Actions checks pull requests.

The [helper contracts](https://github.com/bhouston/jest-gpu/pull/83/files) cover three functions. The [canvas getter contracts](https://github.com/bhouston/jest-gpu/pull/88/files) require `clientWidth` to return `this.width` and `clientHeight` to return `this.height`. When we changed the width getter to return the height, VerifyScript found a canvas with width 1 and height 0.

## Additional study guarantees

The [additional study contracts](https://github.com/bhouston/jest-gpu/blob/main/packages/jest-environment-webgpu-node/src/canvas.ts) establish the exact padding for each row and the largest width whose aligned stride fits an unsigned 32-bit `bytesPerRow` field, **1,073,741,760 pixels**. This is a limit of the field. A device can impose a smaller texture limit.

They also prove that `canvasUsage` leaves the requested flags unchanged exactly when both copy-source and render-attachment access are present. `readbackOrder` returns `undefined` for every format outside the four linear and sRGB variants of RGBA8 and BGRA8.

## Run it yourself

```sh
git clone https://github.com/bhouston/jest-gpu.git
cd jest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 5 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The DOM and WebGPU declarations disagree about the type of `maxStorageBuffersInVertexStage`. Adding a contract that relates the rectangle returned by [`getBoundingClientRect()`](https://github.com/bhouston/verifyscript/issues/1417) to the canvas dimensions exposes that conflict and prevents verification of both dimension getters. The regression test covers cleanup when unmapping throws.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 1 of the 5 contracts allows only one result for each permitted input. The review gives no answer for the other 4.
