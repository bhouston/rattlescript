# Verification latency and developer effort

This study measures the wait from starting a CLI check or calling a warm session to receiving its result. [The solver study](../../scripts/benchmark-solver.ts) measures individual queries. These are separate measurements.

## Reproduce

Run from a checkout with Node 26 and pnpm 12.16.1. For the published baseline, use verifier commit `869376274214628d4b7f897bf6c7e9039d12df2f`. Copy this directory into `studies/latency` in that checkout and set the project’s expected count in `run.mjs` back to 17. The runner uses a temporary directory and never modifies the checked sources.

```sh
pnpm install --frozen-lockfile
pnpm build
node studies/latency/run.mjs > results.json
```

The runner prints Markdown rows on stderr. The JSON contains every measurement, system details, input digests, load averages and the verifier revision. Set `TRIALS=1` for a smoke check. For a source archive without `git-dedup`, set `VERIFIER_REVISION` to the checkout SHA explicitly.

The current project fixture has 13 functions after changes to the arithmetic helpers. The counts and results below describe the original 17-function fixture. Use the runner and sources from the same revision for comparisons.

The optional fourth workload uses [quadIn.js](https://github.com/bhouston/verifyscript/blob/94c5684f04cca963e5b81c9d7dba3c008ce6c2c7/studies/libraries/samples/quadIn.js) from the #198 corpus. Download the file at that revision or use the corresponding local checkout. Its SHA-256 is `bc25b4995603623d0ca5678b14d186f1d4fffc704747bd8f266ba67e6125efe5`. Include the file as the last argument to reproduce all rows in one run.

```sh
node studies/latency/run.mjs studies/libraries/samples/quadIn.js > results.json
```

## Inputs and human effort

| Workload   | Functions | Requires | Ensures | Source                                                                                            |
| ---------- | --------: | -------: | ------: | ------------------------------------------------------------------------------------------------- |
| standalone |         1 |        1 |       3 | Existing discount example                                                                         |
| connected  |         3 |        2 |       5 | Discount plus a new caller and an independent sibling in [invoice.js.txt](invoice.js.txt)         |
| project    |        17 |       11 |      39 | Connected pair plus the three production modules for verified arithmetic, ranges and certificates |
| external   |         1 |        1 |       3 | Annotated d3-ease 3.0.1 quadIn from #198                                                          |

The counts include each source clause once. The new caller checks a savings range. Its sibling checks positive balances. Writing this fixture required two small functions, three parameter annotations and three contract clauses. All remaining inputs were already annotated. There were no implementation rewrites to make these inputs verify. Historical authoring time is unknown. The clause counts give a measure of annotation volume. The project combines the two connected files with independent production modules.

## Protocol

The runner starts one verification process at a time. Seven trials per workload repeat these cases in order.

1. **Unchanged** checks the baseline.
2. **Body** changes the discount branch from `coupon >= price` to `coupon > price`. Equality now subtracts the entire price.
3. **Contract** changes the upper bound from `result <= price` to `price >= result`. The equivalent expression changes the lowered contract and invalidates the caller.
4. **Failure** returns the original price for a full discount. The runner checks for a concrete violating model. A blocked caller is neither checked nor reused.

The external workload is an unchanged cross-check only. It uses binary64 with the implicit ES pack. The other inputs use safe-integer mode, exact bigint operations and no packs. All runs use the default 3,000 ms main query budget. The project uses ordinary checking with no certificate requirement, so it measures a different policy from `pnpm check:core`.

Cold runs time a fresh Node process through exit, including loading the built CLI, checking, JSON output and a small [RSS hook](peak.mjs). The filesystem cache stays warm. Warm runs use one `createVerificationSession()` per workload. Before each timed call the worker restores and verifies the baseline outside the timer. File writes are excluded from both timings. The measured warm call includes reading, parsing, type checking, lowering, checking reuse and any necessary solver work. Cold and warm paths have different startup and output costs, so their difference cannot be attributed solely to proof reuse.

## Results

The [182 timed checks](baseline.csv) ran on an Apple M3 with eight logical CPUs and 24 GiB RAM, Darwin 27.3.0 arm64, Node v26.3.0 and pnpm 12.16.1. There were no inconclusive reports. This was a shared development machine. One-minute load averages went from 5.79 to 9.13, and a separate self-verification run may have overlapped the start. Workloads ran in table order. Seven observations per row give a small sample and cannot establish tail behavior or isolate load effects.

Each latency cell gives minimum / median / maximum in milliseconds. Memory is the maximum reported process RSS in MiB. For warm runs this is a **cumulative worker high-water mark**, including untimed primes and previous edits. It cannot isolate memory used by one edit. Fresh CLI processes have no cross-run reuse. The last column counts timed reports with an inconclusive diagnostic, including such reports in the timing distribution. An unsuccessful warm-up aborts the study.

| Workload   | Mode | Edit      | Latency (ms)            | Peak MiB | Checked / reused | Inconclusive of 7 |
| ---------- | ---- | --------- | ----------------------- | -------: | ---------------- | ----------------: |
| standalone | cold | unchanged | 467.2 / 495.5 / 542.4   |    314.4 | —                |                 0 |
| standalone | cold | body      | 482.7 / 514.1 / 546.9   |    328.0 | —                |                 0 |
| standalone | cold | contract  | 489.7 / 525.6 / 596.6   |    317.8 | —                |                 0 |
| standalone | cold | failure   | 483.4 / 520.1 / 605.7   |    325.7 | —                |                 0 |
| standalone | warm | unchanged | 27.0 / 31.9 / 54.3      |    524.5 | 0/1              |                 0 |
| standalone | warm | body      | 47.4 / 58.5 / 82.6      |    525.4 | 1/0              |                 0 |
| standalone | warm | contract  | 39.8 / 45.8 / 57.1      |    525.4 | 1/0              |                 0 |
| standalone | warm | failure   | 42.8 / 49.1 / 60.6      |    525.4 | 1/0              |                 0 |
| connected  | cold | unchanged | 588.7 / 631.4 / 918.8   |    336.1 | —                |                 0 |
| connected  | cold | body      | 593.3 / 644.4 / 698.2   |    314.9 | —                |                 0 |
| connected  | cold | contract  | 570.9 / 634.0 / 730.2   |    327.8 | —                |                 0 |
| connected  | cold | failure   | 580.5 / 633.0 / 694.8   |    322.0 | —                |                 0 |
| connected  | warm | unchanged | 32.9 / 48.2 / 80.0      |    538.9 | 0/3              |                 0 |
| connected  | warm | body      | 75.4 / 79.2 / 126.2     |    539.8 | 2/1              |                 0 |
| connected  | warm | contract  | 61.9 / 92.2 / 120.9     |    539.8 | 2/1              |                 0 |
| connected  | warm | failure   | 55.6 / 63.0 / 72.8      |    539.8 | 1/1              |                 0 |
| project    | cold | unchanged | 945.0 / 1038.6 / 1127.0 |    345.5 | —                |                 0 |
| project    | cold | body      | 921.3 / 1010.2 / 1111.8 |    340.3 | —                |                 0 |
| project    | cold | contract  | 969.4 / 1030.7 / 1179.0 |    322.3 | —                |                 0 |
| project    | cold | failure   | 995.4 / 1105.1 / 1318.0 |    349.9 | —                |                 0 |
| project    | warm | unchanged | 37.1 / 52.4 / 127.7     |    527.9 | 0/17             |                 0 |
| project    | warm | body      | 62.7 / 100.8 / 162.0    |    527.9 | 2/15             |                 0 |
| project    | warm | contract  | 67.4 / 96.4 / 136.0     |    527.9 | 2/15             |                 0 |
| project    | warm | failure   | 53.9 / 74.2 / 87.0      |    527.9 | 1/15             |                 0 |
| external   | cold | unchanged | 650.8 / 678.9 / 866.1   |    328.6 | —                |                 0 |
| external   | warm | unchanged | 43.0 / 49.4 / 73.8      |    433.1 | 0/1              |                 0 |

## What the timings show

For the 17-function workload the median unchanged check took 1,038.6 ms in a fresh CLI process and 52.4 ms with a warm session reusing every proof. Even complete reuse leaves measurable work. After either passing edit only the changed function and its caller needed fresh checks. The median wait rose to 100.8 ms for the body edit and 96.4 ms for the contract edit. The failing edit took 74.2 ms with one blocked caller.

Keeping a session alive looks promising for editors on this workload. The benchmark does not apportion the remaining time among loading, parsing, type checking, lowering and solver initialization. Profile those phases before choosing an optimization. Warm workers reached higher peak RSS than individual CLI processes. A longer session tracing memory over time would help distinguish reuse overhead, garbage collection and sustained growth.

## Reproduce the failing edit

```sh
dir=$(mktemp -d)
sed 's/? 0n/? price/' examples/discount.js > "$dir/discount.js"
node packages/cli/dist/cli.js check "$dir/discount.js"
node --input-type=module -e "import {discount} from '$dir/discount.js'; console.log(discount(1n, 1n))"
```

The check exits 1 at line 9, column 13, the full-discount postcondition. The model gave price 1, coupon 1 and result 1. Calling the edited function directly returned `1n` instead of the required `0n`. The developer can jump to the failing clause and replay one call. Reading the diagnostic, invoking Node and understanding the fix are outside the latency measurements.

## Checked field permissions

After building core, run `node studies/latency/checked-frames.mjs`. Each setting uses a fresh process, one warmup and five measured runs of eight callers with two calls each. The runner checks the selected sites and proof counts. Peak RSS spans the whole process. Strict mode measures refusal overhead because the original-source audit rejects the example before solving. See [the pilot decision](../../docs/design/checked-frames.md) for the study limitations.
