# Reusing checked method contracts

Ordinary checks and verification sessions use checked contracts by default for eligible calls. Pass `--no-checked-frames` to expand them. [Pilot #2494](https://github.com/bhouston/verifyscript/issues/2494) tested whether callers can use the verified postcondition and keep facts about fields outside the write set. A method that sets `x` to zero but promises only `x >= 0` illustrates the cost. A caller that needs zero can get an abstract counterexample even though the implementation always writes zero. When a summary was selected and an abstract postcondition failure occurs, plain verification and incremental sessions retry once with expansion. See [the regression tests](../../tests/checked-frames.test.ts).

## Inferring simple effects

[Experiment #2503](https://github.com/bhouston/verifyscript/issues/2503) infers missing read and write lists from direct field assignments. The method checker independently records accesses in the verified body. The engine compares them before using the proposed frame. This lets a project reuse summaries without adding effect tags to every method. Explicit tags still catch unexpected dependencies.

For the PlayCanvas revision below, verify only `src/scene/immediate/line-writer.js` with `isolated: true`, keeping its Color dependency available. The unchanged `reset` call to `setColor` at line 80 selected a summary. Both runs proved `reset`, `setColor` and the `filled` getter. Solver attempts fell from 45 to 34 and resource units from 851 to 68. With strict stores both runs refused the slice before solving. This is evidence of reduced solver work at one site. It gives no wall-time estimate.

## Calls across isolated JavaScript inputs

[Experiment #2513](https://github.com/bhouston/verifyscript/issues/2513) uses the same PlayCanvas revision, four input files, query limits and isolated verification settings as the explicit experiment below. Run each setting in a fresh Node process with exactly those inputs. Compare sorted `verified` names and count unique `onCheckedFrame` locations, since lowering can revisit a file.

Six calls to `Vec3.copy` selected a summary, two each in Ray, Plane and BoundingBox. One more call in Plane used the contract of `Vec3.set`. Expansion and summaries proved exactly the same 39 methods with no diagnostics. Attempts rose from 1,069 to 1,526 and resource units from 1,926,385 to 2,065,393. One paired run took 26.26 seconds with expansion and 43.38 seconds with summaries on a busy machine. This early result motivated the optimization below.

### Reusing exact values and non-null facts

[Experiment #2515](https://github.com/bhouston/verifyscript/issues/2515) uses exact floating-point copy guarantees and avoids a null check when its negation is already an unconditional fact in the same query stream. Measure with `check --json --study-metrics --isolated` on those four files, alternating runs with `--no-checked-frames` and `--checked-frames`. Check the selected sites, proof names, diagnostics and retries before comparing cost.

Three pairs of fresh Node 26.3 processes on the optimized branch selected seven sites and kept the same 39 verified names with zero diagnostics. The median time fell from 18.092 to 10.721 seconds, peak RSS from 585.6 to 569.9 MiB, attempts from 1,069 to 302 and resource units from 1,926,385 to 1,775,966. These times describe one slice.

## Measurements with explicit permissions

The [permission scan](https://github.com/bhouston/verifyscript/actions/runs/52893612465) found no `@reads` in 62 study checkouts. Omitting the tag permits unrestricted reads on ordinary methods. Lack of use tells us about eligibility under the pilot, but gives no estimate of the value of restricting reads.

Run [the repeated-call experiment](../../studies/latency/README.md#checked-field-permissions) to exercise the feature. On Node 26.3, all nine ordinary proofs survived across 16 sites. Solver attempts fell from 42 to 26 and resource units from 164 to 52. Median elapsed time was 427 ms with expansion and 438 ms with summaries. Peak process RSS was 369 and 378 MiB respectively. Machine load can vary. Strict stores refused both before solving.

The following table records the original explicit-only pilot. For each slice below, use the study revision, 12 million solver resource units and 60 seconds per query. Compare `checkedFrames` off and on separately in each store mode. No call selected a summary. The counts were identical in each pair.

| Input                                       | Ordinary proofs | Attempts | Resource units | Strict proofs |
| ------------------------------------------- | --------------: | -------: | -------------: | ------------: |
| PlayCanvas Vec3, Ray, Plane and BoundingBox |              39 |    1,069 |      1,926,385 |             0 |
| OpenLayers TileRange                        |               9 |      195 |        221,039 |             0 |
| PixiJS Point                                |               4 |       14 |            786 |             0 |

These are slices, so the strict audit sees fewer sources than in the [full study](https://github.com/bhouston/verifyscript/actions/runs/52889197013). For JavaScript use isolated verification. PlayCanvas uses engine revision `301342f7660f46b1aea81d457672fdadef9bc3a9` with `src/core/math/vec3.js` and `src/core/shape/{ray,plane,bounding-box}.js`. Across three runs ordinary median elapsed time was 15.37 and 16.72 seconds, with peak RSS around 583 and 594 MiB. Both strict runs produced 53 diagnostics per trial. These timings describe fallback only. OpenLayers uses `src/ol/TileRange.js` at `c58d842086f2444fb32f49fcd9d8687f8de0efaf`. PixiJS uses `src/maths/point/Point.ts` with PointData and PointLike at `307fbe79d5ceca701cf44f30b374a668b1810ee0`, local core types and an empty `PixiMixins.Point` interface.

## What explicit reads buy

In a temporary copy of Vec3 alone, add `@reads rhs.x, rhs.y, rhs.z` to `copy`, then add `@writes this.x, this.y, this.z`. Both versions kept all 29 proofs, 738 attempts and 1,854,492 resource units. Restricting reads to `rhs.x` caught the read of `rhs.y`. Six calls in the four files above would still need support for cross-file calls, nested receivers and returning the receiver.

Use explicit reads when a new dependency should require review. For ordinary implementation details, the experiment infers conservative effects and checks declared limits. Unknown effects must keep the existing fallback. A read list alone cannot guarantee that a field stays unchanged through aliases or justify relaxing the source audit.

A second test used PlayCanvas `src/scene/immediate/line-writer.js` as the isolated input with its Color dependency available. Adding `@reads color.r, color.g, color.b, color.a` to `setColor` preserved all three proofs and 45 attempts. Adding `@writes this._r, this._g, this._b, this._a` also preserved them. In the explicit-only pilot the Color argument belonged to another class and prevented selection. As a separate mutation, insert `const cursor = this._cursor;` at method entry. All three proofs still pass without a read limit. With the color-only read list the verifier reports an undeclared read and withholds the proofs of both `setColor` and its caller `reset`. This tests a dependency change even though the output stayed the same.
