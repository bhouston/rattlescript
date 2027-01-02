---
title: Formal Verification of Fuse.js
sidebar_label: Fuse.js
---

# Formal Verification of Fuse.js

[Fuse.js](https://github.com/krisk/Fuse) is a fuzzy search library for lists of texts and objects. We used VerifyScript to formally check contracts on **49 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/Fuse.git
cd Fuse
npm ci
npm run verify
```

## Example contract

The index for token search packs a term number and a count into 32 bits. [`packEntry`](https://github.com/bhouston/Fuse/blob/verifyscript-case-study/src/search/token/InvertedIndex.ts) does this in the three places that write an entry:

```ts
/**
 * @requires (id | 0) === id && 0 <= id && id <= 268435455
 * @requires (hits | 0) === hits && 0 <= hits && hits <= HITS_ESCAPE
 * @ensures id: result >>> HITS_BITS === id
 * @ensures hits: (result & HITS_ESCAPE) === hits
 */
function packEntry(id: number, hits: number): number {
  return (id << HITS_BITS) | hits;
}
```

Reading an entry gives back both numbers, for each term number and each count that fits. This includes large term numbers, for which the packed value is negative.

## Bugs found

| Bug                                                                                                                                                                                         | Affected                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| **Highlighted ranges are shifted after some characters.** With the default algorithm, the match for `ankara` in `İstanbul Ankara` is reported as `nkara` and ends after the last character. | `Fuse.search`, `Fuse.match` |
| **A key weight of `NaN` or `Infinity` turns off all weights.** The keys then count the same, without an error.                                                                              | `Fuse`, `Fuse.createIndex`  |
| **An unknown operator inside `$not` gets the wrong error.** `{ $not: { constructor: 'x' } }` is reported as an operator that cannot be negated.                                             | `Fuse.search`               |

The first bug occurs with ordinary texts. The other two need unusual inputs.

### Highlighted ranges are shifted after some characters

**The contract.** Fuse.js folds a text to lower case, searches the folded text and reports positions in it. These are positions in the original text only if folding keeps the length. We checked the folding step as a function of its own, with a contract that promises that. The branch does not contain this contract, because it cannot hold.

**The error.** VerifyScript rejects the contract for the text `İ`, whose lower case form has two code units. Each `İ` before a match moves the range by one:

```js
const text = 'İstanbul Ankara';
const fuse = new Fuse([text], { includeMatches: true, minMatchCharLength: 6 });
const [[start, end]] = fuse.search('ankara')[0].matches[0].indices;
// start = 10, end = 15
text.slice(start, end + 1);
// 'nkara'
```

Both matching algorithms, extended search, token search and object queries have the same error. With `ignoreDiacritics`, it also occurs after `ß` and after combining marks. The project has two open pull requests for it, [#840](https://github.com/krisk/Fuse/pull/840) and [#884](https://github.com/krisk/Fuse/pull/884).

**The correct behavior.** The range is `[9, 14]`, which is `Ankara`. The text `Istanbul Ankara` gives this range.

### An invalid weight turns off all weights

**The contract.** `isAllowedWeight` decides whether a key can have a weight. The error message asks for a positive number, and `Fuse.parseIndex` requires a finite number greater than 0. The contract promises the same.

**The error.** VerifyScript finds the counterexamples `NaN` and `Infinity`. The code only tests for `weight <= 0`. Dividing by the total weight then makes weights `NaN`, and Fuse.js treats those as 1:

```js
const docs = [
  { title: 'old man', text: 'zzz' },
  { title: 'zzz', text: 'old man' },
];
const scores = (weight) =>
  new Fuse(docs, { includeScore: true, keys: [{ name: 'title', weight }, 'text'] })
    .search('old')
    .map((result) => result.score);

scores(2);
// [0.0385, 0.1963], rounded
scores(NaN);
// [0.0076, 0.0076], rounded
```

An open pull request, [#878](https://github.com/krisk/Fuse/pull/878), rejects these weights.

**The correct behavior.** The constructor throws an error, as it does for the weights 0 and -1.

### An unknown operator gets the wrong error

**The contract.** `isKnownOperator` returns `true` for the five operators of object queries and `false` for every other name.

**The error.** VerifyScript finds the counterexample `constructor`. The code uses `in` on an object literal, which also finds inherited names:

```js
const fuse = new Fuse([{ title: 'a' }], { keys: ['title'], useExtendedSearch: true });
fuse.search({ title: { $not: { constructor: 'x' } } });
// Error: Invalid field query for key 'title': 'constructor' cannot be negated
fuse.search({ title: { $not: { other: 'x' } } });
// Error: Unknown query operator 'other'
```

**The correct behavior.** Both calls report an unknown operator. Fuse.js rejects the query in either case, so only the message is wrong.

## Suspected bugs

| Suspected bug                                                                                                                                               | Affected      | Why we are not sure                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **An exact match in a long field gets the worst score.** With `fieldNormWeight: 2` and more than 2,000 words, exact and poor matches both have the score 1. | `Fuse.search` | The value for the field length is rounded to three decimals on purpose, which gives 0 here.                                |
| **An inverse match in an empty text has the range `[0, -1]`.** An example is `Fuse.match('!a', '', { useExtendedSearch: true, includeMatches: true })`.     | `Fuse.match`  | The documentation does not describe ranges of inverse matches, and cutting the text with this range gives an empty string. |
| **Very large weights turn off all weights.** This happens if the sum of the weights is above the largest number.                                            | `Fuse`        | It needs extreme weights, such as `Number.MAX_VALUE` for two keys.                                                         |

## Why coverage stops here

The scoring checks leave the fuzzy matching algorithm and the choice of tokenizer outside the proof. `resolveTokenize` works with functions as values ([#491](https://github.com/bhouston/verifyscript/issues/491)). `isAllowedWeight` assumes a finite weight and `isKnownOperator` assumes a name starting with `$`.
