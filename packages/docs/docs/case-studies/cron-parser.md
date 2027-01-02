---
title: Formal Verification of cron-parser
sidebar_label: cron-parser
---

# Formal Verification of cron-parser

[cron-parser](https://github.com/harrisiirak/cron-parser) reads cron expressions and calculates when they run, with time zones and daylight saving time. We verified contracts on **52 of 234 functions and methods** and found that some hash seeds make a valid expression fail, that a hashed weekday is a Sunday twice as often as any other day, and that setting the current weekday moves a Sunday by a week.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 52 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   21 |                31 |                19 |              1 |    20 |        12 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/cron-parser.git
cd cron-parser
npm ci
npm run verify
```

The batch review reproduced all 52 contract proofs.

## Example contract

[`findLastSecondBefore`](https://github.com/bhouston/cron-parser/blob/verifyscript-contracts/src/utils/calendar.ts) finds the moment of a clock change with a binary search. The contract says that the result lies in the range and that the change happens in the second after it.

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

**The contract.** [`getDay`](https://github.com/bhouston/cron-parser/blob/verifyscript-contracts/src/CronDate.ts) returns 0 for Sunday. Setting a date to the weekday that it already has must not move it.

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

Every date in cron-parser is an object of the class `DateTime` from the package Luxon. VerifyScript cannot follow an object of a class from a package in a field of another class, so almost all of `CronDate` is out of reach. The search for the next run builds on it. Support for such fields would extend coverage the most.

The table lists all 182 functions that are not verified. Each counts once, under its main blocker.

| Limitation                                                                | Functions | Example                      | Issue                                                                                                                        |
| ------------------------------------------------------------------------- | --------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A field that holds an object of a class from a package                    | 51        | `CronDate.addHour`           | [#2275](https://github.com/bhouston/verifyscript/issues/2275)                                                                |
| Static getters                                                            | 26        | `CronHour.min`               | [#1721](https://github.com/bhouston/verifyscript/issues/1721)                                                                |
| Callbacks, local functions and functions that return a function           | 25        | `seededRandom`               | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Classes with a member named by a symbol, or with an optional field        | 16        | `CronExpression.next`        | [#1734](https://github.com/bhouston/verifyscript/issues/1734), [#1902](https://github.com/bhouston/verifyscript/issues/1902) |
| Getters that only return a field                                          | 16        | `CronField.isWildcard`       | Nothing to state                                                                                                             |
| Private static methods, and static methods that use `this`                | 15        | `CronFieldCollection.from`   | [#2276](https://github.com/bhouston/verifyscript/issues/2276), [#1840](https://github.com/bhouston/verifyscript/issues/1840) |
| Arrays of numbers and texts, and arrays of a union of numbers in a class  | 14        | `CronField.values`           | [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2278](https://github.com/bhouston/verifyscript/issues/2278) |
| TypeScript enums                                                          | 8         | `CronDate.addUnit`           | By design                                                                                                                    |
| Options with defaults, results that hold arrays of objects, and `require` | 7         | `CronExpressionParser.parse` | [#1897](https://github.com/bhouston/verifyscript/issues/1897), [#1990](https://github.com/bhouston/verifyscript/issues/1990) |
| Methods that call an imported function                                    | 4         | `CronField.findNearestValue` | [#1663](https://github.com/bhouston/verifyscript/issues/1663)                                                                |

Four more limitations changed our work. The check stops with an internal error if a part of a split text goes directly into a checked function ([#2274](https://github.com/bhouston/verifyscript/issues/2274)). Casts in the form `<Type>value` are not supported ([#2279](https://github.com/bhouston/verifyscript/issues/2279)). A private field with the initial value `false` needs a declared type. The proof that a hashed value stays between two variable bounds is inconclusive, so the contract covers its distance from the lower bound ([#2280](https://github.com/bhouston/verifyscript/issues/2280)).

## Scope

We tried every function in `src`. The contracts cover the calendar, the search in the values of a field, hashed values, ranges and steps, the syntax of fields and crontab lines, and the text of ranges.

Most of these calculations are parts of larger methods. The branch moves them into small functions in [`src/utils`](https://github.com/bhouston/cron-parser/tree/verifyscript-contracts/src/utils), and the methods call them. The 624 tests of the project pass before and after these changes.

VerifyScript cannot check the classes as a whole. We noticed the bugs while we read the code to write its contracts. For each one, a contract describes the calculation in question on a small model. VerifyScript refuted it, and we confirmed the bug by calling the original code. A `@requires` that is narrower than the callers need names a known limit. One is a list with 7 and without 0 in `removeSundayAlias`, which the project has [a report](https://github.com/harrisiirak/cron-parser/issues/521) about. We had read that report before, so it is not among the bugs above.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 52 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 21 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
