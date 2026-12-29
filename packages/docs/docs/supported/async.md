---
title: Async functions
sidebar_label: Async functions
---

# Async functions

What is checked in an `async` function, and what it knows after an `await`. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

## Async functions

The contract of an `async` function describes the value that its promise is fulfilled with. A rejection is a `throw`.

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

- **`await p` gives any value of the type of the promise.** Here `raw` is any bigint. Each `await` of a promise gives a value of its own, also two of the same parameter, because an object of a subclass of `Promise` can answer differently each time. Await once and keep the value in a `const`.
- **A rejected promise throws at the `await`.** A `try` around it reaches its `catch` and `finally`, and the function is listed as one that [may throw](statements.md#functions-that-throw).
- **`await f(x)` is a call.** The caller must meet the `@requires` of the async function `f` and learns its `@ensures` about the value. If `f` can throw, so can the `await`. `f` can also be a function with `@trusted` or of a package that [gives a promise](../contracts.md#a-function-that-gives-a-promise).
- **`return p` and `return f(x)` behave like `return await`.** The caller gets the value of the promise. In a `try` statement they are rejected, because JavaScript leaves the block before the promise settles and no `catch` sees a rejection. Write `return await p` there.
- **`await x` of a number, a bigint, a boolean, a string, `null` or `undefined` gives `x`.**
- **A new array can be the result.** `Promise<bigint[]>` is a result type if the function makes the array itself, and `const ys = await f(n)` gives the caller an array that nothing else can change. An object, a `Map`, a `Set`, a `Date` or a `readonly` array as the result is rejected.
- **A promise is a parameter, and a call is awaited where it is written.** `const p = f(x)`, a call without `await`, `p.then(...)`, `Promise.race`, `Promise.any`, `Promise.allSettled`, `new Promise`, thenables, a promise that can be `null`, and a call of a function that takes a promise are rejected. So is `await` in a loop condition.
- **[`Promise.all`](#promiseall) waits for several calls.**
- **Loops need a measure as in any function.** VerifyScript does not prove that a promise ever settles, so a function that waits forever is outside the model.

### Promise.all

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

- **Every call starts before one is done.** So the `@requires` of each call has to hold without the `@ensures` of the others. `Promise.all([positive(x), needsPositive(x)])` is rejected if only the first call shows that `x` is positive.
- **The values keep the order of the calls,** whichever is done first. The array of a `map` has the length that `xs` had at the call.
- **If one call is rejected, the others go on.** A `catch` learns neither which one it was nor that the others are done.
- **For a `map`, only the `@ensures` of `f` is known about each value.** `f` cannot return an array here.
- **Rejected forms:** the result of an array literal as one array, `let`, a rest or a default in the pattern, a spread, `xs.map(f)`, an `async` arrow function as the callback, and an array of promises with a name.

### What other code can change

Other code runs while a function waits, and it can have the same objects. So after each `await`, also `await 1` or `await Promise.all([])`, the check knows nothing about the fields and elements of the objects that the function got from its caller. This holds for a branch, a loop, a `catch` and a `finally` too.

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

- **Parameters.** A parameter can be a number, a bigint, a boolean or a string, a promise of one, an object with fields, an array, a `Map`, a `Set` or a value of type `unknown`. All of them except a promise can be `null` or `undefined`, and after an `await` the check still knows whether there is a value. A function can pass an instance of a class or a built-in object such as `Request` or `CryptoKey` to another function that needs no information about it. For example, `await amount(c)` can pass a context to a trusted function whose contract does not mention the context. The caller cannot read `c.id` or assign to `c`. This also works in `Promise.all` and in synchronous functions. A `Date`, functions, type parameters and values of type `any` are rejected.
- **Values of type `unknown`.** After an `await`, the check still knows a scalar and what `typeof x` gives, but nothing that can change in an object, such as the `length` of an array or the time of a `Date`. Parse the value with a [Zod schema](../contracts.md#zod-schemas) to use its fields, as in `async (x: unknown) => S.parse(x).q`.
- **Writes to [plain objects](../vts/records.md#change-a-record).** A function can change a field before and after an `await`. In `a.balance = await load()`, the write happens after the wait. A compound assignment such as `a.child.balance += await load()` keeps both the original child and its balance before starting `load()`. Replacing `a.child` during the wait does not redirect the write. Await each call that changes an object separately. It can change the arguments of a later call in `Promise.all` before that call starts.
- **Writes to arrays of the caller.** A required array parameter or a required array field of a [mutable record](../vts/records.md#change-a-record) can hold `number`, `bigint`, `boolean` or `string` values. Use `xs[i] = x` with an index inside the array, or `xs.push(x)` with `xs.length < 4294967295`. Check the length again after each `await`. Other code can change both the length and the elements while the function waits.
- **Limits on writes.** An async function that changes an object or array cannot also take a `Map` or a `Set`, use `Promise.all` or rely on numeric refinements of shared fields and elements. Use one element type for arrays that can change. The caller's `Map`s and `Set`s can only be read. Build a new collection to make changes.
- **Read what you need into constants.** A check such as `if (o.x === null) return 0n;` or `if (s.kind === 'circle')` says nothing about `o.x` or `s.kind` after an `await`. Read the field into a `const` first, or repeat the check.
- **Arrays that the function makes stay as they are.** So do a `Map` and a `Set`. Their elements must be numbers, bigints, booleans or strings. To loop over an array of the caller with an `await` in the body, copy it first, as in `const ys = [...xs]`. The result of a parse with a Zod schema stays as it is too, with the objects and arrays in it. A `@trusted` function or a function of a package that gets one of these is trusted not to change it, neither during the call nor later. This also holds if it gets only a part of the value, or gets it through another checked function. The check relies on that in `const ys = [1n]; keep(ys); await null; return ys.length;`.
- **No second name for an object.** A local such as `const item = items[i]` or `const { x } = o` is rejected if an `await` or a `return Promise.all(...)` follows in its scope. Write `const x = items[i].x`.
- **`await` is a statement of its own.** In a function that gets an object, write `await f(x);`, `const v = await f(x);`, `v = await f(x);` or `return await f(x);`. In another place of an expression, it is rejected.
- **Numeric types.** After an `await`, a field or element of a type such as `int` or `uint8` cannot be read, because TypeScript lets other code store any number there. Read it into a `const` before the first `await`.
- **`@ensures` needs `old`.** More code can run before the caller goes on. So a postcondition reads an object in `old(...)`, as in `old(o.balance)`, which gives the values at the call.

The `await` below forgets even the value just written to `a.balance`. The function reads the current balance when it resumes. It can still tell the caller what the balance was at the call.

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

A module variable declared with `let` is rejected in every checked function.

[Async methods of a class](../classes/rules.md#async-methods) can change the object.

These are not checked: async functions inside a function, async generators, `for await`, `await` at the top level of a module, async functions in `.vts` files, and overloads of an async function. [`--checked-exports`](../jsdoc.md#check-calls-at-run-time) reports an exported async function as an error, and `--gen-tests` writes no test for one.
