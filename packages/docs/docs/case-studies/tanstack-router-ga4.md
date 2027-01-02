---
title: Formal Verification of tanstack-router-ga4
sidebar_label: tanstack-router-ga4
---

# Formal Verification of tanstack-router-ga4

[tanstack-router-ga4](https://github.com/bhouston/tanstack-router-ga4) connects TanStack Router to Google Analytics 4 and sends a page view when a visitor navigates to a different pathname. We used VerifyScript to formally check contracts on **5 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/tanstack-router-ga4.git
cd tanstack-router-ga4
pnpm install --frozen-lockfile
pnpm verify
```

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

## Why coverage stops here

React effects and delivery to the analytics service lie outside the proofs. The `useGoogleAnalytics` hook installs callbacks that depend on the component lifecycle ([#491](https://github.com/bhouston/verifyscript/issues/491)). The fallback `gtag` appends arguments to a queue, so its caller must account for that state.
