---
title: Formal Verification of Express
sidebar_label: Express
---

# Formal Verification of Express

[Express](https://github.com/expressjs/express) routes HTTP requests. We used VerifyScript to formally check contracts on **15 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/express.git
cd express
npm ci
npm run verify
```

## Example contract

### When can a response be fresh?

The [request getters](https://github.com/bhouston/express/blob/verifyscript-case-study/lib/request.js) check the method and status before comparing cache validators. The first check accepts exactly `GET`, `HEAD` and `QUERY`. The second accepts every integer from 200 through 299 and the single status 304.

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

In the [response setter](https://github.com/bhouston/express/blob/verifyscript-case-study/lib/response.js), `isInvalidStatus` rejects exactly the integers outside 100 through 999. The setter checks integrality separately.

## Bugs found

We found no bugs.

## Why coverage stops here

The helpers use safe integers for string positions and binary64 numbers for cookie lifetimes. Proxy trust, multi-value protocol parsing and external freshness checks remain outside the proofs. Request handling also installs callbacks such as `onaborted` that depend on their enclosing scope ([#491](https://github.com/bhouston/verifyscript/issues/491)).
