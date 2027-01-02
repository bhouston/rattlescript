---
title: Formal Verification of jest-gpu
sidebar_label: jest-gpu
---

# Formal Verification of jest-gpu

[jest-gpu](https://github.com/bhouston/jest-gpu) provides Jest environments for testing WebGL and WebGPU in Node.js, so tests can read pixels from a canvas without a browser window. We used VerifyScript to formally check contracts on **6 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/jest-gpu.git
cd jest-gpu
pnpm install --frozen-lockfile
pnpm verify
```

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

The canvas configuration caller must supply `canvasUsage` with flags between 0 and 2,147,483,647. The proof of that helper leaves the surrounding canvas state and the callbacks installed by `domShims` unchecked ([#491](https://github.com/bhouston/verifyscript/issues/491)).
