---
title: Publish a VerifyScript module
sidebar_label: Publish a module
---

# Publish a VerifyScript module

Build a [`.vts` module](../vts.md) with `vsc build` to share its types and contracts with callers.

## Publish the contracts of a module

`vsc build` writes the contract of each function into both the `.js` and the `.d.ts` file, as shown for [`clamp`](../vts.md#check-and-build-it). A project that installs the result gets [checked calls](../contracts.md#contracts-of-packages) with no further setup.

- Each function has one JSDoc comment with the text you wrote above the function, the types, and one tag for each `requires`, `ensures` and `decreases` clause.
- Types such as `int` stay in the comment, because the emitted type is `number`.
- Calls to `spec` functions are replaced by their definitions. A refined type becomes a `@requires` or `@ensures` tag.
- `assert`, loop invariants, lemmas and ghost variables do not appear in the output.

A module can call functions of a package too. Import them by name, as in `import { boxes } from 'acme';`. The import stays in the output.

**Limits.**

- The build stops with an error if a clause has no JSDoc form that means the same, such as one with a multi-line template literal.
- `vsc check` on the emitted `.js` file fails if the proof needs something that JavaScript does not keep: a loop invariant, the numeric type of a local variable, a record result or a callback type.

## Share types between native modules

A module can import a record type, an interface or an alias from another `.vts` file:

```ts
import type { Point } from './point.vts';

export function next(p: Point): int
  requires p.x < 9;
  ensures result === p.x + 1;
{
  return p.x + 1;
}
```

The import disappears from the JavaScript and stays in the `.d.ts` file, where it reads `import type { Point } from './point.js'`. `vsc build` therefore also writes `point.js` and `point.d.ts`, even if you name only the module that uses the type. The JSDoc comments contain the definition of the type, with names such as `int`.

**Limits.**

- A type cannot come from a `.ts` file.
- All outputs go to the same folder, so two modules in one build need different names.
- To give an imported type to the users of a module, declare an alias, as in `export type Position = Point`.
- A type that contains itself cannot be built.

## Validate callers of a native module

Default builds do not check contracts at run time. When unchecked JavaScript calls a verified library, build it with `--checked-exports`, or with `compile(paths, { checkedExports: true })`:

```sh
vsc build --checked-exports clamp.vts
```

Each exported function validates its arguments and then evaluates its preconditions in order. `clamp(1n, 3n, 0n)` now throws a `TypeError` identifying the file, line, column and function. Checked builds keep the same declaration files and need no runtime package. The option also adds checks to [TypeScript and JavaScript files](../jsdoc.md#check-calls-at-run-time).

**Limits.**

- A guard checks the type of each scalar argument, that each [record](records.md#pass-a-record) has its fields as own data properties, and every element of each array. It rejects holes and accessors.
- Every call of an exported function pays for the scan of its arrays. The CLI lists each exported parameter that needs a full scan.
- A precondition with a quantifier, a call to a specification or an external object blocks a checked build.
- The guards assume ordinary stable arrays and standard built-ins. A proxy, or a change after the guard ran, can still break the contract.
- Postconditions are not checked at run time.
