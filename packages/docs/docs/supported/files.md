---
title: Files, imports and JSX
sidebar_label: Files and imports
---

# Files, imports and JSX

## Code that is not checked

VerifyScript can skip some top-level code and still check other functions in the file. The table applies to named files and project checks with `--all`.

| Top-level code without a contract                                                                                                                                                                         | Effect on the check                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `const`, `let` or `var` with any initializer, such as an object, a regular expression or a call                                                                                                         | None. A function that uses its value is an error, except a [constant](#imports-and-exports) that VerifyScript can calculate, a [lookup table](arrays.md#lookup-tables) and a [regular expression](../strings.md#name-a-regular-expression) |
| An `interface`, a type alias, an enum, or a declaration with `declare`                                                                                                                                    | None. A function that uses one that is unsupported is an error                                                                                                                                                                             |
| A [component](#jsx), a function expression, a class expression, a class without methods and accessors, or a function with a [parameter of type `never`](statements.md#a-check-that-every-case-is-handled) | Counted as not checked                                                                                                                                                                                                                     |
| An unsupported function, a class with methods, a namespace, or a statement that runs, such as `register(run)`                                                                                             | Reported at the code, so the command fails                                                                                                                                                                                                 |

To let checked functions call an unsupported function, [mark it with `@trusted`](../contracts.md#trust-a-function-of-your-own). VerifyScript then assumes its contract and lists it as trusted.

**Limits.**

- A contract on code that is not checked is always an error.
- In a `.vts` file, every declaration has to be supported.
- A project check without `--all` leaves out [functions that no contract needs](../tsconfig.md#which-files-are-checked) and does not report problems in them.
- These problems reject every function of the file, and of the files that it is connected to by imports: TypeScript errors, contract tags with a mistake, unsupported imports, [CommonJS](older-javascript.md#commonjs), [`eval`](older-javascript.md#eval-and-function) and [`with`](older-javascript.md#with). The report counts the functions that were not checked.

### Changes to built-ins and classes

Code that is not checked can still change what a proof relies on. VerifyScript looks for statements that name what they change, in this code, in every other file of the check, and in [the project files without a contract](../tsconfig.md#which-files-are-checked):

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

- The names that a module declares or imports, such as its own `isNaN`, change nothing in other files, and neither does an assignment to a local variable.
- An override with a contract is [checked against that of the base class](../classes/inheritance.md#override-a-method). A subclass that only adds other members is accepted.
- Every other change is assumed not to happen. [Changes to built-ins, prototypes and methods](../verification.md#changes-to-built-ins-prototypes-and-methods) has the complete list.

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

- **Imported files.** A file that is imported or re-exported by a relative path or a [path alias](../tsconfig.md#path-aliases) is checked too, even if nothing in it is used, because importing it runs it. If you did not name that file in the command, its parameters, variables and functions without a type count as `any` instead of being TypeScript errors. Only a contract that uses them needs their types.
- **Package constants in isolated JavaScript.** A path such as `lib/flags.js` can name a `.js` or `.mjs` file directly inside an installed ES module package. The package must declare its name and `"type": "module"` and have no `exports` field. Use a relative import for workspace code.
- **Imported names.** A checked function can use checked functions, constants, package functions with contracts, interfaces, classes and type aliases, such as `type Unit = 'kg' | 'lb'`. Any other name, such as a hook, is an error only where a checked function uses it.
- **Imported constants.** VerifyScript must be able to calculate the initializer: numbers, `bigint`s, strings, templates, booleans, operators, `join` on a list of texts, earlier constants of its own file, imported numeric literals from checked modules without dependencies, [powers](statements.md#powers-of-constants), and `Math` or `Number` members, as in `export const minutesInDay = 24 * minutesInHour`. An imported [lookup table](arrays.md#lookup-tables) needs `Object.freeze`, and an imported `var` follows [rules of its own](statements.md#variables-declared-with-var). With `--isolated`, an imported constant must be a string or boolean literal, or arithmetic with numbers and constants of `Math`.
- **Type-only imports.** `import type`, `export type` and an import whose names all have `type` load nothing, so VerifyScript reads the types of that file but does not check it. The same holds for a type such as `import('./b.js').T`, and for a JSDoc `@import` tag in JavaScript. If the file has contracts, the report has a line such as `b.ts: 1 contract not checked. Only its types are imported`.
- **Frozen records in isolated JavaScript.** An isolated function can also read a direct export such as `export const limits = Object.freeze({ low: 0, high: 10 })` from a relative module. Its fields must be literal numbers, strings or booleans.
- **`@verifyscript/core`.** Import from it by name, in the file that uses it.
- **[`.vts` files](../vts.md)** use named imports, and `export` before a declaration.

**Limits.**

- `export default` needs a name. Expressions and functions without a name are unsupported.
- `import './setup.js'`, which has no name, works when the implementation is part of the check. A change to a built-in in that file still prevents proofs that rely on it.
- A namespace can only be used to name its exports, as in `m.unit(x)`. It cannot be passed, copied or indexed.
- An imported `let`, except [one with an arrow function](functions.md#let-arrows), and a constant of a package, are errors where a function uses them.
- Importing a package is assumed to leave JavaScript's built-ins as they are.
- With `verbatimModuleSyntax`, only `import type` and `export type` load nothing. Node.js also runs `./b.ts` for `import { type T } from './b.ts'`. The file is still not checked, but VerifyScript looks for [changes to built-in objects](#code-that-is-not-checked) in it.
- Other module systems are not modelled. In a `.cjs` file, `require`, `module` and `exports` are errors in both modes. In a `.cts` file, `import x = require(...)` and `export =` are errors.
- `vsc build` compiles only `.vts` files, unless you ask for [runtime checks](../jsdoc.md#check-calls-at-run-time). Use `tsc` to compile TypeScript.

## JSX

Functions with contracts are checked in `.tsx` and `.jsx` files as in other files, and imports such as `import React from 'react'` are accepted.

In a `.tsx` file a synchronous function or arrow can return either `null` or an intrinsic JSX element. You can check which branch it takes:

```tsx
/** @ensures (result === null) === (points.length === 0 && path === '') */
export function CurveImpl(points: readonly number[], path: string) {
  if (points.length === 0 && path === '') return null;
  return <path d={path} />;
}
```

VerifyScript evaluates scalar prop and child expressions in order, including the preconditions of checked calls. It assumes that the React factory can throw and that on normal return it gives a non-null element without changing program values. This assumption appears in the trusted declarations. The contract describes normal returns. It says nothing about rendering the element.

**Limits.**

- Use `react-jsx`, `react-jsxdev` or `react` with React imported from `react`. The runtime must have its ordinary behavior. Custom factories, other import sources and JSX pragmas are unsupported.
- Use separate return statements. Compare the result directly to `null` with `===` or `!==`. Checked callers cannot use the element.
- A spread must be an object literal with plain properties, such as `{...{ cx, 'aria-label': label }}`. Every value in it is evaluated, even one that a later prop replaces. Spreads of a variable or a call result, and getters, methods, computed names and spreads inside the literal, are unsupported.
- `ref`, `key`, also in a spread, nested elements, component tags and catching factory exceptions are unsupported.
- A top-level function or class that contains JSX and has no contract is skipped. The report counts it as not checked, and checked functions cannot call it.
- In default mode, a function without JSX that calls a hook is reported, as in any other file. For a `.jsx` file with such code, use `--isolated`. In TypeScript, move the calculation to its own `.ts` file.

In the Recharts v3.11.3 [Dot](https://github.com/recharts/recharts/blob/v3.11.3/src/shape/Dot.tsx) and [Curve](https://github.com/recharts/recharts/blob/v3.11.3/src/shape/Curve.tsx) fixtures, the SVG and event helpers return opaque `object` values. Their types cannot rule out getters or special props. Neither component verifies. Removing the spreads still leaves unchecked calls to `clsx` in both fixtures and `isNumber` in Dot. Curve also needs a model for `useChartLayout`, its `pathRef` field and the JSX `ref` prop.
