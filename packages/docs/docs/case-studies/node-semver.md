---
title: Verifying node-semver with VerifyScript
sidebar_label: node-semver
---

# Verifying node-semver with VerifyScript

[node-semver](https://github.com/npm/node-semver) parses and compares package versions. We checked character classification, ordering, range bounds and release labels. We verified **18 of 141 functions and methods** on the study branch.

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

## Character checks

The [comparator scanner](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/trim-comparator-whitespace.js) reads one UTF-16 code unit at a time, yielding `undefined` past the end. In that setting, `isDigit` recognizes ASCII digits and `isLetter` recognizes uppercase and lowercase English letters. `isIdentifierCharacter` accepts their union plus the hyphen. `isVersionStart` accepts digits and the three wildcard characters.

```js
// @ensures result === (char === 'x' || char === 'X' || char === '*' || (char !== undefined && char >= '0' && char <= '9'))
```

For longer strings the comparisons are lexicographic. It is up to the caller to pass a single character. In [`isPrerelease`](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/functions/truncate.js), a positive answer implies at least three code units and `prepatch` gives a positive answer. The [range helpers](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/classes/range.js) recognize the empty comparator and the null set, check wildcard examples and reject misplaced concrete components in examples such as `x.1.2`.

## Version ordering

- The [version class](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/classes/semver.js) compares integer triples in major, minor, patch order. We checked the sign of the comparison, exact equality, precedence of releases over prereleases with the same triple, and the different numeric limits for version components and prerelease conversion.
- The [identifier comparisons](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/internal/identifiers.js) order integer inputs in both directions. The fork inlines the digit tests and explicitly converts each input to a string. Its integer contracts exclude the large numeric strings in the bug above.
- [Range intersection decisions](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/ranges/subset.js) prefer the stricter lower or upper bound, including exclusive bounds when versions compare equal. [Difference labels](https://github.com/bhouston/node-semver/blob/verifyscript-contracts/functions/diff.js) follow the first unequal component and whether the higher version has a prerelease.

## Scope and limits

We scanned the production tree and probed 95 unannotated declarations and class methods in isolation. Eleven checked functions existed before the study. Seven extract decisions from larger functions. The constructor calls in `functions/compare.js` rely on the CommonJS `SemVer` import, and full range expansion depends on shared regex tables and mutable caches. The ten selected test files for the version classes, comparison, differences, truncation, subsets, identifiers and whitespace all passed.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 15 of the 18 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 3 allow more than one result for some input.

## Run it yourself

From the root of the [node-semver study branch](https://github.com/bhouston/node-semver/tree/verifyscript-contracts), run the VerifyScript CLI.

```sh
vsc check --isolated internal/trim-comparator-whitespace.js functions/truncate.js classes/range.js internal/identifiers.js classes/semver.js functions/diff.js ranges/subset.js
```
