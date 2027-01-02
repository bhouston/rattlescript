---
title: Formal Verification of Koa
sidebar_label: Koa
---

# Formal Verification of Koa

[Koa](https://github.com/koajs/koa) provides HTTP request and response objects. We used VerifyScript to formally check contracts on **13 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/koa.git
cd koa
npm ci
npm run verify
```

## Example contract

### Header values

The [request object](https://github.com/bhouston/koa/blob/verifyscript-case-study/src/request.ts) lowercases the first nonempty forwarded protocol before choosing a scheme. We extracted that final decision into [`forwardedProtocol`](https://github.com/bhouston/koa/blob/verifyscript-case-study/src/header-values.ts).

```ts
/**
 * @ensures result === 'http' || result === 'https'
 * @ensures (result === 'https') === (normalized === 'https')
 */
```

Only the normalized value `https` selects HTTPS. Missing and unrecognized values select HTTP. The proof starts after header selection and normalization, so it says nothing about which proxies to trust.

The same module contains two more checks. The extracted `searchValue` returns `null` for an empty query and prefixes every other string with `?`. We moved `getMediaType` out of [the utility module](https://github.com/bhouston/koa/blob/verifyscript-case-study/src/utils.ts) and replaced a limited `split` with a search for the first semicolon and a slice. VerifyScript checks that a missing input gives the empty string, the output is a prefix for any string, and `text/html; charset=utf-8` yields `text/html`.

## Bugs found

We found no bugs.

## Why coverage stops here

The request and response checks concern decisions extracted from larger methods. For example, `parseContentLength` accepts `'0'` and rejects selected empty, negative and decimal inputs. The full response path also invokes callbacks with access to the surrounding context ([#491](https://github.com/bhouston/verifyscript/issues/491)).
