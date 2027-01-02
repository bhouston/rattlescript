---
title: Formal Verification of node-prewarm
sidebar_label: node-prewarm
---

# Formal Verification of node-prewarm

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. We used VerifyScript to formally check contracts on **8 functions and methods** and found **5 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/node-prewarm.git
cd node-prewarm
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

The two sides of `===` in the contract for `validPort` are booleans. The function must accept every integer from 1 through 65,535 and reject everything else, including fractional ports.

```ts
/**
 * @ensures result === (Number.isInteger(port) && port >= 1 && port <= 65535)
 */
```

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

**The error.** With `PORT=1234oops`, the probe tried port 1234 while the child received the malformed string. The CLI also accepted `--port 1.5`. An oversized shutdown timeout could fire after just one millisecond.

**The correct behavior.** Both API and CLI inputs are validated before the cache is cleared or a child is spawned, and the child and the probe get the same validated port. The [contracts and tests](https://github.com/bhouston/node-prewarm/pull/84/files) cover the predicates and the rejection paths respectively.

## Why coverage stops here

The inventory counts named top-level functions in `src`. The formatter proofs leave process startup, socket waits and cache-directory access unchecked. The log message that calls `formatDuration` must supply a finite value between 0 and 2,147,483.647 seconds.
