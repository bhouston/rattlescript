---
title: Formal Verification of nodemon
sidebar_label: nodemon
---

# Formal Verification of nodemon

[nodemon](https://github.com/remy/nodemon) restarts programs when files change. We extracted fourteen helpers from argument parsing, extension selection, watcher rules and process launch. We also checked the function that compares the types of two settings. We verified **15 of 200 functions and methods** on the study branch.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 15 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                15 |                12 |              0 |     3 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/nodemon.git
cd nodemon
npm ci
npm run verify
```

The batch review reproduced all 15 contract proofs.

## Example contract

For any string, `leadingCharacter` produces a prefix of length one, or zero for empty input. Given a one-code-unit opening quote, `endsQuote` detects exactly the strings ending with that quote.

```js
/**
 * @param {string} part
 * @param {string} open
 * @returns {boolean}
 * @requires open.length === 1
 * @ensures result === part.endsWith(open)
 */
```

These local checks cannot establish that the tokenizer calls the closing test at the right time. The quoted-word bug came from exercising the whole parser.

## Bugs found

| Bug                                                                                                                                | Affected               |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| **A quoted word swallows the next options.** Everything up to the next closing quote is lost when nodemon is called with a string. | `nodemon`, `cli.parse` |
| **A fractional delay in milliseconds is read as seconds.** `1.5ms` waits 1,500 ms.                                                 | `cli.parse`            |

### A single quoted word swallows the next option

Passing a string to [the CLI parser](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/cli/index.js) gives different results for `src` and `"src"`. Run this from the repository root in Node.

```js
const cli = require('./lib/cli');
cli.parse('node nodemon --watch src --verbose');
// watch is ['src'], verbose is true
cli.parse('node nodemon --watch "src" --verbose');
// watch is [undefined], verbose is missing
```

The tokenizer sees the opening quote and then checks for a closing quote only on later words. It never emits the last group. We reproduced this on both the original code and the fork by calling the parser directly. A shell normally removes the quotes before passing an argument array.

The [delay parser](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/cli/parse.js) also treats `1.5ms` as 1,500 milliseconds because only integer digits match its millisecond suffix rule. The [documentation](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/README.md#delaying-restarting) shows fractional seconds and whole milliseconds.

## An inconsistent comparator without a visible effect

The [watcher comparator](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/monitor/match.js) gives ignore rules priority. When both rules start with `!`, it returns -1 even for identical inputs. Adding `@ensures implies(a === b && r === 0, result === 0)` to `compareRules` produced `a = "!"`, `b = "!"`, `r = 0` and `result = -1`. Here `r` is the difference in path depth. We also ran the original sort callback in Node. It returned -1 for `!src` against itself and for `!src` and `!lib` in either order. This violates the comparator's ordering requirements. We did not establish that it changes which files restart nodemon.

## What the checks cover

For delays between zero and one day with a scale of 1,000, `secondsToMillis` stays between zero and 86,400,000 and maps 2.5 to 2,500. For integer counts between zero and one million, [`scriptIndex`](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/config/command.js) places the script after all executable arguments plus the requested offset. If the position is absent or null, the offset is zero. The check does not model the subsequent array splice.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 12 of the 15 contracts allow only one result for each permitted input. Another 3 allow more than one result for some input.

## Watch rules and process launch

The [configuration checks](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/config/exec.js) cover the default extension list, JSON inclusion, CoffeeScript extensions and the decision to drop a script argument after filename substitution. Watcher checks cover recursive directory patterns, ignore prefixes, extension lists and the depth and length tie breakers for ordinary rules. The [fork decision](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/monitor/run.js) excludes explicit spawn requests, local binaries, options and the inspector, and requires Node 5 or later. The argument formatter leaves nonempty strings without spaces unquoted.

When nodemon merges settings, [`typesMatch`](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/utils/merge.js) decides whether two values have the same type. The checks prove that a value always matches itself, that a list never matches a value that is not a list, and that `undefined` matches only `undefined`.

## Why coverage stops here

More than half of the functions of nodemon are inside another function or are callbacks. Many of the others read files, start processes or pass a settings object from one callback to the next. nodemon also uses CommonJS modules and assigns functions to fields, which VerifyScript leaves out on purpose.

The table lists all 185 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `lib` and includes functions inside other functions.

| Limitation                                                                                                                                                  | Functions | Example             | Issue                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                                                            | 110       | `eat`               | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                    |
| Node.js and packages: files, child processes, the current folder and events                                                                                 | 16        | `tryBaseDir`        | [#1422](https://github.com/bhouston/verifyscript/issues/1422), [#2284](https://github.com/bhouston/verifyscript/issues/2284), [#2736](https://github.com/bhouston/verifyscript/issues/2736), [#2926](https://github.com/bhouston/verifyscript/issues/2926), [#2927](https://github.com/bhouston/verifyscript/issues/2927). [By design](../contracts.md#contracts-of-packages) for packages without a contract |
| Functions assigned to a field or a prototype, and classes written as functions                                                                              | 15        | `config.load`       | [On purpose](../supported/older-javascript.md#functions-assigned-to-a-field)                                                                                                                                                                                                                                                                                                                                  |
| Functions in the object of `module.exports`, and setters and getters for `Object.defineProperty`                                                            | 14        | `regexpToText`      | [On purpose](../supported/older-javascript.md#commonjs)                                                                                                                                                                                                                                                                                                                                                       |
| Settings that a function changes, and callbacks that receive them                                                                                           | 10        | `mutateExecOptions` | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2928](https://github.com/bhouston/verifyscript/issues/2928). [On purpose](../supported/older-javascript.md#delete) for `delete`                                                                                                                                                                                                                |
| Functions that return a promise which another function creates                                                                                              | 7         | `commit`            | [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2705](https://github.com/bhouston/verifyscript/issues/2705)                                                                                                                                                                                                                                                                                  |
| Module variables that change                                                                                                                                | 2         | `resetWatchers`     | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2926](https://github.com/bhouston/verifyscript/issues/2926)                                                                                                                                                                                                                                                                                  |
| Copies and merges of objects of any kind                                                                                                                    | 2         | `clone`             | [On purpose](../supported/older-javascript.md#for-in) for `for...in`, [#2827](https://github.com/bhouston/verifyscript/issues/2827), [#2879](https://github.com/bhouston/verifyscript/issues/2879)                                                                                                                                                                                                            |
| Regular expressions that are built from a table                                                                                                             | 2         | `strip`             | [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2731](https://github.com/bhouston/verifyscript/issues/2731), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2786](https://github.com/bhouston/verifyscript/issues/2786)                                                                                                                                                    |
| Functions that do nothing, and so have nothing to promise                                                                                                   | 2         | `noop`              | Not a limitation                                                                                                                                                                                                                                                                                                                                                                                              |
| A function with properties                                                                                                                                  | 1         | `colour`            | [#2929](https://github.com/bhouston/verifyscript/issues/2929)                                                                                                                                                                                                                                                                                                                                                 |
| A list that is filled with `push.apply`                                                                                                                     | 1         | `command`           | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                                            |
| A function that returns a function                                                                                                                          | 1         | `debounce`          | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                   |
| An assignment to a field with the name `exec` stops every `match` on a text in the same file, in [isolated mode](../supported.md#default-and-isolated-mode) | 1         | `parseDelay`        | [#2925](https://github.com/bhouston/verifyscript/issues/2925)                                                                                                                                                                                                                                                                                                                                                 |
| A part of a split text as the argument of a checked function                                                                                                | 1         | `stringToArgs`      | Works on the main branch                                                                                                                                                                                                                                                                                                                                                                                      |

## Scope

Fourteen of the checks apply to logic that we extracted into helpers on the fork, and `typesMatch` is an original function. Each proof assumes the declared input types and preconditions of its function. The checks do not cover file system lookups, child processes and the state of the watchers. The 57 CLI and matcher tests passed in a checkout outside a hidden directory.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 15 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
