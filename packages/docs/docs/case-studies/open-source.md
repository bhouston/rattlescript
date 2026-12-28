---
title: 'Five open-source projects: 530 of 5,500 functions'
---

# Five open-source projects: 530 of 5,500 functions

We added contracts to forks of five TypeScript projects that were not written for a verifier, and checked each project as a whole with its own `tsconfig.json`.

- **Verified:** 530 of the 5,500 functions and methods (10%), 396 of them with the original code.
- **Found:** one bug, in `getDaysInMonth` of date-fns: a contract that did not verify led to it. In the other four projects the work found no bug.

The projects were chosen by kind before we tried any of them: dates, utilities, graphics, a server and React components. The numbers are from RattleScript [0.0.15](https://github.com/bhouston/rattlescript/tree/v0.0.15).

| Project                           | Functions | Verified, original code | Verified after a change | Bugs found | Time of the check |
| --------------------------------- | --------: | ----------------------: | ----------------------: | ---------: | ----------------: |
| [date-fns](#date-fns) v4.4.0      |       360 |                     120 |                       0 |          1 |             385 s |
| [es-toolkit](#es-toolkit) v1.54.0 |       643 |                     138 |                      16 |          0 |              79 s |
| [PixiJS](#pixijs) v8.24.0         |     2,763 |                       0 |                      94 |          0 |             102 s |
| [Hono](#hono) v5.0.5              |       567 |                      28 |                       0 |          0 |              19 s |
| [Recharts](#recharts) v3.11.3     |     1,167 |                     110 |                      24 |          0 |             206 s |
| Total                             |     5,500 |                     396 |                     134 |          1 |                   |

- **Original code** means that only contracts and types of numbers were added, such as `float64` for `number`. The code that runs is the same.
- **After a change** means that the function was rewritten to code that RattleScript reads, that its types other than those of numbers were changed, or that other code of the project had to be corrected first. In PixiJS, no function with a contract was changed.
- **Time** is processor time for one check of the whole project, on a computer that was busy with other work.

These numbers describe these projects. They do not predict how much of your code will work. [Will it work on my code?](../supported.md) helps with that. Three.js and lodash are not among the five. Their results are on pages of their own.

## How they were integrated

Every project got the same steps, on a branch `rattlescript-contracts` of a fork:

1. **Add the number types.** The package `@rattlescript/core` gives types such as `float64` and `int`, which replace `number` where a contract needs them.
2. **Write a contract** in the JSDoc comment above a function, one function at a time.
3. **Run `rts check -p`** with the `tsconfig.json` that the project already has. Without a list of files, it checks the functions with contracts and what their proofs use.
4. **Change code only where nothing else works,** keep the behavior, and count those functions apart.

For example, date-fns with all 120 contracts:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns
cd date-fns
git checkout bda1da52bdcd23aa36d8020660d1cf196dd60464
pnpm install --frozen-lockfile --ignore-scripts
npx -p @rattlescript/cli@0.0.15 rts check -p pkgs/core/tsconfig.json
```

The forks of the other projects work in the same way, with their own package manager and the `tsconfig.json` that is named below.

**A verified function keeps its contract for every input that the contract allows.** It does not mean that the function is right in every respect, because many contracts state only a part of the result. We also replaced each of the 530 contracts with a wrong one. RattleScript rejected 496 of them with a counterexample. It did not decide the other 34, and verified none. "Not decided" means that the solver reached a limit. This also fails the check, but it does not show that the contract is wrong. The tests of the 24 changed functions of Recharts are from 0.0.15 and the others from 0.0.14. With 0.0.15 we repeated the wrong contracts of all functions in Hono and of 20 random functions each in date-fns, es-toolkit and PixiJS, and again none verified.

The [inventories](inventories.md) have, for each project, what each contract states, how it was tested and what stops every other function.

## date-fns

- **Integrated:** contracts and number types only, checked with `pkgs/core/tsconfig.json`. The code that runs is the same, and the tests of date-fns give the same result.
- **Verified:** 120 of 360 functions and parser methods.
- **Found:** one bug, in `getDaysInMonth`.

`isBefore` compares the two times exactly. `addHours` gives the date that is `amount * 3600000` milliseconds later. `getQuarter` is a whole number from 1 to 4. Not every contract says that much: of the 120, 52 describe the result, 16 cover only whole numbers, and 52 say only what happens in special cases such as an invalid date. Two helpers, `toDate` and `constructFrom`, are trusted. The [date-fns inventory](inventories.md#date-fns) names them all.

### getDaysInMonth returns 1 for a month of 30 days

**The contract.** A month has 28 to 31 days, so that is the contract we expected to hold. `invalid` covers a date that is not valid:

```ts
/**
 * @ensures invalid: implies(date instanceof Date && Number.isNaN(+date), Number.isNaN(result))
 * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 28 && result <= 31)
 */
export function getDaysInMonth(date: DateArg<Date> & {}, options?: GetDaysInMonthOptions | undefined): float64 {
  const _date = toDate(date, options?.in);
  const year = _date.getFullYear();
  const monthIndex = _date.getMonth();
  const lastDayOfMonth = constructFrom(_date, 0);
  lastDayOfMonth.setFullYear(year, monthIndex + 1, 0);
  lastDayOfMonth.setHours(0, 0, 0, 0);
  return lastDayOfMonth.getDate();
}
```

**The error.**

```console
$ rts check -p pkgs/core/tsconfig.json
pkgs/core/src/getDaysInMonth/index.ts:30:20  Inconclusive solver result for Postcondition failed. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help [range]
  30 |  * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 28 && result <= 31)
     |                    ^
119 verified, 2 trusted, 1 diagnostics
```

This is not a counterexample. RattleScript could not prove that the result is at least 28, and it names no input. The same contract with `result >= 1` verifies. The input below is one that we found, where the result is 1.

**The correct behavior.** In the time zone Asia/Manila, 30 December 1844 was followed by 1 January 1845. That December had 30 days there, so 30 is right:

```js
// with TZ=Asia/Manila
getDaysInMonth(new Date(1844, 11, 10)); // 1
```

The function asks for day 0 of the next month, which is 31 December. That day does not exist in Manila, so the date moves on to 1 January, and `getDate()` returns 1. A date in 1844 is rare, but the function is wrong for it.

**On the fork.** The contract on the branch `rattlescript-contracts` says what the original code does: 1 to 31, or `NaN` for an invalid date. It verifies. The fix is [pull request 1](https://github.com/bhouston/date-fns/pull/1) of the fork: when the last day lands on the first of the next month, it tries the day before. It returns 30 for Manila.

The contracts are at [bhouston/date-fns](https://github.com/bhouston/date-fns/tree/bda1da52bdcd23aa36d8020660d1cf196dd60464).

## es-toolkit

- **Integrated:** contracts and number types, checked with the project's `tsconfig.json`, and rewrites of 16 functions. The tests of es-toolkit give the same result.
- **Verified:** 154 of 643 functions, 138 with their original code and 16 after a rewrite.
- **Found:** no bug.

Many contracts state only part of the result. The contracts of `range` and `rangeRight` for numbers say only that `step` is a whole number other than 0. The most common first cause that stops one of the other 487 functions is a type: `unknown`, `any`, a union, or a type parameter next to another type. The [es-toolkit inventory](inventories.md#es-toolkit) has the table.

The contracts and the rewrites are at [bhouston/es-toolkit](https://github.com/bhouston/es-toolkit/tree/f837a36415e2675be88f24ffc9304297bc110e66).

## PixiJS

- **Integrated:** contracts and number types, checked with `.configs/tsconfig.build.json`, and corrections of types in four places of other code.
- **Verified:** 94 of 2,763 functions and methods. No function with a contract was changed.
- **Found:** no bug.

PixiJS compiles without `strictNullChecks`, and RattleScript needs it. With it, four places in other code are type errors that stop the whole check, so the fork corrects them. We count them as corrections of types, not as bugs:

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

**1,487 functions and methods stop first at a method that is overridden or may be replaced.** PixiJS builds on a few classes with many subclasses. If a subclass overrides one method, each method that uses it stops too. The [PixiJS inventory](inventories.md#pixijs) lists every cause.

The contracts and the corrections are at [bhouston/pixijs](https://github.com/bhouston/pixijs/tree/acc8a084a122a866e7587d2238c2a27b624e4542).

## Hono

- **Integrated:** contracts and number types only, checked with `tsconfig.build.json`.
- **Verified:** 28 of 567 functions and methods.
- **Found:** no bug.

The check still ends with one error, which is not about a contract: `timing.ts` has an import without a name, `import '../../context'`, and RattleScript does not support that. The two most common causes that stop the other functions are the type of a parameter, field or result, and a function that is used as a value. The [Hono inventory](inventories.md#hono) has the table.

The contracts are at [bhouston/hono](https://github.com/bhouston/hono/tree/19841abf21abec173c6eb0bbfccc675586bec1f7).

## Recharts

- **Integrated:** contracts and number types, checked with the project's `tsconfig.json`, and small changes to 24 functions. The tests of Recharts give the same result before and after.
- **Verified:** 134 of 1,167 functions and methods, 110 with their original code and 24 after a change.
- **Found:** no bug in Recharts.

The checker found two of our own contracts that looked right but were too strong: one missed that an index can be `undefined`, the other that an angle can be `NaN`. Both are mistakes in the contract, not in Recharts. Ten of the 24 changes are only types, and the [Recharts inventory](inventories.md#recharts) lists the others.

The contracts and the changes are at [bhouston/recharts](https://github.com/bhouston/recharts/tree/5ab5fe44f29bf12af45b7663ee3dbf1cf85a0df9).

## What stops the other functions

**The same kinds of code stop functions in several projects:** arrays of objects, objects that can be missing, `unknown` and `any`, functions that are used as values, and rest parameters. Often one place stops many functions. In date-fns this is a helper that prepares the dates, and in PixiJS a few methods that subclasses override.

The [study folder](https://github.com/bhouston/rattlescript/tree/main/studies/projects) lists every date-fns and es-toolkit function with its result.
