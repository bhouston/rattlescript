---
title: Verifying jest-gpu with VerifyScript
sidebar_label: jest-gpu
---

# Verifying jest-gpu with VerifyScript

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js, so tests can read pixels from a canvas without a browser window. We verified contracts on **5 of 26 functions and accessors** and found that a failed unmapping leaked a staging buffer.

## Bugs found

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

## Run it yourself

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The three helper contracts do not prove cleanup on exceptional exits. The getter checks cover the dimensions independently of the device limits. The DOM and `@webgpu/types` disagree about `maxStorageBuffersInVertexStage`, and VerifyScript [isolates that declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) from these getters.
