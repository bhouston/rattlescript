---
title: Verifying tanstack-router-ga4 with VerifyScript
sidebar_label: tanstack-router-ga4
---

# Verifying tanstack-router-ga4 with VerifyScript

[tanstack-router-ga4](https://github.com/bhouston/tanstack-router-ga4) connects TanStack Router to Google Analytics 4. It sends a page view when a visitor navigates to a different pathname. As [documented](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/docs/docs/behavior-and-consent.md), changing only the query string or fragment does not trigger another view.

We added and verified contracts on **4 of 11 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/tanstack-router-ga4`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

The pinned VerifyScript 0.0.19 and [8532e430](https://github.com/bhouston/verifyscript/commit/8532e430) both verified `isDuplicatePageView`, `pageViewParams`, `isGtagLoader` and `loaderUrl`. The [earlier contracts](https://github.com/bhouston/tanstack-router-ga4/pull/100/files) covered 13 postconditions. [PR #104](https://github.com/bhouston/tanstack-router-ga4/pull/104) raised that to 16 without changing the implementation.

## Checking the loader URL

The loader detector accepts the exact script URL, a query or a fragment. The earlier contract allowed the detector to reject an existing script whose URL ended in `#`. This clause covers every fragment, including the empty one.

```ts
/**
 * @ensures !src.startsWith(loader + '#') || result
 */
```

We tried three temporary changes. Both verifier versions gave the same results.

| Change                                  | Earlier contract | Strengthened contract                |
| --------------------------------------- | ---------------- | ------------------------------------ |
| Stop recognizing fragments              | Passed           | Failed for `/gtag/js#`               |
| Append `A` to the measurement ID        | Passed           | Failed for ID `-`, which became `-A` |
| Accept every URL with the loader prefix | Failed           | Failed for `/gtag/jsA`               |

The ID check requires the exact URL for nonempty IDs made of ASCII letters, digits, underscores and hyphens. For other IDs, the contract rules out raw `&`, `#` and `+` characters on a normal return. A mocked component test also checks that a literal plus becomes `%2B`.

## Bugs found

**Contract.** [`pageViewParams`](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/tanstack-router-ga4/src/lib/pageView.ts)

Each automatic page view must target the active measurement ID. The verified event builder ensures `result.send_to === measurementId`.

```ts
/**
 * @ensures result.send_to === measurementId
 */
```

**Error.** Configure stream A, switch to stream B and navigate. The automatic event omitted `send_to`, which left previously configured destinations in the [default group](https://developers.google.com/tag-platform/gtagjs/routing). An unrelated script mentioning the loader URL in a query parameter could also prevent the real loader from starting.

**Correction.** Send the automatic page view to B explicitly. Match the actual loader URL and encode the ID as one query value. The [tests and contracts](https://github.com/bhouston/tanstack-router-ga4/pull/98/files) check the event object and the calls made by the integration.

## Limits to further coverage

The contracts check event construction, duplicate detection and loader URLs. They leave the React effects and delivery to the external analytics service unchecked. The local tests use mocks and send no analytics events to Google.
