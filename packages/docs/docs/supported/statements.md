---
title: Statements, throw and try
sidebar_label: Statements
---

# Statements, `throw` and `try`

| Feature                             | Status      | Notes                                                                                                                                                                                                          |
| ----------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `if`, `else`, ternary, early return | Supported   | A condition can be [any scalar](#values-as-conditions).                                                                                                                                                        |
| `for`, `for...of`, `while`, `do`    | Partial     | Simple loops work as written. Others need an [invariant](../jsdoc.md#loop-invariants-and-assertions) from you.                                                                                                 |
| `++` and `--` as statements         | Supported   | They check like `i = i + 1` and `i = i - 1`.                                                                                                                                                                   |
| `++` and `--` as values             | Partial     | [At the start of a `while` condition](../vts/loops.md#update-the-counter-in-the-condition), [in an index or as a direct argument](../vts/loops.md#update-a-counter-in-an-index), as in `text.charCodeAt(i++)`. |
| `x = v` as a value                  | Partial     | [Where the statement always runs it](#assignments-as-values), as in `Number.isFinite(x = +x)`.                                                                                                                 |
| `break`, `continue`                 | Supported   | [Labels](older-javascript.md#labels-and-the-comma-operator) are rejected.                                                                                                                                      |
| `for...in`                          | Unsupported | [On purpose](older-javascript.md#for-in). Use `for...of` over [`Object.keys(o)`](../vts/records.md#visit-the-keys-of-an-object) or a readonly array, or a counted loop.                                        |
| `switch`                            | Supported   | [Cases need constants](#switch). Class methods accept only [some forms](../classes.md#check-class-methods-in-isolation).                                                                                       |
| `throw`                             | Supported   | `throw new RangeError(message)`, with a [standard error class or an empty subclass](#functions-that-throw).                                                                                                    |
| `try`, `catch`, `finally`           | Supported   | The [caught value is unknown](#try-catch-and-finally). It can only be thrown again.                                                                                                                            |
| Repeated and shadowed names         | Supported   | Names follow [TypeScript's scoping rules](../tsconfig.md). Methods and isolated functions can shadow only scalar names.                                                                                        |
| `var`                               | Partial     | Where it behaves [like `let`, or like a constant](#variables-declared-with-var) at the top level. Not in `.vts` files.                                                                                         |
| Module-level `let`                  | Partial     | With a [number](#module-variables-that-change) or an [arrow function](functions.md#let-arrows). Module-level constants work in the default mode.                                                               |
| `console.log` and similar calls     | Supported   | As a statement, with [scalar arguments](#console-output).                                                                                                                                                      |
| `clearTimeout`, `clearInterval`     | Supported   | As a statement, to [stop a timer](#timers).                                                                                                                                                                    |
| `**`                                | Partial     | On [integer constants](#powers-of-constants), as in `10 ** 8`, and as `2 ** x` or `x ** 2`.                                                                                                                    |
| `%` on fractions                    | Partial     | [`x % 1` and `Math.round(x) % 60`](../numbers.md#integer-division), with a safe rounded value. `%` works on `int` and `bigint`.                                                                                |
| Bitwise operators                   | Partial     | [On numbers](../numbers.md#32-bit-operators). On `bigint`, only [`<<` and `>>` by a literal](../numbers.md#bigint-shifts-and-conversions).                                                                     |

## Values as conditions

A string, number, bigint or boolean works as a condition, also where it can be `null` or `undefined`, in `if`, `while`, `do`, `for`, `? :`, `!`, `&&`, `||` and the result of `every`, `some`, `find`, `findIndex` and `filter` callbacks.

```ts
/** @ensures result === (s === undefined || s === '' ? 0 : s.length) */
export function size(s: string | undefined): number {
  return s ? s.length : 0;
}

/** @ensures result === (n === 0 || Number.isNaN(n) ? 100 : n) */
export function limit(n: number): number {
  return n || 100;
}
```

- `a && b` and `a || b` give one of the operands. With operands of different types, such as a string and a number, the value is a [union](values.md#unions-of-scalar-types) of both.
- The right operand and its checks count only where it runs. `n && 10n / n` never divides by zero.
- The name of an array, `Map` or `Set` is true as a condition and equals neither `null` nor `undefined`, because its type says that it is there. So guards for callers without types are accepted, such as `xs == null ? 0 : xs.length` and `if (xs && xs.length)`. `xs && xs.length` has the value `xs.length`, also in a local without a declared type.
- The name of a record, such as a parameter, works as a condition if no string, number or `false` fits its type. It is always true, unless the record [can be missing](../vts/records.md#pass-a-record-that-can-be-missing). So `p && p.x` has the value `p.x` for a record that is always there, and `p == null` is false.
- A test whether a built-in method exists is true, as in `if (xs.indexOf)`, `!Array.isArray` and `typeof s.trim === 'function'`. The method has to belong to an array, a string, a number or a global object such as `Math`, and the [`lib`](../tsconfig.md) of the project has to declare it as part of ECMAScript. The proof assumes a runtime with every method of that version.

**Limits.**

- A contract clause is a boolean. Write `@requires !!s`, not `@requires s`.
- A record in a field that cannot be missing, as in `if (p.inner)`, other objects, values of a [type parameter](generics.md) and values of type `unknown` or `any` are rejected as conditions. So is a class field that can be `null` or `undefined`: compare it with `!== null` instead.
- `xs || other` with an array, `Map` or `Set` is rejected.
- `n && 1` with `n: number` can be `NaN`, although TypeScript gives it the type `0 | 1`. It is accepted in calculations, where a `number` is wanted, and as an argument or a result of type [`0 | 1`](values.md#literal-types), where the proof has to exclude `NaN`. Elsewhere it is an error, as in an assignment. With `n: int` there is no `NaN`. The same goes for a left operand of a [type parameter](generics.md) or of a type such as `Uppercase<string>`.

## `switch`

A `switch` works over a string, number, bigint or boolean, a value that can be `null` or `undefined`, a value of type `unknown`, and `typeof x`.

```ts
/** @ensures result === (d === 'up' ? 1 : d === 'down' ? -1 : 0) */
export function delta(d: 'up' | 'down' | 'left' | 'right'): number {
  switch (d) {
    case 'up':
      return 1;
    case 'down':
      return -1;
    case 'left':
    case 'right':
      return 0;
  }
}
```

- Cases compare like `===`, so `NaN` matches no case and `-0` matches `case 0`. A clause without `break` goes on with the next one, and `default` can be anywhere.
- A `switch` without `default` needs no `return` after it if its cases cover every possible value. That is proved from the [listed values of the parameter](values.md#literal-types) and other known facts, not from the TypeScript type. For example, the values of a `Map<string, 0 | 1>` need a `default`.
- A `break` leaves the `switch`, and a `continue` goes on with the loop around it.

**Limits.**

- Each case needs a constant: a literal, a calculation with literals or a top-level `const`. Use `if` and `else` for `switch (true)` and for cases that depend on variables.
- A variable declared in one clause cannot be used in another. Declare it before the `switch`.

## Functions that throw

A standalone synchronous function with primitive parameters can also use the result of a declared error or warning factory stored in a module `const`. Use `throw new LimitError()` for a factory returning `new () => Error`, or a statement such as `warnUnsafe(source);` for one returning `(detail: string) => void`. A warning can throw. Other checked code cannot call a function that uses these factories.

A `throw` ends the function, so the code after a guard can rely on it, and postconditions hold whenever the function returns.

```ts
import { ensures, type int } from '@verifyscript/core';

export function truncate(s: string, n: int): string {
  ensures((result: string) => result.length <= n);
  if (n < 0) throw new RangeError(`Expected a length, got ${n}`);
  return s.length > n ? s.slice(0, n) : s;
}
```

```text
✓ truncate
  May throw. Its postconditions hold whenever it returns
```

- The report names the functions that may throw, because their contracts do not say for which inputs they return. With `--json` and in the API, `mayThrow` lists them.
- A function is on the list if it contains a `throw`, takes a [promise](async.md), or calls a function on the list or a [function of a package](../contracts.md#a-package-function-may-throw), even if no input reaches the `throw`. If callers must never see the error, state the condition with `@requires` as well.
- A call that throws ends the caller too. After the call, the caller knows the postconditions of the callee.
- A function can throw a new `Error`, `EvalError`, `RangeError`, `ReferenceError`, `SyntaxError`, `TypeError` or `URIError` with at most a message. `throw Error(message)` without `new` is the same. The message can be a string, or a template or sum with numbers, booleans, `null` and `undefined`. Its own checks apply, such as array bounds.
- A named, undecorated, empty subclass of one of those errors is also supported, including a class imported from another project file, as in `export class InputError extends Error {}`. It needs `new`. A static method of an error subclass can also throw an instance of its own class if the class declares only plain static methods.
- A standard error can get fields before it is thrown, as in the next example. In JavaScript, give the local a type such as `/** @type {Error & { code?: number }} */` on the line before it.

```ts
import { ensures } from '@verifyscript/core';

interface CodedError extends Error {
  code: number;
}

export function check(x: number): number {
  ensures((result: number) => result >= 0);
  if (!(x >= 0)) {
    const e = new RangeError('negative') as CodedError;
    e.code = 7;
    throw e;
  }
  return x;
}
```

**Limits.**

- Some permitted input must return. If the solver proves that every input throws, the check fails with `Every permitted input throws, so the postconditions say nothing`. The exception is a [throwing helper](#a-check-that-every-case-is-handled) with an explicit `@ensures false` or `@ensures true`.
- An error class with a constructor or fields, options such as `{ cause }` and other thrown values are rejected.
- An error in a local can only get fields with plain names and be thrown by the same function. Nothing can read it, copy it or pass it on.
- A possible prototype change in the project can replace the base constructor of an error subclass, so it prevents this check.
- Contracts, assertions, lemmas, specifications and array callbacks cannot throw or call a function that may.
- A call while the module loads can throw a `ReferenceError` if the function reads a constant before its declaration runs. [The report can miss this error](../verification.md#what-a-passing-check-means).

## `try`, `catch` and `finally`

The checker follows each way out of a `try` block with the locals and fields as they are at that point.

```ts
import { ensures, type int } from '@verifyscript/core';

function parsePort(n: int): int {
  if (n < 1 || n > 65535) throw new RangeError('port');
  return n;
}

export function portOrDefault(n: int): int {
  ensures((result: int) => 1 <= result && result <= 65535);
  let port: int = 8080;
  try {
    port = parsePort(n);
  } catch {
    // The assignment did not run, so port is 8080.
  }
  return port;
}
```

- A `throw` and each call can reach the `catch`, because a call can use up the stack. This includes built-in functions such as `Math.abs`, getters, each step of a `for...of` loop and imported helpers such as `assert(...)`, and work that can exceed a size limit of the engine, such as `push` or joining strings.
- Arithmetic on numbers, comparisons, other reads and assignments cannot throw, so the `catch` cannot see a state between two of them.
- `finally` runs on every way out. A `return`, `throw`, `break` or `continue` in it replaces the one that was on its way.
- A function that catches every throw does not throw. The report does not say `May throw` for it.

**Limits.**

- The caught value is unknown. `throw e` in the `catch` throws it again. Every other use is rejected.
- A `bigint` division by zero, `BigInt(x)` of a fraction or NaN, a read through `null` and an index out of bounds are errors, even if a `catch` would hide them. Test for them with an `if`.
- A function that returns an array cannot write to an array in a `finally` block.
- Outside every `try`, a program that runs out of stack or memory is [outside the model](../verification.md).

## A check that every case is handled

The type `never` says that code cannot run, and the checker proves it.

```ts
type Shape = { kind: 'square'; side: bigint } | { kind: 'circle'; radius: bigint };

function assertNever(value: never): never {
  throw new Error(`Unexpected ${JSON.stringify(value)}`);
}

/** @ensures result === (s.kind === 'square' ? s.side : 2n * s.radius) */
export function width(s: Shape): bigint {
  switch (s.kind) {
    case 'square':
      return s.side;
    case 'circle':
      return 2n * s.radius;
    default:
      return assertNever(s);
  }
}
```

- The other forms are `const unhandled: never = s`, `s satisfies never`, `return s`, and `assertNever(s)` without `return`, after `throw`, as the value of a variable or as a branch of a conditional. They work anywhere a statement can be.
- A message can contain the value, as in ``throw new Error(`Unexpected ${s satisfies never}`)``.
- If the statement can run, for example because of a cast, the check reports `Type invariant failed: never`. If it cannot, the rest of its block is not checked.

**Limits.**

- A synchronous helper such as `function fail(message: string): never { throw new Error(message); }` also works. Its body must consist of one throw. Without a contract the checker skips the helper. Give the declaration or a block arrow `@ensures false` or `@ensures true` to check the throw expression and prove that it cannot return. Callers must prove the call unreachable. One exception is a standalone call to a local, uncontracted function declaration that takes a string and throws a standard error with that message. The verifier checks the argument and treats the call as a throw.
- Nothing can call a function with a parameter of type `never`, so it is counted as [not checked](files.md#code-that-is-not-checked) and cannot have a contract.
- The call is rejected in a contract and on the right side of `&&`, `||` and `??`.

## Locals without an initial value

A function can declare a local first and give it a value later.

```ts
/** @ensures result >= 0 */
export function positive(x: number): number {
  let y;
  if (x > 0) y = x;
  else y = 0;
  return y;
}
```

- The local is `undefined` until its first assignment. Each use that needs a value proves that there is one, so this also covers `let y!: number`. If the value can be missing, the check reports `y can be undefined`.
- Without a declared type, the values that the function assigns to the local decide its type. They must fit together, such as numbers and `null`. For others, declare the type, as in `let y: number | string`.
- In a function, `let y, w; y = w = 3;` sets both locals. A chain evaluates the right side once and checks each assignment from right to left. Each target must be a scalar local declared without an initial value.
- In a function, `[y, w] = [w, y]` and `({ y, x: w } = { y: w, x: y })` evaluate every value before storing any. Both sides must be literals with the same positions or named properties in the same order. Use plain scalar targets declared without initializers.
- Both arms of an `if` can declare `var y;` in separate blocks when all uses stay inside those blocks and neither declaration runs in a loop.
- A logical assignment to such a local evaluates the right side only when needed. `y ??= 4` keeps zero, `y ||= 4` replaces it, and `y &&= 4` writes only if the previous value was truthy.

**Limits.**

- Without a declared type, use scalar values. A typed `let` can hold a scalar array or a record, as in `let xs: readonly bigint[];` or `let item: { readonly id: number };`. Assign the value before reading it. Replace the array only outside loops. A local `Date` needs a `const` with its value.
- In a method, and in a function that reads the fields of an instance, the first assignment must be in the same block as the declaration, before any other use. Both arms of a simple `if` can supply that value in a method.
- A `var` without a value cannot be in a loop, because it keeps the value of the previous round. Use `let` there, which starts as `undefined` in each round.

## Define a property before returning

A top-level function can call [`Object.defineProperty`](https://tc39.es/ecma262/multipage/fundamental-objects.html#sec-object.defineproperty) immediately before a return in two cases.

- Add a getter such as `{ get: () => true }` to a new object literal held in a `const`, then return it. Use a literal key absent from both the object and its return type. The getter must return a literal number, string or boolean.
- Define a string value on a `Record<string, string>` parameter with `{ value, enumerable: true }` or another combination of literal descriptor flags. The dictionary must be an ordinary object. It cannot be used anywhere else in the function. All other parameters must be scalars.

The proof covers normal returns. A definition can throw on a nonextensible dictionary. VerifyScript checks these functions independently and rejects calls to them from checked code.

## Console output

A statement such as `console.warn('Invalid count', count)` checks each argument. The global methods `log`, `info`, `warn`, `error` and `debug` can take strings, numbers, bigints, booleans, `null` and `undefined`.

**Limits.**

- Printing an object can run user code, so pass the fields you need.
- The verifier assumes the standard host console. Output may throw and does not change program values.
- Isolated JavaScript includes the logging declarations. In a TypeScript project, include the platform types that declare the console.

## Timers

A function can stop a timer with `clearTimeout(id)` or `clearInterval(id)`, as a statement. The argument is a number, a string, `null` or `undefined`. The verifier assumes the standard function of the host, which changes no value that the program can read. A timer object of Node.js is unsupported.

## Assignments as values

An assignment to a `let` local or a parameter can be part of a larger expression.

```js
/**
 * @param {float64} value
 * @returns {float64}
 * @ensures Number.isFinite(result)
 */
export function finite(value) {
  return Number.isFinite((value = +value)) ? value : 0;
}
```

It is checked as `value = +value` before the statement, so everything after it reads the new value. In `@ensures`, a parameter still means the value that the caller passed.

**Limits.**

- The assignment has to be in a `return`, an expression statement, an `if` condition or the first variable of a declaration, and the statement always has to run it. In the right operand of `&&`, `||` or `??`, a branch of `?:`, a loop condition, a callback or a contract, it is rejected.
- Whatever JavaScript evaluates before it in the statement can only be a name or a constant, and cannot read the variable. So `f(x, x = 1)` and `g() + (x = 1)` are rejected.
- The value is a string, a number, a boolean, another scalar or a `Date`. An array, an object, a `Map` or a `Set` needs a statement of its own, with the [rules for its type](../vts/collections.md).
- Elsewhere, write the assignment in its own statement. `++` and compound assignments such as `+=` have [their own places](../vts/loops.md#update-a-counter-in-an-index).

## Module variables that change

A function can read and change a top-level `let` that holds a number, such as a counter for ids:

```ts
let count = 0;

/** @ensures result >= 0 */
export function nextId(): number {
  return count++;
}
```

Other functions can change the variable during any call or `await`. So each read gives an unknown number, also directly after a write, and two reads can differ. Read the variable into a `const` to use one value twice.

- If the file only counts, with `++`, `--` and assignments of number literals, each read is between the least and the greatest value that this can give. Above, it is never negative and never `NaN`. After any other assignment, or with a literal beyond `2 ** 53`, a read can give any number, also `NaN`.
- Each assignment in the file must give a number whatever its types say, because a value of type `any` could be a string. Arithmetic with literals or with the variable does, and so does a unary plus, as in `count = +value`. After `count = value`, no function can use the variable.
- Assignments can be `=`, `++`, `--` or arithmetic, such as `+=`. The variable cannot be read in a contract, the condition or update of a loop, or a function inside the function.
- The variable must start with such a value, and its type can only be `number` or left out. It must be in a module, and the function in the same file. Methods of a class in a TypeScript file cannot use it.
- With `--isolated`, each read gives any number, also if the file only counts.

## Powers of constants

`a ** b` and `Math.pow(a, b)` have an exact value if both operands are integer constants of type `number` and the result is a safe integer. An operand can be a literal, a constant, or a sum, difference, product or power of them.

```ts
const maxDays = Math.pow(10, 8);
const maxTime = maxDays * 24 * 60 * 60 * 1000;

/** @ensures result === 8640000000000000 */
export function latest(): number {
  return maxTime;
}
```

**Limits.**

- In the initializer of a constant, the operands must come from its own file.
- JavaScript lets an engine approximate other powers. `10 ** -2`, `x ** 3` and `10 ** x` with a variable, and `2n ** 3n` are rejected, and so is a function that uses a constant such as `const cent = Math.pow(10, -2)`. Write `0.01` or `x * x` instead.
- In a function, `2 ** x` is exact for a whole `x` from -1,074 to 1,023, and has [bounds for any other `x`](../numbers.md#supported-operations). `--safe-integer` rejects it.
- In a function, `x ** 2` is a number from 0 to `Infinity`, or NaN for NaN. [Its exact value is unknown](../numbers.md#supported-operations).
- In a function, `Math.pow` with other operands has a contract, which does not give the exact value.

## Variables declared with `var`

VerifyScript accepts a `var` where it makes no difference that it belongs to its whole function and is `undefined` until its declaration runs.

```js
var MAX_LENGTH = 4294967295;

/**
 * @param {readonly int[]} array
 * @returns {int}
 * @ensures -1 <= result && result < array.length
 */
export function firstNegative(array) {
  for (var i = 0, length = array.length; i < length; i++) {
    var value = array[i];
    if (value < 0) return i;
  }
  return -1;
}
```

Every other `var` is an error that says which rule it breaks. Use `let` or `const` there.

**Limits.**

- In a function, a `var` needs a name that no parameter or function of the function has. It is used only after its declaration, inside the block or `for` loop that contains it, and needs an initializer in a loop.
- Two loops can both declare `var i` if each has an initializer and neither is inside the other. Each can have its own numeric type, such as `int` or `uint8`. An array callback cannot use the name.
- At the top level, a `var` is a constant with a name of its own. Nothing in the file can assign to it again, and the file cannot contain `eval`, JSX or the name `require`.
- A JavaScript file with a top-level `var` needs an `import` or `export`. A TypeScript file needs an exported variable, function or class with a value, an import without names, or the extension `.mts`.
- A top-level `var` needs its value before any function runs. The code above it cannot use the `var` or a function declaration of the file, and no file that this one imports can import it back.
- The file and the files it imports can import only `@verifyscript/core`, `node:` modules and relative paths to source files. For a method, the file can import only `@verifyscript/core` and `node:` modules.
- A function checked with `--isolated` can use a top-level `var` with a number, a `bigint`, arithmetic with constants, or calls of `Math` such as `Math.sqrt(2)`. The file can import only `@verifyscript/core` and `node:` modules, and needs no `import` or `export`: [no other script is assumed to change the `var`](../verification.md#what-you-still-have-to-trust).
- Without `import` and `export`, the `var` can be a property of the global object. The file then cannot assign to a property with its name on any object, assign to a calculated property of `this`, `self`, `window` or `globalThis`, or declare a function with its name in a block outside a function.
- With `--isolated`, a file can use `require` and JSX if it exports a declaration, has no `import` or `export { ... }`, and only function declarations stand before the `var`.
