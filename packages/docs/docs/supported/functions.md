---
title: Functions and parameters
sidebar_label: Functions and parameters
---

# Functions and parameters

Calls, parameters, overloads, arrow functions, function parameters and functions inside functions. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

| Feature                          | Status      | Notes                                                                                                                                                                                                                                            |
| -------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Recursion                        | Supported   | Needs `@decreases` with a value that shrinks on every call.                                                                                                                                                                                      |
| Calls between checked functions  | Supported   | The caller knows only what the callee's contract promises. A call can be a [statement of its own](#calls-as-statements).                                                                                                                         |
| `async` and `await`              | Partial     | [Async functions](async.md) that hold numbers, bigints, booleans and strings, take promises of them, and read objects and arrays.                                                                                                                |
| Generators                       | Unsupported | Checked functions return one value.                                                                                                                                                                                                              |
| Arrow functions                  | Partial     | Top-level `const f = (a) => ...`, one per `const`, with types on the parameters and the result, or [on `f`](#arrow-functions-with-a-type-on-the-constant). It can be [`async`](async.md). Also [inside a function](#functions-inside-functions). |
| Destructured parameters          | Partial     | [Object patterns](../vts/records.md#destructure-a-parameter) with renames, nesting and constant defaults, in top-level functions.                                                                                                                |
| Overload signatures              | Partial     | The [implementation](#overloads) is checked, and its contract applies to every call.                                                                                                                                                             |
| Rest parameters                  | Partial     | [Arrays of scalars](#rest-parameters) in top-level functions, as in `...xs: number[]`.                                                                                                                                                           |
| Function parameters              | Partial     | Functions without effects that the contract names with [`@pure`](#function-parameters), in top-level functions. A call can [pass one](#pass-a-function).                                                                                         |
| Closures and nested functions    | Partial     | [With an expression or statements as the body](#functions-inside-functions), which can read the variables around it. No write to one of them, and not as a result or a stored value.                                                             |
| `Math`                           | Partial     | `min`, `max`, `abs`, `sign`, `floor`, `ceil`, `trunc` and `round`. Also others, such as `sqrt`, `sin`, `pow` and `random`.                                                                                                                       |
| A constant for a `Math` function | Partial     | `const nativeMax = Math.max` can be called as `nativeMax(a, b)`, except in contracts and `--isolated` functions. Also for `Number`, `parseFloat` and `parseInt`.                                                                                 |
| Functions of a package           | Partial     | Those with [contracts in their type declarations](../contracts.md#contracts-of-packages).                                                                                                                                                        |
| `parseFloat`, `parseInt`         | Partial     | [Of a string](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), in executable code. The result can be any number. Also `Number(s)`.                                                    |
| Other library calls              | Unsupported | [`Date.now`](dates.md), `JSON.parse`, `console.log` and so on.                                                                                                                                                                                   |

## Calls as statements

A call can be a statement, with or without a result. The caller must meet the `@requires` of the callee and learns its `@ensures`. A guard without a result can state what it establishes:

```ts
import { ensures, type int } from '@verifyscript/core';

function assertPositive(n: int): void {
  ensures(() => n > 0);
  if (n <= 0) throw new RangeError('n');
}

export function half(n: int): int {
  ensures((result: int) => 0 <= result && result < n);
  assertPositive(n);
  return Math.floor(n / 2);
}
```

In a comment, write `@ensures n > 0`. A guarantee of a function without a result cannot mention `result`.

## Parameter defaults

A default is a constant expression, which can read the parameters before it:

```ts
/**
 * @requires 0 <= end && end <= xs.length
 * @ensures result === end
 */
export function upTo(xs: readonly number[], end: int = xs.length): int {
  return end;
}

/** @ensures result === ys.length */
export function all(ys: readonly number[]): int {
  return upTo(ys);
}
```

- **It reads** parameters that are numbers, bigints, booleans or strings, also ones that can be `null` or `undefined`, and the `length` or an element of an earlier scalar array. For example, `xs: readonly bigint[], i: int, value: bigint = xs[i]!` needs a bound such as `@requires 0 <= i && i < xs.length`. The `!` does not prove that the index is in bounds. A default can combine these values with literals, top-level constants, operators and the `Math` functions that a [constant](../verification.md#what-is-checked) can use.
- **A call that leaves the argument out**, or passes `undefined`, evaluates the default with its own arguments. For example, if `v` has type `number | undefined`, a call of `f(v)` with `function f(x: number = 4)` uses `4` only when `v === undefined`. A later default that reads `x` sees the same value. Each argument that the default reads can be a name, a literal or a scalar expression over names and literals, such as `x + 1`. Store any other expression in a `const` before the call. A parameter that the call also leaves out gives its own default.
- **The checks of the default** hold for every value of the parameters before it, also in a call that passes the argument. Examples are that `a + 1` stays a safe integer for `b: int = a + 1`, and that it fits the type for `b: uint8 = a + 1`. A caller that leaves the argument out gives no value that a requirement could restrict. So a `@requires` clause helps to prove these checks only if it comes before each clause that names the parameter or a later one. Write `@requires a < 100` and `@requires b > a` as two clauses in this order.
- **A contract** reads the value after the default, so there `undefined` is already replaced. A clause that compares such a parameter with `undefined` is an error, also with `typeof`. For `s: string | undefined = ''`, ask for `s === ''` instead.
- **Unsupported:** a call, as in `b = g(a)`, a record field, the `length` of a string, strings joined with `+`, and a parameter that is an object, a `Date`, a function or a value of a type parameter.

## Rest parameters

A top-level function can take a rest parameter whose elements are scalars. In the body it is an array that the function reads, of any length. A call passes each element, and the caller has to prove what the contract requires of the array:

```ts
/**
 * @requires xs.length >= 1
 * @ensures result === xs[0]
 */
export function first(...xs: bigint[]): bigint {
  return xs[0]!;
}

/** @ensures result === a */
export function pick(a: bigint, b: bigint): bigint {
  return first(a, b);
}
```

- **Elements** are `number`, `int`, `bigint`, `boolean`, `string`, `unknown`, `any` or a numeric type such as `uint8`, and can be `null` or `undefined` if the type says so. A call proves the type of each argument, as for any other parameter.
- **A call** evaluates the arguments from left to right, and can pass none. Parameters before the rest parameter can have defaults. Supply those parameters individually. The remaining arguments can include array spreads such as `at(1, ...xs, ...ys)`. The rest array gets a copy of the elements. The call may throw if the argument list exceeds the engine limit.
- **In a `.js` file**, declare the type as an array: `@param {number[]} xs`.
- **Unsupported:** a spread argument that supplies a fixed parameter, elements that are objects, arrays or values of a type parameter, a change of the array, as in `xs.push(1)`, and one in a method, in a function inside a function, in a function of a package, in a function that [changes an object](../vts/records.md#change-a-record) or in the type of a [function parameter](#function-parameters). A function with a rest parameter cannot be [passed](#pass-a-function) to another one.

## Overloads

A function with overload signatures is checked with the signature of its implementation. The contract belongs there too, and every call uses it:

```ts
export function atMost(value: bigint, maximum: bigint): bigint;
export function atMost(value: bigint, minimum: bigint, maximum: bigint): bigint;
/**
 * @requires b === undefined || a <= b
 * @ensures result <= (b === undefined ? a : b)
 */
export function atMost(value: bigint, a: bigint, b?: bigint): bigint {
  if (b === undefined) return value < a ? value : a;
  const low = value > a ? value : a;
  return low < b ? low : b;
}
```

- TypeScript gives a caller the types of an overload, and it accepts an overload that the implementation does not keep. The checker does not rely on such a type. If the implementation returns `number | null` and the overload says `number`, a call must prove that the result is not `null`, from the contract of the implementation.
- A call is rejected if the overload says more about the result than that, such as `0 | 1`, `never` or the type of a field, and the implementation does not declare it. So is an argument that the implementation does not take.
- The checker does not test an overload itself. Code outside the check that calls the function sees its types without a proof.
- A type such as `uint8` or `int` in an overload must also be in the implementation. An implementation with a contract about `result` must declare its result type.
- For a [type parameter](generics.md), a literal as the argument gives the result a literal type. Write `f<number>(5)`.
- The same rules apply to `@overload` in JSDoc comments. `.vts` files cannot declare overloads.

## Arrow functions with a type on the constant

A constant can have the type of its function. The parameters and the result get their types from there, and the contract stands on the constant:

```ts
type Choose<T> = (a: T, b: T) => T;

/** @ensures result === a || result === b */
export const least: Choose<bigint> = (a, b) => (a < b ? a : b);
```

- The type can be a function type, an alias, an interface, a type from another file or a package, or `typeof g`. It needs one call signature, without type parameters of its own, a type predicate as the result, or a rest parameter that the function reads.
- For a generic alias or interface, a type such as `T` stands for the argument, so `Choose<uint8>` checks the range of the parameters and the result. A type that only contains `T`, such as `readonly T[]`, cannot be read. Write the types on the function too, as in `const count: Count<bigint> = (xs: readonly bigint[]): number => xs.length`.
- A type on the function itself comes first. It must take every value that the type of the constant lets callers pass, also where TypeScript accepts less for a method. A type such as `uint8` or `int` on the constant must then also be on the function.
- Callers see the result type of the constant, even if the function returns less, and know the rest from the contract. If the result is `void`, the function cannot return a value.
- The function can have fewer parameters than its type. A checked call then passes only the ones that it has, and the types of the others have no effect.
- In JavaScript, `/** @type {F} */` before the constant does the same, except for a type with `@template` and for one from `@callback`. A contract on the type itself is an error, also in another file. `satisfies`, `let` and `.vts` files are not supported here.

## Function parameters

A top-level function can take a function and call it. `@pure` names the parameter:

```ts
/**
 * @pure test
 * @ensures result === xs.some((x, i) => test(x, i))
 */
export function some<T>(xs: readonly T[], test: (x: T, i: number) => boolean): boolean {
  /** @invariant i >= 0 && i <= xs.length
   *  @invariant forall(0, i, (k) => !test(xs[k]!, k)) */
  for (let i = 0; i < xs.length; i++) {
    if (test(xs[i]!, i)) return true;
  }
  return false;
}
```

**`@pure test` is a requirement on every caller.** VerifyScript checks it where a [checked function passes the function](#pass-a-function), and for no other caller. It says that `test` changes nothing, always returns, and gives the same result for the same arguments. The same number means the same for `Object.is`, and an array argument is the same while its contents are. A caller that passes `() => Math.random() < 0.5` or a function that counts its calls breaks the contract, and then nothing holds that was proved.

With `@pure` alone, the proof must hold for every function with those properties. Contracts can call the parameter in `forall`, `exists` and array callbacks.

For a unary bigint callback you can also [put a contract on a TypeScript type alias](../vts/callbacks.md#define-your-own-callback-contract-in-typescript). For example, a private function that applies a step twice can prove a total increase of at least four if each step adds at least two.

- **Arguments and results** can be `number`, `int`, `bigint`, `boolean`, `string` or a type parameter. An argument can also be an array, if the call passes a parameter of the checked function by its name. A result can also be `void`, for a call as a statement.
- **Literal types** such as `0 | 1` are not assumed for a result. Test the value before you rely on it.
- **A requirement on the function** is a `@requires` that calls it, as in `@requires g(x) > x` or `@requires forall(0, n, (i) => g(i) >= 0)`. A caller has to prove it for the function that it passes.
- **Unsupported:** optional and rest parameters, a parameter that can be `undefined`, values that can be `null`, overloads, a type alias with type parameters, `test.call(...)`, passing a parameter with `@pure` on to an array method, methods of classes, and `.vts` files.
- **Passing it on.** A function parameter that can be `undefined` needs no `@pure` if the function does not use it, or only passes it on to a [trusted function](../contracts.md#trust-a-function-of-your-own) or to another such parameter. The same holds for a field of a parameter, as in `toDate(date, options?.in)`.

## Pass a function

A checked function can call a function that takes a function. The proof of the callee holds for every function that changes nothing, always returns and gives the same result for the same arguments, so the caller has to pass one that VerifyScript can see to be such a function:

```ts
/**
 * @pure g
 * @ensures result === g(g(x))
 */
export function twice(g: (n: bigint) => bigint, x: bigint): bigint {
  return g(g(x));
}

/** @ensures result === x + 2n * step */
export function forward(x: bigint, step: bigint): bigint {
  return twice((n) => n + step, x);
}
```

The argument can be:

- **An arrow function** whose body is one expression. It computes with its parameters, literals, and the numbers, bigints, booleans and strings of the function around it, with arithmetic, comparisons, `&&`, `||`, `??` and `? :`. It reads a variable such as `step` as it is at the call. It can also read `xs.length` and an element `xs[i]` of an array of the function around it that the function does not change.
- **The name of a function** with such a body: a [function inside the function](#functions-inside-functions), or a checked function of the module that reads only its parameters. The check uses its body and not its contract. A function with `@requires` is an error, because nothing proves it for the calls that the callee makes. So is one with a narrower parameter, as described below.
- **A function parameter of the caller** that its own contract names with `@pure`, of the same type. One that takes less, such as `0 | 1` where the callee's type has `number`, is an error.

The function must take every argument that the function type allows. One with `k: uint8` or `k: int` cannot be passed for `(k: number) => number`, because the callee can call it with 300 or 0.5. The same holds for `k: uint8` where the type has `int`, and for a function with `@numeric int` where it has `number`. Declare the parameter with the type that the callee uses. A wider one, such as `k: number` for `int`, is fine. In JavaScript, write the type on the parameter, not on the whole function. If the callee has [overloads](#overloads) or is a constant with a type, the type in the implementation counts, and a type parameter there can be any type that its constraint allows.

For a generic function such as `gen<T>(f: (k: T) => number, x: T)`, a callback taking `uint8` works when `x` is an unchanged `uint8` parameter or a literal such as `255`. Every argument supplying `T` must fit. If a second argument supplies an unrestricted `int`, the callback must also accept it. This range check covers direct scalar inputs. Arrays, records, overloads and callbacks returning `T` still require a callback that accepts the full type.

The expression must have a value for every argument that the type allows, not only for the ones that the callee passes. So `(n) => 10n / n` is rejected with `Division by zero`, also if the caller requires that `x` is not zero, and a result that has to be an `int` must be a safe integer for every argument. In the same way `(n) => n + xs[0]` is rejected with `Array index out of bounds` unless the caller knows that `xs` has an element.

A passed function can call `Math.abs`, `Math.sign`, `Math.min` and `Math.max` on its scalar expressions. The checker rejects other calls including checked functions, a read of a field, of a `Map` or a `Set`, a method of an array, an assignment, a function with statements, a function with `@trusted` or of a package, and an expression that chooses between two functions. A function type with an array argument or without a result cannot be passed, and neither can a promise.

## Functions inside functions

A function can declare a function and call it:

```ts
/** @ensures result === n + 2n */
export function next(n: bigint): bigint {
  let step = 1n;
  const add = (k: bigint): bigint => k + step;
  step = 2n;
  return add(n);
}
```

A call is checked with the body, with each argument evaluated once and before it. So the function reads a variable as it is when the call runs, here `step` after the assignment. It has no contract of its own: what a caller knows about a call is what the body does with these arguments. It can call checked functions and other functions inside the function, and throw.

The body can also have statements: locals, `if`, loops, `switch`, `try`, `throw` and more than one `return`.

```ts
/** @ensures result === (n > 9n ? 9n : n < 0n ? 0n : n) */
export function clamp(n: bigint): bigint {
  const low = 0n;
  function limit(k: bigint): bigint {
    if (k > 9n) return 9n;
    if (k < low) return low;
    return k;
  }
  return limit(n);
}
```

- **Forms:** `const f = (k) => e`, `const f = (k) => { ... }`, `const f = function (k) { ... }`, a function declaration, which can stand below its calls, and an arrow function that is called where it is written. An arrow function in a method can read `this`, if its body is one expression.
- **Array methods** take the name of a `const` with an arrow function where they take an [inline arrow callback](../vts/collections.md#check-array-callbacks), as in `xs.filter(isBig)`.
- **A call needs every argument.** Parameters are simple names without defaults, and take numbers, bigints, booleans and strings.
- **A body that is one expression** (or one `return` of one) reads an array, a `Map` or a `Set` of the function around it by its name. It cannot assign.
- **A body with statements** reads only the numbers, bigints, booleans and strings of the function around it. It can assign to its own parameters and locals, but not to a variable of the function around it: return the new value and assign it at the call. Declare the types of its parameters, as for a checked function: a parameter of type `number` holds any number, and `int` keeps it whole. It returns a number, a bigint, a boolean, a string or nothing. Its calls stand in code that runs, not in a contract, an assertion, the test of a loop or a callback. A comment with `@assert`, `@lemma name(a)`, or `@invariant` and `@decreases` before a loop [means in it what it means in a checked function](../jsdoc.md#loop-invariants-and-assertions). It is checked at each call of the function, with the arguments of that call. In a function that nothing calls it is an error, because nothing would check it.
- **Unsupported:** a function that calls itself or that calls another which calls it, a write to a variable of the function around it, `async` functions and generators, type parameters, a contract on the function, a type on the name of the `const`, `this` and `arguments` in a function declaration or expression, two function declarations of one name in a function, a function with statements in a method, a call in a body of one expression that writes the fields of an object argument in another order than its type, and [isolated checks](../classes.md#check-class-methods-in-isolation).
- **Only calls and those arguments use the name.** A function cannot be returned, stored in a `let`, an array or a field, or get a second name.
