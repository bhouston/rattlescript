---
title: Files, imports and JSX
sidebar_label: Files and imports
---

# Files, imports and JSX

Which code of a file is checked, which forms of `import` and `export` work, and what happens to JSX. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

## Code that is not checked

A project check without `--all` leaves out [functions that no contract needs](../tsconfig.md#which-files-are-checked) and does not report problems in them. This section describes the check of named files, and with `--all`.

A file can hold code that VerifyScript does not read. The functions beside it are still checked:

| Top-level code without a contract                                                                                                                                                                         | Effect on the check                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `const`, `let` or `var` with any initializer, such as an object, a regular expression or a call                                                                                                         | None. A function that uses its value is an error, except a [constant](#imports-and-exports) that VerifyScript can calculate, a [lookup table](arrays.md#lookup-tables) and a [regular expression](../strings.md#name-a-regular-expression) |
| An `interface`, a type alias, an enum, or a declaration with `declare`                                                                                                                                    | None. A function that uses one that is unsupported is an error                                                                                                                                                                             |
| A [component](#jsx), a function expression, a class expression, a class without methods and accessors, or a function with a [parameter of type `never`](statements.md#a-check-that-every-case-is-handled) | Counted as not checked                                                                                                                                                                                                                     |
| An unsupported function, a class with methods, a namespace, or a statement that runs, such as `register(run)`                                                                                             | Reported at the code, so the command fails                                                                                                                                                                                                 |

A contract on such code is always an error. To let checked functions call an unsupported function, [mark it with `@trusted`](../contracts.md#trust-a-function-of-your-own). VerifyScript then assumes its contract and lists it as trusted. In a `.vts` file, every declaration has to be supported.

These problems reject every function of the file, and of the files that it is connected to by imports: TypeScript errors, contract tags with a mistake, unsupported imports, [CommonJS](older-javascript.md#commonjs), [`eval`](older-javascript.md#eval-and-function) and [`with`](older-javascript.md#with). One run lists them together with the other unsupported statements, and the report counts the functions that were not checked.

Code that is not checked can still change what a proof relies on. VerifyScript looks for statements that name what they change, in this code and in every other file of the check. A project check also reads [the project files without a contract](../tsconfig.md#which-files-are-checked):

- If it changes a built-in object, as `Math.max = f` and `Object.assign(Math, mine)` do, functions that use a built-in object are errors.
- If a script, a file without imports and exports, declares a name such as `Math`, functions that use a built-in object are errors. The names that a module declares or imports, such as its own `isNaN`, change nothing in other files, and neither does an assignment to a local variable.
- If it writes a property called `every`, functions that read or call a built-in member of that name are errors.
- If it changes a class, as `Counter.prototype.next = f` and `Object.assign(Counter.prototype, methods)` do, the methods of that class are errors. So are the methods of a class with contracts in a file that uses methods or getters of the changed class.
- If it has a subclass that overrides a method or a getter without a contract, as in `class Loud extends Counter { get() { return -7; } }`, checked methods that call `get` on a `Counter` are errors. With a contract, the override is [checked against that of the base class](../classes/inheritance.md#override-a-method). A subclass that only adds other members is accepted.
- If it gives a checked function another value, as in `(clamp as any) = other`, that function is an error.

```text
clamp.ts:12:10  Math may be replaced by code that is not checked, at patch.ts:3. Shadowed intrinsics are unsupported. This may replace Math or one of its members
```

Every other change is assumed not to happen. [Changes to built-ins, prototypes and methods](../verification.md#changes-to-built-ins-prototypes-and-methods) has the complete list.

## Imports and exports

A call means the function that TypeScript resolves it to, through any number of re-exports. In default mode, these forms name a function of another file or of a [package](../contracts.md#contracts-of-packages):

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

- A file that is imported or re-exported by a relative path or a [path alias](../tsconfig.md#path-aliases) is checked too, even if nothing in it is used, because importing it runs it.
- `import type`, `export type` and an import whose names all have `type` load nothing, so VerifyScript reads the types of that file but does not check it. The same holds for a type such as `import('./b.js').T`, and for a JSDoc `@import` tag in JavaScript. If it has contracts, the report counts them as not checked, with a line such as `b.ts: 1 contract not checked. Only its types are imported`. With `verbatimModuleSyntax`, only the first two load nothing. Node.js also runs `./b.ts` for `import { type T } from './b.ts'`. The file is still not checked, but VerifyScript looks for [changes to built-in objects](#code-that-is-not-checked) in it.
- An imported name that no checked function uses can be anything, such as a hook, a class or a constant. A checked function can use only checked functions, constants, package functions with contracts, interfaces, classes and type aliases, such as `type Unit = 'kg' | 'lb'`. Any other name is an error where the function uses it.
- An imported constant needs an initializer whose value VerifyScript can calculate: numbers, `bigint`s, strings, booleans, operators, earlier constants of its own file, [powers](statements.md#powers-of-constants), and `Math` or `Number` members, as in `export const minutesInDay = 24 * minutesInHour`. An imported `var` follows [rules of its own](statements.md#variables-declared-with-var). An imported `let`, and a constant of a package, are errors where a function uses them. An imported [lookup table](arrays.md#lookup-tables) needs `Object.freeze`.
- Importing a package is assumed to leave JavaScript's built-ins as they are.
- A namespace can only be used to name its exports, as in `m.unit(x)`. It cannot be passed, copied or indexed.
- `export default` needs a name. Expressions and functions without a name are unsupported.
- `import './setup.js'`, which has no name, works when the implementation is part of the check. A change to a built-in in that file still prevents proofs that rely on it.
- Import from `@verifyscript/core` by name, in the file that uses it.
- [`.vts` files](../vts.md) use named imports, and `export` before a declaration.

Other module systems are not modelled. In a `.cjs` file, `require`, `module` and `exports` are errors in both modes. In a `.cts` file, `import x = require(...)` and `export =` are errors.

`vsc build` compiles only `.vts` files, unless you ask for [runtime checks](../jsdoc.md#check-calls-at-run-time). Use `tsc` to compile TypeScript.

## JSX

Functions with contracts are checked in `.tsx` and `.jsx` files as in other files. JSX itself is not modelled:

- A function with a contract that contains JSX is an error, reported at the JSX expression. Move the calculation to its own function.
- A top-level function or class that contains JSX and has no contract is skipped. The report counts it as not checked, and checked functions cannot call it.

Other code in the file follows the rules of the mode. Imports such as `import React from 'react'` are accepted, and components can use them. In default mode, a function without JSX that calls a hook is reported, as in any other file. For a `.jsx` file with such code, use `--isolated`. In TypeScript, move the calculation to its own `.ts` file.
