---
title: Verifying Express with VerifyScript
sidebar_label: Express
---

# Verifying Express with VerifyScript

[Express](https://github.com/expressjs/express) routes HTTP requests. We extracted fifteen decisions from its requests, responses, view engines and utilities. We verified **15 of 124 functions and methods** on the study branch.

## Bugs found

We found no bugs.

## When can a response be fresh?

The [request getters](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/request.js) check the method and status before comparing cache validators. The first check accepts exactly `GET`, `HEAD` and `QUERY`. The second accepts every integer from 200 through 299 and the single status 304.

```js
/**
 * @param {int} status
 * @returns {boolean}
 * @ensures result === ((status >= 200 && status <= 299) || status === 304)
 */
function allowsFreshResponse(status) {
  return (status >= 200 && status < 300) || status === 304;
}
```

In the [response setter](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/response.js), `isInvalidStatus` rejects exactly the integers outside 100 through 999. The setter checks integrality separately.

## Header parsing

For a forwarded protocol without a comma, `firstProtocol` returns the trimmed header. Given a nonempty host, `hostnameFromHost` returns a prefix of the input and preserves the IPv6 brackets in `[::1]:8080`, yielding `[::1]`. The caller already returns early for an empty host. Omitting that assumption exposed an out-of-bounds read of `host[0]` in the isolated check.

For forwarded hosts with a comma, the output length cannot exceed the position of the first comma. We also checked protocol selection from socket encryption and examples of the XMLHttpRequest marker.

## Response and utility checks

- The [response helpers](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/response.js) strip entity headers for 204 and 304, distinguish extension lookups from explicit MIME types and use direct string measurement only below 1,000 code units with ETag generation off. For cookie lifetimes within one day in either direction, the rounded seconds remain within that range. A delay of -1 millisecond rounds down to -1 second.
- A [nonempty template extension](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/application.js) keeps its leading dot or gains one. The [utility checks](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/utils.js) cover nonnegative proxy hop indices and a delimiter calculation that stays within the header length and returns the length when there is no delimiter.

## Scope and limits

We scanned every production function and probed eleven unannotated declarations in isolation. Most of the original code lives in getters, handlers and prototype assignments. For example, `parseExtendedQueryString` depends on an external `qs.parse` binding. The check uses safe-integer arithmetic for string positions and binary64 for cookie lifetimes. Proxy trust, multi-value protocol parsing and the external freshness comparison remain outside the proofs. All 1,194 tests in `test/*.js` passed in a checkout outside a hidden directory.

For `forwardedHost`, the study checks length bounds. The [prefix property](https://github.com/bhouston/verifyscript/blob/main/tests/query-strings.test.ts) also follows when the input has a comma. Taking the substring before it and trimming only the end preserves a prefix, even when the first field is empty. Trimming the start would lose the leading space in `" host,proxy"`.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 10 of the 15 contracts allow only one result for each permitted input, and 2 of these repeat the body of the function. Another 5 allow more than one result for some input.

## Run it yourself

From the root of the [Express study branch](https://github.com/bhouston/express/tree/verifyscript-contracts), run the VerifyScript CLI.

```sh
vsc check --isolated --safe-integer lib/request.js lib/response.js lib/application.js lib/utils.js
```
