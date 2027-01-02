---
title: Formal Verification of TradingAgents
sidebar_label: TradingAgents
---

# Formal Verification of TradingAgents

[TradingAgents](https://github.com/TauricResearch/TradingAgents) lets AI agents research a stock and calculate returns, risk and indicators from its prices. We used VerifyScript to formally check contracts on **136 functions and methods** and found **15 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/TradingAgents.git
cd TradingAgents
npm ci --ignore-scripts
npm run verify
```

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

VerifyScript 0.0.27 verified 86 declarations and reported 50 diagnostics. For example, it could not establish the type of `options.label` in `question-state.ts` because code outside the checked functions writes to that field in `evidence-store.ts`.

A separate diagnostic links the numeric `caps.steps` field to an unrelated string dictionary that also uses the key `steps` ([#4345](https://github.com/bhouston/verifyscript/issues/4345)). Another check treats a call as if it could change a field before evaluating its own arguments ([#4346](https://github.com/bhouston/verifyscript/issues/4346)).

The financial helpers operate on supplied data. They leave model calls, external data services and terminal interaction unchecked. Ranking depends on callbacks ([#491](https://github.com/bhouston/verifyscript/issues/491)), and the result of `calcTool` combines a named type with additional fields ([#2197](https://github.com/bhouston/verifyscript/issues/2197)). Where a bug breaks a contract, the precondition excludes its triggering inputs.
