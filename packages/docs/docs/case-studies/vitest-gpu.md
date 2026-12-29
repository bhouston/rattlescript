---
title: Verifying vitest-gpu with VerifyScript
sidebar_label: vitest-gpu
---

# Verifying vitest-gpu with VerifyScript

We added and verified contracts on **3 of 25 functions**. Adding two required canvas usage flags preserves every other bit for any nonnegative 31-bit input.

## How it was integrated

We added JSDoc contracts to [the project](https://github.com/bhouston/vitest-gpu) and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/vitest-environment-webgpu-node`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/vitest-gpu/pull/124/files) for the implementation.

## Bugs found

We found no bugs while adding these contracts.

## Limits to further coverage

The DOM and `@webgpu/types` disagree about the type of `maxStorageBuffersInVertexStage`. That [declaration conflict](https://github.com/bhouston/verifyscript/issues/1304) still blocks a check of `clientWidth` when the canvas passes itself to its context.
