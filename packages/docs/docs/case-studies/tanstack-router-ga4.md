---
title: Verifying tanstack-router-ga4 with VerifyScript
sidebar_label: tanstack-router-ga4
---

# Verifying tanstack-router-ga4 with VerifyScript

[tanstack-router-ga4](https://github.com/bhouston/tanstack-router-ga4) connects TanStack Router to Google Analytics 4 and sends a page view when a visitor navigates to a different pathname. We verified contracts on **4 of 11 functions** and found that page views could reach a previous analytics stream.

## Bugs found

| Bug                                                                                                              | Affected          |
| ---------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Page views do not name the active stream.** After the measurement ID changes, they can reach the previous one. | `GoogleAnalytics` |
| **The Google script is not loaded.** An unrelated script whose URL mentions it is taken for the loader.          | `GoogleAnalytics` |
| **An ID with `&` or `#` adds parameters to the script URL.** Real IDs do not contain these characters.           | `GoogleAnalytics` |

### Page views reach a previous analytics stream

**The contract.** Each automatic page view must target the active measurement ID. The verified event builder [`pageViewParams`](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/tanstack-router-ga4/src/lib/pageView.ts) ensures it.

```ts
/**
 * @ensures result.send_to === measurementId
 */
```

**The error.** Configure stream A, switch to stream B and navigate. The automatic event omitted `send_to`, which left previously configured destinations in the [default group](https://developers.google.com/tag-platform/gtagjs/routing). An unrelated script mentioning the loader URL in a query parameter could also prevent the real loader from starting.

**The correct behavior.** The automatic page view goes to B explicitly. The loader check matches the actual loader URL and encodes the ID as one query value. The [tests and contracts](https://github.com/bhouston/tanstack-router-ga4/pull/98/files) check the event object and the calls made by the integration.

## Example contract

The loader detector `isGtagLoader` accepts the exact script URL, a query or a fragment. This clause covers every fragment, including the empty one.

```ts
/**
 * @ensures !src.startsWith(loader + '#') || result
 */
```

Three temporary changes to the implementation each fail the contracts:

| Change                                  | Result                               |
| --------------------------------------- | ------------------------------------ |
| Stop recognizing fragments              | Failed for `/gtag/js#`               |
| Append `A` to the measurement ID        | Failed for ID `-`, which became `-A` |
| Accept every URL with the loader prefix | Failed for `/gtag/jsA`               |

The ID check requires the exact URL for nonempty IDs made of ASCII letters, digits, underscores and hyphens. For other IDs, the contract rules out raw `&`, `#` and `+` characters on a normal return. A mocked component test also checks that a literal plus becomes `%2B`.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/tanstack-router-ga4`. GitHub Actions checks pull requests.

The contracts ([#100](https://github.com/bhouston/tanstack-router-ga4/pull/100/files), [#104](https://github.com/bhouston/tanstack-router-ga4/pull/104)) put 16 postconditions on `isDuplicatePageView`, `pageViewParams`, `isGtagLoader` and `loaderUrl`.

The [study contracts](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/tanstack-router-ga4/src/lib/pageView.ts) require the loader URL to be longer than the measurement ID and check the exact query string for an empty ID.

## Run it yourself

```sh
git clone https://github.com/bhouston/tanstack-router-ga4.git
cd tanstack-router-ga4
pnpm install --frozen-lockfile
pnpm verify
```

The check verifies 4 functions. Last checked with VerifyScript 0.0.21.

## Limits to further coverage

The contracts check event construction, duplicate detection and loader URLs. They leave the React effects and delivery to the external analytics service unchecked. The local tests use mocks and send no analytics events to Google. Reading the optional analytics function from the browser window blocks verification of the call site ([#1413](https://github.com/bhouston/verifyscript/issues/1413)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 2 of the 4 contracts allow only one result for each permitted input. The review gives no answer for the other 2.
