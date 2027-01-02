---
title: Formal Verification of Fuse.js
sidebar_label: Fuse.js
---

# Formal Verification of Fuse.js

[Fuse.js](https://github.com/krisk/Fuse) is a fuzzy search library for lists of texts and objects. We previously verified contracts on **49 of 261 functions and methods** and found that highlighted ranges are shifted after characters such as `İ` and `ß`, and that some invalid weights and operators are not recognized.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 49 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   32 |                16 |                15 |              5 |    20 |         8 |       1 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/Fuse.git
cd Fuse
npm ci
npm run verify
```

The batch review reproduced 48 of the 49 contract proofs and left 1 unmatched (`computeScoreSingle`).

## Example contract

The index for token search packs a term number and a count into 32 bits. [`packEntry`](https://github.com/bhouston/Fuse/blob/verifyscript-contracts/src/search/token/InvertedIndex.ts) does this in the three places that write an entry:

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

Most of Fuse.js works on typed arrays, on lists of objects in class fields, and with functions that are passed on or returned. VerifyScript checks functions with numbers, strings and simple arrays and objects, so it covers the calculations around the search and not the search itself.

Support for typed arrays and for arrays of objects in classes would extend the coverage the most. Both are needed for the index and for the `Fuse` class. The matching algorithms also need bounds for quotients, which the solver does not find.

Many functions have more than one blocker. The table counts each function once.

| Limitation                                                                                        | Functions | Example             | Issue                                                                                                                        |
| ------------------------------------------------------------------------------------------------- | --------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function cannot have a contract                                          | 63        | `calcScore`         | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Functions as parameters, results or fields                                                        | 33        | `resolveTokenize`   | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Typed arrays, except for reads at a constant index                                                | 31        | `myersSearch`       | [#1654](https://github.com/bhouston/verifyscript/issues/1654)                                                                |
| Objects and arrays of objects in the fields and results of a class                                | 30        | `Fuse._findMatches` | [#1653](https://github.com/bhouston/verifyscript/issues/1653)                                                                |
| Values of type `any` and unknown keys                                                             | 17        | `compileClause`     | [#1655](https://github.com/bhouston/verifyscript/issues/1655)                                                                |
| Async methods with objects, workers, URLs and `navigator`                                         | 15        | `FuseWorker.search` | [#1660](https://github.com/bhouston/verifyscript/issues/1660)                                                                |
| Arrays of tuples, parameters of type `string \| string[]`, and changes to the objects in an array | 9         | `mergeIndices`      | [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#1628](https://github.com/bhouston/verifyscript/issues/1628) |
| Imported functions in class methods                                                               | 3         | `Fuse.add`          | [#1663](https://github.com/bhouston/verifyscript/issues/1663)                                                                |
| Regular expressions as parameters                                                                 | 2         | `getMatch`          | [#1652](https://github.com/bhouston/verifyscript/issues/1652)                                                                |
| A `Map` in a field of a parameter                                                                 | 2         | `docFrequency`      | [#1651](https://github.com/bhouston/verifyscript/issues/1651)                                                                |
| `call` on a built-in function                                                                     | 2         | `getTag`            | By design                                                                                                                    |
| `String.prototype.normalize`                                                                      | 2         | `stripDiacritics`   | [#1661](https://github.com/bhouston/verifyscript/issues/1661)                                                                |
| Functions assigned to a static field when the module loads                                        | 2         | `Fuse.match`        | [#1664](https://github.com/bhouston/verifyscript/issues/1664)                                                                |
| The range of a quotient                                                                           | 1         | `computeScore`      | [#1643](https://github.com/bhouston/verifyscript/issues/1643)                                                                |

Other limitations made us rewrite code or drop a claim:

- `bitCount` is verified for a result of at most 60. The solver does not prove the exact limit of 32 ([#1644](https://github.com/bhouston/verifyscript/issues/1644)).
- The contracts of the term matchers do not describe the highlighted range, because a contract cannot read a tuple in a field of the result ([#1650](https://github.com/bhouston/verifyscript/issues/1650)).
- `normalizeScore` promises its result only for a weight of 0 or a sum of 0, because the range of the quotient is undecided ([#1643](https://github.com/bhouston/verifyscript/issues/1643)).
- `computeScoreSingle` takes its default from a constant of its own, because `Config` is built with spreads ([#1656](https://github.com/bhouston/verifyscript/issues/1656)).
- Methods cannot use a `$` in a name ([#1658](https://github.com/bhouston/verifyscript/issues/1658)) or `JSON.stringify` ([#1662](https://github.com/bhouston/verifyscript/issues/1662)), and one suppression comment stops all methods of a class that call the function ([#1659](https://github.com/bhouston/verifyscript/issues/1659)).
- `2 ** n` ([#1657](https://github.com/bhouston/verifyscript/issues/1657)), powers of 1 ([#1646](https://github.com/bhouston/verifyscript/issues/1646)) and whole numbers in a loop measure ([#1645](https://github.com/bhouston/verifyscript/issues/1645)) are unsupported or undecided.

## Scope

- The contracts cover the combination of scores, the order of results, the matchers for exact, prefix, suffix and inverse terms, the split of a query into terms, the word count, the bookkeeping of the indexes, type checks and error messages.
- They do not cover the fuzzy matching algorithms, the highlighted ranges, or `search` as a whole.
- Two contracts name limits that callers can exceed. `isAllowedWeight` requires a finite weight, and `isKnownOperator` requires a name that starts with `$`. Without them, the check reports the counterexamples described above.
- Some calculations are functions of their own, so that they can have a contract. The project's 692 tests pass before and after these changes.
- The study covers the folder `src`.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 48 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 32 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
