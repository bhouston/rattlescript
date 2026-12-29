---
title: Verifying jest-gpu with VerifyScript
sidebar_label: jest-gpu
---

# Verifying jest-gpu with VerifyScript

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js. Tests can read pixels from a canvas without opening a browser window.

We added and verified contracts on **3 of 26 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/jest-environment-webgpu-node`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/jest-gpu/pull/83/files) for the implementation.

## Bugs found

The readback operation must release its staging buffer exactly once, even if mapping or unmapping fails. The [cleanup assertions](https://github.com/bhouston/jest-gpu/pull/81/files) express that rule at runtime.

```ts
await expect(canvas.readPixels()).rejects.toThrow(new Error(stage + ' failed'));
expect(destroy).toHaveBeenCalledTimes(1);
```

**Error.** When `unmap()` threw, cleanup stopped before it could destroy the staging buffer.

**Correction.** A nested `finally` destroys the buffer even if unmapping throws. The [regression test](https://github.com/bhouston/jest-gpu/pull/81/files) observes one destruction and the original exception.

## Limits to further coverage

The three verified helper contracts do not prove cleanup on exceptional exits. The DOM and `@webgpu/types` disagree about the type of `maxStorageBuffersInVertexStage`. That [declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) still blocks a check of `clientWidth` when the canvas passes itself to its context.
