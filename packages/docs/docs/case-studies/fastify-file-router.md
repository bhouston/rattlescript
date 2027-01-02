---
title: Formal Verification of fastify-file-router
sidebar_label: fastify-file-router
---

# Formal Verification of fastify-file-router

[fastify-file-router](https://github.com/bhouston/fastify-file-router) registers Fastify routes from files and directories, so a file’s location determines the URL of its handler. We used VerifyScript to formally check contracts on **9 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/fastify-file-router.git
cd fastify-file-router
pnpm install --frozen-lockfile
pnpm verify
```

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

## Why coverage stops here

Registration reads files, imports route modules and passes callbacks to a Fastify server ([#491](https://github.com/bhouston/verifyscript/issues/491)). A path construction proof says nothing about which files exist on disk. Schema extraction also requires reading properties of values narrowed from `unknown` ([#2460](https://github.com/bhouston/verifyscript/issues/2460)).
