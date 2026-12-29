---
title: Verifying date-fns with VerifyScript
sidebar_label: date-fns
---

# Verifying date-fns with VerifyScript

[date-fns](https://github.com/date-fns/date-fns) is a collection of JavaScript functions for working with dates. It handles tasks such as adding a month, comparing two dates and finding the end of a quarter.

We verified **135 of 360 functions and methods**, up from 133. A skipped calendar day broke 14 functions. Checking ISO date and duration helpers exposed more cases where the library accepts invalid input or loses information.

## How it was integrated

The [original fork](https://github.com/bhouston/date-fns/tree/7a13c8517f1f4e3efc7e3573abb3b9d653ad3bcd) adds number types and contracts and replaces a call that returned a pair of dates with two calls to a helper that returns one date. The [follow-up](https://github.com/bhouston/date-fns/pull/2/files) adds contracts and types without changing the emitted JavaScript. It covers two more functions from the [original inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/date-fns.json). We checked that `getDecade` returns `NaN` for an invalid date. We also proved that `normalizeTwoDigitYear` preserves the era and, away from the era boundary, returns a year in a 100-year window.

The full project run verified **147 functions** with zero diagnostics. All 134 previous proofs still pass. The total includes 12 helpers outside the original inventory. The verifier trusts `constructFrom` and `toDate`. It skipped 607 functions and found 31 more without contracts. It flagged 69 calls where unchecked code must meet a precondition.

The [fork checkout](https://github.com/bhouston/date-fns/tree/95545e029d98b747f3f8d9a66a5d4a4f072f472f) pins VerifyScript 0.0.19. Its `verify` script checks `pkgs/core/tsconfig.json`.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

We changed each of the 13 newly checked functions in a temporary copy. Each change failed a postcondition, and we reproduced each failure in JavaScript. For example, a time validator that accepts 24:00:01 violates the midnight rule.

In a separate experiment with a [newer verifier](https://github.com/bhouston/verifyscript/tree/34bd57da7cda1d018ffda10a1e7ae3932d64f3ef), we also checked `warnOrThrowProtectedError`, `formatISODuration`, `setMonth` and `setQuarter` and proved a tighter range for `getDecade`. This brings the experimental count to 139 of 360 and the project total to 151. We left those contracts out of the study branch because the pinned verifier cannot check them. On the merged code, both verifier versions checked the same 147 functions. The newer verifier also warned about 120 existing `@typeParam` tags.

## Bugs found

### getDaysInMonth returns 1 for a month of 30 days

The contract on [`getDaysInMonth`](https://github.com/bhouston/date-fns/blob/rattlescript-contracts/pkgs/core/src/getDaysInMonth/index.ts) permits 1. That lower bound matters when a time zone skips the last day of a month.

```ts
/**
 * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 1 && result <= 31)
 */
```

**The correct behavior.** In the time zone Asia/Manila, 30 December 1844 was followed by 1 January 1845. That December had 30 days there, so the expected result is 30.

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

Four more functions inherit the same error. Each call below should return December 10, 1844. The first two use month arithmetic, and the other two clamp the day to the month length returned by `getDaysInMonth`.

```js
// with TZ=Asia/Manila
add(new Date(1844, 10, 10), { months: 1 }); // January 1, 1845
sub(new Date(1845, 0, 10), { months: 1 }); // January 1, 1845
setMonth(new Date(1844, 10, 10), 11); // December 1, 1844
setQuarter(new Date(1844, 8, 10), 4); // December 1, 1844
```

### parseISO accepts times after midnight and oversized offsets

The [tests](https://github.com/bhouston/date-fns/blob/95545e029d98b747f3f8d9a66a5d4a4f072f472f/pkgs/core/src/parseISO/test.ts#L307) expect an invalid date for anything after 24:00. We tried to prove that accepted hours are at most 24 and that time zone hours are at most 23. VerifyScript refuted both claims for the [validation helpers](https://github.com/bhouston/date-fns/blob/95545e029d98b747f3f8d9a66a5d4a4f072f472f/pkgs/core/src/parseISO/index.ts). We then checked that the public parser can reach both cases.

```js
import { parseISO } from './pkgs/core/src/parseISO/index.ts';

parseISO('2024-01-01T24:01Z').toJSON(); // null (invalid)
parseISO('2024-01-01T24.5Z').toJSON(); // '2024-01-02T00:30:00.000Z'
parseISO('2024-01-01T00:00+12:60').toJSON(); // null (invalid)
parseISO('2024-01-01T00:00+32:02').toJSON(); // '2023-12-30T15:58:00.000Z'
```

The time validator checks for exactly 24 hours before accepting values below 25. Fractional values between 24 and 25 bypass the special case. The offset validator checks only minutes. The proofs cover these helpers. The complete parser remains unchecked.

A separate runtime check found that `parseISO('2024-01-01T00:00+oops')` returns midnight UTC. When the offset fails to match the expected pattern, the parser substitutes zero before reaching the offset validator.

### parseISO accepts week 53 in a 52-week year

The verified week check accepts weeks 1 through 53 for every year. The library itself gives a counterexample to that rule. In local time, `getISOWeeksInYear(new Date(2021, 0, 7))` returns 52, yet `parseISO('2021-W53-1')` returns Monday, January 3, 2022. Week 54 is rejected. For comparison, 2020 has 53 weeks and `parseISO('2020-W53-1')` correctly returns December 28, 2020.

### formatISODuration drops weeks

The `Duration` type accepts weeks. In the separate experiment, VerifyScript found that a duration of one week can produce the string for zero duration. The [formatter](https://github.com/bhouston/date-fns/blob/95545e029d98b747f3f8d9a66a5d4a4f072f472f/pkgs/core/src/formatISODuration/index.ts) reads six fields and skips `weeks`.

```js
import { formatISODuration } from './pkgs/core/src/formatISODuration/index.ts';

formatISODuration({ weeks: 1 }); // 'P0Y0M0DT0H0M0S'
formatISODuration({}); // 'P0Y0M0DT0H0M0S'
formatISODuration({ days: 7 }); // 'P0Y0M7DT0H0M0S'
```

The experimental contract checks the `P` prefix, the `DT` separator and the `S` suffix when the six fields are safe integers or omitted. Preserving the duration would require a stronger contract.

## Limits to further coverage

Several contracts cover only invalid inputs. More precise calendar rules depend on [date arithmetic](https://github.com/bhouston/verifyscript/issues/995).
