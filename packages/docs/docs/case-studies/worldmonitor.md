---
title: Formal Verification of World Monitor
sidebar_label: World Monitor
---

# Formal Verification of World Monitor

[World Monitor](https://github.com/koala73/worldmonitor) is a dashboard that shows news, markets and infrastructure on a live map. We previously verified contracts on **314 of 3,581 functions and methods** in its shared code and utilities. We found 10 bugs. For example, in a brief with several bold words, the bold and the plain text change places.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 314 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  171 |               122 |                24 |              7 |   241 |        21 |      21 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/worldmonitor.git
cd worldmonitor
npm ci --ignore-scripts
npm run verify
```

The batch review reproduced 293 of the 314 contract proofs and left 21 unmatched.

## Example contract

`wrapLon` in [`map-point-offset.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-contracts/src/utils/map-point-offset.ts) brings a longitude into the range of a map after it was moved. The contract says that the result is always in this range and that good values stay as they are.

```ts
/**
 * @requires -1000000 <= lon && lon <= 1000000
 * @ensures inRange: -180 <= result && result < 180
 * @ensures goodValueIsKept: implies(lon === 0 || lon === -180 || lon === 90, result === lon)
 */
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
```

## Bugs found

| Bug                                                                                                                                                                                                                               | Affected                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bold words of a brief change places with the rest.** In a line that begins and ends with bold text, the words between become bold and the bold words become plain.                                                              | `formatIntelBrief`                                                                                                                                                                                                                  |
| **Tail probabilities of likely events are 0.** The probability of at least one success in 400 trials at 90% is almost 1, but the result is 0.                                                                                     | `binomialTailAtLeast`, `poissonTailAtLeast`                                                                                                                                                                                         |
| **A name inside another word counts as a mention.** “Bank holds rates” counts as a headline about Boeing, because “Bank” contains the alias “BA”.                                                                                 | `entityAppearsInTitle`                                                                                                                                                                                                              |
| **A section heading with `&` is not a heading.** `WHAT THIS MEANS FOR TRINIDAD & TOBAGO` becomes an ordinary paragraph.                                                                                                           | `formatIntelBrief`                                                                                                                                                                                                                  |
| **A line of a brief loses its minus sign.** `-3.2% growth` becomes the list item `3.2% growth`.                                                                                                                                   | `formatIntelBrief`                                                                                                                                                                                                                  |
| **The publisher stays in a headline if its name contains `İ`.** `Bridge opens - İstanbul Haber` keeps its suffix, while `Bridge opens - Ankara Haber` loses it.                                                                   | `withoutOwnSourceSuffix`, `headlineWithoutPublisher`                                                                                                                                                                                |
| **One place has two cache keys.** The longitudes 0.0002 and -0.0002 give `0.000` and `-0.000`. This happens within about 50 meters of the equator and the prime meridian.                                                         | `geocodeCacheCell`, `geocodeCacheKey`                                                                                                                                                                                               |
| **Shortened titles are longer than their limit.** A title of 161 characters is cut to 162 characters, and the limit is 160.                                                                                                       | `normalizeInsightSource`                                                                                                                                                                                                            |
| **Names of built-in object members count as entries of a table.** `&constructor;` in a text becomes `function Object() { [native code] }`. The other functions return a function instead of nothing. This needs an unusual input. | `decodeHtmlEntities`, `toIso2`, `timezoneToRegion`, `scriptClassFor`, `sourceListToAuthority`, `orbitalWatchAccess`, `variantForHost`, `getCiiCountryWeight`, `getHotspotCountries`, `getCountryForecastMacroRegion`, `greetingKey` |
| **The tag `zh-yue-HK` selects Simplified Chinese.** The language part `yue` is read as the region. `zh-HK` selects Traditional Chinese. Most browsers write `yue-HK` instead.                                                     | `resolveLanguageTag`                                                                                                                                                                                                                |

### Bold words of a brief change places with the rest

**The contract.** `**word**` makes a word bold. A line that is bold as a whole loses its marks, because the page formats such lines itself.

**The error.** The line begins and ends with bold text, but its middle is plain.

```ts
formatIntelBrief('**Alpha** beats **Beta**');
// <div class="brief-para">Alpha<strong> beats </strong>Beta</div>
```

`unwrapBriefEmphasisLine` in [`format-intel-brief.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-contracts/src/utils/format-intel-brief.ts) removes the first and the last `**` of the line, although they belong to two different words. The two marks that remain enclose the text between them.

**The correct behavior.** `<strong>Alpha</strong> beats <strong>Beta</strong>`.

### Tail probabilities of likely events are 0

**The contract.** `binomialTailAtLeast(n, k, p)` is the probability of at least `k` successes in `n` trials. `poissonTailAtLeast(k, mean)` is the probability of at least `k` events.

**The error.** Both functions add up terms and start with a power that is too small for a number.

```ts
binomialTailAtLeast(400, 360, 0.9); // 0.542
binomialTailAtLeast(400, 1, 0.9); // 0
poissonTailAtLeast(1, 700); // 1
poissonTailAtLeast(1, 1000); // 0
```

The first term in [`company-monitoring-evaluation.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-contracts/shared/company-monitoring-evaluation.ts) is rounded to 0, and every later term is a multiple of it. The confidence bounds of the same file call both functions only where the start is large enough, so their results are correct.

**The correct behavior.** Almost 1 for both, for example by calculating with logarithms.

### A name inside another word counts as a mention

**The contract.** The comment on the function says: “This ensures we only show headlines that are actually ABOUT the entity”.

**The error.** The function looks for the characters of each alias anywhere in the title.

```ts
entityAppearsInTitle('BA', 'Bank holds rates', index); // true, Boeing
entityAppearsInTitle('AAPL', 'Pineapple prices fall', index); // true, Apple
```

The search for mentions in the same project requires whole words. Here, [`analysis-focal-points.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-contracts/shared/analysis-focal-points.ts) uses `includes`.

**The correct behavior.** `false` for both.

### A section heading with `&` is not a heading

**The contract.** The brief has a section `WHAT THIS MEANS FOR` with the name of the country in capital letters. The function formats a line in capital letters as a heading.

**The error.** The function replaces `&` by `&amp;` before it looks for capital letters, and `amp` is in small letters.

```ts
formatIntelBrief('WHAT THIS MEANS FOR TRINIDAD & TOBAGO');
// <div class="brief-para">WHAT THIS MEANS FOR TRINIDAD &amp; TOBAGO</div>
```

**The correct behavior.** A `brief-section-header`, as for a country without `&` in its name.

### The publisher stays in a headline if its name contains `İ`

**The contract.** A headline of a news feed often ends with `-` and the name of its publisher. The functions remove this suffix, without regard to capital letters.

**The error.** The capital `İ` of Turkish becomes two characters in small letters, so the two names have different lengths.

```ts
withoutOwnSourceSuffix('Bridge opens - İstanbul Haber', 'İstanbul Haber');
// "Bridge opens - İstanbul Haber"
```

Another file of the project, [`country-headline-match.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-contracts/shared/country-headline-match.ts), handles this letter on purpose.

**The correct behavior.** `"Bridge opens"`.

## Suspected bugs

| Suspected bug                                                                                                                                   | Affected                    | Why we are not sure                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------- |
| **Negative prices put the minus sign after the currency.** `formatPrice(-1234.5)` gives `$-1,234.50`, and `formatPrice(1234.5)` gives `$1,235`. | `formatPrice`               | Negative prices are rare.                                               |
| **A tiny loss shows as `-0.00%`.**                                                                                                              | `formatChange`              | The sign may be meant to show the direction.                            |
| **The stock exchange is closed on June 18, 2021.** The holiday of June 19 was first observed by the exchange in 2022.                           | `getUsEquitySessionAt`      | The function may be meant only for current dates.                       |
| **The history of a score holds 49 entries.** The limit is 48.                                                                                   | `computeEscalationScore`    | The limit is applied before the new entry is added, perhaps on purpose. |
| **An audit accepts `2026-13-45` as a date.**                                                                                                    | `isAccuracyAudit`           | The check may be meant only as a rough one.                             |
| **A story without a source tier gets the best score.** `null` counts as tier 1.                                                                 | `computeCredibilityScore`   | We found no caller that passes `null`.                                  |
| **“White paper” counts as news about a strike.** The word “hit” is found inside “White”.                                                        | `calculateCorrelationBonus` | The words are a rough estimate, and the bonus is small.                 |

## Why coverage stops here

Almost half of the unverified functions are callbacks or are defined inside another function. After that, imports stop the most code: one JSON data file or one type error in a package stops every function of the files that reach it, including simple calculations.

The table lists all 3,267 functions that are not verified. Each counts once, under the first message that VerifyScript gives for it, and many have more than one blocker.

| Limitation                                                                                                                  | Functions | Example                      | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks. A callback is checked only as a part of the function around it            | 1,493     | `afterPaint`                 | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Every function in a file that imports a JSON data file, also through other files                                            | 264       | `corroborationLabel`         | [#2202](https://github.com/bhouston/verifyscript/issues/2202)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Every function in a file that reaches the types of the sign-in package `@clerk/clerk-js`, which contain a type error        | 196       | `isStateOnCooldown`          | [#2203](https://github.com/bhouston/verifyscript/issues/2203)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Elements of the page, requests, URLs, browser storage and functions of Node                                                 | 192       | `externalLink`               | [#2448](https://github.com/bhouston/verifyscript/issues/2448), [#2706](https://github.com/bhouston/verifyscript/issues/2706), [#2592](https://github.com/bhouston/verifyscript/issues/2592), [#2710](https://github.com/bhouston/verifyscript/issues/2710), [#2245](https://github.com/bhouston/verifyscript/issues/2245), [#3154](https://github.com/bhouston/verifyscript/issues/3154)                                                                                                                                                                                              |
| Type errors in JavaScript files, most of which have their types in a `.d.ts` file, and in the files that import such types  | 179       | `matchesPublisherCandidate`  | [#3155](https://github.com/bhouston/verifyscript/issues/3155), [#3156](https://github.com/bhouston/verifyscript/issues/3156)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Lists and tables that are calculated when the file loads, and module variables that change                                  | 149       | `sourceChipLabel`            | [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2686](https://github.com/bhouston/verifyscript/issues/2686), [#2621](https://github.com/bhouston/verifyscript/issues/2621), [#2843](https://github.com/bhouston/verifyscript/issues/2843), [#2553](https://github.com/bhouston/verifyscript/issues/2553), [#2623](https://github.com/bhouston/verifyscript/issues/2623), [#2967](https://github.com/bhouston/verifyscript/issues/2967)                                                                                                                               |
| Lists of objects or of lists: `flatMap`, `sort`, spreads, named callbacks, iterators and results                            | 125       | `entityCode`                 | [#2636](https://github.com/bhouston/verifyscript/issues/2636), [#2637](https://github.com/bhouston/verifyscript/issues/2637), [#2764](https://github.com/bhouston/verifyscript/issues/2764), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2650](https://github.com/bhouston/verifyscript/issues/2650), [#2769](https://github.com/bhouston/verifyscript/issues/2769)                                                                                                                               |
| Values of the type `unknown`, optional records, unions of records, and objects with functions                               | 108       | `cloneValue`                 | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2951](https://github.com/bhouston/verifyscript/issues/2951), [#2573](https://github.com/bhouston/verifyscript/issues/2573), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2434](https://github.com/bhouston/verifyscript/issues/2434)                                                                                                                                                                                              |
| Functions that are written inside an object, a list or the argument of a call                                               | 101       | `tokenizer`                  | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Records with calculated keys, `Object.entries` and JSON                                                                     | 66        | `applyMigrationChain`        | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2807](https://github.com/bhouston/verifyscript/issues/2807), [#2857](https://github.com/bhouston/verifyscript/issues/2857), [#2645](https://github.com/bhouston/verifyscript/issues/2645)                                                                                                                                                                                              |
| Regular expressions with word boundaries, the flag `u`, lookarounds, calculated replacements or `matchAll`                  | 57        | `escapeRegExp`               | [#2239](https://github.com/bhouston/verifyscript/issues/2239), [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2417](https://github.com/bhouston/verifyscript/issues/2417), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2622](https://github.com/bhouston/verifyscript/issues/2622), [#2796](https://github.com/bhouston/verifyscript/issues/2796) |
| Functions that call a function parameter                                                                                    | 48        | `scheduleYield`              | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A `Map` or `Set` that holds lists or records, is changed as a parameter, or is a result                                     | 41        | `longestBacktickRun`         | [#2560](https://github.com/bhouston/verifyscript/issues/2560), [#2561](https://github.com/bhouston/verifyscript/issues/2561), [#2562](https://github.com/bhouston/verifyscript/issues/2562), [#2631](https://github.com/bhouston/verifyscript/issues/2631), [#2632](https://github.com/bhouston/verifyscript/issues/2632), [#2559](https://github.com/bhouston/verifyscript/issues/2559)                                                                                                                                                                                              |
| Default values that call a function or read a constant with an object                                                       | 29        | `placeTimeZone`              | [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2921](https://github.com/bhouston/verifyscript/issues/2921)                                                                                                                                                                                                                                                                                                                            |
| Other forms, such as types that depend on a read by index, a caught value, bits of a `bigint` and patterns with two sources | 28        | `hashString`                 | [#3097](https://github.com/bhouston/verifyscript/issues/3097), [#2719](https://github.com/bhouston/verifyscript/issues/2719), [#2578](https://github.com/bhouston/verifyscript/issues/2578), [#2543](https://github.com/bhouston/verifyscript/issues/2543), [#2579](https://github.com/bhouston/verifyscript/issues/2579), [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#2577](https://github.com/bhouston/verifyscript/issues/2577), [#2734](https://github.com/bhouston/verifyscript/issues/2734)                                                                |
| Dates and numbers as text, comparison of texts by language, and characters from their numbers                               | 22        | `toFlagEmoji`                | [#2590](https://github.com/bhouston/verifyscript/issues/2590), [#2522](https://github.com/bhouston/verifyscript/issues/2522), [#2935](https://github.com/bhouston/verifyscript/issues/2935), [#2803](https://github.com/bhouston/verifyscript/issues/2803), [#2888](https://github.com/bhouston/verifyscript/issues/2888), [#2544](https://github.com/bhouston/verifyscript/issues/2544), [#2461](https://github.com/bhouston/verifyscript/issues/2461), [#2433](https://github.com/bhouston/verifyscript/issues/2433)                                                                |
| Calls of a function that always throws an error                                                                             | 21        | `nonNegativeInteger`         | [#2593](https://github.com/bhouston/verifyscript/issues/2593), [#2459](https://github.com/bhouston/verifyscript/issues/2459), [#3099](https://github.com/bhouston/verifyscript/issues/3099)                                                                                                                                                                                                                                                                                                                                                                                           |
| Async functions with records, functions or promises                                                                         | 20        | `copyText`                   | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600), [#2652](https://github.com/bhouston/verifyscript/issues/2652)                                                                                                                                                                                                                                                                                                                            |
| Methods of a class with parameter properties, and methods that keep functions in a list                                     | 20        | `OverlayHistoryManager.open` | [On purpose](../unsupported.md#parameter-properties)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Functions that only call one of the functions above                                                                         | 83        | `inlineCode`                 |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Loops and calculations without a proof within the limits, among them a loop without a condition                             | 19        | `headingToCompass`           | [#2989](https://github.com/bhouston/verifyscript/issues/2989), [#2914](https://github.com/bhouston/verifyscript/issues/2914)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Functions without a useful statement that verifies                                                                          | 6         | `addLocalDays`               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Other limitations made us rewrite code or drop a claim:

- The contents of a `Set` that is built from a list are unknown ([#2686](https://github.com/bhouston/verifyscript/issues/2686)). The branch searches the frozen list instead.
- A default value cannot be `Date.now()` ([#2447](https://github.com/bhouston/verifyscript/issues/2447)). The branch makes the parameter optional and reads the time in the function.
- A comment in a JavaScript file cannot contain a path such as `@/services` at the start of a line ([#3156](https://github.com/bhouston/verifyscript/issues/3156)).

## Scope

World Monitor has more functions than one study covers, so we chose the folders with the most calculation and parsing: `src/utils`, `src/shared` and `shared`. We worked through every function there. The rest of the project was not studied, including the services, the server, the components, the scripts and the generated code. 34 files in `shared` only pass on the exports of `scripts/shared`, which is not part of the total.

The contracts cover scores, distances, coordinates, time windows, evidence badges, cache keys, languages, limits of texts and the validation of input.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 29 of the 314 contracts allow only one result, and 5 of these repeat the body. 240 allow more than one, because they state only part of the behavior. The review gives no answer for the other 45.

The branch rewrites some code so that VerifyScript can check it:

- Constant lists, tables and regular expressions are frozen, and a search in a `Set` of names becomes a search in the frozen list.
- `Date.parse(text)` becomes `new Date(text).getTime()`, and a default value of `Date.now()` becomes an optional parameter.
- Some values and results get a name before they are used, one parameter has a new name, and one result has a named type.
- One `find` and one `every` are written out, and the prefixes of desktop clients are two constants.
- JavaScript files have types in their comments, and two files import types from the declaration file.

`verifyscript-types/runtime.d.ts` stands in for the application runtime, which one checked file imports. No verified function calls it.

We ran the project's tests that belong to the chosen folders: 7,433 tests with Node and 877 for the page. The results are the same before and after the changes. One test fails in both cases, because it compares generated files that are out of date. The branch also checks more functions with generated inputs, which are samples and not a proof.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 293 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 171 core proofs conditional. Adding the URL-state module brought the Clerk declaration error into the check and stopped the whole group. The study leaves that module outside the verification config. See [#2203](https://github.com/bhouston/verifyscript/issues/2203). See [how to interpret these checks](index.md#comparing-check-settings).
