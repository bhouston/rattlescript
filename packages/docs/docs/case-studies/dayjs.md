---
title: Formal Verification of Day.js
sidebar_label: Day.js
---

# Formal Verification of Day.js

[Day.js](https://github.com/iamkun/dayjs) implements date, time and duration operations. We used VerifyScript to formally check contracts on **97 functions and methods** and found **4 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/dayjs.git
cd dayjs
npm ci
npm run verify
```

## Example contract

For a finite duration component, [`roundNumber`](https://github.com/bhouston/dayjs/blob/verifyscript-case-study/src/plugin/duration/index.js) cannot cross zero or increase the magnitude. For instance, −1.5 rounds to −1.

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

The same sign and magnitude bounds hold for [`absFloor`](https://github.com/bhouston/dayjs/blob/verifyscript-case-study/src/utils.js). They allow zero and do not specify the exact rounded value. Other contracts check the sign test in `isNegative`, the magnitude returned by `absolute` on finite numbers and the distinction between `undefined` and other values in `isUndefined`. Calendar arithmetic remains outside these proofs.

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

We ran this example from the source checkout with `tsx`. In the [duration constructor](https://github.com/bhouston/dayjs/blob/verifyscript-case-study/src/plugin/duration/index.js), the regular expression captures the leading sign in group 1. The constructor takes `d.slice(2)` and computes the duration from the unit fields without applying that sign. The example exercises the parser and serializer together, beyond the arithmetic contracts.

### Arabic time labels give midnight and noon the same marker

In [the Arabic locale](https://github.com/bhouston/dayjs/blob/verifyscript-case-study/src/locale/ar.js), the formatter chooses the afternoon marker only when the hour is greater than 12. The same comparison appears in `ar-dz`, `ar-iq`, `ar-kw`, `ar-ly`, `ar-ma`, `ar-sa` and `ar-tn`. The Khmer locale `km` makes the same mistake. We ran the formatter for all nine locales.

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

The contract requires the afternoon marker starting at noon. Running `npm run verify` produces a counterexample with `hour = 12` in each of the nine locales. In Arabic the implementation returns `ص` where the contract requires `م`.

### Bengali dates get the ending of another day

Bengali has five endings for the days of a month: লা for 1, রা for 2 and 3, ঠা for 4, ই for 5 to 18, and শে for 19 to 31. For example, 21 February, the Language Movement Day, is written ২১শে ফেব্রুয়ারি. The [locale for Bangladesh](https://github.com/bhouston/dayjs/blob/verifyscript-case-study/src/locale/bn-bd.js) looks the ending up like an English one, by the last digit, and its list has one রা instead of two.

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

We noticed this while writing the contract for `ordinal`. The check now flags the third day. Its model gives `[3ঠা]` where the contract requires `[3রা]`. The public example above confirms that result. Of the 31 days of a month, 14 have a wrong ending.

## Why coverage stops here

The command reports 85 verified declarations and 12 failed postconditions. Nine failures concern noon, two concern Swedish ordinals and one concerns Bengali dates. The duration round trip is a separate public example.

A plugin receives the Day.js class and installs methods on its prototype. Nested functions in plugins such as `toObject` capture values from that setup ([#491](https://github.com/bhouston/verifyscript/issues/491)). The locale lookup in `resolveTemplate` also depends on calculated module constants ([#2785](https://github.com/bhouston/verifyscript/issues/2785)).
