---
title: Async functions
sidebar_label: Async functions
---

# Async functions

An `async` function is checked like any other. Two things differ: a rejected promise counts as a `throw`, and after each `await` the check forgets the fields of objects that other code can reach. VerifyScript does not prove that a promise ever settles.

## Promises and `await`

Write the postcondition for the value that a caller gets after `await`.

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

In a JavaScript file, declare the types with `@param {Promise<bigint>} p` and `@returns {Promise<bigint>}`. A top-level `const` with an `async` arrow function is checked in the same way.

- `await p` gives any value of the type of the promise. Each `await` gives a value of its own, also two of the same parameter. Await once and keep the value in a `const`.
- A rejected promise throws at the `await`. A `try` around it reaches its `catch` and `finally`, and the function is listed as one that [may throw](statements.md#functions-that-throw).
- `await f(x)` is a call. The caller must meet the `@requires` of the async function `f` and learns its `@ensures` about the value. `f` can also be a function with `@trusted` or of a package that [gives a promise](../contracts.md#a-function-that-gives-a-promise).
- `return p` and `return f(x)` behave like `return await`.
- `await x` of a scalar, `null` or `undefined` gives `x`.
- `Promise<bigint[]>` is a result type if the function makes the array itself.
- A call that returns a scalar can get a name first, as in `const p = f(x); const v = await p;`. The same block must await it once.
- [`Promise.all`](#promiseall) waits for several calls.

**Limits.**

- In a `try` statement, `return p` and `return f(x)` are rejected, because JavaScript leaves the block before the promise settles and no `catch` sees a rejection. Write `return await p` there.
- An object, a `Map`, a `Set`, a `Date` or a `readonly` array as the result is rejected.
- Rejected: a call without `await`, a local promise that escapes or is never awaited, `p.then(...)`, `Promise.race`, `Promise.any`, `Promise.allSettled`, `new Promise` outside the [socket probe](#socket-probes) below, thenables, a promise that can be `null`, a call of a function that takes a promise, and `await` in a loop condition.
- Loops need a measure as in any function. A function that waits forever on a promise is outside the model.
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

## What other code can change

Other code runs while a function waits. After each `await`, the check knows nothing about the fields and elements of the objects that the function got from its caller.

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

- Read what you need into constants before the `await`, or repeat the check after it. A test such as `if (o.x === null) return 0n;` says nothing about `o.x` after an `await`.
- A postcondition reads an object in `old(...)`, as in `old(o.balance)`, which gives the values at the call.
- Arrays, `Map`s and `Set`s that the function makes stay as they are. To loop over an array of the caller with an `await` in the body, copy it first, as in `const ys = [...xs]`.
- A function can change a field of a [plain object](../vts/records.md#change-a-record) before and after an `await`. In `a.balance = await load()`, the write happens after the wait.
- A function can write to a required array parameter of scalars with `xs[i] = x` or `xs.push(x)`. Check the length again after each `await`.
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

A parameter can be a scalar, a promise of one, an object with fields, an array, a `Map`, a `Set` or a value of type `unknown`. All of them except a promise can be `null` or `undefined`. An instance of a class or a built-in object such as `Request` can be passed on to a function whose contract does not mention it, as in `await amount(c)`. Such a caller cannot read `c.id` or assign to `c`.

:::warning

A `@trusted` function or a function of a package that gets one of these values, or a part of one, is trusted not to change it, during the call and later.

:::

**Limits.**

- A `Date`, functions, type parameters and values of type `any` are rejected as parameters.
- In a function that gets an object, `await` is a statement of its own: `await f(x);`, `const v = await f(x);`, `v = await f(x);` or `return await f(x);`.
- A local such as `const item = items[i]` or `const { x } = o` is rejected if an `await` follows in its scope. Write `const x = items[i].x`.
- After an `await`, a field or element of a type such as `int` or `uint8` cannot be read, because TypeScript lets other code store any number there. Read it into a `const` before the first `await`.
- Await each call that changes an object separately, not in `Promise.all`.
- An async function that changes an object or array cannot also take a `Map` or a `Set` or use `Promise.all`.
- The caller's `Map`s and `Set`s can only be read. Build a new collection to make changes.
- Elements of arrays, `Map`s and `Set`s that the function makes must be scalars.
- For a value of type `unknown`, only a scalar and the result of `typeof x` are known after an `await`. Parse the value with a [Zod schema](../contracts.md#zod-schemas) to use its fields.

## Promise.all

`await Promise.all([...])` waits for calls of checked async functions, promise parameters and values that are not objects. `await Promise.all(xs.map((x) => f(x)))` calls `f` for each element and gives a new array.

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

- The values keep the order of the calls, whichever is done first.
- Every call starts before one is done, so the `@requires` of each call has to hold without the `@ensures` of the others.
- If one call is rejected, the others go on. A `catch` learns neither which one it was nor that the others are done.

**Limits.**

- Name each value in a pattern, as above, or write the `await` as a statement.
- For a `map`, only the `@ensures` of `f` is known about each value, and `f` cannot return an array.
- Rejected forms: the result of an array literal as one array, `let`, a rest or a default in the pattern, a spread, `xs.map(f)`, an `async` arrow function as the callback, and an array of promises with a name.

## Bounded async iteration

A function can loop over an `AsyncIterable<T>` parameter with `number`, `bigint`, `boolean` or `string` elements. The loop needs a bound of its own, because nothing says how many values the producer gives. Here the loop handles at most three events.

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

Each step can reject, finish or give any value of the declared type, and it forgets shared fields and elements like any `await`. The cleanup after a `break` or an early `return` can reject too.

Checked code cannot call a function that takes an async iterable.

## Async generators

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

- Every `yield` must meet the `@ensures`, also one in a `finally` or a `catch`.
- After a `yield`, the consumer can ask for the next value, stop, or throw an error there. All three are checked.
- The consumer learns nothing about the number or the order of the values, so it needs its own bound.
- Every loop of the generator needs a measure, so a generator that never ends is rejected.

A synchronous `function*` with an explicit `Generator<T>` result checks each `yield` in the same way.

**Limits.**

- The result type is `AsyncGenerator<T>`, `AsyncIterableIterator<T>` or `AsyncIterable<T>`, where `T` is a scalar or a record of scalars. Yield each record as a new literal in field order. A parameter can only be a scalar.
- `yield x;` is a statement of its own. The value of a `yield`, `yield*` and `return x` are rejected.
- Only `for await (const x of steps(...))` can call a generator, and only an async generator of scalars. A generator in a local, as an argument or in a method of a class is rejected, and so is a call of `next`.
- Generators inside a function, in a class, with `@trusted` or with type parameters are rejected.

## Test promise order

`vsc check` never runs your code. To test the orders in which promises settle, run it in Node with `findPromiseCounterexample` from `@verifyscript/core`.

A search box can show an old result when the older request finishes last. Save the following as `search.mjs` and run `node search.mjs`.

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

Delivery in registration order passes. The reverse order `['new', 'old']` fails. After a fix, replay the recorded order with `replayPromises` and check that both orders pass.

- Create new state for each attempt, and register all tasks with distinct labels before the first `await`.
- The scheduler delays only the delivery of values and rejections. The underlying operations, timers and other promises run on their own.
- With more than two tasks, the search tries seeded permutations: by default seed 114, at most 100 runs, 32 tasks per attempt and 5 seconds in all.
- This is a test. A passing run covers only the orders that it tried.
