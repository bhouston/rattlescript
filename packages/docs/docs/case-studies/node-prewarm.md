---
title: Formal Verification of node-prewarm
sidebar_label: node-prewarm
---

# Formal Verification of node-prewarm

[node-prewarm](https://github.com/bhouston/node-prewarm) warms up Node’s compile cache by starting an application, waiting for it to accept connections and shutting it down. We verified contracts on **8 of 19 functions** and found that the probe could use the wrong port or hang past the listen timeout.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 8 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    2 |                 6 |                 5 |              0 |     3 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/node-prewarm.git
cd node-prewarm
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/node-prewarm/pull/100) run this command on pull requests and verify 8 functions.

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

Most of the other functions start a process, wait for a socket, read the cache directory or parse the command line. Contracts for these functions of Node.js would extend coverage the most. The [Node contract pack](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/node/README.md#functions-that-you-import) lets `fs.existsSync` return either boolean on each call, because a later read can fail even if the path existed. The scan of the cache also needs a proof that the recursion ends.

The proofs of the formatters check which `toFixed` call supplies the text. VerifyScript can prove [exact digits for constants](../strings.md#convert-numbers-to-strings), while the digits for other inputs, and even their number, remain unspecified ([#2949](https://github.com/bhouston/verifyscript/issues/2949)).

The table lists all 11 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                 | Functions | Example            | Issue                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions of Node.js that read directories, remove files or open sockets                   | 3         | `getDirectorySize` | [#1422](https://github.com/bhouston/verifyscript/issues/1422), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                |
| Calls of yargs and clidoc, which have no contracts                                         | 3         | `parseArgv`        | [By design](../contracts.md#contracts-of-packages)                                                                                                                                          |
| Fields of `process`, also imported from `node:process`, and `import.meta`                  | 2         | `checkNodeVersion` | [#2627](https://github.com/bhouston/verifyscript/issues/2627), [#2947](https://github.com/bhouston/verifyscript/issues/2947), [#2948](https://github.com/bhouston/verifyscript/issues/2948) |
| Async functions with an object as the result, or an object of functions as a default value | 2         | `prewarm`          | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2647](https://github.com/bhouston/verifyscript/issues/2647)                                                                |
| A new promise as the result                                                                | 1         | `delay`            | [#2705](https://github.com/bhouston/verifyscript/issues/2705)                                                                                                                               |

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/node-prewarm/pull/86/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against the root TypeScript project.

## What the contracts guarantee

The [contracts](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts) show that an accepted timeout stays positive and within 2,147,483,647 ms after conversion. They also check how the formatters choose precision and assemble the result.

- For byte counts with magnitude below 1,024, the formatter uses the sign, the absolute value formatted with `toFixed(0)` and the suffix ` B`. The loop invariant uses `Object.is` to distinguish positive and negative zero.
- For durations of at least one second that round to less than a minute, the formatter uses one decimal place below ten seconds and zero decimal places otherwise, followed by `s`.

## Scope

The total counts the named top-level functions in `src`. It leaves out callbacks and functions inside other functions.

The review flags nine uses outside verified code. For example, the log message calls [`formatDuration`](https://github.com/bhouston/node-prewarm/blob/main/src/prewarm.ts#L349), whose contract assumes a finite duration between 0 and 2,147,483.647 seconds.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 8 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 2 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
