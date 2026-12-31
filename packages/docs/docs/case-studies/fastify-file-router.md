---
title: Verifying fastify-file-router with VerifyScript
sidebar_label: fastify-file-router
---

# Verifying fastify-file-router with VerifyScript

[fastify-file-router](https://github.com/bhouston/fastify-file-router) registers Fastify routes from files and directories, so a file’s location determines the URL of its handler. We verified contracts on **9 of 30 functions** and found that the router could serve excluded files and change a file name.

## Bugs found

| Bug                                                                                              | Affected            |
| ------------------------------------------------------------------------------------------------ | ------------------- |
| **Excluded files are served.** An exclude pattern with the global flag skips every second match. | `fastifyFileRouter` |
| **A file name is changed.** The text `__LITERAL_DOT__` in a name becomes a dot in the URL.       | `fastifyFileRouter` |

### Excluded files are served and a file name is changed

**The contract.** The study's contract is on the function that joins paths. If a mount starts and ends with a slash and the route has no leading slash, [`buildUrl`](https://github.com/bhouston/fastify-file-router/blob/main/packages/fastify-file-router/src/routeRegistration.ts) must return `mount + routePath`.

```ts
/**
 * @ensures !mount.startsWith('/') || !mount.endsWith('/') || routePath.startsWith('/') || result === mount + routePath
 */
```

**The error.** A global exclusion pattern could let the second of two matching routes through. A filename containing the literal text `__LITERAL_DOT__` changed because the parser used that text as a temporary marker.

Joining `/api/` and `health` also produced `/api//health`. The documentation asks for a mount without a trailing slash, so we do not count this as a bug.

**The correct behavior.** Every matching file is excluded and the name is kept. The verified join returns `/api/health`. The [regression tests](https://github.com/bhouston/fastify-file-router/pull/112/files) also check that each route starts with an independent pattern match and that literal filename text survives parsing.

## An internal check of HTTP methods

The internal `toHttpMethod` helper used a filename parser to validate a method. That let `get.ts` and `post.foo` through as if they were HTTP verbs.

The router never passes such a name, so users cannot reach the error. The [fix and regression tests](https://github.com/bhouston/fastify-file-router/pull/118/files) require a match against a complete method name. The imported Fastify method type still prevents a proof of the helper.

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/fastify-file-router/pull/114/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/fastify-file-router`. GitHub Actions checks pull requests.

The [study contracts](https://github.com/bhouston/fastify-file-router/tree/main/packages/fastify-file-router/src) check the component prefix of schema errors and require an empty list of path segments to stay empty when merging literal dots.

## Run it yourself

```sh
git clone https://github.com/bhouston/fastify-file-router.git
cd fastify-file-router
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 9 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The contracts cover path construction. Registration also depends on the files on disk and the Fastify instance. Checking the route patterns requires tracking exported regular expressions across modules ([#1415](https://github.com/bhouston/verifyscript/issues/1415)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 4 of the 9 contracts allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 2 allow more than one result for some input. The review gives no answer for the other 3.
