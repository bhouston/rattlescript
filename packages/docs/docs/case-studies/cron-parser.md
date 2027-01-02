---
title: Formal Verification of cron-parser
sidebar_label: cron-parser
---

# Formal Verification of cron-parser

[cron-parser](https://github.com/harrisiirak/cron-parser) reads cron expressions and calculates when they run, with time zones and daylight saving time. We used VerifyScript to formally check contracts on **52 functions and methods** and found **4 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/cron-parser.git
cd cron-parser
npm ci
npm run verify
```

## Example contract

[`findLastSecondBefore`](https://github.com/bhouston/cron-parser/blob/verifyscript-case-study/src/utils/calendar.ts) finds the moment of a clock change with a binary search. The contract says that the result lies in the range and that the change happens in the second after it.

```ts
/**
 * @numeric int
 * @pure isLater
 * @requires earlier < later
 * @requires earlier >= -8640000000000 && later <= 8640000000000
 * @requires !isLater(earlier) && isLater(later)
 * @ensures range: result >= earlier && result < later
 * @ensures before: !isLater(result)
 * @ensures after: result === -1 || isLater(result + 1)
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                   | Affected                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **A hashed day does not exist in the month.** `0 0 H/30 2 *` throws “Invalid explicit day of month definition” with `hashSeed: 'job-2'`, because it picks February 30. ([known](https://github.com/harrisiirak/cron-parser/pull/492)) | `CronExpressionParser.parse` |
| **A hashed weekday is a Sunday twice as often as any other day.** Of 8000 seeds for `0 0 * * H`, 1968 give Sunday, and each other day gets about 1000. ([known](https://github.com/harrisiirak/cron-parser/pull/530))                 | `CronExpressionParser.parse` |
| **Setting the current weekday moves a Sunday by a week.** On Sunday, 7 January 2024, `setDay(getDay())` gives 31 December 2023.                                                                                                       | `CronDate.setDay`            |
| **The month `JUL` counts as a “last” character.** `hasLastChar` is `true` for the month in `0 0 1 JUL *`, and `false` for `jul` and `7`. This has no effect on the runs.                                                              | `CronField.hasLastChar`      |

### A hashed day does not exist in the month

**The contract.** The documentation says that a step wider than the range “falls back to a single random occurrence within it”. A single hashed day has to exist in the longest scheduled month. A plain `H` keeps this promise.

**The error.** VerifyScript gives the day 30 for a month with 29 days. The parser limits only a plain `H` to the length of the month, and not `H/30` or `H(1-31)`.

```js
CronExpressionParser.parse('0 0 H/30 2 *', { hashSeed: 'job-1' }).stringify(); // "0 0 25 2 *"
CronExpressionParser.parse('0 0 H/30 2 *', { hashSeed: 'job-2' });
// Error: Invalid explicit day of month definition
```

Of the seeds `job-0` to `job-399`, 9 fail for `0 0 H/30 2 *`, 33 for `0 0 H/40 2 *` and 17 for `0 0 H(1-31) 2 *`.

**The correct behavior.** Every seed gives a day from 1 to 29.

### A hashed weekday is a Sunday twice as often as any other day

**The contract.** The documentation says that `H` picks a random value of the field, to spread the load. Two positions that a hash can pick must stand for two different days.

**The error.** VerifyScript refutes this for the positions 0 and 7. The parser picks one of the eight numbers from 0 to 7, and both ends are Sunday.

```js
const days = [0, 0, 0, 0, 0, 0, 0];
for (let i = 0; i < 8000; i++) {
  days[CronExpressionParser.parse('0 0 * * H', { hashSeed: 's' + i }).fields.dayOfWeek.values[0]]++;
}
days; // [1968, 996, 1038, 1025, 1007, 958, 1008]
```

**The correct behavior.** Each day gets about 1143 of the 8000 seeds.

### Setting the current weekday moves a Sunday by a week

**The contract.** [`getDay`](https://github.com/bhouston/cron-parser/blob/verifyscript-case-study/src/CronDate.ts) returns 0 for Sunday. Setting a date to the weekday that it already has must not move it.

**The error.** VerifyScript refutes this for a Sunday. `setDay` passes the number to Luxon, where Sunday is 7, so 0 means the Sunday before.

```js
const date = new CronDate('2024-01-07T00:00:00Z', 'UTC');
date.setDay(date.getDay());
date.toISOString(); // "2023-12-31T00:00:00.000Z"
```

**The correct behavior.** The date stays 7 January 2024.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                  | Affected                     | Why we are not sure                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ----------------------------------------------------------------- |
| **An invalid number or an empty text means the current time.** `currentDate: NaN` and `currentDate: ''` start from now. An invalid `Date` throws an error.                                                                     | `CronExpressionParser.parse` | The values may count as a missing date on purpose.                |
| **`reset` to a date before the start stops the search.** With `startDate` on 10 January 2024, `reset` to 1 January makes `next()` throw “Out of the time span range”. The same date as `currentDate` starts at the start date. | `CronExpression.reset`       | The error may be the intended answer to a date outside the range. |

## Why coverage stops here

The calendar calculations use values extracted from larger methods. Those proofs leave the behavior of Luxon’s `DateTime` objects and the state retained by `seededRandom` outside the check ([#491](https://github.com/bhouston/verifyscript/issues/491)).
