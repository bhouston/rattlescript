---
title: Formal Verification of tanstack-router-ga4
sidebar_label: tanstack-router-ga4
---

# Formal Verification of tanstack-router-ga4

[tanstack-router-ga4](https://github.com/bhouston/tanstack-router-ga4) connects TanStack Router to Google Analytics 4 and sends a page view when a visitor navigates to a different pathname. We verified contracts on **5 of 11 functions** and found that page views could reach a previous analytics stream.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 5 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    4 |                 1 |                 3 |              0 |     1 |         1 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/tanstack-router-ga4.git
cd tanstack-router-ga4
pnpm install --frozen-lockfile
pnpm verify
```

The repository’s [CI checks](https://github.com/bhouston/tanstack-router-ga4/pull/114) run this command on pull requests and verify 5 functions.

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

The contracts check event construction, duplicate detection and loader URLs. They leave the React effects and delivery to the external analytics service unchecked. The local tests use mocks and send no analytics events to Google.

Five of the six other functions are React components and hooks. VerifyScript checks the calculations that they use as functions of their own. It can also check `getGtag`, which creates the queue of events, in a project without the types of TanStack Router.

The table lists all 6 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                  | Functions | Example              | Issue                                                                                                           |
| ------------------------------------------------------------------------------------------- | --------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| React components, which return JSX with components and properties                           | 3         | `GoogleAnalytics`    | [By design](../supported/files.md#jsx)                                                                          |
| Hooks, which call functions of React without a contract. One returns an object of functions | 2         | `useGoogleAnalytics` | [By design](../contracts.md#contracts-of-packages), [#491](https://github.com/bhouston/verifyscript/issues/491) |
| A type of `Window` to which the router adds a member that is named by a constant            | 1         | `getGtag`            | [#2950](https://github.com/bhouston/verifyscript/issues/2950)                                                   |

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/tanstack-router-ga4`.

The contracts ([#100](https://github.com/bhouston/tanstack-router-ga4/pull/100/files), [#104](https://github.com/bhouston/tanstack-router-ga4/pull/104)) put 16 postconditions on `isDuplicatePageView`, `pageViewParams`, `isGtagLoader` and `loaderUrl`.

The [source contracts](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/tanstack-router-ga4/src/lib/pageView.ts) require the loader URL to be longer than the measurement ID and check the exact query string for an empty ID.

## Scope

The total counts the functions in `packages/tanstack-router-ga4/src`. It leaves out callbacks and functions inside other functions, such as the commands that `useGoogleAnalytics` returns.

The fallback `gtag` appends its arguments to the queue, so the queue is nonempty on return. The review flags one use outside verified code, where the library assigns [`gtag`](https://github.com/bhouston/tanstack-router-ga4/blob/main/packages/tanstack-router-ga4/src/lib/getGtag.ts#L30) to `window.gtag`. The proof does not establish that the browser invokes it.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 5 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 4 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
