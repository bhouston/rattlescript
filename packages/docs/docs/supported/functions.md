---
title: Functions and parameters
sidebar_label: Functions and parameters
---

# Functions and parameters

A checked function can call other checked functions. The caller must meet the `@requires` of the callee and learns only what its `@ensures` promises.

| Feature                          | Status      | Notes                                                                                                                                                                                                           |
| -------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recursion                        | Supported   | Needs `@decreases` with a value that shrinks on every call.                                                                                                                                                     |
| Calls between checked functions  | Supported   | A call can be a [statement of its own](#calls-as-statements).                                                                                                                                                   |
| `async` and `await`              | Partial     | See [Async functions](async.md).                                                                                                                                                                                |
| Generators                       | Partial     | A top-level `function*` with a `Generator<T>` result. See [Async generators](async.md#async-generators).                                                                                                        |
| Arrow functions                  | Partial     | In a top-level `const` or [`let`](#let-arrows), with types on parameters and result, or [on the constant](#arrow-functions-with-a-type-on-the-constant). Also [inside a function](#functions-inside-functions). |
| Destructured parameters          | Partial     | [Object patterns](../vts/records.md#destructure-a-parameter) with renames, nesting and constant defaults, in top-level functions.                                                                               |
| Parameter defaults               | Partial     | [Constant expressions](#parameter-defaults) that can read earlier parameters.                                                                                                                                   |
| Overload signatures              | Partial     | The [implementation](#overloads) is checked, and its contract applies to every call.                                                                                                                            |
| Rest parameters                  | Partial     | [Arrays of scalars](#rest-parameters), as in `...xs: number[]`.                                                                                                                                                 |
| Tagged templates                 | Partial     | [A function of the project as the tag](#tagged-templates), with scalar values.                                                                                                                                  |
| Function parameters              | Partial     | A [function parameter](#function-parameters) can notify a caller or have a contract with `@pure`. A call can [pass one](#functions-as-arguments).                                                               |
| Closures and nested functions    | Partial     | [Functions inside functions](#functions-inside-functions) read the variables around them. Not as a result or a stored value.                                                                                    |
| `Math`                           | Partial     | `min`, `max`, `abs`, `sign`, `floor`, `ceil`, `trunc` and `round`. Also others, such as `sqrt`, `sin`, `pow` and `random`.                                                                                      |
| A constant for a `Math` function | Partial     | `const nativeMax = Math.max` can be called as `nativeMax(a, b)`, except in contracts and `--isolated` functions. Also for `Number`, `parseFloat` and `parseInt`.                                                |
| Functions of a package           | Partial     | Those with [contracts in their type declarations](../contracts.md#contracts-of-packages).                                                                                                                       |
| `parseFloat`, `parseInt`         | Partial     | [Of a string](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text). The result can be any number. Also `Number(s)` and `+s`.                              |
| Other library calls              | Unsupported | [`Date.now`](dates.md), `JSON.parse` and so on.                                                                                                                                                                 |

## Calls as statements

A call can be a statement. A guard without a result can state what it establishes, and the caller learns it.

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

A default is a constant expression, which can read the parameters before it.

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

- A default can read earlier scalar parameters, and the `length` or an element of an earlier scalar array. A default can also read `byteLength` from an earlier numeric typed array such as a `Uint8Array`. It can combine them with literals, top-level constants, fields of a [constant object](arrays.md#lookup-tables), operators, the `Math` functions that a [constant](../verification.md#what-is-checked) can use, and `Number.isFinite`, `Number.isNaN`, `Number.isInteger` and `Number.isSafeInteger`.
- A call that leaves the argument out, or passes `undefined`, gets the default.
- A contract reads the value after the default, so there `undefined` is already replaced.

**Limits.**

- The checks of the default hold for every value of the parameters before it, also in a call that passes the argument. For `b: uint8 = a + 1`, `a + 1` must fit the type.
- A `@requires` clause helps to prove these checks only if it comes before each clause that names the parameter or a later one. Write `@requires a < 100` and `@requires b > a` as two clauses in this order.
- A default that reads an element needs a bound. `value: bigint = xs[i]!` needs `@requires 0 <= i && i < xs.length`, because the `!` does not prove that the index is in bounds.
- A clause cannot compare a parameter that has a default with `undefined`. For `s: string | undefined = ''`, ask for `s === ''` instead.
- In a call that leaves the argument out, each argument that the default reads is a name, a literal or a scalar expression such as `x + 1`. Store any other expression in a `const` before the call.
- Unsupported in a default: a call to a user function, as in `b = g(a)`, a record field, the `length` of a string, strings joined with `+`, and a parameter that is an object, a `Date`, a function or a value of a type parameter.
- In a function that [changes an object](../vts/records.md#change-a-record), a default is a scalar literal, as in `distance: number = 0`.

## Arrow functions with a type on the constant

A constant can have the type of its function. The parameters and the result get their types from there, and the contract stands on the constant.

```ts
type Choose<T> = (a: T, b: T) => T;

/** @ensures result === a || result === b */
export const least: Choose<bigint> = (a, b) => (a < b ? a : b);
```

- The type can be a function type, an alias, an interface, a type from another file or a package, or `typeof g`.
- For a generic alias or interface, a type such as `T` stands for the argument, so `Choose<uint8>` checks the range of the parameters and the result.
- Callers see the result type of the constant, and know the rest from the contract.
- The function can have fewer parameters than its type.
- In JavaScript, `/** @type {F} */` before the constant does the same.

**Limits.**

- The type needs one call signature, without type parameters of its own and without a type predicate as the result. For several signatures, or for nesting such as `readonly T[][]`, write the types on the arrow too.
- A type on the function itself comes first. It must take every value that the type of the constant lets callers pass. A type such as `uint8` or `int` on the constant must then also be on the function.
- If the result is `void`, the function cannot return a value.
- Not supported: a contract on the type itself, `satisfies`, `.vts` files, and in JavaScript a type with `@template` or from `@callback`.

## `let` arrows

A top-level `let` with an arrow function is checked like a `const` if no code can give it another value.

```js
/**
 * @param {unknown} x
 * @returns {boolean}
 * @ensures result === (x === true || x === false)
 */
export let isBoolean = (x) => typeof x === 'boolean';
```

A file that imports `isBoolean` cannot assign to it, so only its own file counts. The function and every checked function that uses it are rejected in these cases:

- Any code of the file assigns to it.
- The file uses `eval`.
- The file can run as a script, where other scripts can assign to it. A JavaScript file needs an `import` or `export`. A TypeScript file needs [an export that is not only a type](statements.md#variables-declared-with-var).

In each case, declare it with `const`. In a `.vts` file, it has to be a `const`.

## Methods of a constant object

A method in a top-level object literal can have a contract. It is checked like a function with the same body, and a report calls it `Projection.clamp`.

```js
export const Projection = {
  /**
   * @param {number} lat
   * @returns {number}
   * @requires !Number.isNaN(lat)
   * @ensures -85 <= result && result <= 85
   */
  clamp(lat) {
    return Math.max(-85, Math.min(85, lat));
  },
};
```

A field with an arrow function or a function expression works too, and so does `Object.freeze({ ... })` around the object.

**Limits.**

- The method cannot use `this` or `super`. Move the values that it needs to constants of the module, or [declare a class](../classes.md).
- The object is a `const`, and nothing in the file writes a field with the name of the method or a calculated field of the object.
- The check does not find a replacement of the method through another name of the object, as in `const other = P; Object.assign(other, more)`, or in another file. The proof assumes that there is none.
- Getters, setters, generators, methods of an inner object, computed names and `@trusted` are rejected.
- Checked code cannot call such a method. Write a top-level function for that, and use it in the object.
- `vsc replay` and `vsc test` skip these methods.

## Functions inside functions

A function can declare a function and call it. The inner function has no contract of its own: each call is checked with its body.

```ts
/** @ensures result === n + 2n */
export function next(n: bigint): bigint {
  let step = 1n;
  const add = (k: bigint): bigint => k + step;
  step = 2n;
  return add(n);
}
```

The inner function reads a variable as it is when the call runs, here `step` after the assignment. It can call checked functions and other inner functions, and throw.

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

- The forms are an arrow function or a function expression in a `const`, a function declaration, which can stand below its calls, and an arrow function that is called where it is written.
- A local function with statements can capture a required `ReadonlySet` parameter, for example to read `keys.size` and `keys.has(key)`.
- Array methods take the name of a `const` with an arrow function where they take an [inline arrow callback](../vts/collections.md#check-array-callbacks), as in `xs.filter(isBig)`.
- In isolated JavaScript, a function can call a local `const` arrow declared directly in its body. The arrow can compute one expression or name intermediate values with `const` before returning an expression. Use simple named parameters and give their types in JSDoc.
- An arrow function in a method can read `this`, if its body is one expression.
- A body that is one expression can read an array, a `Map` or a `Set` of the function around it by its name.
- A local function with statements can capture a required record parameter whose fields are all plain required scalars. It can read `options.step` when the parameter has type `{ readonly step: bigint }`.
- In a body with statements, a comment with `@assert`, `@lemma name(a)`, or `@invariant` and `@decreases` before a loop [means what it means in a checked function](../jsdoc.md#loop-invariants-and-assertions). It is checked at each call.

**Limits.**

- A call needs every argument. Parameters are simple names without defaults, and take numbers, bigints, booleans and strings. A local function can also take a required readonly array of these types. Pass the enclosing function’s unchanged readonly array parameter by name. Its type must match the local parameter, as in `readonly bigint[]`.
- An inner function cannot write to a variable of the function around it. Return the new value and assign it at the call.
- A body with statements can read scalars and required readonly scalar array parameters of the function around it. It returns a scalar or nothing. Declare the types of its parameters. Its calls stand in code that runs, not in a contract, an assertion, the test of a loop or a callback.
- A function declaration with a postcondition can return an arrow or a function expression, directly or through a local `const`. Use an expression body or one `return`, as in `return s => { return s === skipped ? "" : s; }`. The proof covers creation of the function. It gives no guarantees for later calls. Checked code cannot call the factory or store a function in a `let`, array or field.
- Unsupported: recursion, `async` functions and generators, type parameters, a contract on the function, a type on the name of the `const`, `this` and `arguments` in a function declaration or expression, a function with statements in a method, and most [isolated checks](../classes.md#check-class-methods-in-isolation).

## Function parameters

A top-level function can notify its caller through a callback that returns `void`.

```ts
/** @ensures result === n + 1n */
export function notify(n: bigint, changed: (value: bigint) => void): bigint {
  const next = n + 1n;
  changed(next);
  return next;
}
```

The callback can change the caller’s state or throw. The proof covers normal returns. Call it in a statement and use only scalar inputs such as numbers, strings, bigints or booleans for both functions. The proof must be independent of shared state. For example, a callback could change an array parameter even if the call passes no arguments.

To use the result of a function parameter, name it with `@pure`.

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

`@pure test` is a requirement on every caller. It says that `test` changes nothing, always returns, and gives the same result for the same arguments.

:::warning

VerifyScript checks `@pure` only where a [checked function passes the function](#functions-as-arguments). A caller outside the check that passes `() => Math.random() < 0.5` or a function that counts its calls breaks the contract, and then nothing holds that was proved.

:::

- With `@pure` alone, the proof must hold for every function with those properties. Contracts can call the parameter in `forall`, `exists` and array callbacks.
- To require more of the function, write a `@requires` that calls it, as in `@requires g(x) > x`. A caller has to prove it for the function that it passes.
- Arguments and results can be `number`, `int`, `bigint`, `boolean`, `string`, `unknown`, `any` or a type parameter. An argument can also be an array parameter of the checked function. A result can be `boolean | undefined` for a predicate, or `void` for a call as a statement.
- A function parameter that can be `undefined` needs no `@pure` if the function does not call it, or only passes it on to a [trusted function](../contracts.md#trust-a-function-of-your-own) or to another such parameter.
- For a unary bigint callback you can also [put a contract on a TypeScript type alias](../vts/callbacks.md#define-your-own-callback-contract-in-typescript).

**Limits.**

- Literal types such as `0 | 1` are not assumed for a result. Test the value before you rely on it.
- `String(f)` and `` `${f}` `` give a text of which nothing is known, not even that two of them are equal. The conversion can throw. A contract cannot use it. Even a pure function can have a `toString` that changes an array or another object. The check therefore refuses the conversion where the function or a caller relies on mutable state.
- Unsupported: rest parameters, a called parameter that can be `undefined`, values that can be `null`, overloads, a type alias with type parameters, `test.call(...)`, passing a parameter with `@pure` on to an array method, methods of classes, and `.vts` files.
- Freezing a default options object says nothing about a callback on an object that the caller supplies. Pass such a callback as a separate parameter and name it with `@pure`.

### A replaceable module callback

A wrapper without parameters can return a call to a module variable such as `let source: () => number = () => 0`. Each assignment to the variable must be the whole body of a setter that stores a parameter of the same type. The callback is not checked: it can throw or return any number, including `NaN`, and the report lists its return type as an assumption. Other checked functions cannot call the wrapper.

### A replaceable typed array constructor

A setter can store its only argument in a module variable initialized to a typed array constructor. Its postcondition can compare the two identities directly.

```js
export let ArrayType = Float32Array;

/**
 * @param {Float32ArrayConstructor} type
 * @ensures ArrayType === type
 */
export function setArrayType(type) {
  ArrayType = type;
}
```

The assignment must be the whole body. Other checked functions cannot call the setter. A proxy around `Float32Array` keeps its type and can return an array of a different length, so `new ArrayType(n)` cannot guarantee a length of `n`.

## Functions as arguments

A checked function can pass a function to a function that takes one, if VerifyScript can see that the argument changes nothing, always returns and gives the same result for the same arguments.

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

- **An arrow function** whose body is one expression. It computes with its parameters, literals and the scalars of the function around it, with arithmetic, comparisons, `&&`, `||`, `??` and `? :`. It can also read `xs.length` and `xs[i]` of an array that the function does not change, a scalar field of a record parameter, `size`, `has` and `get` of a `Set` or `Map` parameter, and call `Math.abs`, `sign`, `min`, `max`, `floor`, `ceil`, `trunc`, `round` and `fround`.
- **The name of a function** with such a body: a [function inside the function](#functions-inside-functions), or a checked function of the module that reads only its parameters. The check uses its body and not its contract.
- **A function parameter of the caller** that its own contract names with `@pure`, of the same type.

**Limits.**

- The function must take every argument that the function type allows. One with `k: uint8` or `k: int` cannot be passed for `(k: number) => number`, because the callee can call it with 300 or 0.5. A wider type, such as `k: number` for `int`, is fine.
- The expression must have a value for every argument that the type allows, not only for the ones that the callee passes. So `(n) => 10n / n` is rejected with `Division by zero`, and `(n) => n + xs[0]` is rejected with `Array index out of bounds` unless the caller knows that `xs` has an element.
- A named function with `@requires` is an error, because nothing proves it for the calls that the callee makes.
- Rejected in a passed function: other calls, a read of a nested field or a mutable local collection, a method of an array, an assignment, a function with statements, a function with `@trusted` or of a package, and an expression that chooses between two functions.
- A `@pure` parameter returning `void` also accepts an empty arrow such as `() => {}`. An expression body still has to be safe for every argument, even though the callee ignores its result. Forwarding a `void` parameter requires `@pure` on both declarations.
- A function parameter taking an array can only be forwarded with a matching type. Passing promises here is unsupported.
- In JavaScript, write the type on the parameter, not on the whole function.

## Rest parameters

A top-level function can read a rest parameter of scalars as an array of any length. A call passes each element, and the caller has to prove what the contract requires of the array.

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

- Elements are `number`, `int`, `bigint`, `boolean`, `string`, `unknown`, `any` or a numeric type such as `uint8`, and can be `null` or `undefined` if the type says so.
- A call can pass no argument, and can spread arrays, as in `at(1, ...xs, ...ys)`. The rest array gets a copy of the elements.
- `...rows: Row[]` can collect plain records of scalar fields in a synchronous top-level function. Pass new literals with literal field values, as in `first({ id: 3n }, { id: 4n })`, or spread one named array.
- A synchronous class method can have a rest parameter too, with a concrete scalar element type and no overrides.
- In a `.js` file, declare the type as an array: `@param {number[]} xs`.

**Limits.**

- The call may throw if the argument list exceeds the limit of the engine. The proof does not cover that.
- Unsupported: a spread argument that supplies a fixed parameter, elements that are arrays, and a change of the array, as in `xs.push(1)`.
- Unsupported places: a function inside a function, a function of a package, a function that [changes an object](../vts/records.md#change-a-record), the type of a [function parameter](#function-parameters), and a function that is [passed](#functions-as-arguments) to another one.

## Tagged templates

A template can have a checked function as its tag. That is a call with the texts between the values as the first argument, followed by the values.

```ts
/** @ensures result === (texts[0] ?? '') + value + (texts[1] ?? '') */
function wrap(texts: TemplateStringsArray, value: string): string {
  return (texts[0] ?? '') + value + (texts[1] ?? '');
}

/** @ensures result === '<' + name + '>' */
export function tag(name: string): string {
  return wrap`<${name}>`;
}
```

- The first parameter has the type `TemplateStringsArray` or `readonly string[]`. The caller knows its length and its texts.
- The other parameters are scalars, or a [rest parameter](#rest-parameters) of scalars.
- Unsupported: `texts.raw`, a project method as the tag, a tag with [overloads](#overloads), a template in a contract or as a statement of its own, and escapes other than `\n`, `\x41`, `\u0041` and the like.

## Overloads

A function with overload signatures is checked with the signature of its implementation. The contract belongs there too, and every call uses it. The same rules apply to `@overload` in JSDoc comments.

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

:::warning

The checker does not test the overload signatures themselves. Code outside the check that calls the function sees their types without a proof.

:::

**Limits.**

- A checked call does not rely on an overload that says more than the implementation. If the implementation returns `number | null` and the overload says `number`, the call must prove that the result is not `null`, from the contract of the implementation.
- A call is rejected if the overload says more about the result than that, such as `0 | 1`, `never` or the type of a field, and the implementation does not declare it.
- A type such as `uint8` or `int` in an overload must also be in the implementation.
- For a [type parameter](generics.md), a literal as the argument gives the result a literal type. Write `f<number>(5)`.
- `.vts` files cannot declare overloads.

## Less common forms

### A fallback for a built-in

In JavaScript, a constant can take a built-in function if the engine has it, and otherwise a function of its own.

```js
/**
 * @param {number} x
 * @returns {number}
 * @ensures implies(x > 0, result === 1)
 */
export const sign =
  Math.sign ||
  function (x) {
    if (x > 0) return 1;
    return x < 0 ? -1 : 0;
  };
```

Nothing says which of the two an engine takes, so the contract must hold for both.

- The built-in is a function of `Math`, `Number`, `Object`, `Array` or `String` that VerifyScript supports in a call. `??` works in place of `||`.
- The fallback is a function expression without `this`, `arguments`, its own name, a default value, a pattern or an optional parameter. Write `||` on the line of the built-in, and the parameters on the line of `function`.

### Fill a record before returning it

A JavaScript function can start its result with `const env = /** @type {Environment} */ ({});` when `Environment` is the declared return type. Assign each required scalar field once from a parameter of its type, as in `env.la = la;`, and end with `return env;`. Nothing else can stand between the assignments.

### String properties of a function

A JavaScript module can set a string property on a function with one assignment, such as `colour.black = 'b'`. A synchronous function with string parameters can read its own properties in its body and contract.

A caller can replace the string between calls, so the contract must hold for every string value. The proof assumes that each property is an own data property with a string value. Other checked code cannot call the function.
