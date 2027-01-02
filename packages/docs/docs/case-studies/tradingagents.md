---
title: Formal Verification of TradingAgents
sidebar_label: TradingAgents
---

# Formal Verification of TradingAgents

[TradingAgents](https://github.com/TauricResearch/TradingAgents) lets AI agents research a stock and calculate returns, risk and indicators from its prices. We previously verified contracts on **136 of 3,156 functions and methods** and found that it cannot combine a currency pair and a stock in dollars, that Bollinger bands show a position for prices that do not move, and that a citation such as `[e7-e7]` makes the program hang.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 136 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   43 |                49 |                 4 |              3 |    73 |        12 |      44 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/TradingAgents.git
cd TradingAgents
npm ci --ignore-scripts
npm run verify
```

The batch review reproduced 92 of the 136 contract proofs and left 44 unmatched.

## Example contract

A list with a filter shows eight options at a time. This function chooses the first one to show:

```ts
/**
 * The first of `count` matches to show with `selected` in view: `offset` when it already holds it, else
 * moved just enough.
 *
 * @requires 0 <= count && count <= 1e9 && 0 <= selected && selected < Math.max(1, count)
 * @requires 0 <= offset && offset <= 1e9
 * @ensures shown: result <= selected && selected < result + PICKER_ROWS
 * @ensures full: result === 0 || result + PICKER_ROWS <= count
 */
function offsetFor(count: int, selected: int, offset: int): number {
  let first = Math.min(offset, selected);
  if (selected >= first + PICKER_ROWS) first = selected - PICKER_ROWS + 1;
  return Math.max(0, Math.min(first, Math.max(0, count - PICKER_ROWS)));
}
```

The selected option is always visible, and the list shows no empty rows while there are more options above.

## Bugs found

| Bug                                                                                                                                                                                                                                                          | Affected                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| **A currency pair gets its own name as its currency.** `fx:EURUSD` is quoted in `EURUSD` instead of `USD`, so the risk of a portfolio with this pair and a stock in dollars is refused ([known](https://github.com/TauricResearch/TradingAgents/pull/1851)). | `prepare`, `portfolioRiskTool`, `optimizePortfolioTool` |
| **Messages about one thing use the plural.** One prediction market gives `1 open markets`, and a plan with one step gives `plan: 1 steps`.                                                                                                                   | `message`                                               |
| **Bollinger bands show a position for prices that do not move.** After 40 equal closes, the close is at 75% between bands that should have no width, and it crosses its own average ([known](https://github.com/TauricResearch/TradingAgents/pull/1842)).    | `sma`, `bollinger`, `indicatorsOf`                      |
| **A citation with a range of one result never ends.** `[e7-e7]` in an answer of the model makes the program hang.                                                                                                                                            | `idsOf`, `citedIds`, `numberCitations`, `citationsOf`   |
| **Almost a million tokens shows as 1000k.** 999,500 tokens give `1000k tokens`, but 1,000,000 give `1M tokens`. In the same way, 1,048,575 bytes give `1024 KB`.                                                                                             | `tokens`, `message`, `formatBytes`                      |
| **A line of inline code opens a code block.** After ` ```npm i``` installs it.`, the live view treats the next lines as code.                                                                                                                                | `openFence`, `stableSplit`                              |
| **A long code block with `~~~` or an indented fence loses its format while it streams.** The live view cuts the block and does not open it again, so a comment such as `# load prices` becomes a heading.                                                    | `liveSource`                                            |
| **A tool result can exceed its budget by one character.** 12,001 characters with a budget of 12,000 are cut to 12,001.                                                                                                                                       | `bounded`, `ToolRegistry.execute`                       |
| **Deleting an emoji in the filter of a list leaves half of it.** After `😀` and backspace, the filter still holds `\ud83d` and matches no option.                                                                                                            | `pickerKey`, `readHidden`                               |
| **A probability just below one shows as 100%.** 0.9999996 gives `100%`. This input is unusual.                                                                                                                                                               | `odds`                                                  |
| **Expressions with the name of a built-in member throw an error.** `valueOf(1)` throws a `TypeError`, although its comment says that it never throws. `toString` gives a function as its value. This input is unusual.                                       | `evaluate`                                              |
| **Deeply nested parentheses throw an error.** An expression with 1,990 open parentheses throws a `RangeError`, although its comment says that it never throws. This input is extreme.                                                                        | `evaluate`                                              |
| **An agent named `constructor` has no color.** `agentHue` returns the constructor of `Object`, and `agentColour` gives `undefined` or `#NaNNaNNaN`. This input is unusual.                                                                                   | `agentHue`, `agentColour`                               |
| **`&constructor;` in Markdown becomes the text of a function.** `a &constructor; b` gives `a function Object() { [native code] } b`. This input is unusual.                                                                                                  | `decodeEntities`                                        |
| **A setting named `constructor` in an agent file counts as set twice.** The message is `constructor is set twice` for a file that has it once. This input is unusual.                                                                                        | `split`, `parseAgentFile`                               |

### A currency pair gets its own name as its currency

**The contract.** The price of a pair is quoted in its second currency. A comment in the code says it: “A pair's rate is the base currency's price in the quote currency (EURUSD: dollars per euro).” So the currency of `EURUSD` is `USD`.

**The error.** `prepare` removes the first three characters of the name. The tool for price histories writes the pair with its kind, as `fx:EURUSD`, and then these characters are `fx:`.

```ts
prepare(eurusd).currency; // 'EURUSD'
await portfolioRiskTool().run({ holdings: [eurusd, nvda] }, context);
// ToolRefusalError: portfolio_risk: the holdings are quoted in different currencies
// (fx:EURUSD EURUSD; NVDA USD); their returns combine only in one currency
```

Here `eurusd` and `nvda` stand for results of `price_history`. `optimizePortfolioTool` refuses the same two series.

**The correct behavior.** The currency is `USD`, and both tools accept the two series.

### Messages about one thing use the plural

**The contract.** `@ensures one: implies(count === 1, result === "1 open market")`. The messages for filings, articles, periods and transactions already follow this rule.

**The error.** Some messages have no case for one. VerifyScript finds `count = 1` with the result `1 open markets`.

```ts
message('tool.markets', { count: 1 }); // '1 open markets'
message('tool.recalled', { entries: 1 }); // '1 past entries'
message('tool.plan', { count: 1 }); // 'plan: 1 steps'
message('tool.filings', { count: 1 }); // '1 filing'
```

The messages for bars, reference rates, holders and periods of a series have the same error.

**The correct behavior.** `1 open market`, `1 past entry` and `plan: 1 step`.

### Bollinger bands show a position for prices that do not move

**The contract.** If the last 20 closes are equal, their average is this close and the bands have no width. Then there is no position between the bands. `indicatorsOf` returns `null` for it if all closes are equal from the start.

**The error.** `sma` keeps a running sum. It adds each new close and subtracts the oldest one, and the rounding errors of earlier closes stay in the sum.

```ts
// Closes: 100, 100.1, … 100.9, then 40 times 100
columns.sma_20.at(-1); // 99.99999999999997
columns.bb_percent_b_20.at(-1); // 0.75
```

The tool also reports that the close crossed above its average, on a day when nothing moved. The generated inputs of VerifyScript find more closes with this error.

**The correct behavior.** The average is 100, the position is `null`, and there is no crossing.

### A citation with a range of one result never ends

**The contract.** The ids of a range go “from one end to the other”. For `e7-e7` this is `e7` alone.

**The error.** The loop starts one step after the first end and stops when it reaches the second. For `e7-e7` it starts at 8, counts up and never reaches 7.

```ts
citedIds('As shown [e7-e7].', exists); // does not return
```

The text comes from the model, so a single answer can block the program. VerifyScript asks for a `@decreases` clause that shows that a loop ends, and none is true here.

**The correct behavior.** The result is `['e7']`.

### Almost a million tokens shows as 1000k

**The contract.** `@ensures below: !result.startsWith("1000")`, because the next unit starts at one million.

**The error.** The code chooses the unit before it rounds. VerifyScript finds 999,999 tokens with the result `1000k`.

```ts
message('app.tokens', { count: 999_499 }); // '999k tokens'
message('app.tokens', { count: 999_500 }); // '1000k tokens'
message('app.tokens', { count: 1_000_000 }); // '1M tokens'
formatBytes(1_048_575); // '1024 KB'
```

**The correct behavior.** `1M tokens` and `1 MB`.

## Suspected bugs

| Suspected bug                                                                                                                 | Affected                                 | Doubt                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| The index RSI becomes 100.00000000000001 after 30 closes that rise by 0.01 from 100                                           | `rsi`, `strength`                        | The usual range ends at 100, but the project does not state a range                   |
| A line that starts with spaces loses characters when it is wrapped: `  alpha beta gamma delta` in 12 columns shows `ta gamma` | `fitted`                                 | The program passes only lines without spaces at the start                             |
| Six months before 29 August 2026 are 1 March 2026, not 28 February                                                            | `monthsBefore`                           | Most periods start on the first day of a month, where the result is right             |
| `round(-2.5)` gives −2 in an expression, as `Math.round` does. Most financial tools give −3                                   | `evaluate`                               | The project does not say how halves round                                             |
| A text that is cut inside an emoji ends in half a character                                                                   | `firstLine`, `gist`, `clip`, `summarize` | The limits count characters of JavaScript, and nothing says that a cut respects emoji |

## Why coverage stops here

Most of this program connects a model, data services, files and a terminal. Two features of the project stop more than a third of the functions: a file that imports JSON stops every file that uses it, and all messages are functions in one object with quoted names. Support for these two would extend coverage the most, followed by results with an intersection type, which most of the tools for the model have.

The table lists all 3,020 functions that are not verified. Each counts once, under the first message that VerifyScript reports for it with a contract. Callbacks and local functions without a message of their own count with the function around them. The last three rows are not limits of the language.

| Limitation                                                                                                       | Functions | Example               | Issue                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | --------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files that import JSON, directly or through another file                                                         | 663       | `ago`                 | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                                                                                              |
| Functions in an object whose names are quoted, such as `"tool.quote"`                                            | 409       | `catalog`             | [#3096](https://github.com/bhouston/verifyscript/issues/3096)                                                                                                                                                                                              |
| Results with an intersection type, such as `Tool & { … }`                                                        | 231       | `calcTool`            | [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                                                                                                                                                              |
| Types for which VerifyScript reports a read by index that is not there, mostly those of `z.enum` and `z.infer`   | 215       | `runAgent`            | [#3097](https://github.com/bhouston/verifyscript/issues/3097)                                                                                                                                                                                              |
| Array methods on objects, callbacks that are a named function or call another function, and arrays inside arrays | 213       | `sma`                 | [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2636](https://github.com/bhouston/verifyscript/issues/2636), [#2642](https://github.com/bhouston/verifyscript/issues/2642) |
| Parameters and results that are a union of objects, a list of them, or an object with lists that change          | 172       | `fieldKey`            | [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2991](https://github.com/bhouston/verifyscript/issues/2991)                                                                |
| Async functions with an object as a parameter or result, or that return the promise of another function          | 147       | `complete`            | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2652](https://github.com/bhouston/verifyscript/issues/2652) |
| Functions of Node.js and other packages without a contract, and values of built-in classes                       | 136       | `footerLine`          | On purpose. For `node:path` [#2736](https://github.com/bhouston/verifyscript/issues/2736), for `AbortSignal` [#2592](https://github.com/bhouston/verifyscript/issues/2592)                                                                                 |
| React components                                                                                                 | 86        | `ChoiceList`          | [On purpose](../supported/files.md#jsx)                                                                                                                                                                                                                    |
| Module constants with values from other constants or objects, and exported ones that other code can change       | 79        | `block`               | [#2490](https://github.com/bhouston/verifyscript/issues/2490), [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2785](https://github.com/bhouston/verifyscript/issues/2785). Exported ones without `Object.freeze` on purpose              |
| Functions that call a function parameter or share variables with the function around them                        | 74        | `ranked`              | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                |
| Results that are one of two objects without a common tag, such as `Risk \| { error: string }`                    | 63        | `riskOf`              | [#3098](https://github.com/bhouston/verifyscript/issues/3098)                                                                                                                                                                                              |
| Functions in a top-level array or in the argument of a call                                                      | 61        | `FUNCTIONS`           | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                              |
| Classes with parameter properties                                                                                | 59        | `LogWriter.append`    | [On purpose](../unsupported.md#parameter-properties)                                                                                                                                                                                                       |
| Dictionaries, and values of the type `unknown`                                                                   | 58        | `mergeReplay`         | [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2857](https://github.com/bhouston/verifyscript/issues/2857) |
| Default values that are a function, an environment or a call                                                     | 50        | `homePath`            | [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2921](https://github.com/bhouston/verifyscript/issues/2921)                                                                |
| Regular expressions with alternatives, groups or the flags `m` and `u`, and `exec` with a pattern in a constant  | 28        | `decodeEntities`      | [#2266](https://github.com/bhouston/verifyscript/issues/2266), [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2738](https://github.com/bhouston/verifyscript/issues/2738) |
| Other classes: methods with Zod types or lists of objects, and a computed member name                            | 22        | `ToolRegistry.kindOf` | [#2438](https://github.com/bhouston/verifyscript/issues/2438), [#2604](https://github.com/bhouston/verifyscript/issues/2604)                                                                                                                               |
| Schemas with calculated fields, `.strict()`, or transforms                                                       | 21        | `capped`              | [#2438](https://github.com/bhouston/verifyscript/issues/2438)                                                                                                                                                                                              |
| Parameters whose type is a field of another type, such as `DailyBars["coverage"]`                                | 20        | `incompleteBecause`   | [#2669](https://github.com/bhouston/verifyscript/issues/2669)                                                                                                                                                                                              |
| Maps that hold objects or other maps, and `for...of` over a text                                                 | 20        | `screenOf`            | [#2464](https://github.com/bhouston/verifyscript/issues/2464), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631)                                                                |
| Dates: `toISOString`, `new Date()` and `Intl.DateTimeFormat`                                                     | 14        | `isCalendarDate`      | [#2590](https://github.com/bhouston/verifyscript/issues/2590), [#2879](https://github.com/bhouston/verifyscript/issues/2879), [#2888](https://github.com/bhouston/verifyscript/issues/2888)                                                                |
| Parameters with the name `result`                                                                                | 14        | `renderResult`        | [#2538](https://github.com/bhouston/verifyscript/issues/2538)                                                                                                                                                                                              |
| Powers with a fraction, and decimal numbers in a text                                                            | 12        | `linear`              | [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2914](https://github.com/bhouston/verifyscript/issues/2914)                                                                                                                               |
| Functions that throw an error class with a `name` field or a constructor                                         | 10        | `split`               | [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#3099](https://github.com/bhouston/verifyscript/issues/3099)                                                                                                                               |
| Other constructs, none of which stops more than 8 functions                                                      | 78        | `factsOf`             | Many different ones                                                                                                                                                                                                                                        |
| Functions that call a function that is not verified                                                              | 33        | `thinkingRows`        | Follows from the other rows                                                                                                                                                                                                                                |
| Functions whose claim the solver does not decide                                                                 | 7         | `deviation`           | Not a limitation of the language                                                                                                                                                                                                                           |
| Functions without a claim that says more than their code, and callbacks inside verified functions                | 25        | `flat`                | Not a limitation                                                                                                                                                                                                                                           |

Other limitations made us change code or drop a claim:

- A number in a text must be a whole number for most claims ([#2433](https://github.com/bhouston/verifyscript/issues/2433)). The branch gives such parameters the type `int` of VerifyScript, which is `number` at run time. For numbers with decimals, such as the rates in `valuation.ts`, there is no contract.
- A function with a contract can read an exported object of constants only if it is frozen. The branch adds `Object.freeze` to the limits of the project.
- `filter(Boolean)` has to become an arrow function ([#2419](https://github.com/bhouston/verifyscript/issues/2419)).
- `closeOf` needs the time zone of New York from `Intl.DateTimeFormat` ([#2888](https://github.com/bhouston/verifyscript/issues/2888)). The branch moves the rule for days that close early to its own function.
- The solver does not decide that `outputLimit` returns at most a quarter of the context window. Its contract says only that there is a limit when the size of the window is known.

## Scope

The contracts cover calculations for returns, drawdowns, quantiles, indicators and optimization, dates and fiscal years, the text of tools and messages, limits of the agents, and the line editor and lists of the terminal. Ten contracts allow only one result for each permitted input, and three of these repeat the body. 94 allow more than one, because they state only a part of the behavior. VerifyScript does not decide this for 17 contracts and cannot check it for 15.

[Another file](https://github.com/bhouston/TradingAgents/blob/verifyscript-contracts/verifyscript.test.mjs) checks 46 properties with generated inputs, mostly for functions without a proof. We do not count these functions as verified. The project has no tests of its own. Its build, type check and linter pass on the branch.

Some functions are split or rewritten on the branch, so that VerifyScript can check them. They behave as before, and the bugs are not repaired. Where a bug breaks a contract, a precondition excludes its inputs.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 92 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 43 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
