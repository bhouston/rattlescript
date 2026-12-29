---
title: 'Case study inventories'
sidebar_label: Inventories
---

# Case study inventories

These tables support the [five open-source projects](open-source.md). The page ends with [a fixed sample](#a-fixed-sample) of library functions and the check that VerifyScript runs on [its own helpers](#checking-its-own-helpers).

## How to read the project tables

The [project table](open-source.md) counts each verified function once. The tables below describe tests of selected contracts. We deliberately supplied wrong postconditions or changed the implementation to break a guarantee. A rejection means the check caught a problem.

**Testing postconditions.** We negated the first postcondition of 53 functions across date-fns, es-toolkit, Hono and Recharts. For each project we checked the affected files with a configuration extending its own. We checked six date-fns callers separately with the original contracts on their helpers. **None of the 53 wrong contracts verified.** The solver reached its limit on four, three in date-fns and one in Hono. It reported a postcondition failure for the other 49. Of those reports, 37 used abstract values, so the examples may not correspond to a call you can run.

**Not decided** means that the solver reached a limit. This also fails the check, but it does not show that the contract is wrong.

## date-fns

**133 of 360 functions and parser methods verify.** The inventory excludes locales and the `fp` folder. On the [fork](https://github.com/bhouston/date-fns/tree/134e2ec3d697f8f2d3511282ee0da8962986b7ce), 13 proofs depend on a rewrite. Seven functions call `normalizeDate` once per argument instead of using a pair from `normalizeDates`. The other six call one of these seven.

- `differenceInCalendarMonths`, `differenceInCalendarQuarters` and `differenceInCalendarYears` return `NaN` for an invalid date. The year difference is either `NaN` or an integer with absolute value at most 547,582.
- `isSameDay`, `isSameHour`, `isSameMonth` and `isSameYear` return `false` if either date is invalid.
- `isThisHour`, `isThisMonth`, `isThisYear`, `isToday`, `isTomorrow` and `isYesterday` return `false` for an invalid date.

The helper `normalizeDate` also verifies. It falls outside the 360 functions in date-fns.

The 120 contracts on unchanged code vary in scope.

- **52 describe the result.** `isBefore` compares the two times exactly, `addHours` gives the date that is `amount * 3600000` milliseconds later, `getQuarter` is a whole number from 1 to 4, and `startOfDay` is at most 76 hours before and 52 hours after the date. The bounds in hours are wide because they hold for every time zone.
- **16 cover only whole numbers**, although date-fns also accepts fractions and `NaN`: 10 unit conversions that divide, such as `daysToWeeks`, and the setters `setDate`, `setDayOfYear`, `setHours`, `setMinutes`, `setSeconds` and `setMilliseconds`. date-fns has tests with such values, and the contracts say nothing about them.
- **52 say only what happens in special cases**: an invalid date, an amount that is `NaN`, or for some also an amount of 0. They do not say which date the function returns for other values. These are `addMinutes`, `subMinutes`, the functions that add or subtract days, weeks, months, quarters or years, the 16 functions such as `nextDay` and `previousMonday`, `setISODay`, `setYear`, `startOfDecade`, `endOfDecade`, `endOfMonth`, `startOfYear`, `endOfYear`, `lastDayOfYear`, `isMonday` to `isSunday`, `isWeekend`, `isFirstDayOfMonth`, `isLastDayOfMonth`, `isFuture`, `isPast`, `isSameMinute`, `isSameSecond`, `isThisMinute` and `isThisSecond`.

**Two functions are trusted, and nothing checks them.** `toDate` and `constructFrom` can call a function of the user, `options.in`, or the constructor of a subclass of `Date`, to make the date. Their contracts say that the new date has the time of the argument. So the proofs hold if each such function and each subclass keeps that time, as `UTCDate` and `TZDate` of date-fns do.

A contract that did not verify here led to [the bug in `getDaysInMonth`](open-source.md#getdaysinmonth-returns-1-for-a-month-of-30-days).

We tested the 120 contracts on unchanged code in two ways, and nothing wrong was verified. Before the check, we tried each change to the code in Node.js, and kept it only if some call breaks the contract:

| Result                                                                | Wrong contract | Changed code |
| --------------------------------------------------------------------- | -------------: | -----------: |
| Rejected with a counterexample to the contract                        |            100 |           78 |
| Rejected by a built-in check, for arithmetic beyond the safe integers |              0 |            9 |
| Not decided, because the solver reached its limit                     |             20 |           33 |

For 14 functions, neither the wrong contract nor the changed code was decided: `addDays`, `addMinutes`, `addMonths`, `compareAsc`, `differenceInMilliseconds`, `endOfDecade`, `endOfYear`, `getDaysInMonth`, `getUnixTime`, `isSameMinute`, `isSameSecond`, `lastDayOfYear`, `setYear` and `startOfDecade`.

## es-toolkit

**161 of 643 functions verify**, 145 on unchanged code and 16 after a rewrite. The [collection contracts](https://github.com/bhouston/es-toolkit/commit/553021a2505a506a15c1bae687940d086bc847f3) cover `every`, `some`, `findKey` and `findValue` for maps, and `every`, `some` and `find` for sets. Each takes a pure callback.

Two empty functions, `noop` and `asyncNoop`, pass the built-in checks. Neither has a contract, so neither counts.

We wrote a wrong contract for each function in a sample of 154. We also changed the code of each function so that it does something else. If VerifyScript still verified it, we tried another change, so these tables count functions and not changes:

| Original code, 138 functions                               | Wrong contract | Changed code |
| ---------------------------------------------------------- | -------------: | -----------: |
| Rejected with a counterexample                             |            135 |          134 |
| Not decided                                                |              3 |            2 |
| Rejected only for its type, so the contract was not tested |              0 |            2 |

| After a rewrite, 16 functions  | Wrong contract | Changed code |
| ------------------------------ | -------------: | -----------: |
| Rejected with a counterexample |             14 |           14 |
| Not decided                    |              2 |            2 |

Many contracts state only part of the result. In 10 functions, such as `escapeRegExp` and `random`, a first change still verified. The contracts of `range` and `rangeRight` for numbers say only that `step` is a whole number other than 0.

## PixiJS

**99 of 2,763 functions and methods verify**, including 14 methods of `Matrix` and 15 of `Rectangle`. All depend on type corrections elsewhere in the project.

### PixiJS study annotations

Apply the [annotations for these five helpers](https://github.com/bhouston/verifyscript/blob/main/studies/projects/pixijs.patch) to the [PixiJS fork](https://github.com/bhouston/pixijs/tree/183c3e0e1ffee9571f763274138ef460ab506761). From the fork root, run `git apply /path/to/pixijs.patch` and then `verifyscript check -p .configs/tsconfig.build.json`. The check reports the replacement of `containsRect` and two side-effect imports in `math-extras/util.ts`.

| Function               | What the contract checks                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `fourCCToInt32`        | For at least four code units, the result is an integer. If units 2 through 4 are zero, it equals the first.      |
| `floatEqual`           | Equal inputs pass. A difference below the tolerance passes, and an unequal pair at or above the tolerance fails. |
| `getTextureSampleType` | A suffix of `<u32>` gives `uint`, `<i32>` gives `sint`, and everything else gives `float`.                       |
| `isFullCircle`         | Equal angles give false. A clockwise sweep of at least a full turn gives true.                                   |
| `removeUrlParams`      | Neither `?` nor `#` remains, and a string with neither stays unchanged.                                          |

For example, the patch adds this comment above `removeUrlParams` in `src/utils/path.ts`.

```ts
/**
 * @ensures query: !result.includes('?')
 * @ensures hash: !result.includes('#')
 * @ensures same: implies(!url.includes('?') && !url.includes('#'), result === url)
 */
```

Negating the first postcondition of each of these five contracts produced five postcondition failures.

### Project dependencies and contract tests

One more function has a contract and is refused: `Rectangle.containsRect`. The optional `math-extras` module replaces that method when it is loaded, so its contract would say nothing about the code that runs.

PixiJS compiles without `strictNullChecks`. With it, four places in other code are type errors that stop these contracts, so the fork corrects them:

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

We tested the 94 contracts in the fork in two ways. No incorrect example verified.

| Test                                          | Rejected | Not decided | Rejected only for its type |
| --------------------------------------------- | -------: | ----------: | -------------------------: |
| A wrong contract for each function            |       89 |           5 |                          0 |
| 173 changes to the code that break a contract |      154 |          13 |                          6 |

The 6 are changes to `copyFrom` that TypeScript already refuses, so they do not test the contract.

80 of these 94 contracts state the whole result and every field that the function changes. The other 14 state only a part:

- `glFormatToGPUFormat`, `vkFormatToGPUFormat` and `getTextureFormatFromKTXTexture`: two entries of a table.
- `copySearchParams`, `addProgramDefines`, `migrateFragmentFromV7toV8` and `stripVersion`: a part of the text or its length.
- `Circle.strokeContains`, `Rectangle.isEmpty`, `RoundedRectangle.contains` and `Bounds.isValid`: some of the cases. For example, nothing about the round corners of `RoundedRectangle`.
- `Matrix.prepend`: the offset and one of the other four numbers.
- `Rectangle.ceil`: only that it returns the same object.
- `squaredDistanceToLineSegment`: that the result is never negative and is `NaN` for a `NaN` point, but not the distance itself.

## Hono

**32 of 567 functions and methods verify** with comments and number types alone. For example, `dirname` returns an empty string for paths without separators. `endsWithWildcard` checks the final key of a nonempty array. `signalToText` handles strings, booleans, `null` and `undefined`. `colorStatus` returns the plain status when color is off, and chooses the expected color for 2xx through 5xx responses.

The check reports an unsupported import in `timing.ts`, `import '../../context'`.

We tested a sample of 28 contracts in two ways. No incorrect example verified.

| Test                                         | Rejected | Not decided |
| -------------------------------------------- | -------: | ----------: |
| A wrong contract for each function           |       27 |           1 |
| 62 changes to the code that break a contract |       52 |          10 |

## Recharts

**163 of 1,167 functions and methods verify**, 139 on unchanged code and 24 after a change. The [chart contracts](https://github.com/bhouston/recharts/commit/7067d34ebfce78a56688d1c08e9386fa4ab27f72) cover coordinates, rectangle dimensions, tooltip interactions and fields of chart state.

In `addToTreemapNodeIndex` and `addToSunburstNodeIndex`, a default argument replaces `undefined` with the empty string before the contract runs. The checker flagged [two unreachable clauses](https://github.com/bhouston/recharts/commit/3c0db5b891281920155fd53b689d0825da5582f3) that tested for `undefined`.

The 24 changes break down as follows.

| Change                                                                                                                             | Functions |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------: |
| Only types: the result type is written in place with readonly fields, or a parameter has a type with only the fields that are read |        10 |
| The object from a helper is copied into a new object, as in `panViewport`                                                          |         8 |
| `null` is handled before it reaches a template string, in `addToTreemapNodeIndex` and `addToSunburstNodeIndex`                     |         2 |
| Declared fields in place of parameter properties, in the class `OffsetPathContext`                                                 |         2 |
| A local variable in place of the swap `[start, end] = [end, start]`, in `clampViewport`                                            |         1 |
| A function declaration in place of a `const` with a function type, `refEquality`                                                   |         1 |

We tested a sample of 134 contracts in two ways. No incorrect example verified.

| Test                                                                    | Rejected | Not decided |
| ----------------------------------------------------------------------- | -------: | ----------: |
| A wrong contract for each of the 110 functions with their original code |      108 |           2 |
| 170 changes to their code that break a contract                         |      168 |           2 |
| A wrong contract for each of the 24 changed functions                   |       23 |           1 |
| 45 changes to their code that break a contract                          |       43 |           2 |

The checker also found two contracts that looked right but were too strong: one missed that an index can be `undefined`, the other that an angle can be `NaN`.

Some contracts say less than one would like. `convertToPx` proves only that the result is `NaN` exactly when the input is, so a wrong conversion factor would not be found. `parseDeltaAngle` and the two `getDeltaAngle` functions prove the limit and the sign of the difference, but not its size. `getAnimationStartedTime` and `getBeginStartedTime` prove only when the result is `undefined`.

## A fixed sample

To avoid picking only code that works, we chose twelve functions from three npm packages before looking at their implementations. The function bodies are unchanged copies of the published source. **11 of 12 verify** in the default numeric mode. The remaining function, `quadInOut`, uses the value of `t *= 2` inside a comparison, which VerifyScript does not support.

| Package                 | Selected | Verified |
| ----------------------- | -------: | -------: |
| d3-ease 3.0.1           |        4 |        3 |
| simple-statistics 7.8.8 |        4 |        4 |
| lodash-es 4.17.21       |        4 |        4 |
| Total                   |       12 |       11 |

The [selection protocol](https://github.com/bhouston/verifyscript/blob/main/studies/libraries/PLAN.md) explains how we chose the sample. Twelve functions are too few to estimate whole-package coverage.

To reproduce the results, copy [the twelve excerpts](https://github.com/bhouston/verifyscript/tree/main/studies/libraries/samples) to a new directory. Keep their executable code intact. Make these four changes to comments and run `verifyscript check *.js` there.

**`min` and `max`.** In `min.js`, replace the two contract tags below the types and put the second comment immediately before the `for` loop. The minimum must be a lower bound and must occur in the array. The loop proves both facts for the prefix it has visited.

```js
// Replace @requires and @ensures in the function's JSDoc.
/**
 * @requires x.length > 0 && x.every(v => !Number.isNaN(v))
 * @ensures x.every(v => result <= v) && x.some(v => result === v)
 */

// Before the loop
/** @invariant 1 <= i && i <= x.length
 * @invariant forall(0, i, j => value <= x[j])
 * @invariant exists(0, i, j => value === x[j]) */
```

In `max.js`, use the same annotations with `result >= v` and `value >= x[j]`. Keep the index bounds unchanged. These guarantees apply to every nonempty dense number array without `NaN`. The original contracts covered only `[3, -2]`.

**`sumSimple`.** Replace the two contract tags as shown. Type the accumulator as a JavaScript number and describe the three possible positions of the loop. The initial zero matters for signed zero. `Object.is` distinguishes the zeros and accepts matching `NaN` results.

```js
/**
 * @requires x.length === 2
 * @ensures Object.is(result, (0 + x[0]) + x[1])
 */

// Before let value = 0
/** @type {number} */

// Before the loop
/** @invariant 0 <= i && i <= x.length && Object.is(value, i === 0 ? 0 : i === 1 ? 0 + x[0] : (0 + x[0]) + x[1]) */
```

**`isNil`.** Give the previously unannotated function a contract for numbers and the two missing values.

```js
/**
 * @param {number|null|undefined} value
 * @returns {boolean}
 * @ensures result === (value === null || value === undefined)
 */
```

We also reversed the comparison in each extremum, changed addition to subtraction in `sumSimple` and changed `==` to `!=` in `isNil`. All four changes failed verification. The three loops failed to preserve an invariant. `isNil` failed its postcondition.

### What the contracts leave open

We tried a stronger guarantee on the private `sign` helper from simple-statistics. Add `@ensures result !== 1 || x > 0` to its comment and check the file. VerifyScript reports `x = NaN, $result = 1`. Node confirms it. Both `NaN < 0` and `NaN === 0` are false, so execution reaches the positive branch. The [upstream description](https://unpkg.com/simple-statistics@7.8.8/src/sign.js) specifies real inputs, so this is a boundary of the guarantee. We did not count it as a library bug.

Two other checks can be strengthened without restricting the input to a few examples. In separate copies, keep the return types and replace the original requirements and guarantees with these:

- **`linear`** verifies `@ensures Object.is(result, t)` for every number, including `NaN` and negative zero.
- **`defaultTo`** with `@param {number|null|undefined} value` and a numeric fallback verifies `@ensures Object.is(result, value === null || value === undefined || Number.isNaN(value) ? defaultValue : value)`.

## Checking its own helpers

CI checks VerifyScript’s own interval arithmetic, range checks, time budgets and `float32` rounding. It verifies 28 of 1,774 declarations in the core package and 5 of 25 in the CLI.

Those 33 proofs contain 163 separate goals. For 50 of them, a second checker confirmed a linear arithmetic certificate, so they do not rest on the solver's answer alone. A further 7 only needed one valid input, which was replayed independently. The other 106 rely on the solver.

This does not verify VerifyScript. The parser, the translation to solver queries, the compiler and the rest of the certificate checker are trusted. [How verification works](https://github.com/bhouston/verifyscript/blob/main/docs/engineering-notes.md#how-verifyscript-checks-its-own-arithmetic) explains the self-check. Run it from a checkout with `pnpm check:core`.
