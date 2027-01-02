---
title: Formal Verification of vitest-gpu
sidebar_label: vitest-gpu
---

# Formal Verification of vitest-gpu

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest and can compare rendered pixels with a reference image. We verified contracts on **6 of 24 functions and accessors** and found no bugs.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 6 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    2 |                 4 |                 2 |              0 |     0 |         4 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/vitest-gpu.git
cd vitest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/vitest-gpu/pull/138) run this command on pull requests and verify 6 functions.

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

## Why coverage stops here

Of the methods of `HeadlessCanvas` and `HeadlessCanvasContext` that are not verified, 14 have two blockers in common. Both classes declare [parameter properties](../unsupported.md#parameter-properties), which VerifyScript does not support by design. The DOM and WebGPU declarations also disagree about the type of `maxStorageBuffersInVertexStage` and similar fields.

In the project itself, a contract on `HeadlessCanvas.getContext` encounters conflicting declarations for the WebGPU context ([#2451](https://github.com/bhouston/verifyscript/issues/2451)). The study excludes that method.

In a copy with ordinary fields and matching declarations, three of these methods verify, such as `dispatchEvent`. The others stop at the constructs in the table. Support for WebGPU objects in class fields would extend coverage the most.

The Vitest environment itself is an object with a method `setup`, which changes the global object of the tests.

The table lists all 18 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                   | Functions | Example                                   | Issue                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------- | --------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An object of WebGPU, or an object that can be `undefined`, in a class field                  | 5         | `HeadlessCanvasContext.getCurrentTexture` | [#2275](https://github.com/bhouston/verifyscript/issues/2275), [#2960](https://github.com/bhouston/verifyscript/issues/2960), [#2973](https://github.com/bhouston/verifyscript/issues/2973), [#2974](https://github.com/bhouston/verifyscript/issues/2974) |
| Parameter properties and the two declarations of a WebGPU type, with no other blocker        | 3         | `HeadlessCanvas.dispatchEvent`            | [By design](../unsupported.md#parameter-properties), [#2451](https://github.com/bhouston/verifyscript/issues/2451)                                                                                                                                         |
| A promise of an object as the result                                                         | 2         | `HeadlessCanvasContext.readPixels`        | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2705](https://github.com/bhouston/verifyscript/issues/2705)                                                                |
| A `Map` in a class field without a written type, and `??` after a call of its `get`          | 2         | `HeadlessCanvas.getAttribute`             | [#2615](https://github.com/bhouston/verifyscript/issues/2615), [#2975](https://github.com/bhouston/verifyscript/issues/2975)                                                                                                                               |
| Overloads on a class method                                                                  | 1         | `HeadlessCanvas.getContext`               | [#2965](https://github.com/bhouston/verifyscript/issues/2965)                                                                                                                                                                                              |
| A cast of `this` to another type                                                             | 1         | `HeadlessCanvas.asElement`                | [#2944](https://github.com/bhouston/verifyscript/issues/2944)                                                                                                                                                                                              |
| A new instance of a class in a function                                                      | 1         | `createCanvas`                            | [#2594](https://github.com/bhouston/verifyscript/issues/2594)                                                                                                                                                                                              |
| An object without a written type as the result. It holds local functions                     | 1         | `domShims`                                | [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| A list of objects with a key that is a text or a symbol, `Reflect`, and property descriptors | 1         | `restore`                                 | [By design](../unsupported.md#proxy-and-reflect) for `Reflect`, [#2922](https://github.com/bhouston/verifyscript/issues/2922), [#2976](https://github.com/bhouston/verifyscript/issues/2976)                                                               |
| A method of an object that is the default export                                             | 1         | `setup`                                   | [#2826](https://github.com/bhouston/verifyscript/issues/2826)                                                                                                                                                                                              |

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc --safe-integer` against `packages/vitest-environment-webgpu-node`.

The [helper contracts](https://github.com/bhouston/vitest-gpu/pull/124/files) cover three functions. The [canvas getter contracts](https://github.com/bhouston/vitest-gpu/pull/128/files) require `clientWidth` to return `this.width` and `clientHeight` to return `this.height`. When we changed the width getter to return the height, VerifyScript found a canvas with width 1 and height 0.

## What the contracts guarantee

The [contracts](https://github.com/bhouston/vitest-gpu/blob/main/packages/vitest-environment-webgpu-node/src/canvas.ts) establish the exact padding for each row and the largest width whose aligned stride fits an unsigned 32-bit `bytesPerRow` field, **1,073,741,760 pixels**. This is a limit of the field. A device can impose a smaller texture limit.

They also prove that `canvasUsage` leaves the requested flags unchanged exactly when both copy-source and render-attachment access are present. `readbackOrder` returns `undefined` for every format outside the four linear and sRGB variants of RGBA8 and BGRA8.

## Scope

The total counts the functions, methods and accessors in `packages/vitest-environment-webgpu-node/src`. It leaves out constructors, callbacks and functions inside other functions. The packages for WebGL and for comparing screenshots were not studied.

The review flags two uses outside verified code. For example, the proof of [`canvasUsage`](https://github.com/bhouston/vitest-gpu/blob/main/packages/vitest-environment-webgpu-node/src/canvas.ts#L114) assumes the flags fit between 0 and 2,147,483,647. The caller that configures the canvas must supply flags in that range.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 6 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 2 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
