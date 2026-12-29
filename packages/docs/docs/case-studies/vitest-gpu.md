---
title: Verifying vitest-gpu with VerifyScript
sidebar_label: vitest-gpu
---

# Verifying vitest-gpu with VerifyScript

[vitest-gpu](https://github.com/bhouston/vitest-gpu) runs WebGL and WebGPU tests in Node.js with Vitest. Its screenshot matcher lets tests compare rendered pixels with a reference image.

We added and verified contracts on **3 of 25 functions**. Adding two required canvas usage flags preserves every other bit for any nonnegative 31-bit input.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/vitest-environment-webgpu-node`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/vitest-gpu/pull/124/files) for the implementation.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The DOM and `@webgpu/types` disagree about the type of `maxStorageBuffersInVertexStage`. That [declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) still blocks a check of `clientWidth` when the canvas passes itself to its context.
