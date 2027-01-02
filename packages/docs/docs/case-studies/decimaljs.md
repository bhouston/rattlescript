---
title: Formal Verification of decimal.js
sidebar_label: decimal.js
---

# Formal Verification of decimal.js

[decimal.js](https://github.com/MikeMcl/decimal.js) is a library for decimal numbers of any precision, with square roots, logarithms and trigonometric functions. We verified contracts on **41 of 210 functions and methods** and found no bugs.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 41 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                41 |                10 |              0 |    23 |         8 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/decimal.js.git
cd decimal.js
npm install
npm run verify
```

The batch review reproduced all 41 contract proofs.

## Example contract

Every rounded result of decimal.js depends on [`shouldRoundUp`](https://github.com/bhouston/decimal.js/blob/verifyscript-contracts/decimal.mjs). It has the rounding digit, whether other digits follow it, and one of nine rounding modes. The contract states each mode as the documentation describes it. In the modes 4 to 8, only an exact tie depends on the mode.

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

decimal.js is written in the style from before JavaScript classes. Its 61 methods are functions that the code assigns to a prototype object. Its static functions, such as `Decimal.add`, find the constructor through `this`. VerifyScript leaves out both styles on purpose, because no place in the program lists the methods of such an object.

Most of the other functions create or change a Decimal, which is an object with an array of digits. VerifyScript can read such an object, but a checked function cannot create or change one.

We moved calculations out of these functions into small functions in the same file, and the methods use them. A class in place of the prototype, together with support for functions that create and change its instances, would extend coverage the most.

| Limitation                                                                     | Functions | Example                  | Issue                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods assigned to a prototype                                                | 61        | `Decimal.prototype.plus` | [On purpose](../supported/older-javascript.md#methods-on-a-prototype)                                                                                                                                                                                      |
| A function that creates or changes a Decimal                                   | 45        | `roundTo`                | [#1630](https://github.com/bhouston/verifyscript/issues/1630), [#1632](https://github.com/bhouston/verifyscript/issues/1632), [#1901](https://github.com/bhouston/verifyscript/issues/1901), [#2057](https://github.com/bhouston/verifyscript/issues/2057) |
| `this` in functions outside a class                                            | 41        | `Decimal.add`            | [On purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                        |
| A callback, or a function inside or returned by another function               | 12        | `divide`                 | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                |
| Tests of any value with `toString.call`, `instanceof` or `for...in`            | 4         | `isDecimalInstance`      | [On purpose](../supported/older-javascript.md#call-apply-and-bind), [#2012](https://github.com/bhouston/verifyscript/issues/2012)                                                                                                                          |
| A change to an array parameter, or a new array in a local that already has one | 3         | `truncate`               | [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1681](https://github.com/bhouston/verifyscript/issues/1681), [#1708](https://github.com/bhouston/verifyscript/issues/1708)                                                                |
| Module state that a function changes                                           | 2         | `getPi`                  | [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                                                                                                                                              |
| The number that a text of digits stands for                                    | 1         | `toNumber`               | [#2058](https://github.com/bhouston/verifyscript/issues/2058)                                                                                                                                                                                              |

Each function counts once, under the first cause.

Other limitations made us rewrite code:

- With `--isolated`, a function cannot read a module constant that holds a text ([#2059](https://github.com/bhouston/verifyscript/issues/2059)), a number constant that is declared with `var` ([#1649](https://github.com/bhouston/verifyscript/issues/1649)), or a constant that is another name for `Math.floor` ([#1576](https://github.com/bhouston/verifyscript/issues/1576)).
- The range of `Math.floor(t / BASE)` is undecided for the constant `BASE = 1e7`, and verifies with the literal 10000000 ([#2060](https://github.com/bhouston/verifyscript/issues/2060)).
- `throw Error('…')` is refused, and `throw new Error('…')` verifies ([#2061](https://github.com/bhouston/verifyscript/issues/2061)). `void 0` is refused, and `undefined` verifies ([#1495](https://github.com/bhouston/verifyscript/issues/1495)).
- A loop variable must be declared in the loop ([#1680](https://github.com/bhouston/verifyscript/issues/1680)).
- A checked function cannot call `reverse` on an array parameter ([#1903](https://github.com/bhouston/verifyscript/issues/1903)) or change an element of a copied array ([#1997](https://github.com/bhouston/verifyscript/issues/1997)). The functions therefore build a new array.

## Scope

decimal.js publishes the same code twice: `decimal.js` for CommonJS and browsers, and `decimal.mjs` as an ES module. The total covers `decimal.mjs` only, and only this file has the contracts and rewrites.

The contracts cover calculations that the public methods use: sums and products of arrays of base 1e7 words, comparisons, signs, decimal places, precision, the decision to round up, conversions between bases, and texts in exponential and fixed-point notation. They do not cover the public methods as a whole, and they do not say that a square root, a logarithm or a sine is rounded correctly.

Several contracts state a range or a special case and not the exact result. For example, the product of two arrays has words in the valid range, the right length and the right last word. The proof also shows that every sum of products in it stays a safe integer. Some contracts limit the size of a number, such as 7 million digits for the shorter factor of a product.

All 30,066 tests of the project pass with and without our changes. So do its 1,467 slow tests, and its comparison of 24 operations with exact results, with 10,000 random inputs for each operation.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 41 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
