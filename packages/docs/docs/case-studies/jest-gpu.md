---
title: Formal Verification of jest-gpu
sidebar_label: jest-gpu
---

# Formal Verification of jest-gpu

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js, so tests can read pixels from a canvas without a browser window. We verified contracts on **6 of 24 functions and accessors** and found that a failed unmapping leaked a staging buffer.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 6 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    2 |                 4 |                 2 |              0 |     0 |         4 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/jest-gpu.git
cd jest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/jest-gpu/pull/101) run this command on pull requests and verify 6 functions.

## Example contract

The [canvas getter contracts](https://github.com/bhouston/jest-gpu/pull/88/files) require `clientWidth` to return `this.width` and `clientHeight` to return `this.height`.

```ts
/** @ensures result === this.width */
```

When we changed the width getter to return the height, VerifyScript found a canvas with width 1 and height 0.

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

## Why coverage stops here

Of the methods of `HeadlessCanvas` and `HeadlessCanvasContext` that are not verified, 14 have two blockers in common. Both classes declare [parameter properties](../unsupported.md#parameter-properties), which VerifyScript does not support by design. The DOM and WebGPU declarations also disagree about the type of `maxStorageBuffersInVertexStage` and similar fields.

In the project itself, a contract on `HeadlessCanvas.getContext` encounters conflicting declarations for the WebGPU context ([#2451](https://github.com/bhouston/verifyscript/issues/2451)). The study excludes that method.

In a copy with ordinary fields and matching declarations, three of these methods verify, such as `dispatchEvent`. The others stop at the constructs in the table. Support for WebGPU objects in class fields would extend coverage the most.

The Jest environment itself extends a class of Jest and changes the global object of the tests.

The table lists all 18 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                            | Functions | Example                                   | Issue                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | --------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An object of WebGPU, or an object that can be `undefined`, in a class field           | 5         | `HeadlessCanvasContext.getCurrentTexture` | [#2275](https://github.com/bhouston/verifyscript/issues/2275), [#2960](https://github.com/bhouston/verifyscript/issues/2960), [#2973](https://github.com/bhouston/verifyscript/issues/2973), [#2974](https://github.com/bhouston/verifyscript/issues/2974) |
| Parameter properties and the two declarations of a WebGPU type, with no other blocker | 3         | `HeadlessCanvas.dispatchEvent`            | [By design](../unsupported.md#parameter-properties), [#2451](https://github.com/bhouston/verifyscript/issues/2451)                                                                                                                                         |
| A promise of an object as the result                                                  | 2         | `HeadlessCanvasContext.readPixels`        | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2705](https://github.com/bhouston/verifyscript/issues/2705)                                                                |
| A `Map` in a class field without a written type, and `??` after a call of its `get`   | 2         | `HeadlessCanvas.getAttribute`             | [#2615](https://github.com/bhouston/verifyscript/issues/2615), [#2975](https://github.com/bhouston/verifyscript/issues/2975)                                                                                                                               |
| A class that extends a class of a package                                             | 2         | `WebgpuEnvironment.setup`                 | [#2603](https://github.com/bhouston/verifyscript/issues/2603)                                                                                                                                                                                              |
| Overloads on a class method                                                           | 1         | `HeadlessCanvas.getContext`               | [#2965](https://github.com/bhouston/verifyscript/issues/2965)                                                                                                                                                                                              |
| A cast of `this` to another type                                                      | 1         | `HeadlessCanvas.asElement`                | [#2944](https://github.com/bhouston/verifyscript/issues/2944)                                                                                                                                                                                              |
| A new instance of a class in a function                                               | 1         | `createCanvas`                            | [#2594](https://github.com/bhouston/verifyscript/issues/2594)                                                                                                                                                                                              |
| A parameter with an intersection type, and an object that holds local functions       | 1         | `domShims`                                | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc --safe-integer` against `packages/jest-environment-webgpu-node`.

The [helper contracts](https://github.com/bhouston/jest-gpu/pull/83/files) cover three functions.

## What the contracts guarantee

The [contracts](https://github.com/bhouston/jest-gpu/blob/main/packages/jest-environment-webgpu-node/src/canvas.ts) establish the exact padding for each row and the largest width whose aligned stride fits an unsigned 32-bit `bytesPerRow` field, **1,073,741,760 pixels**. This is a limit of the field. A device can impose a smaller texture limit.

They also prove that `canvasUsage` leaves the requested flags unchanged exactly when both copy-source and render-attachment access are present. `readbackOrder` returns `undefined` for every format outside the four linear and sRGB variants of RGBA8 and BGRA8.

## Scope

The total counts the functions, methods and accessors in `packages/jest-environment-webgpu-node/src`. It leaves out constructors, callbacks and functions inside other functions. The package for WebGL was not studied.

The review flags two uses outside verified code. For example, the proof of [`canvasUsage`](https://github.com/bhouston/jest-gpu/blob/main/packages/jest-environment-webgpu-node/src/canvas.ts#L106) assumes the flags fit between 0 and 2,147,483,647. The caller that configures the canvas must supply flags in that range.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 6 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 2 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
