---
title: Dates
sidebar_label: Dates
---

# Dates

A top-level function can take a `Date`, read it, return it, and change one that it makes itself or returns immediately after a setter. A proof covers every time zone, so it knows exact times in UTC and only ranges for local time.

## Read a Date

A parameter of a top-level function can be a `Date`, alone or in a union with scalar types, `null` and `undefined`:

```ts
/** @ensures implies(date === other && (typeof date !== 'string' || date === '1970-01-01'), !result) */
export function isBefore(date: Date | number | string, other: Date | number | string): boolean {
  return +new Date(date) < +new Date(other);
}

/** @ensures Number.isNaN(result) || (result >= 1 && result <= 4) */
export function quarter(date: Date): number {
  return Math.trunc(date.getMonth() / 3) + 1;
}

/** @ensures date !== null || result === 0 */
export function timeOf(date: Date | null): number {
  return date === null ? 0 : date.getTime();
}
```

- **Time value.** `date.getTime()`, `date.valueOf()`, `+date` and `<`, `<=`, `>`, `>=` between two dates read it, in code and in contracts. It is `NaN` or a whole number of at most 8.64e15 in size, and two reads of one `Date` agree. `===` compares the objects.
- **`new Date(x)`** takes one number, string or `Date`. Use the time value at once, as in `+new Date(x)`, or keep the `Date` in a [`const`](#change-a-date).
- **`new Date(year, month, ...)`** takes two to seven numbers in local time. Because the proof covers every time zone, it can show that the date is valid, but not its exact time.
- **Tests.** `date instanceof Date`, `typeof date === 'number'` and `date === null` tell the types apart.
- **Getters** such as `getMonth()`, `getUTCDay()` and `getTimezoneOffset()` give a result in [its range](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#dates), which is `NaN` exactly if the time value is. For a `Date` you construct, UTC getters follow the time value exactly: `new Date('2024-02-29').getUTCDate()` is 29. Local getters of such a `Date` give the same result for the same time value. Nothing else relates them to it.
- **`Date.UTC(year, ...)`** gives a whole time value or `NaN`. With a year from 1970 through 275759 and the other parts in their usual ranges, the result is nonnegative. The exact timestamp is unknown.
- **ISO text.** `new Date(time).toISOString()` returns a nonempty string. Prove the date is valid first, for example with `@requires Number.isInteger(time) && Math.abs(time) <= 8.64e15`. Only executable code can use this method, on a date constructed here or stored in a local from `new Date`. The exact text is unknown.
- **`Date.now()` and `new Date()`** read the host clock. The ES pack assumes the clock stays at least four days inside both time limits so that setting local midnight keeps the date valid. The time in milliseconds is a whole number that fits in an `int`. The result can be negative, and a later call can give a smaller number. Keep it in a local to use the same time twice.
- **Arrays and records.** A top-level function can read an array of dates or a required field like `interval.start` of type `Date` or `Date | number | string`. It can return dates from its parameters in an array or a record. Compare objects with `===` for identity and use `getTime()` to compare their times.
- **Strings.** A valid UTC date such as `'2024-02-29'` or `'2024-02-29T03:02:01.987Z'` has a known time, for up to four distinct literals in a function. Any other string gives `NaN` or any time value. Equal strings give the same time, because a proof [assumes](../verification.md#what-you-still-have-to-trust) that the time zone stays the same for a whole run.
- **Results.** A function can return a `Date` from a parameter or a call, a `new Date(x)`, or one that it [makes and changes](#change-a-date). Declare the result type. The caller can change it only if the function has [`@fresh`](#return-a-new-date).
- **Subtypes.** A type parameter whose constraint is `Date` counts as `Date`, as in `<D extends Date>(date: D | number): D`. The proof knows only what holds for every `Date`.

**Limits.**

- A `Date` from a parameter or a call might be one of a subclass with a time zone of its own, such as `TZDate` of date-fns. Its getters are supported only in executable code and give independent results, so keep the result in a local.
- A proof [assumes](../verification.md#what-you-still-have-to-trust) that a subclass does not override `getTime` or `valueOf`.
- A module constant such as `const start = Date.parse('0001-01-01T00:00:00.000Z')` has its exact timestamp when the literal is in the UTC format that `toISOString()` produces.
- A function can change a `Date` that it [makes itself](#change-a-date) or [returns immediately after a setter](#change-a-date-parameter).
- Unsupported are other uses of `Date.parse`, a `new Date(x)` as an argument, other methods that give text, and either clock read in contracts.
- A `Date` is unsupported for a type parameter without a `Date` constraint, and for a function of a package. Pass the time as a number there.
- Getters such as `getMonth()` are unsupported in a quantifier, an array callback and a `spec` function, and `new Date(year, month)` in the last two. `getTime()` and `+new Date(x)` work there.

## Read a weekday

With the `esnext` library, a top-level function can read `date.dayOfWeek` from a `Temporal.ZonedDateTime` parameter. Code and contracts see the same nonnegative integer. Other Temporal fields and methods are unsupported.

## Bound a UTC timestamp

The year range keeps this timestamp on or after the Unix epoch. The proof needs only a lower bound, so the exact number of milliseconds can stay unknown.

```js
/**
 * @param {int} year
 * @returns {number}
 * @requires 1970 <= year && year <= 2100
 * @ensures result >= 0
 */
export function startOfYear(year) {
  return Date.UTC(year, 0, 1);
}
```

## Change a Date

A function can make a `Date` in a `const` or `let` and call setters on it as statements. A `let` initialized with `new Date` can also be assigned another new date in a statement such as `day = new Date(+day + 1)`. Assigning an existing date would share the object and is unsupported.

```ts
/** @ensures Number.isNaN(result) || (result <= +date && +date - result < 86400000) */
export function startOfUTCDay(date: Date): number {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime();
}
```

- **UTC setters** and `setTime` are exact, and so are the UTC getters of such a `Date`. A part that is out of range moves the date, as in `setUTCMonth(12)`. An argument that is `NaN` or infinite gives an invalid date.
- **Local setters** depend on the time zone, and a proof covers every one. A change of the clock can skip or repeat an hour, so after `setHours(0, 0, 0, 0)`, `getHours()` can be 1. A proof knows that the offset from UTC is at most 26 hours, which is enough to prove that a date stays valid or to limit how far it moves. Use the UTC setters where an exact time matters.
- **Fractional arguments.** Setters truncate toward zero: `setUTCSeconds(0.5)` sets the seconds to 0.
- **Speed.** Proofs are fastest where the time comes from a `Date`, an `int`, or a `number` that a precondition makes a safe integer, as in `@requires Number.isSafeInteger(x)`. Any other `number` can reach the solver limit.

**Limits.**

- A second name for the local, a use in a nested function and putting the date in another value are rejected. Pass `d.getTime()` instead.
- A function returning a `Date` with `@fresh` can take a local date even after a setter. This includes trusted functions that neither retain nor change the argument. A call that returns a `Date` without this tag can share the same object. Use it directly in a final `return read(d)` outside a block such as `try`.
- The result of a setter is unsupported.
- In a `try` block, a setter can reach the handler, as [other calls](statements.md#try-catch-and-finally) can. The date keeps its previous time on that path.
- Only the range of the new time is known for a year or a month above one million in size, and for another argument above one billion.

## Change a Date parameter

A function or class method can call a setter on a `Date` parameter immediately before returning that parameter. The proof can compare identities. It cannot read the changed time in the postcondition, including through another argument or a call. VerifyScript checks the function on its own and rejects checked callers.

```ts
/** @ensures result === date */
export function setHour(date: Date, value: number): Date {
  date.setHours(value, 0, 0, 0);
  return date;
}
```

A class method can also read a `Date` parameter or a parameter constrained by `Date`, call a checked helper returning a fresh date and reassign the parameter. Reassignment keeps the caller’s original object unchanged.

## Return a new Date

`@fresh` says that each call makes the object that it returns, and that nothing else holds it. The caller can then change it like a `Date` of its own:

```ts
/**
 * @fresh
 * @ensures Number.isNaN(+result) || (+result <= +date && +date - +result < 86400000)
 */
export function startOfUTCDay(date: Date): Date {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

/** @ensures true */
export function noonUTC(date: Date): Date {
  const noon = startOfUTCDay(date);
  noon.setUTCHours(12);
  return noon;
}
```

Each `return` has to give `new Date(x)`, a `Date` that the function makes in a `const`, the call of a function with `@fresh`, `null` or `undefined`.

**Limits.**

- The tag is supported only for a top-level function that returns a `Date`, also beside `null` or `undefined`.
- For a [trusted function](../contracts.md#trust-a-function-of-your-own), the tag is assumed. A false `@fresh` can make a false claim verify: if the function can return its argument, a caller that changes the result also changes the argument, and the proof does not see it.
- The setters and UTC getters of a new `Date` of a subclass are assumed to work like those of `Date`.
