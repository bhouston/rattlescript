---
title: 'Five open-source projects: 583 of 5,500 functions'
---

# Five open-source projects: 583 of 5,500 functions

We checked five TypeScript projects with RattleScript [0.0.18](https://github.com/bhouston/rattlescript/tree/v0.0.18). Each fork uses the project's own TypeScript configuration. We kept the original set of 5,500 functions and methods so that we could compare the results with [0.0.15](https://github.com/bhouston/rattlescript/tree/v0.0.15).

**583 functions verified with a contract (10.6%), up from 530.** The forks now have 53 more contracts on functions in the study. Of those, 40 needed only comments or number types. The 13 in date-fns depend on a rewrite. We found a [containment bug in PixiJS](#an-empty-rectangle-contains-another-rectangle) and reproduced the [date-fns calendar bug](#getdaysinmonth-returns-1-for-a-month-of-30-days) in nine more functions.

| Project                           | Functions | Earlier proofs | Original code | After a change | Total verified |
| --------------------------------- | --------: | -------------: | ------------: | -------------: | -------------: |
| [date-fns](#date-fns) v4.4.0      |       360 |            120 |           120 |             13 |            133 |
| [es-toolkit](#es-toolkit) v1.54.0 |       643 |            154 |           145 |             16 |            161 |
| [PixiJS](#pixijs) v8.24.0         |     2,763 |             94 |             0 |             94 |             94 |
| [Hono](#hono) v5.0.5              |       567 |             28 |            32 |              0 |             32 |
| [Recharts](#recharts) v3.11.3     |     1,167 |            134 |           139 |             24 |            163 |
| Total                             |     5,500 |            530 |           436 |            147 |            583 |

- **Earlier proofs** shows how many functions verified in 0.0.15. The last three columns use 0.0.18 on the newer forks linked below. On the [original revisions](inventories.md#how-to-read-the-project-tables), 0.0.18 verified 528 functions. It flagged two unreachable clauses in Recharts. The updated fork removes them.
- **Original code** means that only contracts and types of numbers were added, such as `float64` for `number`. The code that runs is the same.
- **After a change** covers rewrites, type changes beyond number annotations and functions whose proof depends on a change elsewhere in the project. In PixiJS, no function with a contract was changed.

The projects were chosen by kind before we tried any of them. They cover dates, utilities, graphics, a server and React components. These percentages do not predict how much of your own code will verify. See [Will it work on my code?](../supported.md).

## How they were integrated

Every project got the same steps, on a branch `rattlescript-contracts` of a fork:

1. **Add the number types.** The package `@rattlescript/core` gives types such as `float64` and `int`, which replace `number` where a contract needs them.
2. **Write a contract** in the JSDoc comment above a function, one function at a time.
3. **Run `rts check -p`** with the `tsconfig.json` that the project already has. Without a list of files, it checks the functions with contracts and what their proofs use.
4. **Change code only where nothing else works,** keep the behavior, and count those functions apart.

To repeat the check of date-fns, use the same revision of the fork.

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns
cd date-fns
git checkout 134e2ec3d697f8f2d3511282ee0da8962986b7ce
pnpm install --frozen-lockfile --ignore-scripts
npx -p @rattlescript/cli@0.0.18 rts check -p pkgs/core/tsconfig.json
```

The forks of the other projects work in the same way, with their own package manager and the `tsconfig.json` that is named below.

A proof covers only the properties in the contract. For example, a postcondition about invalid dates can verify even if a valid date gives the wrong month. We count each function once, regardless of the number of clauses. We exclude trusted functions, helpers added for the proof and functions that passed only built-in checks.

We also tried a [deliberately wrong postcondition](inventories.md#how-to-read-the-project-tables) for each of the 53 new contracts. None verified. RattleScript reported 49 failures and reached its resource limit on four.

## date-fns

- **Integrated** with `pkgs/core/tsconfig.json`. The fork adds number types and contracts and replaces a call that returned a pair of dates with two calls to a helper that returns one date.
- **Verified** 133 of 360 functions and parser methods. The 13 additional functions include `isSameDay` and `differenceInCalendarYears`. The checker also verifies the new helper, `normalizeDate`, outside the original 360. It trusts `toDate` and `constructFrom`.
- **Found** one problem with a skipped day that affects ten functions.

`isBefore` compares the two times exactly. `getQuarter` returns a whole number from 1 to 4. Many other proofs cover only a special case, such as what happens when one of the two dates is invalid. See the [date-fns inventory](inventories.md#date-fns).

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

**The result.** We temporarily raised the lower bound in the fork from 1 to 28 and checked the file again.

```console
$ rts check pkgs/core/src/getDaysInMonth/index.ts
pkgs/core/src/getDaysInMonth/index.ts:30:20  Inconclusive solver result for unproved postcondition. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help [range]
  30 |  * @ensures range: Number.isNaN(result) || (Number.isInteger(result) && result >= 28 && result <= 31)
     |                    ^
0 verified, 2 trusted, 1 diagnostics
```

This is not a counterexample. RattleScript could not prove that the result is at least 28, and it names no input. The same contract with `result >= 1` verifies. The input below is one that we found, where the result is 1.

**The correct behavior.** In the time zone Asia/Manila, 30 December 1844 was followed by 1 January 1845. That December had 30 days there, so 30 is right:

```js
// with TZ=Asia/Manila
getDaysInMonth(new Date(1844, 11, 10)); // 1
```

The function asks for day 0 of the next month, which is 31 December. That day does not exist in Manila, so the date moves on to 1 January, and `getDate()` returns 1. A date in 1844 is rare, but the function is wrong for it.

**On the fork.** The contract on the branch `rattlescript-contracts` says what the original code does: 1 to 31, or `NaN` for an invalid date. It verifies. The fix is [pull request 1](https://github.com/bhouston/date-fns/pull/1) of the fork: when the last day lands on the first of the next month, it tries the day before. It returns 30 for Manila.

### Adding one month to November 10 gives January 1

We tried the skipped day in other functions on [unmodified date-fns v4.4.0](https://github.com/date-fns/date-fns/tree/cd53d2538cfa318404eff7ade6449b49bf34562e). Run this example with `TZ=Asia/Manila`. Both calls should give December 10, 1844, a date that exists there.

```js
import { addMonths, subMonths } from 'date-fns';

addMonths(new Date(1844, 10, 10), 1); // January 1, 1845
subMonths(new Date(1845, 0, 10), 1); // January 1, 1845
```

`addMonths` looks up the last day of the target month to decide whether the requested day will fit. For example, adding one month to January 31 should give the last day of February. In Manila it reads 1 as the last day of December, so it moves even the 10th to January 1. `subMonths` calls `addMonths` with a negative amount. The existing contract for `addMonths` covers an invalid date, a `NaN` amount and an amount of zero. Neither example falls under those clauses.

For December 30, `isLastDayOfMonth` returns `false`. The functions `endOfMonth`, `endOfQuarter`, `endOfYear`, `lastDayOfMonth`, `lastDayOfQuarter` and `lastDayOfYear` all land on January 1. We found these nine additional cases by running the code.

The contracts and the rewrite are at [bhouston/date-fns](https://github.com/bhouston/date-fns/tree/134e2ec3d697f8f2d3511282ee0da8962986b7ce).

## es-toolkit

- **Integrated** with the project's `tsconfig.json`. The fork adds contracts and number types and rewrites 16 functions.
- **Verified** 161 of 643 functions, 145 with their original code and 16 after a rewrite.
- **Found** no bug.

Seven more functions verify on the original code. The contracts for `every` and `some` on a `Map` or `Set` say that the result agrees with the corresponding array method on the entries. The callback must be pure. The three search contracts are weaker. For example, `findKey` must return `undefined` if there is no match, and any key it returns other than `undefined` must match. This allows it to miss a match or return a later one. See the [es-toolkit inventory](inventories.md#es-toolkit).

The contracts and the rewrites are at [bhouston/es-toolkit](https://github.com/bhouston/es-toolkit/tree/553021a2505a506a15c1bae687940d086bc847f3).

## PixiJS

- **Integrated** with `.configs/tsconfig.build.json`. The fork adds contracts and number types and corrects types in four places.
- **Verified** 94 of 2,763 functions and methods. No function with a contract was changed.
- **Found** one case where an empty rectangle reports that it contains another rectangle.

PixiJS compiles without `strictNullChecks`. The fork corrects four places that failed under stricter null checks in the original study.

- `Bounds._rectangle`, `Transform.observer` and `UboBatch.data` can be empty, but their types did not say so. `UboBatch` also got two guards, which throw where the code throws today.
- `Pool.clear` looks only whether the first object has a `destroy` method and then calls it on every object. If a class gives `destroy` only to some of its objects, this throws and the pool is not cleared. The fork calls `destroy?.()`.

The fork also moves the compilation of generated code into a separate package. The check still rejects `Rectangle.containsRect`, which the optional `math-extras` module replaces. In a [separate local experiment](inventories.md#five-more-pixijs-contracts-checked-locally), five more functions verified. We leave them out of the totals because their contracts are absent from the fork.

### An empty rectangle contains another rectangle

The [documentation for `containsRect`](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/maths/shapes/Rectangle.ts#L786) says that a rectangle with zero area cannot contain anything. The fork states this as a contract on the method.

```ts
/** @ensures empty: implies(this.width <= 0 || this.height <= 0, !result) */
```

RattleScript reports `Rectangle.containsRect may be replaced by code in init.ts`. Following that diagnostic, we ran this example on unmodified `pixi.js@8.24.0` in Node.js.

```js
import { Rectangle } from 'pixi.js';

const outer = new Rectangle(1, 0, 0, 10);
const inner = new Rectangle(1, 1, Number.EPSILON / 2, 2);
outer.isEmpty(); // true
outer.containsRect(inner); // false

await import('pixi.js/math-extras');
outer.containsRect(inner); // true
```

The [replacement method](https://github.com/pixijs/pixijs/blob/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b/src/math-extras/rectangleExtras.ts#L5-L12) compares edges without first checking whether the outer rectangle is empty. The inner rectangle has a positive width, but `1 + Number.EPSILON / 2` rounds to 1. Both right edges therefore compare equal. The original method checks the outer dimensions first and correctly returns `false`.

The contracts and the corrections are at [bhouston/pixijs](https://github.com/bhouston/pixijs/tree/183c3e0e1ffee9571f763274138ef460ab506761).

## Hono

- **Integrated** with `tsconfig.build.json`. The fork adds only contracts and number types.
- **Verified** 32 of 567 functions and methods.
- **Found** no bug.

Four more functions verify, including `signalToText` with an `unknown` parameter. It returns an empty string for `null`, `undefined` and booleans, and leaves strings unchanged. The other three are `dirname`, `colorStatus` and `endsWithWildcard`.

The CLI reports 33 verified functions. We exclude `getMediaType`, a helper without a contract. The command still exits with an error because `timing.ts` has a side-effect import, `import '../../context'`. See the [Hono inventory](inventories.md#hono).

The contracts are at [bhouston/hono](https://github.com/bhouston/hono/tree/17e1b1ebce97ee85de3e28adf07ada033fdc4200).

## Recharts

- **Integrated** with the project's `tsconfig.json`. The fork adds contracts and number types and changes 24 functions.
- **Verified** 163 of 1,167 functions and methods, 139 with their original code and 24 after a change.
- **Found** no bug in Recharts.

The 29 additional proofs cover chart helpers and selectors. For example, `selectMargin` returns all four margins from the layout in the chart state. `getActiveCartesianCoordinate` returns the origin if no tick has the active index, and preserves the pointer's vertical coordinate for a matching tick in a horizontal chart.

The checker found two of our own contracts that looked right but were too strong: one missed that an index can be `undefined`, the other that an angle can be `NaN`. Both are mistakes in the contract, not in Recharts. Ten of the 24 changes are only types, and the [Recharts inventory](inventories.md#recharts) lists the others.

The contracts and the changes are at [bhouston/recharts](https://github.com/bhouston/recharts/tree/7067d34ebfce78a56688d1c08e9386fa4ab27f72).

## What stops the other functions

The [inventories](inventories.md) record the first obstacle for each remaining function in the original study. Some of those obstacles have since been removed. A function may still have other problems, so the tables alone cannot tell us how many more contracts will verify.
