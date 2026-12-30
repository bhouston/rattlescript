---
title: Verifying Day.js with VerifyScript
sidebar_label: Day.js
---

# Verifying Day.js with VerifyScript

[Day.js](https://github.com/iamkun/dayjs) implements date, time and duration operations. We verified contracts on **51 of 523 functions and methods**.

## Bugs found

| Bug                                                                                                                                                  | Affected                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **A negative duration becomes positive.** Parsing `-PT1M` gives 60 seconds.                                                                          | `dayjs.duration`                                                                        |
| **Noon is labeled as morning.** 12:30 at night and 12:30 in the day look the same on a 12-hour clock. Day.js's own Arabic test uses the same cutoff. | `format('A')` in the locales ar, ar-dz, ar-iq, ar-kw, ar-ly, ar-ma, ar-sa, ar-tn and km |
| **Swedish ordinals have the wrong ending.** The 11th and 12th are written `11a` and `12a` instead of `11e` and `12e`.                                | `format('Do')` in the locales sv and sv-fi                                              |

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

## Locale and duration coverage

The study scanned the functions under `src` and tried contracts on more than 80 functions. Of the 51 proofs, 35 cover locale callbacks. We moved 20 time-of-day functions and 15 ordinal functions from object properties to named constants in their original modules. The locale objects still reference the same arrow bodies. We compared the old and new functions for every minute of the day and for ordinals 1 through 366 with three period arguments. All 45,270 results agreed.

- The [Chinese formatter](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/zh-cn.js) returns the midday label from 11:00 through 12:59. Its ordinal formatter uses the day suffix for periods other than `W`.
- In [Russian](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/ru.js), Belarusian and Ukrainian, the plural helpers take three forms separated by underscores. For a nonnegative integer ending in 11 through 14, the contract selects the third form. Czech and Slovak proofs give a necessary condition for the plural branch. Polish, Slovenian and Breton contracts also check number-dependent choices.
- The duration formatter checks the sign of integer components and omits zero components. The big integer plugin checks the primitive type. We left 90 identical locale callbacks that simply return their input outside the study.

The [English ordinal formatter](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/src/locale/en.js) intentionally falls back to `th` after reading a missing suffix. The verifier reports an out-of-bounds access before considering the fallback ([#1501](https://github.com/bhouston/verifyscript/issues/1501)). In the duration class a constructor may return a different object, which blocks isolated method checks such as `asMilliseconds`.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 25 of the 51 contracts allow only one result for each permitted input, and 7 of these repeat the body of the function. Another 24 allow more than one result for some input. The review gives no answer for the other 2.

## Run it yourself

From the [Day.js study branch](https://github.com/bhouston/dayjs/tree/verifyscript-contracts), run the [full verification command](https://github.com/bhouston/dayjs/blob/verifyscript-contracts/VERIFYSCRIPT.md) with the VerifyScript CLI on your path. To check the example alone, run `vsc check --isolated src/plugin/duration/index.js`.
