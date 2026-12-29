---
title: Verifying node-prewarm with VerifyScript
sidebar_label: node-prewarm
---

# Verifying node-prewarm with VerifyScript

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. A later start can reuse the compiled code.

We added and verified contracts on **6 of 17 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/node-prewarm/pull/86/files) for the implementation.

## Bugs found

**Contract.** [`validPort`](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts)

A valid port is an integer from 1 through 65,535. A timeout in seconds must satisfy `seconds > 0 && seconds <= 2147483.647`. That upper bound keeps the delay within a signed 32-bit millisecond timer.

```ts
/**
 * @ensures result === (Number.isInteger(port) && port >= 1 && port <= 65535)
 */
```

**Error.** With `PORT=1234oops`, the probe tried port 1234 while the child received the malformed string. The CLI also accepted `--port 1.5`. An oversized shutdown timeout could fire after just one millisecond.

**Correction.** Validate both API and CLI inputs before clearing the cache or spawning a child. Pass the same validated port to the child and the probe. The [contracts and tests](https://github.com/bhouston/node-prewarm/pull/84/files) cover the predicates and the rejection paths respectively.

## Limits to further coverage

The formatting contracts cover units and suffixes. Exact decimal digits depend on [`toFixed` rounding](https://github.com/bhouston/verifyscript/issues/1202).
