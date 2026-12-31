---
title: Verifying clidoc with VerifyScript
sidebar_label: clidoc
---

# Verifying clidoc with VerifyScript

[clidoc](https://github.com/bhouston/clidoc) generates command-line reference documentation for Docusaurus from the same command definitions that produce `--help`. We verified contracts on **11 of 49 functions** and found no bugs.

## Bugs found

We found no bugs.

## Example contract

[`renderFlagUsage`](https://github.com/bhouston/clidoc/blob/main/packages/core/src/document.ts)

```ts
/**
 * @ensures result.includes('--' + flag.name)
 * @ensures !flag.required || result.startsWith('--')
 */
```

The usage text must contain the long flag name. A required flag starts with `--`, so a required `verbose` flag cannot appear inside optional brackets.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/core`. GitHub Actions checks pull requests.

The [contracts](https://github.com/bhouston/clidoc/pull/246/files) check that usage text keeps the flag name and that readable route names stay within the length and character limits. The [contract for `unscopedName`](https://github.com/bhouston/clidoc/pull/250/files) checks that the default executable name is a suffix of the package name and that a name without a slash survives unchanged.

The [study contracts](https://github.com/bhouston/clidoc/tree/main/packages/core/src) check that Markdown headings start with a hash and that stripping a package scope leaves unscoped names intact.

## Run it yourself

```sh
git clone https://github.com/bhouston/clidoc.git
cd clidoc
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 11 functions. The project uses VerifyScript 0.0.21. We last checked it with 0.0.24, with the same result.

## Why coverage stops here

Almost every function reads the OpenCLI document. The type of each part of it combines named fields with extension fields such as `x-owner`, written as an intersection (`&`), which VerifyScript does not accept in these places. Support for intersections alone would not finish the job: many of these functions also add to a list of errors while they read lists of objects, or read optional fields and unions.

The table lists all 38 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `packages/core/src` without the functions inside other functions.

| Limitation                                                                                                  | Functions | Example                | Issue                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | --------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A part of the document whose type is an intersection, as a parameter, a list element, a default or a result | 24        | `renderUsage`          | [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2978](https://github.com/bhouston/verifyscript/issues/2978) |
| No limitation: VerifyScript can check these functions, and they have no contract yet                        | 4         | `escapeCell`           | None                                                                                                                                                                                        |
| Dictionaries and lists of unknown values                                                                    | 3         | `mergeObjects`         | [#2619](https://github.com/bhouston/verifyscript/issues/2619), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2756](https://github.com/bhouston/verifyscript/issues/2756) |
| The validator that the package `ajv` builds, which has no contract                                          | 2         | `validate`             | [By design](../contracts.md#contracts-of-packages)                                                                                                                                          |
| `createHash` of `node:crypto`, which needs a function with `@trusted`                                       | 1         | `commandRoute`         | [By design](../contracts.md#trust-a-function-of-your-own)                                                                                                                                   |
| A symbol as a result, beside a text                                                                         | 1         | `parseOutArg`          | [#2979](https://github.com/bhouston/verifyscript/issues/2979)                                                                                                                               |
| A function as a parameter of an async function                                                              | 1         | `handleOpenCliRequest` | [#2598](https://github.com/bhouston/verifyscript/issues/2598)                                                                                                                               |
| A list of lists of unknown values as a parameter                                                            | 1         | `table`                | [#2980](https://github.com/bhouston/verifyscript/issues/2980)                                                                                                                               |
| `some` on a list that is written in place                                                                   | 1         | `commandInvocation`    | [#2784](https://github.com/bhouston/verifyscript/issues/2784)                                                                                                                               |

## Scope

The fallback hash of a route and the validation against the schema are outside the contracts.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that all 11 contracts allow more than one result for some input.
