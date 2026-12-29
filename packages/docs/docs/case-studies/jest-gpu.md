---
title: Verifying jest-gpu with VerifyScript
sidebar_label: jest-gpu
---

# Verifying jest-gpu with VerifyScript

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js. Tests can read pixels from a canvas without opening a browser window.

We added and verified contracts on **3 of 26 functions**. Adding two required canvas usage flags preserves every other bit for any nonnegative 31-bit input.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/jest-environment-webgpu-node`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/jest-gpu/pull/83/files) for the implementation.

## Bugs found

**Contract.** For a four-byte pixel, `rowLayout` returns `width * 4` packed bytes and the smallest multiple of 256 large enough to hold them. A width of 65 therefore needs 260 bytes before padding and 512 after it. The staging buffer must also be destroyed when readback fails.

**Error.** When `unmap()` threw, cleanup stopped before it could destroy the staging buffer.

**Correction.** A nested `finally` destroys the buffer even if unmapping throws. The [regression test](https://github.com/bhouston/jest-gpu/pull/81/files) observes one destruction and the original exception.

## Limits to further coverage

The DOM and `@webgpu/types` disagree about the type of `maxStorageBuffersInVertexStage`. That [declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) still blocks a check of `clientWidth` when the canvas passes itself to its context.
