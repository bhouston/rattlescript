---
title: Formal Verification of nodemon
sidebar_label: nodemon
---

# Formal Verification of nodemon

[nodemon](https://github.com/remy/nodemon) restarts programs when files change. We used VerifyScript to formally check contracts on **15 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/nodemon.git
cd nodemon
npm ci
npm run verify
```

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

Passing a string to [the CLI parser](https://github.com/bhouston/nodemon/blob/verifyscript-case-study/lib/cli/index.js) gives different results for `src` and `"src"`. Run this from the repository root in Node.

```js
const cli = require('./lib/cli');
cli.parse('node nodemon --watch src --verbose');
// watch is ['src'], verbose is true
cli.parse('node nodemon --watch "src" --verbose');
// watch is [undefined], verbose is missing
```

The tokenizer sees the opening quote and then checks for a closing quote only on later words. It never emits the last group. We reproduced this on both the original code and the fork by calling the parser directly. A shell normally removes the quotes before passing an argument array.

The [delay parser](https://github.com/bhouston/nodemon/blob/verifyscript-case-study/lib/cli/parse.js) also treats `1.5ms` as 1,500 milliseconds because only integer digits match its millisecond suffix rule. The [documentation](https://github.com/bhouston/nodemon/blob/verifyscript-case-study/README.md#delaying-restarting) shows fractional seconds and whole milliseconds.

## An inconsistent comparator without a visible effect

The [watcher comparator](https://github.com/bhouston/nodemon/blob/verifyscript-case-study/lib/monitor/match.js) gives ignore rules priority. When both rules start with `!`, it returns -1 even for identical inputs. Adding `@ensures implies(a === b && r === 0, result === 0)` to `compareRules` produced `a = "!"`, `b = "!"`, `r = 0` and `result = -1`. Here `r` is the difference in path depth. We also ran the original sort callback in Node. It returned -1 for `!src` against itself and for `!src` and `!lib` in either order. This violates the comparator's ordering requirements. We did not establish that it changes which files restart nodemon.

## Why coverage stops here

The helper proofs assume that callers meet the declared input types and preconditions. File system lookups, process launch and callbacks that keep state between changes fall outside those proofs. For example, `debounce` retains state between calls ([#491](https://github.com/bhouston/verifyscript/issues/491)).
