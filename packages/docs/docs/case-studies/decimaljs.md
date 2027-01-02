---
title: Formal Verification of decimal.js
sidebar_label: decimal.js
---

# Formal Verification of decimal.js

[decimal.js](https://github.com/MikeMcl/decimal.js) is a library for decimal numbers of any precision, with square roots, logarithms and trigonometric functions. We used VerifyScript to formally check contracts on **41 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/decimal.js.git
cd decimal.js
npm install
npm run verify
```

## Example contract

Every rounded result of decimal.js depends on [`shouldRoundUp`](https://github.com/bhouston/decimal.js/blob/verifyscript-case-study/decimal.mjs). It has the rounding digit, whether other digits follow it, and one of nine rounding modes. The contract states each mode as the documentation describes it. In the modes 4 to 8, only an exact tie depends on the mode.

```js
/**
 * Return true if the magnitude of a value is to be rounded up. `rd` is its rounding digit, `half` is
 * half the base, `hasMore` is whether there are non-zero digits after the rounding digit, `isOddBefore`
 * is whether the digit before the rounding digit is odd, and `rm` is the rounding mode.
 *
 * @param {int} rd
 * @param {int} half
 * @param {boolean} hasMore
 * @param {boolean} isOddBefore
 * @param {int} rm
 * @param {boolean} isNeg
 * @returns {boolean}
 * @requires half === 1 || half === 4 || half === 5 || half === 8
 * @requires 0 <= rd && rd < 2 * half && 0 <= rm && rm <= 8
 * @ensures exact: implies(rd === 0 && !hasMore, !result)
 * @ensures up: implies(rm === 0, result === (rd > 0 || hasMore))
 * @ensures down: implies(rm === 1, !result)
 * @ensures ceil: implies(rm === 2, result === (!isNeg && (rd > 0 || hasMore)))
 * @ensures floor: implies(rm === 3, result === (isNeg && (rd > 0 || hasMore)))
 * @ensures nearestAbove: implies(rm >= 4 && (rd > half || rd === half && hasMore), result)
 * @ensures nearestBelow: implies(rm >= 4 && rd < half, !result)
 * @ensures tie: implies(rm >= 4 && rd === half && !hasMore, result === (rm === 4 || rm === 6 && isOddBefore || rm === 7 && !isNeg || rm === 8 && isNeg))
 */
function shouldRoundUp(rd, half, hasMore, isOddBefore, rm, isNeg) {
  return rm < 4
    ? (rd > 0 || hasMore) && (rm === 0 || rm === (isNeg ? 3 : 2))
    : rd > half || (rd === half && (rm === 4 || hasMore || (rm === 6 && isOddBefore) || rm === (isNeg ? 8 : 7)));
}
```

## Bugs found

We found no bugs.

## Why coverage stops here

The library publishes two versions of the same implementation. Most arithmetic runs in functions assigned to the prototype. The helper proofs leave the nested functions and captured state in `divide` unchecked ([#491](https://github.com/bhouston/verifyscript/issues/491)).
