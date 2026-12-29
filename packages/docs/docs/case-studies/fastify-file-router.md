---
title: Verifying fastify-file-router with VerifyScript
sidebar_label: fastify-file-router
---

# Verifying fastify-file-router with VerifyScript

[fastify-file-router](https://github.com/bhouston/fastify-file-router) registers Fastify routes from files and directories. A file’s location determines the URL where Fastify serves its handler.

We added and verified contracts on **8 of 30 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/fastify-file-router`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/fastify-file-router/pull/114/files) for the implementation.

## Bugs found

**Contract.** If a mount starts and ends with a slash and the route has no leading slash, [`buildUrl`](https://github.com/bhouston/fastify-file-router/blob/main/packages/fastify-file-router/src/routeRegistration.ts) must return `mount + routePath`.

```ts
/**
 * @ensures !mount.startsWith('/') || !mount.endsWith('/') || routePath.startsWith('/') || result === mount + routePath
 */
```

**Error.** Joining `/api/` and `health` produced `/api//health`. A global exclusion pattern could let the second of two matching routes through. A filename containing the literal text `__LITERAL_DOT__` changed because the parser used that text as a temporary marker.

**Correction.** The verified join returns `/api/health`. The [regression tests](https://github.com/bhouston/fastify-file-router/pull/112/files) also check that each route starts with an independent pattern match and literal filename text survives parsing.

### Filenames accepted as HTTP methods

The internal `toHttpMethod` helper used a filename parser to validate a method. That let `get.ts` and `post.foo` through as if they were HTTP verbs. The [fix and regression tests](https://github.com/bhouston/fastify-file-router/pull/118/files) require a match against a complete method name. We reproduced this at the helper boundary. The imported Fastify method type still prevents a proof of the helper.

## Limits to further coverage

The contracts cover path construction. Registration also depends on the files on disk and the Fastify instance.
