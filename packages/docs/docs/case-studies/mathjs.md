---
title: Formal Verification of Math.js
sidebar_label: Math.js
---

# Formal Verification of Math.js

[Math.js](https://github.com/josdejong/mathjs) is a math library with an expression parser, matrices, units, complex numbers and big numbers. We used VerifyScript to formally check contracts on **160 functions and methods** and found **26 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/mathjs.git
cd mathjs
npm ci
npm run verify
```

## Example contract

[`floor`](https://github.com/bhouston/mathjs/blob/verifyscript-case-study/src/function/arithmetic/floor.js) returns the next whole number if the value is within a tolerance of it. The contract says that the result is one of the two candidates, and that a whole number stays the same.

```js
/**
 * Choose the floor of x, or the rounded value of x when only that one is
 * nearly equal to x
 * @param {number} x
 * @param {number} f        The floor of x
 * @param {number} r        The rounded value of x
 * @param {number} relTol
 * @param {number} absTol
 * @returns {number}
 * @requires relTol > 0 && absTol >= 0 && !Number.isNaN(f) && !Number.isNaN(r)
 * @ensures one: result === f || result === r
 * @ensures exact: implies(x === f, result === f)
 */
function selectFloor(x, f, r, relTol, absTol) {
  if (f === r) return f;
  if (nearlyEqual(x, r, relTol, absTol) && !nearlyEqual(x, f, relTol, absTol)) {
    return r;
  }
  return f;
}
```

## Bugs found

| Bug                                                                                                                                                                                            | Affected                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **`toString` with the option `auto` drops necessary parentheses.** `2*(5%3)` is 4 and becomes `2 * 5 % 3`, which is 1 ([known](https://github.com/josdejong/mathjs/issues/3898)).              | `Node.toString`, `Node.toTex`, `Node.toHTML`                |
| **Fractions above 1 can be prime.** `isPrime(2.5)` and `isPrime(7.5)` are true, and `isPrime(Infinity)` never returns.                                                                         | `isPrime`                                                   |
| **The difference with an empty array fails.** `setDifference([1, 2], [])` throws an error instead of returning `[1, 2]`.                                                                       | `setDifference`                                             |
| **The smallest norm skips zeros.** `norm([0, 5], -Infinity)` is 5 instead of 0.                                                                                                                | `norm`                                                      |
| **Negative numbers are wrong for large word sizes.** `hex(-1, 64)` has 17 digits, and `number('0xffffffffffffffffi64')` is 0 instead of -1.                                                    | `hex`, `bin`, `oct`, `format`, `number`                     |
| **`mode` miscounts some values.** `mode(['a', 'constructor', 'constructor'])` gives `['a']`, and `mode([1, '1'])` gives `['1']` ([known](https://github.com/josdejong/mathjs/issues/3854)).    | `mode`                                                      |
| **`and` fails for 0 and a matrix.** `and(0, matrix([1, 2]))` throws an error, and the reverse order works ([known](https://github.com/josdejong/mathjs/pull/3905)).                            | `and`                                                       |
| **Large combinations are `NaN`.** `combinations(399, 200)` is about 5e118, which fits in a number ([known](https://github.com/josdejong/mathjs/issues/3765)).                                  | `combinations`, `combinationsWithRep`, `composition`        |
| **`coth` fails from 355.** The value of `coth(400)` is 1, but Math.js gives `NaN` ([known](https://github.com/josdejong/mathjs/issues/3754)).                                                  | `coth`                                                      |
| **Some texts in base 2, 8 or 16 are read wrongly.** `number('-0x1.8')` is 1.5 instead of -1.5, and `number('x0b1.1y')` is 1.5 instead of an error.                                             | `number`                                                    |
| **A range of BigNumbers ignores the inclusive end.** `range('2:6', true)` ends at 5 if the numbers are configured as BigNumbers ([known](https://github.com/josdejong/mathjs/pull/3856)).      | `range`                                                     |
| **An empty matrix has one unique element.** `setSize(matrix([]), true)` is 1 instead of 0 ([known](https://github.com/josdejong/mathjs/pull/3760)).                                            | `setSize`                                                   |
| **`lcm` is off for large numbers.** `lcm(100000001, 100000001)` is 100000000.99999999. This needs numbers above 94,906,265 ([known](https://github.com/josdejong/mathjs/pull/3761)).           | `lcm`                                                       |
| **`acsch` is infinite near 0.** `acsch(-1e-9)` is `-Infinity` instead of -21.4. This needs a very small negative number ([known](https://github.com/josdejong/mathjs/issues/3754)).            | `acsch`                                                     |
| **`permutations` never returns for huge numbers.** `permutations(2000000000, 2)` does not end. This needs a number above one billion ([known](https://github.com/josdejong/mathjs/pull/3784)). | `permutations`                                              |
| **A matrix to a huge power is wrong.** `pow([[1.0000001]], 2147483648)` is `[[1]]` instead of `[[1.8e93]]`. This needs a power from 2,147,483,648.                                             | `pow`                                                       |
| **`kldivergence` accepts vectors of different lengths.** For three and one elements, it gives a number instead of its error message. This needs invalid input.                                 | `kldivergence`                                              |
| **`bigint` fails for whole numbers from 1e21.** `bigint(1e20)` works. This needs an unusually large number.                                                                                    | `bigint`                                                    |
| **A diagonal outside a sparse matrix has a negative size.** `diag(sparse([[1, 2], [3, 4]]), 5)` has the size `[-3, 1]`. This needs an unusual diagonal.                                        | `diag`                                                      |
| **A probability above 1 gives `undefined`.** `quantileSeq([1, 2, 3], [1.5], true)` does not throw an error. This needs invalid input.                                                          | `quantileSeq`                                               |
| **`reshape` accepts negative sizes and loses all elements.** `reshape([1, 2, 3, 4, 5, 6], [-2, -3])` is `[]`. This needs invalid input.                                                        | `reshape`                                                   |
| **`resize` accepts a negative size for a text.** `resize('hello', [-1])` is `''`, and an array throws an error. This needs invalid input.                                                      | `resize`                                                    |
| **A truncated text can be too long.** `format('hello', { truncate: 2 })` has three characters. This needs a limit below 3.                                                                     | `format`                                                    |
| **The size of a `Range` can differ from its elements.** `new Range(0, 1, 0.1)` has the size 10 and 11 elements. This needs a step with a rounding error.                                       | `Range.size`, `Range.toArray`, `Range.forEach`, `Range.map` |
| **`log` of `mathjs/number` ignores the base 0.** `log(10, 0)` is 2.3, the natural logarithm. This needs an unusual base.                                                                       | `log`                                                       |
| **`acoth` of `mathjs/number` is 0 for `NaN`.** This needs unusual input ([known](https://github.com/josdejong/mathjs/pull/3750)).                                                              | `acoth`                                                     |

### toString drops necessary parentheses

**The contract.** The documentation says that the option `auto` only displays parentheses that are necessary. The printer asks [`isAssociativeWith`](https://github.com/bhouston/mathjs/blob/verifyscript-case-study/src/expression/operators.js) whether two operators can be regrouped. So its second identifier must come from the second node:

```text
@ensures result === nodeB.identifier
Counterexample  nodeA.identifier = "", nodeB.identifier = "\uffff", $result = ""
```

**The error.** If the option is not `keep`, the code reads both identifiers from the first node. It then finds that multiplication is associative with itself, whatever the second operator is.

```js
const node = math.parse('2*(5%3)');
node.evaluate(); // 4
node.toString({ parenthesis: 'auto' }); // '2 * 5 % 3'
math.evaluate('2 * 5 % 3'); // 1
```

**The correct behavior.** The text is `2 * (5 % 3)`, as with the option `keep`.

### isPrime accepts fractions

**The contract.** The documentation says that a prime number has no divisors other than itself and one, and shows that `isPrime(0.5)` is false. So only whole numbers can be prime:

```text
@ensures implies(result, Number.isInteger(x))
Counterexample  x = 3.125, $result = true
```

**The error.** [`isPrimeNumber`](https://github.com/bhouston/mathjs/blob/verifyscript-case-study/src/function/utils/isPrime.js) only looks for divisors. A fraction never has one, so the result is true. For `Infinity`, the loop has no end.

```js
math.isPrime(0.5); // false
math.isPrime(2.5); // true
math.isPrime(math.bignumber(2.5)); // true
```

**The correct behavior.** Fractions and `Infinity` are not prime.

### setDifference fails for an empty second array

**The contract.** The difference with an empty set has the elements of the first set. We could not write this contract for the original code of `setDifference`, because this branch calls a matrix method on an array.

**The error.** The code calls `a1.toArray()` if the second set is empty. Arrays do not have this method.

```js
math.setDifference([1, 2], []); // TypeError: a1.toArray is not a function
math.setDifference(math.matrix([1, 2]), math.matrix([])); // [1, 2]
math.setSymDifference([1, 2], []); // [1, 2]
```

**The correct behavior.** The result is `[1, 2]`, as for matrices.

### The norm with -Infinity skips zeros

**The contract.** The norm with `-Infinity` is the smallest absolute value. While the code goes through the vector, [`hasNoMinimum`](https://github.com/bhouston/mathjs/blob/verifyscript-case-study/src/function/arithmetic/norm.js) tells whether it already has a minimum:

```text
@ensures result === (minimum === undefined)
Counterexample  minimum = 0, $result = true
```

**The error.** The code uses `!minimum`, which is also true for 0. The next element then replaces the 0.

```js
math.norm([1, 2, 5], -Infinity); // 1
math.norm([0, 5], -Infinity); // 5
math.norm([1, 0, 5], '-inf'); // 5
```

**The correct behavior.** The last two norms are 0.

### Negative numbers are wrong for large word sizes

**The contract.** To write a negative number, the code adds 2 to the power of the word size. The result of [`toUnsigned`](https://github.com/bhouston/mathjs/blob/verifyscript-case-study/src/utils/number.js) must fit in the word:

```text
@ensures 0 <= result && result < full
Counterexample  n = -1, full = 18446744073709552000, $result = 18446744073709552000
```

**The error.** The sum is rounded, because a number is exact only up to 53 bits. Reading such a text has the same problem.

```js
math.hex(-1, 32); // '0xffffffffi32'
math.hex(-1, 64); // '0x10000000000000000i64'
math.hex(math.bignumber(-1), 64); // '0xffffffffffffffffi64'
math.number('0xffffffffffffffffi64'); // 0
```

**The correct behavior.** `hex(-1, 64)` gives the same text as the BigNumber, and `number` gives -1.

## Suspected bugs

| Suspected bug                                                                                  | Affected              | Why we are not sure                                          |
| ---------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------ |
| **Weights of 0 give `undefined`.** `pickRandom([1, 2], [0, 0])` picks no element.              | `pickRandom`          | The documentation does not say what such weights mean.       |
| **Comparisons with `NaN` have an order.** `compare(NaN, 1)` and `compare(1, NaN)` are both -1. | `compare`             | No order is right for `NaN`.                                 |
| **`slu` accepts `NaN` as its threshold.** Other values outside 0 to 1 throw an error.          | `slu`                 | The result was usable in our call.                           |
| **Bit operations on numbers wrap at 32 bits.** `leftShift(1, 32)` is 1.                        | `leftShift`, `bitAnd` | JavaScript does the same, but the BigNumber versions do not. |
| **A text of spaces is false.** `boolean('  ')` does not throw an error.                        | `boolean`             | JavaScript reads spaces as the number 0.                     |

## Why coverage stops here

The library defines many functions, including `add`, inside calls to `factory`. They retain the dependencies supplied by that factory ([#491](https://github.com/bhouston/verifyscript/issues/491)). The arithmetic and indexing helpers check particular operations without proving every combination of operand types.
