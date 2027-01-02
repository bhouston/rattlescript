---
title: Formal Verification of Fastify
sidebar_label: Fastify
---

# Formal Verification of Fastify

[Fastify](https://github.com/fastify/fastify) builds HTTP routes from plugins. We checked how it joins route prefixes, selects a forwarded header value and detects a closed HTTP/2 stream. We verified **20 of 533 functions and methods** on the study branch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 20 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                20 |                13 |              1 |     6 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/fastify.git
cd fastify
npm ci
npm run verify
```

The batch review reproduced all 20 contract proofs.

## Example contract

### Joining route prefixes

The [plugin loader](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/plugin-override.js) joins two strings. An empty plugin prefix leaves the parent path alone. The result always starts with the parent prefix. If the child is nonempty and neither side supplies a slash at the join, the loader inserts one.

```js
// @ensures implies(pluginPrefix !== "" && !instancePrefix.endsWith("/") && !pluginPrefix.startsWith("/"), result === instancePrefix + "/" + pluginPrefix)
```

For example, mounting `users` under `/api` yields `/api/users`. These properties allow repeated slashes already present inside either string.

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

## Request and response checks

- [`getLastEntryInMultiHeaderValue`](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/request.js) returns a string no longer than the input. For headers without a comma it returns the trimmed input. The proof leaves the exact text of the last field open for comma-separated headers.
- [`isHttp2ResponseClosed`](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/reply.js) returns false for a missing stream and otherwise reports its boolean `closed` flag. This assumes a stable response record. It leaves the timing of stream events and cleanup unchecked.

The hostname check assumes nonempty input. It preserves a prefix and keeps both brackets in `[::1]:8080`. The HTTP/2 check also distinguishes a missing raw request from one reporting HTTP major version 2. The body checks cover informational responses, 204, 205, 304 and the separate decision to allow a zero length before method and trailer checks.

## Configuration and error handling

- [Route checks](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/route.js) require positive integer body limits and restrict handler timeouts to integers from 1 to 2,147,483,647. Another check covers the decision to add a trailing slash route.
- [Serialization checks](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/schemas.js) restrict media wildcards to `*/*` on responses and check which successful statuses require a serializer in fail-closed mode.
- [Error selection](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/error-status.js) gives an in-range `statusCode` priority over `status` when both fields are integers. The [existing response fallback](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/error-handler.js) preserves integer error codes in the range 400 through 599 and otherwise selects 500.
- The [request ID counter](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/req-id-gen-factory.js) stays in its 31-bit range and wraps at its upper limit. The [server log helpers](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/server.js) preserve the address and select the expected HTTP or HTTPS prefix.
- The [decorator lookup](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/decorate.js) finds a name exactly when a declared property has it. The contract covers names that are text, although Fastify also accepts symbols. The [response serializer of the logger](https://github.com/bhouston/fastify/blob/verifyscript-contracts/lib/logger-pino.js) keeps the status code.

## Why coverage stops here

Almost half of the functions of Fastify are inside another function, and support for closures would extend coverage the most. Replies and requests are constructor functions with methods on a prototype, and server methods use `this`. VerifyScript supports `this` in classes only, by design, so these functions would need classes first. Fastify also keeps its internal state in fields that are named by a symbol, which contracts cannot read.

All files are CommonJS modules. The check runs in isolated mode, which accepts these files but [does not follow `require`](../supported/older-javascript.md#commonjs), also by design. A function that uses an imported name needs `import` first. For these functions the table names the blocker that is left after that change.

The table lists all 513 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `lib` and `fastify.js` without constructors of classes, and includes functions inside other functions.

| Limitation                                                                                                              | Functions | Example                       | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                        | 239       | `writeChunk`                  | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                              |
| Methods and getters that are added to the prototype of a reply, a request, a content type parser, hooks or schemas      | 64        | `Reply.send`                  | [On purpose](../supported/older-javascript.md#methods-on-a-prototype)                                                                                                                                                                                                                                                                                                                    |
| Fields that are named by a symbol, as in `reply[kRouteContext]`                                                         | 51        | `onSendHook`                  | [#2862](https://github.com/bhouston/verifyscript/issues/2862), and [#2750](https://github.com/bhouston/verifyscript/issues/2750) for unknown values                                                                                                                                                                                                                                      |
| `this` outside a class, constructor functions included                                                                  | 35        | `decorateReply`               | [On purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                                                                                                                                                      |
| Calls of a function that belongs to an object parameter or to a field of the class, as in `reply.log.warn(text)`        | 30        | `LogController.streamError`   | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2559](https://github.com/bhouston/verifyscript/issues/2559), [#2608](https://github.com/bhouston/verifyscript/issues/2608)                                                                                                                                                                                                |
| Errors and warnings whose class or function is the result of a call, such as `createError(...)`                         | 22        | `validateBodyLimitOption`     | [#2863](https://github.com/bhouston/verifyscript/issues/2863)                                                                                                                                                                                                                                                                                                                            |
| A function as a parameter, a result or an array element, and the type `Function`                                        | 22        | `hookIterator`                | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2695](https://github.com/bhouston/verifyscript/issues/2695), [#2696](https://github.com/bhouston/verifyscript/issues/2696)                                                                                                                                                                                                |
| Methods of `ContentType`, which has a member named by `Symbol.toStringTag`, and functions that create an instance of it | 12        | `ContentType.toString`        | [#2594](https://github.com/bhouston/verifyscript/issues/2594), [#2604](https://github.com/bhouston/verifyscript/issues/2604)                                                                                                                                                                                                                                                             |
| Fields and keys of a value whose type is not known                                                                      | 8         | `lowerCaseHeadersSchema`      | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2750](https://github.com/bhouston/verifyscript/issues/2750)                                                                                                                                                                                                                                                             |
| Controllers with a field that holds a function or a parent controller, and `Object.assign` in a method                  | 8         | `LogController.isLogDisabled` | [#2194](https://github.com/bhouston/verifyscript/issues/2194), [#2615](https://github.com/bhouston/verifyscript/issues/2615), [#2864](https://github.com/bhouston/verifyscript/issues/2864)                                                                                                                                                                                              |
| Objects that are linked to a parent, changed and returned, used as a table, or have a field name with a hyphen          | 4         | `appendStackTrace`            | [#2194](https://github.com/bhouston/verifyscript/issues/2194), [#2360](https://github.com/bhouston/verifyscript/issues/2360), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2672](https://github.com/bhouston/verifyscript/issues/2672), [#2865](https://github.com/bhouston/verifyscript/issues/2865), [#2866](https://github.com/bhouston/verifyscript/issues/2866) |
| Built-in objects of Node.js: `performance.now`, `Buffer.from`, `http.createServer` and `os.networkInterfaces`           | 4         | `now`                         | [#2713](https://github.com/bhouston/verifyscript/issues/2713), [#2868](https://github.com/bhouston/verifyscript/issues/2868), by design for [functions without a contract](../contracts.md#contracts-of-packages)                                                                                                                                                                        |
| `then` of a promise parameter                                                                                           | 4         | `validateAsyncBody`           | [#2867](https://github.com/bhouston/verifyscript/issues/2867)                                                                                                                                                                                                                                                                                                                            |
| Changing or reading the prototype of an object                                                                          | 3         | `buildErrorHandler`           | [On purpose](../supported/older-javascript.md#changing-the-prototype-of-an-object)                                                                                                                                                                                                                                                                                                       |
| Calls of a function that is not verified for one of the other reasons                                                   | 3         | `serialize`                   | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                              |
| Functions with nothing to state, because they do nothing                                                                | 3         | `noop`                        | Not a limitation                                                                                                                                                                                                                                                                                                                                                                         |
| A function that is called at once at the top level of a file, in the generated error serializer                         | 1         | a function without a name     | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                            |

## Scope

Seven checked functions exist in the original code. We extracted the other thirteen from their callers. The plugin lifecycle and the socket callbacks of the server remain outside the proofs. All 239 tests in nine selected Fastify test files passed.

The caller checks for a missing error before passing it to `chooseErrorStatus`. On a required record, `err?.statusCode` reads the same field as `err.statusCode`. A missing error still needs a separate case.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 13 of the 20 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 6 allow more than one result for some input. The review gives no answer for the other one.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 20 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
