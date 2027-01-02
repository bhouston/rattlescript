---
title: Formal Verification of validator.js
sidebar_label: validator.js
---

# Formal Verification of validator.js

[validator.js](https://github.com/validatorjs/validator.js) checks and cleans up text, such as email addresses, card numbers, tax numbers and dates. We used VerifyScript to formally check contracts on **280 functions and methods** and found **35 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/validator.js.git
cd validator.js
npm install
npm run verify
```

## Example contract

The last digit of an ISBN-13 is a check digit. [`hasIsbn13Checksum`](https://github.com/bhouston/validator.js/blob/verifyscript-case-study/src/lib/isISBN.js) compares it with the other twelve digits:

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

**The error.** The `shortCard` postcondition checks the specific input `5108` for Mastercard. VerifyScript reports that `matchesProvider` accepts it. The Mastercard pattern is a list of alternatives without a group around it. Only the first alternative has to match at the start, and only the last one has to match at the end. Since `5108` also passes the checksum, the public API accepts it.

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

VerifyScript 0.0.27 verified 272 declarations and reported 10 diagnostics. One is the `shortCard` failure above. The report also lists two trusted declarations.

A defaults merge in the password validator blocks a proof about the unrelated `loose` option in `isBoolean` ([#4343](https://github.com/bhouston/verifyscript/issues/4343)).

Several contracts restrict the inputs to exclude the counterexamples above. The checks trust `assertString` and `isDate`. The handling of options and callbacks such as `cleanUpProtocol` lies outside the format checks ([#491](https://github.com/bhouston/verifyscript/issues/491)).
