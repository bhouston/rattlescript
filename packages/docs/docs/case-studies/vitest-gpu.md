---
title: Formal Verification of vitest-gpu
sidebar_label: vitest-gpu
---

# Formal Verification of vitest-gpu

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest and can compare rendered pixels with a reference image. We used VerifyScript to formally check contracts on **6 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/vitest-gpu.git
cd vitest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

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

We found no confirmed bugs.

## Why coverage stops here

The study covers the Node WebGPU environment. The caller of `canvasUsage` must supply flags between 0 and 2,147,483,647. The proof of this helper leaves the enclosing canvas state and callbacks installed by `domShims` unchecked ([#491](https://github.com/bhouston/verifyscript/issues/491)).
