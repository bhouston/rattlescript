---
title: Formal Verification of Moment.js
sidebar_label: Moment.js
---

# Formal Verification of Moment.js

[Moment.js](https://github.com/moment/moment) parses, validates, changes and displays dates in more than 100 languages. We verified contracts on **393 of 869 functions and methods** and found that Turkish, Turkmen and Azerbaijani show the 40th day as `NaN`, 24 locales reject 24-hour times with a day period, and several languages use the wrong ending for numbers above 100.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 393 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               393 |               139 |             14 |   236 |         4 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/moment.git
cd moment
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 393 contract proofs.

## Example contract

A time zone offset has a sign, hours and minutes. [`signedOffset`](https://github.com/bhouston/moment/blob/verifyscript-contracts/src/lib/units/offset.js) turns them into minutes:

```js
/**
 * @param {string} sign
 * @param {int} hours
 * @param {int} minutes
 * @returns {number | null}
 * @requires (sign === '+' || sign === '-') && 0 <= hours && hours <= 99 && 0 <= minutes && minutes <= 99
 * @ensures real: result === null || (-720 <= result && result <= 840)
 * @ensures minutes: implies(minutes > 59, result === null)
 * @ensures east: implies(sign === '+' && minutes <= 59 && 60 * hours + minutes <= 840, result === 60 * hours + minutes)
 * @ensures west: implies(sign === '-' && minutes <= 59 && 60 * hours + minutes <= 720, result === -(60 * hours + minutes))
 */
```

Time zones range from 12 hours behind UTC to 14 hours ahead. The contract accepts every offset in this range and rejects all others, and it rejects 60 minutes or more. The code for RFC 2822 dates does not have this check, and the same limits fail there.

## Bugs found

| Bug                                                                                                                                                               | Affected                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **The 40th day and week are shown as `NaN`.** In Turkish, Turkmen and Azerbaijani, February 9 has the day of the year `NaN`. Day 140 gets the ending of 100.      | `Moment.format`, `Locale.ordinal`                                                  |
| **A 24-hour time with a day period is invalid in 24 locales.** Chinese `23:00 晚上` with `HH:mm A` is rejected, and English `23:00 PM` is accepted.               | `moment`, `moment.utc`, `moment.parseZone`, `Locale.meridiemHour`                  |
| **Dutch, Belgian Dutch, Frisian and Afrikaans ordinals are wrong from 102.** Day 102 of the year is `102ste` instead of `102de`.                                  | `Moment.format`, `Locale.ordinal`                                                  |
| **Kazakh, Kyrgyz and Tajik ordinals are wrong above 100.** Kazakh gives `10-шы` but `110-ші`.                                                                     | `Moment.format`, `Locale.ordinal`                                                  |
| **Northern Kurdish ordinals are wrong for 70 and 80.** Day 70 of the year is `70ê` instead of `70yê`.                                                             | `Moment.format`, `Locale.ordinal`                                                  |
| **Slovenian durations use the wrong plural above 100.** 101 years is `101 let` instead of `101 leto`.                                                             | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow`  |
| **A locale name with two underscores selects the wrong script.** `sr_Cyrl_RS` gives Serbian in Latin script, and `sr-Cyrl-RS` gives Cyrillic.                     | `moment`, `moment.locale`, `moment.localeData`, `Moment.locale`, `Duration.locale` |
| **Russian weeks are in the wrong case.** With thresholds for weeks, one week ago is `неделя назад` instead of `неделю назад`.                                     | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow`  |
| **Estonian seconds have no space after the number.** With a lower threshold for seconds, 5 seconds is `5sekundit`.                                                | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow`  |
| **RFC 2822 dates accept impossible time zones.** `+9999` is an offset of more than 100 hours. This bug is [reported](https://github.com/moment/moment/pull/6477). | `moment`, `moment.utc`, `moment.parseZone`                                         |
| **Klingon drops the thousands.** 1,000 years is `pagh DIS`, zero years.                                                                                           | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow`  |

The first seven bugs appear with ordinary dates, durations and locale names. Russian weeks and Estonian seconds need a changed threshold, which is a documented option. The last two need unusual input.

### The 40th day is NaN in Turkish

**The contract.** `ordinal` returns a text that starts with the number and ends with the suffix of its last part. The Turkish locale has a table of suffixes for the digits, the tens and 100.

**The error.** VerifyScript reports that a suffix can be undefined, with 40 as the counterexample. The tables of Turkish, Turkmen and Azerbaijani have no entry for 40, so the code adds a number and `undefined`:

```js
moment('2024-02-09').locale('tr').format('DDDo');
// 'NaN'
moment('2024-02-10').locale('tr').format('DDDo');
// "41'inci"
moment('2024-10-01').locale('tr').format('Wo');
// 'NaN'
```

For 140 and 240, the code finds the suffix of 100 instead and gives `140'üncü`.

**The correct behavior.** The suffix of 40 is `'ıncı` in Turkish, `'ynjy` in Turkmen and `-ıncı` in Azerbaijani.

### 24-hour times with a day period are invalid

**The contract.** `meridiemHour` combines an hour with a day period, such as 晚上 for the evening. The result is an hour from 0 to 23, and it is the same hour on a 12-hour clock.

**The error.** VerifyScript finds a counterexample: 23 with 下午, the afternoon, gives 35. The function adds 12 even if the hour already is in the 24-hour form:

```js
moment('23:00 晚上', 'HH:mm A', 'zh-cn').isValid();
// false
moment('11:00 晚上', 'hh:mm A', 'zh-cn').format('HH:mm');
// '23:00'
moment('23:00 PM', 'HH:mm A').format('HH:mm');
// '23:00'
```

The same mistake is in the locales bn, bn-bd, bo, gom-deva, gom-latn, gu, hi, id, jv, kn, ml, ms, ms-my, ne, pa-in, ss, ta, te, tg, ug-cn, zh-cn, zh-hk, zh-mo and zh-tw. The first hour that fails depends on the language. These locales cannot read back what they write with `HH:mm A`.

**The correct behavior.** The time is 23:00, as in English. The Marathi locale tests whether the hour is below 12 before it adds 12, and its contract verifies for all 24 hours.

### Dutch ordinals are wrong from 102

**The contract.** The ending of a Dutch ordinal follows the last part of the number. `102` ends like `2`, and `111` ends like `11`.

**The error.** VerifyScript finds the counterexample 409. The code gives every number from 20 the ending `ste`:

```js
moment('2023-01-02').locale('nl').format('DDDo');
// '2de'
moment('2023-04-12').locale('nl').format('DDDo');
// '102ste'
```

The Belgian Dutch, Frisian and Afrikaans locales use the same rule.

**The correct behavior.** Day 102 is `102de`, from honderdtweede. The numbers from 102 to 119 end in `de`, except 108. The same holds after 200 and 300.

### Slovenian plurals are wrong above 100

**The contract.** The Slovenian form of a noun depends on the last two digits. The plural rules of the Unicode CLDR, which the project uses as its baseline, give 1 and 101 the same form.

**The error.** VerifyScript finds a counterexample above 44,000, because the code compares the whole number with 1, 2 and 5:

```js
moment.duration(2, 'years').locale('sl').humanize();
// '2 leti'
moment.duration(102, 'years').locale('sl').humanize();
// '102 let'
```

**The correct behavior.** 101 years is `101 leto`, 102 years is `102 leti`, and 103 years is `103 leta`.

### A locale name with two underscores selects the wrong script

**The contract.** `normalizeLocale` replaces underscores with hyphens, so the result contains no underscore. The project's tests expect that `EN_gb` means `en-gb`.

**The error.** VerifyScript reports a result that still contains an underscore. The code replaces only the first one:

```js
moment().locale('sr-Cyrl-RS').locale();
// 'sr-cyrl'
moment().locale('sr_Cyrl_RS').locale();
// 'sr'
```

The names `uz_Latn_UZ` and `tzm_Latn_MA` also select the other script. In these examples, the locales of both scripts are loaded.

**The correct behavior.** Both names select `sr-cyrl`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                            | Affected                                                                          | Why we are not sure                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Croatian, Bosnian and Montenegrin plurals ignore the last digit.** 22 years is `22 godina` instead of `22 godine`, and 21 hours is `21 sati` instead of `21 sat`.                                      | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow` | The tests of these locales expect some of the forms, such as `21 sati`. Serbian has the forms that we expect. A fix for Montenegrin is [proposed](https://github.com/moment/moment/pull/6456). |
| **Lithuanian uses wrong forms for numbers that end in 1 and for 111 to 119.** 21 hours is `21 valandos`, and 111 years is `111 metai`.                                                                   | `Duration.humanize`, `Moment.from`, `Moment.fromNow`, `Moment.to`, `Moment.toNow` | A test expects `21 valandos`.                                                                                                                                                                  |
| **Spanish says `a las 1:00 PM`.** The locales es-us and es-do test for the hour 1, but show 13:00 as 1:00 PM.                                                                                            | `Moment.calendar`                                                                 | The tests expect this text. The Greek locale handles 13:00 like 1:00.                                                                                                                          |
| **Galician uses `á` for yesterday and `ás` for today.** 12:00 yesterday is `onte á 12:00`, and today it is `hoxe ás 12:00`.                                                                              | `Moment.calendar`                                                                 | The tests expect both texts.                                                                                                                                                                   |
| **Bosnian mixes two cases for last Sunday and last Wednesday.** Last Sunday is `prošlu nedjelja` instead of `prošlu nedjelju`.                                                                           | `Moment.calendar`                                                                 | The tests repeat the format. Croatian has the form that we expect.                                                                                                                             |
| **An unknown weekday name moves the date to Sunday.** `isoWeekday('xyz')` changes the date.                                                                                                              | `Moment.isoWeekday`, `Moment.day`                                                 | A test expects that `day` treats an unknown name as 0. A change is [proposed](https://github.com/moment/moment/pull/6461).                                                                     |
| **The unit `constructor` is taken as a known unit.** `normalizeUnits('constructor')` returns a function, and `moment.duration({ constructor: 1 })` is invalid. An unknown unit such as `foo` is ignored. | `moment.normalizeUnits`, `moment.duration`                                        | The type declarations do not allow this unit.                                                                                                                                                  |
| **A duration just below a minute is written as 60 seconds.** `moment.duration(59.9999, 's')` gives `PT60S`.                                                                                              | `Duration.toISOString`, `Duration.toJSON`                                         | It needs a fraction of a millisecond. The rounded text is a valid duration and has almost the same length.                                                                                     |

## Why coverage stops here

Moment.js is written in the style from before JavaScript classes. Its methods are functions that use `this` and are attached to a prototype later. VerifyScript supports `this` in classes only, by design. This stops 234 of the 476 functions that are not verified.

The other large groups read or change a `Moment` or a configuration object, replace digits with a callback, or fill an array with the parts of a date. Support for plain objects as parameters, for callbacks in `replace` and for writes to an array parameter would extend the coverage the most. Many functions have more than one blocker, and the table counts each function once.

| Limitation                                                                              | Functions | Example            | Issue                                                                                                                        |
| --------------------------------------------------------------------------------------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `this` in functions outside a class                                                     | 234       | `Moment.diff`      | [On purpose](../supported/older-javascript.md#this-outside-a-class)                                                          |
| Parameters and results that are a `Moment`, a configuration or another plain object     | 61        | `checkOverflow`    | [#1635](https://github.com/bhouston/verifyscript/issues/1635)                                                                |
| `replace` with a callback, a group or alternatives in the regular expression            | 43        | `preparse`         | [#1586](https://github.com/bhouston/verifyscript/issues/1586), [#1753](https://github.com/bhouston/verifyscript/issues/1753) |
| Writes to an element of an array parameter                                              | 30        | `parseMs`          | [#1687](https://github.com/bhouston/verifyscript/issues/1687)                                                                |
| Functions that take, return or contain a function                                       | 26        | `makeGetSet`       | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                  |
| Objects of a module that change, such as the list of locales                            | 23        | `defineLocale`     | [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                |
| Type tests with `Object.prototype.toString.call`, `hasOwnProperty.call` or `instanceof` | 15        | `isObject`         | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                           |
| Constants that hold arrays from `split`, or tables of arrays                            | 12        | `monthsShort`      | [#1742](https://github.com/bhouston/verifyscript/issues/1742), [#1743](https://github.com/bhouston/verifyscript/issues/1743) |
| Creating a date and reading the clock                                                   | 11        | `createUTCDate`    | [#1733](https://github.com/bhouston/verifyscript/issues/1733)                                                                |
| Parameters that change their meaning after a `typeof` test                              | 8         | `listMonths`       | [#1655](https://github.com/bhouston/verifyscript/issues/1655)                                                                |
| Numbers that are read from a text                                                       | 5         | `untruncateYear`   | [#1490](https://github.com/bhouston/verifyscript/issues/1490)                                                                |
| Empty functions, which have nothing to promise                                          | 3         | `updateOffset`     |                                                                                                                              |
| `toLowerCase` and the `i` flag for letters outside ASCII                                | 2         | `isPM` in Greek    | [#1745](https://github.com/bhouston/verifyscript/issues/1745), [#1746](https://github.com/bhouston/verifyscript/issues/1746) |
| A regular expression as a parameter                                                     | 1         | `offsetFromString` | [#1652](https://github.com/bhouston/verifyscript/issues/1652)                                                                |
| `concat` as a result                                                                    | 1         | `shiftWeekdays`    | [Use spread](../supported/arrays.md)                                                                                         |
| `substr`                                                                                | 1         | `zeroFill`         | [#1747](https://github.com/bhouston/verifyscript/issues/1747)                                                                |

Other limitations made us rewrite code or drop a claim:

- Contracts on function expressions ([#1575](https://github.com/bhouston/verifyscript/issues/1575)), locals without an initial value ([#823](https://github.com/bhouston/verifyscript/issues/823)) and loops whose variable is declared above them ([#1680](https://github.com/bhouston/verifyscript/issues/1680)).
- In isolated functions, imported constants declared with `var` ([#1649](https://github.com/bhouston/verifyscript/issues/1649)), default imports ([#1673](https://github.com/bhouston/verifyscript/issues/1673)), named clauses in imported helpers ([#1679](https://github.com/bhouston/verifyscript/issues/1679)), and a `switch` in a function that calls an imported helper ([#1726](https://github.com/bhouston/verifyscript/issues/1726)).
- A record in a local that is read with a calculated key ([#1744](https://github.com/bhouston/verifyscript/issues/1744)). These tables are constants of the module on the branch.
- Proofs without a result about `~~` ([#1748](https://github.com/bhouston/verifyscript/issues/1748)), the exact division `(x - x % 100) / 100` ([#1749](https://github.com/bhouston/verifyscript/issues/1749)), the last digit of `String(x)` ([#1750](https://github.com/bhouston/verifyscript/issues/1750)), and longer tables of texts ([#1751](https://github.com/bhouston/verifyscript/issues/1751), [#1752](https://github.com/bhouston/verifyscript/issues/1752)).

## Scope

- The contracts cover calculations with years, months, weeks and offsets, and the ordinals, plurals, day periods, digits and calendar phrases of the locales.
- They do not cover the methods of `Moment`, `Duration` and `Locale`, or parsing and formatting as a whole.
- Some contracts name limits that callers can exceed, such as an hour from 1 to 12 for `meridiemHour`. Without these limits, the check reports the bugs described above. [VERIFYSCRIPT.md](https://github.com/bhouston/moment/blob/verifyscript-contracts/VERIFYSCRIPT.md) lists them.
- Checked callbacks and methods are named functions on the branch, and some calculations and tables are declarations of their own. The project's 3,944 tests pass before and after these changes, with the time zone UTC.
- The study covers the folder `src` without its tests.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 393 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
