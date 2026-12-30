---
title: Verifying Fastify with VerifyScript
sidebar_label: Fastify
---

# Verifying Fastify with VerifyScript

[Fastify](https://github.com/fastify/fastify) builds HTTP routes from plugins. We checked how it joins route prefixes, selects a forwarded header value and detects a closed HTTP/2 stream. We verified **18 of 533 functions and methods** on the study branch.

## Bugs found

We found no bugs.

## Fractional status codes

A natural contract for [the reply status check](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/reply.js) is `@ensures implies(result, Number.isInteger(statusCode))`. Trying it produced a counterexample at 208.00000000000023. The implementation checks the range but accepts fractions. The fork records that 200.5 passes.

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

## Joining route prefixes

The [plugin loader](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/plugin-override.js) joins two strings. An empty plugin prefix leaves the parent path alone. The result always starts with the parent prefix. If the child is nonempty and neither side supplies a slash at the join, the loader inserts one.

```js
// @ensures implies(pluginPrefix !== "" && !instancePrefix.endsWith("/") && !pluginPrefix.startsWith("/"), result === instancePrefix + "/" + pluginPrefix)
```

For example, mounting `users` under `/api` yields `/api/users`. These properties allow repeated slashes already present inside either string.

## Request and response checks

- [`getLastEntryInMultiHeaderValue`](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/request.js) returns a string no longer than the input. For headers without a comma it returns the trimmed input. The proof leaves the exact text of the last field open for comma-separated headers.
- [`isHttp2ResponseClosed`](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/reply.js) returns false for a missing stream and otherwise reports its boolean `closed` flag. This assumes a stable response record. It leaves the timing of stream events and cleanup unchecked.

The hostname check assumes nonempty input. It preserves a prefix and keeps both brackets in `[::1]:8080`. The HTTP/2 check also distinguishes a missing raw request from one reporting HTTP major version 2. The body checks cover informational responses, 204, 205, 304 and the separate decision to allow a zero length before method and trailer checks.

## Configuration and error handling

- [Route checks](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/route.js) require positive integer body limits and restrict handler timeouts to integers from 1 to 2,147,483,647. Another check covers the decision to add a trailing slash route.
- [Serialization checks](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/schemas.js) restrict media wildcards to `*/*` on responses and check which successful statuses require a serializer in fail-closed mode.
- [Error selection](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/error-status.js) gives an in-range `statusCode` priority over `status` when both fields are integers. The [existing response fallback](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/error-handler.js) preserves integer error codes in the range 400 through 599 and otherwise selects 500.
- The [request ID counter](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/req-id-gen-factory.js) stays in its 31-bit range and wraps at its upper limit. The [server log helpers](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/server.js) preserve the address and select the expected HTTP or HTTPS prefix.

## Scope and limits

We scanned the production tree and tried isolated checks on 200 unannotated declarations and class methods. These probes test syntax and dependencies with placeholder types. They contribute no proofs to the count. Five checked functions existed in the original code. We extracted thirteen helpers from their callers. For example, checking `now` in `lib/logger-factory.js` in isolation leaves the CommonJS binding for `performance` unresolved. The server's plugin lifecycle and socket callbacks remain unchecked. All 239 tests in nine selected Fastify test files passed.

The caller checks for a missing error before passing it to `chooseErrorStatus`. On a required record, `err?.statusCode` reads the same field as `err.statusCode`. A missing error still needs a separate case.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 12 of the 18 contracts allow only one result for each permitted input. Another 6 allow more than one result for some input.

## Run it yourself

From the root of the [Fastify study branch](https://github.com/bhouston/fastify/tree/verifyscript-contracts), run the VerifyScript CLI.

```sh
vsc check --isolated --safe-integer lib/plugin-override.js lib/request.js lib/reply.js lib/server.js lib/route.js lib/schemas.js lib/error-handler.js lib/error-status.js lib/req-id-gen-factory.js
```
