---
title: Formal Verification of es-toolkit
sidebar_label: es-toolkit
---

# Formal Verification of es-toolkit

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. We used VerifyScript to formally check contracts on **192 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/es-toolkit.git
cd es-toolkit
node .yarn/releases/yarn-4.12.0.cjs install --immutable --mode=skip-build
node .yarn/releases/yarn-4.12.0.cjs verify
```

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/verifyscript-case-study/src/set/every.ts)

```ts
/**
 * @ensures result === [...set].every((value) => doesMatch(value, value, set))
 */
```

For a pure predicate, checking every value in a set must give the same answer as checking its entries in an array. The callback receives the value twice because a set uses its values as keys.

## Bugs found

| Bug                                                                                                | Affected                               |
| -------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **The wrong property is deleted.** A string key above 2^53 is rounded, so its neighbor is removed. | `pullAt`                               |
| **The average of large numbers is infinity.** The sum overflows before the division.               | `mean`, `meanBy`, `median`, `medianBy` |
| **Interpolation misses its start.** `lerp(-1e308, 1e308, 0)` returns `NaN`.                        | `lerp`                                 |

### A string index can make pullAt delete a different property

**The contract.** We tried to prove that an empty array has no valid index. VerifyScript found that [`isIndex("1", 0)`](https://github.com/bhouston/es-toolkit/blob/verifyscript-case-study/src/compat/_internal/isIndex.ts) returns `true`. The numeric check respects the length. The string check looks only at the digits.

**The error.** [`pullAt`](https://github.com/bhouston/es-toolkit/blob/verifyscript-case-study/src/compat/array/pullAt.ts) reads the requested property, then converts the string to a number for deletion. Beyond the safe integer range, two keys can round to the same number. The TypeScript overloads specify numeric indexes, so this example uses the JavaScript API.

```js
import { pullAt } from './src/compat/array/pullAt.ts';

const items = [];
items['9007199254740992'] = 'neighbor';
items['9007199254740993'] = 'target';
pullAt(items, '9007199254740993'); // ['target']
items['9007199254740992']; // undefined
items['9007199254740993']; // 'target'
```

**The correct behavior.** The same call with Lodash 4.18.1 removes the target and preserves its neighbor.

### Averaging two equal finite numbers can return infinity

**The error.** `mean([1e308, 1e308])` and `median([1e308, 1e308])` both return `Infinity`, and so do `meanBy` and `medianBy` with `x => x`. Adding the values overflows before division by two. The contracts on the four functions cover an empty array, and the one on `median` also an array with one number.

**The correct behavior.** The mean of two equal finite numbers is that number. With `1e307` the four functions all return the expected value.

## Why coverage stops here

The command reports 176 verified declarations, 16 diagnostics and 620 unchecked declarations. Some functions promise to narrow a type when they return true. The checker rejects several of those promises or cannot establish them. These diagnostics are separate from the public examples above.

`every` assumes a pure predicate. A callback that increments a counter falls outside that assumption ([#491](https://github.com/bhouston/verifyscript/issues/491)). `difference` and `intersection` also construct a generic set from a read-only array, a case the verifier does not yet model ([#4251](https://github.com/bhouston/verifyscript/issues/4251)).
