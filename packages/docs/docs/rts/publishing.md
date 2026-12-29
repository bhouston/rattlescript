---
title: Publish a VerifyScript module
sidebar_label: Publish a module
---

# Publish a VerifyScript module

`verifyscript build` turns a [`.rts` module](../rts.md) into JavaScript and a `.d.ts` file. This page says what the output contains, how types travel between modules and how to check callers at run time.

## Publish the contracts of a module

`verifyscript build` writes the contract of each function into both the `.js` and the `.d.ts` file. A project that installs the result gets [checked calls](../contracts.md#contracts-of-packages) with no further setup.

- Each function has one JSDoc comment. It has the text and tags you wrote above the function, the types, and one tag for each `requires`, `ensures` and `decreases` clause.
- Types such as `int` stay in the comment, because the emitted type is `number`. With `--safe-integer`, a plain `number` becomes `int` there.
- Calls to `spec` functions are replaced by their definitions. A refined type becomes a `@requires` or `@ensures` tag.
- An exported function without `requires` and `ensures` gets `@requires true` in the `.d.ts` file. The build has verified it, so callers may use it.
- `assert`, loop invariants, lemmas and ghost variables do not appear in the output.

The build stops with an error if a clause has no JSDoc form that means the same, such as one with a multi-line template literal.

You can also run `verifyscript check` on the emitted `.js` file. It fails if the proof needs something that JavaScript does not keep: a loop invariant, the numeric type of a local variable, a record result or a callback type.

A module can call functions of a package too. Import them by name, as in `import { boxes } from 'acme';`. The import stays in the output.

## Share types between native modules

A module can import a record type, an interface or an alias from another `.rts` file.

```ts
import type { Point } from './point.rts';

export function next(p: Point): int
  requires p.x < 9;
  ensures result === p.x + 1;
{
  return p.x + 1;
}
```

`import { type Point }` and `import type { Point as P }` work too. The import disappears from the JavaScript and stays in the `.d.ts` file, where it reads `import type { Point } from './point.js'`. `verifyscript build` therefore also writes `point.js` and `point.d.ts`, even if you name only the module that uses the type. All outputs go to the same folder, so two modules in one build need different names. The JSDoc comments contain the definition of the type, with names such as `int`.

A type cannot come from a `.ts` file. To give an imported type to the users of a module, declare an alias, as in `export type Position = Point`. A type that contains itself cannot be built.

## Validate callers of a native module

Use `verifyscript build --checked-exports clamp.rts` or `compile(paths, { checkedExports: true })` when unchecked JavaScript calls a verified library. Each exported function validates its arguments and then evaluates its preconditions in order. For example, `clamp(1n, 3n, 0n)` throws a `TypeError` identifying the file, line, column and function. Default builds do not check contracts at runtime. Checked builds keep the same declaration files and need no runtime package.

Guards distinguish safe integers, binary64 numbers, already rounded binary32 numbers, booleans and bigints. [Record parameters](records.md#pass-a-record) must have the fields that a checked function can read as own data properties. Readonly array guards inspect every index for an own data property of the expected type, and the fields of an element that is a record. They reject holes and accessors. The CLI lists each exported parameter requiring a full scan and the API returns those names in each output’s `arrayScans`. Every entry into an exported function pays that cost, including internal calls. A private helper inside a loop adds no further scan.

Checked exports support scalar expressions, short-circuit conditions, array reads and supported numeric intrinsics. External objects, calls to erased specifications (including parameter refinements), quantifiers and shadowing of `globalThis` at entry block a checked build. The guards assume ordinary stable arrays and standard built-ins. Proxies and changes after validation remain outside the guarantee. Postconditions of `.rts` modules stay static.

The option also adds checks to [TypeScript and JavaScript files](../jsdoc.md#check-calls-at-run-time).
