# Will it work on my code?

This page says which code VerifyScript checks best, lists every feature with its status, and explains the default and the isolated mode of `vsc check`.

## What works best

VerifyScript works best on small synchronous functions that compute a value, such as prices, ranges, indices, paging and geometry. Most application code is outside the subset, so put the logic you care about in its own function and check that.

- [Common functions](common-functions.md) has complete examples that verify as written.
- [Common rejections](supported/rejections.md) explains the message of a failed check.
- [Left out on purpose](unsupported.md) says what to write for the few features, such as enums and `arguments`, that are left out on purpose.

## Feature index

**Supported** means that the feature works as written. **Partial** means that some forms are rejected, and the linked page says which. An **Unsupported** row names what to write instead.

| Topic                                                                 | Page                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Which code of a file is checked, `import`, `export`, JSX              | [Files, imports and JSX](supported/files.md)                |
| Scalars, `null`, `undefined`, `unknown`, `any`, unions, literal types | [Values and types](supported/values.md)                     |
| `Date`                                                                | [Dates](supported/dates.md)                                 |
| Generic functions                                                     | [Type parameters](supported/generics.md)                    |
| Arrays, `Map`, `Set`, lookup tables                                   | [Arrays and collections](supported/arrays.md)               |
| Conditions, loops, `var`, `switch`, `throw`, `try`                    | [Statements, `throw` and `try`](supported/statements.md)    |
| Calls, parameters, overloads, closures                                | [Functions and parameters](supported/functions.md)          |
| `async`, `await`, `Promise.all`                                       | [Async functions](supported/async.md)                       |
| Messages of a failed check                                            | [Common rejections and what to do](supported/rejections.md) |

### Files and modules

| Feature                                                | Status      | Notes                                                                                    |
| ------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------- |
| `import` and `export` with a name                      | Supported   | [Every form](supported/files.md#imports-and-exports), in default mode                    |
| `import './setup.js'`, `export default` without a name | Unsupported | [Give it a name](supported/files.md#imports-and-exports).                                |
| `require`, `module.exports`                            | Unsupported | [On purpose](supported/older-javascript.md#commonjs). Write `import` and `export`.       |
| JSX                                                    | Unsupported | [Move the calculation to its own function](supported/files.md#jsx).                      |
| Unsupported code beside checked functions              | Partial     | [Depends on the code](supported/files.md#code-that-is-not-checked), or use `--isolated`. |

### Values and types

| Feature                                   | Status      | Notes                                                                                                                                                                 |
| ----------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                                  | Supported   | [Real JavaScript numbers](supported/values.md), with fractions, NaN and infinities                                                                                    |
| `int` (safe integers)                     | Supported   | A [type name](numbers.md) for contracts                                                                                                                               |
| `bigint`                                  | Supported   | [Exact](supported/values.md). Division needs a divisor that is not zero.                                                                                              |
| `boolean`                                 | Supported   | [Values and types](supported/values.md)                                                                                                                               |
| `string`                                  | Partial     | [Supported operations](strings.md#supported-operations)                                                                                                               |
| `decodeURIComponent`                      | Partial     | [Unescaped text, length and possible errors](strings.md#decode-a-uri-component).                                                                                      |
| `encodeURIComponent`                      | Partial     | [Length, safe characters, single ASCII characters and possible errors](strings.md#encode-a-uri-component).                                                            |
| `toFixed`, `toExponential`, `toPrecision` | Partial     | [Precision bounds and nonempty text](strings.md#convert-integers-to-strings). Exact digits for constants and values that equal one.                                   |
| `JSON.stringify`                          | Partial     | [Texts, numbers, booleans, `null` and object literals](strings.md#turn-a-value-into-json)                                                                             |
| Regular expressions                       | Partial     | A [subset of patterns](strings.md#regular-expressions)                                                                                                                |
| `null` and `undefined`                    | Partial     | [Beside a scalar](supported/values.md#values-that-can-be-null-or-undefined), and for [arrays and objects](supported/values.md#arrays-and-objects-that-can-be-missing) |
| Optional parameters                       | Partial     | Scalars, [defaults](supported/functions.md#parameter-defaults) and [records](vts/records.md#pass-a-record-that-can-be-missing)                                        |
| Records                                   | Partial     | [Object parameters](vts/records.md#pass-a-record) and [instances of a class](classes/instances-in-functions.md#read-an-instance-in-a-function)                        |
| Changing an object parameter              | Partial     | [Assign to fields](vts/records.md#change-a-record) in a top-level function                                                                                            |
| Unions of object types                    | Partial     | [Parameters, elements and fields with a tag](vts/records.md#pass-a-tagged-union) such as `kind`                                                                       |
| Literal unions                            | Partial     | [Literal types](supported/values.md#literal-types)                                                                                                                    |
| `string \| number`                        | Partial     | [Unions of scalar types](supported/values.md#unions-of-scalar-types)                                                                                                  |
| Generic functions                         | Partial     | [Type parameters](supported/generics.md)                                                                                                                              |
| `object`                                  | Partial     | [Compare it, test it and pass it on](supported/values.md#an-object-without-declared-fields)                                                                           |
| `unknown` and `any`                       | Partial     | [Test the value first](supported/values.md#values-of-any-type), as in `typeof x === 'number'`.                                                                        |
| `Date`                                    | Partial     | [Parameters and results](supported/dates.md) of top-level functions                                                                                                   |
| Zod schemas                               | Partial     | [`parse`, `safeParse` and `z.infer`](contracts.md#zod-schemas)                                                                                                        |
| Effect 3 schemas                          | Partial     | [`Schema.decodeUnknownSync` and `typeof S.Type`](contracts.md#effect-schemas)                                                                                         |
| `as` casts                                | Partial     | On a value of type `unknown` or `any`, to a [list of literals](supported/values.md#literal-types), and `as const`                                                     |
| Enums                                     | Unsupported | [On purpose](unsupported.md#enums). Write a union of the values, such as `0 \| 1`.                                                                                    |

### Arrays and collections

| Feature                                                                            | Status      | Notes                                                                                                                                                                             |
| ---------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading `xs[i]`                                                                    | Supported   | The index must be [provably valid](supported/arrays.md).                                                                                                                          |
| `map`, `filter`, `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex` | Supported   | With [inline arrow callbacks](vts/collections.md#check-array-callbacks)                                                                                                           |
| `includes`, `indexOf`, `slice`, `join`, array spread                               | Supported   | [The rules](vts/collections.md#search-copy-and-join-arrays)                                                                                                                       |
| `flatMap`                                                                          | Partial     | [Equal-length array literals or a split on a nonempty literal separator](vts/collections.md#flatten-an-array-of-parts) in executable code.                                        |
| `reduce`                                                                           | Partial     | Needs an initial value, and usually an [`invariant`](vts/collections.md#fold-an-array-with-reduce)                                                                                |
| Building a local array with `push`                                                 | Partial     | Usually needs [loop invariants](vts/collections.md#build-an-array-with-push)                                                                                                      |
| Arrays of objects                                                                  | Partial     | [Reads, searches, `filter`, `slice`, `map` and `toSorted`](vts/collections.md#read-an-array-of-records)                                                                           |
| Arrays of `unknown` or `any`                                                       | Partial     | [Arrays of any values](supported/values.md#arrays-of-any-values)                                                                                                                  |
| Arrays with a fixed length                                                         | Partial     | [Parameters, results, fields and elements](supported/arrays.md#arrays-with-a-fixed-length)                                                                                        |
| Changing an array parameter                                                        | Partial     | [In-bounds scalar writes](supported/arrays.md) in typed TypeScript functions.                                                                                                     |
| `sort`, `toSorted`                                                                 | Partial     | On a new array, with [`(a, b) => a - b` or `(a, b) => b - a`](vts/collections.md#sort-numbers)                                                                                    |
| `concat` and others                                                                | Unsupported | Use [spread](supported/arrays.md) instead of `concat`.                                                                                                                            |
| Arrays with holes                                                                  | Unsupported | [On purpose](supported/older-javascript.md#arrays-with-holes). Write a value for every element.                                                                                   |
| Lookup tables in constants                                                         | Partial     | [`Set`, `Map`, objects and arrays of literals](supported/arrays.md#lookup-tables)                                                                                                 |
| `Map` and `Set`                                                                    | Partial     | [Reads, and updates to a local](vts/collections.md#use-map-and-set). `forEach` is rejected.                                                                                       |
| Typed arrays                                                                       | Partial     | [In functions](supported/arrays.md#typed-arrays), [class fields](classes/fields.md#use-a-typed-array-in-a-field) and some [buffers](api.md#strided-writes-in-isolated-javascript) |

### Statements and functions

| Feature                             | Status      | Notes                                                                                                                                                                                |
| ----------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `if`, `else`, ternary, early return | Supported   | A condition can be [any scalar](supported/statements.md#values-as-conditions).                                                                                                       |
| `for`, `for...of`, `while`, `do`    | Partial     | Some need an [invariant](jsdoc.md#loop-invariants-and-assertions) from you.                                                                                                          |
| `++` and `--`                       | Partial     | As statements, and as values in [two places](supported/statements.md)                                                                                                                |
| `x = v` as a value                  | Partial     | [Where the statement always runs it](supported/statements.md#assignments-as-values)                                                                                                  |
| `break`, `continue`                 | Supported   | [Labels](supported/older-javascript.md#labels-and-the-comma-operator) are rejected.                                                                                                  |
| `for...in`                          | Unsupported | [On purpose](supported/older-javascript.md#for-in). Use `for...of` over [`Object.keys(o)`](vts/records.md#visit-the-keys-of-an-object) or an array.                                  |
| `switch`                            | Supported   | [Cases need constants](supported/statements.md#switch).                                                                                                                              |
| `never` for unhandled cases         | Supported   | [A check that every case is handled](supported/statements.md#a-check-that-every-case-is-handled)                                                                                     |
| `throw`                             | Supported   | With a [standard error class](supported/statements.md#functions-that-throw)                                                                                                          |
| `try`, `catch`, `finally`           | Supported   | The [caught value is unknown](supported/statements.md#try-catch-and-finally).                                                                                                        |
| `async` and `await`                 | Partial     | [Async functions](supported/async.md), with [`Promise.all`](supported/async.md#promiseall)                                                                                           |
| Generators                          | Partial     | [Async generators](supported/async.md#async-generators) of scalars that a `for await` loop reads. Others are unsupported.                                                            |
| `var`                               | Partial     | Where it behaves [like `let`, or like a constant](supported/statements.md#variables-declared-with-var)                                                                               |
| Locals without an initial value     | Supported   | [Scalars](supported/statements.md#locals-without-an-initial-value)                                                                                                                   |
| Module-level `let`                  | Unsupported | Use a module-level [constant](supported/statements.md), except for [arrow functions](supported/functions.md#let-arrows).                                                             |
| Repeated and shadowed names         | Supported   | [TypeScript's scoping rules](supported/statements.md)                                                                                                                                |
| Recursion                           | Supported   | Needs [`@decreases`](supported/functions.md).                                                                                                                                        |
| Calls between checked functions     | Supported   | The caller knows the [contract of the callee](supported/functions.md#calls-as-statements).                                                                                           |
| Arrow functions                     | Partial     | Top-level `const` or [`let`](supported/functions.md#let-arrows), also with [a type](supported/functions.md#arrow-functions-with-a-type-on-the-constant)                              |
| Methods in an object literal        | Partial     | In a top-level `const`, [without `this`](supported/functions.md#methods-of-a-constant-object)                                                                                        |
| Destructured parameters             | Partial     | [Object patterns](vts/records.md#destructure-a-parameter) in top-level functions                                                                                                     |
| Parameter defaults                  | Partial     | [Constant expressions](supported/functions.md#parameter-defaults)                                                                                                                    |
| Overload signatures                 | Partial     | The [implementation](supported/functions.md#overloads) is checked.                                                                                                                   |
| Rest parameters                     | Partial     | [Arrays of scalars](supported/functions.md#rest-parameters) in top-level functions                                                                                                   |
| Function parameters                 | Partial     | With [`@pure`](supported/functions.md#function-parameters). A call can [pass one](supported/functions.md#functions-as-arguments).                                                    |
| Closures and nested functions       | Partial     | [Functions inside functions](supported/functions.md#functions-inside-functions)                                                                                                      |
| `Math`                              | Partial     | [`min`, `max`, `abs`, `floor` and others](supported/functions.md)                                                                                                                    |
| Functions of a package              | Partial     | Those with [contracts in their type declarations](contracts.md#contracts-of-packages)                                                                                                |
| `parseFloat`, `parseInt`            | Partial     | [Of a string](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#numbers-from-text). The result can be any number.                              |
| Other library calls                 | Unsupported | `JSON.parse`, `console.log` and so on. Call them [outside the checked function](supported/rejections.md#unsupported-statement-or-unsupported-expression).                            |
| `**`                                | Partial     | On [integer constants](supported/statements.md#powers-of-constants), `2 ** x` [exact for a whole `x`](numbers.md#supported-operations), and `x ** 2` with a sign but no exact value. |
| `%` on fractions                    | Partial     | [Exact](numbers.md#remainder) for literal powers of two and small dividends, otherwise the sign and the range.                                                                       |
| Bitwise operators                   | Partial     | [On numbers](numbers.md#32-bit-operators)                                                                                                                                            |

### Classes

| Feature                                    | Status    | Notes                                                                                                                                                                                                                                  |
| ------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods that read and write numeric fields | Supported | Use `old(this.count)` for the value on entry. See [classes](classes.md).                                                                                                                                                               |
| Getters                                    | Partial   | Local constants, one `return` and no calls. See [the rules](classes/accessors.md#getters-setters-and-replaced-methods), also for an [override](classes/inheritance.md#override-a-method).                                              |
| Class invariants                           | Partial   | `@invariant` holds between method calls. Constructors must [establish it](classes.md#check-a-class-in-an-ordinary-module).                                                                                                             |
| `extends`                                  | Partial   | A [subclass](classes/inheritance.md#subclasses) of a class of the project. An [override](classes/inheritance.md#override-a-method) has to keep the contract of the base method or getter.                                              |
| Private `#fields` and `#methods`           | Supported | [Like other members](classes/rules.md#private-fields-and-methods). `#x in obj` is rejected.                                                                                                                                            |
| Static methods and static fields           | Partial   | A method can call a [static method](classes/accessors.md#call-a-setter-or-a-static-method) of its class and read a [static field](classes/accessors.md#read-a-static-field) that never changes. Static private fields are unsupported. |
| `throw` and `try` in a method              | Supported | [Invariants hold where a method throws](classes/rules.md#throw-in-a-method), as they do where it returns.                                                                                                                              |

## Default and isolated mode

- **For an existing JavaScript file,** start with `vsc check --isolated file.js`. It ignores functions without contracts.
- **For a new module, or TypeScript,** use `vsc check file.ts`. Every function in the file should be typed and supported.
- **For a [TypeScript project](tsconfig.md),** run `vsc check` without files. It checks the functions with contracts and [what their proofs use](tsconfig.md#which-files-are-checked).

A default check fails if any function in the file is unsupported, although it still [checks the others](supported/files.md#code-that-is-not-checked). A TypeScript error stops it from verifying anything in the file, except [a missing type in an imported file](supported/files.md#imports-and-exports). The first errors are often TypeScript's, such as `TS7006 Parameter 'url' implicitly has an 'any' type` or `TS2304 Cannot find name 'fetch'`.

|                                          | Default                                                                                                                                        | `--isolated`                                                                                                                                                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files                                    | `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, `.vts`                                                                           | `.js`, `.mjs`, `.cjs`, `.jsx`                                                                                                                                                                               |
| What is checked                          | Every function in the file, except [components](supported/files.md#jsx)                                                                        | Only functions and methods with contracts                                                                                                                                                                   |
| Unsupported or untyped code elsewhere    | [Depends on the code](supported/files.md#code-that-is-not-checked)                                                                             | Ignored                                                                                                                                                                                                     |
| Calling helpers in the same file         | Yes                                                                                                                                            | Yes for [class arguments and imported bodies](classes/isolated.md#check-a-function-with-a-class-argument). Other functions require helper contracts.                                                        |
| Calling imported helpers                 | Yes, with [every form of import](supported/files.md#imports-and-exports)                                                                       | A helper from a relative JavaScript module, with a named, default or namespace import, can run in a function or method. Functions can also [use its contract](classes/isolated.md#call-an-imported-helper). |
| Calling functions of a package           | Yes, if they have [contracts](contracts.md#contracts-of-packages)                                                                              | No                                                                                                                                                                                                          |
| Array parameters                         | Yes                                                                                                                                            | Only in functions, and not with `--float64`                                                                                                                                                                 |
| Loop invariants                          | In comments, as calls of `invariant(...)`, or in [a separate file for TypeScript](loop-invariants.md#keep-loop-annotations-in-a-separate-file) | In [comments](jsdoc.md#loop-invariants-and-assertions)                                                                                                                                                      |
| [Lemmas](jsdoc.md#state-and-use-a-lemma) | In comments of functions                                                                                                                       | In functions, for local lemmas and named imports from relative JavaScript modules                                                                                                                           |
| `--gen-tests`                            | Exported functions                                                                                                                             | Exported class methods                                                                                                                                                                                      |
| Solver time per query                    | 3 seconds                                                                                                                                      | 10 seconds                                                                                                                                                                                                  |

Both modes reject code that [names a built-in, a prototype or a method and changes it](verification.md#changes-to-built-ins-prototypes-and-methods), and assume that nothing else changes one.

## How much code verifies

A [small study](https://github.com/bhouston/verifyscript/blob/main/studies/libraries/README.md) tried 12 preselected functions from d3-ease, simple-statistics and lodash-es without changing their code. Seven verified, and four used something unsupported. A [larger study](case-studies/index.md) added contracts to five whole TypeScript projects. In them, 588 of 5,500 functions verify, 436 of them with the original code.

## Report a wrong result

Unsupported code in a checked function is meant to fail the check. If you see it reported as verified, that is a soundness bug. Please [report it](https://github.com/bhouston/verifyscript/blob/main/SECURITY.md).

## Something missing?

Search the [open issues](https://github.com/bhouston/verifyscript/issues) and [open a new one](https://github.com/bhouston/verifyscript/issues/new/choose) with the smallest function that shows the problem.
