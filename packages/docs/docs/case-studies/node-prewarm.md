---
title: Verifying node-prewarm with VerifyScript
sidebar_label: node-prewarm
---

# Verifying node-prewarm with VerifyScript

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. We verified contracts on **7 of 18 functions** and found that the probe could use the wrong port or hang past the listen timeout.

## Bugs found

### A pending connection can outlast the listen timeout

**The error.** The [readiness loop](https://github.com/bhouston/node-prewarm/blob/4048696aeccc069b8f39cae6e78b9256063112cb/src/prewarm.ts#L282-L300) checked the clock before each connection attempt. It then waited for a connection or an error. A socket that emitted neither event kept the loop waiting indefinitely.

With a 100 ms listen timeout, a silent socket and a fake clock, the socket was still open and the child had received no signal after 1,000 ms. A refusal at 95 ms also let the full 25 ms retry delay run past the deadline.

**The correct behavior.** [The fix](https://github.com/bhouston/node-prewarm/pull/90/files) gives each socket and retry delay only the time left on a single monotonic clock. VerifyScript checks the calculation in `remainingTimeMs` for a valid timeout and a finite, nonnegative elapsed time.

```ts
/**
 * @ensures result >= 0 && result <= timeoutMs
 * @ensures elapsedMs >= timeoutMs ? result === 0 : result === timeoutMs - elapsedMs
 */
```

When we changed the helper to return the full timeout, VerifyScript gave a counterexample with a timeout of 1 ms and 1 ms elapsed. The [socket tests](https://github.com/bhouston/node-prewarm/blob/main/test/listen-timeout.test.ts) check that a stalled connection closes at the deadline, the child receives `SIGKILL`, and a timely connection still shuts down gracefully.

### Invalid ports and oversized timeouts

**The contract.** For [`validPort`](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts), a valid port is an integer from 1 through 65,535. A timeout in seconds must satisfy `seconds > 0 && seconds <= 2147483.647`. That upper bound keeps the delay within a signed 32-bit millisecond timer.

```ts
/**
 * @ensures result === (Number.isInteger(port) && port >= 1 && port <= 65535)
 */
```

**The error.** With `PORT=1234oops`, the probe tried port 1234 while the child received the malformed string. The CLI also accepted `--port 1.5`. An oversized shutdown timeout could fire after just one millisecond.

**The correct behavior.** Both API and CLI inputs are validated before the cache is cleared or a child is spawned, and the child and the probe get the same validated port. The [contracts and tests](https://github.com/bhouston/node-prewarm/pull/84/files) cover the predicates and the rejection paths respectively.

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/node-prewarm/pull/86/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project. GitHub Actions checks pull requests.

## Run it yourself

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The formatting contracts check units and suffixes. VerifyScript checks the precision passed to `toFixed` and knows the string is nonempty. The [digits](../strings.md#convert-integers-to-strings) are exact for constants and remain unspecified for symbolic inputs.
