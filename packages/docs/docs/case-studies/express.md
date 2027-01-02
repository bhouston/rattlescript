---
title: Formal Verification of Express
sidebar_label: Express
---

# Formal Verification of Express

[Express](https://github.com/expressjs/express) routes HTTP requests. We extracted fifteen decisions from its requests, responses, view engines and utilities. We verified **15 of 124 functions and methods** on the study branch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 15 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                15 |                 8 |              2 |     5 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/express.git
cd express
npm ci
npm run verify
```

The batch review reproduced all 15 contract proofs.

## Example contract

### When can a response be fresh?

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

## Bugs found

We found no bugs.

## Header parsing

For a forwarded protocol without a comma, `firstProtocol` returns the trimmed header. Given a nonempty host, `hostnameFromHost` returns a prefix of the input and preserves the IPv6 brackets in `[::1]:8080`, yielding `[::1]`. The caller already returns early for an empty host. Omitting that assumption exposed an out-of-bounds read of `host[0]` in the isolated check.

For forwarded hosts with a comma, the output length cannot exceed the position of the first comma. We also checked protocol selection from socket encryption and examples of the XMLHttpRequest marker.

## Response and utility checks

- The [response helpers](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/response.js) strip entity headers for 204 and 304, distinguish extension lookups from explicit MIME types and use direct string measurement only below 1,000 code units with ETag generation off. For cookie lifetimes within one day in either direction, the rounded seconds remain within that range. A delay of -1 millisecond rounds down to -1 second.
- A [nonempty template extension](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/application.js) keeps its leading dot or gains one. The [utility checks](https://github.com/bhouston/express/blob/verifyscript-contracts/lib/utils.js) cover nonnegative proxy hop indices and a delimiter calculation that stays within the header length and returns the length when there is no delimiter.

## Why coverage stops here

Express builds the application, the request and the response from plain objects and assigns methods to them. These methods find their object through `this`. VerifyScript supports `this` in classes only, by design, so half of the unverified functions would need classes first. After that, support for classes that extend a class of Node.js and for closures would extend coverage the most.

The table lists all 109 functions that are not verified. Some have more than one blocker, and the table counts them once. For the functions that `lib/utils.js` assigns to `exports`, it names the blocker that is left when they are declarations. The total covers `lib` and `index.js`, and includes functions inside other functions.

| Limitation                                                                                                           | Functions | Example             | Issue                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------- | --------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods and getters of the application, the request and the response, which use `this` and are assigned to an object | 56        | `res.status`        | On purpose: [functions assigned to a field](../supported/older-javascript.md#functions-assigned-to-a-field), [`this` outside a class](../supported/older-javascript.md#this-outside-a-class). Classes for the request and the response would also need [#2603](https://github.com/bhouston/verifyscript/issues/2603) |
| Functions inside another function, and callbacks                                                                     | 34        | `onaborted`         | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                           |
| A function as a result, or as a parameter whose calls change something                                               | 6         | `compileTrust`      | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                          |
| A class that is written as a function with methods on its prototype                                                  | 4         | `View.lookup`       | [On purpose](../supported/older-javascript.md#methods-on-a-prototype)                                                                                                                                                                                                                                                |
| Results of packages and of the file functions of Node.js, which have no contract                                     | 4         | `normalizeType`     | By design for [packages](../contracts.md#contracts-of-packages), [#1422](https://github.com/bhouston/verifyscript/issues/1422) for files                                                                                                                                                                             |
| Objects that get their prototype or a getter at run time                                                             | 2         | `createApplication` | [On purpose](../supported/older-javascript.md#changing-the-prototype-of-an-object) for the prototype, [#2855](https://github.com/bhouston/verifyscript/issues/2855) for `Object.defineProperty`                                                                                                                      |
| Changing a field of a new object, and writing to a dictionary in a field                                             | 1         | `acceptParams`      | [#2810](https://github.com/bhouston/verifyscript/issues/2810), [#2856](https://github.com/bhouston/verifyscript/issues/2856)                                                                                                                                                                                         |
| A function with a name as the callback of `map`, and a callback that calls another function                          | 1         | `normalizeTypes`    | [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2638](https://github.com/bhouston/verifyscript/issues/2638)                                                                                                                          |
| `JSON.stringify` of an unknown value, with a replacer or with spaces, and a `replace` callback with a `switch`       | 1         | `stringify`         | [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2857](https://github.com/bhouston/verifyscript/issues/2857)                                                                                                                                                                                         |

## Scope

The check uses safe-integer arithmetic for string positions and binary64 for cookie lifetimes. Proxy trust, multi-value protocol parsing and the external freshness comparison remain outside the proofs. All 1,194 tests in `test/*.js` passed in a checkout outside a hidden directory.

For `forwardedHost`, the study checks length bounds. The [prefix property](https://github.com/bhouston/verifyscript/blob/main/tests/query-strings.test.ts) also follows when the input has a comma. Taking the substring before it and trimming only the end preserves a prefix, even when the first field is empty. Trimming the start would lose the leading space in `" host,proxy"`.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 10 of the 15 contracts allow only one result for each permitted input, and 2 of these repeat the body of the function. Another 5 allow more than one result for some input.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 15 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
