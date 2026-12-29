---
title: Verifying axios-eventsource with VerifyScript
sidebar_label: axios-eventsource
---

# Verifying axios-eventsource with VerifyScript

[axios-eventsource](https://github.com/bhouston/axios-eventsource) reconnects an HTTP client when a stream of server-sent events ends. It tracks the last event ID and decides how long to wait before reconnecting.

We added and verified contracts on **6 of 30 functions**. VerifyScript checks the order and limits of reconnect delays. A successful media type match also implies enough input characters for `text/event-stream`.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/axios-eventsource`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/axios-eventsource/pull/108/files) for the implementation.

| Function                   | What the contract guarantees                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reconnectDelays`          | The effective initial delay is nonnegative and no larger than the effective maximum, which fits the timer range.                                                               |
| `getNextDelay`             | A delay in range doubles up to the maximum.                                                                                                                                    |
| `timerDelay`               | Missing and `NaN` delays use a valid fallback. Other delays stay within the timer range, with valid values unchanged.                                                          |
| `retryLimitReached`        | An omitted limit permits another attempt. A specified limit stops retries when the failure count reaches it.                                                                   |
| `toParsedEvent`            | An event keeps its data, defaults a missing type to `message` and inherits the previous ID when its ID is absent.                                                              |
| `isEventStreamContentType` | The helper accepts `text/event-stream` with or without a semicolon suffix and rejects `application/json`. A match requires at least as many characters as `text/event-stream`. |

## Bugs found

### A block with just an ID is forgotten

**The contract.** A blank line ends a block of server-sent events. The [HTML dispatch algorithm](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation) updates the last event ID before deciding whether there is data to deliver. An ID on its own must therefore affect the next message and the next connection.

**The error.** With Node.js 26, the [affected client](https://github.com/bhouston/axios-eventsource/tree/71cc4b4207a3af42d2c1219378a397c0c918c752) kept the old event ID.

```js
import { parseSseStream } from './packages/axios-eventsource/src/parseSseStream.ts';

const stream = new Blob(['id: 42\n\ndata: hello\n\n']).stream();
for await (const event of parseSseStream(stream, {}, undefined, '7')) {
  console.log(event.lastEventId); // '7'
}
```

The [stream reader](https://github.com/bhouston/axios-eventsource/blob/71cc4b4207a3af42d2c1219378a397c0c918c752/packages/axios-eventsource/src/parseSseStream.ts) updates the saved ID only when the parser delivers a message. The first block contains no data, so `toParsedEvent` never sees `42`. An empty `id:` in a block of its own likewise fails to clear the saved ID.

**The correct behavior.** Deliver just one message, `hello`, with ID `42`. On reconnect, send `Last-Event-ID: 42`. The client instead sent no ID header.

### A 100 ms maximum becomes one second

**The contract.** When the caller supplies a valid maximum and omits the initial delay, the maximum should survive configuration unchanged. The first delay should be the shorter of one second and the maximum.

```ts
/**
 * @ensures initial !== undefined || result.initialDelayMs === Math.min(DEFAULT_RECONNECT_INITIAL_DELAY_MS, result.maxDelayMs)
 */
```

**The error.** With `reconnect: { maxDelayMs: 100 }`, the default initial delay of 1,000 ms raised the effective maximum to 1,000 ms. Both numbers still satisfied the earlier guarantee that the initial delay was at most the maximum. That guarantee alone allowed the bug.

**The correct behavior.** [PR #108](https://github.com/bhouston/axios-eventsource/pull/108/files) caps the default before choosing the effective maximum. With a server message of `retry: 5000`, the client retries at 100 and 200 ms. An explicitly supplied initial delay still takes precedence if the caller supplies two conflicting values.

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

**The error.** A server sent `retry: 5000`. The client copied 5,000 ms into both the next wait and the base delay it restored after a successful connection. A 100 ms maximum still allowed a five-second wait.

```ts
await sleepWithAbort(reconnectDelay, this._abortController.signal);
reconnectDelay = getNextDelay(reconnectDelay, reconnect.maxDelayMs);
```

**The correct behavior.** [PR #89](https://github.com/bhouston/axios-eventsource/pull/89) caps the server value before storing it. The client makes requests at 0, 100 and 200 ms, even though the second response supplies no new delay.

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

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) starts each parser with the saved ID. An event without an ID keeps `42`, then an explicit `id:` clears it for the fourth request.

### Each completed wait leaves an abort listener behind

**The contract.** After a retry wait finishes, the signal should have no listener left from that wait.

**The error.** Five waits on one signal left five listeners. The signal removed each listener only if it fired. When the timer expired first, the listener stayed attached.

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) clears the timer and removes the listener on either completion path.

### An invalid encoding locks the stream

**Error.** An invalid encoding made the decoder constructor throw after the client had locked the response stream. The caller could no longer acquire a reader.

**Correction.** [Construct the decoder](https://github.com/bhouston/axios-eventsource/pull/100/files) before taking the lock and release the reader in a `finally` block.

### Credentials differed across runtimes

[Basic authentication](https://github.com/bhouston/axios-eventsource/pull/105/files) failed for Unicode credentials. Passing `demo:⚡` directly to `btoa` threw, and `démo:secret` produced different bytes depending on which encoder ran. The client now encodes credentials as UTF-8 before Base64 conversion.

## Limits to further coverage

Verifying the whole reconnect loop also requires reasoning about [asynchronous calls](https://github.com/bhouston/verifyscript/issues/1091) and the values passed between attempts.
