---
title: Statements, throw and try
sidebar_label: Statements
---

# Statements, `throw` and `try`

Conditions, loops, locals, `var`, `switch`, operators on constants, `throw` and `try`. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

| Feature                             | Status      | Notes                                                                                                                                                                                                                               |
| ----------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `if`, `else`, ternary, early return | Supported   | A condition can be [any scalar](#values-as-conditions).                                                                                                                                                                             |
| `for`, `for...of`, `while`          | Partial     | Simple loops work as written. Others need an [invariant](../jsdoc.md#loop-invariants-and-assertions) from you.                                                                                                                      |
| `++` and `--` as statements         | Supported   | They check like `i = i + 1` and `i = i - 1`.                                                                                                                                                                                        |
| `++` and `--` as values             | Partial     | [At the start of a `while` condition](../vts/loops.md#update-the-counter-in-the-condition), as in `while (++i < n)` or `while (n--)`, and [in an index](../vts/loops.md#update-a-counter-in-an-index), as in `result[count++] = x`. |
| `break`, `continue`                 | Supported   | [Labels](older-javascript.md#labels-and-the-comma-operator) are rejected.                                                                                                                                                           |
| `for...in`                          | Unsupported | [On purpose](older-javascript.md#for-in). Use `for...of` over [`Object.keys(o)`](../vts/records.md#visit-the-keys-of-an-object) or a readonly array, or a counted loop.                                                             |
| `switch`                            | Supported   | [Cases need constants](#switch). Class methods accept only [some forms](../classes.md#check-class-methods-in-isolation).                                                                                                            |
| `throw`                             | Supported   | `throw new RangeError(message)`, with a [standard error class or an empty subclass](#functions-that-throw).                                                                                                                         |
| `try`, `catch`, `finally`           | Supported   | The [caught value is unknown](#try-catch-and-finally). It can only be thrown again.                                                                                                                                                 |
| Repeated and shadowed names         | Supported   | Names follow [TypeScript's scoping rules](../tsconfig.md). Methods and isolated functions can shadow only scalar names.                                                                                                             |
| `var`                               | Partial     | Where it behaves [like `let`, or like a constant](#variables-declared-with-var) at the top level. Not in `.vts` files.                                                                                                              |
| Module-level `let`                  | Unsupported | A function cannot use one. Module-level constants work in the default mode.                                                                                                                                                         |
| `**`                                | Partial     | On [integer constants](#powers-of-constants), as in `10 ** 8`.                                                                                                                                                                      |
| `%` on fractions                    | Partial     | [`x % 1` and `Math.round(x) % 60`](../numbers.md#integer-division), with a safe rounded value. `%` works on `int` and `bigint`.                                                                                                     |
| Bitwise operators                   | Partial     | [On numbers](../numbers.md#32-bit-operators). On `bigint`, only [`<<` and `>>` by a literal](../numbers.md#bigint-shifts-and-conversions).                                                                                          |

## Console output

A statement such as `console.warn('Invalid count', count)` checks each argument. The global methods `log`, `info`, `warn`, `error` and `debug` can take strings, numbers, bigints, booleans, `null` and `undefined`. Printing an object can run user code, so pass the fields you need.

The verifier assumes the standard host console. Output may throw and does not change program values. Isolated JavaScript includes the logging declarations. In a TypeScript project, include the platform types that declare the console.

## Values as conditions

A string, number, bigint or boolean works as a condition, also where it can be `null` or `undefined`. That covers `if`, `while`, `for`, `? :`, `!`, `&&`, `||` and the result of `every`, `some`, `find`, `findIndex` and `filter` callbacks. The false values are `''`, `0`, `-0`, `NaN`, `0n`, `null`, `undefined` and `false`:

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

- `a && b` and `a || b` give one of the operands, as in JavaScript. With operands of different types, such as a string and a number, the value is a [union](values.md#unions-of-scalar-types) of both.
- The right operand and its checks count only where it runs. `n && 10n / n` never divides by zero.
- TypeScript gives `n && 1` with `n: number` the type `0 | 1`, although it is `NaN` for `NaN`. VerifyScript accepts it in calculations and where only a `number` is wanted, as in `const y: number = n && 1`, and as an argument or a result of type [`0 | 1`](values.md#literal-types), where the proof has to exclude `NaN`. It is an error where nothing proves the type `0 | 1`, as in a field of an object that you pass or in an assignment. The same goes for a left operand of a [type parameter](generics.md) or of a type such as `Uppercase<string>`, which TypeScript never takes for a false value. With `n: int` there is no `NaN`, so `n && 1` is `0` or `1`.
- A contract clause is a boolean. Write `@requires !!s`, not `@requires s`.
- The name of an array, `Map` or `Set` is true as a condition and equals neither `null` nor `undefined`, because its type says that it is there. So guards for callers without types are accepted, such as `xs == null ? 0 : xs.length` and `if (xs && xs.length)`. `xs && xs.length` has the value `xs.length`, also in a local without a declared type, but `xs || other` is rejected.
- A [record parameter that can be missing](../vts/records.md#pass-a-record-that-can-be-missing) works as a condition if no string, number or `false` fits its type. Other records, objects, values of a [type parameter](generics.md) and values of type `unknown` or `any` are rejected as conditions. So is a class field that can be `null` or `undefined`: compare it with `!== null` instead.

## Locals without an initial value

A function can declare a local first and give it a value later:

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
- In a function, `let y, w; y = w = 3;` sets both locals. A chain evaluates the right side once and checks each assignment from right to left. Each target must be a scalar local declared without an initial value.
- A logical assignment to such a local evaluates the right side only when needed. `y ??= 4` keeps zero, `y ||= 4` replaces it, and `y &&= 4` writes only if the previous value was truthy.
- Without a declared type, the values that the function assigns to the local decide its type. They must fit together, such as numbers and `null`. For others, declare the type, as in `let y: number | string`.
- The value must be a scalar, such as a number, a string or a boolean. An array, an object or a `Date` needs a `const` with its value.
- In a method, and in a function that reads the fields of an instance, the first assignment must be in the same block as the declaration, before any other use. Both arms of a simple `if` can supply that value in a method.
- A `var` without a value cannot be in a loop, because it keeps the value of the previous round. Use `let` there, which starts as `undefined` in each round.

## Variables declared with `var`

A `var` belongs to its whole function, and it is `undefined` until its declaration runs. VerifyScript accepts one for which that makes no difference:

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

- **In a function,** each `var` needs a name that no parameter or function of the function has. It can be used only after its declaration, and inside the block or `for` loop that contains it. In a loop, it also needs an initializer.
- **Several `var` declarations in a function can share a name,** as in two loops that both declare `var i`, if each has an initializer and none is inside the block or loop of another. TypeScript requires the same type for all of them, but each can have its own numeric type, such as `int` or `uint8`. An array callback cannot use the name.
- **At the top level,** a `var` is a constant, needs a name of its own and needs the same kind of initializer. The JavaScript of the file must have an `import` or `export`, because any script can change the variables of another script. A TypeScript file needs an exported variable, function or class with a value, an import without names, or the extension `.mts`, because compilers leave out types and can leave out other imports. Nothing in the file can assign to the name again, also not in a function without a contract, and the file cannot contain `eval`.
- **A top-level `var` needs its value before any function runs.** The code above it cannot use the `var` or a function declaration of the file, and no file that this one imports can import it back. VerifyScript does not read the code of packages, so the file and the files it imports can import only `@verifyscript/core`, `node:` modules and relative paths to source files. They cannot contain JSX or use the name `require`. A `const` has neither limit, because reading it too early throws.
- Methods follow the same rules, but cannot use a top-level `var` of a file that imports anything except `@verifyscript/core` and `node:` modules. Functions checked with `--isolated` cannot use a top-level `var`.

Every other `var` is an error that says which rule it breaks. Use `let` or `const` there.

## `switch`

A `switch` works over a string, number, bigint or boolean, a value that can be `null` or `undefined`, a value of type `unknown`, and `typeof x`:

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
- Each case needs a constant: a literal, a calculation with literals or a top-level `const`. Use `if` and `else` for `switch (true)` and for cases that depend on variables.
- A `switch` without `default` needs no `return` after it if its cases cover every possible value. That is proved from the [listed values of the parameter](values.md#literal-types) and other known facts, not from the TypeScript type. For example, the values of a `Map<string, 0 | 1>` need a `default`.
- A `break` leaves the `switch`, and a `continue` goes on with the loop around it.
- A variable declared in one clause cannot be used in another. Declare it before the `switch`.

## A check that every case is handled

The type `never` says that code cannot run. TypeScript decides that from the types, and the checker proves it:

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

- The other forms are `const unhandled: never = s`, `s satisfies never`, `return s`, and `assertNever(s)` without `return`, after `throw` or as the value of a variable. They work in a `switch`, after an `if` and anywhere else a statement can be.
- `assertNever(s)` can be a branch of a conditional, as in `s.kind === 'square' ? s.side : s.kind === 'circle' ? 2n * s.radius : assertNever(s)`.
- A message can contain the value, as in ``throw new Error(`Unexpected ${s satisfies never}`)`` and `throw new Error(JSON.stringify(s))`.
- If the statement can run, for example because of a cast, the check reports `Type invariant failed: never`. If it cannot, the rest of its block is not checked.
- Nothing can call a function with a parameter of type `never`, so it is counted as [not checked](files.md#code-that-is-not-checked) and cannot have a contract.
- The call is rejected in a contract and on the right side of `&&`, `||` and `??`.
- The function needs a parameter of type `never`. A function such as `fail(message: string): never` is rejected.

## Powers of constants

`a ** b` and `Math.pow(a, b)` have an exact value if both operands are integer constants of type `number` and the result is a safe integer. An operand can be a literal, a constant, or a sum, difference, product or power of them. In the initializer of a constant, the operands must come from its own file:

```ts
const maxDays = Math.pow(10, 8);
const maxTime = maxDays * 24 * 60 * 60 * 1000;

/** @ensures result === 8640000000000000 */
export function latest(): number {
  return maxTime;
}
```

JavaScript lets an engine approximate other powers. `10 ** -2`, `x ** 2` with a variable and `2n ** 3n` are rejected, and so is a function that uses a constant such as `const cent = Math.pow(10, -2)`. Write `0.01` or `x * x` instead. In a function, `Math.pow` with other operands has a contract, which does not give the exact value.

## Functions that throw

A `throw` ends the function, so the code after a guard can rely on it. Postconditions describe the result, and hold whenever the function returns.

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

- **The report names the functions that may throw,** because their contracts do not say for which inputs they return. With `--json` and in the API, `mayThrow` lists them. A function is on the list if it contains a `throw`, takes a [promise](async.md), or calls a function on the list or a [function of a package](../contracts.md#a-package-function-may-throw), even if no input reaches the `throw`. If callers must never see the error, state the condition with `@requires` as well.
- **A call while the module loads** can throw a `ReferenceError` if the function reads a constant before its declaration runs. [The report can miss this error](../verification.md#what-a-passing-check-means).
- **A call that throws ends the caller too.** After the call, the caller knows the postconditions of the callee. The postconditions of the caller also hold only when it returns.
- **Some permitted input must return.** If the solver proves that every input throws, the check fails with `Every permitted input throws, so the postconditions say nothing`. A function in which every path ends in a `throw` is rejected.
- **What can be thrown.** Only `new` with `Error`, `EvalError`, `RangeError`, `ReferenceError`, `SyntaxError`, `TypeError` or `URIError`, and at most a message. The message can be a string, or a template or sum with numbers, booleans, `null` and `undefined`. Its own checks apply, such as array bounds. A named, undecorated, empty subclass of one of those errors is also supported, including a class imported from another project file. For example, `export class InputError extends Error {}` uses the inherited constructor. A possible prototype change in the project can replace the base constructor, so it prevents this check. Constructors, fields, options such as `{ cause }` and other thrown values are rejected.
- **What cannot throw.** Contracts, assertions, lemmas, specifications and array callbacks cannot throw or call a function that may.

## `try`, `catch` and `finally`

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

The checker follows each way out of the block with the locals and fields as they are at that point.

- **What reaches the `catch`.** A `throw`, and each call. A call can fail in ways that its contract does not show, because it can use up the stack. This includes built-in functions such as `Math.abs`, getters, properties that a declaration file declares, such as the `size` of a `Set` or the `length` of a typed array, each step of a `for...of` loop and imported helpers such as `assert(...)`, but not clauses in comments or in `.vts` files. The same holds for work that can exceed a size limit of the engine, such as joining strings or arrays, `push`, and sums of `bigint`. Arithmetic on numbers, comparisons, other reads and assignments cannot throw, so the `catch` cannot see a state between two of them.
- **What must not happen, also in a `try`.** A `bigint` division by zero, `BigInt(x)` of a fraction or NaN, a read through `null` and an index out of bounds are errors, even if a `catch` would hide them. Test for them with an `if`.
- **The caught value is unknown.** `throw e` in the `catch` throws it again. Every other use is rejected.
- **`finally` runs on every way out.** A `return`, `throw`, `break` or `continue` in it replaces the one that was on its way.
- **A function that catches every throw does not throw.** The report does not say `May throw` for it.
- **Outside every `try`,** a program that runs out of stack or memory is [outside the model](../verification.md).

One form is rejected. A function that returns an array cannot write to an array in a `finally` block.
