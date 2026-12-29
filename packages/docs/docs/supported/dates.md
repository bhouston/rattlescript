---
title: Dates
sidebar_label: Dates
---

# Dates

How a checked function reads, makes, changes and returns a `Date`. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

## Dates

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

- **Time value.** `date.getTime()`, `date.valueOf()`, `+date` and `<`, `<=`, `>`, `>=` between two dates read it, in code and in contracts. It is `NaN` or a whole number of at most 8.64e15 in size, and two reads of one `Date` agree. `===` compares the objects, as in JavaScript.
- **`Date.now()`** gives a whole number of at most 8.64e15 in size, which can be assigned to an `int`. Nothing else is assumed: the clock can be wrong or set back, so the result can be negative, and a later call can give a smaller number. Keep it in a local to use the same time twice. It is rejected in contracts.
- **`new Date(x)`** takes one number, string or `Date`. A number is cut to a whole number, and one that is out of range gives `NaN`. Use the time value at once, as in `+new Date(x)` or `new Date(x).getTime()`, or keep the `Date` in a [`const`](#change-a-date). A `new Date(x)` as an argument is unsupported.
- **Comparisons.** For two `Date | number | string` inputs, `typeof a !== 'string' && typeof b !== 'string'` covers both dates and numbers, including a date compared with a number. Compare `+new Date(a)` and `+new Date(b)` to account for fractional and out-of-range numbers. For a difference use `Object.is(result, +new Date(a) - +new Date(b))` to include invalid dates. Two different exact differences can round to the same binary64 value.
- **Results.** A top-level function can return a `Date`: one from a parameter or a call, such as `date` or `toDate(date)`, a `new Date(x)`, or one that it [makes and changes](#change-a-date). Declare the result type. The caller can read the `Date`, and can change it only if the function has [`@fresh`](#return-a-new-date).
- **Subtypes.** A type parameter whose constraint is `Date` counts as `Date`, as in `<D extends Date>(date: D | number): D`. So does an interface that extends `Date` or an intersection with `Date`, such as `Date & {}`, if it adds no member, or only members with a symbol of your own as the key, and a constraint that is a union of such types. The proof knows only what holds for every `Date`. An interface with a field, such as `readonly zone: string`, is an object with that field and has no time value. A constraint that is a class or that has `null` follows the [rules for other type parameters](generics.md).
- **Strings.** A valid UTC date such as `'2024-02-29'` or `'2024-02-29T03:02:01.987Z'` has a known time. The verifier recognizes up to four distinct literals in these exact formats in the function and its contracts, including comparisons with string inputs. Other strings give `NaN` or any time value. Two parses of such a string can disagree because a local clock time without an offset uses the host time zone, which can change. Parse the string once and keep the number, or take a number or a `Date` as the parameter. `new Date(x)` for a string is unsupported in an array callback and in a `spec` function.
- **Getters** such as `getMonth()`, `getUTCDay()` and `getTimezoneOffset()` are supported in executable code. Each result is in [its range](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/es/README.md#dates), and is `NaN` exactly if the time value is. Two calls are unrelated, so keep the result in a local. The local getters do not follow from the time value: a subclass such as `TZDate` of date-fns uses a time zone of its own, so it can give another day than a `Date` with the same time.
- **Tests.** `date instanceof Date`, `typeof date === 'number'` and `date === null` tell the types apart.
- **Unsupported.** A checked function can change only a `Date` that it [makes itself](#change-a-date). Also unsupported are `new Date()`, `Date.now()`, `Date.parse`, `Date.UTC`, `new Date(year, month)`, methods that give text, and a `Date` in an array or in a record without a [Zod schema](../contracts.md#zod-schemas), in a class method, for a type parameter without such a constraint, or for a function of a package. Pass the time as a number there.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests that the value is a `Date`.

A proof [assumes](../verification.md#what-you-still-have-to-trust) that a subclass does not override `getTime` or `valueOf`.

### Change a Date

A function can make a `Date` in a `const`, and call setters on it as statements:

```ts
/** @ensures Number.isNaN(result) || (result <= +date && +date - result < 86400000) */
export function startOfUTCDay(date: Date): number {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime();
}
```

- **Uses.** Call its methods, write `+d` or `new Date(d)`, and compare it with `<`, `<=`, `>` and `>=`. A checked function can take the local as a `Date` argument and return a scalar. For example, `const t = time(d)` keeps the value at the call even if a setter changes `d` later. A call that returns a `Date` can share the same object. Use it directly in a final `return read(d)` outside a block such as `try`. A second name for the local, a use in a nested function, a call to a trusted function or putting the date in another value are rejected. Pass `d.getTime()` instead. The function can return the `Date`, but not change it in a `finally` block then. The result of a setter is unsupported.
- **Setters in a `try` block.** As with [other calls](statements.md#try-catch-and-finally), the proof covers a full stack. An abstract counterexample identifies the interrupted setter and line under `$throw`. For example, `e.setTime(8)` can reach the handler even with a literal argument if the stack is full. The date keeps its previous time on that path. A call such as `e.setTime(compute())` can also stop while evaluating the argument.
- **UTC setters** and `setTime` are exact, and so are the UTC getters of such a `Date`, which contracts of loops and assertions can use too. An hour, a day or a month that is out of range moves the date, as in `setUTCMonth(12)` or `setUTCDate(0)`. An argument that is `NaN` or infinite, and a time beyond 8.64e15, give an invalid date. Only `setUTCFullYear` and `setTime` make an invalid date valid.
- **Local setters** depend on the time zone, and a proof covers every one. A change of the clock can skip or repeat an hour, and Samoa skipped the whole of 30 December 2011. So after `setHours(0, 0, 0, 0)`, `getHours()` can be 1, and the time can be later than before. A proof knows that the local time follows the setter, but not the offset from UTC before and after it, only that each is at most 26 hours and a whole number of seconds. That is enough to prove that a date stays valid, or to limit how far it moves. Use the UTC setters where an exact time matters.
- **Fractional arguments.** Component setters truncate toward zero. A guard such as `0 <= hours && hours < 24` therefore gives an integer from 0 through 23. The verifier uses the integer bounds in comparisons to prove ranges for these arguments. A strict bound at zero can disappear after truncation. For example, `setUTCSeconds(0.5)` sets the seconds to 0.
- **Large arguments.** Only the range of the new time is known for a year or a month above one million in size, and for another argument above one billion.
- Proofs are fastest where the time comes from a `Date`, an `int`, or a `number` parameter that a precondition makes a safe integer, as in `@requires Number.isInteger(x) && Math.abs(x) <= 8640000000000000` or `@requires Number.isSafeInteger(x)`. Any other `number` can reach the solver limit.

### Return a new Date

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
- **[Trusted functions](../contracts.md#trust-a-function-of-your-own).** The tag is assumed. It is false for a function that can return its argument or an object that it keeps, also if a function that a caller passes in does so. A false `@fresh` can make a false claim verify, like any other false contract of a trusted function: a caller that changes the result then also changes the argument, and the proof does not see it.
- **Caller.** A `const` for the result follows [the rules for `new Date(x)`](#change-a-date) if the function calls a setter on it. Otherwise it is like any other `Date`.
- **Subclasses.** The setters of a new `Date` of a subclass, and its getters in UTC, are assumed to work like those of `Date`, with any time zone for the local setters.
- The tag is supported only for a top-level function that returns a `Date`, also beside `null` or `undefined`.
