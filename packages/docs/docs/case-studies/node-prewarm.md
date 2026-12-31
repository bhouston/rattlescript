---
title: Verifying node-prewarm with VerifyScript
sidebar_label: node-prewarm
---

# Verifying node-prewarm with VerifyScript

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. We verified contracts on **8 of 19 functions** and found that the probe could use the wrong port or hang past the listen timeout.

## Bugs found

| Bug                                                                                                       | Affected  |
| --------------------------------------------------------------------------------------------------------- | --------- |
| **The probe and the application can use different ports.** Invalid ports such as `1234oops` are accepted. | `prewarm` |
| **A pending connection outlasts the listen timeout.** A host that drops packets keeps it waiting.         | `prewarm` |
| **An oversized shutdown timeout kills the application at once.** The timer wraps to one millisecond.      | `prewarm` |
| **The calling process stays alive after a clean shutdown.** The unused timer is not cleared.              | `prewarm` |
| **A duration is printed as `1m 60s`.** The seconds are rounded after the minutes are split off.           | `prewarm` |

### A pending connection can outlast the listen timeout

**The error.** The [readiness loop](https://github.com/bhouston/node-prewarm/blob/main/src/probe.ts) checked the clock before each connection attempt. It then waited for a connection or an error. A socket that emitted neither event kept the loop waiting indefinitely.

With a 100 ms listen timeout, a silent socket and a fake clock, the socket was still open and the child had received no signal after 1,000 ms. A refusal at 95 ms also let the full 25 ms retry delay run past the deadline.

**The correct behavior.** [The fix](https://github.com/bhouston/node-prewarm/pull/90/files) gives each socket and retry delay only the time left on a single monotonic clock. VerifyScript checks the calculation in `remainingTimeMs` for a valid timeout and a finite, nonnegative elapsed time.

```ts
/**
 * @ensures result >= 0 && result <= timeoutMs
 * @ensures elapsedMs >= timeoutMs ? result === 0 : result === timeoutMs - elapsedMs
 */
```

When we changed the helper to return the full timeout, VerifyScript gave a counterexample with a timeout of 1 ms and 1 ms elapsed. The [socket tests](https://github.com/bhouston/node-prewarm/blob/main/test/listen-timeout.test.ts) check that a stalled connection closes at the deadline, the child receives `SIGKILL`, and a timely connection still shuts down gracefully.

The [settlement decision](https://github.com/bhouston/node-prewarm/pull/96/files) is verified separately. For every event, `probeDecision` returns `undefined` if the attempt already settled. Otherwise only a connection with positive time left succeeds. The caller uses `end()` on success and `destroy()` on failure. A second callback skips cleanup.

The event loop and the network remain outside this proof. The tests use a fake monotonic clock and controllable sockets to cover a zero timeout before setup, a synchronous failure, both event orders, late delivery and a silent socket. Timers can run late. A positive timeout does not promise a successful connection.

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

## Additional study guarantees

The [additional study contracts](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts) show that an accepted timeout stays positive and within 2,147,483,647 ms after conversion. They also check how the formatters choose precision and assemble the result.

- For byte counts with magnitude below 1,024, the formatter uses the sign, the absolute value formatted with `toFixed(0)` and the suffix ` B`. The loop invariant uses `Object.is` to distinguish positive and negative zero.
- For durations of at least one second that round to less than a minute, the formatter uses one decimal place below ten seconds and zero decimal places otherwise, followed by `s`.

## Run it yourself

```sh
git clone https://github.com/bhouston/node-prewarm.git
cd node-prewarm
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 8 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The proofs check which `toFixed` call supplies the text. VerifyScript can prove [exact digits for constants](../strings.md#convert-integers-to-strings), while the digits for [symbolic inputs](https://github.com/bhouston/verifyscript/issues/1410) remain unspecified. A direct call to `net.createConnection` still needs a model of asynchronous effects. The [Node contract pack](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/node/README.md#functions-that-you-import) lets `fs.existsSync` return either boolean on each call. A later read can fail even if the path existed. The cache scan still needs directory enumeration, metadata and a proof that recursive traversal terminates.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 5 of the 8 contracts allow only one result for each permitted input. Another 2 allow more than one result for some input. The review gives no answer for the last one.
