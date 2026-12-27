# Will it work on my code?

RattleScript works best on small synchronous functions that compute a value, such as prices, ranges, indices, paging and geometry. Most application code is outside the subset. The usual approach is to put the logic you care about in its own function and check that.

Unsupported code in a checked function is meant to fail the check. If you see it reported as verified, that is a soundness bug. Please [report it](https://github.com/bhouston/rattlescript/blob/main/SECURITY.md).

For a sense of scale, a [small study](https://github.com/bhouston/rattlescript/blob/main/studies/libraries/README.md) tried 12 preselected functions from d3-ease, simple-statistics and lodash-es without changing their code. Seven verified, and four used something unsupported. A [larger study](case-studies/open-source.md) added contracts to five whole TypeScript projects. In them, 506 of 5,500 functions verify, 396 of them with the original code.

See [common functions](common-functions.md) for complete examples that verify as written. A few features, such as enums and `arguments`, are [left out on purpose](unsupported.md).

## Default and isolated mode

- **For an existing JavaScript file,** start with `rts check --isolated file.js`. It ignores functions without contracts.
- **For a new module, or TypeScript,** use `rts check file.ts`. Every function in the file should be typed and supported.
- **For a [TypeScript project](tsconfig.md),** run `rts check` without files. It checks the functions with contracts and [what their proofs use](tsconfig.md#which-files-are-checked).

The difference matters. A default check fails if any function in the file is unsupported, although it still [checks the others](#code-that-is-not-checked). A TypeScript error stops it from verifying anything in the file. The first errors are often TypeScript's, such as `TS7006 Parameter 'url' implicitly has an 'any' type` or `TS2304 Cannot find name 'fetch'`.

|                                          | Default                                                              | `--isolated`                                                               |
| ---------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Files                                    | `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, `.rts` | `.js`, `.mjs`, `.cjs`, `.jsx`                                              |
| What is checked                          | Every function in the file, except [components](#jsx)                | Only functions and methods with contracts                                  |
| Unsupported or untyped code elsewhere    | [Depends on the code](#code-that-is-not-checked)                     | Ignored                                                                    |
| Calling helpers in the same file         | Yes                                                                  | From a function, only if the helper has a contract                         |
| Calling imported helpers                 | Yes, with [every form of import](#imports-and-exports)               | Not from functions. [Methods](classes.md#follow-calls-between-methods) can |
| Calling functions of a package           | Yes, if they have [contracts](contracts.md#contracts-of-packages)    | No                                                                         |
| Array parameters                         | Yes                                                                  | Only in functions, and not with `--float64`                                |
| Loop invariants                          | In comments, or as calls of `invariant(...)`                         | In [comments](jsdoc.md#loop-invariants-and-assertions)                     |
| [Lemmas](jsdoc.md#state-and-use-a-lemma) | In comments of functions                                             | In comments of functions, for the lemmas of the same file                  |
| `--gen-tests`                            | Exported functions                                                   | Exported class methods                                                     |
| Solver time per query                    | 3 seconds                                                            | 10 seconds                                                                 |

Both modes reject code that [names a built-in, a prototype or a method and changes it](verification.md#changes-to-built-ins-prototypes-and-methods), and assume that nothing else changes one.

## Code that is not checked

A project check without `--all` leaves out [functions that no contract needs](tsconfig.md#which-files-are-checked) and does not report problems in them. This section describes the check of named files, and with `--all`.

A file can hold code that RattleScript does not read. The functions beside it are still checked:

| Top-level code without a contract                                                                                                                                                            | Effect on the check                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `const`, `let` or `var` with any initializer, such as an object, a regular expression or a call                                                                                            | None. A function that uses its value is an error, except a [constant](#imports-and-exports) that RattleScript can calculate, a [lookup table](#lookup-tables) and a [regular expression](strings.md#name-a-regular-expression) |
| An `interface`, a type alias, an enum, or a declaration with `declare`                                                                                                                       | None. A function that uses one that is unsupported is an error                                                                                                                                                                 |
| A [component](#jsx), a function expression, a class expression, a class without methods and accessors, or a function with a [parameter of type `never`](#a-check-that-every-case-is-handled) | Counted as not checked                                                                                                                                                                                                         |
| An unsupported function, a class with methods, a namespace, or a statement that runs, such as `register(run)`                                                                                | Reported at the code, so the command fails                                                                                                                                                                                     |

A contract on such code is always an error. To let checked functions call an unsupported function, [mark it with `@trusted`](contracts.md#trust-a-function-of-your-own). RattleScript then assumes its contract and lists it as trusted. In a `.rts` file, every declaration has to be supported.

These problems reject every function of the file, and of the files that it is connected to by imports: TypeScript errors, contract tags with a mistake, unsupported imports, [CommonJS](unsupported.md#commonjs), [`eval`](unsupported.md#eval-and-function) and [`with`](unsupported.md#with). One run lists them together with the other unsupported statements, and the report counts the functions that were not checked.

Code that is not checked can still change what a proof relies on. RattleScript looks for statements that name what they change, in this code and in every other file of the check. A project check also reads [the project files without a contract](tsconfig.md#which-files-are-checked):

- If it changes a built-in object, as `Math.max = f` and `Object.assign(Math, mine)` do, functions that use a built-in object are errors.
- If a script, a file without imports and exports, declares a name such as `Math`, functions that use a built-in object are errors. The names that a module declares or imports, such as its own `isNaN`, change nothing in other files, and neither does an assignment to a local variable.
- If it writes a property called `every`, functions that read or call a built-in member of that name are errors.
- If it changes a class, as `Counter.prototype.next = f` and `Object.assign(Counter.prototype, methods)` do, the methods of that class are errors. So are the methods of a class with contracts in a file that uses methods or getters of the changed class.
- If it has a subclass that overrides a method or a getter without a contract, as in `class Loud extends Counter { get() { return -7; } }`, checked methods that call `get` on a `Counter` are errors. With a contract, the override is [checked against that of the base class](classes.md#override-a-method). A subclass that only adds other members is accepted.
- If it gives a checked function another value, as in `(clamp as any) = other`, that function is an error.

```text
clamp.ts:12:10  Math may be replaced by code that is not checked, at patch.ts:3. Shadowed intrinsics are unsupported. This may replace Math or one of its members
```

Every other change is assumed not to happen. [Changes to built-ins, prototypes and methods](verification.md#changes-to-built-ins-prototypes-and-methods) has the complete list.

## Imports and exports

A call means the function that TypeScript resolves it to, through any number of re-exports. In default mode, these forms name a function of another file or of a [package](contracts.md#contracts-of-packages):

```ts
import { unit, unit as u } from './math.js';
import unit from './math.js';
import * as m from './math.js'; // m.unit(x)

export { unit, unit as u };
export { unit } from './math.js';
export * from './math.js';
export * as m from './math.js';
export default unit;
export default function unit(x: number): number {
  /* ... */
}
```

- A file that is imported or re-exported by a relative path or a [path alias](tsconfig.md#path-aliases) is checked too, even if nothing in it is used, because importing it runs it.
- `import type`, `export type` and an import whose names all have `type` load nothing, so RattleScript reads the types of that file but does not check it. The same holds for a type such as `import('./b.js').T`, and for a JSDoc `@import` tag in JavaScript. If it has contracts, the report counts them as not checked, with a line such as `b.ts: 1 contract not checked. Only its types are imported`. With `verbatimModuleSyntax`, only the first two load nothing. Node.js also runs `./b.ts` for `import { type T } from './b.ts'`. The file is still not checked, but RattleScript looks for [changes to built-in objects](#code-that-is-not-checked) in it.
- An imported name that no checked function uses can be anything, such as a hook, a class or a constant. A checked function can use only checked functions, constants, package functions with contracts, interfaces, classes and type aliases, such as `type Unit = 'kg' | 'lb'`. Any other name is an error where the function uses it.
- An imported constant needs an initializer whose value RattleScript can calculate: numbers, `bigint`s, strings, booleans, operators, earlier constants of its own file, [powers](#powers-of-constants), and `Math` or `Number` members, as in `export const minutesInDay = 24 * minutesInHour`. An imported `var` follows [rules of its own](#variables-declared-with-var). An imported `let`, and a constant of a package, are errors where a function uses them. An imported [lookup table](#lookup-tables) needs `Object.freeze`.
- Importing a package is assumed to leave JavaScript's built-ins as they are.
- A namespace can only be used to name its exports, as in `m.unit(x)`. It cannot be passed, copied or indexed.
- `export default` needs a name. Expressions and functions without a name are unsupported.
- `import './setup.js'`, which has no name, is unsupported.
- Import from `@rattlescript/core` by name, in the file that uses it.
- [`.rts` files](rts.md) use named imports, and `export` before a declaration.

Other module systems are not modelled. In a `.cjs` file, `require`, `module` and `exports` are errors in both modes. In a `.cts` file, `import x = require(...)` and `export =` are errors.

`rts build` compiles only `.rts` files, unless you ask for [runtime checks](jsdoc.md#check-calls-at-run-time). Use `tsc` to compile TypeScript.

## JSX

Functions with contracts are checked in `.tsx` and `.jsx` files as in other files. JSX itself is not modelled:

- A function with a contract that contains JSX is an error, reported at the JSX expression. Move the calculation to its own function.
- A top-level function or class that contains JSX and has no contract is skipped. The report counts it as not checked, and checked functions cannot call it.

Other code in the file follows the rules of the mode. Imports such as `import React from 'react'` are accepted, and components can use them. In default mode, a function without JSX that calls a hook is reported, as in any other file. For a `.jsx` file with such code, use `--isolated`. In TypeScript, move the calculation to its own `.ts` file.

## Values and types

| Feature                      | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                     | Supported   | Real JavaScript numbers, including fractions, NaN and infinities. A contract claiming `0.1 + 0.2 === 0.3` fails, as it should.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `int` (safe integers)        | Supported   | A [type name](numbers.md) for contracts. Reports `Unsafe integer arithmetic` if a result can leave the safe range.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `bigint`                     | Supported   | Exact. Division needs proof that the divisor is not zero, or reports `Division by zero`. `Number(x)` and `BigInt(x)` [convert](numbers.md#bigint-shifts-and-conversions) where they are exact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `boolean`                    | Supported   | `Boolean(x)` of a number, string, `bigint`, boolean or nullable scalar is true where `if (x)` is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `string`                     | Partial     | `length`, indexing, `slice`, `indexOf`, `startsWith`, templates and [a few more](strings.md#supported-operations). [The parts of a `split`](strings.md#parts-of-a-split) are an array of strings. A string has [fewer than 2^32 characters](strings.md#the-longest-string). `match` and others are rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Regular expressions          | Partial     | `/pattern/.test(s)`, `s.search(/pattern/)` and `s.match(/pattern/) !== null` with a [subset of patterns](strings.md#regular-expressions), and `replace` and `split` with [fewer](strings.md#replace-and-split-with-a-regular-expression).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `null` and `undefined`       | Partial     | Beside a scalar, as in `int \| null` and `string \| undefined`, in the [parameters, results, locals, record fields, array elements and `Map` values](#values-that-can-be-null-or-undefined) of functions, and beside the type of a [record parameter](rts.md#pass-a-record-that-can-be-missing). So can a whole [array, `Map` or `Set`](#arrays-and-objects-that-can-be-missing), an object in an array, a [tagged union](rts.md#pass-a-tagged-union), an object or an array as a result, and an [object of a class](classes.md) as a parameter of a method. The keys of a `Map` or `Set`, a tagged union as a result, and arrays, `Map` and `Set` as parameters of a method cannot have them. Fields of [platform objects](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md#add-a-local-pack), such as `element.parentElement`, can be null. |
| Optional parameters          | Partial     | Scalars, as in `b?: number`, or with a [default](#parameter-defaults), such as `b = 1` or `b = a + 1`, and [records](rts.md#pass-a-record-that-can-be-missing), as in `view?: View`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Records                      | Partial     | [Object parameters](rts.md#pass-a-record) with fields such as `int`, that can nest, and [instances of a class](classes.md#read-an-instance-in-a-function). A record can have an [index signature](rts.md#read-a-key-of-an-index-signature), as in `Record<string, string>`. A field with a scalar can be [optional or `null`](#values-that-can-be-null-or-undefined). TypeScript and `.rts` functions can [return one](rts.md#verify-a-record-result). JSDoc functions cannot.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Changing an object parameter | Partial     | A top-level function can [assign to fields](rts.md#change-a-record) that are scalars or objects, and `old(a.x)` in `@ensures` is the value at the call. Two parameters can be the same object unless `@requires a !== b`. Object literals, class instances, recursion and `--checked-exports` are rejected there. [Class methods](classes.md) change the fields of a class.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Unions of object types       | Partial     | [Parameters with a tag](rts.md#pass-a-tagged-union) such as `kind`, of functions. Results, elements of arrays and fields with such a type are rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Literal unions               | Partial     | [Parameters and results](#literal-types) of functions, fields of record parameters and elements of array parameters have one of the listed values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `string \| number`           | Partial     | [Parameters, results, locals and record fields](#unions-of-scalar-types) of functions, also with literals, `null` and `undefined`. Arrays, `Map`, `Set` and the methods of a class cannot use one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Generic functions            | Partial     | A function can pass on, return and compare values of a type parameter `T`, and read the scalar fields that its constraint declares. A call gives `T` a scalar or an [object with scalar fields](#objects-for-a-type-parameter). [The rules](#type-parameters) say what else it can do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `unknown` and `any`          | Partial     | [Parameters, results and locals](#values-of-any-type) of functions, the [elements of their arrays](#arrays-of-any-values), and keys of an [index signature](rts.md#read-a-key-of-an-index-signature). Test the value first, as in `typeof x === 'number'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Zod schemas                  | Partial     | [`Schema.parse(x)`, `Schema.safeParse(x)`, both with `Async` after `await`, and parameters and results of type `z.infer<typeof Schema>`](contracts.md#zod-schemas) give the rules of the schema to the proof. A schema can have numbers, strings, booleans, `bigint`s, literals, enums, unions of these, optional and nullable fields, defaults, nested objects and arrays. Other parts of a schema are rejected by name.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `as` casts                   | Partial     | On a value of type `unknown` or `any`, as in `x as number`. The checker must prove it. On a literal, `as const`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Enums                        | Unsupported | [On purpose](unsupported.md#enums). Write a union of the values, such as `0 \| 1`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### Values that can be `null` or `undefined`

A parameter, result or local of a function can be a scalar or a missing value. So can a record field, an array element and a `Map` value. `null` and `undefined` are different values, as in JavaScript, and `void` beside a scalar means `undefined`:

```ts
import type { int } from '@rattlescript/core';

/** @ensures result === null || result < 0 */
export function firstNegative(xs: readonly int[]): int | null {
  for (let i = 0; i < xs.length; i++) if (xs[i] < 0) return xs[i];
  return null;
}

/** @ensures result <= 0 */
export function negativeOrZero(xs: readonly int[]): int {
  return firstNegative(xs) ?? 0;
}
```

- Compare with `===`, `!==`, `==` or `!=`, or use `??`. After a comparison, an early return, a ternary, `&&` or `||`, use the value like any other scalar, in code and in contracts.
- `xs.find((x) => x > 0)` gives an element or `undefined`, and `m.get(k)` gives a value or `undefined`. If the elements or values can be `undefined` themselves, the result does not show whether there was a match. Ask `findIndex` or `m.has(k)`.
- `xs.includes(null)` and `xs.indexOf(undefined)` tell the two missing values apart.
- `x!` is an obligation. If `x` can be missing, the check reports `x can be null` or `x can be undefined`. JavaScript code has no `!`, but a contract in a comment of a `.js` file can use it. What a type predicate such as `x is number` claims is checked in the same way. One that claims more, such as `x is 0 | 1`, is an error, and so is a cast such as `/** @type {0 | 1} */ (x)`. Test the value with `x === 0 || x === 1` instead.
- A contract is about the value that is really there, also where TypeScript has narrowed the type. A comparison with `===` or `!==`, `??` or a condition takes a missing value as JavaScript does. Any other use, such as `x >= 1`, also claims that `x` is there. If a loop assigns `let x: int | undefined = 1`, write `@invariant x >= 1` or `@invariant x !== undefined` to use `x` in the loop and after it. If `x` can be missing before the loop or after an iteration, the check fails.
- A caller can omit an argument for an optional parameter. A default also replaces the argument `undefined`. For a function of a package, pass a value that is not `undefined`, because its declaration does not show whether the parameter has a default. A function whose result type includes `undefined` can end without a `return`.
- Give a local that starts as `null` a type, as in `let best: int | null = null`.
- A local [without an initial value](#locals-without-an-initial-value) is `undefined` at first.
- Arithmetic and templates need a value: `x + 1` with `x: number | null` reports `Compare it with null or undefined first`. A [condition](#values-as-conditions) takes a missing value as false.
- `s?.length`, `s?.trim().length` and other reads of a string that can be missing give `undefined` without one. `?.` also reads a [record that can be missing](rts.md#pass-a-record-that-can-be-missing). `f?.()` and `s.trim?.()` are unsupported, and so is `as` for these values.

This function reads an array and a record with missing values:

```ts
import type { int } from '@rattlescript/core';

type Options = { readonly limit?: int; readonly fallback: int | null };

/** @ensures result === null || result === options.fallback || options.limit === undefined || result <= options.limit */
export function firstWithin(xs: readonly (int | null)[], options: Options): int | null {
  for (const x of xs) if (x !== null && (options.limit === undefined || x <= options.limit)) return x;
  return options.fallback;
}
```

- Write the element type in the array type, as in `(int | null)[]`. An alias for `int | null` is rejected there. A local array that starts with `null` needs a type too.
- An array has no [holes](unsupported.md#arrays-with-holes). The proof assumes that callers pass none. [Runtime checks](jsdoc.md#check-calls-at-run-time) reject a hole.
- `xs.filter((x) => x !== null)` gives an array without `null`. TypeScript infers that from a test such as this one. For a test with more conditions, write the type, as in `xs.filter((x): x is int => x !== null && x > 0)`. The check proves the claim, and otherwise reports `An element can be null where this filter keeps it`. A filter that removes only one of `null` and `undefined` keeps the type of `xs`.
- An `int[]` can stand for a `readonly (int | null)[]`, as an argument, as a result and in a `const` with that type.
- In `xs.reduce((n: int, x) => ..., 0)` give the first parameter a type. TypeScript would give it the type of the elements.
- A field that is absent and one that holds `undefined` are the same in a proof, because both read as `undefined`. This does not depend on `exactOptionalPropertyTypes`, so handle both. An argument with another record type must declare the optional field. Otherwise the check reports `The type of the argument needs a field ... of a supported type`.
- A function of a package needs a value that is not `undefined` for an optional field too. To pass a record `o` by name, prove that the field is there, with a test such as `if (o.b === undefined) return 0n` or with `@requires o.b !== undefined`. Otherwise the check reports `o.b can be undefined`.

### Arrays and objects that can be missing

An array can be `null` or `undefined` as a parameter, a result or a `const`, and a `Map` or `Set` as a parameter. An object can also be missing as a parameter, a result, a `const`, a field and an element of an array:

```ts
interface Item {
  readonly id: bigint;
  readonly name?: string;
}

/** @ensures items != null || result === 0 */
export function present(items?: readonly (Item | null)[] | null): number {
  return items ? items.filter((item) => item !== null).length : 0;
}

/** @ensures result === null || result.id === id */
export function byId(items: readonly (Item | null)[], id: bigint): Item | null {
  return items.find((item) => item?.id === id) ?? null;
}

/** @ensures n > 0n ? result !== null && result.length === 1 : result === null */
export function single(n: bigint): bigint[] | null {
  return n > 0n ? [n] : null;
}

/** @ensures result === (ages?.get(name) ?? 0n) */
export function age(name: string, ages?: ReadonlyMap<string, bigint>): bigint {
  return ages?.get(name) ?? 0n;
}
```

- Every read is proved to happen only where there is an array or an object. `items!.length` without a test reports `items can be null or undefined`.
- `items?.length`, `items?.some(...)`, `items?.[0]?.id`, `items?.find(...)`, `items ?? []` and `items && items.length` work as in JavaScript. So do `const kept = items?.filter(...)` and `items?.map(...) ?? []`. For a `Map` or `Set`, `?.` works too, but `set ?? []` does not. An empty array is a true condition.
- `null` works as the default of a parameter, as in `items: readonly bigint[] | null = null`.
- A call can pass the value on to a parameter that can be missing, or to any other one after a test. A counterexample shows `items = null`.
- An array in a field cannot be missing, as in `{ items?: Item[] }`.
- Give a `const` for a new array or object a type, as in `const kept: readonly bigint[] | null = ok ? [1n] : null`. A `let` can hold such an object and start as `null` or without a value, as in `let best: Item | null = null` and `let best: Item | undefined`, but not such an array. A parameter cannot be assigned.
- An element that can be missing is read as `items[i]?.id`, or after a test of `const item = items[i]`. Two such elements cannot be compared with `===`, and `includes` and `indexOf` do not take one. Use `some` with a test of the fields.
- A result that is an object can be `null`, `undefined`, a parameter, an element of an array, a new object literal or a call that returns one, also in `found ?? { id: 0n }`. A contract can read its fields, but cannot say which object it is, as in `result === item`. If the type has no `null`, the result is an [element of an array](rts.md#read-an-array-of-records) or a new one, which a contract can compare with an element.
- Bind a call with such a result to a `const` before you read it or pass it on. Checked code cannot change the object or the array.

### Values of any type

A parameter, result or local of a function can have the type `unknown` or `any`. Its proof holds for every value that JavaScript code can pass, including `NaN`, symbols, functions and objects:

```ts
/** @ensures result === (typeof value === 'number') */
export function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

/** @ensures implies(value === null, !result) */
export function isDate(value: unknown): value is Date {
  return value instanceof Date;
}

/** @ensures result >= 0 */
export function toCount(value: any): number {
  if (isNumber(value) && value >= 0) return value;
  return typeof value === 'string' ? value.length : 0;
}
```

- `typeof x` is supported in a comparison with one of its results, as in `typeof x !== 'object'`. As in JavaScript, `typeof null` is `'object'`. `typeof Blob === 'undefined'` asks whether a global exists, and the proof covers both answers.
- A local can keep `typeof x`, as in `const type = typeof x`, for comparisons such as `type === 'object'`. It has the answer for the value that `x` had there, also if `x` changes later. Do not give the local a type, assign to it again, use it in any other way or declare it in an array callback. A comparison with the local does not narrow `x`, so write `typeof x === 'number' && x > 0` where you use the value.
- Compare with `===`, `!==`, `Object.is`, `== null` or `??`. `Number.isNaN`, `isInteger`, `isFinite` and `isSafeInteger` are `false` for a value that is not a number.
- `Array.isArray(x)` and `x instanceof Date` work for the classes that the platform declares. The proof knows only that the value is then an object or, for `instanceof`, a function, and that the same question gets the same answer. It does not know that a `Date` is not a `Map`. `instanceof` with a class of your own is unsupported.
- After a test, the value has the type that TypeScript gives it. The check proves this where the value is used, and reports `x can be something other than number` otherwise. So a caller can rely on a type predicate such as `isNumber` only through its contract, as above. `x as number` and `/** @type {number} */ (x)` are checked in the same way.
- `if (x)`, `!x`, `Boolean(x)`, `x && y` and `x || y` work without a test. An object, a function and a symbol are true.
- `Number(x)`, `+x`, `String(x)`, `` `${x}` `` and `x + 'a'` [convert](#convert-a-value-of-any-type) the value.
- `x.length` works if `x` is neither `null` nor `undefined`. The result is a value of any type again, because an object such as `{ length: -5 }` or `{ length: 'a' }` can have any value there. For a string it is the length, and for a number, a bigint, a boolean and a symbol it is `undefined`. After a test such as `Number.isSafeInteger(x.length)`, write `x.length as number` in a contract, or keep the length in a `const` and test that. `x?.length` is unsupported.
- Every other use needs a test first. Arithmetic, `==` with other values, properties and calls report `... is unsupported on a value of type unknown or any`. Passing the value as a `number` reports `Expected float64, got a value that can have another type`.
- TypeScript accepts a value of type `any` for every other type, such as the parameter `x: 0 | 1` of a package function. RattleScript does not, also where it knows that the value is a number, as with an `any` result of a callback. A cast to a type such as `0 | 1` or `'up' | 'down'` needs a value that TypeScript already knows to be one of them. Declare the value as `unknown` and test it, as in `if (x === 0 || x === 1)`.
- A wrong type predicate can make TypeScript conclude that a value is impossible and give it the type `never`. Such a value is accepted in calculations, conditions and the message of a `throw`, and where only a type such as `number`, `string` or `boolean` is wanted. Elsewhere it is an error. After a test of every case, end with a `throw`.
- Fields of an object with an unknown type, and objects other than a [`Date`](#dates) as a result, are unsupported. So are `unknown` and `any` in records, `Map`, `Set` and class members, in functions of packages, and with a default value. Use a scalar type there, such as `number | null`.
- The claim of a predicate about an object, such as `x is Date`, is not checked, and no proof uses it.

#### Arrays of any values

An array can have the type `unknown[]` or `any[]`, as a parameter, a result or a local of a function. Each element is then a value of any type:

```ts
/** @ensures result === xs.some((y) => y === x) */
export function has(xs: readonly unknown[], x: unknown): boolean {
  return xs.indexOf(x) !== -1;
}

/** @ensures result.every((x) => typeof x === 'number') */
export function numbers(xs: readonly unknown[]): unknown[] {
  return xs.filter((x) => typeof x === 'number');
}
```

- `xs[i]`, `length`, `for...of`, `includes`, `indexOf`, `slice`, spread, `push` on a local array and callbacks work as for other elements. As in JavaScript, `includes` finds `NaN` and `indexOf` does not.
- In a `.js` file, the types `{Array}`, `{any[]}` and `{Array<*>}` in a comment mean the same. Add `readonly`, as in `{readonly any[]}`, for a parameter that the function returns or gives another name.
- An array with elements of any other scalar type, or of a type parameter, can be passed where the parameter is `readonly unknown[]`, and can be the value of a `const` with this type. For a type parameter `T`, the proof then no longer knows that two different values of `T` are different.
- An array of any values can be passed to a function with a parameter `readonly T[]`. It cannot be passed as a `number[]`, although TypeScript accepts that for `any[]`. The check reports `Expected the name of a float64[] array`.
- A [function of a package](contracts.md#contracts-of-packages) can take a `readonly unknown[]`, but not return an array of any values.
- The proof knows nothing about the fields of an element, also after a cast. An element can be the array itself.
- An array of arrays such as `unknown[][]`, and such an array in an element of an array, a class or a function that [changes an object](rts.md#change-a-record), are unsupported. It can be [in a field of an object parameter](rts.md#read-an-array-in-a-field), and an argument then needs a field with elements of the same type.

#### Convert a value of any type

```ts
/** @ensures implies(typeof value === 'number', Object.is(result, value))
 * @ensures implies(value === null, result === 0) */
export function toNumber(value: unknown): number {
  return Number(value);
}
```

The proof knows the result for these values:

| Value                   | `Number(x)`, `+x` | `String(x)`, `` `${x}` ``, `x + ''` |
| ----------------------- | ----------------- | ----------------------------------- |
| A number                | The same number   | Its digits, if it is a safe integer |
| A string                | Any number        | The same string                     |
| A `bigint`              | Any number        | Its digits                          |
| `true`, `false`, `null` | 1, 0 and 0        | `'true'`, `'false'` and `'null'`    |
| `undefined`             | `NaN`             | `'undefined'`                       |
| An object or a function | Any number        | Any string                          |

- **An object runs its own code,** such as its `valueOf`. Two conversions of one object can give different results, and a conversion can throw, as it does for most symbols. So the function counts as one that can throw.
- **That code can change arrays, objects and variables of a module.** Where the function uses one of them, reads `x.length` or asks `x instanceof Date`, or a function that it calls does, the value must not be an object. Otherwise the check reports `x can be an object, whose own code runs in this conversion`. Test the value first, as in `typeof x !== 'object' && typeof x !== 'function'`, or write the test as a `@requires`. The same holds for an argument of a function that converts it, and for a value that is not a parameter.
- **In contracts and array callbacks,** the value must be one whose result the table gives.

The proof assumes that no code changes prototypes or `Symbol.hasInstance` of the platform classes, and it leaves out two rare values: `document.all`, whose `typeof` is `'undefined'`, and a revoked `Proxy`, for which `Array.isArray` and `instanceof` throw.

### Unions of scalar types

A parameter, result, local or record field can have one of several scalar types, as in `string | number`. Literals, `null` and `undefined` can be part of the union:

```ts
type Gap = 'auto' | number;
interface Props {
  readonly gap?: string | number;
  readonly size: number;
}

/** @ensures typeof props.gap === 'number' || Object.is(result, props.size) */
export function gapOf(props: Props): number {
  return typeof props.gap === 'number' ? props.gap : props.size;
}

/** @ensures gap !== 'auto' || result === 0 */
export function pixels(gap: Gap): number {
  return gap === 'auto' ? 0 : gap;
}

/** @ensures typeof value !== 'string' || result === value + 'px' */
export function css(value: string | bigint): string {
  return `${value}px`;
}
```

- The type is a precondition, like a [literal type](#literal-types): the body relies on it, and a caller proves that the argument has one of the listed types or values. A result, a declared local, each assignment to one and an argument for a record field are proved too.
- The value can be used like one [of any type](#values-of-any-type). `typeof`, `===`, `??`, conditions and text need no test. A test can also leave some of the types, as in ``if (typeof x === 'number') return 'n'; return `${x}`;`` with `x: string | number | null`. For arithmetic, `<`, properties and methods, test the type first. `x!` proves that `x` is neither `null` nor `undefined`.
- `c ? 'auto' : 1`, `s || n`, `x ?? 'none'` and `m.get(k) ?? 'none'` can have operands of different types. The result is such a union.
- If a loop assigns a local, write what is known of its type after the loop, as in `@invariant typeof v === 'number'`.
- `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- A default value works if the union has no `undefined`, as in `gap: string | number = 4`. The parameters of package functions cannot be `undefined` either.
- A `spec` function is defined for every value, so test each type that it uses, as in `typeof x === 'number' && x > 0`.
- [`Date`](#dates) can be part of the union in a parameter of a top-level function. Unsupported members are other objects, `symbol`, enums, template literal types, type parameters, [refinements](rts.md#give-a-scalar-type-an-invariant) and names such as `int` and `uint8`. The elements of arrays, the keys and values of a `Map` or `Set` and the fields of a record result cannot have such a union. A function can read a class field with one, but the methods of the class cannot. A field with one, or with only `null` or `undefined`, cannot be read in an array of records.
- With [`--checked-exports`](jsdoc.md#check-calls-at-run-time), an exported function tests the type of the value.

### Dates

A parameter of a top-level function can be a `Date`, alone or in a union with scalar types, `null` and `undefined`:

```ts
/** @ensures implies(date === other && typeof date !== 'string', !result) */
export function isBefore(date: Date | number | string, other: Date | number | string): boolean {
  return +new Date(date) < +new Date(other);
}

/** @ensures Number.isNaN(result) || (result >= 1 && result <= 4) */
export function quarter(date: Date): number {
  return Math.trunc(date.getMonth() / 3) + 1;
}

/** @ensures date !== null || result === 0 */
export function timeOf(date: Date | null): number {
  return date === null ? 0 : date.getTime();
}
```

- **Time value.** `date.getTime()`, `date.valueOf()`, `+date` and `<`, `<=`, `>`, `>=` between two dates read it, in code and in contracts. It is `NaN` or a whole number of at most 8.64e15 in size, and two reads of one `Date` agree. `===` compares the objects, as in JavaScript.
- **`Date.now()`** gives a whole number of at most 8.64e15 in size, which can be assigned to an `int`. Nothing else is assumed: the clock can be wrong or set back, so the result can be negative, and a later call can give a smaller number. Keep it in a local to use the same time twice. It is rejected in contracts.
- **`new Date(x)`** takes one number, string or `Date`. A number is cut to a whole number, and one that is out of range gives `NaN`. Use the time value at once, as in `+new Date(x)` or `new Date(x).getTime()`, or keep the `Date` in a [`const`](#change-a-date). A `new Date(x)` as an argument is unsupported.
- **Results.** A top-level function can return a `Date`: one from a parameter or a call, such as `date` or `toDate(date)`, a `new Date(x)`, or one that it [makes and changes](#change-a-date). Declare the result type. The caller can read the `Date`, and can change it only if the function has [`@fresh`](#return-a-new-date).
- **Subtypes.** A type parameter whose constraint is `Date` counts as `Date`, as in `<D extends Date>(date: D | number): D`. So does an interface that extends `Date` or an intersection with `Date`, such as `Date & {}`, if it adds no member, or only members with a symbol of your own as the key, and a constraint that is a union of such types. The proof knows only what holds for every `Date`. An interface with a field, such as `readonly zone: string`, is an object with that field and has no time value. A constraint that is a class or that has `null` follows the [rules for other type parameters](#type-parameters).
- **Strings.** The result of parsing a string is `NaN` or any time value. Two parses of the same string are unrelated, so no proof can use that they agree. Parse the string once and keep the number, or take a number or a `Date` as the parameter. `new Date(x)` for a string is unsupported in an array callback and in a `spec` function.
- **Getters** such as `getMonth()`, `getUTCDay()` and `getTimezoneOffset()` are supported in executable code. Each result is in [its range](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/README.md#dates), and is `NaN` exactly if the time value is. Two calls are unrelated, so keep the result in a local. The local getters do not follow from the time value: a subclass such as `TZDate` of date-fns uses a time zone of its own, so it can give another day than a `Date` with the same time.
- **Tests.** `date instanceof Date`, `typeof date === 'number'` and `date === null` tell the types apart.
- **Unsupported.** A checked function can change only a `Date` that it [makes itself](#change-a-date). Also unsupported are `new Date()`, `Date.now()`, `Date.parse`, `Date.UTC`, `new Date(year, month)`, methods that give text, and a `Date` in a record or an array, in a class method, for a type parameter without such a constraint, or for a function of a package. Pass the time as a number there.
- With [`--checked-exports`](jsdoc.md#check-calls-at-run-time), an exported function tests that the value is a `Date`.

A proof [assumes](verification.md#what-you-still-have-to-trust) that a subclass does not override `getTime` or `valueOf`.

#### Change a Date

A function can make a `Date` in a `const`, and call setters on it as statements:

```ts
/** @ensures Number.isNaN(result) || (result <= +date && +date - result < 86400000) */
export function startOfUTCDay(date: Date): number {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime();
}
```

- **Uses.** The `Date` must stay in the function. Call its methods, write `+d` or `new Date(d)`, and compare it with `<`, `<=`, `>` and `>=`. A second name for it, a use in a nested function, and the `Date` as an argument or in another value are rejected. Pass `d.getTime()` instead. The function can return the `Date`, but not change it in a `finally` block then. The result of a setter is unsupported.
- **UTC setters** and `setTime` are exact, and so are the UTC getters of such a `Date`, which contracts of loops and assertions can use too. An hour, a day or a month that is out of range moves the date, as in `setUTCMonth(12)` or `setUTCDate(0)`. An argument that is `NaN` or infinite, and a time beyond 8.64e15, give an invalid date. Only `setUTCFullYear` and `setTime` make an invalid date valid.
- **Local setters** depend on the time zone, and a proof covers every one. A change of the clock can skip or repeat an hour, and Samoa skipped the whole of 30 December 2011. So after `setHours(0, 0, 0, 0)`, `getHours()` can be 1, and the time can be later than before. A proof knows that the local time follows the setter, but not the offset from UTC before and after it, only that each is at most 26 hours and a whole number of seconds. That is enough to prove that a date stays valid, or to limit how far it moves. Use the UTC setters where an exact time matters.
- **Large arguments.** Only the range of the new time is known for a year or a month above one million in size, and for another argument above one billion.
- Proofs are fastest where the time comes from a `Date`, an `int`, or a `number` parameter that a precondition makes a safe integer, as in `@requires Number.isInteger(x) && Math.abs(x) <= 8640000000000000` or `@requires Number.isSafeInteger(x)`. Any other `number` can reach the solver limit.

#### Return a new Date

`@fresh` says that each call makes the object that it returns, and that nothing else holds it. The caller can then change it like a `Date` of its own:

```ts
/**
 * @fresh
 * @ensures Number.isNaN(+result) || (+result <= +date && +date - +result < 86400000)
 */
export function startOfUTCDay(date: Date): Date {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

/** @ensures true */
export function noonUTC(date: Date): Date {
  const noon = startOfUTCDay(date);
  noon.setUTCHours(12);
  return noon;
}
```

- **Proof.** Each `return` has to give `new Date(x)`, a `Date` that the function makes in a `const`, the call of a function with `@fresh`, `null` or `undefined`, also as an arm of a conditional.
- **[Trusted functions](contracts.md#trust-a-function-of-your-own).** The tag is assumed. It is false for a function that can return its argument or an object that it keeps, also if a function that a caller passes in does so. A false `@fresh` can make a false claim verify, like any other false contract of a trusted function: a caller that changes the result then also changes the argument, and the proof does not see it.
- **Caller.** A `const` for the result follows [the rules for `new Date(x)`](#change-a-date) if the function calls a setter on it. Otherwise it is like any other `Date`.
- **Subclasses.** The setters of a new `Date` of a subclass, and its getters in UTC, are assumed to work like those of `Date`, with any time zone for the local setters.
- The tag is supported only for a top-level function that returns a `Date`, also beside `null` or `undefined`.

### Type parameters

A top-level function can have type parameters. Its proof holds for every type that a caller can choose:

```ts
/** @ensures result === (value !== null && value !== undefined) */
export function isNotNil<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/**
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0])
 */
export function first<T>(xs: readonly T[]): T {
  return xs[0];
}

/**
 * @requires xs.length > 0 && xs[0] > 0
 * @ensures result > 0
 */
export function firstPositive(xs: readonly number[]): number {
  return first(xs);
}
```

- A value of type `T` can be anything, including `NaN`, `null` and `undefined`. So `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- Values of the same type parameter can be compared with `===`, `!==` and `Object.is`, with `null` and `undefined`, and with `??`. In arrays, `xs[i]`, `length`, `includes`, `indexOf`, `slice`, spread, `push` and callbacks work as for other elements. `xs.find(...)` returns `T | undefined`, and if `T` can be `undefined`, an `undefined` result does not show whether there was a match.
- Operators, conditions, templates, `typeof` and methods of a `T` are unsupported, because their result depends on the type. A constraint that is one scalar type, as in `T extends number` or `T extends 'a' | 'b'`, allows what that scalar allows. Other constraints say which of `null`, `undefined` and numbers are impossible, and which [fields](#fields-of-a-type-parameter) a function can read. This holds in class methods too, also for a type parameter with the name of a class.
- In a call, each `T` must be one scalar type, a nullable scalar type, a [union of scalar types](#unions-of-scalar-types), `unknown`, a type parameter of the caller or an [object with scalar fields](#objects-for-a-type-parameter). A contract says nothing about `uint8` or `int` through `T`: a result has such a type only when the postcondition proves it.
- `T` in a record, a local `Map` or `Set`, arrays such as `(T | null)[]`, comparisons of a `T` in class methods, a default value for a `T`, `keyof` and generic functions of packages are unsupported. `.rts` has one [generic callback](rts.md#verify-a-callback-once-for-all-valid-implementations) form.

#### Fields of a type parameter

A function can read a field that the constraint declares:

```ts
/** @ensures result === -1 || (0 <= result && result < items.length && items[result]!.key === key) */
export function indexByKey<T extends { readonly key: string }>(items: readonly T[], key: string): number {
  /** @invariant 0 <= i && i <= items.length */
  for (let i = 0; i < items.length; i++) if (items[i]!.key === key) return i;
  return -1;
}
```

- The field is a required property of type `number`, `int`, `float64`, `bigint`, `boolean`, `string` or the type parameter itself, in an object type or an interface. Read it by name, as in `x.key` or `items[i].key`, in code and in contracts. The value must not be `null` or `undefined` there.
- All that a proof knows of the field is its type, and that the same value has the same field. Two objects with equal fields are still two values, and a field of type `number` can be `NaN`. A literal type such as `'a' | 'b'` is not assumed: test the value before you rely on it.
- The proof assumes that the field is an own data property of the declared type that does not change during the call, as for a [record parameter](rts.md#pass-a-record). The field does not have to be `readonly`. A function with a type parameter cannot [change an object](rts.md#change-a-record) or call a function that does, and a function parameter with [`@pure`](#function-parameters) changes nothing.
- A caller passes a value of a type parameter of its own, or [an object](#objects-for-a-type-parameter). If the called function declares a field as `int`, the constraint of the caller must do so too. Declare a field with the same type in both, because a proof does not connect an `int` field with a `number` field of the same name.
- Unsupported are optional fields, fields with an object, an array, another type parameter or a type such as `uint8`, methods, accessors, members of a class, `x['key']`, patterns such as `const { key } = x`, a constraint that is a union, reading a field in a class method, a call that gives the type parameter a string, and `--checked-exports` for a function whose proof can use such a field. Declare the parameter with the [record type](rts.md#pass-a-record) itself for these.

#### Objects for a type parameter

A call can give a type parameter an object. The caller knows of the result what the contract says, and can read its other fields:

```ts
interface Item {
  readonly id: int;
  readonly name: string;
}

/** @ensures (result === a || result === b) && result.id <= a.id && result.id <= b.id */
export function least<T extends { readonly id: int }>(a: T, b: T): T {
  return a.id <= b.id ? a : b;
}

/** @ensures result === a.name || result === b.name */
export function nameOfLeast(a: Item, b: Item): string {
  return least(a, b).name;
}
```

- The object is a parameter with a [record type](rts.md#pass-a-record), or the result of such a call in a `const`. Each of its fields is required and has the type `number`, `int`, `float64`, `bigint`, `boolean` or `string`. For an array of `T`, pass a parameter that is an array of such objects, as in `indexByKey(items, key)` with `items: readonly Entry[]`.
- An object keeps its identity. `result === a` says that the result is the object `a`, so it has the fields of `a`. Two objects with equal fields are not known to be one object, and two parameters are not known to be two objects.
- Read a field of a result that is always one object directly, as in `least(a, b).name`, or give the result a name with `const`. The caller knows the type of the field, and its value where the contract says which object the result is.
- All objects for one type parameter have one type, or types with the same fields of the same types. A field that the constraint declares has the same type in the object: `int` in both or `number` in both.
- A function that gives a type parameter an object cannot [change an object](rts.md#change-a-record) or call a function that does.
- Unsupported are a new object, as in `identity({ x: 1 })`, an element such as `xs[0]`, an array that the function made, an object that can be `null` or `undefined`, an optional field, a field with an object, an array, a literal type or a type such as `uint8`, a union with a tag, a result that can be `null` or `undefined` with a name or a field read, a result that is an array, a result that the caller returns or compares with `===`, class methods and `--checked-exports`.

### Literal types

A type that lists strings, numbers, bigints or booleans, such as `'up' | 'down'`, `0 | 1` or `true`, is a precondition of a parameter. A caller proves it, and the body can rely on it:

```ts
type Dir = 'up' | 'down';

/** @ensures result === 1 || result === -1 */
export function step(d: Dir): number {
  if (d === 'up') return 1;
  if (d === 'down') return -1;
  return 0;
}
```

- This also applies to an alias, a JSDoc type, `keyof typeof table`, the constraint of a type parameter, a field of a record parameter and the elements of an array parameter. `null` and `undefined` can join the union.
- A result with such a type, a declared local and each assignment to one are proved too. A caller can rely on the result.
- `-0` has the type `0`, and `NaN` has no literal type.
- For a package function, a call proves the types of the parameters and assumes the type of the result.
- The proof knows nothing about the keys and values of a `Map` or `Set` with a literal type. Test a value before you pass it on, as in `v === 0 || v === 1`.
- Enums and template literal types such as `` `#${string}` `` are not included, and neither are the parameters of `spec` functions, which are defined for every value of `string` or `number`.
- With [`--checked-exports`](jsdoc.md#check-calls-at-run-time), an exported function tests the values.

## Arrays and collections

| Feature                                                                            | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading `xs[i]`                                                                    | Supported   | The index must be provably valid, or the check reports `Array index out of bounds`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `map`, `filter`, `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex` | Supported   | With [inline arrow callbacks](rts.md#check-array-callbacks), or the name of a [function inside the function](#functions-inside-functions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `includes`, `indexOf`, `slice`, `join`, array spread                               | Supported   | Without a start position for a search. See [the rules](rts.md#search-copy-and-join-arrays).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `reduce`                                                                           | Partial     | Needs an initial value, and usually an [`invariant`](rts.md#fold-an-array-with-reduce).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Building a local array with `push`                                                 | Partial     | Usually needs [loop invariants](rts.md#build-an-array-with-push).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Arrays of objects                                                                  | Partial     | In functions, with [reads of fields, searches, `filter`, `slice`, `map` and `toSorted` by a number field](rts.md#read-an-array-of-records). A new array, a local array with `push`, an object literal, a `let` or a result can hold elements and new objects, and `===` compares two elements by identity. The elements can have a tagged union as their type. The array can be [in a field of an object parameter](rts.md#read-an-array-in-a-field). [Class methods](classes.md#read-an-array-of-objects-in-a-method) read them in parameters and in fields of `this`. Reads of an array inside an element, spread of an object, and changes to an element or, in a method, to such an array are rejected. Tracked in [#598](https://github.com/bhouston/rattlescript/issues/598). |
| Arrays with a fixed length                                                         | Partial     | [Parameters and results](#arrays-with-a-fixed-length) of functions, such as `readonly [number, number]`, with scalar elements.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Changing an array parameter                                                        | Unsupported | `Array parameter xs is changed here`. Read `number[]` freely, but build a new array to return.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sort`, `concat` and others                                                        | Unsupported | Use spread instead of `concat`. `toSorted` and `at` work on [arrays of objects](rts.md#read-an-array-of-records) only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Lookup tables in constants                                                         | Partial     | [`Set`, `Map`, objects and arrays of literals](#lookup-tables) in a top-level `const`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Map` and `Set`                                                                    | Partial     | `has`, `size`, `get(k) ?? fallback` and [updates to a local](rts.md#use-map-and-set) or to a [field of a class](classes.md#keep-a-map-or-a-set-in-a-field). `for...of` and spreads over a [local](rts.md#visit-a-local-map-or-set), in an unknown order, and over a [`Set`](rts.md#read-a-set-parameter) or [`Map` parameter](rts.md#read-a-map-parameter). `forEach` is rejected.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Typed arrays                                                                       | Partial     | Some [specific buffer patterns](api.md#strided-writes-in-isolated-javascript). A plain `Uint8Array` parameter is rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Arrays with a fixed length

A parameter or a result can be an array whose type lists each element, also beside `null` and `undefined`:

```ts
type Range = readonly [min: number, max: number];

/** @ensures result === (range[0] > range[1]) */
export function isFlipped(range: Range): boolean {
  const [min, max] = range;
  return min > max;
}

/** @ensures Object.is(result[0], range[1]) && Object.is(result[1], range[0]) */
export function flip(range: Range): Range {
  return [range[1], range[0]];
}
```

- Each element has its own type: a number, a bigint, a boolean, a string, a [literal union](#literal-types) or a [union of them](#unions-of-scalar-types), also with `null` and `undefined`.
- Supported are a read by a literal index, `const [min, max] = range`, `range.length`, `range?.length`, `const other = range`, a call that takes the same type, and `return` of a parameter, of a call or of a new array such as `[a, b]`.
- `const pair: [number, number] = [a, b]` is an [array of numbers](rts.md#check-array-callbacks). It can be passed and returned as an array with a fixed length if the function does not change it.
- Unsupported are other uses of such a parameter or result, such as `range[i]`, `[...range]`, `const [min, max] = range ?? [0, 1]`, `range.map(f)`, `for...of`, `===`, and a call that takes a `readonly number[]`. Read the elements by their index.
- Unsupported are types with optional elements or a rest element, elements that are objects, arrays or dates, such an array in a field of an object or as an element of another array, a pattern as a parameter, class methods, results of functions checked with `--isolated`, functions with `@trusted` or of a package, and [runtime checks](jsdoc.md#check-calls-at-run-time).

### Lookup tables

A function can read a table that a top-level `const` lists in full. The contents count in the proof:

```ts
const NEWLINES = new Set([10, 13]);
const SIZES: Readonly<Record<string, number>> = { small: 1, large: 2 };
const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
]);

/** @ensures result === (code === 10 || code === 13) */
export function isNewline(code: number): boolean {
  return NEWLINES.has(code);
}

/** @ensures 0 <= result && result <= 2 */
export function size(name: string): number {
  return Object.hasOwn(SIZES, name) ? SIZES[name] : 0;
}

/** @ensures char === '&' || char === '<' || result === char */
export function escapeChar(char: string): string {
  return ESCAPES.get(char) ?? char;
}
```

| Table                             | Reads                                                 |
| --------------------------------- | ----------------------------------------------------- |
| `new Set([10, 13])`               | `T.has(x)`                                            |
| `new Map([['a', 1], ['b', 2]])`   | `T.has(k)` and `T.get(k)`                             |
| `{ small: 1, large: 2 }`          | `T.small`, `T[k]`, `k in T` and `Object.hasOwn(T, k)` |
| `[2, 3, 5]`, also with `as const` | `T.includes(x)`, `T[i]` and `T.length`                |

- **Entries.** Keys and values are literals or other [constant expressions](#imports-and-exports), and there are at most 128 entries. Every read becomes a comparison with each entry, so a large table takes the solver longer. A spread, a computed name, a getter, a method, `__proto__` and a table built from another array, as in `new Set(OTHER)`, are rejected. So are `null`, `undefined` and a unary `+` as entries. All keys of a table need one type, and so do all values. Only an object whose fields are read by name, as in `T.small`, can mix them.
- **Changes.** Code in the file can read the table. Code that can change it or pass it on, such as `T.add(3)`, `T.a = 5`, `const alias = T` or `use(T)`, makes the contents unknown, and the error names that line. So does an `export`. `Object.freeze({ small: 1 })` and `Object.freeze([2, 3])` allow all of this. They do not protect a `Set` or a `Map`, so do not export those. Writing to a value, as in `T[k][m] = v`, is always rejected, because `T['__proto__']` is the prototype of every object.
- **Missing keys.** TypeScript says that `SIZES[name]` is a `number`, but it is `undefined` for a missing key. The proof uses the real value: compare it, write `SIZES[k] ?? 0`, or prove that the key is there. A parameter `k: 'small' | 'large'` or `k: keyof typeof T` [has one of the listed values](#literal-types), so the key is there. For a parameter of type `string`, write `@requires Object.hasOwn(SIZES, k)`.
- **Names such as `toString`.** Every object inherits members from `Object.prototype`, so `SIZES[name] ?? 0` gives a function for `'toString'`. For an unknown string, ask `Object.hasOwn(SIZES, name)` first, require it with `@requires`, or use a `Map`. A number as a key needs none of this. `name in SIZES` is true for inherited names too.
- **Equality.** `has`, `get` and `includes` find `NaN` and treat `0` and `-0` as equal. If a key occurs twice, the last one counts.
- **JavaScript.** An object that is read with a string needs a type, such as `/** @type {Record<string, number>} */`.
- **`--isolated`.** Tables work in functions and class methods if every entry is a literal. A function cannot read a table with `$` or an escape such as `\n` in its text. Methods of a class in a TypeScript file cannot read a table.
- **Packages.** Another package cannot use a contract that reads a table.

## Statements and functions

| Feature                             | Status      | Notes                                                                                                                                                                                                                                                    |
| ----------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `if`, `else`, ternary, early return | Supported   | A condition can be [any scalar](#values-as-conditions).                                                                                                                                                                                                  |
| `for`, `for...of`, `while`          | Partial     | Simple loops work as written. Others need an [invariant](jsdoc.md#loop-invariants-and-assertions) from you.                                                                                                                                              |
| `++` and `--` as statements         | Supported   | They check like `i = i + 1` and `i = i - 1`.                                                                                                                                                                                                             |
| `++` and `--` as values             | Partial     | [At the start of a `while` condition](rts.md#update-the-counter-in-the-condition), as in `while (++i < n)` or `while (n--)`, and [in an index](rts.md#update-a-counter-in-an-index), as in `result[count++] = x`.                                        |
| `break`, `continue`                 | Supported   | [Labels](unsupported.md#labels-and-the-comma-operator) are rejected.                                                                                                                                                                                     |
| `for...in`                          | Unsupported | [On purpose](unsupported.md#for-in). Use `for...of` over [`Object.keys(o)`](rts.md#visit-the-keys-of-an-object) or a readonly array, or a counted loop.                                                                                                  |
| `switch`                            | Supported   | [Cases need constants](#switch). Class methods accept only [some forms](classes.md#check-class-methods-in-isolation).                                                                                                                                    |
| Recursion                           | Supported   | Needs `@decreases` with a value that shrinks on every call.                                                                                                                                                                                              |
| Calls between checked functions     | Supported   | The caller knows only what the callee's contract promises. A call can be a [statement of its own](#calls-as-statements).                                                                                                                                 |
| `throw`                             | Supported   | `throw new RangeError(message)`, with any [standard error class](#functions-that-throw).                                                                                                                                                                 |
| `try`, `catch`, `finally`           | Supported   | The [caught value is unknown](#try-catch-and-finally). It can only be thrown again.                                                                                                                                                                      |
| `async` and `await`                 | Partial     | [Async functions](#async-functions) that hold numbers, bigints, booleans and strings, take promises of them, and read objects and arrays.                                                                                                                |
| Generators                          | Unsupported | Checked functions return one value.                                                                                                                                                                                                                      |
| Repeated and shadowed names         | Supported   | Names follow [TypeScript's scoping rules](tsconfig.md). Methods and isolated functions can shadow only scalar names.                                                                                                                                     |
| Arrow functions                     | Partial     | Top-level `const f = (a) => ...`, one per `const`, with types on the parameters and the result, or [on `f`](#arrow-functions-with-a-type-on-the-constant). It can be [`async`](#async-functions). Also [inside a function](#functions-inside-functions). |
| Destructured parameters             | Partial     | [Object patterns](rts.md#destructure-a-parameter) with renames, nesting and constant defaults, in top-level functions.                                                                                                                                   |
| Overload signatures                 | Partial     | The [implementation](#overloads) is checked, and its contract applies to every call.                                                                                                                                                                     |
| Rest parameters                     | Partial     | [Arrays of scalars](#rest-parameters) in top-level functions, as in `...xs: number[]`.                                                                                                                                                                   |
| Function parameters                 | Partial     | Functions without effects that the contract names with [`@pure`](#function-parameters), in top-level functions. A call can [pass one](#pass-a-function).                                                                                                 |
| Closures and nested functions       | Partial     | [With an expression or statements as the body](#functions-inside-functions), which can read the variables around it. No write to one of them, and not as a result or a stored value.                                                                     |
| `var`                               | Partial     | Where it behaves [like `let`, or like a constant](#variables-declared-with-var) at the top level. Not in `.rts` files.                                                                                                                                   |
| Module-level `let`                  | Unsupported | A function cannot use one. Module-level constants work in the default mode.                                                                                                                                                                              |
| `Math`                              | Partial     | `min`, `max`, `abs`, `sign`, `floor`, `ceil`, `trunc` and `round`. Also others, such as `sqrt`, `sin`, `pow` and `random`.                                                                                                                               |
| A constant for a `Math` function    | Partial     | `const nativeMax = Math.max` can be called as `nativeMax(a, b)`, except in contracts and `--isolated` functions. Also for `Number`.                                                                                                                      |
| Functions of a package              | Partial     | Those with [contracts in their type declarations](contracts.md#contracts-of-packages).                                                                                                                                                                   |
| `parseFloat`, `parseInt`            | Partial     | [Of a string](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/README.md#numbers-from-text), in executable code. The result can be any number. Also `Number(s)`.                                                            |
| Other library calls                 | Unsupported | [`Date.now`](#dates), `JSON.parse`, `console.log` and so on.                                                                                                                                                                                             |
| `**`                                | Partial     | On [integer constants](#powers-of-constants), as in `10 ** 8`.                                                                                                                                                                                           |
| `%` on fractions                    | Partial     | Only [`x % 1`](numbers.md#integer-division), as in `x % 1 === 0`. `%` works on `int` and `bigint`.                                                                                                                                                       |
| Bitwise operators                   | Partial     | [On numbers](numbers.md#32-bit-operators). On `bigint`, only [`<<` and `>>` by a literal](numbers.md#bigint-shifts-and-conversions).                                                                                                                     |

### Overloads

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
- For a [type parameter](#type-parameters), a literal as the argument gives the result a literal type. Write `f<number>(5)`.
- The same rules apply to `@overload` in JSDoc comments. `.rts` files cannot declare overloads.

### Arrow functions with a type on the constant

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
- In JavaScript, `/** @type {F} */` before the constant does the same, except for a type with `@template` and for one from `@callback`. A contract on the type itself is an error, also in another file. `satisfies`, `let` and `.rts` files are not supported here.

### Powers of constants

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

### Values as conditions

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

- `a && b` and `a || b` give one of the operands, as in JavaScript. With operands of different types, such as a string and a number, the value is a [union](#unions-of-scalar-types) of both.
- The right operand and its checks count only where it runs. `n && 10n / n` never divides by zero.
- TypeScript gives `n && 1` with `n: number` the type `0 | 1`, although it is `NaN` for `NaN`. RattleScript accepts it in calculations and where only a `number` is wanted, as in `const y: number = n && 1`, and as an argument or a result of type [`0 | 1`](#literal-types), where the proof has to exclude `NaN`. It is an error where nothing proves the type `0 | 1`, as in a field of an object that you pass or in an assignment. The same goes for a left operand of a [type parameter](#type-parameters) or of a type such as `Uppercase<string>`, which TypeScript never takes for a false value. With `n: int` there is no `NaN`, so `n && 1` is `0` or `1`.
- A contract clause is a boolean. Write `@requires !!s`, not `@requires s`.
- The name of an array, `Map` or `Set` is true as a condition and equals neither `null` nor `undefined`, because its type says that it is there. So guards for callers without types are accepted, such as `xs == null ? 0 : xs.length` and `if (xs && xs.length)`. `xs && xs.length` has the value `xs.length`, also in a local without a declared type, but `xs || other` is rejected.
- A [record parameter that can be missing](rts.md#pass-a-record-that-can-be-missing) works as a condition if no string, number or `false` fits its type. Other records, objects, values of a [type parameter](#type-parameters) and values of type `unknown` or `any` are rejected as conditions. So is a class field that can be `null` or `undefined`: compare it with `!== null` instead.

### Locals without an initial value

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
- Without a declared type, the values that the function assigns to the local decide its type. They must fit together, such as numbers and `null`. For others, declare the type, as in `let y: number | string`.
- The value must be a scalar, such as a number, a string or a boolean. An array, an object or a `Date` needs a `const` with its value.
- In a method, and in a function that reads the fields of an instance, the first assignment must be in the same block as the declaration, before any other use.
- A `var` without a value cannot be in a loop, because it keeps the value of the previous round. Use `let` there, which starts as `undefined` in each round.

### Variables declared with `var`

A `var` belongs to its whole function, and it is `undefined` until its declaration runs. RattleScript accepts one for which that makes no difference:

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
- **A top-level `var` needs its value before any function runs.** The code above it cannot use the `var` or a function declaration of the file, and no file that this one imports can import it back. RattleScript does not read the code of packages, so the file and the files it imports can import only `@rattlescript/core`, `node:` modules and relative paths to source files. They cannot contain JSX or use the name `require`. A `const` has neither limit, because reading it too early throws.
- Methods follow the same rules, but cannot use a top-level `var` of a file that imports anything except `@rattlescript/core` and `node:` modules. Functions checked with `--isolated` cannot use a top-level `var`.

Every other `var` is an error that says which rule it breaks. Use `let` or `const` there.

### `switch`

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
- A `switch` without `default` needs no `return` after it if its cases cover every possible value. That is proved from the [listed values of the parameter](#literal-types) and other known facts, not from the TypeScript type. For example, the values of a `Map<string, 0 | 1>` need a `default`.
- A `break` leaves the `switch`, and a `continue` goes on with the loop around it.
- A variable declared in one clause cannot be used in another. Declare it before the `switch`.

### A check that every case is handled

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
- Nothing can call a function with a parameter of type `never`, so it is counted as [not checked](#code-that-is-not-checked) and cannot have a contract.
- The call is rejected in a contract and on the right side of `&&`, `||` and `??`.
- The function needs a parameter of type `never`. A function such as `fail(message: string): never` is rejected.

### Functions that throw

A `throw` ends the function, so the code after a guard can rely on it. Postconditions describe the result, and hold whenever the function returns.

```ts
import { ensures, type int } from '@rattlescript/core';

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

- **The report names the functions that may throw,** because their contracts do not say for which inputs they return. With `--json` and in the API, `mayThrow` lists them. A function is on the list if it contains a `throw`, takes a [promise](#async-functions), or calls a function on the list or a [function of a package](contracts.md#a-package-function-may-throw), even if no input reaches the `throw`. If callers must never see the error, state the condition with `@requires` as well.
- **A call that throws ends the caller too.** After the call, the caller knows the postconditions of the callee. The postconditions of the caller also hold only when it returns.
- **Some permitted input must return.** If the solver proves that every input throws, the check fails with `Every permitted input throws, so the postconditions say nothing`. A function in which every path ends in a `throw` is rejected.
- **What can be thrown.** Only `new` with `Error`, `EvalError`, `RangeError`, `ReferenceError`, `SyntaxError`, `TypeError` or `URIError`, and at most a message. The message can be a string, or a template or sum with numbers, booleans, `null` and `undefined`. Its own checks apply, such as array bounds. Options such as `{ cause }`, other values and other classes are rejected.
- **What cannot throw.** Contracts, loop conditions, assertions, lemmas, specifications and array callbacks cannot throw or call a function that may.

### `try`, `catch` and `finally`

```ts
import { ensures, type int } from '@rattlescript/core';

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

- **What reaches the `catch`.** A `throw`, and each call. A call can fail in ways that its contract does not show, because it can use up the stack. This includes built-in functions such as `Math.abs`, getters, properties that a declaration file declares, such as the `size` of a `Set` or the `length` of a typed array, each step of a `for...of` loop and imported helpers such as `assert(...)`, but not clauses in comments or in `.rts` files. The same holds for work that can exceed a size limit of the engine, such as joining strings or arrays, `push`, and sums of `bigint`. Arithmetic on numbers, comparisons, other reads and assignments cannot throw, so the `catch` cannot see a state between two of them.
- **What must not happen, also in a `try`.** A `bigint` division by zero, `BigInt(x)` of a fraction or NaN, a read through `null` and an index out of bounds are errors, even if a `catch` would hide them. Test for them with an `if`.
- **The caught value is unknown.** `throw e` in the `catch` throws it again. Every other use is rejected.
- **`finally` runs on every way out.** A `return`, `throw`, `break` or `continue` in it replaces the one that was on its way.
- **A function that catches every throw does not throw.** The report does not say `May throw` for it.
- **Outside every `try`,** a program that runs out of stack or memory is [outside the model](verification.md).

One form is rejected. A function that returns an array cannot write to an array in a `finally` block.

### Async functions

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

In a JavaScript file, declare the types with `@param {Promise<bigint>} p` and `@returns {Promise<bigint>}`. A top-level `const balance = async (p: Promise<bigint>): Promise<bigint> => ...` is checked in the same way, also with [a type on the constant](#arrow-functions-with-a-type-on-the-constant).

- **`await p` gives any value of the type of the promise.** Here `raw` is any bigint. Each `await` of a promise gives a value of its own, also two of the same parameter, because an object of a subclass of `Promise` can answer differently each time. Await once and keep the value in a `const`.
- **A rejected promise throws at the `await`.** A `try` around it reaches its `catch` and `finally`, and the function is listed as one that [may throw](#functions-that-throw).
- **`await f(x)` is a call.** The caller must meet the `@requires` of the async function `f` and learns its `@ensures` about the value. If `f` can throw, so can the `await`. `f` can also be a function with `@trusted` or of a package that [gives a promise](contracts.md#a-function-that-gives-a-promise).
- **`return p` and `return f(x)` behave like `return await`.** The caller gets the value of the promise. In a `try` statement they are rejected, because JavaScript leaves the block before the promise settles and no `catch` sees a rejection. Write `return await p` there.
- **`await x` of a number, a bigint, a boolean, a string, `null` or `undefined` gives `x`.**
- **A new array can be the result.** `Promise<bigint[]>` is a result type if the function makes the array itself, and `const ys = await f(n)` gives the caller an array that nothing else can change. An object, a `Map`, a `Set`, a `Date` or a `readonly` array as the result is rejected.
- **A promise is a parameter, and a call is awaited where it is written.** `const p = f(x)`, a call without `await`, `p.then(...)`, `Promise.race`, `Promise.any`, `Promise.allSettled`, `new Promise`, thenables, a promise that can be `null`, and a call of a function that takes a promise are rejected. So is `await` in a loop condition.
- **[`Promise.all`](#promiseall) waits for several calls.**
- **Loops need a measure as in any function.** RattleScript does not prove that a promise ever settles, so a function that waits forever is outside the model.

#### Promise.all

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

#### What other code can change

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

- **Parameters.** A parameter can be a number, a bigint, a boolean or a string, a promise of one, an object with fields, an array, a `Map`, a `Set` or a value of type `unknown`. All of them except a promise can be `null` or `undefined`, and after an `await` the check still knows whether there is a value. Instances of a class, a `Date`, typed arrays, functions, type parameters and values of type `any` are rejected.
- **Values of type `unknown`.** After an `await`, the check still knows a scalar and what `typeof x` gives, but nothing that can change in an object, such as the `length` of an array or the time of a `Date`. Parse the value with a [Zod schema](contracts.md#zod-schemas) to use its fields, as in `async (x: unknown) => S.parse(x).q`.
- **Only reads.** An async function cannot change an object, an array, a `Map` or a `Set` that it got ([#1017](https://github.com/bhouston/rattlescript/issues/1017)).
- **Read what you need into constants.** A check such as `if (o.x === null) return 0n;` or `if (s.kind === 'circle')` says nothing about `o.x` or `s.kind` after an `await`. Read the field into a `const` first, or repeat the check.
- **Arrays that the function makes stay as they are.** So do a `Map` and a `Set`. Their elements must be numbers, bigints, booleans or strings. To loop over an array of the caller with an `await` in the body, copy it first, as in `const ys = [...xs]`. The result of a parse with a Zod schema stays as it is too, with the objects and arrays in it. A `@trusted` function or a function of a package that gets one of these is trusted not to change it, neither during the call nor later. This also holds if it gets only a part of the value, or gets it through another checked function. The check relies on that in `const ys = [1n]; keep(ys); await null; return ys.length;`.
- **No second name for an object.** A local such as `const item = items[i]` or `const { x } = o` is rejected if an `await` or a `return Promise.all(...)` follows in its scope. Write `const x = items[i].x`.
- **`await` is a statement of its own.** In a function that gets an object, write `await f(x);`, `const v = await f(x);`, `v = await f(x);` or `return await f(x);`. In another place of an expression, it is rejected.
- **Numeric types.** After an `await`, a field or element of a type such as `int` or `uint8` cannot be read, because TypeScript lets other code store any number there. Read it into a `const` before the first `await`.
- **`@ensures` needs `old`.** More code can run before the caller goes on. So a postcondition reads an object in `old(...)`, as in `old(o.balance)`, which gives the values at the call.

A module variable declared with `let` is rejected in every checked function.

These are not checked: async functions inside a function, async methods, async generators, `for await`, `await` at the top level of a module, async functions in `.rts` files, and overloads of an async function. [`--checked-exports`](jsdoc.md#check-calls-at-run-time) reports an exported async function as an error, and `--gen-tests` writes no test for one.

### Calls as statements

A call can be a statement, with or without a result. The caller must meet the `@requires` of the callee and learns its `@ensures`. A guard without a result can state what it establishes:

```ts
import { ensures, type int } from '@rattlescript/core';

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

### Rest parameters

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
- **A call** evaluates the arguments from left to right, and can pass none. Parameters before the rest parameter can have defaults.
- **In a `.js` file**, declare the type as an array: `@param {number[]} xs`.
- **Unsupported:** a spread argument in the call, as in `first(...ys)`, elements that are objects, arrays or values of a type parameter, a change of the array, as in `xs.push(1)`, and one in a method, in a function inside a function, in a function of a package, in a function that [changes an object](rts.md#change-a-record) or in the type of a [function parameter](#function-parameters). A function with a rest parameter cannot be [passed](#pass-a-function) to another one.

### Parameter defaults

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

- **It reads** parameters that are numbers, bigints, booleans or strings, also ones that can be `null` or `undefined`, and the `length` of an array parameter. It combines them with literals, top-level constants, operators and the `Math` functions that a [constant](verification.md#what-is-checked) can use.
- **A call that leaves the argument out**, or passes `undefined`, evaluates the default with its own arguments. Each argument that the default reads is a name or a literal there. Store any other expression in a `const` before the call. A parameter that the call also leaves out gives its own default.
- **The checks of the default** hold for every value of the parameters before it, also in a call that passes the argument. Examples are that `a + 1` stays a safe integer for `b: int = a + 1`, and that it fits the type for `b: uint8 = a + 1`. A caller that leaves the argument out gives no value that a requirement could restrict. So a `@requires` clause helps to prove these checks only if it comes before each clause that names the parameter or a later one. Write `@requires a < 100` and `@requires b > a` as two clauses in this order.
- **Unsupported:** a call, as in `b = g(a)`, an element or a field, as in `xs[0]`, the `length` of a string, strings joined with `+`, and a parameter that is an object, a `Date`, a function or a value of a type parameter.

### Function parameters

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

**`@pure test` is a requirement on every caller.** RattleScript checks it where a [checked function passes the function](#pass-a-function), and for no other caller. It says that `test` changes nothing, always returns, and gives the same result for the same arguments. The same number means the same for `Object.is`, and an array argument is the same while its contents are. A caller that passes `() => Math.random() < 0.5` or a function that counts its calls breaks the contract, and then nothing holds that was proved. Without `@pure`, a function with such a parameter is an error.

Nothing else is known of the function, so a proof holds for each one that callers may pass. Contracts can call it too, also in `forall`, `exists` and array callbacks.

- **Arguments and results** can be `number`, `int`, `bigint`, `boolean`, `string` or a type parameter. An argument can also be an array, if the call passes a parameter of the checked function by its name. A result can also be `void`, for a call as a statement.
- **Literal types** such as `0 | 1` are not assumed for a result. Test the value before you rely on it.
- **A requirement on the function** is a `@requires` that calls it, as in `@requires g(x) > x` or `@requires forall(0, n, (i) => g(i) >= 0)`. A caller has to prove it for the function that it passes.
- **Unsupported:** optional and rest parameters, a parameter that can be `undefined`, values that can be `null`, overloads, a type alias with type parameters, `test.call(...)`, passing a parameter with `@pure` on to an array method, methods of classes, and `.rts` files.
- **Passing it on.** A function parameter that can be `undefined` needs no `@pure` if the function does not use it, or only passes it on to a [trusted function](contracts.md#trust-a-function-of-your-own) or to another such parameter. The same holds for a field of a parameter, as in `toDate(date, options?.in)`.

### Pass a function

A checked function can call a function that takes a function. The proof of the callee holds for every function that changes nothing, always returns and gives the same result for the same arguments, so the caller has to pass one that RattleScript can see to be such a function:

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
- **The name of a function** with such a body: a [function inside the function](#functions-inside-functions), or a checked function of the module that reads only its parameters.
- **A function parameter of the caller** that its own contract names with `@pure`, of the same type.

The expression must have a value for every argument that the type allows, not only for the ones that the callee passes. So `(n) => 10n / n` is rejected with `Division by zero`, also if the caller requires that `x` is not zero, and a result that has to be an `int` must be a safe integer for every argument. In the same way `(n) => n + xs[0]` is rejected with `Array index out of bounds` unless the caller knows that `xs` has an element.

Anything else is rejected: a call, also of `Math` and of a checked function, a read of a field, of a `Map` or a `Set`, a method of an array, an assignment, a function with statements, a function with `@trusted` or of a package, and an expression that chooses between two functions. A function type with an array argument or without a result cannot be passed, and neither can a promise.

### Functions inside functions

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
- **Array methods** take the name of a `const` with an arrow function where they take an [inline arrow callback](rts.md#check-array-callbacks), as in `xs.filter(isBig)`.
- **A call needs every argument.** Parameters are simple names without defaults, and take numbers, bigints, booleans and strings.
- **A body that is one expression** (or one `return` of one) reads an array, a `Map` or a `Set` of the function around it by its name. It cannot assign.
- **A body with statements** reads only the numbers, bigints, booleans and strings of the function around it. It can assign to its own parameters and locals, but not to a variable of the function around it: return the new value and assign it at the call. Declare the types of its parameters, as for a checked function: a parameter of type `number` holds any number, and `int` keeps it whole. It returns a number, a bigint, a boolean, a string or nothing. Its calls stand in code that runs, not in a contract, an assertion, the test of a loop or a callback. A comment with `@assert`, `@lemma name(a)`, or `@invariant` and `@decreases` before a loop [means in it what it means in a checked function](jsdoc.md#loop-invariants-and-assertions). It is checked at each call of the function, with the arguments of that call. In a function that nothing calls it is an error, because nothing would check it.
- **Unsupported:** a function that calls itself or that calls another which calls it, a write to a variable of the function around it, `async` functions and generators, type parameters, a contract on the function, a type on the name of the `const`, `this` and `arguments` in a function declaration or expression, two function declarations of one name in a function, a function with statements in a method, a call in a body of one expression that writes the fields of an object argument in another order than its type, and [isolated checks](classes.md#check-class-methods-in-isolation).
- **Only calls and those arguments use the name.** A function cannot be returned, stored in a `let`, an array or a field, or get a second name.

## Classes

| Feature                                    | Status      | Notes                                                                                                                                                             |
| ------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods that read and write numeric fields | Supported   | Use `old(this.count)` for the value on entry. See [classes](classes.md).                                                                                          |
| Getters                                    | Partial     | One `return` over fields, with no calls. See [the rules](classes.md#getters-setters-and-replaced-methods), also for an [override](classes.md#override-a-method).  |
| Class invariants                           | Partial     | `@invariant` holds between method calls. Constructors must [establish it](classes.md#check-a-class-in-an-ordinary-module).                                        |
| `extends`                                  | Partial     | A [subclass](classes.md#subclasses) of a class of the project. An [override](classes.md#override-a-method) has to keep the contract of the base method or getter. |
| Private `#fields` and `#methods`           | Supported   | [Like other members](classes.md#private-fields-and-methods). `#x in obj` is rejected.                                                                             |
| Static methods and static private fields   | Unsupported | A method cannot call a static method or read a static field.                                                                                                      |
| `throw` and `try` in a method              | Supported   | [Invariants hold where a method throws](classes.md#throw-in-a-method), as they do where it returns.                                                               |

## Common rejections and what to do

### `Unsupported statement` or `Unsupported expression`

Compute in a checked function, and leave the rest to the code that calls it.

```js
/**
 * @param {bigint} cents
 * @param {bigint} people
 * @returns {bigint}
 * @requires cents >= 0n && people > 0n
 * @ensures result * people <= cents
 * @ensures cents < (result + 1n) * people
 */
export function share(cents, people) {
  return cents / people;
}

/** Reads the amounts, then calls the checked function. */
export function shareText(cents, people) {
  try {
    const [total, count] = [BigInt(cents), BigInt(people)];
    return total >= 0n && count > 0n ? share(total, count) : undefined;
  } catch {
    return undefined;
  }
}
```

`rts check --isolated share.js` verifies `share` and leaves `shareText` unchecked. The same split works for `async` code that is [outside the subset](#async-functions): await the data in one function and compute in another.

### `Expected bigint, number, boolean or string`

A parameter or result has a type outside the subset. A scalar can be [beside `null` or `undefined`](#values-that-can-be-null-or-undefined), and so can an [array or an object](#arrays-and-objects-that-can-be-missing), but a `Map`, a `Set` and a tagged union cannot. In TypeScript you can return a tagged record:

```ts
/** @ensures !result.ok || result.value >= 0n */
export function parseBalance(raw: bigint): { readonly ok: true; readonly value: bigint } | { readonly ok: false } {
  if (raw >= 0n) return { ok: true, value: raw };
  return { ok: false };
}
```

### A counterexample with `NaN`

Plain `number` includes NaN. A hint under the counterexample says when only NaN, an infinity or a negative zero can fail. If callers never pass it, say so with `@requires Number.isFinite(x)`, or use `int` when you mean whole numbers.

### `Unsafe integer arithmetic`

`a + 1` can exceed `Number.MAX_SAFE_INTEGER` when `a` is any `int`. Add a realistic bound such as `@requires a <= 1000000`, or use `bigint`. A local without a type, such as `let total = 0`, is [checked as a `float64`](numbers.md#select-a-default-for-each-function) then, unless the code needs an integer of it, for example as an index or a result of type `int`.

For the counter of a loop such as `for (let i = 0; i < n; i++)`, a hint says that the loop may not end. With `Infinity`, the loop never ends. Add a bound such as `@requires n <= 1000000`.

### `Unsupported loop`

The checker could not work out why the loop stops or what it preserves. Say what stays true and what shrinks in a [comment before the loop](jsdoc.md#loop-invariants-and-assertions).

```js
/**
 * @param {int} n
 * @returns {int}
 * @requires n >= 1
 * @ensures result === 1
 */
export function halveToOne(n) {
  /**
   * @invariant n >= 1
   * @decreases n
   */
  while (n > 1) {
    n = Math.floor(n / 2);
  }
  return n;
}
```

#### What `invariant` costs

Comments before a loop or before the callback of a [`reduce`](rts.md#fold-an-array-with-reduce) cost nothing at runtime. You can also import `invariant` and `decreases` and call them at the start of the body. Those are real imports, and `invariant` throws at runtime if its condition is false. That has a price:

- `@rattlescript/core` moves from `devDependencies` to `dependencies`. It brings Z3 and TypeScript with it, about 64 MB installed.
- Importing it loads the whole checker. On an Apple M3 with Node 26, the median startup of an empty script went from 0.03 s to 0.10 s. A separate test measured 0.05 s to 0.22 s.
- It imports Node.js modules, so keep it out of browser code.

Prefer comments. A [`.rts` module](rts.md) has clauses for both, which are removed when it is built.

### `Inconclusive solver result`

The solver reached a limit, ran out of memory or stack space, crashed or gave up. This is neither a proof nor a bug, and it fails the check. The message says which. A rerun gives the same answer, unless the solver used its processor time or crashed. Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions.

## Something missing?

Search the [open issues](https://github.com/bhouston/rattlescript/issues) and [open a new one](https://github.com/bhouston/rattlescript/issues/new/choose) with the smallest function that shows the problem.
