---
title: Verifying tanstack-router-ga4 with VerifyScript
sidebar_label: tanstack-router-ga4
---

# Verifying tanstack-router-ga4 with VerifyScript

[tanstack-router-ga4](https://github.com/bhouston/tanstack-router-ga4) connects TanStack Router to Google Analytics 4. It sends a page view when a visitor navigates between routes in a single-page application.

We added and verified contracts on **4 of 11 functions**.

## How it was integrated

We wrote the contracts in JSDoc and installed `verifyscript` as a development dependency. The `verify` script runs `vsc` against `packages/tanstack-router-ga4`. GitHub Actions checks pull requests.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

See the [contract changes](https://github.com/bhouston/tanstack-router-ga4/pull/100/files) for the implementation.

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

The contracts cover the event and loader URL. Delivery depends on the external analytics service.
