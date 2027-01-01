---
title: Functions and parameters
sidebar_label: Functions and parameters
---

# Functions and parameters

| Feature                          | Status      | Notes                                                                                                                                                                                                                                            |
| -------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Recursion                        | Supported   | Needs `@decreases` with a value that shrinks on every call.                                                                                                                                                                                      |
| Calls between checked functions  | Supported   | The caller knows only what the callee's contract promises. A call can be a [statement of its own](#calls-as-statements).                                                                                                                         |
| `async` and `await`              | Partial     | See [Async functions](async.md).                                                                                                                                                                                                                 |
| Generators                       | Partial     | A top-level `function*` with a `Generator<T>` result checks each yield. See [Async generators](async.md#async-generators).                                                                                                                       |
| Arrow functions                  | Partial     | In a top-level `const` or [`let`](#let-arrows) of its own, with types on parameters and result, or [on `f`](#arrow-functions-with-a-type-on-the-constant). It can be [`async`](async.md). Also [inside a function](#functions-inside-functions). |
| Destructured parameters          | Partial     | [Object patterns](../vts/records.md#destructure-a-parameter) with renames, nesting and constant defaults, in top-level functions.                                                                                                                |
| Parameter defaults               | Partial     | [Constant expressions](#parameter-defaults) that can read earlier parameters.                                                                                                                                                                    |
| Overload signatures              | Partial     | The [implementation](#overloads) is checked, and its contract applies to every call.                                                                                                                                                             |
| Rest parameters                  | Partial     | [Arrays of scalars](#rest-parameters) in top-level functions, as in `...xs: number[]`.                                                                                                                                                           |
| Tagged templates                 | Partial     | [A function of the project as the tag](#tagged-templates), with scalar values.                                                                                                                                                                   |
| Function parameters              | Partial     | Functions without effects that the contract names with [`@pure`](#function-parameters), in top-level functions. A call can [pass one](#functions-as-arguments).                                                                                  |
| Closures and nested functions    | Partial     | [Functions inside functions](#functions-inside-functions) read the variables around them. Not as a result or a stored value.                                                                                                                     |
| `Math`                           | Partial     | `min`, `max`, `abs`, `sign`, `floor`, `ceil`, `trunc` and `round`. Also others, such as `sqrt`, `sin`, `pow` and `random`.                                                                                                                       |
| A constant for a `Math` function | Partial     | `const nativeMax = Math.max` can be called as `nativeMax(a, b)`, except in contracts and `--isolated` functions. Also for `Number`, `parseFloat` and `parseInt`.                                                                                 |
| Functions of a package           | Partial     | Those with [contracts in their type declarations](../contracts.md#contracts-of-packages).                                                                                                                                                        |
| `parseFloat`, `parseInt`         | Partial     | [Of a string](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), in executable code. The result can be any number. Also `Number(s)` and `+s`.                                           |
| Other library calls              | Unsupported | [`Date.now`](dates.md), `JSON.parse` and so on.                                                                                                                                                                                                  |

## Calls as statements

A call can be a statement, with or without a result. The caller must meet the `@requires` of the callee and learns its `@ensures`, so a guard without a result can state what it establishes.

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

In a comment, write `@ensures n > 0`.

**Limits.**

- A guarantee of a function without a result cannot mention `result`.

## Fill a record before returning it

In a JavaScript function, you can start a result with `const env = /** @type {Environment} */ ({});` when `Environment` is the declared return type. Assign each required scalar field once from a parameter of its type, as in `env.la = la;`, and end with `return env;`. Keep the assignments together. Reading a field, copying the object or calling a function before returning it is unsupported here.

## Parameter defaults

A default is a constant expression, which can read the parameters before it. In a function that [changes an object](../vts/records.md#change-a-record), use a scalar literal such as `distance: number = 0`.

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

- A default reads parameters that are numbers, bigints, booleans or strings, also ones that can be `null` or `undefined`, and the `length` or an element of an earlier scalar array. A default can also read `byteLength` from an earlier numeric typed array such as a `Uint8Array`. It can combine these values with literals, top-level constants, fields of a [constant object](arrays.md#lookup-tables), operators and the `Math` functions that a [constant](../verification.md#what-is-checked) can use. It can also call `Number.isFinite`, `Number.isNaN`, `Number.isInteger` and `Number.isSafeInteger` on a scalar.
- A call that leaves the argument out, or passes `undefined`, evaluates the default with its own arguments. A later default that reads the parameter sees the same value.
- A contract reads the value after the default, so there `undefined` is already replaced.

**Limits.**

- The checks of the default hold for every value of the parameters before it, also in a call that passes the argument. For `b: uint8 = a + 1`, `a + 1` must fit the type.
- A `@requires` clause helps to prove these checks only if it comes before each clause that names the parameter or a later one. Write `@requires a < 100` and `@requires b > a` as two clauses in this order.
- A default that reads an element needs a bound. `xs: readonly bigint[], i: int, value: bigint = xs[i]!` needs `@requires 0 <= i && i < xs.length`, because the `!` does not prove that the index is in bounds.
- A clause that compares a parameter with a default with `undefined` is an error, also with `typeof`. For `s: string | undefined = ''`, ask for `s === ''` instead.
- Each argument that the default reads can be a name, a literal or a scalar expression over names and literals, such as `x + 1`. The number tests above and `Math.abs`, `min`, `max`, `floor`, `ceil`, `round` and `trunc` can also be repeated on these values. Store any other expression in a `const` before the call.
- Unsupported: a call to a user function, as in `b = g(a)`, a record field, the `length` of a string, strings joined with `+`, and a parameter that is an object, a `Date`, a function or a value of a type parameter.

## Arrow functions with a type on the constant

A constant can have the type of its function. The parameters and the result get their types from there, and the contract stands on the constant.

```ts
type Choose<T> = (a: T, b: T) => T;

/** @ensures result === a || result === b */
export const least: Choose<bigint> = (a, b) => (a < b ? a : b);
```

- The type can be a function type, an alias, an interface, a type from another file or a package, or `typeof g`.
- For a generic alias or interface, a type such as `T` stands for the argument, so `Choose<uint8>` checks the range of the parameters and the result. The checker also substitutes a direct array element in `T[]`, `readonly T[]`, `Array<T>` and `ReadonlyArray<T>`.
- Callers see the result type of the constant, even if the function returns less, and know the rest from the contract.
- The function can have fewer parameters than its type. A checked call then passes only the ones that it has, and the types of the others have no effect.
- In JavaScript, `/** @type {F} */` before the constant does the same.

**Limits.**

- The type needs a call signature without type parameters of its own or a type predicate as the result. For multiple signatures, write the types on the arrow too. Each signature must have the same result type as the arrow. A rest parameter can supply optional parameters followed by a rest parameter on a fully typed arrow.
- For deeper nesting such as `readonly T[][]`, write the types on the function too.
- A type on the function itself comes first. It must take every value that the type of the constant lets callers pass, also where TypeScript accepts less for a method. A type such as `uint8` or `int` on the constant must then also be on the function.
- If the result is `void`, the function cannot return a value.
- In JavaScript, a type with `@template` and one from `@callback` are not supported.
- A contract on the type itself is an error, also in another file.
- `satisfies` and `.vts` files are not supported here.

## `let` arrows

A top-level `let` with an arrow function is checked like a `const` if no code can give it another value:

```js
/**
 * @param {unknown} x
 * @returns {boolean}
 * @ensures result === (x === true || x === false)
 */
export let isBoolean = (x) => typeof x === 'boolean';
```

A file that imports `isBoolean` cannot assign to it, so only its own file counts. The function and every checked function that uses it are rejected in these cases:

- Any code of the file assigns to it, also inside another function, in a pattern or as the variable of a `for` loop. A local variable with the same name does not count.
- The file uses `eval`.
- The file can run as a script, where other scripts can assign to it. A JavaScript file needs an `import` or `export`. A TypeScript file needs [an export that is not only a type](statements.md#variables-declared-with-var).

In each case, declare it with `const`. In a `.vts` file, it has to be a `const`.

## A fallback for a built-in

In JavaScript, a constant can take a built-in function if the engine has it, and otherwise a function of its own:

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

Nothing says which of the two an engine takes, so the contract must hold for both. VerifyScript checks the function as if it began with `if (engineHasSign) return Math.sign(x);`.

- The built-in is a function of `Math`, `Number`, `Object`, `Array` or `String` that VerifyScript supports in a call. `??` works in place of `||`.
- The function is a function expression without `this`, `arguments`, its own name, a default value, a pattern or an optional parameter. Write `||` on the line of the built-in, and the parameters on the line of `function`.

## String properties of a function

A JavaScript module can set a string property on a function with a single assignment such as `colour.black = 'b'`. A synchronous function with string parameters can read its own properties in its body and contract. Calls to `startsWith`, `endsWith` and `includes` on strings are supported.

The proof assumes each property is an own data property with a string value when the function runs. A caller can replace the string between calls, so the contract must hold for every value. Use checked exports to reject a missing property, a getter or a value of another type. To call the function from other checked code, pass the strings as parameters instead.

## Methods of a constant object

A method in a top-level object literal can have a contract. It is checked like a function with the same body, and a report calls it `Projection.clamp`:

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

- The method cannot use `this` or `super`, because `this` depends on the call. Move the values that it needs to constants of the module, or [declare a class](../classes.md).
- The object is a `const`, and nothing in the file writes a field with the name of the method or a calculated field of the object. No later member can replace the method.
- The check looks only for writes in the same file that use the name of the object or the name of the method. It does not find a replacement through another name of the object, as in `const other = P; Object.assign(other, more)`, or in another file.
- A function expression cannot use its own name, as in `m: function inner(n) { return inner(n - 1); }`.
- The name is written out, as in `clamp(lat)`. Getters, setters, generators, methods of an inner object and `@trusted` are rejected.
- Checked code cannot call such a method. Write a top-level function for that, and use it in the object.
- `vsc replay` and `vsc test` skip these methods.

## Functions inside functions

A function can declare a function and call it.

```ts
/** @ensures result === n + 2n */
export function next(n: bigint): bigint {
  let step = 1n;
  const add = (k: bigint): bigint => k + step;
  step = 2n;
  return add(n);
}
```

A call is checked with the body, with each argument evaluated once and before it. So the function reads a variable as it is when the call runs, here `step` after the assignment. It has no contract of its own. It can call checked functions and other functions inside the function, and throw.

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

- The forms are `const f = (k) => e`, `const f = (k) => { ... }`, `const f = function (k) { ... }`, a function declaration, which can stand below its calls, and an arrow function that is called where it is written.
- An arrow function in a method can read `this`, if its body is one expression.
- Array methods take the name of a `const` with an arrow function where they take an [inline arrow callback](../vts/collections.md#check-array-callbacks), as in `xs.filter(isBig)`.
- A body that is one expression (or one `return` of one) reads an array, a `Map` or a `Set` of the function around it by its name.
- A body with statements can assign to its own parameters and locals. A comment with `@assert`, `@lemma name(a)`, or `@invariant` and `@decreases` before a loop [means in it what it means in a checked function](../jsdoc.md#loop-invariants-and-assertions), and is checked at each call of the function, with the arguments of that call.

**Limits.**

- A call needs every argument. Parameters are simple names without defaults, and take numbers, bigints, booleans and strings.
- A second untyped `const` can name a local `const` arrow declared earlier in the same function body, as in `const add = increment`. Use these names for calls or array method arguments. Returning a named local function or storing it in a `let`, an array or a field is unsupported.
- No function inside a function can write to a variable of the function around it. Return the new value and assign it at the call.
- A body that is one expression cannot assign.
- A body with statements reads only the numbers, bigints, booleans and strings of the function around it, and returns a number, a bigint, a boolean, a string or nothing. Declare the types of its parameters, as for a checked function.
- Calls of a function with statements stand in code that runs, not in a contract, an assertion, the test of a loop or a callback.
- A comment such as `@assert` in a function that nothing calls is an error, because nothing would check it.
- Unsupported: a function that calls itself or that calls another which calls it, `async` functions and generators, type parameters, a contract on the function, a type on the name of the `const`, `this` and `arguments` in a function declaration or expression, a function with statements in a method, and most [isolated checks](../classes.md#check-class-methods-in-isolation). An isolated top-level function declaration can directly call a local `const` arrow with an expression body that computes with scalar arguments and captured scalar values.

**Returning an arrow.** A function declaration with a postcondition and an explicit function return type can directly return an arrow with a simple expression body, as in `return s => s === skipped ? "" : s`. The checker can prove `typeof result === "function"`. The proof covers creation of the function. What happens on a later call is unchecked, and a checked caller cannot use this factory.

## Function parameters

A top-level function can take a function and call it, if `@pure` names the parameter.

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

`@pure test` is a requirement on every caller. It says that `test` changes nothing, always returns, and gives the same result for the same arguments. The same number means the same for `Object.is`, and an array argument is the same while its contents are. VerifyScript checks it where a [checked function passes the function](#functions-as-arguments), and for no other caller. A caller that passes `() => Math.random() < 0.5` or a function that counts its calls breaks the contract, and then nothing holds that was proved.

- With `@pure` alone, the proof must hold for every function with those properties. Contracts can call the parameter in `forall`, `exists` and array callbacks.
- A requirement on the function is a `@requires` that calls it, as in `@requires g(x) > x` or `@requires forall(0, n, (i) => g(i) >= 0)`. A caller has to prove it for the function that it passes.
- Arguments and results can be `number`, `int`, `bigint`, `boolean`, `string`, `unknown`, `any` or a type parameter. An argument can also be an array, if the call passes a parameter of the checked function by its name. A predicate can return `boolean | undefined`. A result can also be `void`, for a call as a statement.
- A function parameter that can be `undefined` needs no `@pure` if the function does not use it, or only passes it on to a [trusted function](../contracts.md#trust-a-function-of-your-own) or to another such parameter. The same holds for a field of a parameter, as in `toDate(date, options?.in)`.
- A parameter with a generic call signature such as `<T>(x: T) => T` can be tested as a function value without `@pure`. Calling it is unsupported.
- `String(f)` and `` `${f}` `` give a text of which nothing is known, not even that two of them are equal. The conversion can throw. A contract cannot use it. Even a pure function can have a `toString` that changes an array or another object. The check therefore refuses the conversion where the function or a caller relies on mutable state.
- For a unary bigint callback you can also [put a contract on a TypeScript type alias](../vts/callbacks.md#define-your-own-callback-contract-in-typescript).

**Limits.**

- Literal types such as `0 | 1` are not assumed for a result. Test the value before you rely on it.
- A callback may have trailing optional parameters if every call omits them. For example, call `translate(key, fallback)` when its third parameter is `options?: object`.
- Unsupported: rest parameters, a parameter that can be `undefined`, values that can be `null`, overloads, a type alias with type parameters, `test.call(...)`, passing a parameter with `@pure` on to an array method, methods of classes, and `.vts` files.

### A replaceable module callback

A parameterless wrapper can return a call to a module variable such as `let source: () => number = () => 0`. Each assignment must be the whole body of a setter that stores a parameter of the same type. VerifyScript leaves that setter unchecked and lists the callback's return type as an assumption. The callback can throw or return any number, including `NaN`. The wrapper's postconditions can only refer to its result. Other checked functions cannot call the wrapper because the callback can change shared state.

### A callback on a fallback object

Freezing a default object does not restrict the callback on an object supplied by the caller. If the callback always returns the same value for the same arguments without changing anything, pass it as a separate parameter and name it with `@pure`. Choose the default before calling the checked function.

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

- **An arrow function** whose body is one expression. It computes with its parameters, literals, and the numbers, bigints, booleans and strings of the function around it, with arithmetic, comparisons, `&&`, `||`, `??` and `? :`. It reads a variable such as `step` as it is at the call. It can also read `xs.length` and an element `xs[i]` of an array of the function around it that the function does not change, read a scalar field of a record parameter, check `size` or `has` on a Set or Map parameter, read a Map parameter with `get`, and call `Math.abs`, `Math.sign`, `Math.min`, `Math.max`, `Math.floor`, `Math.ceil`, `Math.trunc`, `Math.round` and `Math.fround`.
- **The name of a function** with such a body: a [function inside the function](#functions-inside-functions), or a checked function of the module that reads only its parameters. The check uses its body and not its contract.
- **A function parameter of the caller** that its own contract names with `@pure`, of the same type.

**Limits.**

- The function must take every argument that the function type allows. One with `k: uint8` or `k: int` cannot be passed for `(k: number) => number`, because the callee can call it with 300 or 0.5. The same holds for `k: uint8` where the type has `int`, for `0 | 1` where it has `number`, and for a function with `@numeric int` where it has `number`. A wider type, such as `k: number` for `int`, is fine.
- In JavaScript, write the type on the parameter, not on the whole function.
- If the callee has [overloads](#overloads) or is a constant with a type, the type in the implementation counts, and a type parameter there can be any type that its constraint allows.
- For a generic function such as `gen<T>(f: (k: T) => number, x: T)`, a callback taking `uint8` works when every argument that supplies `T` is an unchanged `uint8` parameter or a literal such as `255`. Arrays, records, overloads and callbacks returning `T` require a callback that accepts the full type.
- The expression must have a value for every argument that the type allows, not only for the ones that the callee passes. So `(n) => 10n / n` is rejected with `Division by zero`, also if the caller requires that `x` is not zero, and `(n) => n + xs[0]` is rejected with `Array index out of bounds` unless the caller knows that `xs` has an element. A result that has to be an `int` must be a safe integer for every argument.
- A named function with `@requires` is an error, because nothing proves it for the calls that the callee makes.
- Rejected in a passed function: other calls including checked functions, a read of a nested field or a mutable local collection, a method of an array, an assignment, a function with statements, a function with `@trusted` or of a package, and an expression that chooses between two functions.
- A function type with an array argument or without a result cannot be passed, and neither can a promise.

## Rest parameters

A top-level function or a synchronous class method can read a rest parameter of scalars as an array of any length. In a method, use a concrete scalar element type and avoid overrides. A method call such as `this.count(1, ...xs)` packs the arguments into a fresh array.

With `--isolated`, a constructor can take scalar rest arguments. For example, `new Color(v, v, v)` passes an array of length three to `constructor(...channels)`. If both the parameter and `this.channels` have type `readonly number[]`, a single assignment `this.channels = channels` preserves the length. The values of the stored elements are unknown. Supply constructor arguments individually, without spreads.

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

- A call passes each element, and the caller has to prove what the contract requires of the array.
- Elements are `number`, `int`, `bigint`, `boolean`, `string`, `unknown`, `any` or a numeric type such as `uint8`, and can be `null` or `undefined` if the type says so.
- A call evaluates the arguments from left to right, and can pass none. The arguments can include array spreads such as `at(1, ...xs, ...ys)`. The rest array gets a copy of the elements.
- For `...xs: T[]`, pass scalar arguments or spread named scalar arrays. The verifier infers `T` from all of them and any earlier parameter of that type. At least one argument must determine the type.
- In a synchronous top-level function declaration, `...rows: Row[]` can collect plain records of scalar fields. Pass fresh literals such as `first({ id: 3n }, { id: 4n })`, or spread a single named array as in `first(...rows)`. The literal fields must have literal values. A getter or a call could have observable effects when the arguments are evaluated.
- Parameters before the rest parameter can have defaults. Supply those parameters individually.
- In a `.js` file, declare the type as an array: `@param {number[]} xs`.

**Limits.**

- The call may throw if the argument list exceeds the engine limit.
- Unsupported: a spread argument that supplies a fixed parameter, elements that are arrays, mixtures of record spreads and literals, and a change of the array, as in `xs.push(1)`.
- Unsupported places: a function inside a function, a function of a package, a function that [changes an object](../vts/records.md#change-a-record) and the type of a [function parameter](#function-parameters).
- A function with a rest parameter cannot be [passed](#functions-as-arguments) to another one.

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
- Unsupported: `texts.raw`, a project method as the tag, a tag with [overloads](#overloads), a template in a contract or as a statement of its own, and escapes other than `\n`, `\x41`, `\u0041` and the like. A tag gets `undefined` for the text with an invalid escape.

## Overloads

A function with overload signatures is checked with the signature of its implementation. The contract belongs there too, and every call uses it.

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

The same rules apply to `@overload` in JSDoc comments.

**Limits.**

- The checker does not rely on an overload that the implementation does not keep. If the implementation returns `number | null` and the overload says `number`, a call must prove that the result is not `null`, from the contract of the implementation.
- A call is rejected if the overload says more about the result than that, such as `0 | 1`, `never` or the type of a field, and the implementation does not declare it. So is an argument that the implementation does not take.
- The checker does not test an overload itself. Code outside the check that calls the function sees its types without a proof.
- A type such as `uint8` or `int` in an overload must also be in the implementation. If the implementation omits its result annotation, the verifier infers the result from its body. TypeScript checks the contract with `result` of type `unknown`, so a test such as `typeof result === typeof value` works. Declare the result type for operations that require it, such as `result > 0`.
- For a [type parameter](generics.md), a literal as the argument gives the result a literal type. Write `f<number>(5)`.
- `.vts` files cannot declare overloads.
