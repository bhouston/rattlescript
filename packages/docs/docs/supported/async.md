---
title: Async functions
sidebar_label: Async functions
---

# Async functions

## Promises and `await`

For an `async` function, write the postcondition for the value you get after `await`. VerifyScript treats a rejection as a `throw`.

```ts
/** @ensures result >= 0n */
export async function balance(p: Promise<bigint>): Promise<bigint> {
  const raw = await p;
  return raw > 0n ? raw : 0n;
}
```

```text
✓ balance
  May throw. Its postconditions hold whenever it returns
```

In a JavaScript file, declare the types with `@param {Promise<bigint>} p` and `@returns {Promise<bigint>}`. A top-level `const balance = async (p: Promise<bigint>): Promise<bigint> => ...` is checked in the same way, also with [a type on the constant](functions.md#arrow-functions-with-a-type-on-the-constant).

- A standalone async function with scalar parameters may take one additional input. It can test an `AbortSignal` with `if (signal.aborted)`, call a parameter of type `(name: string) => Promise<void>` with `await wait(name);`, or leave a `string | Uint8Array` parameter unused. A signal can give different answers and a callback can reject. Other checked functions cannot call a function using this support.

- `await p` gives any value of the type of the promise. Each `await` gives a value of its own, also two of the same parameter. Await once and keep the value in a `const`.
- A rejected promise throws at the `await`. A `try` around it reaches its `catch` and `finally`, and the function is listed as one that [may throw](statements.md#functions-that-throw).
- `await f(x)` is a call. The caller must meet the `@requires` of the async function `f` and learns its `@ensures` about the value. If `f` can throw, so can the `await`. `f` can also be a function with `@trusted` or of a package that [gives a promise](../contracts.md#a-function-that-gives-a-promise).
- A direct call returning a scalar can have a name, as in `const p = f(x); return await p;`. The same block must await it once, as a statement, a return value or the initializer of one local. The call and the wait have the same checks as `await f(x)`, including rejection in a `try` block. Other constants can be between the two, as in `const p = f(x); const y = x + 1n; const v = await p;`. Such a constant and the arguments of the call can use only literals, scalar locals and parameters with `+`, `-`, `*`, comparisons, `!`, `&&`, `||` and `? :`. Read a field or divide before the call.
- `return p` and `return f(x)` behave like `return await`.
- `await x` of a number, a bigint, a boolean, a string, `null` or `undefined` gives `x`.
- `Promise<bigint[]>` is a result type if the function makes the array itself, and `const ys = await f(n)` gives the caller an array that nothing else can change.
- [`Promise.all`](#promiseall) waits for several calls.

**Limits.**

- In a `try` statement, `return p` and `return f(x)` are rejected, because JavaScript leaves the block before the promise settles and no `catch` sees a rejection. Write `return await p` there.
- An object, a `Map`, a `Set`, a `Date` or a `readonly` array as the result is rejected.
- Rejected are a local promise that escapes or is left unobserved, a call without `await`, `p.then(...)`, `Promise.race`, `Promise.any`, `Promise.allSettled`, `new Promise` outside the [socket probe](#socket-probes) below, thenables, a promise that can be `null`, a call of a function that takes a promise, and `await` in a loop condition.
- Loops need a measure as in any function. VerifyScript does not prove that a promise ever settles, so a function that waits forever is outside the model.
- Not checked: async functions inside a function, `await` at the top level of a module, async functions in `.vts` files, and overloads of an async function.
- [`--checked-exports`](../jsdoc.md#check-calls-at-run-time) reports an exported async function as an error, and `--gen-tests` writes no test for one.

## Socket probes

An awaited promise can report whether a [Node socket](https://nodejs.org/api/net.html#netcreateconnectionport-host-connectlistener) connected before a deadline.

```ts
import net from 'node:net';

/**
 * @requires 0 <= ms && ms <= 2147483647
 * @ensures !result || (ms !== 0 && deadline > 0)
 */
export async function probe(port: number, host: string, ms: number, deadline: number): Promise<boolean> {
  if (ms === 0) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const socket = net.createConnection(port, host);
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, ms);
      socket.once('connect', () => {
        clearTimeout(timer);
        if (performance.now() < deadline) {
          socket.end();
          resolve(true);
        } else {
          socket.destroy();
          resolve(false);
        }
      });
      socket.once('error', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      });
    });
  } catch {
    return false;
  }
}
```

Use one local socket, one timer and one listener each for `connect` and `error`. A handler can clear the timer, call `end()` or `destroy()`, and resolve with a boolean literal. It can test `performance.now() < deadline` with a numeric deadline parameter. The clock is nonnegative. No ordering of samples or punctual timer delivery is assumed. The first resolution wins. A synchronous setup failure can reach the catch block, and the promise can stay pending. The proof concerns the result, with no guarantee about when resources are released. Handlers that change captured state or pass the socket to another function remain unsupported.

## Bounded async iteration

Use a required `AsyncIterable<T>` parameter with `number`, `bigint`, `boolean` or `string` elements. The consumer needs a bound even if the producer promises to finish. Here the loop processes at most three events.

```ts
/** @ensures result >= 0n */
export async function collect(events: AsyncIterable<bigint>): Promise<bigint> {
  let total = 0n;
  let left = 3n;
  /** @invariant total >= 0n && left >= 0n
   * @decreases left */
  for await (const event of events) {
    left--;
    if (event > 0n) total += event;
    if (left <= 0n) break;
  }
  return total;
}
```

Each request can reject, finish or yield any scalar of the declared type. Each wait forgets shared fields and elements, including the first request and the one that reports completion. A `continue` requests another value. A `break` or early return can await cleanup and see another rejection. As with direct awaits, progress assumes that each awaited operation eventually settles.

This checks the consumer alone. Calls to a function taking an iterator and a nested async reconnect handler are unsupported.

## Async generators

A synchronous TypeScript `function*` with an explicit `Generator<T>` result checks each yield in the same way. A loop still needs to terminate. For example, `for (let i = 0; i < n; i++) yield i;` needs an upper bound on `n` that keeps the increment safe.

A top-level `async function*` can supply such a loop. Its `@ensures` describes each value that it yields, and `result` is that value. The loop calls it directly and learns the guarantee about each value.

```ts
/** @requires first > 0n
 * @ensures result >= first */
export async function* steps(first: bigint): AsyncGenerator<bigint> {
  yield first;
  yield first + 1n;
}

/** @ensures result >= 0n */
export async function sum(): Promise<bigint> {
  let total = 0n;
  let left = 3n;
  /** @invariant total >= 0n && left >= 0n
   * @decreases left */
  for await (const step of steps(1n)) {
    left--;
    total += step;
    if (left <= 0n) break;
  }
  return total;
}
```

- Every `yield` must meet the `@ensures`, also one in a `finally` or a `catch`. A `finally` cannot take back a value that the consumer has.
- After a `yield`, the consumer can ask for the next value, stop, which runs each `finally` around the `yield`, or throw an error there. All three are checked.
- The loop evaluates the arguments once, before the first step, and they must meet the `@requires`.
- The consumer learns nothing about the number or the order of the values, and nothing when the generator ends. It needs its own bound. Each step can reject, and so can the cleanup after a `break` or a `return`.
- Each step and the cleanup forget shared fields and elements of the consumer.

**Termination.** Every loop of the generator needs a measure, so a generator that never ends is rejected. The proof assumes that each promise that the generator awaits settles. Then each step and the cleanup settle too. A pending promise can block the consumer forever, whatever its bound is.

**Limits.**

- The result type is `AsyncGenerator<T>`, `AsyncIterableIterator<T>` or `AsyncIterable<T>`, where `T` is `number`, `bigint`, `boolean`, `string` or a record of these types. Yield each record as a fresh literal in field order. A parameter can only be a number, a bigint, a boolean or a string. So the body of `parseSseStream` in [axios-eventsource](../case-studies/axios-eventsource.md), which reads a stream, is unsupported.
- `yield x;` is a statement of its own. The value of a `yield`, `yield*` and `return x` are rejected.
- Only `for await (const x of steps(...))` can call a generator, and only for an async generator of scalars. A generator in a local, as an argument or in a method of a class is rejected, and so is a call of `next`.
- Generators inside a function, in a class, with `@trusted` or with type parameters are rejected.

## Promise.all

`await Promise.all([...])` waits for calls of checked async functions, promise parameters and values that are not objects. Name each value, or write the `await` as a statement. `await Promise.all(xs.map((x) => f(x)))` calls `f` for each element and gives a new array.

```ts
/** @requires cents >= 0n
 * @ensures result >= cents */
async function withFee(cents: bigint): Promise<bigint> {
  return cents + 5n;
}

/** @requires a >= 0n && b >= 0n
 * @ensures result >= a + b */
export async function total(a: bigint, b: bigint): Promise<bigint> {
  const [x, y] = await Promise.all([withFee(a), withFee(b)]);
  return x + y;
}

/** @requires prices.every((p) => p >= 0n)
 * @ensures result.length === old(prices.length) */
export async function all(prices: readonly bigint[]): Promise<bigint[]> {
  return Promise.all(prices.map((p) => withFee(p)));
}
```

- The values keep the order of the calls, whichever is done first. The array of a `map` has the length that `xs` had at the call.
- Every call starts before one is done, so the `@requires` of each call has to hold without the `@ensures` of the others. `Promise.all([positive(x), needsPositive(x)])` is rejected if only the first call shows that `x` is positive.
- If one call is rejected, the others go on. A `catch` learns neither which one it was nor that the others are done.

**Limits.**

- For a `map`, only the `@ensures` of `f` is known about each value, and `f` cannot return an array.
- Rejected forms: the result of an array literal as one array, `let`, a rest or a default in the pattern, a spread, `xs.map(f)`, an `async` arrow function as the callback, and an array of promises with a name.

## What other code can change

Other code runs while a function waits, so after each `await`, also `await 1` or `await Promise.all([])`, the check knows nothing about the fields and elements of the objects that the function got from its caller. This holds for a branch, a loop, a `catch` and a `finally` too.

```ts
/** @ensures result >= 0n */
async function load(x: bigint): Promise<bigint> {
  return x < 0n ? 0n : x;
}

/** @ensures result === old(o.balance) */
export async function before(o: { balance: bigint }): Promise<bigint> {
  const balance = o.balance;
  await load(1n);
  return balance; // o.balance can have another value here
}
```

- Read what you need into constants. A check such as `if (o.x === null) return 0n;` or `if (s.kind === 'circle')` says nothing about `o.x` or `s.kind` after an `await`. Read the field into a `const` first, or repeat the check.
- A postcondition reads an object in `old(...)`, as in `old(o.balance)`, which gives the values at the call, because more code can run before the caller goes on.
- A parameter can be a number, a bigint, a boolean or a string, a promise of one, an object with fields, an array, a `Map`, a `Set` or a value of type `unknown`. All of them except a promise can be `null` or `undefined`, and after an `await` the check still knows whether there is a value.
- A function can pass an instance of a class or a built-in object such as `Request` or `CryptoKey` to a function whose contract does not mention it, as in `await amount(c)`. This also works in `Promise.all` and in synchronous functions.
- For a value of type `unknown`, the check still knows a scalar and what `typeof x` gives after an `await`. Parse the value with a [Zod schema](../contracts.md#zod-schemas) to use its fields, as in `async (x: unknown) => S.parse(x).q`.
- Arrays, `Map`s and `Set`s that the function makes stay as they are, and so does the result of a parse with a Zod schema, with the objects and arrays in it. To loop over an array of the caller with an `await` in the body, copy it first, as in `const ys = [...xs]`.
- A `@trusted` function or a function of a package that gets one of these values, or a part of one, is trusted not to change it, neither during the call nor later.
- A function can change a field of a [plain object](../vts/records.md#change-a-record) before and after an `await`. In `a.balance = await load()`, the write happens after the wait. A compound assignment such as `a.child.balance += await load()` keeps both the original child and its balance before starting `load()`, and replacing `a.child` during the wait does not redirect the write.
- A function can write to a required array parameter or a required array field of a [mutable record](../vts/records.md#change-a-record) that holds `number`, `bigint`, `boolean` or `string` values. Use `xs[i] = x` with an index inside the array, or `xs.push(x)` with `xs.length < 4294967295`. Check the length again after each `await`.
- [Async methods of a class](../classes/rules.md#async-methods) can change the object.

The `await` below forgets even the value just written to `a.balance`, so the function reads the current balance when it resumes.

```ts
/** @ensures result === old(a.balance) */
export async function deposit(a: { balance: bigint }, p: Promise<bigint>): Promise<bigint> {
  const before = a.balance;
  a.balance = 0n;
  const amount = await p;
  a.balance += amount;
  return before;
}
```

**Limits.**

- A `Date`, functions, type parameters and values of type `any` are rejected as parameters.
- A caller that passes an instance on cannot read `c.id` or assign to `c`.
- Nothing that can change in an `unknown` value is known after an `await`, such as the `length` of an array or the time of a `Date`.
- Elements of arrays, `Map`s and `Set`s that the function makes must be numbers, bigints, booleans or strings.
- Await each call that changes an object separately. It can change the arguments of a later call in `Promise.all` before that call starts.
- An async function that changes an object or array cannot also take a `Map` or a `Set`, use `Promise.all` or rely on numeric refinements of shared fields and elements. Use one element type for arrays that can change.
- The caller's `Map`s and `Set`s can only be read. Build a new collection to make changes.
- A local such as `const item = items[i]` or `const { x } = o` is rejected if an `await` or a `return Promise.all(...)` follows in its scope. Write `const x = items[i].x`.
- In a function that gets an object, `await` is a statement of its own: `await f(x);`, `const v = await f(x);`, `v = await f(x);` or `return await f(x);`. In another place of an expression, it is rejected.
- After an `await`, a field or element of a type such as `int` or `uint8` cannot be read, because TypeScript lets other code store any number there. Read it into a `const` before the first `await`.

## Test promise order

A search box can show an old result when the older request finishes last. Test this in Node with `@verifyscript/core`. Save the following as `search.mjs` and run `node search.mjs`.

```js
import { findPromiseCounterexample, replayPromises } from '@verifyscript/core';

const search = async (schedule) => {
  let displayed;
  const load = (id) =>
    schedule(id, Promise.resolve(id)).then((value) => {
      displayed = value;
    });
  await Promise.all([load('old'), load('new')]);
  return displayed === 'new';
};

const result = await findPromiseCounterexample(search);
if (result.status === 'failed') {
  console.log(result.trace);
  console.log(await replayPromises(search, result.trace));
}
```

Delivery in registration order passes. The reverse order `['new', 'old']` fails. To fix it, remember the latest request ID when starting each request and assign `displayed` only if its ID is still current. Replay the recorded order against the fix and check that both orders pass.

Use trusted callbacks and create fresh state for each attempt. Register a single batch with distinct labels before the first `await`. Await the returned wrappers. The scheduler delays delivery of fulfilled values and rejections. Underlying operations, external I/O, timers and other promises still run independently.

With more than two tasks the search tries seeded permutations after the first two orders. The defaults are seed 114, at most 100 runs, 32 tasks per attempt and 5 seconds for the whole search. `timeout` reports only the labels delivered so far. It cannot cancel external work or interrupt synchronous code. A false return produces `failed`, and exceptions propagate. A passing run covers only the tested orders. Ordinary `vsc check` never runs these callbacks.
