# Growing meaningful verification coverage

Our goal is to prove useful behavior on more existing functions while preserving soundness and the guarantees already in use. The primary measure for expansion work is **additional reviewed caller proofs per engineer-day on a held-out set**. Track proof losses, failed checks, timeouts, supporting assumptions and engineering cost alongside it. Correctness fixes take priority regardless of their immediate coverage effect.

## Why change how we choose work?

In [three refreshed studies](https://github.com/bhouston/verifyscript/pull/4145) the inventory grew from 656 to 669 verified functions. Running the older verifier on the final contracts still proved 657. Meanwhile [glMatrix](packages/docs/docs/case-studies/gl-matrix.md) had a repeated pattern across 180 routines that write within an output array and return it. That is a useful model for finding high-value work.

A function may need support for an imported constant, a callback, a field read and a solver fact together. Closing three separate issues can leave every caller blocked by the fourth. Start with the desired caller guarantee. Find the smallest set of changes that completes it. Measure again on callers outside the examples that motivated the work.

## Five workstreams

### 1. Report what each proof establishes · [#4191](https://github.com/bhouston/verifyscript/issues/4191)

Show these overlapping measures separately. Count distinct functions within each row.

| Evidence            | What to report                                                                         |
| ------------------- | -------------------------------------------------------------------------------------- |
| Safety              | Successful applicable safety checks within the selected model and scope                |
| Inference           | Inferred loop facts and return refinements, distinguishing unavailable data            |
| Functional behavior | A qualifying explicit postcondition under the existing study rules                     |
| Exact behavior      | One allowed result per admitted input, separately identifying restated implementations |
| Composition         | Verified callers with verified dependencies, plus unchecked call sites and assumptions |

The [assurance report](studies/expansion/README.md) is the first implementation. A dependency alone does not show that its postcondition was needed. A loop inference does not establish a result bound. Preserve these distinctions when extending inference to bounds, nullability and result relations. Keep conditional proofs separate from core proofs and use unknown for missing evidence. Continue to count public API bugs independently.

### 2. Reuse function effects · [#4192](https://github.com/bhouston/verifyscript/issues/4192)

Summarize which arguments and globals a helper reads or writes, what escapes, what aliases the result and what the result guarantees. Instantiate summaries at each call. Only reuse facts that survive the caller's intervening writes. Include the path to the responsible write when rejecting an assumption.

Start with the [strict-store audit](packages/core/src/helper-effects.ts) for local helpers on fresh objects. Expand to more arguments, imported helpers and other verification paths only with alias, getter, mutation, capture and escape tests. Unknown effects must retain conservative checking. Record changed project scope explicitly. Revisit [the shared spread example](https://github.com/bhouston/verifyscript/issues/4149) as a test of whether unrelated writes still invalidate callers.

### 3. Generalize collection reasoning · [#4193](https://github.com/bhouston/verifyscript/issues/4193)

Carry facts about projection, filtering, order, length and membership to enclosing functions. Start with complementary filters on the same index range. The [caller tests](tests/filtered-callers.test.ts) cover captures and mutation. Require the symbolic predicates to agree under the current state. Preserve existing density and callback restrictions. Pursue precise membership or ordering next only where it would finish real caller proofs. Seek transfer across two projects.

### 4. Retain failures · [#4194](https://github.com/bhouston/verifyscript/issues/4194)

Keep the original revision, dependency context, function identity, proposed claim, project scope, flags, budgets, first diagnostic and successive blockers. Include failed and inconclusive attempts. Keep annotations separate from code rewrites. Replay identical inputs on both builds. A changed contract, input domain, dependency or budget starts a separate comparison. A missing result stays unmeasured.

The [pilot corpus](studies/expansion/frontier/README.md) adds 90 candidate claims alongside the existing retention suite. Add new failed cases as they arise. Never discard a failure merely because a workaround succeeded.

### 5. Rank by completed caller proofs · [#4195](https://github.com/bhouston/verifyscript/issues/4195)

Before implementing a feature, identify likely completed callers and estimate the work including validation. Bundle prerequisites. Discount overlapping callers already credited to a higher priority proposal. Use the [ranking tool](studies/expansion/frontier/score.mjs) to surface candidates, then review risks and uncertainty.

After implementation, review every new proof against the original claim and input domain. Count each existing caller once. Exclude gains from additional assumptions, weaker claims, repeated implementations, test-only copies and extracted helpers. Record engineering time including diagnosis and tests. Report solver cost independently from engineering time. Publish gains and regressions separately. A missing cost or incomplete evaluation cannot support a productivity claim.

## Decision for the next investment

For [the three-project experiment](https://github.com/bhouston/verifyscript/issues/4196), keep 20 development cases and 10 held-out cases per project. Use React for configuration and event behavior, Understand-Anything for parser and record transformations, and T3 Code for text and collection helpers. Compare a targeted change with reusable reasoning under equal engineering budgets. Run the 669 existing contracts as retention controls. Verify all affected studies after landing through the normal CI workflow.

Prefer the approach with higher reviewed held-out yield if it transfers across projects and passes soundness and retention checks. If neither approach finishes additional proofs, inspect the most common remaining blockers and change the experiment before broadening support. A pilot without matched budgets measures feasibility only. An exposed holdout becomes development data for future work.
