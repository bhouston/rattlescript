---
title: Formal Verification of Koa
sidebar_label: Koa
---

# Formal Verification of Koa

[Koa](https://github.com/koajs/koa) provides HTTP request and response objects. We checked how it selects a protocol behind a proxy, formats a query and extracts a media type. We verified **13 of 174 functions and methods** on the study branch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 13 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   12 |                 1 |                 5 |              4 |     4 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/koa.git
cd koa
npm ci
npm run verify
```

The batch review reproduced all 13 contract proofs.

## Example contract

### Header values

The [request object](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/request.ts) lowercases the first nonempty forwarded protocol before choosing a scheme. We extracted that final decision into [`forwardedProtocol`](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/header-values.ts).

```ts
/**
 * @ensures result === 'http' || result === 'https'
 * @ensures (result === 'https') === (normalized === 'https')
 */
```

Only the normalized value `https` selects HTTPS. Missing and unrecognized values select HTTP. The proof starts after header selection and normalization, so it says nothing about which proxies to trust.

The same module contains two more checks. The extracted `searchValue` returns `null` for an empty query and prefixes every other string with `?`. We moved `getMediaType` out of [the utility module](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/utils.ts) and replaced a limited `split` with a search for the first semicolon and a slice. VerifyScript checks that a missing input gives the empty string, the output is a prefix for any string, and `text/html; charset=utf-8` yields `text/html`.

## Bugs found

We found no bugs.

## Hosts, caching and response headers

The [header helpers](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/header-values.ts) strip a trailing dot from a hostname and remove the outer characters from bracketed IP candidates. The latter assumes a nonempty domain and leaves IP validation to Node. For non-IPv6 hosts, `hostWithoutPort` preserves a prefix, leaves colon-free strings unchanged and maps `example.org:8080` to `example.org`. We used the first colon index in place of a limited split.

Freshness checks admit only GET and HEAD with a 2xx or 304 response. Other contracts cover origin construction, the numeric status range and redirect text. The [response setter](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/response.ts) preserves ETags that start with a quote or `W/"` and quotes other values. We moved two regular expressions into the helper module so their bindings stay private.

## Why coverage stops here

The context, the request and the response of Koa are object literals. Their methods and accessors read each other through `this`, and every request gets objects that inherit from them. VerifyScript supports `this` in classes only, by design, so half of the unverified functions would need classes first. After that, support for closures and for the objects of Node.js would extend coverage the most.

The table lists all 161 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `src`, and includes functions inside other functions.

| Limitation                                                                                                                     | Functions | Example                     | Issue                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------ | --------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods and accessors of the context, the request and the response, which are object literals and use `this`                   | 79        | `request.host`              | [On purpose](../supported/functions.md#methods-of-a-constant-object)                                                                                                                                                                                                                                                    |
| Functions inside another function, and callbacks                                                                               | 34        | `handleResponse`            | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                              |
| A context, a request or a response as a parameter, with accessors and methods in its type and objects of Node.js in its fields | 15        | `setBodyHeaders`            | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2706](https://github.com/bhouston/verifyscript/issues/2706), [#2752](https://github.com/bhouston/verifyscript/issues/2752), [#2858](https://github.com/bhouston/verifyscript/issues/2858), [#2859](https://github.com/bhouston/verifyscript/issues/2859) |
| Methods of `Application`, which extends `EventEmitter` and has a member with a symbol as its name                              | 10        | `Application.use`           | [#2603](https://github.com/bhouston/verifyscript/issues/2603), [#2604](https://github.com/bhouston/verifyscript/issues/2604)                                                                                                                                                                                            |
| Streams, `AsyncLocalStorage`, `URLSearchParams` and other objects of Node.js and the web platform                              | 9         | `isStream`                  | [#2448](https://github.com/bhouston/verifyscript/issues/2448), [#2706](https://github.com/bhouston/verifyscript/issues/2706), [#2860](https://github.com/bhouston/verifyscript/issues/2860)                                                                                                                             |
| `typeof Response === 'function'` as the test whether a global class exists                                                     | 2         | `isFetchResponse`           | [#2861](https://github.com/bhouston/verifyscript/issues/2861)                                                                                                                                                                                                                                                           |
| Lists in a union: a text, a number or a list as a parameter, and a list as an element of a tuple                               | 2         | `normalizeHeader`           | [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2768](https://github.com/bhouston/verifyscript/issues/2768)                                                                                                                             |
| Results of packages and of `format` of `node:util`, which have no contract                                                     | 2         | `normalizeError`            | [By design](../contracts.md#contracts-of-packages)                                                                                                                                                                                                                                                                      |
| A function as a result                                                                                                         | 1         | `negotiate`                 | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                             |
| A result type that is calculated from type parameters                                                                          | 1         | `only`                      | [#2767](https://github.com/bhouston/verifyscript/issues/2767)                                                                                                                                                                                                                                                           |
| A dictionary whose values are texts or lists, `Object.hasOwn`, and `Object.defineProperty` on a parameter                      | 1         | `appendParsedValue`         | [#2617](https://github.com/bhouston/verifyscript/issues/2617), [#2699](https://github.com/bhouston/verifyscript/issues/2699), [#2855](https://github.com/bhouston/verifyscript/issues/2855)                                                                                                                             |
| `split` with a limit, and `trim` in an array callback                                                                          | 1         | `splitCommaSeparatedValues` | [#2790](https://github.com/bhouston/verifyscript/issues/2790), [#2845](https://github.com/bhouston/verifyscript/issues/2845)                                                                                                                                                                                            |
| A type that extends `Error` with more fields                                                                                   | 1         | `isHttpErrorLike`           | [#2618](https://github.com/bhouston/verifyscript/issues/2618), [#2776](https://github.com/bhouston/verifyscript/issues/2776)                                                                                                                                                                                            |
| An exported `Set`, which another file can change                                                                               | 1         | `stringifyValue`            | On purpose                                                                                                                                                                                                                                                                                                              |
| `Object.prototype.toString.call(value)`                                                                                        | 1         | `isNativeError`             | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                      |
| A function that never returns                                                                                                  | 1         | `context.throw`             | [#2728](https://github.com/bhouston/verifyscript/issues/2728)                                                                                                                                                                                                                                                           |

## Scope

We moved one existing helper and extracted twelve decisions from the request and response objects. For `parseContentLength`, the proof rejects empty, negative and decimal examples and accepts `'0'`. When the input is known to be `'0'`, the [radix-ten parsing check](https://github.com/bhouston/verifyscript/blob/main/tests/query-strings.test.ts) also proves that `Number.parseInt` returns zero.

The proofs of `getMediaType` and `hostWithoutPort` cover the rewritten code without a limited `split`. We also ran Koa's 396 request and response unit tests on the fork, and all passed.

The two regular expressions are private to the helper module. If they were exported, the check would need the option [`--closed-regex-imports`](../strings.md#name-a-regular-expression).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 9 of the 13 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 4 allow more than one result for some input.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 13 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 12 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
