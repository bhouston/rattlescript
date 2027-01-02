---
title: Formal Verification of Day.js
sidebar_label: Day.js
---

# Formal Verification of Day.js

[Day.js](https://github.com/iamkun/dayjs) implements date, time and duration operations. We verified contracts on **97 of 523 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 97 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                97 |                53 |              7 |    36 |         1 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/dayjs.git
cd dayjs
npm ci
npm run verify
```

The batch review reproduced all 97 contract proofs.

## Example contract

For a finite duration component, [`roundNumber`](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/plugin/duration/index.js) cannot cross zero or increase the magnitude. For instance, −1.5 rounds to −1.

```js
/**
 * @param {float64} number
 * @returns {float64}
 * @requires Number.isFinite(number)
 * @ensures result >= 0 || number < 0
 * @ensures result <= 0 || number > 0
 * @ensures Math.abs(result) <= Math.abs(number)
 */
```

The same sign and magnitude bounds hold for [`absFloor`](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/utils.js). They allow zero and do not specify the exact rounded value. Other contracts check the sign test in `isNegative`, the magnitude returned by `absolute` on finite numbers and the distinction between `undefined` and other values in `isUndefined`. Calendar arithmetic remains outside these proofs.

## Bugs found

| Bug                                                                                                                                                                                            | Affected                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **A negative duration becomes positive.** Parsing `-PT1M` gives 60 seconds.                                                                                                                    | `dayjs.duration`                                                                        |
| **Noon is labeled as morning.** 12:30 at night and 12:30 in the day look the same on a 12-hour clock. Day.js's own Arabic test uses the same cutoff.                                           | `format('A')` in the locales ar, ar-dz, ar-iq, ar-kw, ar-ly, ar-ma, ar-sa, ar-tn and km |
| **Swedish ordinals have the wrong ending.** The 11th and 12th are written `11a` and `12a` instead of `11e` and `12e`.                                                                          | `format('Do')` in the locales sv and sv-fi                                              |
| **Bengali dates have the wrong ending.** This affects the 3rd, the 4th and every day from the 19th on except the 24th. The 4th is written 4শে instead of 4ঠা, and the 21st 21লা instead of 21শে. | `format('Do')` in the locale bn-bd                                                      |

### A negative duration becomes positive after an ISO round trip

With the duration plugin enabled, serializing and parsing one negative minute changes the sign.

```js
import dayjs from './src';
import duration from './src/plugin/duration';
dayjs.extend(duration);

const text = dayjs.duration(-60, 'seconds').toISOString(); // '-PT1M'
dayjs.duration(text).asSeconds(); // 60, expected -60
```

We ran this example from the source checkout with `tsx`. In the [duration constructor](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/plugin/duration/index.js), the regular expression captures the leading sign in group 1. The constructor takes `d.slice(2)` and computes the duration from the unit fields without applying that sign. The example exercises the parser and serializer together, beyond the arithmetic contracts.

### Arabic time labels give midnight and noon the same marker

In [the Arabic locale](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/ar.js), the formatter chooses the afternoon marker only when the hour is greater than 12. The same comparison appears in `ar-dz`, `ar-iq`, `ar-kw`, `ar-ly`, `ar-ma`, `ar-sa` and `ar-tn`. The Khmer locale `km` makes the same mistake. We ran the formatter for all nine locales.

```js
// With the Arabic locale loaded, using local time
dayjs(new Date(2024, 1, 2, 0, 30))
  .locale('ar')
  .format('h:mm A'); // 12:30 ص
dayjs(new Date(2024, 1, 2, 12, 30))
  .locale('ar')
  .format('h:mm A'); // 12:30 ص
dayjs(new Date(2024, 1, 2, 13, 30))
  .locale('ar')
  .format('h:mm A'); // 1:30 م
```

The contract on the fork describes the current cutoff. To reproduce the failure, change its postcondition to `@ensures result === (hour < 12 ? "ص" : "م")` and run `vsc check --isolated src/locale/ar.js`. VerifyScript gives `hour = 12` and returns the morning marker `ص`.

### Bengali dates get the ending of another day

Bengali has five endings for the days of a month: লা for 1, রা for 2 and 3, ঠা for 4, ই for 5 to 18, and শে for 19 to 31. For example, 21 February, the Language Movement Day, is written ২১শে ফেব্রুয়ারি. The [locale for Bangladesh](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/bn-bd.js) looks the ending up like an English one, by the last digit, and its list has one রা instead of two.

```js
// With the advancedFormat plugin and the locale bn-bd loaded
dayjs(new Date(2024, 0, 3))
  .locale('bn-bd')
  .format('Do'); // 3ঠা, expected 3রা
dayjs(new Date(2024, 0, 4))
  .locale('bn-bd')
  .format('Do'); // 4শে, expected 4ঠা
dayjs(new Date(2024, 0, 19))
  .locale('bn-bd')
  .format('Do'); // 19ই, expected 19শে
dayjs(new Date(2024, 0, 21))
  .locale('bn-bd')
  .format('Do'); // 21লা, expected 21শে
```

We noticed this while writing the contract for `ordinal`. It states the endings of 1 and of 5 to 18, which are right. Of the 31 days of a month, 14 have a wrong ending.

## Why coverage stops here

Most of Day.js is code that adds methods to its class. Each plugin is a function that receives the class and writes new methods to its prototype, so the methods are functions inside another function. The two classes, `Dayjs` and `Duration`, have 57 more methods. Support for the forms that these classes use would extend coverage the most: names with `$`, a `Date` in a field, and a constructor that returns another instance.

The table lists all 426 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                         | Functions | Example                   | Issue                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                                   | 161       | `toObject`                | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| None: locale callbacks that return the number unchanged. They verify, but a contract can only repeat the body, so we left them out | 90        | `ordinal` in `ar`         | Not a limitation                                                                                                                                                                            |
| Plugins and callbacks that add methods to a class while the program runs                                                           | 38        | `localeData` plugin       | On purpose for [methods on a prototype](../supported/older-javascript.md#methods-on-a-prototype)                                                                                            |
| Methods of `Duration`, whose constructor can return another new instance, and the function that calls it                           | 30        | `Duration.asDays`         | [#2891](https://github.com/bhouston/verifyscript/issues/2891)                                                                                                                               |
| Methods of `Dayjs`, whose fields have a `$` in the name and hold a `Date`                                                          | 28        | `Dayjs.isValid`           | [#2892](https://github.com/bhouston/verifyscript/issues/2892), [#2893](https://github.com/bhouston/verifyscript/issues/2893)                                                                |
| Functions that call a method of an object parameter, or return a function                                                          | 12        | `monthDiff`               | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2635](https://github.com/bhouston/verifyscript/issues/2635)                                                                  |
| Functions in an object inside another object, or in an object that is exported directly                                            | 12        | `relativeTime.mm` in `hu` | [#2826](https://github.com/bhouston/verifyscript/issues/2826), [#2894](https://github.com/bhouston/verifyscript/issues/2894)                                                                |
| Functions that use `this` outside a class, most of them in array literals                                                          | 12        | `addInput`                | [On purpose](../supported/older-javascript.md#this-outside-a-class), [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                          |
| `replace` with a function that looks up or changes the match                                                                       | 11        | `preparse` in `ar`        | [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2739](https://github.com/bhouston/verifyscript/issues/2739)                                                                |
| Tables whose entries are arrays                                                                                                    | 8         | `resolveTemplate`         | [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2895](https://github.com/bhouston/verifyscript/issues/2895) |
| Older JavaScript: `arguments`, `delete`, `Array(n)`, and functions that are assigned to a field or assigned again                  | 6         | `padStart`                | [On purpose](../supported/older-javascript.md)                                                                                                                                              |
| Module variables that change, and dictionaries that the module fills                                                               | 5         | `parseLocale`             | [#2289](https://github.com/bhouston/verifyscript/issues/2289), [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2685](https://github.com/bhouston/verifyscript/issues/2685) |
| Calls of a function that is not verified for one of the other reasons                                                              | 5         | `parseFormattedInput`     | Follows from the other rows                                                                                                                                                                 |
| `instanceof` with a class of the project                                                                                           | 2         | `isDayjs`                 | [#2495](https://github.com/bhouston/verifyscript/issues/2495)                                                                                                                               |
| The array of a global match, and a pattern that takes one of two arrays                                                            | 2         | `offsetFromString`        | [#2572](https://github.com/bhouston/verifyscript/issues/2572), [#2577](https://github.com/bhouston/verifyscript/issues/2577)                                                                |
| A local table that is read with a calculated key                                                                                   | 2         | `prettyUnit`              | [#2651](https://github.com/bhouston/verifyscript/issues/2651)                                                                                                                               |
| A number where TypeScript expects a text, and texts in arithmetic                                                                  | 2         | `parseDate`               | [On purpose](../tsconfig.md), because the types have to be right                                                                                                                            |

Of the 161 functions inside another function, 72 are methods that a plugin puts on a prototype and 17 are functions that a plugin adds to `dayjs`. VerifyScript refuses such [changes at run time](../unsupported.md#changing-built-ins-prototypes-and-methods-at-run-time) on purpose, so support for closures alone would not verify them.

## Locale and duration coverage

The study covers all functions under `src`. We tried a contract on every top-level function, every class method and every named function in a locale object. Of the 97 proofs, 71 cover locale callbacks for ordinals and times of day, and 10 cover the texts of relative times. The contracts of 36 ordinal callbacks stand in the locale object itself. We moved 20 time-of-day functions and 15 ordinal functions from object properties to named constants in their original modules. The locale objects still reference the same arrow bodies. We compared the old and new functions for every minute of the day and for ordinals 1 through 366 with three period arguments. All 45,270 results agreed.

- The [Chinese formatter](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/zh-cn.js) returns the midday label from 11:00 through 12:59. Its ordinal formatter uses the day suffix for periods other than `W`.
- The ordinal contracts of five English locales, such as [`en-gb`](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/en-gb.js), give the exact suffix for each day of the year, with `th` for 11, 12 and 13.
- The relative times of [Polish](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/pl.js), Czech, Slovak, Slovenian, Russian, Belarusian, Ukrainian and Breton have contracts for some of their number-dependent forms. In the two Serbian locales, the contract covers the choice of the grammatical case.
- In [Russian](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/ru.js), Belarusian and Ukrainian, the plural helpers take three forms separated by underscores. For a nonnegative integer ending in 11 through 14, the contract selects the third form. Czech and Slovak proofs give a necessary condition for the plural branch. Polish, Slovenian and Breton contracts also check number-dependent choices.
- The duration formatter checks the sign of integer components and omits zero components. The big integer plugin checks the primitive type.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 60 of the 97 contracts allow only one result for each permitted input, and 7 of these repeat the body of the function. Another 35 allow more than one result for some input. The review gives no answer for the other 2.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 97 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
