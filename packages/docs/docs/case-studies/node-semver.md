---
title: Formal Verification of node-semver
sidebar_label: node-semver
---

# Formal Verification of node-semver

[node-semver](https://github.com/npm/node-semver) parses and compares package versions. We used VerifyScript to formally check contracts on **19 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/node-semver.git
cd node-semver
npm install
npm run verify
```

## Example contract

### Character checks

The [comparator scanner](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/internal/trim-comparator-whitespace.js) reads one UTF-16 code unit at a time, yielding `undefined` past the end. In that setting, `isDigit` recognizes ASCII digits and `isLetter` recognizes uppercase and lowercase English letters. `isIdentifierCharacter` accepts their union plus the hyphen. `isVersionStart` accepts digits and the three wildcard characters.

```js
// @ensures result === (char === 'x' || char === 'X' || char === '*' || (char !== undefined && char >= '0' && char <= '9'))
```

For longer strings the comparisons are lexicographic. It is up to the caller to pass a single character. In [`isPrerelease`](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/functions/truncate.js), a positive answer implies at least three code units and `prepatch` gives a positive answer. The [range helpers](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/classes/range.js) recognize the empty comparator and the null set, check wildcard examples and reject misplaced concrete components in examples such as `x.1.2`.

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

When both strings contain only digits, [`compareIdentifiers`](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/internal/identifiers.js) converts each to a JavaScript number. Rounding maps both to 9007199254740992. This came from a runtime boundary test. The character proofs stop before numeric conversion.

## Version ordering and helpers

- The [version class](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/classes/semver.js) compares integer triples in major, minor, patch order. We checked the sign of the comparison, exact equality, precedence of releases over prereleases with the same triple, and the different numeric limits for version components and prerelease conversion.
- The [identifier comparisons](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/internal/identifiers.js) order integer inputs in both directions. The fork inlines the digit tests and explicitly converts each input to a string. Its integer contracts exclude the large numeric strings in the bug above.
- [Range intersection decisions](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/ranges/subset.js) prefer the stricter lower or upper bound, including exclusive bounds when versions compare equal. [Difference labels](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/functions/diff.js) follow the first unequal component and whether the higher version has a prerelease.
- The [cache of parsed ranges](https://github.com/bhouston/node-semver/blob/verifyscript-case-study/internal/lrucache.js) no longer has a key after `delete`, and `delete` returns whether the key was there.

## Why coverage stops here

Most public operations first construct a `SemVer` or `Range`. The helper proofs leave the complete parsing process open. `hyphenReplace` uses a closure ([#491](https://github.com/bhouston/verifyscript/issues/491)), and `replaceStars` depends on values calculated during module initialization ([#2785](https://github.com/bhouston/verifyscript/issues/2785)).
