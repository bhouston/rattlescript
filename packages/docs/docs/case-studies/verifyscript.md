---
title: Formal Verification of VerifyScript
sidebar_label: VerifyScript
---

# Formal Verification of VerifyScript

[VerifyScript](https://github.com/bhouston/verifyscript) checks JavaScript and TypeScript functions against contracts and reports how much of a project those contracts cover. We verified contracts on **43 of 2,462 declarations** in its intermediate language, core and CLI packages and found that moving one function into a file of its own raised the reported coverage from 50% to 100%.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 43 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   19 |                24 |                27 |              1 |     8 |         7 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/verifyscript.git
cd verifyscript
pnpm install --frozen-lockfile
pnpm check:core
```

The command verifies 43 functions, counts the declarations and prints both numbers. It uses the verifier that it builds from the same checkout, and GitHub Actions runs it for each pull request.

## Example contract

[`trigArity`](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/verified-math.js) counts the arguments of each trigonometric function that VerifyScript models. One clause checks both directions of a rule.

```js
/** @ensures binary: (result === 2) === (method === 'atan2') */
```

Only `atan2` takes two arguments. When we deliberately made it unary, the checker returned `method = "atan2"` as a counterexample.

## Bugs found

| Bug                                                                                                           | Affected    |
| ------------------------------------------------------------------------------------------------------------- | ----------- |
| **Moving a function raises coverage.** An unverified function in a file of its own was left out of the count. | `vsc check` |

### Moving a function raises coverage from 50% to 100%

**The contract.** Moving a function between source files without changing it should leave project coverage unchanged. With a 100% threshold, one verified function and one skipped function must fail the check. The [CLI test](https://github.com/bhouston/verifyscript/blob/main/tests/cli-output.test.ts) expresses that rule as an assertion.

```ts
expect(run()).toMatchObject({
  status: 1,
  stdout: expect.stringContaining('1 skipped. Verified coverage 50%'),
});
```

**The error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**The correct behavior.** [The CLI regression tests](https://github.com/bhouston/verifyscript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection.

## How it was integrated

The contracts cover arithmetic and reporting helpers, [contract parsing](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verified-es.js) and [trigonometry](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/verified-math.js). The normalized clause must occur in the original text and cannot be longer.

The [runtime helper contracts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verified-runtime.ts) check the conditions on normal return from assertions, integer bounds on capacities, the existence of an array element reaching a threshold and the two extrema of an empty array.

## Why coverage stops here

VerifyScript is a program about programs, and most of its code handles objects of two libraries. Of the 2,419 declarations that are not verified, 1,668 use objects of the TypeScript compiler and 379 use terms of the solver Z3.

The compiler declares `Node`, `Type`, `Symbol`, `Identifier` and `SourceFile` in several parts, and VerifyScript does not read an interface of a package that has more than one declaration. That is the first blocker of 508 functions. For another 180 it is a call such as `ts.isIdentifier(node)`. Expressions and statements of the intermediate language are unions of objects with a common field, and 257 functions stop at their types. In the package for that language, the largest group is class methods, with 152 of its 535 unverified declarations.

We put a trivial contract on every declaration in a copy of the code and checked it with the build of the `main` branch that also runs `pnpm check:core`. The table counts each declaration once, under the first problem that `vsc check` reports. In the copy we removed two problems that stop more than one function:

- Most classes stop as a whole, because another object has a field with the name of one of their methods or because their constructor has parameter properties. Both follow from the design: methods are [found by their name](../verification.md#changes-to-built-ins-prototypes-and-methods), and [parameter properties](../unsupported.md#parameter-properties) are unsupported. The table names the problem that is left when the methods have names of their own and the fields are declared.
- Three files of the core package name the comments `@ts-nocheck` or `@ts-ignore` in a pattern or in their documentation. `vsc` takes the first of these texts for the comment itself and stops the check of all files that imports connect to it, which is the whole package ([#3004](https://github.com/bhouston/verifyscript/issues/3004)).

| Limitation                                                                                                                       | Functions | Example                 | Issue                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A syntax node, type, symbol or source file of the TypeScript compiler, whose interface has more than one declaration             | 508       | `clauseSyntax`          | [#2999](https://github.com/bhouston/verifyscript/issues/2999)                                                                                                                                                                                                                                                             |
| Methods of a class with an object of the compiler, of Z3 or of the intermediate language as a parameter, a result or a field     | 308       | `Methods.declaredTypes` | [#654](https://github.com/bhouston/verifyscript/issues/654), [#2610](https://github.com/bhouston/verifyscript/issues/2610), [#2869](https://github.com/bhouston/verifyscript/issues/2869), [#3001](https://github.com/bhouston/verifyscript/issues/3001)                                                                  |
| An expression or statement of the intermediate language, whose type is a union of objects with a common field, and lists of them | 257       | `yields`                | [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2644](https://github.com/bhouston/verifyscript/issues/2644)                                                                                                                               |
| Calls of a type predicate of a package, such as `ts.isIdentifier(node)`                                                          | 180       | `callbackAlias`         | [#3000](https://github.com/bhouston/verifyscript/issues/3000)                                                                                                                                                                                                                                                             |
| A result that is an object or a list and has no written type                                                                     | 176       | `integerDomain`         | [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2643](https://github.com/bhouston/verifyscript/issues/2643)                                                                                                                                                                                              |
| A function as a parameter, and calls of a method of an object parameter                                                          | 144       | `trimmed`               | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                               |
| Other expressions, and module constants whose contents are not known, such as a `WeakMap`                                        | 141       | `classProblem`          | [#2733](https://github.com/bhouston/verifyscript/issues/2733), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2785](https://github.com/bhouston/verifyscript/issues/2785) |
| An object of a package whose type has many nested fields, such as `ts.ParameterDeclaration`                                      | 119       | `plainElement`          | [#2666](https://github.com/bhouston/verifyscript/issues/2666)                                                                                                                                                                                                                                                             |
| Enums, constants and functions of a package without a contract                                                                   | 107       | `literalInteger`        | By design for [enums](../unsupported.md#enums) and for [functions without a contract](../contracts.md#contracts-of-packages), [#2736](https://github.com/bhouston/verifyscript/issues/2736)                                                                                                                               |
| Parameters with a default such as `new Set()`, an array pattern, or a pattern whose type is an element of another type           | 104       | `hasFloat`              | [#2407](https://github.com/bhouston/verifyscript/issues/2407), [#2760](https://github.com/bhouston/verifyscript/issues/2760), [#3002](https://github.com/bhouston/verifyscript/issues/3002)                                                                                                                               |
| Other types of parameters, results and elements, such as `never` and a tuple with an object in it                                | 103       | `rangesOf`              | [#2728](https://github.com/bhouston/verifyscript/issues/2728), [#2703](https://github.com/bhouston/verifyscript/issues/2703)                                                                                                                                                                                              |
| A `Map` or `Set` with objects as keys, with lists as values or as a result, and a parameter of the type `Iterable`               | 101       | `callbackContracts`     | [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2559](https://github.com/bhouston/verifyscript/issues/2559)                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                                                            | 90        | `arrayOf`               | Follows from the other rows                                                                                                                                                                                                                                                                                               |
| Asynchronous functions with an object as a parameter or a result, and generators                                                 | 55        | `solveAlone`            | [#2282](https://github.com/bhouston/verifyscript/issues/2282), [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598)                                                                                                                               |
| Functions that verify with a trivial contract and have no contract of their own yet                                              | 14        | `displayName`           | Not a limitation                                                                                                                                                                                                                                                                                                          |
| Functions of the CLI that use `@verifyscript/core`, which `vsc` replaces with its own declarations for contracts                 | 12        | `printReport`           | [#3003](https://github.com/bhouston/verifyscript/issues/3003)                                                                                                                                                                                                                                                             |

The contracts cover individual helpers. They leave the behavior of the underlying solver outside the check.

## Scope

The count covers the packages `ir`, `core` and `cli`, with 547, 1,866 and 49 declarations. It includes top-level functions with a name, class methods, getters and setters. It leaves out constructors, functions inside other functions, arrow functions and declaration files.

## How the review runs

The [self-check](https://github.com/bhouston/verifyscript/actions/runs/53252270744) reviewed the modules separately. All 43 contracts matched the inventory, including 19 core proofs. A project-wide no-aliasing or stable-globals assumption would make those proofs conditional. The self-check keeps its per-module settings.
