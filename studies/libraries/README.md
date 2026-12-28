# Checking a fixed sample outside Three.js

RattleScript verifies seven of the twelve selected declarations. Four use unsupported constructs. One has no contract. No original failed a runtime case. RattleScript [v0.0.18](https://github.com/bhouston/rattlescript/tree/v0.0.18) reproduced the v0.0.11 results. A [second pass with extra annotations](../../packages/docs/docs/case-studies/inventories.md#a-second-pass-with-stronger-contracts) verified eleven of the same twelve bodies in the default mode. This small [preselected sample](PLAN.md) measures particular contracts on standalone excerpts. It cannot estimate whole-package coverage or establish general correctness.

| npm release and license                                         | Selected | Attempted | Verified | Missing contract | Unsupported | Inconclusive | Refuted | JSDoc tags |
| --------------------------------------------------------------- | -------: | --------: | -------: | ---------------: | ----------: | -----------: | ------: | ---------: |
| [d3-ease 3.0.1](licenses/d3-ease@3.0.1.txt)                     |        4 |         4 |        3 |                0 |           1 |            0 |       0 |         24 |
| [simple-statistics 7.8.8](licenses/simple-statistics@7.8.8.txt) |        4 |         4 |        1 |                0 |           3 |            0 |       0 |         17 |
| [lodash-es 4.17.21](licenses/lodash-es@4.17.21.txt)             |        4 |         3 |        3 |                1 |           0 |            0 |       0 |         12 |
| Total                                                           |       12 |        11 |        7 |                1 |           4 |            0 |       0 |         53 |

## Scope and blockers

Each [sample](samples/) records its npm version and source path. Setup involved inspecting three packages, extracting twelve self-contained declarations and writing eleven JSDoc blocks of three to six tag lines each. The only arrow declaration, `linear`, stayed an arrow. Each executable declaration is byte-for-byte upstream. We omitted neighboring declarations, original comments and separate exports. No wrappers, rewritten implementations or verifier changes contributed to the table. Extraction excludes package integration and module resolution. Effort counts describe edits, with no human timing estimate.

The ordinary checker ran separately per excerpt in `float64` mode with the implicit ES pack, default three-second query budget and no isolated mode or Three.js recognizers. Results rely on the checker, Z3, ordinary JavaScript semantics and callers respecting the stated types and preconditions. Arrays are dense and stable. Unknowns and rejected syntax earn no credit.

- **d3-ease.** `linear`, `quadIn` and `quadOut` passed endpoint and midpoint guarantees on [0, 1]. These leave the shape between those points unspecified. `quadInOut` uses `*=` inside a comparison, where the assignment value matters.
- **simple-statistics.** The first diagnostic for `min`, `max` and `sumSimple` rejected array parameters in float64 mode, before checking the expected extrema and sum of [3, -2]. This was the most common blocker. In the default `mixed` mode, which the table does not count, `max` verifies, and the checker requests loop invariants for `min` and `sumSimple`. `sign` passed at -1, 0 and 1. Its contract says nothing about other inputs.
- **lodash-es.** `identity` and `eq` passed for all Boolean inputs. `defaultTo` passed for a numeric NaN fallback case. `isNil` has no contract in the sample and only has runtime tests. A contract can state its behavior for `number|null|undefined`, and that verifies, but the table does not count it because the contracts were fixed in advance.

## Mutation and runtime evidence

Node passed all 28 hand-picked original calls, including those outside the checker’s domain. The solver refuted all seven **introduced mutations** below. Node reproduced each solver witness against an independent expected value. No new upstream bugs were found. Boolean witnesses may vary between solver runs.

| Function  | Deliberate change                        | Observed witness | Expected | Node and solver result |
| --------- | ---------------------------------------- | ---------------- | -------- | ---------------------- |
| linear    | Negate the result                        | 0.5              | 0.5      | -0.5                   |
| quadIn    | Replace square with linear interpolation | 0.5              | 0.25     | 0.5                    |
| quadOut   | Use the ease-in curve                    | 0.5              | 0.75     | 0.25                   |
| sign      | Reverse the first comparison             | -1               | -1       | 1                      |
| identity  | Invert the flag                          | false            | false    | true                   |
| eq        | Reverse the first comparison             | false, false     | true     | false                  |
| defaultTo | Swap the two results                     | NaN, 7           | 7        | NaN                    |

## Reproduce

From the repo root with Node 26.3.0 and pnpm 12.16.1, run these commands. The last one executes the reviewed local excerpts and seven mutations. It adds a default export for runtime access only. Review any sample edits before running them.

```sh
pnpm install --frozen-lockfile
pnpm build
node studies/libraries/provenance.mjs
node studies/libraries/run.mjs
```

[Provenance checking](provenance.mjs) uses npm and tar to compare the source text and license files with pinned, integrity-checked archives without installing the sampled packages. It needs registry access. [The study runner](run.mjs) uses only the built verifier and local snippets. It prints per-function diagnostics, tag counts, runtime mismatches and mutation witnesses. Run it against a different checkout to collect a separate comparison.
