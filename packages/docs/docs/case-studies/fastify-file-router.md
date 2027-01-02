---
title: Formal Verification of fastify-file-router
sidebar_label: fastify-file-router
---

# Formal Verification of fastify-file-router

[fastify-file-router](https://github.com/bhouston/fastify-file-router) registers Fastify routes from files and directories, so a file’s location determines the URL of its handler. We verified contracts on **9 of 30 functions** and found that the router could serve excluded files and change a file name.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 9 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    7 |                 2 |                 3 |              1 |     2 |         3 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/fastify-file-router.git
cd fastify-file-router
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/fastify-file-router/pull/128) run this command on pull requests and verify 9 functions.

## Example contract

For `buildUrl("/api/", "health")`, all three conditions before the final `||` are false. The result must therefore be the two strings joined directly, `"/api/health"`.

```ts
/**
 * @ensures !mount.startsWith('/') || !mount.endsWith('/') || routePath.startsWith('/') || result === mount + routePath
 */
```

## Bugs found

| Bug                                                                                              | Affected            |
| ------------------------------------------------------------------------------------------------ | ------------------- |
| **Excluded files are served.** An exclude pattern with the global flag skips every second match. | `fastifyFileRouter` |
| **A file name is changed.** The text `__LITERAL_DOT__` in a name becomes a dot in the URL.       | `fastifyFileRouter` |

### Excluded files are served and a file name is changed

**The contract.** The study's contract is on the function that joins paths. If a mount starts and ends with a slash and the route has no leading slash, [`buildUrl`](https://github.com/bhouston/fastify-file-router/blob/main/packages/fastify-file-router/src/routeRegistration.ts) must return `mount + routePath`.

**The error.** A global exclusion pattern could let the second of two matching routes through. A filename containing the literal text `__LITERAL_DOT__` changed because the parser used that text as a temporary marker.

Joining `/api/` and `health` also produced `/api//health`. The documentation asks for a mount without a trailing slash, so we do not count this as a bug.

**The correct behavior.** Every matching file is excluded and the name is kept. The verified join returns `/api/health`. The [regression tests](https://github.com/bhouston/fastify-file-router/pull/112/files) also check that each route starts with an independent pattern match and that literal filename text survives parsing.

## An internal check of HTTP methods

The internal `toHttpMethod` helper used a filename parser to validate a method. That let `get.ts` and `post.foo` through as if they were HTTP verbs.

The router never passes such a name, so users cannot reach the error. The [fix and regression tests](https://github.com/bhouston/fastify-file-router/pull/118/files) require a match against a complete method name. The imported Fastify method type still prevents a proof of the helper.

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/fastify-file-router/pull/114/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/fastify-file-router`.

The [source contracts](https://github.com/bhouston/fastify-file-router/tree/main/packages/fastify-file-router/src) check the component prefix of schema errors and require an empty list of path segments to stay empty when merging literal dots.

## Why coverage stops here

No single feature would extend coverage the most. Registration reads files from disk, imports modules and passes a Fastify server around, all in async functions. The rest is spread over the types of zod and a number of single forms, mostly in the code that converts file names to routes.

The table lists all 21 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `packages/fastify-file-router/src` without the functions inside other functions.

| Limitation                                                                                 | Functions | Example                                 | Issue                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | --------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A type of a package with the same name as a constant, such as `ZodType` of zod             | 4         | `formatZodError`                        | [#2981](https://github.com/bhouston/verifyscript/issues/2981)                                                                                                                                                                                            |
| Async functions that take functions or a server, contain async functions, or give a module | 4         | `registerRoutes`                        | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2663](https://github.com/bhouston/verifyscript/issues/2663) |
| Named groups in a regular expression                                                       | 2         | `toRouteRemixStyle`                     | [#2982](https://github.com/bhouston/verifyscript/issues/2982)                                                                                                                                                                                            |
| A result with a field whose type is a type parameter                                       | 2         | `defineRoute`                           | [#2983](https://github.com/bhouston/verifyscript/issues/2983)                                                                                                                                                                                            |
| The package `p-limit`, which has no contract                                               | 1         | `createRouteRegistrationRuntimeContext` | [By design](../contracts.md#contracts-of-packages)                                                                                                                                                                                                       |
| The type of an HTTP method in Fastify, which allows known names and any other text         | 1         | `toHttpMethod`                          | [#2784](https://github.com/bhouston/verifyscript/issues/2784), [#2984](https://github.com/bhouston/verifyscript/issues/2984)                                                                                                                             |
| A callback of `map` that adds to another list                                              | 1         | `toRoutePaths`                          | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2672](https://github.com/bhouston/verifyscript/issues/2672)                                                                                                                               |
| `replace` and `split` with patterns that have groups or a repeated part before a fixed end | 1         | `parseFileName`                         | [#2266](https://github.com/bhouston/verifyscript/issues/2266), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2628](https://github.com/bhouston/verifyscript/issues/2628)                                                              |
| `String(value)` where TypeScript leaves no possible value                                  | 1         | `convertRoutePath`                      | [#2985](https://github.com/bhouston/verifyscript/issues/2985)                                                                                                                                                                                            |
| A list of regular expressions as a parameter                                               | 1         | `shouldExcludeFile`                     | [#2986](https://github.com/bhouston/verifyscript/issues/2986)                                                                                                                                                                                            |
| A loop over the matches of `matchAll`                                                      | 1         | `extractRouteParams`                    | [#2796](https://github.com/bhouston/verifyscript/issues/2796)                                                                                                                                                                                            |
| The properties of an unknown object                                                        | 1         | `extractJsonSchemaParams`               | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2750](https://github.com/bhouston/verifyscript/issues/2750)                                                                                                                             |
| A list variable that is assigned again                                                     | 1         | `validateParamsSchema`                  | [#2792](https://github.com/bhouston/verifyscript/issues/2792)                                                                                                                                                                                            |

## Scope

The contracts cover path construction. Registration also depends on the files on disk and the Fastify instance.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 9 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 7 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
