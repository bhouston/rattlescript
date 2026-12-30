---
title: Verifying nodemon with VerifyScript
sidebar_label: nodemon
---

# Verifying nodemon with VerifyScript

[nodemon](https://github.com/remy/nodemon) restarts programs when files change. We extracted fourteen helpers from argument parsing, extension selection, watcher rules and process launch. We verified **14 of 200 functions and methods** on the study branch.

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

For delays between zero and one day with a scale of 1,000, `secondsToMillis` stays between zero and 86,400,000 and maps 2.5 to 2,500. For integer counts between zero and one million, [`scriptIndex`](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/config/command.js) places the script after all executable arguments plus the requested offset. If the position is absent or null, the offset is zero. The check does not model the subsequent array splice.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 12 of the 14 contracts allow only one result for each permitted input. Another 2 allow more than one result for some input.

## Watch rules and process launch

The [configuration checks](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/config/exec.js) cover the default extension list, JSON inclusion, CoffeeScript extensions and the decision to drop a script argument after filename substitution. Watcher checks cover recursive directory patterns, ignore prefixes, extension lists and the depth and length tie breakers for ordinary rules. The [fork decision](https://github.com/bhouston/nodemon/blob/verifyscript-contracts/lib/monitor/run.js) excludes explicit spawn requests, local binaries, options and the inspector, and requires Node 5 or later. The argument formatter leaves nonempty strings without spaces unquoted.

## Scope and limits

We scanned the production tree and probed 49 unannotated declarations in isolation. The checks apply to extracted logic. For example, checking the whole `parseDelay` function encounters a potentially replaced `match` method. Filesystem lookups, child processes and asynchronous watcher state remain unchecked. The 57 CLI and matcher tests passed in a checkout outside a hidden directory.

## Run it yourself

From the root of the [nodemon study branch](https://github.com/bhouston/nodemon/tree/verifyscript-contracts), run the VerifyScript CLI.

```sh
vsc check --isolated --safe-integer lib/cli/parse.js lib/config/command.js lib/cli/index.js lib/config/exec.js lib/monitor/match.js lib/monitor/run.js lib/utils/index.js
```
