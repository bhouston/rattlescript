---
title: Formal Verification of OpenClaw
sidebar_label: OpenClaw
---

# Formal Verification of OpenClaw

[OpenClaw](https://github.com/openclaw/openclaw) is a personal AI assistant that answers in many chat apps. We used VerifyScript to formally check contracts on **250 functions and methods** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/openclaw.git
cd openclaw
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`avoidTrailingHighSurrogateBreak`](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/packages/normalization-core/src/utf16-slice.ts) moves the end of a piece of text if it would cut an emoji in half. The contract says that the end moves by at most one, that a piece with some text does not become empty, and that the new end does not split a pair of code units. Code that splits a long text in a loop needs the second claim to end.

```ts
/**
 * @requires 0 <= end && 0 <= start && start <= text.length && end <= text.length
 * @ensures movesByAtMostOne: end - 1 <= result && result <= end + 1
 * @ensures makesProgress: implies(start < end, result > start)
 * @ensures implies(end >= text.length, result === end)
 * @ensures doesNotSplitAPair: implies(start < result && result < text.length && text.charCodeAt(result - 1) >= 55296 && text.charCodeAt(result - 1) <= 56319, !(text.charCodeAt(result) >= 56320 && text.charCodeAt(result) <= 57343))
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                            | Affected                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **A cache hit rate of 57% is shown as 56.99%.** The same happens at 69%. All other whole percentages are right.                                                                                                                                                                                | `formatPromptCacheHitRate`                                                      |
| **A streamed answer loses a directive that it quotes as code.** If the model explains `[[audio_as_voice]]` between backticks, the finished text has it, but the parts sent on the way add up to a text with empty backticks.                                                                   | `createTextProjection`, `createLiveAssistantTextProjection`                     |
| **A streamed answer keeps reasoning that the finished answer removes.** After a second closing `</think>` tag, the next part is sent as an addition to the old text, although it replaces it. This needs a model that closes its reasoning twice.                                              | `createTextProjection`, `reasoningTagTextFilter`, `assistantVisibleTextFilters` |
| **The usage in the OpenAI format leaves out tokens that were written to the cache.** For 100 prompt tokens, 20 of them written to the cache, `prompt_tokens` is 80 and `total_tokens` is still 110.                                                                                            | `toOpenAiChatCompletionsUsage`                                                  |
| **Almost a billion tokens are shown as 1000.0m.** 999,960,000 tokens give `1000.0m`, and one billion gives `1.0B`.                                                                                                                                                                             | `formatCompactTokenCount`                                                       |
| **Plain text loses a link target inside double backticks.** `Use ``a[b](c)`` here` becomes `Use ``ab`` here`. With single backticks, the code stays as it is.                                                                                                                                  | `flattenMarkdownToPlainText`, `stripInlineLinks`                                |
| **Defaults are not added for some patterns of property names.** With the pattern `^\p{L}+$`, the validator applies the schema to `alpha`, but the step before it does not add the default values. A configuration that relies on a required default is refused. This needs an unusual pattern. | `applyJsonSchemaDefaults`                                                       |
| **A pattern with `\:` and an escaped backslash accepts the wrong texts.** `^a\:\\/b$` stands for a text with a backslash, but only the text without it is accepted. This needs an unusual pattern.                                                                                             | `isJsonSchemaValueValid`                                                        |
| **Two commands count as one if an escaped `>` comes before the `&`.** A shell runs both commands in `echo \>& ls`. The function takes the `&` for a part of the redirection `>&`. This needs an unusual command.                                                                               | `hasTopLevelShellControlOperator`                                               |
| **A property named `toString` never gets its default value.** This needs an unusual name.                                                                                                                                                                                                      | `applyJsonSchemaDefaults`                                                       |

### A cache hit rate of 57% is shown as 56.99%

**The contract.** If 57 of 100 prompt tokens come from the cache, the rate has the text `57.00%`.

**The error.** The rate is rounded down, and `0.57 * 10000` is slightly less than 5,700.

```ts
formatPromptCacheHitRate(promptCacheHitRate({ input: 43, cacheRead: 57, cacheWrite: 0 })); // "56.99%"
```

We could write no honest contract for this case. [`prompt-cache-hit-rate.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/src/shared/prompt-cache-hit-rate.ts) holds the function.

**The correct behavior.** `57.00%`. The function `floorUsd` of the project adds a small tolerance for this reason. Its comment says that the tolerance “keeps float noise from dropping an exact amount by one step”.

### A streamed answer loses a directive that it quotes as code

**The contract.** An update holds the whole visible text and the part to add to the previous one. The part is `null` if the text is replaced. Adding the parts gives the whole text, and the streaming tests of the project check this for other filters.

**The error.** The first update hides the unfinished directive. The second one shows it, because it is code, but the part to add does not contain it.

```ts
const answer = createTextProjection([inlineDirectiveDisplayTextFilter]);
answer.append('Write `[[audio_as_voice]]'); // text and delta: "Write `"
answer.append('` to send audio.');
// text: "Write `[[audio_as_voice]]` to send audio."
// delta: "` to send audio."
```

Someone who follows the parts sees ``Write ` to send audio.`` The fast path in [`directive-tags-stream.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/src/utils/directive-tags-stream.ts) returns its input if the new text needs no change. It does not check whether the previous text did.

**The correct behavior.** The second part is ``[[audio_as_voice]]` to send audio.``

### A streamed answer keeps reasoning that the finished answer removes

**The contract.** The same as above: a text that replaces the previous one has the part `null`.

**The error.** Everything before the last `</think>` is reasoning, so the finished text is `Done.`

```ts
const answer = createTextProjection([reasoningTagTextFilter({ mode: 'strict', scope: 'all', recoverUnclosed: false })]);
answer.append('Idea one.</think>Idea `two`.\n\n</think>'); // text: "Idea `two`.\n\n"
answer.append('Done.'); // text: "Done.", delta: "Done."
```

Adding the parts gives ``Idea `two`.`` and then `Done.` The filters that `assistantVisibleTextFilters` returns for delivery behave in the same way. The error is in the [streaming helpers](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/src/shared/text/text-projection.ts), and it needs code in the text.

**The correct behavior.** The second update has the text `Done.` and the part `null`.

### The usage in the OpenAI format leaves out tokens that were written to the cache

**The contract.** The prompt tokens and the completion tokens add up to the total if the provider reports no other tokens.

**The error.** A provider reports 100 prompt tokens, of which 30 were read from the cache and 20 were written to it.

```ts
const usage = normalizeUsage({
  prompt_tokens: 100,
  completion_tokens: 10,
  total_tokens: 110,
  prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
});
toOpenAiChatCompletionsUsage(usage);
// { prompt_tokens: 80, completion_tokens: 10, total_tokens: 110, … }
```

`toOpenAiResponsesUsage` in the same file, [`usage.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/src/agents/usage.ts), adds the written tokens and gives 100.

**The correct behavior.** `prompt_tokens` is 100, the number that the provider sent.

### Almost a billion tokens are shown as 1000.0m

**The contract.** The number before a unit is less than 1,000. The function already moves 999,960 tokens on to `1.0m`.

**The error.** The unit is chosen before the number is rounded.

```ts
formatCompactTokenCount(999_960_000, { maxUnit: 'billion' }); // "1000.0m"
```

**The correct behavior.** `1.0B`. The function is in [`format.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-case-study/packages/normalization-core/src/format.ts).

## Suspected bugs

| Suspected bug                                                                                                                                                            | Affected                            | Why we are not sure                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **The previous run of a schedule is one run too early.** At 09:14:00.500, the previous run of a schedule for every minute is 09:13:00. From 09:14:01 on, it is 09:14:00. | `computePreviousRunAtMs`            | The callers that we found ask for a time one second later, so nobody sees it.                                    |
| **An empty second text removes the first one.** Joining `A` and an empty text gives an empty text.                                                                       | `concatOptionalTextSegments`        | A test of the project expects this. Two callers join the texts of several plugins, where it loses the first one. |
| **A streamed answer can miss a line break.** After a repeated paragraph inside an unfinished code block, a final line break is missing.                                  | `createDuplicateParagraphProjector` | The next part of the text repairs it.                                                                            |
| **An empty argument of a command disappears.** `a '' b` gives two arguments.                                                                                             | `splitShellArgs`                    | The code has a branch for empty arguments that looks deliberate.                                                 |
| **A distance within the limit is reported as too large.** Between an empty text and `b`, the distance is 1, but with the limit 3 the result is `null`.                   | `levenshteinDistance`               | The branch looks deliberate.                                                                                     |
| **A negative duration counts as a response time.** A duration of −500 milliseconds gives a shortest time of −500 and a longest one of 0.                                 | `computeLatencyStats`               | Negative durations need a clock that moves back.                                                                 |
| **A delay becomes `NaN` after about 1,000 attempts.** This needs a first delay of 0.                                                                                     | `computeBackoff`                    | No caller in the studied code uses such values.                                                                  |
| **An endless delay becomes no delay.** `Infinity` gives 0.                                                                                                               | `resolveSleepDelayMs`               | It may be meant as a guard. A similar function gives the longest delay.                                          |
| **An error with a blank code loses its error number.** If the code is a space and the error number is −2, the result is an empty text.                                   | `extractErrorCodeOrErrno`           | Such codes may never occur.                                                                                      |
| **A count of 999.7 tokens is shown as 1000.**                                                                                                                            | `formatCompactTokenCount`           | Token counts are whole numbers.                                                                                  |

## Why coverage stops here

The study selects calculation and text helpers. Some inputs must be finite numbers or positions inside a string. The check reads substitute declarations in `.verify.ts` files for modules that would load most of the application. A declaration that only names a type provides no facts about its fields. Nested callbacks in `mapNestedStrings` ([#491](https://github.com/bhouston/verifyscript/issues/491)) and computed lookup tables in `isKnownTransportErrorCode` ([#2785](https://github.com/bhouston/verifyscript/issues/2785)) limit further coverage.
