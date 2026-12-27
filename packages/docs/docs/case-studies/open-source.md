---
title: 'Five open-source projects: 530 of 5,500 functions'
---

# Five open-source projects: 530 of 5,500 functions

**530 of the 5,500 functions and methods in five TypeScript projects verify with a contract (10%), 396 of them with the original code.** The numbers are from RattleScript [0.0.15](https://github.com/bhouston/rattlescript/tree/v0.0.15). [Run one of the checks yourself](#run-it-yourself), or read the [inventories](inventories.md) to audit a count.

We added the contracts to forks of projects that were not written for a verifier, and checked each project as a whole. The projects were chosen by kind before we tried any of them: dates, utilities, graphics, a server and React components.

These numbers describe these projects. They do not predict how much of your code will work. [Will it work on my code?](../supported.md) helps with that. Three.js is not one of the five projects. Its results are on [a page of their own](threejs.md), and not in these numbers.

| Project                                         | Functions | Verified, original code | Verified after a change | Time of the check |
| ----------------------------------------------- | --------: | ----------------------: | ----------------------: | ----------------: |
| [date-fns](inventories.md#date-fns) v4.4.0      |       360 |                     120 |                       0 |             385 s |
| [es-toolkit](inventories.md#es-toolkit) v1.54.0 |       643 |                     138 |                      16 |              79 s |
| [PixiJS](inventories.md#pixijs) v8.24.0         |     2,763 |                       0 |                      94 |             102 s |
| [Hono](inventories.md#hono) v5.0.5              |       567 |                      28 |                       0 |              19 s |
| [Recharts](inventories.md#recharts) v3.11.3     |     1,167 |                     110 |                      24 |             206 s |
| Total                                           |     5,500 |                     396 |                     134 |                   |

- **Original code** means that only contracts and types of numbers were added, such as `float64` for `number`. The code that runs is the same.
- **After a change** means that the function was rewritten to code that RattleScript reads, that its types other than those of numbers were changed, or that other code of the project had to be corrected first. In PixiJS, no function with a contract was changed.
- **Time** is processor time for one check of the whole project, on a computer that was busy with other work.

Each project name links to its inventory: the fork, what each contract states, how the contracts were tested and what stops every other function.

## A good candidate

**date-fns: 120 of 360 functions verify, and the code that runs is the same.** [The fork](https://github.com/bhouston/date-fns/tree/bda1da52bdcd23aa36d8020660d1cf196dd60464) adds only contracts and number types, and the tests of date-fns give the same result with it.

For example, `isBefore` compares the two times exactly. `addHours` gives the date that is `amount * 3600000` milliseconds later. `getQuarter` is a whole number from 1 to 4.

Not every contract says that much. Of the 120, 52 describe the result, 16 cover only whole numbers, and 52 say only what happens in special cases such as an invalid date. The [date-fns inventory](inventories.md#date-fns) names them.

## A blocker

**PixiJS: 1,487 functions and methods stop first at a method that is overridden or may be replaced.** PixiJS builds on a few classes with many subclasses. If a subclass overrides one method, each method that uses it stops too.

94 functions verify, and no function with a contract was changed. All 94 need corrections in other code: without them, type errors there stop the whole check. The [PixiJS inventory](inventories.md#pixijs) lists the corrections and every other cause.

**The same kinds of code stop functions in several projects:** arrays of objects, objects that can be missing, `unknown` and `any`, functions that are used as values, and rest parameters. Often one place stops many functions. In date-fns this is a helper that prepares the dates, and in PixiJS a few methods that subclasses override.

## A failed proof that pointed at a real case

We expected `getDaysInMonth` to return 28 to 31, but that does not verify. In the time zone Asia/Manila, `getDaysInMonth(new Date(1844, 11, 10))` returns 1. Manila skipped 31 December 1844, so that month had 30 days there, and 30 would be right. A date in 1844 is rare. The contract in the fork says 1 to 31, or `NaN` for an invalid date, and it verifies.

## What the numbers mean

**A verified function keeps its contract for every input that the contract allows.** It does not mean that the function is right in every respect, because many contracts state only a part of the result. The [inventories](inventories.md) say which ones.

We also replaced each of the 530 contracts with a wrong one. RattleScript rejected 496 of them with a counterexample. It did not decide the other 34, and verified none. The tests of the 24 changed functions of Recharts are from 0.0.15 and the others from 0.0.14. With 0.0.15 we repeated the wrong contracts of all functions in Hono and of 20 random functions each in date-fns, es-toolkit and PixiJS, and again none verified. "Not decided" means that the solver reached a limit. This also fails the check, but it does not show that the contract is wrong.

## Run it yourself

This checks date-fns with all 120 contracts:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns
cd date-fns
git checkout bda1da52bdcd23aa36d8020660d1cf196dd60464
pnpm install --frozen-lockfile --ignore-scripts
npx -p @rattlescript/cli@0.0.15 rts check -p pkgs/core/tsconfig.json
```

The forks of the other projects work in the same way, with their own package manager and the `tsconfig.json` that is named in their [inventory](inventories.md). The [study folder](https://github.com/bhouston/rattlescript/tree/main/studies/projects) lists every date-fns and es-toolkit function with its result.
