---
title: Verifying node-prewarm with VerifyScript
sidebar_label: node-prewarm
---

# Verifying node-prewarm with VerifyScript

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. A later start can reuse the compiled code.

We added and verified contracts on **7 of 18 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/node-prewarm/pull/86/files) for the implementation.

## Bugs found

### Invalid ports and oversized timeouts

**Contract.** [`validPort`](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts)

A valid port is an integer from 1 through 65,535. A timeout in seconds must satisfy `seconds > 0 && seconds <= 2147483.647`. That upper bound keeps the delay within a signed 32-bit millisecond timer.

```ts
/**
 * @ensures result === (Number.isInteger(port) && port >= 1 && port <= 65535)
 */
```

**Error.** With `PORT=1234oops`, the probe tried port 1234 while the child received the malformed string. The CLI also accepted `--port 1.5`. An oversized shutdown timeout could fire after just one millisecond.

**Correction.** Validate both API and CLI inputs before clearing the cache or spawning a child. Pass the same validated port to the child and the probe. The [contracts and tests](https://github.com/bhouston/node-prewarm/pull/84/files) cover the predicates and the rejection paths respectively.

### A pending connection can outlast the listen timeout

The [original readiness loop](https://github.com/bhouston/node-prewarm/blob/4048696aeccc069b8f39cae6e78b9256063112cb/src/prewarm.ts#L282-L300) checked the clock before each connection attempt. It then waited for a connection or an error. A socket that emitted neither event kept the loop waiting indefinitely.

With a 100 ms listen timeout, a silent socket and a fake clock, the socket was still open and the child had received no signal after 1,000 ms. A refusal at 95 ms also let the full 25 ms retry delay run past the deadline.

[The fix](https://github.com/bhouston/node-prewarm/pull/90/files) gives each socket and retry delay only the time left on a single monotonic clock. VerifyScript checked the calculation in `remainingTimeMs` for a valid timeout and a finite, nonnegative elapsed time.

```ts
/**
 * @ensures result >= 0 && result <= timeoutMs
 * @ensures elapsedMs >= timeoutMs ? result === 0 : result === timeoutMs - elapsedMs
 */
```

When we changed the helper to return the full timeout, VerifyScript gave a counterexample with a timeout of 1 ms and 1 ms elapsed. The [socket tests](https://github.com/bhouston/node-prewarm/blob/main/test/listen-timeout.test.ts) check that a stalled connection closes at the deadline, the child receives `SIGKILL`, and a timely connection still shuts down gracefully.

## Limits to further coverage

The formatting contracts cover units and suffixes. Exact decimal digits depend on [`toFixed` rounding](https://github.com/bhouston/verifyscript/issues/1202).
