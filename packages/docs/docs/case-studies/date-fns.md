---
title: Formal Verification of date-fns
sidebar_label: date-fns
---

# Formal Verification of date-fns

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates, such as adding a month or finding the end of a quarter. We verified contracts on **147 of 360 functions and methods** and found that a skipped calendar day breaks 23 functions, that `parseISO` accepts invalid times, offsets and weeks, and that `formatISODuration` drops weeks.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 147 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    3 |               144 |                11 |              0 |   134 |         2 |       0 |

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns.git
cd date-fns
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 156 functions. Last checked with VerifyScript 0.0.24.

Some of the contracts are [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/date-fns). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks them together with the branch.

## Example contract

What can `getDaysInMonth` return? This clause allows `NaN` or an integer from 1 through 31. It rules out 32 days but still accepts a one-day month.

```ts
/**
 * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 1 && result <= 31)
 */
```

## Bugs found

| Bug                                                                                                                                                      | Affected                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A skipped calendar day breaks month arithmetic.** When a time zone skips the last day of a month, asking for that day gives the 1st of the next month. | `add`, `addMonths`, `addQuarters`, `addYears`, `eachWeekendOfMonth`, `eachWeekendOfYear`, `endOfMonth`, `endOfQuarter`, `endOfYear`, `getDaysInMonth`, `getWeeksInMonth`, `intervalToDuration`, `isLastDayOfMonth`, `lastDayOfMonth`, `lastDayOfQuarter`, `lastDayOfYear`, `set`, `setMonth`, `setQuarter`, `sub`, `subMonths`, `subQuarters`, `subYears` |
| **Invalid times are accepted.** A fractional hour between 24 and 25 passes.                                                                              | `parseISO`                                                                                                                                                                                                                                                                                                                                                |
| **Oversized offsets are accepted.** An offset of 24 to 99 hours passes.                                                                                  | `parseISO`                                                                                                                                                                                                                                                                                                                                                |
| **An unreadable offset counts as UTC.** `+5:30` instead of `+05:30` gives a valid but wrong date.                                                        | `parseISO`                                                                                                                                                                                                                                                                                                                                                |
| **Week 53 is accepted in a year with 52 weeks.** The result is in the next year.                                                                         | `parseISO`                                                                                                                                                                                                                                                                                                                                                |
| **Weeks are dropped.** One week is written as a zero duration.                                                                                           | `formatISODuration`                                                                                                                                                                                                                                                                                                                                       |

### getDaysInMonth returns 1 for a month of 30 days

**The contract.** The contract on [`getDaysInMonth`](https://github.com/bhouston/date-fns/blob/rattlescript-contracts/pkgs/core/src/getDaysInMonth/index.ts) permits 1. That lower bound matters when a time zone skips the last day of a month.

**The error.** In the time zone Asia/Manila, 30 December 1844 was followed by 1 January 1845.

```js
// with TZ=Asia/Manila
getDaysInMonth(new Date(1844, 11, 10)); // 1
```

The function asks for day 0 of the next month, which is 31 December. That day does not exist in Manila, so the date moves on to 1 January, and `getDate()` returns 1.

**The correct behavior.** That December had 30 days in Manila, so the result is 30.

### Adding one month to November 10 gives January 1

**The error.** In the same time zone, both calls should give December 10.

```js
import { addMonths, subMonths } from 'date-fns';

addMonths(new Date(1844, 10, 10), 1); // January 1, 1845
subMonths(new Date(1845, 0, 10), 1); // January 1, 1845
```

`addMonths` looks up the last day of the target month to decide whether the requested day fits. In Manila it reads 1 as the last day of December, so it moves even the 10th to January 1. `subMonths` calls `addMonths` with a negative amount. The contract for `addMonths` covers an invalid date, a `NaN` amount and an amount of zero, and neither example falls under those clauses.

For December 30, `isLastDayOfMonth` returns `false`. The functions `endOfMonth`, `endOfQuarter`, `endOfYear`, `lastDayOfMonth`, `lastDayOfQuarter` and `lastDayOfYear` all land on January 1.

Four more functions inherit the same error. The first two use month arithmetic, and the other two clamp the day to the month length returned by `getDaysInMonth`.

```js
// with TZ=Asia/Manila
add(new Date(1844, 10, 10), { months: 1 }); // January 1, 1845
sub(new Date(1845, 0, 10), { months: 1 }); // January 1, 1845
setMonth(new Date(1844, 10, 10), 11); // December 1, 1844
setQuarter(new Date(1844, 8, 10), 4); // December 1, 1844
```

**The correct behavior.** Each of these four calls returns December 10, 1844.

The skipped day also occurs in recent dates. Pacific/Kiritimati skipped 31 December 1994, and there all 23 functions in the table give a wrong result.

```js
// with TZ=Pacific/Kiritimati
addYears(new Date(1993, 11, 10), 1); // January 1, 1995
intervalToDuration({ start: new Date(1994, 10, 10), end: new Date(1994, 11, 20) }); // { months: 1, days: -12 }
```

### parseISO accepts times after midnight and oversized offsets

**The contract.** The [tests](https://github.com/bhouston/date-fns/blob/rattlescript-contracts/pkgs/core/src/parseISO/test.ts) expect an invalid date for anything after 24:00. We tried to prove that accepted hours are at most 24 and that time zone hours are at most 23. VerifyScript refuted both claims for the [validation helpers](https://github.com/bhouston/date-fns/blob/rattlescript-contracts/pkgs/core/src/parseISO/index.ts).

**The error.** The public parser reaches both cases.

```js
import { parseISO } from './pkgs/core/src/parseISO/index.ts';

parseISO('2024-01-01T24:01Z').toJSON(); // null (invalid)
parseISO('2024-01-01T24.5Z').toJSON(); // '2024-01-02T00:30:00.000Z'
parseISO('2024-01-01T00:00+12:60').toJSON(); // null (invalid)
parseISO('2024-01-01T00:00+32:02').toJSON(); // '2023-12-30T15:58:00.000Z'
```

The time validator checks for exactly 24 hours before accepting values below 25, so fractional values between 24 and 25 bypass the special case. The offset validator checks only minutes.

`parseISO('2024-01-01T00:00+oops')` also returns midnight UTC. When the offset fails to match the expected pattern, the parser substitutes zero before reaching the offset validator.

### parseISO accepts week 53 in a 52-week year

**The error.** The verified week check accepts weeks 1 through 53 for every year. In local time, `getISOWeeksInYear(new Date(2021, 0, 7))` returns 52, yet `parseISO('2021-W53-1')` returns Monday, January 3, 2022. Week 54 is rejected.

For comparison, 2020 has 53 weeks, and `parseISO('2020-W53-1')` correctly returns December 28, 2020.

### formatISODuration drops weeks

**The error.** The `Duration` type accepts weeks. VerifyScript found that a duration of one week can produce the string for zero duration. The [formatter](https://github.com/bhouston/date-fns/blob/rattlescript-contracts/pkgs/core/src/formatISODuration/index.ts) reads six fields and skips `weeks`.

```js
import { formatISODuration } from './pkgs/core/src/formatISODuration/index.ts';

formatISODuration({ weeks: 1 }); // 'P0Y0M0DT0H0M0S'
formatISODuration({}); // 'P0Y0M0DT0H0M0S'
formatISODuration({ days: 7 }); // 'P0Y0M7DT0H0M0S'
```

The verified contract checks the `P` prefix, the `DT` separator and the `S` suffix when the six fields are safe integers or omitted. Preserving the duration would require a stronger contract.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                                      | Affected | Why we are not sure                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Some invalid amounts are ignored.** `add(date, { months: NaN })` returns the same date. The same call with `hours` gives an invalid date, and so do `sub` with every amount and `addMonths(date, NaN)`. The amounts `years`, `weeks` and `days` are ignored too. | `add`    | The documentation does not say what `NaN` does. An [open issue](https://github.com/date-fns/date-fns/issues/3209) asks for one behavior. |

We noticed this while looking for a contract for `add`.

## How it was integrated

The [date-fns study fork](https://github.com/bhouston/date-fns/tree/rattlescript-contracts) adds number types and contracts. It replaces one call that returned a pair of dates with two calls to a helper that returns one date.

## What the contracts establish

The quarter helpers accept `Date` objects with an absolute timestamp of at most `8.6e15` milliseconds under the study contracts. They return fresh dates with finite timestamps. Assertions check the month before the local calendar setters run. `startOfQuarter` selects the multiple of three at or immediately below the zero-based month. `endOfQuarter` and `lastDayOfQuarter` select the next multiple of three and request day zero. These checks leave open which day the time zone actually returns, as the Manila example illustrates.

Other contracts cover invalid dates and formatting.

- `getDecade` and `getDaysInYear` return `NaN` for an invalid date, and `isLeapYear` returns `false`. Otherwise `getDaysInYear` returns 365 or 366.
- `isExists` returns `true` only for a month from 0 to 11 and a day from 1 to 31.
- `setMonth` and `setQuarter` return invalid dates for an invalid date or a `NaN` month or quarter.
- `normalizeTwoDigitYear` preserves the era and, away from the era boundary, returns a year in a 100-year window.
- The contract of `warnOrThrowProtectedError` names the tokens that prevent it from returning normally.

The count of 147 is out of the [inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/date-fns.json) of 360, which leaves out callbacks, helpers that are not exported and the functions in the tables of formatters. A full project run verifies 159 functions with zero diagnostics, including 12 helpers outside the inventory. The verifier trusts `constructFrom` and `toDate`.

## Why coverage stops here

date-fns passes dates around in arrays and objects, and takes options that hold a function, a locale or another object. Its parser consists of classes whose methods return an object or `null` and change a `Date` parameter. Support for a `Date` in arrays, objects and class methods, and for objects as results of class methods, would extend coverage the most.

The table lists all 213 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                          | Functions | Example                           | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Class methods that return an object or `null`, or a tuple, and functions whose result type is `null` or a type with parameters                      | 40        | `YearParser.parse`                | [#2869](https://github.com/bhouston/verifyscript/issues/2869), [#2870](https://github.com/bhouston/verifyscript/issues/2870)                                                                                                                                                                                                                                                             |
| A `Date` in an array or in an object, such as the interval of `start` and `end`                                                                     | 36        | `isWithinInterval`                | [#2667](https://github.com/bhouston/verifyscript/issues/2667), [#2733](https://github.com/bhouston/verifyscript/issues/2733), [#2871](https://github.com/bhouston/verifyscript/issues/2871), [#2872](https://github.com/bhouston/verifyscript/issues/2872), [#2873](https://github.com/bhouston/verifyscript/issues/2873), [#2903](https://github.com/bhouston/verifyscript/issues/2903) |
| Class methods that read, change or reassign a `Date` parameter, or change a field of a parameter                                                    | 29        | `YearParser.set`                  | [#2238](https://github.com/bhouston/verifyscript/issues/2238), [#2874](https://github.com/bhouston/verifyscript/issues/2874), [#2875](https://github.com/bhouston/verifyscript/issues/2875), [#2876](https://github.com/bhouston/verifyscript/issues/2876), [#2877](https://github.com/bhouston/verifyscript/issues/2877)                                                                |
| Calls of a function that is not verified for one of the other reasons                                                                               | 23        | `getISOWeek`                      | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                              |
| Methods of a class that leads to a function which a test calls with a suppressed type error                                                         | 19        | `MinuteParser.validate`           | [On purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                                                                                                                                                      |
| Default options in a module variable that holds an object, and functions that read them                                                             | 12        | `startOfWeek`                     | [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2623](https://github.com/bhouston/verifyscript/issues/2623), [on purpose](../supported/older-javascript.md#for-in) for `for...in`                                                                                                                                                                                       |
| A new `Date` that the function passes to a trusted function or puts in another variable                                                             | 10        | `lastDayOfMonth`                  | [#2878](https://github.com/bhouston/verifyscript/issues/2878), [#2879](https://github.com/bhouston/verifyscript/issues/2879), [#2880](https://github.com/bhouston/verifyscript/issues/2880)                                                                                                                                                                                              |
| `Temporal` objects                                                                                                                                  | 8         | `tpIsWeekend`                     | [#2881](https://github.com/bhouston/verifyscript/issues/2881)                                                                                                                                                                                                                                                                                                                            |
| A function as the result of a call                                                                                                                  | 7         | `differenceInMinutes`             | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                              |
| Locales and tables of formatters, which are objects that hold functions                                                                             | 7         | `format`                          | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2882](https://github.com/bhouston/verifyscript/issues/2882), [#2883](https://github.com/bhouston/verifyscript/issues/2883)                                                                                                                                                                                                |
| The current time. A contract cannot name it, and the proof does not know that the start of today is a valid date                                    | 5         | `startOfToday`                    | [#2884](https://github.com/bhouston/verifyscript/issues/2884). [`Date.now()` in contracts](../supported/dates.md#read-a-date) is unsupported, because two calls are unrelated.                                                                                                                                                                                                           |
| A spread of optional options that hold a function                                                                                                   | 4         | `startOfISOWeek`                  | [#2492](https://github.com/bhouston/verifyscript/issues/2492)                                                                                                                                                                                                                                                                                                                            |
| Methods that call an abstract method or a function in a field, and an optional parameter of a method whose type is an intersection or `Required<…>` | 3         | `Parser.run`                      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2885](https://github.com/bhouston/verifyscript/issues/2885)                                                                                                                                                                                                |
| `new` with a constructor that is a parameter or a property                                                                                          | 2         | `transpose`                       | [#2886](https://github.com/bhouston/verifyscript/issues/2886)                                                                                                                                                                                                                                                                                                                            |
| Regular expressions in a constant object, and calculations with the groups of a match                                                               | 2         | `parseISO`                        | [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2813](https://github.com/bhouston/verifyscript/issues/2813), [#2887](https://github.com/bhouston/verifyscript/issues/2887)                                                                                                                                                                                              |
| `Object.prototype.toString.call`                                                                                                                    | 1         | `isDate`                          | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                       |
| `Intl` objects                                                                                                                                      | 1         | `intlFormat`                      | [#2289](https://github.com/bhouston/verifyscript/issues/2289), [#2888](https://github.com/bhouston/verifyscript/issues/2888)                                                                                                                                                                                                                                                             |
| `+date` for a parameter that is a `Date`, a number or a text                                                                                        | 1         | `getTimezoneOffsetInMilliseconds` | [#2889](https://github.com/bhouston/verifyscript/issues/2889)                                                                                                                                                                                                                                                                                                                            |
| A loop over days in local time, where a proof does not know the next day of the week                                                                | 1         | `addBusinessDays`                 | [By design](../supported/dates.md#change-a-date): a proof covers every time zone, also one that skips a day                                                                                                                                                                                                                                                                              |
| The remainder of a time zone offset, which is not known to be a whole number                                                                        | 1         | `formatISO`                       | By design: the JavaScript standard allows a fraction                                                                                                                                                                                                                                                                                                                                     |
| A sum of optional amounts, for which the solver does not decide that zero changes nothing                                                           | 1         | `add`                             | [#2890](https://github.com/bhouston/verifyscript/issues/2890)                                                                                                                                                                                                                                                                                                                            |

Other limitations keep contracts weaker than the functions:

- Several contracts cover only invalid inputs. A [UTC getter](../supported/dates.md) on a newly constructed Date follows the timestamp. For a parameter that may override the getter, the proof knows only its range.
- The proofs cover the `parseISO` validation helpers. The complete parser remains unchecked.
- Calls from unchecked code must satisfy the preconditions on the quarter boundaries.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 14 of the 159 contracts, helpers included, allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 143 allow more than one result for some input. The review gives no answer for the other 2.
