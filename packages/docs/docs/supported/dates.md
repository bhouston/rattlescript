---
title: Dates
sidebar_label: Dates
---

# Dates

## Read a weekday

With the `esnext` library, a top-level function can read `date.dayOfWeek` from a `Temporal.ZonedDateTime` parameter. Code and contracts see the same nonnegative integer. Other Temporal fields and methods are unsupported.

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
- **`new Date(x)`** takes one number, string or `Date`. A number is cut to a whole number, and one that is out of range gives `NaN`. Use the time value at once, as in `+new Date(x)` or `new Date(x).getTime()`, or keep the `Date` in a [`const`](#change-a-date).
- **`new Date(year, month, ...)`** takes two to seven numbers in local time, as in `new Date(2024, 1, 29)` for 29 February. A year from 0 to 99 is one from 1900 to 1999, and a part that is out of range moves the date. The proof covers every time zone: the time is that of the parts in UTC, moved by at most 26 hours. So it can show that the date is valid, but not its exact time. An argument that is `NaN` or infinite gives an invalid date. For very large arguments, the [limit for setters](#change-a-date) applies.
- **Tests.** `date instanceof Date`, `typeof date === 'number'` and `date === null` tell the types apart.
- **Getters** such as `getMonth()`, `getUTCDay()` and `getTimezoneOffset()` are supported. Each result is in [its range](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#dates), and is `NaN` exactly if the time value is. For a `Date` you construct, UTC getters follow the time value exactly. For example, `new Date('2024-02-29').getUTCDate()` is 29. Local getters of such a `Date` give the same result for the same time value, because one time zone holds for the whole run. This also holds in contracts. Nothing else relates them to the time value, not even that `getHours()` is close to `getUTCHours()`. A `Date` from a parameter or a call might be one of a subclass with a time zone of its own. Its getters are supported only in executable code and give independent results, so keep the result in a local.
- **Results.** A top-level function can return a `Date`: one from a parameter or a call, such as `date` or `toDate(date)`, a `new Date(x)`, or one that it [makes and changes](#change-a-date). Declare the result type. The caller can read the `Date`, and can change it only if the function has [`@fresh`](#return-a-new-date).
- **`Date.UTC(year, ...)`** accepts one to seven numeric arguments in executable code. It gives a whole time value or `NaN`. With a year from 1970 through 275759 and the remaining components in their [usual ranges](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#dates), the result is nonnegative. The exact timestamp is unknown.
- **ISO text.** `new Date(time).toISOString()` returns a nonempty string. Prove the date is valid first, for example with `@requires Number.isInteger(time) && Math.abs(time) <= 8.64e15`. Only executable code can use this method, on a date constructed here or stored in a local from `new Date`. The exact text is unknown.
- **`Date.now()` and `new Date()`** read the host clock. The ES pack assumes the clock stays at least four days inside both time limits so that setting local midnight keeps the date valid. The time in milliseconds is a whole number that fits in an `int`. The result can be negative, and a later call can give a smaller number. Keep it in a local to use the same time twice.
- **Strings.** A valid UTC date such as `'2024-02-29'` or `'2024-02-29T03:02:01.987Z'` has a known time. The verifier recognizes up to four distinct literals in these exact formats in the function and its contracts, including comparisons with string inputs. Any other string gives `NaN` or any time value, because a local time without an offset uses the time zone of the host. Equal strings give the same time everywhere, in code and in contracts, because a proof [assumes](../verification.md#what-you-still-have-to-trust) that the time zone stays the same for a whole run. So `implies(a === b, !result)` holds for `+new Date(a) < +new Date(b)`. Nothing relates the times of two different strings, such as a local time and the same time in UTC.
- **Arrays and records.** A top-level function can read an array of dates or a required field like `interval.start` of type `Date` or `Date | number | string`. It can return dates from its parameters in an array or a record. Compare objects with `===` for identity and use `getTime()` to compare their times.
- **Comparisons.** For two `Date | number | string` inputs, `typeof a !== 'string' && typeof b !== 'string'` covers both dates and numbers. Compare `+new Date(a)` and `+new Date(b)` to account for fractional and out-of-range numbers. For a difference, use `Object.is(result, +new Date(a) - +new Date(b))` to include invalid dates.
- **Subtypes.** A type parameter whose constraint is `Date` counts as `Date`, as in `<D extends Date>(date: D | number): D`. So does an interface that extends `Date` or an intersection such as `Date & {}`, if it adds no member, or only members with a symbol of your own as the key, and a constraint that is a union of such types. The proof knows only what holds for every `Date`.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests that the value is a `Date`.

**Limits.**

- A function can change a `Date` that it [makes itself](#change-a-date) or [returns immediately after a setter](#change-a-date-parameter).
- A module constant such as `const start = Date.parse('0001-01-01T00:00:00.000Z')` has its exact timestamp when the literal is in the UTC format that `toISOString()` produces.
- Unsupported are other uses of `Date.parse`, a `new Date(x)` as an argument, other methods that give text, and either clock read in contracts.
- A `Date` is unsupported for a type parameter without a `Date` constraint, and for a function of a package. Pass the time as a number there.
- `new Date(year, month)` is unsupported in an array callback and in a `spec` function.
- Getters such as `getMonth()` are unsupported in a quantifier, an array callback and a `spec` function. `getTime()` and `+new Date(x)` work there.
- Two equal calls of a local setter are not known to give the same time.
- The local getters of a parameter do not follow from the time value: a subclass such as `TZDate` of date-fns uses a time zone of its own, so it can give another day than a `Date` with the same time.
- An interface with a field, such as `readonly zone: string`, is an object with that field and has no time value. A constraint that is a class or that has `null` follows the [rules for other type parameters](generics.md).
- Two different exact differences of time values can round to the same binary64 value.
- A proof [assumes](../verification.md#what-you-still-have-to-trust) that a subclass does not override `getTime` or `valueOf`.

## Bound a UTC timestamp

The year range keeps this timestamp on or after the Unix epoch. January is month zero. The proof needs only a lower bound, so it can leave the number of elapsed milliseconds unknown.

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

- **Uses.** Call its methods, write `+d` or `new Date(d)`, and compare it with `<`, `<=`, `>` and `>=`. A checked function can take the local as a `Date` argument and return a scalar: `const t = time(d)` keeps the value at the call even if a setter changes `d` later. The function can return the `Date`.
- **UTC setters** and `setTime` are exact, and so are the UTC getters of such a `Date`, which contracts of loops and assertions can use too. An hour, a day or a month that is out of range moves the date, as in `setUTCMonth(12)` or `setUTCDate(0)`. An argument that is `NaN` or infinite, and a time beyond 8.64e15, give an invalid date. Only `setUTCFullYear` and `setTime` make an invalid date valid.
- **Local setters** depend on the time zone, and a proof covers every one. A change of the clock can skip or repeat an hour, so after `setHours(0, 0, 0, 0)`, `getHours()` can be 1, and the time can be later than before. A proof knows that the local time follows the setter, and that the offset from UTC before and after it is at most 26 hours and a whole number of seconds. That is enough to prove that a date stays valid, or to limit how far it moves. Use the UTC setters where an exact time matters.
- **Fractional arguments.** Component setters truncate toward zero, so a guard such as `0 <= hours && hours < 24` gives an integer from 0 through 23. A strict bound at zero can disappear after truncation: `setUTCSeconds(0.5)` sets the seconds to 0.
- **Speed.** Proofs are fastest where the time comes from a `Date`, an `int`, or a `number` parameter that a precondition makes a safe integer, as in `@requires Number.isSafeInteger(x)` or `@requires Number.isInteger(x) && Math.abs(x) <= 8640000000000000`. Any other `number` can reach the solver limit.

**Limits.**

- A second name for the local, a use in a nested function and putting the date in another value are rejected. Pass `d.getTime()` instead.
- A function returning a `Date` with `@fresh` can take a local date even after a setter. This includes trusted functions that neither retain nor change the argument. A call that returns a `Date` without this tag can share the same object. Use it directly in a final `return read(d)` outside a block such as `try`.
- The result of a setter is unsupported. A function that returns the `Date` cannot change it in a `finally` block.
- In a `try` block, a setter can reach the handler even with a literal argument, as in `e.setTime(8)`, because the proof covers a full stack, as with [other calls](statements.md#try-catch-and-finally). The date keeps its previous time on that path, and an abstract counterexample identifies the interrupted setter and line under `$throw`. A call such as `e.setTime(compute())` can also stop while evaluating the argument.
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

- **Proof.** Each `return` has to give `new Date(x)`, a `Date` that the function makes in a `const`, the call of a function with `@fresh`, `null` or `undefined`, also as an arm of a conditional.
- **Caller.** A `const` for the result follows [the rules for `new Date(x)`](#change-a-date) if the function calls a setter on it. Otherwise it is like any other `Date`.
- **Subclasses.** The setters of a new `Date` of a subclass, and its getters in UTC, are assumed to work like those of `Date`, with any time zone for the local setters.

**Limits.**

- The tag is supported only for a top-level function that returns a `Date`, also beside `null` or `undefined`.
- For a [trusted function](../contracts.md#trust-a-function-of-your-own), the tag is assumed. It is false for a function that can return its argument or an object that it keeps, also if a function that a caller passes in does so. A false `@fresh` can make a false claim verify: a caller that changes the result then also changes the argument, and the proof does not see it.
