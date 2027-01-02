---
title: Formal Verification of clidoc
sidebar_label: clidoc
---

# Formal Verification of clidoc

[clidoc](https://github.com/bhouston/clidoc) generates command-line reference documentation for Docusaurus from the same command definitions that produce `--help`. We verified contracts on **15 of 49 functions** and found no bugs.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 15 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   13 |                 2 |                 0 |              1 |    14 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/clidoc.git
cd clidoc
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/clidoc/pull/262) run this command on pull requests and verify 15 functions.

## Example contract

[`renderFlagUsage`](https://github.com/bhouston/clidoc/blob/main/packages/core/src/document.ts)

```ts
/**
 * @ensures result.includes('--' + flag.name)
 * @ensures !flag.required || result.startsWith('--')
 */
```

The usage text must contain the long flag name. A required flag starts with `--`, so a required `verbose` flag cannot appear inside optional brackets.

## Bugs found

We found no bugs.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`.

The [contracts](https://github.com/bhouston/clidoc/pull/246/files) check that usage text keeps the flag name and that readable route names stay within the length and character limits. The [contract for `unscopedName`](https://github.com/bhouston/clidoc/pull/250/files) checks that the default executable name is a suffix of the package name and that a name without a slash survives unchanged.

The [source contracts](https://github.com/bhouston/clidoc/tree/main/packages/core/src) check that Markdown headings start with a hash and that stripping a package scope leaves unscoped names intact.

The [object test](https://github.com/bhouston/clidoc/blob/main/packages/core/src/merge.ts) returns true exactly for non-null objects other than arrays. It returns a boolean. A false result cannot rule out every value that TypeScript can treat as a dictionary.

## Why coverage stops here

Almost every function reads the OpenCLI document. The type of each part of it combines named fields with extension fields such as `x-owner`, written as an intersection (`&`), which VerifyScript does not accept in these places. Support for intersections alone would not finish the job: many of these functions also add to a list of errors while they read lists of objects, or read optional fields and unions.

The table lists all 34 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `packages/core/src` without the functions inside other functions.

| Limitation                                                                                                  | Functions | Example                | Issue                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | --------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A part of the document whose type is an intersection, as a parameter, a list element, a default or a result | 24        | `renderUsage`          | [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2978](https://github.com/bhouston/verifyscript/issues/2978) |
| Dictionaries and lists of unknown values                                                                    | 3         | `mergeObjects`         | [#2619](https://github.com/bhouston/verifyscript/issues/2619), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2756](https://github.com/bhouston/verifyscript/issues/2756) |
| The validator that the package `ajv` builds, which has no contract                                          | 2         | `validate`             | [By design](../contracts.md#contracts-of-packages)                                                                                                                                          |
| `createHash` of `node:crypto`, which needs a function with `@trusted`                                       | 1         | `commandRoute`         | [By design](../contracts.md#trust-a-function-of-your-own)                                                                                                                                   |
| A symbol as a result, beside a text                                                                         | 1         | `parseOutArg`          | [#2979](https://github.com/bhouston/verifyscript/issues/2979)                                                                                                                               |
| A function as a parameter of an async function                                                              | 1         | `handleOpenCliRequest` | [#2598](https://github.com/bhouston/verifyscript/issues/2598)                                                                                                                               |
| A list of lists of unknown values as a parameter                                                            | 1         | `table`                | [#2980](https://github.com/bhouston/verifyscript/issues/2980)                                                                                                                               |
| `some` on a list that is written in place                                                                   | 1         | `commandInvocation`    | [#2784](https://github.com/bhouston/verifyscript/issues/2784)                                                                                                                               |

## Scope

The fallback hash of a route and the validation against the schema are outside the contracts.

## Comparing check settings

We ran the [five configurations](index.md#comparing-check-settings) locally against the [merged project](https://github.com/bhouston/clidoc/pull/262) with `vsc check --json --review --project packages/core`. All five verified the same 15 functions. Regular and modular checking kept 13 core proofs. Either extra assumption made all 15 proofs conditional.
