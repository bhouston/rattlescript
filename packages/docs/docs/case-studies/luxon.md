---
title: Formal Verification of Luxon
sidebar_label: Luxon
---

# Formal Verification of Luxon

[Luxon](https://github.com/moment/luxon) is a library for dates, times, durations and time zones in JavaScript. We used VerifyScript to formally check contracts on **74 functions and methods** and found **16 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/luxon.git
cd luxon
npm ci
npm run verify
```

## Example contract

[`to24Hour`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/impl/tokenParser.js) turns the hour of a 12-hour clock into an hour of the day. The three clauses together allow only one result for each input.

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

**The error.** VerifyScript refutes this. [`DateTime.utc`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/datetime.js) sets the zone to UTC on the object that it receives. The next call with the same object uses that zone.

```js
const options = { locale: 'fr' };
DateTime.utc(2024, 1, 1, options);
DateTime.local(2024, 1, 1, options).zoneName; // "UTC"
```

**The correct behavior.** The object stays `{ locale: "fr" }`, and `DateTime.local` uses the default zone.

### Relative times lose a hundredth

**The contract.** With `round: false`, [`toRelative`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/datetime.js) prints two decimals. A number that has two decimals needs no rounding, so it has to stay as it is.

**The error.** VerifyScript finds 1.13 as the first number from 1 that changes. The default rounding method is `"trunc"`. The product `1.13 * 100` is slightly less than 113, so [`roundTo`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/impl/util.js) cuts it to 112. The method `"ceil"` has the same problem in the other direction, for example with 1.09.

```js
const base = DateTime.utc(2024, 1, 1);
base.plus({ hours: 1.13 }).toRelative({ base, round: false }); // "in 1.12 hours"
```

**The correct behavior.** The result is “in 1.13 hours”.

### A normalized duration can have two signs

**The contract.** The documentation of `shiftTo` promises “a consistent sign (either all positive or all negative)”. After a unit borrows from the next larger one, it must not keep the wrong sign.

**The error.** [`unitsToBorrow`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/duration.js) rounds away from zero with a formula for whole numbers. The proof needs whole numbers as a precondition. For a fraction between −1 and 0, VerifyScript shows that nothing is borrowed.

```js
Duration.fromObject({ hours: 1, minutes: -0.5 }).normalize().toObject();
// { hours: 1, minutes: -0.5 }
```

**The correct behavior.** The result is `{ hours: 0, minutes: 59.5 }`.

### Local times near an old time change can be an hour off

**The contract.** `fixOffset` finds the offset of a local time from a first guess. If the local time exists, the result has to be an offset that the zone uses at that moment.

**The error.** VerifyScript proves this if the guess is one of the two offsets around the time change, and refutes it for other guesses. [`DateTime.fromISO`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/datetime.js) uses the present offset of the zone as its guess. Samoa now uses +13:00, but its offset changed from −10:00 to −11:00 on April 2, 2011.

```js
DateTime.fromISO('2011-04-02T12:00', { zone: 'Pacific/Apia' }).toISO();
// "2011-04-02T13:00:00.000-10:00"
```

**The correct behavior.** The result is `2011-04-02T12:00:00.000-11:00`.

### The fraction of a negated duration has the wrong sign

**The contract.** A minus sign before the `P` negates every part. The tests of the project expect that `-P-5Y-3M` is 5 years and 3 months. The milliseconds have to follow the seconds.

**The error.** VerifyScript gives the case with both minus signs as a counterexample. [`extractISODuration`](https://github.com/bhouston/luxon/blob/verifyscript-case-study/src/impl/regexParser.js) negates the milliseconds if either sign is there, and does not cancel two signs.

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

Date and time calculations depend on how the surrounding parser selects and applies token handlers. The nested functions in `unitForToken` use context from outside the function ([#491](https://github.com/bhouston/verifyscript/issues/491)). Proofs of individual calendar calculations leave that selection unchecked.
