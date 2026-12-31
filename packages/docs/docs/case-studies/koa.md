---
title: Verifying Koa with VerifyScript
sidebar_label: Koa
---

# Verifying Koa with VerifyScript

[Koa](https://github.com/koajs/koa) provides HTTP request and response objects. We checked how it selects a protocol behind a proxy, formats a query and extracts a media type. We verified **13 of 174 functions and methods** on the study branch.

## Bugs found

We found no bugs.

## Header values

The [request object](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/request.ts) lowercases the first nonempty forwarded protocol before choosing a scheme. We extracted that final decision into [`forwardedProtocol`](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/header-values.ts).

```ts
/**
 * @ensures result === 'http' || result === 'https'
 * @ensures (result === 'https') === (normalized === 'https')
 */
```

Only the normalized value `https` selects HTTPS. Missing and unrecognized values select HTTP. The proof starts after header selection and normalization, so it says nothing about which proxies to trust.

The same module contains two more checks. The extracted `searchValue` returns `null` for an empty query and prefixes every other string with `?`. We moved `getMediaType` out of [the utility module](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/utils.ts) and replaced a limited `split` with a search for the first semicolon and a slice. VerifyScript checks that a missing input gives the empty string, the output is a prefix for any string, and `text/html; charset=utf-8` yields `text/html`.

## Hosts, caching and response headers

The [header helpers](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/header-values.ts) strip a trailing dot from a hostname and remove the outer characters from bracketed IP candidates. The latter assumes a nonempty domain and leaves IP validation to Node. For non-IPv6 hosts, `hostWithoutPort` preserves a prefix, leaves colon-free strings unchanged and maps `example.org:8080` to `example.org`. We used the first colon index in place of a limited split.

Freshness checks admit only GET and HEAD with a 2xx or 304 response. Other contracts cover origin construction, the numeric status range and redirect text. The [response setter](https://github.com/bhouston/koa/blob/verifyscript-contracts/src/response.ts) preserves ETags that start with a quote or `W/"` and quotes other values. We moved two regular expressions into the helper module so their bindings stay private.

## Scope and limits

We moved one existing helper and extracted twelve decisions from the request and response objects. A project-wide probe with `vsc check --all src/*.ts` after installing dependencies also reaches the server's top-level setup, stream methods and generic record access. These remain outside the checked module. For `parseContentLength`, the proof rejects empty, negative and decimal examples and accepts `'0'`. When the input is known to be `'0'`, the [radix-ten parsing check](https://github.com/bhouston/verifyscript/blob/main/tests/query-strings.test.ts) also proves that `Number.parseInt` returns zero.

The verifier cannot handle a limit argument to `split` in this code. The proof covers the rewritten implementation. We also ran Koa's 396 request and response unit tests on the fork, and all passed.

Keeping the two regex bindings private avoids the [exported pattern limitation](https://github.com/bhouston/verifyscript/issues/1415).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 9 of the 13 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 4 allow more than one result for some input.

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/koa.git
cd koa
npm ci
npm run verify
```

The check verifies 13 functions. Last checked with VerifyScript 0.0.24.
