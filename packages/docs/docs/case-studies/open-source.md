---
title: 'Five open-source projects, one function at a time'
---

# Five open-source projects, one function at a time

RattleScript is meant to be added to an existing TypeScript project one function at a time. To see how well that works, we added contracts to 50 small functions in five projects that were not written for a verifier.

**None of the 50 contracts verified in its original file.** For 43 functions, something in the function or in a helper that it calls cannot be checked. One is inconclusive. In the other 6, only errors elsewhere in the file or its imports stop the check, and 4 of these verify when they are copied to a file of their own.

The numbers are from RattleScript at commit [322ed74](https://github.com/bhouston/rattlescript/tree/322ed74). They describe these projects and these functions. They do not predict how much of your code will work, and we have no reason to think that all existing code can be checked.

If you want to try RattleScript today, write the calculation in a small file with no other code and few imports. [Will it work on my code?](../supported.md) explains how.

## Method

The projects were chosen by kind before trying any of them, and none was replaced.

| Project                                                       | Kind             | Release | Candidate functions |
| ------------------------------------------------------------- | ---------------- | ------- | ------------------: |
| [date-fns](https://github.com/date-fns/date-fns/tree/v4.4.0)  | Dates            | v4.4.0  |                 103 |
| [PixiJS](https://github.com/pixijs/pixijs/tree/v8.24.0)       | Graphics         | v8.24.0 |                  44 |
| [Hono](https://github.com/honojs/hono/tree/v5.0.5)            | Server           | v5.0.5  |                  51 |
| [es-toolkit](https://github.com/toss/es-toolkit/tree/v1.54.0) | Utilities        | v1.54.0 |                 233 |
| [Recharts](https://github.com/recharts/recharts/tree/v3.11.3) | React components | v3.11.3 |                 141 |

A candidate is an exported top-level function of at most 15 lines that returns a number, boolean, string or bigint. From each project we took ten candidates at even intervals in path order. If no true and useful contract could be written for one, we took the next. Whether RattleScript supports the function played no part.

We wrote each contract once, before the first check, and changed only comments. For example, this is the contract for `getQuarter` in date-fns:

```ts
/** @ensures Number.isNaN(result) || (1 <= result && result <= 4) */
```

Each check ran `rts check --all`, which checks every function of the file, with the project's own `tsconfig.json` and one contract in the project. The [study folder](https://github.com/bhouston/rattlescript/tree/main/studies/projects) has the exact selection rule, the commits, all contracts and the scripts.

## Before adding contracts

`rts check` found and read every `tsconfig.json`, and nothing crashed. Without contracts there is nothing to check, so it reports that and exits with code 2 in less than a second. In date-fns and Hono, the root `tsconfig.json` only lists other projects. `rts` names them, and `--project` selects one.

With one contract, a check took between 1 and 19 seconds, and half of them took about 2 seconds or less. Recharts was the slowest, with at least 11 seconds. The machine was busy with other work, so expect shorter times.

## Results

| Project    | Contracts | Verified in place | Verified in a file of its own | Files where even a simple function is stopped |
| ---------- | --------: | ----------------: | ----------------------------: | --------------------------------------------: |
| date-fns   |        10 |                 0 |                             0 |                                       9 of 10 |
| PixiJS     |        10 |                 0 |                             3 |                                        6 of 9 |
| Hono       |        10 |                 0 |                             0 |                                       9 of 10 |
| es-toolkit |        10 |                 0 |                             0 |                                       3 of 10 |
| Recharts   |        10 |                 0 |                             1 |                                      10 of 10 |
| Total      |        50 |                 0 |                             4 |                                      37 of 49 |

In place, 49 checks ended with an error for unsupported code, and 1 was inconclusive. No contract was refuted, and the study found no bugs in the projects.

For the last column, we added a function to each file that always verifies on its own. In 37 of 49 files it did not, so no function in those files can be checked, whatever its code.

We also replaced each contract with a wrong one. No wrong contract verified. This is weak evidence, because only 5 functions reached the solver. It refuted 4, and Node.js gave the same result for each counterexample. The fifth was inconclusive.

### All candidates

To see how much code the checker can read, we also ran all 572 candidates with `@ensures true`. This asks only for the [built-in checks](../verification.md). **19 of 572 passed in place** (3.3%), and 37 passed in a file of their own (6.5%). A simple function is stopped in 261 of the 471 files. Without es-toolkit, which has one function in most files, it is 213 of 239.

## What stops a file

These errors are outside the function with the contract. One of them is enough to stop every function in the file. A file often has several, so the counts overlap. They cover the 261 files in which a simple function is stopped, and the 37 in the sample. When there are TypeScript errors, RattleScript reports only those, so the other counts are lower than they would be.

| Cause                                                                                                                     | Sample | All files | Projects | Issue                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | -----: | --------: | -------: | ----------------------------------------------------------- |
| A module constant or variable that is an object, a regular expression or a call                                           |     23 |       186 |        5 | [#381](https://github.com/bhouston/rattlescript/issues/381) |
| TypeScript errors that RattleScript causes for a `{@link Type.member}` in a comment                                       |     10 |        57 |        1 |                                                             |
| Errors in files that are reached only through `import type`                                                               |     13 |        39 |        4 | [#383](https://github.com/bhouston/rattlescript/issues/383) |
| TypeScript errors because the project does not use `strict`, which RattleScript [always turns on](../tsconfig.md#options) |      4 |        14 |        1 | By design                                                   |
| Types that need a newer TypeScript than the one in RattleScript, such as WebGPU and `Temporal`                            |      3 |        14 |        2 |                                                             |
| An enum                                                                                                                   |      2 |         6 |        2 | [#382](https://github.com/bhouston/rattlescript/issues/382) |

One more file is stopped by a class that implements an interface of a library. [#281](https://github.com/bhouston/rattlescript/issues/281) covers the general problem.

A type alias, an interface, a class or an unsupported function does not stop the other functions, but it can make the command fail.

Imports make this worse, because every file that a checked file reaches is checked too. In PixiJS, a function that compares a string with two literals imports one type. It gets 1,306 errors from 193 files.

## What stops a function

This is the main cause in each of the 50 functions, leaving the rest of the file aside.

| Cause                                                                                                                                    | Functions | Projects | Issue                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------: | -------: | ------------------------------------------------------------------------------------------------------------------------ |
| `unknown` or `any` parameter, also in a helper                                                                                           |        10 |        3 | [#390](https://github.com/bhouston/rattlescript/issues/390)                                                              |
| Class instance, DOM object, or an object or array with unsupported fields as a parameter                                                 |         9 |        3 | [#270](https://github.com/bhouston/rattlescript/issues/270) for arrays of objects                                        |
| `Date \| number \| string` parameter                                                                                                     |         7 |        1 | [#393](https://github.com/bhouston/rattlescript/issues/393)                                                              |
| String methods: `split` with `pop` or a regular expression, `replaceAll` with arguments that are not literals                            |         4 |        3 | [#391](https://github.com/bhouston/rattlescript/issues/391), [#530](https://github.com/bhouston/rattlescript/issues/530) |
| Function used as a value                                                                                                                 |         3 |        2 | [#491](https://github.com/bhouston/rattlescript/issues/491)                                                              |
| Lookup object or `Set` in a module constant                                                                                              |         2 |        1 | [#544](https://github.com/bhouston/rattlescript/issues/544)                                                              |
| `bigint` shift, `Number(bigint)`                                                                                                         |         2 |        2 | [#543](https://github.com/bhouston/rattlescript/issues/543)                                                              |
| Generic function with a type predicate or an array that may be `null`                                                                    |         2 |        1 | [#392](https://github.com/bhouston/rattlescript/issues/392), [#525](https://github.com/bhouston/rattlescript/issues/525) |
| One function each: `toString` on a number, string used as a condition, loop without an invariant, `navigator`, inconclusive `replaceAll` |         5 |        3 |                                                                                                                          |
| Nothing                                                                                                                                  |         6 |        3 |                                                                                                                          |

Two of the 6 functions without a cause are unit conversions in date-fns. They import a number from a file with many constants, and three other constants in that file stop them. This is why they do not verify in a file of their own either.

Over all 572 candidates, the most frequent causes are `unknown` and `any` parameters (111 functions in all five projects), dates (68, all in date-fns) and helpers with unsupported code (43, nearly all in es-toolkit).

## Every function

The third column is what stops the function itself. The last says whether the rest of the file or its imports would stop any function.

| Project    | Function                         | Unsupported in the function          | File stopped |
| ---------- | -------------------------------- | ------------------------------------ | ------------ |
| date-fns   | `addLeadingZeros`                | `toString` on a number               | no           |
| date-fns   | `differenceInMinutes`            | `Date \| number \| string` parameter | yes          |
| date-fns   | `getDaysInMonth`                 | `Date \| number \| string` parameter | yes          |
| date-fns   | `getQuarter`                     | `Date \| number \| string` parameter | yes          |
| date-fns   | `isBefore`                       | `Date \| number \| string` parameter | yes          |
| date-fns   | `isSameDay`                      | `Date \| number \| string` parameter | yes          |
| date-fns   | `isSameWeek`                     | `Date \| number \| string` parameter | yes          |
| date-fns   | `isWithinInterval`               | `Date \| number \| string` parameter | yes          |
| date-fns   | `millisecondsToHours`            | none                                 | yes          |
| date-fns   | `quartersToYears`                | none                                 | yes          |
| PixiJS     | `getUrlExtension`                | `split` with `pop`                   | yes          |
| PixiJS     | `copySearchParams`               | string used as a condition           | no           |
| PixiJS     | `glFormatToGPUFormat`            | lookup in an object                  | yes          |
| PixiJS     | `floatEqual`                     | none                                 | yes          |
| PixiJS     | `migrateFragmentFromV7toV8`      | none, inconclusive                   | no           |
| PixiJS     | `isRenderingToScreen`            | class instance                       | yes          |
| PixiJS     | `isIntegerFormat`                | none                                 | yes          |
| PixiJS     | `parseSVGFloatAttribute`         | DOM element                          | no           |
| PixiJS     | `isNewline`                      | `typeof`, module-level `Set`         | yes          |
| PixiJS     | `collapseSpaces`                 | none                                 | yes          |
| Hono       | `mergePath`                      | loop without an invariant            | yes          |
| Hono       | `checkUserAgentEquals`           | global `navigator`                   | yes          |
| Hono       | `dirname`                        | `split` with a regular expression    | yes          |
| Hono       | `isUntrustedObject`              | `unknown` parameter                  | yes          |
| Hono       | `isStylesheetLinkWithPrecedence` | `Record<string, any>` parameter      | yes          |
| Hono       | `detectFromCookie`               | class instance                       | yes          |
| Hono       | `bufferToString`                 | `ArrayBuffer`, `instanceof`          | no           |
| Hono       | `isMiddleware`                   | `Function` parameter                 | yes          |
| Hono       | `isIPv4MappedIPv6`               | `bigint` shift                       | yes          |
| Hono       | `tryDecodeURI`                   | function passed as a value           | yes          |
| es-toolkit | `bigIntRangeLength`              | `Number(bigint)`                     | no           |
| es-toolkit | `isIterateeCall`                 | `unknown` parameter                  | yes          |
| es-toolkit | `mean`                           | `any` elements                       | yes          |
| es-toolkit | `isNaN`                          | `any` parameter                      | no           |
| es-toolkit | `padEnd`                         | helper has an `any` parameter        | yes          |
| es-toolkit | `toInteger`                      | `any` parameter                      | no           |
| es-toolkit | `isBlob`                         | `unknown` parameter                  | no           |
| es-toolkit | `isSet`                          | `unknown` parameter                  | no           |
| es-toolkit | `bgYellowBright`                 | helper uses `replaceAll`             | no           |
| es-toolkit | `yellow`                         | helper uses `replaceAll`             | no           |
| Recharts   | `extractCssEasing`               | function in a union                  | yes          |
| Recharts   | `selectChartLayout`              | object with a `ReturnType` field     | yes          |
| Recharts   | `hasEntryFillObjects`            | `unknown` elements                   | yes          |
| Recharts   | `combineMaxStrokeWidthOfStack`   | array of objects                     | yes          |
| Recharts   | `selectBarGap`                   | object with a `ReturnType` field     | yes          |
| Recharts   | `selectDefaultTooltipEventType`  | object with a `ReturnType` field     | yes          |
| Recharts   | `isCategoricalAxis`              | none                                 | yes          |
| Recharts   | `isNotNil`                       | generic type predicate               | yes          |
| Recharts   | `isWellFormedNumberDomain`       | `unknown` parameter                  | yes          |
| Recharts   | `isNonEmptyArray`                | generic array that may be `null`     | yes          |

## Messages that did not help

Some messages did not say what was wrong:

- `Unsupported top-level statement. Expected a named synchronous function, named import or const` is the message for an enum, an overload signature and an alias of a function type.
- `Date is unsupported` appears for `Date | number`, but a `Date` parameter alone is supported.
- `Expected bigint, number, boolean or string` does not name the type it found when that is `unknown` or `any`.
- `Expected a readonly array parameter` appears for a lookup in an object, such as `table[key]`, and for `navigator`.
- `Only direct calls to verified functions are supported` appears for `Number(value)` with a `bigint`, and when a built-in function is passed as a value.
- `only refers to a type, but is being used as a value here` can be about a `{@link Type.member}` in a comment.

## Limits of this study

- The sample is small, and it depends on a judgement about which contracts are useful.
- Contracts were not improved after the first check. With other contracts, more effort or small code changes, some functions would verify.
- The causes in each function were found by checking it alone and reading it. A function can have more than one.
