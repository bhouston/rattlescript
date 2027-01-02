---
title: Formal Verification of node-semver
sidebar_label: node-semver
---

# Formal Verification of node-semver

[node-semver](https://github.com/npm/node-semver) parses and compares package versions. We checked character classification, ordering, range bounds and release labels. We verified **19 of 141 functions and methods** on the study branch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 19 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                19 |                11 |              4 |     3 |         1 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/node-semver.git
cd node-semver
npm install
npm run verify
```

The batch review reproduced all 19 contract proofs. A contract that describes cache membership after `LRUCache.get` stops at the `unknown` return type. See [#4248](https://github.com/bhouston/verifyscript/issues/4248).

## Example contract

### Character checks

The [comparator scanner](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/trim-comparator-whitespace.js) reads one UTF-16 code unit at a time, yielding `undefined` past the end. In that setting, `isDigit` recognizes ASCII digits and `isLetter` recognizes uppercase and lowercase English letters. `isIdentifierCharacter` accepts their union plus the hyphen. `isVersionStart` accepts digits and the three wildcard characters.

```js
// @ensures result === (char === 'x' || char === 'X' || char === '*' || (char !== undefined && char >= '0' && char <= '9'))
```

For longer strings the comparisons are lexicographic. It is up to the caller to pass a single character. In [`isPrerelease`](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/functions/truncate.js), a positive answer implies at least three code units and `prepatch` gives a positive answer. The [range helpers](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/classes/range.js) recognize the empty comparator and the null set, check wildcard examples and reject misplaced concrete components in examples such as `x.1.2`.

## Bugs found

| Bug                                                                                                                              | Affected                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Large numeric identifiers compare equal.** Prerelease or build numbers of 2^53 and above are rounded before they are compared. | `Comparator.test`, `Range.test`, `SemVer.compare`, `SemVer.compareBuild`, `SemVer.comparePre`, `cmp`, `compare`, `compareBuild`, `compareIdentifiers`, `compareLoose`, `diff`, `eq`, `gt`, `gte`, `gtr`, `lt`, `lte`, `ltr`, `maxSatisfying`, `minSatisfying`, `neq`, `outside`, `rcompare`, `rcompareIdentifiers`, `rsort`, `satisfies`, `simplifyRange`, `sort`, `subset` |

### Two numeric prereleases compare equal

Both inputs survive validation as distinct strings. Comparing them in Node gives equality even though the second numeric identifier is one greater.

```js
const semver = require('./');
const a = '1.0.0-9007199254740992';
const b = '1.0.0-9007199254740993';
semver.valid(a); // '1.0.0-9007199254740992'
semver.valid(b); // '1.0.0-9007199254740993'
semver.compare(a, b); // 0
semver.lt(a, b); // false
```

When both strings contain only digits, [`compareIdentifiers`](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/identifiers.js) converts each to a JavaScript number. Rounding maps both to 9007199254740992. This came from a runtime boundary test. The character proofs stop before numeric conversion.

## Version ordering and helpers

- The [version class](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/classes/semver.js) compares integer triples in major, minor, patch order. We checked the sign of the comparison, exact equality, precedence of releases over prereleases with the same triple, and the different numeric limits for version components and prerelease conversion.
- The [identifier comparisons](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/identifiers.js) order integer inputs in both directions. The fork inlines the digit tests and explicitly converts each input to a string. Its integer contracts exclude the large numeric strings in the bug above.
- [Range intersection decisions](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/ranges/subset.js) prefer the stricter lower or upper bound, including exclusive bounds when versions compare equal. [Difference labels](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/functions/diff.js) follow the first unequal component and whether the higher version has a prerelease.
- The [cache of parsed ranges](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/lrucache.js) no longer has a key after `delete`, and `delete` returns whether the key was there.

## Why coverage stops here

Almost every public function of node-semver parses its arguments into a `SemVer` or a `Range`. Support for creating such instances in functions, and for constructors that return an existing instance, would extend coverage the most.

All files are CommonJS modules. The check runs in isolated mode, which accepts these files but [does not follow `require`](../supported/older-javascript.md#commonjs), by design. A function that uses an imported name needs `import` first. For these functions the table names the blocker that is left after that change.

The table lists all 122 functions that are not verified. Some have more than one blocker, and the table counts them once. The total includes functions inside other functions, but no constructors of classes.

| Limitation                                                                                                                        | Functions | Example                  | Issue                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, callbacks, and a function that returns a function                                              | 30        | `hyphenReplace`          | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| Functions that create a version, a range or a comparator, test for one with `instanceof` or use one that another function returns | 30        | `parse`                  | [#2495](https://github.com/bhouston/verifyscript/issues/2495), [#2594](https://github.com/bhouston/verifyscript/issues/2594), [#2635](https://github.com/bhouston/verifyscript/issues/2635) |
| Methods of `SemVer`, `Range` and `Comparator`, whose constructors can return another instance                                     | 18        | `SemVer.compare`         | [#2891](https://github.com/bhouston/verifyscript/issues/2891)                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                                                             | 15        | `gt`                     | Follows from the other rows                                                                                                                                                                 |
| Reads past the end of a text, which give `undefined`                                                                              | 11        | `findDigitsEndIndex`     | [On purpose](../supported/arrays.md#element-reads)                                                                                                                                          |
| Regular expressions from a table that the module fills when it loads                                                              | 7         | `replaceStars`           | [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2928](https://github.com/bhouston/verifyscript/issues/2928) |
| Sorting an array parameter                                                                                                        | 3         | `sort`                   | [#2847](https://github.com/bhouston/verifyscript/issues/2847)                                                                                                                               |
| Reading a list or the first key of a `Map` in a class field                                                                       | 2         | `LRUCache.get`           | [#3014](https://github.com/bhouston/verifyscript/issues/3014), [#3015](https://github.com/bhouston/verifyscript/issues/3015)                                                                |
| The two functions for debug output, one of which is chosen when the module loads                                                  | 2         | `debug`                  | [#2826](https://github.com/bhouston/verifyscript/issues/2826)                                                                                                                               |
| A constant table that a loop fills when the module loads                                                                          | 1         | `isWhitespace`           | [#2362](https://github.com/bhouston/verifyscript/issues/2362)                                                                                                                               |
| A loop over a constant table of pairs                                                                                             | 1         | `makeSafeRegex`          | [#2988](https://github.com/bhouston/verifyscript/issues/2988)                                                                                                                               |
| An array parameter that holds texts and numbers                                                                                   | 1         | `isPrereleaseIdentifier` | [#2277](https://github.com/bhouston/verifyscript/issues/2277)                                                                                                                               |
| A frozen constant object as the result                                                                                            | 1         | `parseOptions`           | [#2626](https://github.com/bhouston/verifyscript/issues/2626)                                                                                                                               |

## Scope

Twelve checked functions exist in the original code. The other seven extract decisions from larger functions. Each proof assumes the declared input types and preconditions of its function. The eleven selected test files for the version classes, comparison, differences, truncation, subsets, identifiers, whitespace and the cache all passed.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 15 of the 19 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 3 allow more than one result for some input. The review gives no answer for the other one.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 19 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
