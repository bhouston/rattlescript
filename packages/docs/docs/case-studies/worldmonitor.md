---
title: Formal Verification of World Monitor
sidebar_label: World Monitor
---

# Formal Verification of World Monitor

[World Monitor](https://github.com/koala73/worldmonitor) is a dashboard that shows news, markets and infrastructure on a live map. We used VerifyScript to formally check contracts on **314 functions and methods** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/worldmonitor.git
cd worldmonitor
npm ci --ignore-scripts
npm run verify
```

## Example contract

`wrapLon` in [`map-point-offset.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-case-study/src/utils/map-point-offset.ts) brings a longitude into the range of a map after it was moved. The contract says that the result is always in this range and that good values stay as they are.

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

`unwrapBriefEmphasisLine` in [`format-intel-brief.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-case-study/src/utils/format-intel-brief.ts) removes the first and the last `**` of the line, although they belong to two different words. The two marks that remain enclose the text between them.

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

The first term in [`company-monitoring-evaluation.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-case-study/shared/company-monitoring-evaluation.ts) is rounded to 0, and every later term is a multiple of it. The confidence bounds of the same file call both functions only where the start is large enough, so their results are correct.

**The correct behavior.** Almost 1 for both, for example by calculating with logarithms.

### A name inside another word counts as a mention

**The contract.** The comment on the function says: “This ensures we only show headlines that are actually ABOUT the entity”.

**The error.** The function looks for the characters of each alias anywhere in the title.

```ts
entityAppearsInTitle('BA', 'Bank holds rates', index); // true, Boeing
entityAppearsInTitle('AAPL', 'Pineapple prices fall', index); // true, Apple
```

The search for mentions in the same project requires whole words. Here, [`analysis-focal-points.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-case-study/shared/analysis-focal-points.ts) uses `includes`.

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

Another file of the project, [`country-headline-match.ts`](https://github.com/bhouston/worldmonitor/blob/verifyscript-case-study/shared/country-headline-match.ts), handles this letter on purpose.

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

The command reports 255 verified declarations and 58 diagnostics. Other modules can change exported data such as `TIME_RANGE_MS`. The checker cannot assume its values stay constant, which also blocks callers of `timeRangeCutoff`.

The reported failure for `normalizeMcpClientName` relies on identical ASCII strings giving different lowercase results. JavaScript cannot reproduce that model ([#4344](https://github.com/bhouston/verifyscript/issues/4344)).

The study covers `src/utils`, `src/shared` and `shared`. Browser behavior such as the scheduling of `afterPaint` ([#491](https://github.com/bhouston/verifyscript/issues/491)) and storage access in `externalLink` ([#3154](https://github.com/bhouston/verifyscript/issues/3154)) falls outside the calculation proofs. `sourceChipLabel` also uses tables assembled during module initialization ([#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2843](https://github.com/bhouston/verifyscript/issues/2843)).
