---
title: 'Case study inventories'
sidebar_label: Inventories
---

# Case study inventories

These tables support the [five open-source projects](open-source.md). The page ends with [a fixed sample](#a-fixed-sample) of library functions and the check that RattleScript runs on [its own helpers](#checking-its-own-helpers).

## How to read the project tables

We checked two revisions of each project during the [RattleScript 0.0.18](https://github.com/bhouston/rattlescript/tree/v0.0.18) release. We repeated the PixiJS checks after fixing [a regression](https://github.com/bhouston/rattlescript/issues/1293) in the release candidate. The first two columns use the commits in the original studies below, and the last uses the [newer revisions](open-source.md) of the same forks. Each count covers functions in the original sample with contracts of their own.

| Project                   | Original study, 0.0.15 | Same fork revision, 0.0.18 | Updated fork, 0.0.18 |
| ------------------------- | ---------------------: | -------------------------: | -------------------: |
| [date-fns](#date-fns)     |                    120 |                        120 |                  133 |
| [es-toolkit](#es-toolkit) |                    154 |                        154 |                  161 |
| [PixiJS](#pixijs)         |                     94 |                         94 |                   94 |
| [Hono](#hono)             |                     28 |                         28 |                   32 |
| [Recharts](#recharts)     |                    134 |                        132 |                  163 |
| Total                     |                    530 |                        528 |                  583 |

**Testing the new contracts.** We negated the first postcondition of each of the 53 additional contracts. For each project we checked the affected files with a configuration extending its own. We checked six date-fns callers separately with the original contracts on their helpers. **None of the 53 wrong contracts verified.** The solver reached its limit on four, three in date-fns and one in Hono. It reported a postcondition failure for the other 49. Of those reports, 37 used abstract values, so the examples may not correspond to a call you can run.

**Earlier tests.** The original study replaced each of the 530 contracts with a wrong one. The solver reported a counterexample for 496 and reached its limit on 34. It verified none. The tests on 24 changed Recharts functions used 0.0.15 and the others used 0.0.14. The per-project tables below preserve these tests and the earlier survey of obstacles. They describe the original revisions. Some of the obstacles have since been removed.

- **Not decided** means that the solver reached a limit. This also fails the check, but it does not show that the contract is wrong.
- **What stops a function first.** The tables count each function under the first cause only. Most functions have more than one, so removing a cause does not make all its functions verify.

## date-fns

The [updated fork](https://github.com/bhouston/date-fns/tree/134e2ec3d697f8f2d3511282ee0da8962986b7ce) adds 13 proofs. Seven functions call `normalizeDate` once per argument instead of using a pair from `normalizeDates`. The other six call one of these seven.

- `differenceInCalendarMonths`, `differenceInCalendarQuarters` and `differenceInCalendarYears` return `NaN` for an invalid date. The year difference is either `NaN` or an integer with absolute value at most 547,582.
- `isSameDay`, `isSameHour`, `isSameMonth` and `isSameYear` return `false` if either date is invalid.
- `isThisHour`, `isThisMonth`, `isThisYear`, `isToday`, `isTomorrow` and `isYesterday` return `false` for an invalid date.

The new helper also verifies. It falls outside the original 360 functions.

### Original date-fns study

[date-fns](https://github.com/date-fns/date-fns/tree/v4.4.0) v4.4.0 has 360 functions and parser methods without the locales and the `fp` folder. **120 of them verify with a contract**, in one check of the whole project with its own `pkgs/core/tsconfig.json`. [The fork](https://github.com/bhouston/date-fns/tree/bda1da52bdcd23aa36d8020660d1cf196dd60464) adds only contracts and number types. The tests of date-fns give the same result with it. The contracts do not all say the same amount:

- **52 describe the result.** `isBefore` compares the two times exactly, `addHours` gives the date that is `amount * 3600000` milliseconds later, `getQuarter` is a whole number from 1 to 4, and `startOfDay` is at most 76 hours before and 52 hours after the date. The bounds in hours are wide because they hold for every time zone.
- **16 cover only whole numbers**, although date-fns also accepts fractions and `NaN`: 10 unit conversions that divide, such as `daysToWeeks`, and the setters `setDate`, `setDayOfYear`, `setHours`, `setMinutes`, `setSeconds` and `setMilliseconds`. date-fns has tests with such values, and the contracts say nothing about them.
- **52 say only what happens in special cases**: an invalid date, an amount that is `NaN`, or for some also an amount of 0. They do not say which date the function returns for other values. These are `addMinutes`, `subMinutes`, the functions that add or subtract days, weeks, months, quarters or years, the 16 functions such as `nextDay` and `previousMonday`, `setISODay`, `setYear`, `startOfDecade`, `endOfDecade`, `endOfMonth`, `startOfYear`, `endOfYear`, `lastDayOfYear`, `isMonday` to `isSunday`, `isWeekend`, `isFirstDayOfMonth`, `isLastDayOfMonth`, `isFuture`, `isPast`, `isSameMinute`, `isSameSecond`, `isThisMinute` and `isThisSecond`.

**Two functions are trusted, and nothing checks them.** `toDate` and `constructFrom` can call a function of the user, `options.in`, or the constructor of a subclass of `Date`, to make the date. Their contracts say that the new date has the time of the argument. So the proofs hold if each such function and each subclass keeps that time, as `UTCDate` and `TZDate` of date-fns do.

A contract that did not verify here led to [the bug in `getDaysInMonth`](open-source.md#getdaysinmonth-returns-1-for-a-month-of-30-days).

We tested each contract in two ways, and nothing wrong was verified. Before the check, we tried each change to the code in Node.js, and kept it only if some call breaks the contract:

| Result                                                                | Wrong contract | Changed code |
| --------------------------------------------------------------------- | -------------: | -----------: |
| Rejected with a counterexample to the contract                        |            100 |           78 |
| Rejected by a built-in check, for arithmetic beyond the safe integers |              0 |            9 |
| Not decided, because the solver reached its limit                     |             20 |           33 |

For 14 functions, neither the wrong contract nor the changed code was decided: `addDays`, `addMinutes`, `addMonths`, `compareAsc`, `differenceInMilliseconds`, `endOfDecade`, `endOfYear`, `getDaysInMonth`, `getUnixTime`, `isSameMinute`, `isSameSecond`, `lastDayOfYear`, `setYear` and `startOfDecade`.

This is what stops the other 238 functions first:

| Cause                                                                                                                                                                        | Functions |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------: |
| Methods of the parser classes, nearly all of which extend the generic class `Parser<Value>`                                                                                  |        88 |
| `normalizeDates`, which has a rest parameter and returns a tuple, or a function that calls it                                                                                |        61 |
| A `Date` that the function makes or changes, passed to another function                                                                                                      |        14 |
| The record of default options, such as the first day of the week                                                                                                             |        10 |
| `%` with a year or a month, which is a floating-point number                                                                                                                 |         8 |
| No cause in the code, but no useful contract verifies: `getDecade`, `milliseconds`, `startOfToday`, `endOfToday`, `startOfYesterday`, `endOfYesterday` and `startOfTomorrow` |         7 |
| Other causes, each with at most 4 functions                                                                                                                                  |        50 |

[date-fns.json](https://github.com/bhouston/rattlescript/blob/main/studies/projects/date-fns.json) lists every function with its wrong contract and its change to the code, or with the first message.

## es-toolkit

The [seven new contracts](https://github.com/bhouston/es-toolkit/commit/553021a2505a506a15c1bae687940d086bc847f3) cover `every`, `some`, `findKey` and `findValue` for maps, and `every`, `some` and `find` for sets. Each takes a pure callback. They bring the count with original code to 145. The 16 rewrites still verify.

### Original es-toolkit study

[es-toolkit](https://github.com/toss/es-toolkit/tree/v1.54.0) v1.54.0 has 643 functions. **154 of them verify with a contract**, 138 with their original code and 16 after a rewrite, in one check of the whole project with its own `tsconfig.json`. The contracts and the rewrites are in [a fork](https://github.com/bhouston/es-toolkit/tree/f837a36415e2675be88f24ffc9304297bc110e66). es-toolkit's own tests give the same result with it. Two more functions, `noop` and `asyncNoop`, are empty. They pass the built-in checks and have nothing to state.

We wrote a wrong contract for each function. We also changed the code of each function so that it does something else. If RattleScript still verified it, we tried another change, so these tables count functions and not changes:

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

This is the first cause for each of the other 487 functions. Most have more than one, so removing a cause does not always make its functions verify. If a function stops at a helper, it is counted under the cause of the helper.

| What stops the function first                                                         | Functions |
| ------------------------------------------------------------------------------------- | --------: |
| `unknown`, `any`, a union, or a type parameter next to another type                   |       112 |
| Arrays: nested ones, elements of an unknown type, `sort`, writes to a copy and others |        61 |
| `ArrayLike`                                                                           |        50 |
| Rest parameters                                                                       |        49 |
| Objects: keys that are not known, unions of objects, prototypes                       |        49 |
| Async code with type parameters, iterators and objects of the platform                |        38 |
| Functions as values                                                                   |        34 |
| `Map` and `Set`, most with keys or values that are objects                            |        28 |
| Texts and regular expressions in constants                                            |        26 |
| Default values of parameters that are not constant                                    |        18 |
| Hidden type errors (`@ts-ignore`, `@ts-expect-error`)                                 |         9 |
| Other                                                                                 |        13 |

The fork also has two changes that verify no further function. `isBuffer` has no hidden type error. `template`, which compiles text into a function, does this through a small package of its own. Nothing checks the compiled text, and the declaration of that package names the assumption that it replaces no built-in.

As published, about 114 functions stop at a hidden type error, most of them at one line in `isBuffer`. For this table we replaced the comments in `isBuffer`, `isPlainObject` and `cloneDeepWith` with casts, so that the next cause shows. None of the functions verifies through that change alone.

[es-toolkit.json](https://github.com/bhouston/rattlescript/blob/main/studies/projects/es-toolkit.json) lists every function with its wrong contract or its first message.

## PixiJS

Both the original and [updated fork](https://github.com/bhouston/pixijs/tree/183c3e0e1ffee9571f763274138ef460ab506761) verify 94 contracts. The rerun exposed a [RattleScript regression](https://github.com/bhouston/rattlescript/issues/1293) before release. It treated a write to a renderer's dictionary as a possible write to a numeric field of an unrelated class. After the fix, 14 methods of `Matrix` and 15 of `Rectangle` verified again. The separate diagnostic for [`containsRect`](open-source.md#an-empty-rectangle-contains-another-rectangle) remains.

### Five more PixiJS contracts checked locally

In a separate copy of the updated fork, five more functions verified with JSDoc and number types alone. That brought the local count to 99. The totals above use only contracts available on the fork. The command still reported the replacement of `containsRect` and two side-effect imports in `math-extras/util.ts`.

| Function               | What the additional contract checks                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `fourCCToInt32`        | For at least four code units, the result is an integer. If units 2 through 4 are zero, it equals the first.      |
| `floatEqual`           | Equal inputs pass. A difference below the tolerance passes, and an unequal pair at or above the tolerance fails. |
| `getTextureSampleType` | A suffix of `<u32>` gives `uint`, `<i32>` gives `sint`, and everything else gives `float`.                       |
| `isFullCircle`         | Equal angles give false. A clockwise sweep of at least a full turn gives true.                                   |
| `removeUrlParams`      | Neither `?` nor `#` remains, and a string with neither stays unchanged.                                          |

To try the last contract, add this comment above `removeUrlParams` in [`src/utils/path.ts`](https://github.com/bhouston/pixijs/blob/183c3e0e1ffee9571f763274138ef460ab506761/src/utils/path.ts#L11) and rerun `rts check -p .configs/tsconfig.build.json`.

```ts
/**
 * @ensures query: !result.includes('?')
 * @ensures hash: !result.includes('#')
 * @ensures same: implies(!url.includes('?') && !url.includes('#'), result === url)
 */
```

Negating the first postcondition of each of these five contracts produced five postcondition failures.

### Original PixiJS study

[PixiJS](https://github.com/pixijs/pixijs/tree/v8.24.0) v8.24.0 has 2,763 functions and methods in 544 files. **94 of them verify with a contract**, in one check of the whole project with its own `.configs/tsconfig.build.json`. [The fork](https://github.com/bhouston/pixijs/tree/acc8a084a122a866e7587d2238c2a27b624e4542) adds contracts and number types. No function with a contract was changed, but all 94 need corrections in other code: without them, type errors there stop the whole check.

One more function has a contract and is refused: `Rectangle.containsRect`. The optional `math-extras` module replaces that method when it is loaded, so its contract would say nothing about the code that runs.

PixiJS compiles without `strictNullChecks`. With it, four places in other code are type errors that stop these contracts, so the fork corrects them:

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

We tested each contract in two ways, and nothing wrong was verified:

| Test                                          | Rejected | Not decided | Rejected only for its type |
| --------------------------------------------- | -------: | ----------: | -------------------------: |
| A wrong contract for each function            |       89 |           5 |                          0 |
| 173 changes to the code that break a contract |      154 |          13 |                          6 |

The 6 are changes to `copyFrom` that TypeScript already refuses, so they do not test the contract.

80 of the contracts state the whole result and every field that the function changes. The other 14 state only a part:

- `glFormatToGPUFormat`, `vkFormatToGPUFormat` and `getTextureFormatFromKTXTexture`: two entries of a table.
- `copySearchParams`, `addProgramDefines`, `migrateFragmentFromV7toV8` and `stripVersion`: a part of the text or its length.
- `Circle.strokeContains`, `Rectangle.isEmpty`, `RoundedRectangle.contains` and `Bounds.isValid`: some of the cases. For example, nothing about the round corners of `RoundedRectangle`.
- `Matrix.prepend`: the offset and one of the other four numbers.
- `Rectangle.ceil`: only that it returns the same object.
- `squaredDistanceToLineSegment`: that the result is never negative and is `NaN` for a `NaN` point, but not the distance itself.

To find what stops the other functions, we checked all of them. For this run we left out the type errors that the `declare global` blocks of PixiJS reach, because each of them would stop the check of the whole project. 27 more functions pass the built-in checks without a contract of their own. The other 2,642 are in the table.

| What stops the function first                                         | Functions |
| --------------------------------------------------------------------- | --------: |
| Method that is overridden or may be replaced                          |     1,487 |
| Type error in the code, with the strict types that RattleScript needs |       608 |
| Import of a file that is not code, such as `./alpha.frag`             |       138 |
| Class that cannot be read                                             |        83 |
| Type of a parameter, field or result                                  |        69 |
| `new Function`, which may replace built-ins                           |        57 |
| Module constant or variable whose value is unknown                    |        38 |
| Operator, statement or method                                         |        36 |
| Platform object, such as `Request` or a DOM element                   |        26 |
| Parameter or object that the function changes                         |        19 |
| `async` function                                                      |        16 |
| Function used as a value, or call of a function parameter             |        12 |
| Default, rest or destructured parameter                               |        10 |
| Call of a function that is not verified                               |         8 |
| Enum                                                                  |         7 |
| Regular expression                                                    |         6 |
| Loop without an invariant                                             |         4 |
| Other                                                                 |        18 |

The first row is large because PixiJS builds on a few classes with many subclasses. If a subclass overrides one method, each method that uses it stops too.

## Hono

The [four additions](https://github.com/bhouston/hono/commit/17e1b1ebce97ee85de3e28adf07ada033fdc4200) verify. `dirname` returns an empty string for paths without separators. `endsWithWildcard` checks the final key of a nonempty array. `signalToText` handles strings, booleans, `null` and `undefined`. `colorStatus` returns the plain status when color is off, and chooses the expected color for 2xx through 5xx responses. The diagnostic for the side-effect import remains.

### Original Hono study

[Hono](https://github.com/honojs/hono/tree/v5.0.5) v5.0.5 has 567 functions and methods in 117 files. **28 of them verify with a contract**, in one check of the whole project with its own `tsconfig.build.json`. [The fork](https://github.com/bhouston/hono/tree/19841abf21abec173c6eb0bbfccc675586bec1f7) adds only contracts and number types.

The original check also reported an unsupported import in `timing.ts`, `import '../../context'`.

We tested each contract in two ways, and nothing wrong was verified:

| Test                                         | Rejected | Not decided |
| -------------------------------------------- | -------: | ----------: |
| A wrong contract for each function           |       27 |           1 |
| 62 changes to the code that break a contract |       52 |          10 |

Two more functions pass the built-in checks without a contract of their own. The other 537 are in the table.

| What stops the function first                             | Functions |
| --------------------------------------------------------- | --------: |
| Type of a parameter, field or result                      |       153 |
| Function used as a value, or call of a function parameter |        78 |
| Class that cannot be read                                 |        52 |
| Function in a `const` in a form that is not supported     |        40 |
| Operator, statement or method                             |        34 |
| Platform object, such as `Request` or a DOM element       |        32 |
| `async` function                                          |        29 |
| Module constant or variable whose value is unknown        |        29 |
| Type or variable with the name of a built-in              |        29 |
| Hidden type error (`@ts-ignore`, `@ts-expect-error`)      |        22 |
| Default, rest or destructured parameter                   |        16 |
| Regular expression                                        |         6 |
| Call of a function that is not verified                   |         5 |
| Method that is overridden or may be replaced              |         3 |
| Parameter or object that the function changes             |         2 |
| Loop without an invariant                                 |         1 |
| New object without an inline readonly result type         |         1 |
| Other                                                     |         5 |

Each function is counted once, under the first message that really stops it; messages inside the function come before those in its helpers. A function can have more than one cause, so removing a cause does not always make its functions pass.

## Recharts

The [29 additional contracts](https://github.com/bhouston/recharts/commit/7067d34ebfce78a56688d1c08e9386fa4ab27f72) bring the count on original code to 139. They cover coordinates, rectangle dimensions, tooltip interactions and fields of chart state. On the earlier fork, 0.0.18 flags two clauses in `addToTreemapNodeIndex` and `addToSunburstNodeIndex`. They test whether `activeTooltipIndexSoFar` is `undefined`, but a default argument replaces `undefined` with the empty string before the contract runs. [Removing the unreachable clauses](https://github.com/bhouston/recharts/commit/3c0db5b891281920155fd53b689d0825da5582f3) restores both proofs.

### Original Recharts study

[Recharts](https://github.com/recharts/recharts/tree/v3.11.3) v3.11.3 has 1,167 functions and methods in 241 files. **134 of them verify with a contract**, 110 with their original code and 24 after a change, in one check of the whole project with its own `tsconfig.json`. The contracts and the changes are in [a fork](https://github.com/bhouston/recharts/tree/5ab5fe44f29bf12af45b7663ee3dbf1cf85a0df9). The tests of Recharts give the same result before and after the changes, which are small:

| Change                                                                                                                             | Functions |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------: |
| Only types: the result type is written in place with readonly fields, or a parameter has a type with only the fields that are read |        10 |
| The object from a helper is copied into a new object, as in `panViewport`                                                          |         8 |
| `null` is handled before it reaches a template string, in `addToTreemapNodeIndex` and `addToSunburstNodeIndex`                     |         2 |
| Declared fields in place of parameter properties, in the class `OffsetPathContext`                                                 |         2 |
| A local variable in place of the swap `[start, end] = [end, start]`, in `clampViewport`                                            |         1 |
| A function declaration in place of a `const` with a function type, `refEquality`                                                   |         1 |

We tested each contract in two ways, and nothing wrong was verified:

| Test                                                                    | Rejected | Not decided |
| ----------------------------------------------------------------------- | -------: | ----------: |
| A wrong contract for each of the 110 functions with their original code |      108 |           2 |
| 170 changes to their code that break a contract                         |      168 |           2 |
| A wrong contract for each of the 24 changed functions                   |       23 |           1 |
| 45 changes to their code that break a contract                          |       43 |           2 |

The checker also found two contracts that looked right but were too strong: one missed that an index can be `undefined`, the other that an angle can be `NaN`.

Some contracts say less than one would like. `convertToPx` proves only that the result is `NaN` exactly when the input is, so a wrong conversion factor would not be found. `parseDeltaAngle` and the two `getDeltaAngle` functions prove the limit and the sign of the difference, but not its size. `getAnimationStartedTime` and `getBeginStartedTime` prove only when the result is `undefined`.

Five more functions pass the built-in checks without a contract of their own. The other 1,028 are in the table.

| What stops the function first                             | Functions |
| --------------------------------------------------------- | --------: |
| Type of a parameter, field or result                      |       349 |
| JSX or a React hook                                       |       241 |
| Hidden type error (`@ts-ignore`, `@ts-expect-error`)      |        80 |
| Overload added to a built-in                              |        80 |
| Operator, statement or method                             |        44 |
| Function used as a value, or call of a function parameter |        39 |
| New object without an inline readonly result type         |        31 |
| Module constant or variable whose value is unknown        |        35 |
| Call of a function that is not verified                   |        19 |
| Function in a `const` in a form that is not supported     |        23 |
| Class that cannot be read                                 |        22 |
| Default, rest or destructured parameter                   |        20 |
| Platform object                                           |        17 |
| Type from an index read that leaves out `undefined`       |        11 |
| Regular expression                                        |         3 |
| Loop without an invariant                                 |         2 |
| Other                                                     |        12 |

## A fixed sample

To avoid picking only code that works, we chose twelve functions from three npm packages before looking at their implementations. The function bodies are unchanged copies of the published source. RattleScript 0.0.18 reproduced the original 0.0.11 results with the same contracts and `--float64` setting.

| Package                 | Selected | Verified | Unsupported | No contract |
| ----------------------- | -------: | -------: | ----------: | ----------: |
| d3-ease 3.0.1           |        4 |        3 |           1 |           0 |
| simple-statistics 7.8.8 |        4 |        1 |           3 |           0 |
| lodash-es 4.17.21       |        4 |        3 |           0 |           1 |
| Total                   |       12 |        7 |           4 |           1 |

The seven that verified are `linear`, `quadIn`, `quadOut`, `sign`, `identity`, `eq` and `defaultTo`. Their contracts are modest: the easing functions are checked at the start, midpoint and end, `sign` only at -1, 0 and 1, `identity` and `eq` only for boolean inputs, and `defaultTo` only for a `NaN` value.

The most common blocker was array parameters in `float64` mode, the mode the study fixed in advance. The other, in `quadInOut`, was an assignment used as a value. The function without a contract is `isNil`. **The study found no new bugs in these packages.** We also planted one bug in each verified function, and the solver found all seven.

Twelve functions are too few to estimate how much of a package RattleScript can handle. The [full report](https://github.com/bhouston/rattlescript/blob/main/studies/libraries/README.md) has the protocol, every blocker and the commands to rerun it.

### A second pass with stronger contracts

**11 of the same 12 bodies verify** in the default numeric mode with extra annotations. The original count above stays separate because this pass changes both the mode and the specifications. `quadInOut` still uses the value of `t *= 2` inside a comparison.

To reproduce the second pass, copy [the twelve excerpts](https://github.com/bhouston/rattlescript/tree/v0.0.18/studies/libraries/samples) to a new directory. Keep their executable code intact. Make these four changes to comments and run `rts check *.js` there.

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

### What the original tests missed

We tried a stronger guarantee on the private `sign` helper from simple-statistics. Add `@ensures result !== 1 || x > 0` to its comment and check the file. RattleScript reports `x = NaN, $result = 1`. Node confirms it. Both `NaN < 0` and `NaN === 0` are false, so execution reaches the positive branch. The [upstream description](https://unpkg.com/simple-statistics@7.8.8/src/sign.js) specifies real inputs, so this is a boundary of the guarantee. We did not count it as a library bug.

Two other checks can be strengthened without restricting the input to a few examples. In separate copies, keep the return types and replace the original requirements and guarantees with these:

- **`linear`** verifies `@ensures Object.is(result, t)` for every number, including `NaN` and negative zero.
- **`defaultTo`** with `@param {number|null|undefined} value` and a numeric fallback verifies `@ensures Object.is(result, value === null || value === undefined || Number.isNaN(value) ? defaultValue : value)`.

## Checking its own helpers

CI runs RattleScript on some of its own production code: interval arithmetic, range checks, time budgets and `float32` rounding. At tag [v0.0.18](https://github.com/bhouston/rattlescript/tree/v0.0.18), it verifies 28 of 1,774 declarations in the core package and 5 of 25 in the CLI.

Those 33 proofs contain 163 separate goals. For 50 of them, a second checker confirmed a linear arithmetic certificate, so they do not rest on the solver's answer alone. A further 7 only needed one valid input, which was replayed independently. The other 106 rely on the solver.

This does not verify RattleScript. The parser, the translation to solver queries, the compiler and the rest of the certificate checker are trusted. [How verification works](https://github.com/bhouston/rattlescript/blob/main/docs/engineering-notes.md#how-rattlescript-checks-its-own-arithmetic) explains the self-check. Run it from a checkout with `pnpm check:core`.
