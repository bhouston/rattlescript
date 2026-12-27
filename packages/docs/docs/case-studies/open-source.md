---
title: 'Five open-source projects: 530 of 5,500 functions'
---

# Five open-source projects: 530 of 5,500 functions

We added contracts to forks of five TypeScript projects that were not written for a verifier, and checked each project as a whole. The projects were chosen by kind before we tried any of them: dates, utilities, graphics, a server and React components.

**530 of the 5,500 functions and methods verify with a contract (10%), 396 of them with the original code.** These numbers describe these projects. They do not predict how much of your code will work. [Will it work on my code?](../supported.md) helps with that. Three.js is not one of the five projects. Its results are on [a page of their own](threejs.md), and not in these numbers.

| Project                           | Functions | Verified, original code | Verified after a change | Time of the check |
| --------------------------------- | --------: | ----------------------: | ----------------------: | ----------------: |
| [date-fns](#date-fns) v4.4.0      |       360 |                     120 |                       0 |             385 s |
| [es-toolkit](#es-toolkit) v1.54.0 |       643 |                     138 |                      16 |              79 s |
| [PixiJS](#pixijs) v8.24.0         |     2,763 |                       0 |                      94 |             102 s |
| [Hono](#hono) v5.0.5              |       567 |                      28 |                       0 |              19 s |
| [Recharts](#recharts) v3.11.3     |     1,167 |                     110 |                      24 |             206 s |
| Total                             |     5,500 |                     396 |                     134 |                   |

- **Original code** means that only contracts and types of numbers were added, such as `float64` for `number`. The code that runs is the same.
- **After a change** means that the function was rewritten to code that RattleScript reads, that its types other than those of numbers were changed, or that other code of the project had to be corrected first. In PixiJS, no function with a contract was changed.
- **Time** is processor time for one check of the whole project, on a computer that was busy with other work.

The numbers are from RattleScript [0.0.15](https://github.com/bhouston/rattlescript/tree/v0.0.15). The tables of what stops the other functions are from 0.0.14, which verifies the same functions.

## What the numbers mean

**A verified function keeps its contract for every input that the contract allows.** It does not mean that the function is right in every respect, because many contracts state only a part of the result. Each section says which ones.

We also replaced each of the 530 contracts with a wrong one. RattleScript rejected 496 of them with a counterexample. It did not decide the other 34, and verified none. The tests of the 24 changed functions of Recharts are from 0.0.15 and the others from 0.0.14. With 0.0.15 we repeated the wrong contracts of all functions in Hono and of 20 random functions each in date-fns, es-toolkit and PixiJS, and again none verified. In the tables below, "not decided" means that the solver reached a limit. This also fails the check, but it does not show that the contract is wrong.

**The same kinds of code stop functions in several projects:** arrays of objects, objects that can be missing, `unknown` and `any`, functions that are used as values, and rest parameters. Often one place stops many functions. In date-fns this is a helper that prepares the dates, and in PixiJS a few methods that subclasses override. The tables count each function under the first cause only. Most functions have more than one, so removing a cause does not make all its functions verify.

## date-fns

[date-fns](https://github.com/date-fns/date-fns/tree/v4.4.0) v4.4.0 has 360 functions and parser methods without the locales and the `fp` folder. **120 of them verify with a contract**, in one check of the whole project with its own `pkgs/core/tsconfig.json`. [The fork](https://github.com/bhouston/date-fns/tree/bda1da52bdcd23aa36d8020660d1cf196dd60464) adds only contracts and number types. The tests of date-fns give the same result with it. The contracts do not all say the same amount:

- **52 describe the result.** `isBefore` compares the two times exactly, `addHours` gives the date that is `amount * 3600000` milliseconds later, `getQuarter` is a whole number from 1 to 4, and `startOfDay` is at most 76 hours before and 52 hours after the date. The bounds in hours are wide because they hold for every time zone.
- **16 cover only whole numbers**, although date-fns also accepts fractions and `NaN`: 10 unit conversions that divide, such as `daysToWeeks`, and the setters `setDate`, `setDayOfYear`, `setHours`, `setMinutes`, `setSeconds` and `setMilliseconds`. date-fns has tests with such values, and the contracts say nothing about them.
- **52 say only what happens in special cases**: an invalid date, an amount that is `NaN`, or for some also an amount of 0. They do not say which date the function returns for other values. These are `addMinutes`, `subMinutes`, the functions that add or subtract days, weeks, months, quarters or years, the 16 functions such as `nextDay` and `previousMonday`, `setISODay`, `setYear`, `startOfDecade`, `endOfDecade`, `endOfMonth`, `startOfYear`, `endOfYear`, `lastDayOfYear`, `isMonday` to `isSunday`, `isWeekend`, `isFirstDayOfMonth`, `isLastDayOfMonth`, `isFuture`, `isPast`, `isSameMinute`, `isSameSecond`, `isThisMinute` and `isThisSecond`.

**Two functions are trusted, and nothing checks them.** `toDate` and `constructFrom` can call a function of the user, `options.in`, or the constructor of a subclass of `Date`, to make the date. Their contracts say that the new date has the time of the argument. So the proofs hold if each such function and each subclass keeps that time, as `UTCDate` and `TZDate` of date-fns do.

**A proof that did not succeed pointed at a real case.** We expected `getDaysInMonth` to return 28 to 31, but that does not verify. In the time zone Asia/Manila, `getDaysInMonth(new Date(1844, 11, 10))` returns 1. Manila skipped 31 December 1844, so that month had 30 days there, and 30 would be right. A date in 1844 is rare. The contract in the fork says 1 to 31, or `NaN` for an invalid date, and it verifies.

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

[Hono](https://github.com/honojs/hono/tree/v5.0.5) v5.0.5 has 567 functions and methods in 117 files. **28 of them verify with a contract**, in one check of the whole project with its own `tsconfig.build.json`. [The fork](https://github.com/bhouston/hono/tree/19841abf21abec173c6eb0bbfccc675586bec1f7) adds only contracts and number types.

The check still ends with one error, which is not about a contract: `timing.ts` has an import without a name, `import '../../context'`, and RattleScript does not support that.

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

## Run it yourself

This checks date-fns with all 120 contracts:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns
cd date-fns
git checkout bda1da52bdcd23aa36d8020660d1cf196dd60464
pnpm install --frozen-lockfile --ignore-scripts
npx -p @rattlescript/cli@0.0.15 rts check -p pkgs/core/tsconfig.json
```

The forks of the other projects work in the same way, with their own package manager and the `tsconfig.json` that is named in the section.
