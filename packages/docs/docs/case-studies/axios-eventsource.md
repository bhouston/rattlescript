---
title: 'axios-eventsource: 6 of 30 functions'
---

# axios-eventsource: 6 of 30 functions

[axios-eventsource](https://github.com/bhouston/axios-eventsource) reconnects an HTTP client when a stream of server-sent events ends. We added JSDoc contracts to its TypeScript source and followed the retry delay from a server message to the timer.

- **Verified** 6 of 30 functions (20%) across the client package.
- **Found** six reconnect bugs while reviewing the callers and testing the client. Five have fixes. The 0.0.18 review found one more in the handling of event IDs. The solver verified the helpers but did not produce counterexamples for these bugs.

## How it was integrated

The package uses its own `tsconfig.json`. The root `verify` script pins RattleScript 0.0.17. We repeated the project check with 0.0.18. To repeat the study, run these commands from the root of [the measured revision](https://github.com/bhouston/axios-eventsource/tree/71cc4b4207a3af42d2c1219378a397c0c918c752) with Node.js 26 and pnpm.

```sh
pnpm install --frozen-lockfile --ignore-scripts
npx --yes --package=@rattlescript/cli@0.0.18 rts check --project packages/axios-eventsource
pnpm exec vitest run packages/axios-eventsource/src
```

The check reported `6 verified, 0 diagnostics`. All 76 existing client tests passed. The [first upgrade](https://github.com/bhouston/axios-eventsource/pull/106/files) added the delay pair and strengthened the media type check. The [updated contracts](https://github.com/bhouston/axios-eventsource/pull/108/files) cover delay selection as well as individual retry steps.

| Function                   | What the contract guarantees                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reconnectDelays`          | The effective initial delay is nonnegative and no larger than the effective maximum, which fits the timer range.                                                               |
| `getNextDelay`             | A delay in range doubles up to the maximum.                                                                                                                                    |
| `timerDelay`               | Missing and `NaN` delays use a valid fallback. Other delays stay within the timer range, with valid values unchanged.                                                          |
| `retryLimitReached`        | An omitted limit permits another attempt. A specified limit stops retries when the failure count reaches it.                                                                   |
| `toParsedEvent`            | An event keeps its data, defaults a missing type to `message` and inherits the previous ID when its ID is absent.                                                              |
| `isEventStreamContentType` | The helper accepts `text/event-stream` with or without a semicolon suffix and rejects `application/json`. A match requires at least as many characters as `text/event-stream`. |

## Replaying a failed claim

Does each retry wait **strictly longer** until it reaches the maximum? We tried this stronger claim by inserting two lines after the existing `@requires` on `getNextDelay` in `packages/axios-eventsource/src/reconnect.ts`.

```text
 * @requires maxDelayMs === 100 && currentDelayMs < maxDelayMs
 * @ensures grows: result > currentDelayMs
```

The [replay command](../cli-guide.md) loads and runs the source file. Use it only on code you trust.

```sh
npx --yes --package=@rattlescript/cli@0.0.18 rts replay packages/axios-eventsource/src/reconnect.ts --json
```

The solver chose a current delay of 0 ms. Replay called `getNextDelay(0, 100)` and confirmed a result of 0. Doubling zero keeps it at zero. The original contract allows this, so the example refutes our stronger claim. It adds no bug to the count.

Selecting this file directly also checks two functions outside the six contracts. Replay skips their diagnostics about the intersection return type of `getReconnectConfig` and the `AbortSignal` parameter of `sleepWithAbort`. Restore the original comment before repeating the project check.

## What it found

### A block with just an ID is forgotten

**The contract.** A blank line ends a block of server-sent events. The [HTML dispatch algorithm](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation) updates the last event ID before deciding whether there is data to deliver. An ID on its own must therefore affect the next message and the next connection.

**The error.** Run this module from the measured revision with Node.js 26.

```js
import { parseSseStream } from './packages/axios-eventsource/src/parseSseStream.ts';

const stream = new Blob(['id: 42\n\ndata: hello\n\n']).stream();
for await (const event of parseSseStream(stream, {}, undefined, '7')) {
  console.log(event.lastEventId); // '7'
}
```

The [stream reader](https://github.com/bhouston/axios-eventsource/blob/71cc4b4207a3af42d2c1219378a397c0c918c752/packages/axios-eventsource/src/parseSseStream.ts) updates the saved ID only when the parser delivers a message. The first block contains no data, so `toParsedEvent` never sees `42`. An empty `id:` in a block of its own likewise fails to clear the saved ID.

**The correct behavior.** Deliver just one message, `hello`, with ID `42`. On reconnect, send `Last-Event-ID: 42`. We repeated the [client test](https://github.com/bhouston/axios-eventsource/blob/71cc4b4207a3af42d2c1219378a397c0c918c752/packages/axios-eventsource/src/index.test.ts#L438-L458) with a blank line after each ID. It received four empty IDs and sent no ID header on any request. The expected message IDs were `['42', '42', '', '']`. This bug is present at the measured revision.

### A 100 ms maximum becomes one second

**The contract.** When the caller supplies a valid maximum and omits the initial delay, the maximum should survive configuration unchanged. The first delay should be the shorter of one second and the maximum.

```ts
/**
 * @ensures initial !== undefined || result.initialDelayMs === Math.min(DEFAULT_RECONNECT_INITIAL_DELAY_MS, result.maxDelayMs)
 */
```

**The error.** With `reconnect: { maxDelayMs: 100 }`, the default initial delay of 1,000 ms raised the effective maximum to 1,000 ms. Both numbers still satisfied the earlier guarantee that the initial delay was at most the maximum. That guarantee alone allowed the bug.

**The correct behavior.** [PR #108](https://github.com/bhouston/axios-eventsource/pull/108/files) caps the default before choosing the effective maximum. With a server message of `retry: 5000`, the regression test observes retries at 100 and 200 ms. An explicitly supplied initial delay still takes precedence if the caller supplies two conflicting values.

### A five-second wait with a 100 ms maximum

**The contract.** The backoff helper assumes the current delay is already within the maximum. Where does the first delay come from?

```ts
/**
 * @requires currentDelayMs >= 0 && currentDelayMs <= maxDelayMs
 * @ensures result >= currentDelayMs && result <= maxDelayMs
 * @ensures result <= currentDelayMs * 2
 * @ensures result === maxDelayMs || result === currentDelayMs * 2
 */
export function getNextDelay(currentDelayMs: number, maxDelayMs: number): number {
  return Math.min(currentDelayMs * 2, maxDelayMs);
}
```

**The error.** A server sent `retry: 5000`. The client copied 5,000 ms into both the next wait and the base delay it restored after a successful connection. With a 100 ms maximum, a test advanced the clock by 100 ms and saw only the original request. These two lines explain why the helper passed verification.

```ts
await sleepWithAbort(reconnectDelay, this._abortController.signal);
reconnectDelay = getNextDelay(reconnectDelay, reconnect.maxDelayMs);
```

**The correct behavior.** [PR #89](https://github.com/bhouston/axios-eventsource/pull/89) caps the server value before storing it. The test sees requests at 0, 100 and 200 ms, even though the second response supplies no new delay.

### A one-second delay collapses to one millisecond

**The contract.** A configured delay must fit a timer. These clauses from `timerDelay` also specify what to use when the option is absent or `NaN`.

```ts
/**
 * @requires fallback >= 0 && fallback <= MAX_TIMER_MS
 * @ensures result >= 0 && result <= MAX_TIMER_MS
 * @ensures (ms !== undefined && !Number.isNaN(ms)) || result === fallback
 */
```

**The error.** With an initial delay of 1,000 ms and `maxDelayMs: NaN`, the next delay was `Math.min(2000, NaN)`. Node.js warned that the timeout was `NaN` and scheduled it for 1 ms. An infinite or overflowing delay could also cause an immediate retry.

**The correct behavior.** [PR #101](https://github.com/bhouston/axios-eventsource/pull/101) uses the default maximum of 30,000 ms for `NaN`, so the next delay is 2,000 ms. It clamps delays to the range from zero to 2,147,483,647 ms.

### A reconnect forgets which event came last

**The contract.** An omitted ID inherits the last one. An explicit empty ID clears it. The later contract on `toParsedEvent` makes that distinction precise.

```ts
/** @ensures result.lastEventId === (event.id === undefined ? previousId : event.id) */
```

**The error.** The first stream supplied ID `42`. The second delivered an event without an ID. Its parser started with an empty string, so the third request lost the `Last-Event-ID` header the server needed to resume.

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) starts each parser with the saved ID. The regression test follows four connections. An event without an ID keeps `42`, then an explicit `id:` clears it for the fourth request.

### Each completed wait leaves an abort listener behind

**The contract.** After a retry wait finishes, the signal should have no listener left from that wait. We checked this lifetime requirement with a runtime test.

**The error.** Five waits on one signal left five listeners. The signal removed each listener only if it fired. When the timer expired first, the listener stayed attached.

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) clears the timer and removes the listener on either completion path. The test counts listeners after each wait.

## Where the contracts and fixes are

[PR #91](https://github.com/bhouston/axios-eventsource/pull/91) added the backoff contract and CI check. [PR #101](https://github.com/bhouston/axios-eventsource/pull/101) added the timer contract. [PR #102](https://github.com/bhouston/axios-eventsource/pull/102) extended verification to event parsing, retry limits and media types. The five earlier fixes and their regression tests landed in the project.

## Limits of this study

The caller of `getNextDelay` still has an unchecked precondition. A proof about a delay cannot tell us when the client starts a timer. A proof about `previousId` cannot tell us which ID the caller passed. The tests exercise both sides of those calls.
