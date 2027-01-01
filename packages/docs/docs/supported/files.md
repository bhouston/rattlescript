---
title: Files, imports and JSX
sidebar_label: Files and imports
---

# Files, imports and JSX

## Code that is not checked

A default check looks at every function in a file. It can skip some top-level code and still check the rest. This table applies to named files and to project checks with `--all`.

| Top-level code without a contract                                                                                                                                                                         | Effect on the check                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `const`, `let` or `var` with any initializer, such as an object, a regular expression or a call                                                                                                         | None. A function that uses its value is an error, except a [constant](#imports-and-exports) that VerifyScript can calculate, a [lookup table](arrays.md#lookup-tables) and a [regular expression](../strings.md#name-a-regular-expression) |
| An `interface`, a type alias, an enum, or a declaration with `declare`                                                                                                                                    | None. A function that uses one that is unsupported is an error                                                                                                                                                                             |
| A [component](#jsx), a function expression, a class expression, a class without methods and accessors, or a function with a [parameter of type `never`](statements.md#a-check-that-every-case-is-handled) | Counted as not checked                                                                                                                                                                                                                     |
| An unsupported function, a class with methods, a namespace, or a statement that runs, such as `register(run)`                                                                                             | Reported at the code, so the command fails                                                                                                                                                                                                 |

To let checked functions call an unsupported function, [mark it with `@trusted`](../contracts.md#trust-a-function-of-your-own). VerifyScript then assumes its contract and lists it as trusted.

- A contract on code that is not checked is always an error.
- In a `.vts` file, every declaration has to be supported.
- A project check without `--all` leaves out [functions that no contract needs](../tsconfig.md#which-files-are-checked) and does not report problems in them.
- Some problems reject every function of the file, and of the files that it is connected to by imports: TypeScript errors, contract tags with a mistake, unsupported imports, [CommonJS](older-javascript.md#commonjs), [`eval`](older-javascript.md#eval-and-function) and [`with`](older-javascript.md#with). The report counts the functions that were not checked.

### Changes to built-ins and classes

Code that is not checked can still change what a proof relies on. VerifyScript looks for statements that name what they change, in every file of the check and in [the project files without a contract](../tsconfig.md#which-files-are-checked):

| The code                                                                                                                           | What becomes an error                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Changes a built-in object, as `Math.max = f` and `Object.assign(Math, mine)` do                                                    | Functions that use a built-in object                                                                                 |
| Is a script, a file without imports and exports, that declares a name such as `Math`                                               | Functions that use a built-in object                                                                                 |
| Writes a property called `every`                                                                                                   | Functions that read or call a built-in member of that name                                                           |
| Changes a class, as `Counter.prototype.next = f` and `Object.assign(Counter.prototype, methods)` do                                | The methods of that class, and of a class with contracts in a file that uses methods or getters of the changed class |
| Has a subclass that overrides a method or a getter without a contract, as in `class Loud extends Counter { get() { return -7; } }` | Checked methods that call `get` on a `Counter`                                                                       |
| Gives a checked function another value, as in `(clamp as any) = other`                                                             | That function                                                                                                        |

```text
clamp.ts:12:10  Math may be replaced by code that is not checked, at patch.ts:3. Shadowed intrinsics are unsupported. This may replace Math or one of its members
```

An override with a contract is [checked against that of the base class](../classes/inheritance.md#override-a-method). Every other change is assumed not to happen. [Changes to built-ins, prototypes and methods](../verification.md#changes-to-built-ins-prototypes-and-methods) has the complete list.

With `--isolated`, a JavaScript file with a leading `// @flow` comment can use ordinary parameter types, return types and local type aliases.

## Imports and exports

In default mode, these forms name a function of another file or of a [package](../contracts.md#contracts-of-packages). A call means the function that TypeScript resolves it to, through any number of re-exports:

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

- **Imported files.** A file that is imported or re-exported by a relative path or a [path alias](../tsconfig.md#path-aliases) is checked too, because importing it runs it. If you did not name that file in the command, its parameters, variables and functions without a type count as `any` instead of being TypeScript errors.
- **Imported names.** A checked function can use checked functions, constants, package functions with contracts, interfaces, classes and type aliases. Any other name, such as a hook, is an error only where a checked function uses it.
- **Imported constants.** VerifyScript must be able to calculate the initializer from literals, operators, earlier constants and `Math` or `Number` members, as in `export const minutesInDay = 24 * minutesInHour`. An imported [lookup table](arrays.md#lookup-tables) needs `Object.freeze`, and an imported `var` follows [rules of its own](statements.md#variables-declared-with-var).
- **Type-only imports.** `import type`, `export type` and a JSDoc `@import` tag load nothing, so VerifyScript reads the types of that file but does not check it. If the file has contracts, the report has a line such as `b.ts: 1 contract not checked. Only its types are imported`.
- **`@verifyscript/core`.** Import from it by name, in the file that uses it.
- **[`.vts` files](../vts.md)** use named imports, and `export` before a declaration.

With `--isolated`, a function can call a [helper from a relative JavaScript module](../classes/isolated.md#call-an-imported-helper). An imported constant must be a string or boolean literal, or arithmetic with numbers and constants of `Math`. A direct export such as `export const limits = Object.freeze({ low: 0, high: 10 })` can be read too, if its fields are literal numbers, strings or booleans.

**Limits.**

- `export default` needs a name. Expressions and functions without a name are unsupported.
- `import './setup.js'`, which has no name, works when the imported file is part of the check.
- A namespace import can only be used to name its exports, as in `m.unit(x)`. It cannot be passed, copied or indexed.
- An imported `let`, except [one with an arrow function](functions.md#let-arrows), and a constant of a package, are errors where a function uses them.
- Importing a package is assumed to leave JavaScript's built-ins as they are.
- In a `.cjs` file, `require`, `module` and `exports` are errors in both modes. In a `.cts` file, `import x = require(...)` and `export =` are errors.
- `vsc build` compiles only `.vts` files, unless you ask for [runtime checks](../jsdoc.md#check-calls-at-run-time). Use `tsc` to compile TypeScript.

## JSX

Functions with contracts are checked in `.tsx` and `.jsx` files as in other files. A function or class that contains JSX and has no contract is skipped: the report counts it as not checked, and checked functions cannot call it. Move a calculation that you want to check to its own function.

In a `.tsx` file, a synchronous function can also return either `null` or an intrinsic JSX element, and a contract can say which:

```tsx
/** @ensures (result === null) === (points.length === 0 && path === '') */
export function CurveImpl(points: readonly number[], path: string) {
  if (points.length === 0 && path === '') return null;
  return <path d={path} />;
}
```

The contract describes normal returns. It says nothing about rendering the element. The proof assumes that the React factory can throw, and that on normal return it gives a non-null element without changing program values. This assumption appears in the trusted declarations.

**Limits.**

- Use `react-jsx`, `react-jsxdev` or `react` with React imported from `react`. Custom factories, other import sources and JSX pragmas are unsupported.
- Use separate return statements, and compare the result directly to `null` with `===` or `!==`. Checked callers cannot use the element.
- A spread must be an object literal with plain properties, such as `{...{ cx, 'aria-label': label }}`.
- `ref`, `key`, nested elements, component tags and catching factory exceptions are unsupported.
- In default mode, a function without JSX that calls a hook is reported, as in any other file. For a `.jsx` file with such code, use `--isolated`. In TypeScript, move the calculation to its own `.ts` file.
