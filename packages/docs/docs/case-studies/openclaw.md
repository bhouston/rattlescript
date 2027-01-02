---
title: Formal Verification of OpenClaw
sidebar_label: OpenClaw
---

# Formal Verification of OpenClaw

[OpenClaw](https://github.com/openclaw/openclaw) is a personal AI assistant that answers in many chat apps. We previously verified contracts on **250 of 2,533 functions and methods** for its schedules, session costs and shared helpers and found that a cache hit rate of 57% is shown as 56.99%, and that streamed answers lose words or keep text that the finished answer removes.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 250 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  115 |                63 |                34 |             17 |   119 |         8 |      72 |

## Run it yourself

```sh
git clone --depth 1 --filter=blob:none --branch verifyscript-contracts https://github.com/bhouston/openclaw.git
cd openclaw
pnpm install --frozen-lockfile
pnpm verify:contracts
```

The batch review reproduced 178 of the 250 contract proofs and left 72 unmatched.

## Example contract

[`avoidTrailingHighSurrogateBreak`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/packages/normalization-core/src/utf16-slice.ts) moves the end of a piece of text if it would cut an emoji in half. The contract says that the end moves by at most one, that a piece with some text does not become empty, and that the new end does not split a pair of code units. Code that splits a long text in a loop needs the second claim to end.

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

We could write no honest contract for this case. [`prompt-cache-hit-rate.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/src/shared/prompt-cache-hit-rate.ts) holds the function.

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

Someone who follows the parts sees ``Write ` to send audio.`` The fast path in [`directive-tags-stream.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/src/utils/directive-tags-stream.ts) returns its input if the new text needs no change. It does not check whether the previous text did.

**The correct behavior.** The second part is ``[[audio_as_voice]]` to send audio.``

### A streamed answer keeps reasoning that the finished answer removes

**The contract.** The same as above: a text that replaces the previous one has the part `null`.

**The error.** Everything before the last `</think>` is reasoning, so the finished text is `Done.`

```ts
const answer = createTextProjection([reasoningTagTextFilter({ mode: 'strict', scope: 'all', recoverUnclosed: false })]);
answer.append('Idea one.</think>Idea `two`.\n\n</think>'); // text: "Idea `two`.\n\n"
answer.append('Done.'); // text: "Done.", delta: "Done."
```

Adding the parts gives ``Idea `two`.`` and then `Done.` The filters that `assistantVisibleTextFilters` returns for delivery behave in the same way. The error is in the [streaming helpers](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/src/shared/text/text-projection.ts), and it needs code in the text.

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

`toOpenAiResponsesUsage` in the same file, [`usage.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/src/agents/usage.ts), adds the written tokens and gives 100.

**The correct behavior.** `prompt_tokens` is 100, the number that the provider sent.

### Almost a billion tokens are shown as 1000.0m

**The contract.** The number before a unit is less than 1,000. The function already moves 999,960 tokens on to `1.0m`.

**The error.** The unit is chosen before the number is rounded.

```ts
formatCompactTokenCount(999_960_000, { maxUnit: 'billion' }); // "1000.0m"
```

**The correct behavior.** `1.0B`. The function is in [`format.ts`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/packages/normalization-core/src/format.ts).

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

Most of this code reads messages, sessions and settings from other programs. It takes values of the type `unknown`, keeps them in dictionaries and lists, and passes functions around. VerifyScript checks the calculations and small text functions below that level. Support for inferred results, for lists of unions and for dictionaries would extend coverage the most.

Imports stop many files as a whole. 345 of the functions below are in a file that imports types from most of the application, a package of the same repository, or a package whose types VerifyScript refuses. For some of these files, the branch has a small file with the needed types, which only the check reads. For the others, that leaves out types that the functions need.

The table lists all 2,283 functions that are not verified. Each counts once, under the first message that VerifyScript reports for it with a contract. Callbacks and local functions without a message of their own count with the function around them. The last three rows are not limits of the language: these functions call a function from another row, need more than the solver decides, or have no claim that says more than their code.

| Limitation                                                                                                                                                                 | Functions | Example                                | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Results without a written type that are an object or a list, and parameters with an intersection type or a type calculated from another one                                | 266       | `formatGoalUsage`                      | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2641](https://github.com/bhouston/verifyscript/issues/2641), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2787](https://github.com/bhouston/verifyscript/issues/2787)                                                                                                                            |
| Files that import types from most of the application. A class in there puts its new objects in a list of its module, and the check of its constructor does not end         | 248       | `captureChannelReadAuthority`          | [#3399](https://github.com/bhouston/verifyscript/issues/3399)                                                                                                                                                                                                                                                                                                                                                                                        |
| Lists of lists, of unions or of values of the type `unknown`, and lists inside objects that the function creates                                                           | 175       | `compareUsageOverviewSessions`         | [#2638](https://github.com/bhouston/verifyscript/issues/2638), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2673](https://github.com/bhouston/verifyscript/issues/2673), [#2680](https://github.com/bhouston/verifyscript/issues/2680), [#2980](https://github.com/bhouston/verifyscript/issues/2980), [#2992](https://github.com/bhouston/verifyscript/issues/2992)                                                             |
| Functions that call a function parameter that can change something, or that return or store a local function                                                               | 141       | `mapNestedStrings`                     | [#491](https://github.com/bhouston/verifyscript/issues/491), [#3142](https://github.com/bhouston/verifyscript/issues/3142)                                                                                                                                                                                                                                                                                                                           |
| Module constants that hold a table, a list or a calculated value                                                                                                           | 113       | `isKnownTransportErrorCode`            | [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#3201](https://github.com/bhouston/verifyscript/issues/3201). Exported objects that are not frozen are refused on purpose.                                                                                                                                                                                            |
| Results whose type is an intersection                                                                                                                                      | 105       | `readPluginInlineViewBlock`            | [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                                                                                                                                                                                                                                                                                                                                                        |
| Objects used as a dictionary, such as a JSON schema                                                                                                                        | 102       | `normalizeOptionalTrimmedStringRecord` | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2701](https://github.com/bhouston/verifyscript/issues/2701), [#2782](https://github.com/bhouston/verifyscript/issues/2782)                                                                                                                            |
| Regular expressions with the `u` flag, word boundaries or lazy parts, replacements with a function, and regular expressions that keep their position                       | 93        | `stripInlineDirectiveTagsForDisplay`   | [#2239](https://github.com/bhouston/verifyscript/issues/2239), [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2445](https://github.com/bhouston/verifyscript/issues/2445), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2786](https://github.com/bhouston/verifyscript/issues/2786)                                                             |
| Files that import a value from a package of the same repository, if the package is linked in `node_modules` and also listed in the `paths` of the TypeScript configuration | 90        | `resolveSessionMethodScope`            | [#2204](https://github.com/bhouston/verifyscript/issues/2204)                                                                                                                                                                                                                                                                                                                                                                                        |
| Functions in a top-level array, object or call instead of a declaration                                                                                                    | 87        | `formatStateLeaseLoss`                 | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                                                                                        |
| Built-in objects as parameters, such as `AbortSignal`, `Error`, `WeakSet` and streams, and iterables                                                                       | 77        | `createContextualCancellationRelay`    | [#2358](https://github.com/bhouston/verifyscript/issues/2358), [#2592](https://github.com/bhouston/verifyscript/issues/2592), [#2709](https://github.com/bhouston/verifyscript/issues/2709), [#2776](https://github.com/bhouston/verifyscript/issues/2776), [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2888](https://github.com/bhouston/verifyscript/issues/2888)                                                             |
| Functions of Node or another package without a contract, and `JSON.parse` and `JSON.stringify` of any value                                                                | 56        | `resolveNodeVersionManager`            | [#2545](https://github.com/bhouston/verifyscript/issues/2545), [#2591](https://github.com/bhouston/verifyscript/issues/2591), [#2736](https://github.com/bhouston/verifyscript/issues/2736), [#2806](https://github.com/bhouston/verifyscript/issues/2806), [#2807](https://github.com/bhouston/verifyscript/issues/2807), [#2857](https://github.com/bhouston/verifyscript/issues/2857). Other functions without a contract are refused on purpose. |
| Async functions with type parameters, because their values can be promises                                                                                                 | 50        | `runWithAsyncWorkResources`            | On purpose                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Union types that TypeScript infers in another order than the written type                                                                                                  | 50        | `canCronScheduleReachActiveHours`      | [#3097](https://github.com/bhouston/verifyscript/issues/3097)                                                                                                                                                                                                                                                                                                                                                                                        |
| Functions that change an object and return an object, or take a list, a default value or a value of the type `unknown` beside it                                           | 47        | `mergeModelUsage`                      | [#2410](https://github.com/bhouston/verifyscript/issues/2410) (works on the main branch), [#2752](https://github.com/bhouston/verifyscript/issues/2752), [#3008](https://github.com/bhouston/verifyscript/issues/3008)                                                                                                                                                                                                                               |
| Fields of values of the type `unknown`, and optional chaining on a value without a name                                                                                    | 44        | `isAccountEnabled`                     | [#2573](https://github.com/bhouston/verifyscript/issues/2573), [#2698](https://github.com/bhouston/verifyscript/issues/2698), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2951](https://github.com/bhouston/verifyscript/issues/2951)                                                                                                                                                                                           |
| Default values that are a function, a list, a constant object or a call, such as the current time                                                                          | 43        | `resolveBinarySearch`                  | [#2410](https://github.com/bhouston/verifyscript/issues/2410) (works on the main branch), [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2921](https://github.com/bhouston/verifyscript/issues/2921)                                                                                                 |
| Unions of objects inside another object, and nested objects with many or different fields                                                                                  | 42        | `scheduleSummary`                      | [#2411](https://github.com/bhouston/verifyscript/issues/2411) (works on the main branch), [#2633](https://github.com/bhouston/verifyscript/issues/2633), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2666](https://github.com/bhouston/verifyscript/issues/2666)                                                                                                                                                                |
| Maps and sets with objects as keys or values, or created from a list without written types                                                                                 | 40        | `registerListener`                     | [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2631](https://github.com/bhouston/verifyscript/issues/2631), [#2632](https://github.com/bhouston/verifyscript/issues/2632)                                                                                                                                                                                           |
| Async functions that return an object, take a function, or await a value other than a checked call                                                                         | 38        | `settlesWithin`                        | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                                                                                                                                                          |
| Files that import a file that sets `Error.stackTraceLimit`                                                                                                                 | 37        | `countPendingQueueItems`               | Works on the main branch, [#2218](https://github.com/bhouston/verifyscript/issues/2218)                                                                                                                                                                                                                                                                                                                                                              |
| Array callbacks that call another function or are a named function, `forEach`, and `toSorted` with a second key                                                            | 35        | `isConfigPathTruthyWithDefaults`       | [#2240](https://github.com/bhouston/verifyscript/issues/2240), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2672](https://github.com/bhouston/verifyscript/issues/2672), [#2790](https://github.com/bhouston/verifyscript/issues/2790)                                                             |
| A file that stops VerifyScript with a crash, because it converts a part of a split text to a number                                                                        | 18        | `readDarwinNativeIdentity`             | Works on the main branch, [#2274](https://github.com/bhouston/verifyscript/issues/2274)                                                                                                                                                                                                                                                                                                                                                              |
| Classes with parameter properties                                                                                                                                          | 15        | `push`                                 | [On purpose](../unsupported.md#parameter-properties)                                                                                                                                                                                                                                                                                                                                                                                                 |
| Functions that read a module variable with a text, a boolean or an object                                                                                                  | 11        | `resolveTimezone`                      | [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#3143](https://github.com/bhouston/verifyscript/issues/3143)                                                                                                                                                                                                                                                                                                                         |
| A file that imports a package whose types declare a member of the standard library again                                                                                   | 7         | `isUsageCostMemoryFailure`             | [#3400](https://github.com/bhouston/verifyscript/issues/3400)                                                                                                                                                                                                                                                                                                                                                                                        |
| Other constructs, none of which stops more than 7 functions                                                                                                                | 45        | `floorUsd`                             | Many different ones                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Functions that call a function that is not verified, or are inside one                                                                                                     | 167       | `truncateOptionalText`                 | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Functions whose claim or range of integers the solver does not decide, or with a loop without an invariant                                                                 | 32        | `sliceUtf16Safe`                       | Different claims                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Functions without a claim that says more than their code                                                                                                                   | 9         | `htmlPreviewAttribute`                 | Not a limitation                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Scope

The project is large, so we chose the parts with much calculation and text handling: the folders `src/shared`, `src/utils`, `src/infra/format-time`, `packages/normalization-core/src` and `packages/retry/src`, and the files for schedules, session costs and model prices in `src/cron`, `src/infra`, `src/agents`, `src/config` and `src/model-catalog`. The total counts the functions of these folders and files. We did not study the rest, such as the agent, the gateway, the channels, the extensions and the apps.

The contracts cover schedules, active hours, timers, retries, token counts, costs, durations, dates, shortened texts and small checks of settings and messages. Of the 250 contracts, 62 allow only one result for each permitted input, and 19 of these repeat the body. 159 allow more than one result. For the other 29, the review of VerifyScript gives no answer.

49 `@requires` clauses limit the inputs, mostly to finite numbers or to positions inside a text. Code without a contract calls functions with a `@requires` clause in 62 places, and nothing checks these calls. No contract is assumed without a proof.

The branch changes code only in types: some parameters and one result that hold whole numbers have the type `int`, which is another name for `number`. It also adds 18 files with the suffix `.verify.ts`. The check reads their types instead of the ones in the modules next to them, which import most of the application. Most of them only name a type, so a contract cannot use its fields.

We ran the tests of the studied code before and after these changes, with the same results: all 2,354 tests of the unit, utility and cost suites, and 563 of the 567 tests of the shared code. One of the others is skipped. The other 3 cover Windows paths and also fail on macOS without our changes. We did not run the other tests of the project.

[`verifyscript.test.mjs`](https://github.com/bhouston/openclaw/blob/verifyscript-contracts/verifyscript.test.mjs) checks 40 properties with generated inputs, mostly for functions that VerifyScript cannot verify. It finds no failure, which proves nothing.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 178 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 115 core proofs conditional. The singleton registry writes to globalThis through a symbol key. The review reported 49 shadowed-intrinsic diagnostics. Even with the stable-globals option, the direct alias of globalThis remains in the project. See [#4260](https://github.com/bhouston/verifyscript/issues/4260). See [how to interpret these checks](index.md#comparing-check-settings).
