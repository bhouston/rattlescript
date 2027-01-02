---
title: Formal Verification of date-fns
sidebar_label: date-fns
---

# Formal Verification of date-fns

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates, such as adding a month or finding the end of a quarter. We used VerifyScript to formally check contracts on **162 functions and methods** and found **6 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/date-fns.git
cd date-fns
pnpm install --frozen-lockfile --ignore-scripts
pnpm verify
```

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

**The contract.** The contract on [`getDaysInMonth`](https://github.com/bhouston/date-fns/blob/verifyscript-case-study/pkgs/core/src/getDaysInMonth/index.ts) permits 1. That lower bound matters when a time zone skips the last day of a month.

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

**The contract.** The [tests](https://github.com/bhouston/date-fns/blob/verifyscript-case-study/pkgs/core/src/parseISO/test.ts) expect an invalid date for anything after 24:00. The [validation helpers](https://github.com/bhouston/date-fns/blob/verifyscript-case-study/pkgs/core/src/parseISO/index.ts) require accepted hours to be at most 24 and the hours in a time zone offset to be at most 23. The parser reads the hours and minutes of an offset as unsigned two-digit integers.

**The error.** VerifyScript refutes both postconditions. For `validateTime`, the `range` check fails with 24.000000000000004 hours, 2 minutes and 0 seconds. For `validateTimezone`, the `offset` check fails with 24 hours and 0 minutes. Both helpers return `true`. The public parser also accepts these simpler examples.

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

**The error.** The `Duration` type accepts weeks. VerifyScript found that a duration of one week can produce the string for zero duration. The [formatter](https://github.com/bhouston/date-fns/blob/verifyscript-case-study/pkgs/core/src/formatISODuration/index.ts) reads six fields and skips `weeks`.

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

## Why coverage stops here

The command reports 160 verified declarations and two failed postconditions. Both failures are in the validation helpers used by `parseISO`. The other four bugs came to light while developing and exercising the contracts.

The parser passes functions through locale and formatter tables and calls methods supplied by individual parsers ([#491](https://github.com/bhouston/verifyscript/issues/491)). The proofs cover the `parseISO` validation helpers, leaving the complete parser unchecked. Callers outside the verified code must meet the helpers’ preconditions.
