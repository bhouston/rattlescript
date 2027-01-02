---
title: Formal Verification of validator.js
sidebar_label: validator.js
---

# Formal Verification of validator.js

[validator.js](https://github.com/validatorjs/validator.js) checks and cleans up text, such as email addresses, card numbers, tax numbers and dates. We previously verified contracts on **280 of 379 functions and methods** and found that `isCreditCard` accepts `5108`, and that the rules for many countries reject valid numbers or accept invalid ones.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 280 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  207 |                64 |               102 |             15 |   147 |         7 |       9 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/validator.js.git
cd validator.js
npm install
npm run verify
```

The batch review reproduced 271 of the 280 contract proofs and left 9 unmatched.

## Example contract

The last digit of an ISBN-13 is a check digit. [`hasIsbn13Checksum`](https://github.com/bhouston/validator.js/blob/verifyscript-contracts/src/lib/isISBN.js) compares it with the other twelve digits:

```js
/**
 * @param {readonly int[]} digits
 * @returns {boolean}
 * @requires digits.length === 13 && digits.every((d) => 0 <= d && d <= 9)
 * @ensures result === (digits[12] === (10 - ((digits[0] + 3 * digits[1] + digits[2] + 3 * digits[3] + digits[4] + 3 * digits[5] + digits[6] + 3 * digits[7] + digits[8] + 3 * digits[9] + digits[10] + 3 * digits[11]) % 10)) % 10)
 */
```

The digits count once and three times in turn, and the check digit completes the sum to a multiple of ten. The contract gives the exact answer for every ISBN with 13 digits. It does not say that the number starts with 978 or 979, because the code does not check that.

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                                                                                          | Affected                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Four digits count as a credit card number.** `isCreditCard('5108')` is `true`. ([known](https://github.com/validatorjs/validator.js/issues/2717))                                                                                                                                                                                                                                          | `isCreditCard`                      |
| **Some Discover cards are rejected.** `6442732732732731` is in the range 644 to 649 and passes the Luhn check.                                                                                                                                                                                                                                                                               | `isCreditCard`                      |
| **Impossible coordinates are accepted in degrees, minutes and seconds.** A longitude of 799° and a latitude that points east are valid. ([known](https://github.com/validatorjs/validator.js/pull/2922))                                                                                                                                                                                     | `isLatLong`                         |
| **Irish VAT numbers with two letters are rejected.** `IE1234567FA` has the format in use since 2013. ([known](https://github.com/validatorjs/validator.js/pull/2991))                                                                                                                                                                                                                        | `isVAT`                             |
| **Spanish VAT numbers of individuals are rejected**, such as `ES12345678Z`. ([known](https://github.com/validatorjs/validator.js/pull/2994))                                                                                                                                                                                                                                                 | `isVAT`                             |
| **Chilean tax numbers with the check digit K are rejected**, such as `12345678-K`. ([known](https://github.com/validatorjs/validator.js/pull/2992))                                                                                                                                                                                                                                          | `isVAT`                             |
| **New codes are missing.** The currencies `XCG`, `ZWG` and `XAD` and the scripts `Berf`, `Hntl` and `Seal` are rejected. ([known](https://github.com/validatorjs/validator.js/pull/2842)) ([known](https://github.com/validatorjs/validator.js/pull/2936))                                                                                                                                   | `isISO4217`, `isISO15924`           |
| **Finnish identity codes with the century signs added in 2023 are rejected**, such as `131052Y308T`. ([known](https://github.com/validatorjs/validator.js/pull/2948))                                                                                                                                                                                                                        | `isIdentityCard`, `isTaxID`         |
| **Swedish plates that end in 0 are rejected**, such as `ABC 120`.                                                                                                                                                                                                                                                                                                                            | `isLicensePlate`                    |
| **Brazilian plates may have any text after them.** `ABC1D23xyz` is valid. ([known](https://github.com/validatorjs/validator.js/pull/2782))                                                                                                                                                                                                                                                   | `isLicensePlate`                    |
| **Passport numbers of Mozambique and the Philippines may have extra characters.** `AB1234567xyz` is valid for `MZ`. ([known](https://github.com/validatorjs/validator.js/pull/2790))                                                                                                                                                                                                         | `isPassportNumber`                  |
| **A lower-case country code throws a `TypeError`.** `isPassportNumber('AB1234567', 'am')` fails, although the function converts the code to upper case in its first check. ([known](https://github.com/validatorjs/validator.js/pull/2821))                                                                                                                                                  | `isPassportNumber`                  |
| **A product barcode counts as an ISBN.** `4006381333931` does not start with 978 or 979. ([known](https://github.com/validatorjs/validator.js/pull/2951))                                                                                                                                                                                                                                    | `isISBN`                            |
| **SegWit addresses for scripts are rejected.** These addresses start with `bc1q` and have 62 characters. ([known](https://github.com/validatorjs/validator.js/pull/2775))                                                                                                                                                                                                                    | `isBtcAddress`                      |
| **Test network addresses that start with `n` are rejected**, but those that start with `m` are accepted. ([known](https://github.com/validatorjs/validator.js/pull/2958))                                                                                                                                                                                                                    | `isBtcAddress`                      |
| **Container numbers of the wrong length are accepted.** `HLBU1234567890` has 14 characters instead of 11. ([known](https://github.com/validatorjs/validator.js/issues/2772))                                                                                                                                                                                                                 | `isISO6346`, `isFreightContainerID` |
| **Some Greek letters with an accent are not alphanumeric.** For `el-GR`, `καλό` passes `isAlpha` and fails here. ([known](https://github.com/validatorjs/validator.js/pull/2789))                                                                                                                                                                                                            | `isAlphanumeric`                    |
| **Phone numbers may contain symbols.** For `es-ES`, `\|12345678` is valid. The rules for `ar-PS`, `ar-SA`, `ar-SY`, `es-GT`, `es-HN`, `id-ID`, `ko-KR` and `vi-VN` have the same mistake. ([known](https://github.com/validatorjs/validator.js/pull/2970)) ([known](https://github.com/validatorjs/validator.js/pull/2963)) ([known](https://github.com/validatorjs/validator.js/pull/2950)) | `isMobilePhone`                     |
| **Spaces and hyphens count as digits.** For `sr-RS`, `06-----` is valid. `id-ID` has the same mistake with spaces.                                                                                                                                                                                                                                                                           | `isMobilePhone`                     |
| **Lower-case letters give the wrong answer in Irish and Finnish tax numbers.** `1234577IA` is valid and `1234577ia` is not, although the format allows both.                                                                                                                                                                                                                                 | `isTaxID`                           |
| **Italian tax codes with replaced digits use the wrong value for the letter.** `DMLPRY77D15H50MX` is rejected and `DMLPRY77D15H50MF` is accepted. ([known](https://github.com/validatorjs/validator.js/issues/2988))                                                                                                                                                                         | `isTaxID`                           |
| **Some Ukrainian tax numbers are rejected**, such as `9010000009`. The check digit uses a remainder that can be negative.                                                                                                                                                                                                                                                                    | `isTaxID`                           |
| **Underscores and other symbols count as letters or separators in tax numbers.** `CY_1234567_` is valid for Cyprus and `12x345x678/0001-95` for Brazil. Albania, Indonesia, Ireland, Mexico and Nicaragua have similar mistakes. ([known](https://github.com/validatorjs/validator.js/pull/2876)) ([known](https://github.com/validatorjs/validator.js/pull/2980))                           | `isVAT`                             |
| **Mexican tax numbers of companies with `&` are rejected**, such as `A&B850101AB1`.                                                                                                                                                                                                                                                                                                          | `isVAT`                             |
| **Portuguese plates may have symbols between the groups.** `AA+12+34` is valid.                                                                                                                                                                                                                                                                                                              | `isLicensePlate`                    |
| **Finnish plates may be too long.** `AAA00000` is valid, but the rule names 4 to 7 characters.                                                                                                                                                                                                                                                                                               | `isLicensePlate`                    |
| **Irish postal codes may have underscores.** `D02 ____` is valid.                                                                                                                                                                                                                                                                                                                            | `isPostalCode`                      |
| **The prefixes `0x` and `0h` count as part of an ObjectId.** `0x0123456789012345678901` is valid. ([known](https://github.com/validatorjs/validator.js/pull/2777))                                                                                                                                                                                                                           | `isMongoId`                         |
| **Texts that no encoder produces are accepted.** `AAAAA` is valid Base64 for URLs, and `A.A.A` is a valid token. ([known](https://github.com/validatorjs/validator.js/pull/2647))                                                                                                                                                                                                            | `isBase64`, `isJWT`                 |
| **Impossible padding is accepted.** `I=======` is valid Base32. ([known](https://github.com/validatorjs/validator.js/pull/2852))                                                                                                                                                                                                                                                             | `isBase32`                          |
| **Numbers without digits are accepted.** `e5` and `-.` are valid. ([known](https://github.com/validatorjs/validator.js/pull/2831)) ([known](https://github.com/validatorjs/validator.js/issues/2090))                                                                                                                                                                                        | `isFloat`                           |
| **An unknown locale accepts the word `undefined` as a decimal separator.** With the locale `xx-XX`, `d0` is numeric. `isDecimal` throws an error for this locale. ([known](https://github.com/validatorjs/validator.js/issues/2862)) ([known](https://github.com/validatorjs/validator.js/pull/2926))                                                                                        | `isNumeric`, `isFloat`              |
| **Empty parts are accepted in a locale.** `en-US-1---` is valid. ([known](https://github.com/validatorjs/validator.js/pull/2927))                                                                                                                                                                                                                                                            | `isLocale`                          |
| **Control characters count as full-width.** This includes the line break.                                                                                                                                                                                                                                                                                                                    | `isFullWidth`, `isVariableWidth`    |
| **Strict date checks reject the years 0000 to 0099.** `0022-01-01` is a valid date. ([known](https://github.com/validatorjs/validator.js/issues/2517)) ([known](https://github.com/validatorjs/validator.js/pull/2779))                                                                                                                                                                      | `isISO8601`                         |

The first seventeen bugs appear with ordinary inputs. The others need unusual inputs, and the last one needs an extreme date.

### Four digits count as a credit card number

**The contract.** `matchesProvider` tests a number against the pattern of one card provider. Card numbers have 13 to 19 digits, so the contract promises such a length for every accepted number.

**The error.** VerifyScript finds a counterexample with 20 digits for Mastercard. The pattern is a list of alternatives without a group around it. Only the first one has to match at the start, and only the last one has to match at the end:

```js
validator.isCreditCard('5108');
// true
validator.isCreditCard('5108', { provider: 'mastercard' });
// true
```

**The correct behavior.** Both calls return `false`. A Mastercard number has 16 digits. The patterns of the other providers match the whole number.

### Irish VAT numbers with two letters are rejected

**The contract.** Since 2013, Irish VAT numbers can have seven digits and two letters, where the second letter is A or H. The contract promises that these numbers are accepted.

**The error.** VerifyScript finds the counterexample `0000000AA`. The pattern allows `W` as the only second letter:

```js
validator.isVAT('IE1234567FA', 'IE');
// false
validator.isVAT('IE1234567AW', 'IE');
// true
```

**The correct behavior.** The first call returns `true`. The numbers of Spanish individuals and Chilean numbers with the check digit K are missing in the same way.

### Impossible coordinates are accepted

**The contract.** With `checkDMS`, `isLatLong` checks degrees, minutes and seconds. A longitude is at most 180 degrees, and a latitude points north or south.

**The error.** VerifyScript finds counterexamples for both rules. The pattern for the longitude allows up to 799 degrees. The text after the seconds can be any letters, so the direction is not checked:

```js
validator.isLatLong('40° 26′ 46″ N, 799° 58′ 56″ E', { checkDMS: true });
// true
validator.isLatLong('40° 26′ 46″ E, 79° 58′ 56″ N', { checkDMS: true });
// true
```

**The correct behavior.** Both calls return `false`. Without `checkDMS`, the function rejects a longitude above 180.

### Finnish identity codes with new century signs are rejected

**The contract.** The sign after the birth date names the century. Since 2023, Finland also uses `Y`, `X`, `W`, `V` and `U` for the 1900s and `B` to `F` for the 2000s. The contract promises that a code with a new sign is accepted if its check character is right.

**The error.** VerifyScript finds a counterexample with the sign `Y`:

```js
validator.isIdentityCard('131052Y308T', 'FI');
// false
validator.isIdentityCard('131052-308T', 'FI');
// true
```

**The correct behavior.** Both calls return `true`. The check character does not depend on the sign.

### Some Greek letters with an accent are not alphanumeric

**The contract.** Every letter is a letter or a digit. For each locale, the contract promises that `isAlphanumeric` accepts every letter that `isAlpha` accepts.

**The error.** The contract is proved for all locales except Greek. The counterexample is `Ό`. The pattern for letters and digits covers `Α` to `ω`, and letters such as `Ό`, `ό` and `ύ` are outside this range:

```js
validator.isAlpha('καλό', 'el-GR');
// true
validator.isAlphanumeric('καλό', 'el-GR');
// false
```

**The correct behavior.** Both calls return `true`.

## Suspected bugs

| Suspected bug                                                                                                                                                                      | Affected         | Why we are not sure                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| **Swedish tax numbers with the century use the wrong digits.** `640823-3234` is valid and `19640823-3234` is not. ([known](https://github.com/validatorjs/validator.js/pull/3019)) | `isTaxID`        | The project's tests list `19640823-3233` as valid.                                 |
| **Indian tax numbers with letters are rejected**, such as `27AAPFU0939F1ZV`.                                                                                                       | `isVAT`          | The project's tests expect 15 digits.                                              |
| **Honduras and Panama accept only the country code.** `HN` and an empty text are valid, and every number is rejected.                                                              | `isVAT`          | The project's tests list `HN` and `PA` as valid.                                   |
| **`toInt('12abc')` is 12.** The documentation says that the result is `NaN` if the input is not an integer. ([known](https://github.com/validatorjs/validator.js/pull/1629))       | `toInt`          | A project test expects 2 for `2.4`.                                                |
| **Older Bitcoin addresses may have 40 characters.** The longest real address has 35.                                                                                               | `isBtcAddress`   | The limit is written in the pattern, and the function does not check the checksum. |
| **Czech plates may end in a hyphen**, such as `Z0000-`.                                                                                                                            | `isLicensePlate` | The pattern allows a hyphen at any place.                                          |
| **An empty algorithm accepts a text with the word `undefined`.** `isHash('0{undefined}', '')` is `true`. ([known](https://github.com/validatorjs/validator.js/issues/2295))        | `isHash`         | The documentation does not describe unknown algorithms.                            |

## Why coverage stops here

Most checks of a format have a contract. The functions around them often do not, because they read an object with options. Support for merging options with their defaults would extend the coverage the most, followed by contracts on callbacks and by regular expressions made at run time.

| Limitation                                                                  | Functions | Example                  | Issue                                                                                                                                                                               |
| --------------------------------------------------------------------------- | --------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merging options with their defaults, and writes to a calculated key         | 19        | `merge`                  | [#1946](https://github.com/bhouston/verifyscript/issues/1946), [#1582](https://github.com/bhouston/verifyscript/issues/1582), [`for...in`](../supported/older-javascript.md#for-in) |
| Callbacks and functions inside another function cannot have a contract      | 18        | `cleanUpProtocol`        | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                         |
| Calls of a function that is not verified for another reason in this table   | 9         | `isPort`                 |                                                                                                                                                                                     |
| Regular expressions made at run time with `new RegExp`                      | 8         | `whitelist`              | [#1931](https://github.com/bhouston/verifyscript/issues/1931)                                                                                                                       |
| Tables of functions or patterns, read with a calculated key                 | 6         | `isTaxID`                | [#1928](https://github.com/bhouston/verifyscript/issues/1928), [#1929](https://github.com/bhouston/verifyscript/issues/1929)                                                        |
| Facts about `Date` objects                                                  | 6         | `toDate`                 | [#1937](https://github.com/bhouston/verifyscript/issues/1937)                                                                                                                       |
| An empty object as the default value of a parameter                         | 5         | `isIP`                   | [#1897](https://github.com/bhouston/verifyscript/issues/1897)                                                                                                                       |
| Parameters that are an object or another type                               | 5         | `isRgbColor`             | [#1927](https://github.com/bhouston/verifyscript/issues/1927)                                                                                                                       |
| `call` on a built-in function, such as `toString.call`                      | 3         | `typeOf`                 | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                  |
| Arrays inside an options object, and parameters that are a text or an array | 3         | `isISO31661Alpha2`       | [#1938](https://github.com/bhouston/verifyscript/issues/1938), [#1412](https://github.com/bhouston/verifyscript/issues/1412)                                                        |
| Groups of a regular expression in `match` and `replace`                     | 3         | `isHSL`                  | [#1936](https://github.com/bhouston/verifyscript/issues/1936), [#1943](https://github.com/bhouston/verifyscript/issues/1943)                                                        |
| The `arguments` object                                                      | 2         | `isByteLength`           | [On purpose](../supported/older-javascript.md#arguments)                                                                                                                            |
| `hasOwnProperty` on an options object                                       | 2         | `isFloat`                | [#1945](https://github.com/bhouston/verifyscript/issues/1945)                                                                                                                       |
| Helpers that are used only in contracts, so we do not count them            | 2         | `luhnValue`              |                                                                                                                                                                                     |
| Trusted functions, which the check does not prove                           | 2         | `assertString`           | [#1926](https://github.com/bhouston/verifyscript/issues/1926), [#1937](https://github.com/bhouston/verifyscript/issues/1937)                                                        |
| Formats that accept only the country code, so there is nothing to promise   | 2         | `vatHN`                  |                                                                                                                                                                                     |
| Facts about a text after `toUpperCase`                                      | 1         | `hasValidIbanChecksum`   | [#1941](https://github.com/bhouston/verifyscript/issues/1941)                                                                                                                       |
| The number that `parseInt` gives                                            | 1         | `toInt`                  | [#1942](https://github.com/bhouston/verifyscript/issues/1942)                                                                                                                       |
| Sums of decimal numbers                                                     | 1         | `scorePassword`          | [#1643](https://github.com/bhouston/verifyscript/issues/1643)                                                                                                                       |
| Objects whose fields are set in a loop                                      | 1         | `parseMailtoQueryString` | [#1582](https://github.com/bhouston/verifyscript/issues/1582)                                                                                                                       |

Other limitations made us rewrite code or drop a claim:

- Regular expressions with a lookahead ([#1932](https://github.com/bhouston/verifyscript/issues/1932)), a backreference ([#1933](https://github.com/bhouston/verifyscript/issues/1933)), an anchor inside a group ([#1934](https://github.com/bhouston/verifyscript/issues/1934)), or the `i` flag with characters outside ASCII ([#1745](https://github.com/bhouston/verifyscript/issues/1745)) are refused.
- A variable cannot hold one of two regular expressions ([#1930](https://github.com/bhouston/verifyscript/issues/1930)).
- Sets with more than 128 entries are refused ([#1935](https://github.com/bhouston/verifyscript/issues/1935)).
- Proofs about checksums that read a text character by character ([#1939](https://github.com/bhouston/verifyscript/issues/1939)) and about two replacements in a row ([#1590](https://github.com/bhouston/verifyscript/issues/1590)) stay undecided.
- With `--isolated`, a function named `escape` is refused ([#1947](https://github.com/bhouston/verifyscript/issues/1947)).

## Scope

- The contracts cover the characters and lengths of formats, check digits, and lists of official codes. Some contracts state only part of a format.
- They do not cover the options of most functions, or email addresses and URLs as a whole.
- A contract with `@requires` leaves out the inputs of a bug. Without it, the check reports the counterexamples described above.
- `assertString` and `isDate` are trusted and not checked.
- Checksums work on arrays of digits, and tables of patterns are `switch` statements. Many country rules are functions of their own. The project's 323 tests pass before and after these changes. One behavior differs: `isPostalCode`, `isMobilePhone` and `isCreditCard` throw their own error for a name such as `constructor`, where the original code throws a `TypeError`.
- The study covers the folder `src`.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 271 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 207 core proofs conditional. The review flagged assignments in merge.js and timed out on four postconditions. A check depending on one of those postconditions could not use it. See [how to interpret these checks](index.md#comparing-check-settings).
