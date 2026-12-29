---
title: Verifying fastify-file-router with VerifyScript
sidebar_label: fastify-file-router
---

# Verifying fastify-file-router with VerifyScript

[fastify-file-router](https://github.com/bhouston/fastify-file-router) registers Fastify routes from files and directories, so a file’s location determines the URL of its handler. We verified contracts on **9 of 30 functions** and found that the router mishandled mount paths, exclusions and HTTP method names.

## Bugs found

### A mount path gains a double slash

**The contract.** If a mount starts and ends with a slash and the route has no leading slash, [`buildUrl`](https://github.com/bhouston/fastify-file-router/blob/main/packages/fastify-file-router/src/routeRegistration.ts) must return `mount + routePath`.

```ts
/**
 * @ensures !mount.startsWith('/') || !mount.endsWith('/') || routePath.startsWith('/') || result === mount + routePath
 */
```

**The error.** Joining `/api/` and `health` produced `/api//health`. A global exclusion pattern could let the second of two matching routes through. A filename containing the literal text `__LITERAL_DOT__` changed because the parser used that text as a temporary marker.

**The correct behavior.** The verified join returns `/api/health`. The [regression tests](https://github.com/bhouston/fastify-file-router/pull/112/files) also check that each route starts with an independent pattern match and that literal filename text survives parsing.

### Filenames accepted as HTTP methods

**The error.** The internal `toHttpMethod` helper used a filename parser to validate a method. That let `get.ts` and `post.foo` through as if they were HTTP verbs.

**The correct behavior.** The [fix and regression tests](https://github.com/bhouston/fastify-file-router/pull/118/files) require a match against a complete method name. The imported Fastify method type still prevents a proof of the helper.

## How it was integrated

We wrote the [contracts](https://github.com/bhouston/fastify-file-router/pull/114/files) in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/fastify-file-router`. GitHub Actions checks pull requests.

The [study contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/fastify-file-router) check the component prefix of schema errors and require an empty list of path segments to stay empty when merging literal dots.

## Run it yourself

Use the [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) to reproduce the full study. The upstream checks run as follows.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## Limits to further coverage

The contracts cover path construction. Registration also depends on the files on disk and the Fastify instance. Checking the route patterns requires tracking exported regular expressions across modules ([#1415](https://github.com/bhouston/verifyscript/issues/1415)).
