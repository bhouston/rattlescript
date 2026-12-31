---
title: Verifying date-fns with VerifyScript
sidebar_label: date-fns
---

# Verifying date-fns with VerifyScript

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates, such as adding a month or finding the end of a quarter. We verified contracts on **142 of 360 functions and methods** and found that a skipped calendar day breaks 23 functions, that `parseISO` accepts invalid times, offsets and weeks, and that `formatISODuration` drops weeks.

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

```ts
/**
 * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 1 && result <= 31)
 */
```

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

## How it was integrated

The [date-fns study fork](https://github.com/bhouston/date-fns/tree/rattlescript-contracts) adds number types and contracts. It replaces one call that returned a pair of dates with two calls to a helper that returns one date.

## What the contracts establish

The quarter helpers accept `Date` objects with an absolute timestamp of at most `8.6e15` milliseconds under the study contracts. They return fresh dates with finite timestamps. Assertions check the month before the local calendar setters run. `startOfQuarter` selects the multiple of three at or immediately below the zero-based month. `endOfQuarter` and `lastDayOfQuarter` select the next multiple of three and request day zero. These checks leave open which day the time zone actually returns, as the Manila example illustrates.

Other contracts cover invalid dates and formatting.

- `getDecade` returns `NaN` for an invalid date.
- `setMonth` and `setQuarter` return invalid dates for an invalid date or a `NaN` month or quarter.
- `normalizeTwoDigitYear` preserves the era and, away from the era boundary, returns a year in a 100-year window.
- The contract of `warnOrThrowProtectedError` names the tokens that prevent it from returning normally.

The count of 142 is out of the [inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/date-fns.json) of 360. A full project run verifies 154 functions with zero diagnostics, including 12 helpers outside the inventory. The verifier trusts `constructFrom` and `toDate`.

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns.git
cd date-fns
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 151 functions. Last checked with VerifyScript 0.0.21.

Some of the contracts are [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/date-fns). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks them together with the branch.

## Limits to further coverage

- Several contracts cover only invalid inputs. A [UTC getter](../supported/dates.md) on a newly constructed Date follows the timestamp. For a parameter that may override the getter, the proof knows only its range.
- The proofs cover the `parseISO` validation helpers. The complete parser remains unchecked. In `parseTimeUnit`, the checker cannot establish that `(value && parseFloat(value.replace(",", "."))) || 0` always yields a number ([#1433](https://github.com/bhouston/verifyscript/issues/1433)).
- Calls from unchecked code must satisfy the preconditions on the quarter boundaries. The [leap-year calculation](https://github.com/bhouston/verifyscript/issues/1434) reaches the solver resource limit.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 14 of the 154 contracts, helpers included, allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 125 allow more than one result for some input. The review gives no answer for the other 15.
