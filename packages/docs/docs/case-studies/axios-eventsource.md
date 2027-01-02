---
title: Formal Verification of axios-eventsource
sidebar_label: axios-eventsource
---

# Formal Verification of axios-eventsource

[axios-eventsource](https://github.com/bhouston/axios-eventsource) reconnects an HTTP client when a stream of server-sent events ends, tracking the last event ID and the wait before each reconnect. We verified contracts on **7 of 30 functions** and found that reconnect delays, event IDs, abort listeners and authentication were mishandled.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 7 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    3 |                 4 |                 4 |              0 |     3 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/axios-eventsource.git
cd axios-eventsource
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/axios-eventsource/pull/128) run this command on pull requests and verify 7 functions.

## Example contract

If the caller omits the initial reconnect delay, the client should wait one second or the configured maximum, whichever is shorter. Supplying an explicit delay makes the first part of the `||` true, so this clause applies only to the default.

```ts
/**
 * @ensures initial !== undefined || result.initialDelayMs === Math.min(DEFAULT_RECONNECT_INITIAL_DELAY_MS, result.maxDelayMs)
 */
```

## Bugs found

| Bug                                                                                                                                                              | Affected           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **An event ID without data is forgotten.** The reconnect resumes from an older event. The [fix](https://github.com/bhouston/axios-eventsource/pull/122) is open. | `axiosEventSource` |
| **An event without an ID clears the saved one.** The next reconnect cannot resume.                                                                               | `axiosEventSource` |
| **A malformed ID erases a valid one.** The fault was in the parser that the project depends on.                                                                  | `axiosEventSource` |
| **A short maximum delay is raised to one second.** This happens when no initial delay is given.                                                                  | `axiosEventSource` |
| **The server can exceed the maximum delay.** A `retry` field bypasses the limit.                                                                                 | `axiosEventSource` |
| **An invalid delay retries at once.** `NaN`, infinite and oversized delays become about one millisecond.                                                         | `axiosEventSource` |
| **Each completed wait leaves an abort listener behind.**                                                                                                         | `axiosEventSource` |
| **Credentials outside ASCII fail.** The bytes sent also differ between runtimes.                                                                                 | `axiosEventSource` |

### A block with just an ID is forgotten

**The contract.** A blank line ends a block of server-sent events. The [HTML dispatch algorithm](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation) updates the last event ID before deciding whether there is data to deliver. An ID on its own must therefore affect the next message and the next connection.

**The error.** With Node.js 26, the [client](https://github.com/bhouston/axios-eventsource/tree/main) kept the old event ID.

```js
import { parseSseStream } from './packages/axios-eventsource/src/parseSseStream.ts';

const stream = new Blob(['id: 42\n\ndata: hello\n\n']).stream();
for await (const event of parseSseStream(stream, {}, undefined, '7')) {
  console.log(event.lastEventId); // '7'
}
```

The [stream reader](https://github.com/bhouston/axios-eventsource/blob/main/packages/axios-eventsource/src/parseSseStream.ts) updated the saved ID only when the parser delivered a message. The first block contains no data, so `toParsedEvent` never sees `42`. An empty `id:` in a block of its own likewise fails to clear the saved ID. The contract on event conversion only covers messages the parser delivers.

**The correct behavior.** Deliver just one message, `hello`, with ID `42`. On reconnect, send `Last-Event-ID: 42`. The client instead sent no ID header. [Issue 113](https://github.com/bhouston/axios-eventsource/issues/113) tracks this.

### A 100 ms maximum becomes one second

**The contract.** When the caller supplies a valid maximum and omits the initial delay, the maximum should survive configuration unchanged. The first delay should be the shorter of one second and the maximum.

**The error.** With `reconnect: { maxDelayMs: 100 }`, the default initial delay of 1,000 ms raised the effective maximum to 1,000 ms. Both numbers still satisfied the guarantee that the initial delay was at most the maximum. That guarantee alone allowed the bug.

**The correct behavior.** [PR #108](https://github.com/bhouston/axios-eventsource/pull/108/files) caps the default before choosing the effective maximum. With a server message of `retry: 5000`, the client retries at 100 and 200 ms. An explicitly supplied initial delay still takes precedence if the caller supplies two conflicting values.

### A five-second wait with a 100 ms maximum

**The contract.** The backoff helper assumes the current delay is already within the maximum.

**The error.** A server sent `retry: 5000`. The client copied 5,000 ms into both the next wait and the base delay it restored after a successful connection. A 100 ms maximum still allowed a five-second wait.

```ts
await sleepWithAbort(reconnectDelay, this._abortController.signal);
reconnectDelay = getNextDelay(reconnectDelay, reconnect.maxDelayMs);
```

**The correct behavior.** [PR #89](https://github.com/bhouston/axios-eventsource/pull/89) caps the server value before storing it. The client makes requests at 0, 100 and 200 ms, even though the second response supplies no new delay.

### A one-second delay collapses to one millisecond

**The contract.** A configured delay must fit a timer. The contract on `timerDelay` also specifies what to use when the option is absent or `NaN`.

**The error.** With an initial delay of 1,000 ms and `maxDelayMs: NaN`, the next delay was `Math.min(2000, NaN)`. Node.js warned that the timeout was `NaN` and scheduled it for 1 ms. An infinite or overflowing delay could also cause an immediate retry.

**The correct behavior.** [PR #101](https://github.com/bhouston/axios-eventsource/pull/101) uses the default maximum of 30,000 ms for `NaN`, so the next delay is 2,000 ms. It clamps delays to the range from zero to 2,147,483,647 ms.

### A reconnect forgets which event came last

**The contract.** An omitted ID inherits the last one. An explicit empty ID clears it. The contract on `toParsedEvent` makes that distinction precise.

```ts
/** @ensures result.lastEventId === (event.id === undefined ? previousId : event.id) */
```

**The error.** The first stream supplied ID `42`. The second delivered an event without an ID. Its parser started with an empty string, so the third request lost the `Last-Event-ID` header the server needed to resume.

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) starts each parser with the saved ID. An event without an ID keeps `42`, then an explicit `id:` clears it for the fourth request.

### A malformed ID erased a valid ID

**The error.** Starting with event ID `42`, we split a block containing `id: 7`, a second ID containing U+0000 and a data line across chunks. The event inherited `42` instead of `7`. The invalid field also undid an explicit reset.

**The correct behavior.** The event gets ID `7`. The [regression test and parser upgrade](https://github.com/bhouston/axios-eventsource/pull/112/files) cover both cases.

### Each completed wait leaves an abort listener behind

**The contract.** After a retry wait finishes, the signal should have no listener left from that wait.

**The error.** Five waits on one signal left five listeners. The signal removed each listener only if it fired. When the timer expired first, the listener stayed attached.

**The correct behavior.** [PR #96](https://github.com/bhouston/axios-eventsource/pull/96) clears the timer and removes the listener on either completion path.

### Credentials differed across runtimes

**The error.** [Basic authentication](https://github.com/bhouston/axios-eventsource/pull/105/files) failed for Unicode credentials. Passing `demo:⚡` directly to `btoa` threw, and `démo:secret` produced different bytes depending on which encoder ran.

**The correct behavior.** The client encodes credentials as UTF-8 before Base64 conversion.

## An invalid encoding locked the stream

An invalid encoding made the decoder constructor throw after the client had locked the response stream. The caller could no longer acquire a reader. Only code that holds the response body can see this, so we do not count it as a bug.

The client [constructs the decoder](https://github.com/bhouston/axios-eventsource/pull/100/files) before taking the lock and releases the reader in a `finally` block.

## Why coverage stops here

The client is a class that extends `EventTarget` and overrides `addEventListener` and `removeEventListener`. VerifyScript refuses every member of such a class, so support for these overrides would extend coverage the most. In a copy without the overrides, five accessors, such as `readyState` and `url`, can be checked.

The loop that reconnects is an async function inside the method `_start`. It carries the delay and the last event ID between attempts and stays unchecked, as does the body of the parser. VerifyScript can check [async generators of scalar values and their consumers](../supported/async.md#async-generators), but these events are objects.

The table lists all 23 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                         | Functions | Example                           | Issue                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members of `AxiosEventSource`, which extends `EventTarget` and overrides two of its methods. Some of them also use an `AbortController` in a field | 13        | `AxiosEventSource.close`          | [#2828](https://github.com/bhouston/verifyscript/issues/2828), [#2942](https://github.com/bhouston/verifyscript/issues/2942)                                                                                                                               |
| Async functions with an object as the result or an `AbortSignal` as a parameter, and `await` of a new promise                                      | 2         | `resolveAuthHeaders`              | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                |
| An async generator that yields objects. It also reads and decodes a stream                                                                         | 1         | `parseSseStream`                  | [#2290](https://github.com/bhouston/verifyscript/issues/2290), [#2943](https://github.com/bhouston/verifyscript/issues/2943)                                                                                                                               |
| `typeof btoa === 'function'`, `btoa`, `TextEncoder` and `Buffer.from`                                                                              | 1         | `toBase64`                        | [#2290](https://github.com/bhouston/verifyscript/issues/2290), [#2714](https://github.com/bhouston/verifyscript/issues/2714), [#2861](https://github.com/bhouston/verifyscript/issues/2861), [#2868](https://github.com/bhouston/verifyscript/issues/2868) |
| `new URL(text)` and its fields                                                                                                                     | 1         | `getOrigin`                       | [#2448](https://github.com/bhouston/verifyscript/issues/2448)                                                                                                                                                                                              |
| A cast of an object to another object type                                                                                                         | 1         | `getResponseUrl`                  | [#2944](https://github.com/bhouston/verifyscript/issues/2944)                                                                                                                                                                                              |
| A field whose name is no identifier, such as `content-type`                                                                                        | 1         | `isEventStreamResponse`           | [#2866](https://github.com/bhouston/verifyscript/issues/2866)                                                                                                                                                                                              |
| A parameter that is a boolean or an object                                                                                                         | 1         | `isSchemaAddEventListenerOptions` | [#2456](https://github.com/bhouston/verifyscript/issues/2456)                                                                                                                                                                                              |
| A property of an unknown value after a cast                                                                                                        | 1         | `isAxiosInstance`                 | [#2460](https://github.com/bhouston/verifyscript/issues/2460)                                                                                                                                                                                              |
| An arrow function whose constant has a type with overloads                                                                                         | 1         | `axiosEventSource`                | [#2726](https://github.com/bhouston/verifyscript/issues/2726)                                                                                                                                                                                              |

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/axios-eventsource/pull/108/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/axios-eventsource`.

The [reconnect configuration contract](https://github.com/bhouston/axios-eventsource/pull/115/files) checks the final object for both finite and unlimited retry policies. It orders the delays between zero and the timer limit and preserves a supplied retry count, including zero.

## What the contracts guarantee

We checked five [contracts](https://github.com/bhouston/axios-eventsource/blob/main/packages/axios-eventsource/src/reconnect.ts) on the same reconnect helpers. With no options, the first delay is 1,000 ms and the maximum is 30,000 ms. The retry limit stays undefined exactly when the caller omits it or supplies `undefined`. A valid maximum takes effect unless the initial delay is larger. A missing or `NaN` maximum uses the same rule with 30,000 ms. Each backoff step doubles the delay up to the effective maximum.

## Scope

The total counts the functions, methods and accessors in `packages/axios-eventsource/src`. It leaves out constructors, callbacks and functions inside other functions.

The review flags the reconnect loop’s call to [`getNextDelay`](https://github.com/bhouston/axios-eventsource/blob/main/packages/axios-eventsource/src/index.ts#L407). The proof assumes the current delay lies between zero and the maximum. The loop must maintain those bounds across retries.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 7 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 3 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
