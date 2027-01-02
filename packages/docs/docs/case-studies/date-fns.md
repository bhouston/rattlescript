---
title: Formal Verification of date-fns
sidebar_label: date-fns
---

# Formal Verification of date-fns

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates, such as adding a month or finding the end of a quarter. We verified contracts on **162 of 1,121 functions and methods** and found that a skipped calendar day breaks 23 functions, that `parseISO` accepts invalid times, offsets and weeks, and that `formatISODuration` drops weeks.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 162 verified functions and methods

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    9 |               153 |                14 |              3 |   143 |         2 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/date-fns.git
cd date-fns
pnpm install --frozen-lockfile --ignore-scripts
NODE_OPTIONS=--max-old-space-size=4096 pnpm verify check --review
```

The check reports no diagnostics. The [production inventory](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json) counts functions and methods in `pkgs/core/src`, including callbacks and private helpers. It excludes constructors, tests and declarations without a body.

On Node 26, run `node pkgs/core/verifyscript.test.mjs` to check selected properties with 5,000 generated inputs each. These tests are separate from the proof count.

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

**The contract.** The contract on [`getDaysInMonth`](https://github.com/bhouston/date-fns/blob/verifyscript-contracts/pkgs/core/src/getDaysInMonth/index.ts) permits 1. That lower bound matters when a time zone skips the last day of a month.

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

**The contract.** The [tests](https://github.com/bhouston/date-fns/blob/verifyscript-contracts/pkgs/core/src/parseISO/test.ts) expect an invalid date for anything after 24:00. We tried to prove that accepted hours are at most 24 and that time zone hours are at most 23. VerifyScript refuted both claims for the [validation helpers](https://github.com/bhouston/date-fns/blob/verifyscript-contracts/pkgs/core/src/parseISO/index.ts).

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

**The error.** The `Duration` type accepts weeks. VerifyScript found that a duration of one week can produce the string for zero duration. The [formatter](https://github.com/bhouston/date-fns/blob/verifyscript-contracts/pkgs/core/src/formatISODuration/index.ts) reads six fields and skips `weeks`.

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

The [date-fns study fork](https://github.com/bhouston/date-fns/tree/verifyscript-contracts) adds number types and contracts. It replaces one call that returned a pair of dates with two calls to a helper that returns one date.

## What the contracts establish

The quarter helpers accept `Date` objects with an absolute timestamp of at most `8.6e15` milliseconds under the study contracts. They return fresh dates with finite timestamps. Assertions check the month before the local calendar setters run. `startOfQuarter` selects the multiple of three at or immediately below the zero-based month. `endOfQuarter` and `lastDayOfQuarter` select the next multiple of three and request day zero. These checks leave open which day the time zone actually returns, as the Manila example illustrates.

For a `Temporal.ZonedDateTime`, [`tpIsWeekend`](https://github.com/bhouston/date-fns/blob/verifyscript-contracts/pkgs/core/src/tp/isWeekend/index.ts) accepts ISO weekdays 6 and 7. The companion Saturday and Sunday predicates identify each of those days separately. These three proofs depend on the built-in contract for `Temporal.ZonedDateTime.dayOfWeek`.

Other contracts cover invalid dates and formatting.

- `getDecade` and `getDaysInYear` return `NaN` for an invalid date, and `isLeapYear` returns `false`. Otherwise `getDaysInYear` returns 365 or 366.
- `isExists` returns `true` only for a month from 0 to 11 and a day from 1 to 31.
- `setMonth` and `setQuarter` return invalid dates for an invalid date or a `NaN` month or quarter.
- `normalizeTwoDigitYear` preserves the era and, away from the era boundary, returns a year in a 100-year window.
- The contract of `warnOrThrowProtectedError` names the tokens that prevent it from returning normally.

## Why coverage stops here

date-fns passes dates around in arrays and objects, and takes options that hold a function, a locale or another object. Its parser consists of classes whose methods return an object or `null` and change a `Date` parameter. Support for a `Date` in arrays, objects and class methods, and for objects as results of class methods, would extend coverage the most.

959 functions and methods have no verified contract. The table gives examples of obstacles to wider coverage. A function can encounter more than one.

| Limitation                                                                                                                                          | Example                           | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Class methods that return an object or `null`, or a tuple, and functions whose result type is `null` or a type with parameters                      | `YearParser.parse`                | [#2869](https://github.com/bhouston/verifyscript/issues/2869), [#2870](https://github.com/bhouston/verifyscript/issues/2870)                                                                                                                                                                                                                                                             |
| A `Date` in an array or in an object, such as the interval of `start` and `end`                                                                     | `isWithinInterval`                | [#2667](https://github.com/bhouston/verifyscript/issues/2667), [#2733](https://github.com/bhouston/verifyscript/issues/2733), [#2871](https://github.com/bhouston/verifyscript/issues/2871), [#2872](https://github.com/bhouston/verifyscript/issues/2872), [#2873](https://github.com/bhouston/verifyscript/issues/2873), [#2903](https://github.com/bhouston/verifyscript/issues/2903) |
| Class methods that read, change or reassign a `Date` parameter, or change a field of a parameter                                                    | `YearParser.set`                  | [#2238](https://github.com/bhouston/verifyscript/issues/2238), [#2874](https://github.com/bhouston/verifyscript/issues/2874), [#2875](https://github.com/bhouston/verifyscript/issues/2875), [#2876](https://github.com/bhouston/verifyscript/issues/2876), [#2877](https://github.com/bhouston/verifyscript/issues/2877)                                                                |
| Calls of a function that is not verified for one of the other reasons                                                                               | `getISOWeek`                      | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                              |
| Methods of a class that leads to a function which a test calls with a suppressed type error                                                         | `MinuteParser.validate`           | [On purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                                                                                                                                                      |
| Default options in a module variable that holds an object, and functions that read them                                                             | `startOfWeek`                     | [#2197](https://github.com/bhouston/verifyscript/issues/2197), [#2623](https://github.com/bhouston/verifyscript/issues/2623), [on purpose](../supported/older-javascript.md#for-in) for `for...in`                                                                                                                                                                                       |
| A new `Date` that the function passes to a trusted function or puts in another variable                                                             | `lastDayOfMonth`                  | [#2878](https://github.com/bhouston/verifyscript/issues/2878), [#2879](https://github.com/bhouston/verifyscript/issues/2879), [#2880](https://github.com/bhouston/verifyscript/issues/2880)                                                                                                                                                                                              |
| A function as the result of a call                                                                                                                  | `differenceInMinutes`             | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                              |
| Locales and tables of formatters, which are objects that hold functions                                                                             | `format`                          | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2882](https://github.com/bhouston/verifyscript/issues/2882), [#2883](https://github.com/bhouston/verifyscript/issues/2883)                                                                                                                                                                                                |
| The current time. A contract cannot name it, and the proof does not know that the start of today is a valid date                                    | `startOfToday`                    | [#2884](https://github.com/bhouston/verifyscript/issues/2884). [`Date.now()` in contracts](../supported/dates.md#read-a-date) is unsupported, because two calls are unrelated.                                                                                                                                                                                                           |
| A spread of optional options that hold a function                                                                                                   | `startOfISOWeek`                  | [#2492](https://github.com/bhouston/verifyscript/issues/2492)                                                                                                                                                                                                                                                                                                                            |
| Methods that call an abstract method or a function in a field, and an optional parameter of a method whose type is an intersection or `Required<…>` | `Parser.run`                      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2885](https://github.com/bhouston/verifyscript/issues/2885)                                                                                                                                                                                                |
| `new` with a constructor that is a parameter or a property                                                                                          | `transpose`                       | [#2886](https://github.com/bhouston/verifyscript/issues/2886)                                                                                                                                                                                                                                                                                                                            |
| Regular expressions in a constant object, and calculations with the groups of a match                                                               | `parseISO`                        | [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2813](https://github.com/bhouston/verifyscript/issues/2813), [#2887](https://github.com/bhouston/verifyscript/issues/2887)                                                                                                                                                                                              |
| `Object.prototype.toString.call`                                                                                                                    | `isDate`                          | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                       |
| `Intl` objects                                                                                                                                      | `intlFormat`                      | [#2289](https://github.com/bhouston/verifyscript/issues/2289), [#2888](https://github.com/bhouston/verifyscript/issues/2888)                                                                                                                                                                                                                                                             |
| `+date` for a parameter that is a `Date`, a number or a text                                                                                        | `getTimezoneOffsetInMilliseconds` | [#2889](https://github.com/bhouston/verifyscript/issues/2889)                                                                                                                                                                                                                                                                                                                            |
| A loop over days in local time, where a proof does not know the next day of the week                                                                | `addBusinessDays`                 | [By design](../supported/dates.md#change-a-date): a proof covers every time zone, also one that skips a day                                                                                                                                                                                                                                                                              |
| The remainder of a time zone offset, which is not known to be a whole number                                                                        | `formatISO`                       | By design: the JavaScript standard allows a fraction                                                                                                                                                                                                                                                                                                                                     |
| A sum of optional amounts, for which the solver does not decide that zero changes nothing                                                           | `add`                             | [#2890](https://github.com/bhouston/verifyscript/issues/2890)                                                                                                                                                                                                                                                                                                                            |

Several contracts establish only part of the documented behavior.

- Several contracts cover only invalid inputs. A [UTC getter](../supported/dates.md) on a newly constructed Date follows the timestamp. For a parameter that may override the getter, the proof knows only its range.
- The proofs cover the `parseISO` validation helpers. The complete parser remains unchecked.
- Unchecked code must meet the preconditions at 125 call sites across the project, including calls to the quarter helpers.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53259409430) verified 147 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 3 core proofs conditional. This trial counted the original named exports. The study inventory above covers production declarations across the full set of roots, including local helpers. See [how to interpret these checks](index.md#comparing-check-settings).
