# Contracts one function at a time in five projects

This study adds one contract at a time to code that was not written for a verifier, and runs `vsc check` with the project's own `tsconfig.json`. [date-fns.json](date-fns.json) and [es-toolkit.json](es-toolkit.json) cover whole projects. The [results for all five projects](../../packages/docs/docs/case-studies/index.md) are in the docs.

## Projects

The five projects were chosen by kind and popularity before any of them was checked. None was replaced.

| Project                                          | Kind             | Release | Commit                                     | `tsconfig.json`           |
| ------------------------------------------------ | ---------------- | ------- | ------------------------------------------ | ------------------------- |
| [date-fns](https://github.com/date-fns/date-fns) | Dates            | v4.4.0  | `cd53d2538cfa318404eff7ade6449b49bf34562e` | `pkgs/core/tsconfig.json` |
| [PixiJS](https://github.com/pixijs/pixijs)       | Graphics         | v8.24.0 | `faa85b9db4656c4cfcca7ad21a2d0049b18ff85b` | `tsconfig.json`           |
| [Hono](https://github.com/honojs/hono)           | Server           | v5.0.5  | `10314ab3bf8d90105a520dda1090aebeafc322e8` | `tsconfig.build.json`     |
| [es-toolkit](https://github.com/toss/es-toolkit) | Utilities        | v1.54.0 | `7a60c332e2f5a69667d8d03661136350f3ed746f` | `tsconfig.json`           |
| [Recharts](https://github.com/recharts/recharts) | React components | v3.11.3 | `c4491f11774a0d1272df4e6adb5fd3c3fb15d658` | `tsconfig.json`           |

All five have the MIT license. The root `tsconfig.json` of date-fns and Hono only lists references, so the study uses the referenced project with the library source.

The [PixiJS patch](pixijs.patch) records the earlier five-function experiment. All five now appear in the study branch through [the first eight additions](https://github.com/bhouston/pixijs/pull/1) and [the follow-up for `floatEqual`](https://github.com/bhouston/pixijs/pull/2). Use the branch directly to reproduce the current case study.

## Selection rule

1. [select.mjs](select.mjs) lists the exported top-level functions of the source folder that have a body, are at most 15 lines long and return a number, boolean, string or bigint, possibly also `null` or `undefined`. It leaves out tests, benchmarks, declaration files, and the `locale` and `fp` folders. The list is in path order.
2. It marks ten evenly spaced functions.
3. A marked function is used if a true and useful contract can be written with its parameters, their fields and the operators that the docs list for contracts. Otherwise the next function in the list that qualifies and is not already in the sample is used. Whether the checker supports the function is not considered.

Step 3 replaced nine marked functions. The value of each depends on something a contract cannot name, such as the weekday, the current time, a React context or a callback:

| Project  | Marked function                | Used instead                   |
| -------- | ------------------------------ | ------------------------------ |
| date-fns | `isMonday`                     | `isSameDay`                    |
| date-fns | `isThisYear`                   | `isWithinInterval`             |
| PixiJS   | `testVideoFormat`              | `getUrlExtension`              |
| Hono     | `baseRoutePath`                | `dirname`                      |
| Hono     | `isOldBunVersion`              | `isUntrustedObject`            |
| Hono     | `tryDecode`                    | `tryDecodeURI`                 |
| Recharts | `useGraphicalItemId`           | `selectChartLayout`            |
| Recharts | `selectCalculatedYAxisPadding` | `combineMaxStrokeWidthOfStack` |
| Recharts | `isPolarCoordinate`            | `isNonEmptyArray`              |

[contracts.json](contracts.json) has the 50 contracts. They were written once, before the first check, and only add JSDoc comments. Each entry also has a deliberately wrong postcondition, which must not verify.

## Measurements

[run.mjs](run.mjs) adds one contract, runs the CLI on the project and restores the file. It makes these checks for each function:

- **In place.** The contract is added to the original file.
- **As an excerpt.** The function is copied to a file of its own with only the imports and declarations that it reaches. Names of scalar types in its signature are written out. This shows whether the function itself is supported.
- **Control.** The original file gets one extra function that always verifies on its own. If it does not verify, something else in the file or its imports stops it.
- **Wrong contract.** The wrong postcondition replaces the right ones, in place and in the excerpt.

With `--every`, the script checks every function from step 1 instead, with `@ensures true`. This measures which code the checker can read. It says nothing about useful contracts.

An error counts for the function if it is on the lines of the function or its comment. When a file has TypeScript errors, the checker reports only those, so later causes in the same file are not counted.

## Reproduce

Clone each project at its release and install its dependencies without scripts. The study does not build the projects or run their code. The clones and their dependencies take about 3.5 GB.

```sh
pnpm install --frozen-lockfile
pnpm build

mkdir ../study
git clone --depth 1 --branch v4.4.0 https://github.com/date-fns/date-fns ../study/date-fns
git clone --depth 1 --branch v8.24.0 https://github.com/pixijs/pixijs ../study/pixijs
git clone --depth 1 --branch v5.0.5 https://github.com/honojs/hono ../study/hono
git clone --depth 1 --branch v1.54.0 https://github.com/toss/es-toolkit ../study/es-toolkit
git clone --depth 1 --branch v3.11.3 https://github.com/recharts/recharts ../study/recharts

(cd ../study/date-fns && pnpm install --frozen-lockfile --ignore-scripts)
(cd ../study/pixijs && npm ci --ignore-scripts)
(cd ../study/hono && pnpm install --frozen-lockfile --ignore-scripts)
(cd ../study/es-toolkit && YARN_NODE_LINKER=node-modules YARN_ENABLE_SCRIPTS=false yarn workspaces focus)
(cd ../study/recharts && npm ci --ignore-scripts)
```

Check that `git rev-parse HEAD` in each clone gives the commit in the table above. Then run the 50 contracts, and all candidates with `--every`:

```sh
for p in date-fns pixijs hono es-toolkit recharts; do
  node studies/projects/run.mjs $p ../study/$p > ../study/$p.json
  node studies/projects/run.mjs $p ../study/$p --every > ../study/$p-every.json
done
```

`summarize.mjs` prints the results and the messages. `stops.mjs` counts what stops the control function in each file:

```sh
node studies/projects/summarize.mjs date-fns=../study/date-fns.json pixijs=../study/pixijs.json hono=../study/hono.json es-toolkit=../study/es-toolkit.json recharts=../study/recharts.json
node studies/projects/stops.mjs date-fns=../study/date-fns.json=../study/date-fns pixijs=../study/pixijs.json=../study/pixijs hono=../study/hono.json=../study/hono es-toolkit=../study/es-toolkit.json=../study/es-toolkit recharts=../study/recharts.json=../study/recharts
```

Use the `-every.json` files for all candidates. That run takes from half an hour to a few hours. `run.mjs` edits files in the clone and needs it for itself, so do not run it twice on one clone at the same time. Different projects can run in parallel. If a run is stopped, use `git restore .` in the clone before the next one.

`select.mjs` prints the candidates of a project:

```sh
node studies/projects/select.mjs ../study/hono/tsconfig.build.json ../study/hono/src
```

## All of es-toolkit

[es-toolkit.json](es-toolkit.json) covers 641 functions: every exported top-level function with a body in `src`, except the `fp` folder and the empty `function/noop` and `function/asyncNoop`. The contracts are in the [`rattlescript-contracts` branch](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts) of a fork of v1.54.0. The file names the commit and the VerifyScript release.

- `verified` lists the functions with a contract that verifies. `rewritten` marks those whose code was changed to code that VerifyScript reads. The others have the code of v1.54.0. `wrong` is a postcondition that is false. `rejected` says how the check rejects it when it replaces the postconditions of the function: with a counterexample, or as inconclusive.
- `blocked` lists the other functions with the first message that the check gives when their only postcondition is `@ensures true`. `pure` names the callbacks that also need `@pure`. If the message is about a function that they call, `helper` has that function and its message. A `null` message means that the check does not verify the function and gives no message for it.

A function often has more causes behind the first one. `@ts-ignore` and `@ts-expect-error` in `isBuffer`, `compat/predicate/isPlainObject` and `cloneDeepWith` stop the check for many functions that reach them, so the messages in `blocked` were taken with casts in place of those comments. `compat/string/template` and `isNative` were checked in a run of their own, because their contracts allow built-ins to be replaced, which affects every other function.

To repeat the check of all contracts:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/es-toolkit ../study/es-toolkit-contracts
cd ../study/es-toolkit-contracts
git checkout 661aa61b0cd548f8aad1f3715142a7359ad3cc61
YARN_NODE_LINKER=node-modules YARN_ENABLE_SCRIPTS=false yarn workspaces focus
npx --package @rattlescript/cli@0.0.14 rts check --json --project tsconfig.json
```

`verified` in the output has the 154 functions and `diagnostics` is empty. To repeat a rejection, replace the `@ensures` lines of the function by `wrong` and run the same command.

## All of date-fns

[date-fns.json](date-fns.json) covers 360 functions: every top-level function and every method of a class in `pkgs/core/src`, except the `locale` and `fp` folders. The contracts are in the [`rattlescript-contracts` branch](https://github.com/bhouston/date-fns/tree/rattlescript-contracts) of a fork of v4.4.0. Only comments and number types differ from v4.4.0.

- `verified` lists the functions with a contract that verifies. `wrong` is a postcondition that is false, and `rejected` says how the check rejects it when it replaces the postconditions of the function. `change` is a text in the function or in a constant that it uses, and the text that replaces it, so that the code breaks the contract. `changeRejected` says how the check rejects that: with a counterexample, by a built-in check for arithmetic beyond the safe integers, or as inconclusive.
- `trusted` lists the two functions whose contracts are assumed. The proofs of the functions that use them depend on this.
- `noUsefulContract` lists the functions that verify with `@ensures true`, but not with a contract that says something useful.
- `blocked` lists the other functions with the first message that the check gives for their own code when their only postcondition is `@ensures true`. If there is none, `helper` has the first message for the code that they use.

The methods of the parser classes were checked in a run of their own, because their messages hide those of other functions.

To repeat the check of all contracts:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/date-fns ../study/date-fns-contracts
cd ../study/date-fns-contracts
git checkout bda1da52bdcd23aa36d8020660d1cf196dd60464
pnpm install --frozen-lockfile --ignore-scripts
npx --package @rattlescript/cli@0.0.14 rts check --json --project pkgs/core/tsconfig.json
```

`verified` in the output has the 120 functions, `trusted` has the two others and `diagnostics` is empty.
