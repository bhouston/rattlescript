---
title: Formal Verification of Fastify
sidebar_label: Fastify
---

# Formal Verification of Fastify

[Fastify](https://github.com/fastify/fastify) builds HTTP routes from plugins. We used VerifyScript to formally check contracts on **20 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/fastify.git
cd fastify
npm ci
npm run verify
```

## Example contract

### Joining route prefixes

The [plugin loader](https://github.com/bhouston/fastify/blob/verifyscript-case-study/lib/plugin-override.js) joins two strings. An empty plugin prefix leaves the parent path alone. The result always starts with the parent prefix. If the child is nonempty and neither side supplies a slash at the join, the loader inserts one.

```js
// @ensures implies(pluginPrefix !== "" && !instancePrefix.endsWith("/") && !pluginPrefix.startsWith("/"), result === instancePrefix + "/" + pluginPrefix)
```

For example, mounting `users` under `/api` yields `/api/users`. These properties allow repeated slashes already present inside either string.

## Bugs found

We found no bugs.

## Fractional status codes

A natural contract for [the reply status check](https://github.com/bhouston/fastify/blob/verifyscript-case-study/lib/reply.js) is `@ensures implies(result, Number.isInteger(statusCode))`. Trying it produced a counterexample at 208.00000000000023. The implementation checks the range but accepts fractions. The fork records that 200.5 passes.

With Fastify's dependencies installed, the following Node example works on both the original source and the study branch.

```js
const app = require('./')();
app.get('/', (request, reply) => {
  reply.code(200.5);
  return String(reply.statusCode);
});
app
  .inject('/')
  .then((response) => {
    console.log(response.statusCode, response.body); // 200 200.5
  })
  .finally(() => app.close());
```

The handler sees 200.5 while the injected response reports 200. Fastify's [own tests](https://github.com/fastify/fastify/blob/main/test/reply-code.test.js) expect a fractional code to be accepted and truncated, so we do not count this as a bug.

## Why coverage stops here

The plugin lifecycle and socket callbacks sit outside the helper proofs. For example, `writeChunk` and `hookIterator` rely on functions supplied by their enclosing request handlers ([#491](https://github.com/bhouston/verifyscript/issues/491)). The caller of `chooseErrorStatus` must first handle a missing error.
