---
title: Verifying date-fns with VerifyScript
sidebar_label: date-fns
---

# Verifying date-fns with VerifyScript

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates. It handles tasks such as adding a month, comparing two dates and finding the end of a quarter.

We added JSDoc contracts and verified **133 of 360 functions and methods**. A skipped calendar day broke ten functions.

## How it was integrated

We checked [the study branch](https://github.com/bhouston/date-fns/tree/rattlescript-contracts) with `pkgs/core/tsconfig.json`. The fork adds number types and contracts and replaces a call that returned a pair of dates with two calls to a helper that returns one date. Run the following from the branch root.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

## What the contracts cover

The 13 functions that depend on the rewrite include `isSameDay` and `differenceInCalendarYears`. The checker also verifies the new helper, `normalizeDate`, outside the original 360. It trusts `toDate` and `constructFrom`.

`isBefore` compares the two times exactly. `getQuarter` returns a whole number from 1 to 4. Many other proofs cover only a special case, such as what happens when one of the two dates is invalid.

## Bugs found

### getDaysInMonth returns 1 for a month of 30 days

**The correct behavior.** In the time zone Asia/Manila, 30 December 1844 was followed by 1 January 1845. That December had 30 days there, so 30 is right:

```js
// with TZ=Asia/Manila
getDaysInMonth(new Date(1844, 11, 10)); // 1
```

The function asks for day 0 of the next month, which is 31 December. That day does not exist in Manila, so the date moves on to 1 January, and `getDate()` returns 1. A date in 1844 is rare, but the function is wrong for it.

### Adding one month to November 10 gives January 1

In the same time zone, both calls should give December 10.

```js
import { addMonths, subMonths } from 'date-fns';

addMonths(new Date(1844, 10, 10), 1); // January 1, 1845
subMonths(new Date(1845, 0, 10), 1); // January 1, 1845
```

`addMonths` looks up the last day of the target month to decide whether the requested day will fit. For example, adding one month to January 31 should give the last day of February. In Manila it reads 1 as the last day of December, so it moves even the 10th to January 1. `subMonths` calls `addMonths` with a negative amount. The existing contract for `addMonths` covers an invalid date, a `NaN` amount and an amount of zero. Neither example falls under those clauses.

For December 30, `isLastDayOfMonth` returns `false`. The functions `endOfMonth`, `endOfQuarter`, `endOfYear`, `lastDayOfMonth`, `lastDayOfQuarter` and `lastDayOfYear` all land on January 1.

## Limits to further coverage

Several contracts cover only invalid inputs. More precise calendar rules depend on [date arithmetic](https://github.com/bhouston/verifyscript/issues/995).
