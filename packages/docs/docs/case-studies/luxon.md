---
title: Formal Verification of Luxon
sidebar_label: Luxon
---

# Formal Verification of Luxon

[Luxon](https://github.com/moment/luxon) is a library for dates, times, durations and time zones in JavaScript. We previously verified contracts on **74 of 586 functions and methods** and found that `DateTime.utc` changes the options of its caller, that relative times lose a hundredth, and that normalized durations can mix signs.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 74 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                67 |                15 |              3 |    24 |        25 |       7 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/luxon.git
cd luxon
npm ci
npm run verify
```

The batch review reproduced 67 of the 74 contract proofs and left 7 unmatched.

## Example contract

[`to24Hour`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/impl/tokenParser.js) turns the hour of a 12-hour clock into an hour of the day. The three clauses together allow only one result for each input.

```js
/**
 * @requires 1 <= hour && hour <= 12
 * @requires meridiem === 0 || meridiem === 1
 * @ensures 0 <= result && result <= 23
 * @ensures (result >= 12) === (meridiem === 1)
 * @ensures result % 12 === hour % 12
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                           | Affected                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **`DateTime.utc` changes the options object of the caller.** After `DateTime.utc(2024, 1, 1, options)`, `options.zone` is UTC, and `DateTime.local(2024, 1, 1, options)` gives UTC too. A frozen object throws a `TypeError`. | `DateTime.utc`                                                                                                     |
| **Relative times lose a hundredth.** `toRelative({ round: false })` for a time 1.13 hours ahead gives “in 1.12 hours”.                                                                                                        | `DateTime.toRelative`                                                                                              |
| **A normalized duration can have two signs.** `Duration.fromObject({ hours: 1, minutes: -0.5 }).normalize()` keeps 1 hour and −0.5 minutes.                                                                                   | `Duration.shiftTo`, `Duration.normalize`                                                                           |
| **The numbering system of the locale string wins over the requested one.** For the locale `ar-u-nu-latn`, `reconfigure({ numberingSystem: "arab" })` still prints Latin digits.                                               | `DateTime.reconfigure`, `DateTime.toLocaleString`, `DateTime.toFormat`, `Duration.reconfigure`                     |
| **Full-width 8 and 9 are dropped.** With `numberingSystem: "fullwide"`, `２０１９` is read as the year 201. An [open issue](https://github.com/moment/luxon/issues/1806) describes it.                                        | `DateTime.fromFormat`                                                                                              |
| **Splitting by a negative duration never ends.** `interval.splitBy({ hours: -1 })` and `interval.divideEqually(-1)` never stop. An [open issue](https://github.com/moment/luxon/issues/1805) describes it.                    | `Interval.splitBy`, `Interval.divideEqually`                                                                       |
| **The fraction of a negated duration has the wrong sign.** `Duration.fromISO("-PT-5.5S")` gives 5 seconds and −500 milliseconds. This needs a minus sign before the `P` and one before the seconds.                           | `Duration.fromISO`                                                                                                 |
| **Local times near an old time change can be an hour off.** `2011-04-02T12:00` in `Pacific/Apia` becomes 13:00 with an offset that had ended. This needs a zone that has since changed its standard time.                     | `DateTime.fromISO`, `DateTime.fromSQL`, `DateTime.fromFormat`, `DateTime.fromObject`, `DateTime.local`             |
| **Seconds with a fraction can lose a millisecond.** `DateTime.fromSeconds(1.001)` has the millisecond 0. We found this for times just after 1970. Nine blocks of 64 milliseconds from 2023 have no loss.                      | `DateTime.fromSeconds`                                                                                             |
| **Narrow offsets below ten minutes have one digit.** An offset of 305 minutes is written as `+5:5`, which Luxon cannot parse. This needs an unusual offset.                                                                   | `DateTime.toFormat`                                                                                                |
| **`constructor` counts as a unit name.** `Duration.fromObject({ constructor: 1 })` does not throw, unlike other unknown units. This needs an unusual name.                                                                    | `Duration.fromObject`, `DateTime.fromObject`, `DateTime.set`, `DateTime.startOf`, `DateTime.plus`                  |
| **Changing the result of `Info.meridiems` changes later output.** After `Info.meridiems({ locale: "en" })[0] = "x"`, `toFormat("a")` prints `x` in the morning. This needs code that writes to the returned array.            | `Info.meridiems`                                                                                                   |
| **24:00 loses a day in the years 0 to 99.** `0050-06-15T24:00` becomes the start of June 15. This needs an extreme year.                                                                                                      | `DateTime.fromISO`, `DateTime.fromFormat`, `DateTime.fromObject`, `DateTime.utc`, `DateTime.local`, `DateTime.set` |
| **The year 0 is AD in English.** `toFormat("G")` gives `AD` for `en` and `BC` for `en-GB`. The year 0 is 1 BC. This needs an extreme year.                                                                                    | `DateTime.toFormat`                                                                                                |
| **February 29 of the year 0 has the weekday of March 1.** Both days have the ISO week date `0000-W09-3`. This needs an extreme year.                                                                                          | `DateTime.weekday`, `DateTime.toISOWeekDate`                                                                       |
| **Very large durations lose digits of the exponent.** `Duration.fromObject({ years: 1e30 }).toISO()` gives `P1e+3Y`. This needs an extreme number.                                                                            | `Duration.toISO`                                                                                                   |

### `DateTime.utc` changes the options of the caller

**The contract.** `DateTime.utc` takes an options object as its last argument. The documentation gives no reason to expect a change to it, so its `zone` has to be the same before and after the call.

**The error.** VerifyScript refutes this. [`DateTime.utc`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/datetime.js) sets the zone to UTC on the object that it receives. The next call with the same object uses that zone.

```js
const options = { locale: 'fr' };
DateTime.utc(2024, 1, 1, options);
DateTime.local(2024, 1, 1, options).zoneName; // "UTC"
```

**The correct behavior.** The object stays `{ locale: "fr" }`, and `DateTime.local` uses the default zone.

### Relative times lose a hundredth

**The contract.** With `round: false`, [`toRelative`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/datetime.js) prints two decimals. A number that has two decimals needs no rounding, so it has to stay as it is.

**The error.** VerifyScript finds 1.13 as the first number from 1 that changes. The default rounding method is `"trunc"`. The product `1.13 * 100` is slightly less than 113, so [`roundTo`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/impl/util.js) cuts it to 112. The method `"ceil"` has the same problem in the other direction, for example with 1.09.

```js
const base = DateTime.utc(2024, 1, 1);
base.plus({ hours: 1.13 }).toRelative({ base, round: false }); // "in 1.12 hours"
```

**The correct behavior.** The result is “in 1.13 hours”.

### A normalized duration can have two signs

**The contract.** The documentation of `shiftTo` promises “a consistent sign (either all positive or all negative)”. After a unit borrows from the next larger one, it must not keep the wrong sign.

**The error.** [`unitsToBorrow`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/duration.js) rounds away from zero with a formula for whole numbers. The proof needs whole numbers as a precondition. For a fraction between −1 and 0, VerifyScript shows that nothing is borrowed.

```js
Duration.fromObject({ hours: 1, minutes: -0.5 }).normalize().toObject();
// { hours: 1, minutes: -0.5 }
```

**The correct behavior.** The result is `{ hours: 0, minutes: 59.5 }`.

### Local times near an old time change can be an hour off

**The contract.** `fixOffset` finds the offset of a local time from a first guess. If the local time exists, the result has to be an offset that the zone uses at that moment.

**The error.** VerifyScript proves this if the guess is one of the two offsets around the time change, and refutes it for other guesses. [`DateTime.fromISO`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/datetime.js) uses the present offset of the zone as its guess. Samoa now uses +13:00, but its offset changed from −10:00 to −11:00 on April 2, 2011.

```js
DateTime.fromISO('2011-04-02T12:00', { zone: 'Pacific/Apia' }).toISO();
// "2011-04-02T13:00:00.000-10:00"
```

**The correct behavior.** The result is `2011-04-02T12:00:00.000-11:00`.

### The fraction of a negated duration has the wrong sign

**The contract.** A minus sign before the `P` negates every part. The tests of the project expect that `-P-5Y-3M` is 5 years and 3 months. The milliseconds have to follow the seconds.

**The error.** VerifyScript gives the case with both minus signs as a counterexample. [`extractISODuration`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/impl/regexParser.js) negates the milliseconds if either sign is there, and does not cancel two signs.

```js
Duration.fromISO('-PT-5.5S').toObject(); // { seconds: 5, milliseconds: -500 }
```

**The correct behavior.** The result is `{ seconds: 5, milliseconds: 500 }`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                                                  | Affected                                | Why we are not sure                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **The order decides whether an invalid date wins.** `DateTime.min(valid, invalid)` is invalid, and `DateTime.min(invalid, valid)` is valid.                                                                                                    | `DateTime.min`, `DateTime.max`          | The documentation does not say how invalid dates compare.                                                  |
| **An empty interval overlaps an interval that contains it.** `overlaps` returns `true`, `engulfs` returns `true`, and `intersection` returns `null`.                                                                                           | `Interval.overlaps`, `Interval.engulfs` | The documentation does not define these methods for empty intervals.                                       |
| **Two-digit years from 50 to 60 in RFC 2822 dates are in the 21st century.** `01 Nov 55 13:23:12 +0000` gives 2055. RFC 2822 says that 50 to 99 mean 1950 to 1999.                                                                             | `DateTime.fromRFC2822`                  | `Settings.twoDigitCutoffYear` is documented for every two-digit year, and its default is 60.               |
| **The cutoff year counts as the later century.** With a cutoff of 50, `50` gives 2050, and an example in the documentation gives 1950. With a cutoff of 0, `00` gives 2000, and the documentation says that all years are in the 20th century. | `DateTime.fromFormat`                   | The text above the examples says that numbers equal to the cutoff mean 20xx, so the examples may be wrong. |
| **Offsets of more than a day are accepted.** `+99:99` is read as an offset of 100 hours and 39 minutes, and `+05:75` as `+06:15`.                                                                                                              | `DateTime.fromISO`                      | The parser may be lenient on purpose. An extreme input is needed.                                          |

## Why coverage stops here

Most of Luxon works with `DateTime`, `Duration` and `Interval` objects that are built from option objects and pass through each other's methods. One function without a contract blocks each method that calls it. Support for plain objects with calculated keys, and for fields that can be `null`, would extend coverage the most.

The table lists all 512 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                          | Functions | Example                       | Issue                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods and functions that call one with another limitation                                                         | 113       | `DateTime.plus`               |                                                                                                                                                                                                                                                            |
| Closures, nested functions and functions as values                                                                  | 91        | `unitForToken`                | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1575](https://github.com/bhouston/verifyscript/issues/1575)                                                                                                                                 |
| Objects with calculated keys, spreads, and arrays of objects                                                        | 51        | `Duration.shiftTo`            | [#1582](https://github.com/bhouston/verifyscript/issues/1582), [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1585](https://github.com/bhouston/verifyscript/issues/1585), [#1588](https://github.com/bhouston/verifyscript/issues/1588) |
| Static methods in a file that also writes to a calculated key                                                       | 49        | `Interval.fromDateTimes`      | [#1722](https://github.com/bhouston/verifyscript/issues/1722)                                                                                                                                                                                              |
| Fields that hold a plain object or `null`, and text fields of such an object                                        | 48        | `DateTime.year`               | [#1723](https://github.com/bhouston/verifyscript/issues/1723), [#1724](https://github.com/bhouston/verifyscript/issues/1724), [#1725](https://github.com/bhouston/verifyscript/issues/1725)                                                                |
| Static getters and setters                                                                                          | 40        | `Settings.twoDigitCutoffYear` | [#1721](https://github.com/bhouston/verifyscript/issues/1721)                                                                                                                                                                                              |
| `Intl` objects and the caches that hold them                                                                        | 35        | `IANAZone.offset`             | [#1735](https://github.com/bhouston/verifyscript/issues/1735), [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                                                                               |
| Imported functions with a date, a type guard or a parameter of type `unknown`, and records built from their results | 24        | `gregorianToWeek`             | [#1726](https://github.com/bhouston/verifyscript/issues/1726)                                                                                                                                                                                              |
| The groups of a regular expression match                                                                            | 15        | `extractISOTime`              | [#1727](https://github.com/bhouston/verifyscript/issues/1727)                                                                                                                                                                                              |
| Comparing objects by their `valueOf`                                                                                | 12        | `Interval.contains`           | [#1728](https://github.com/bhouston/verifyscript/issues/1728)                                                                                                                                                                                              |
| Throwing an error class of the project                                                                              | 11        | `asNumber`                    | [#1731](https://github.com/bhouston/verifyscript/issues/1731)                                                                                                                                                                                              |
| Getters that a subclass overrides, or that have more than one statement                                             | 7         | `IANAZone.equals`             | [#1729](https://github.com/bhouston/verifyscript/issues/1729), [#1730](https://github.com/bhouston/verifyscript/issues/1730)                                                                                                                               |
| Copies of constant arrays, and exported constant arrays                                                             | 7         | `months`                      | [#1732](https://github.com/bhouston/verifyscript/issues/1732)                                                                                                                                                                                              |
| Several replacements in a row, and replacements with a group                                                        | 3         | `stripInsensitivities`        | [#1590](https://github.com/bhouston/verifyscript/issues/1590), [#1586](https://github.com/bhouston/verifyscript/issues/1586)                                                                                                                               |
| The text of any number                                                                                              | 3         | `toISONumber`                 | [#1577](https://github.com/bhouston/verifyscript/issues/1577)                                                                                                                                                                                              |
| `Object.prototype` functions called with `call`                                                                     | 2         | `isDate`                      | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                         |
| `Date.UTC`                                                                                                          | 1         | `objToLocalTS`                | [#1733](https://github.com/bhouston/verifyscript/issues/1733)                                                                                                                                                                                              |

Other limitations made us rewrite code or drop a claim:

- Isolated functions cannot import a helper that has a named clause ([#1679](https://github.com/bhouston/verifyscript/issues/1679)) or a `switch` statement ([#1726](https://github.com/bhouston/verifyscript/issues/1726)).
- A class with a calculated member name cannot have contracts ([#1734](https://github.com/bhouston/verifyscript/issues/1734)). The branch assigns the inspection methods for Node.js after the class.
- Some claims about rounding stay undecided in a `switch` ([#1736](https://github.com/bhouston/verifyscript/issues/1736)).
- A field without a declared type is taken as a number, also if it holds an object. We dropped contracts that relied on such fields ([#1720](https://github.com/bhouston/verifyscript/issues/1720)).

## Scope

We tried every function in `src`. The contracts cover leap years, month lengths, weekdays, ordinals, unit names, the calendar fields of a timestamp, offsets as text, padding, rounding, the parts of ISO strings, comparisons of intervals, and the properties of fixed, invalid, system and IANA zones.

Many verified functions are calculations that the branch moves out of a larger function, such as [`quarterOf`](https://github.com/bhouston/luxon/blob/verifyscript-contracts/src/datetime.js). The public functions call them. The project has 1,222 tests. Before and after these changes, 1,213 pass and the same 9 fail, because they expect other `Intl` output than the installed Node.js version gives.

Most contracts state part of the behavior, such as a range, a sign or a length. Dates cover the years that JavaScript supports, or a smaller range that the contract names. The data and rules of time zones come from `Intl` and are not verified. The contract for a bug often looks at the calculation alone. We called the original function with an input for each one.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 67 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
