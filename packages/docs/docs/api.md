# Core API guide

Use `@verifyscript/core` to check files from Node.js.

```sh
npm install --save-dev @verifyscript/core
```

## Check files and read the diagnostics

`verify` takes the paths of the files and returns a report. The check passed if `diagnostics` is empty.

```ts
import { verify } from '@verifyscript/core';

const report = await verify(['transfer.ts', 'refund.js']);

for (const d of report.diagnostics) {
  console.log(`${d.file}:${d.line}:${d.column}  ${d.message}`);
  if (d.counterexample) console.log(d.abstract ? 'Solver model (may be abstract)' : 'Counterexample', d.counterexample);
}
console.log('Verified:', report.verified);
if (report.diagnostics.length) process.exitCode = 1;
```

| Field of the report | What it holds                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `verified`          | The names of the functions whose checks all passed.                                                        |
| `diagnostics`       | Source errors, unsupported code and checks that failed or were inconclusive.                               |
| `trusted`           | The names of the functions with [`@trusted`](contracts.md#trust-a-function-of-your-own), if there are any. |
| `mayThrow`          | The names in `verified` whose code can throw. Their postconditions hold whenever they return.              |

A failed check can have a `counterexample`, which maps each name to its value as a string. `abstract: true` marks a model that may describe a state the program never reaches, so reproduce such an input before you treat it as a bug. [Diagnostics](diagnostics.md) explains each kind of result.

The file names on this page are from the [example gallery](https://github.com/bhouston/verifyscript/blob/main/examples/README.md). The `vsc` commands need the [CLI](tutorial.md#1-install).

## Test command sequences

`findCommandCounterexample` runs random command sequences on a stateful implementation and a simple model, and reports a sequence after which they differ. It is a test, not a proof. In the example below, a withdrawal debits the model and leaves the real account unchanged. Save it as `account.mjs` and run `node account.mjs`.

```js
import { findCommandCounterexample, replayCommands } from '@verifyscript/core';

const account = {
  setup: () => ({ model: { balance: 0 }, real: { balance: 0 } }),
  commands: {
    deposit: {
      run(model, real) {
        model.balance++;
        real.balance++;
      },
    },
    withdraw: {
      enabled: (model) => model.balance > 0,
      run(model, real) {
        model.balance--;
        // Missing real.balance--
      },
    },
  },
  matches: (model, real) => model.balance === real.balance,
};

console.log(findCommandCounterexample(account));
console.log(replayCommands(account, ['deposit', 'withdraw']));
```

The search finds `['deposit', 'withdraw']`, and replay reports `{ status: 'diverged', step: 2 }`. With `real.balance--` added, the same trace gives `matched`.

- The search tries up to 100 runs of at most 16 commands each, then shortens the failure it found. An `undefined` result means that no run found a mismatch, which does not prove that every sequence works.
- Each run starts from `setup()`, so create fresh state there. Keep `enabled` and `matches` free of side effects and the commands deterministic.
- The callbacks run in your process, and their exceptions reach the caller.

## Load a project

`verify` and `compile` do not search for a `tsconfig.json`. Use `loadProject` to read one as the CLI does:

```ts
import { loadProject, verify } from '@verifyscript/core';

const { files, compilerOptions, skipped } = loadProject([], { project: 'packages/a' });
const report = await verify(files, { compilerOptions, otherFiles: skipped });
```

`otherFiles` names files that are not checked. Without it, `verify` does not see [code in them that makes a proof wrong](tsconfig.md#which-files-are-checked), such as a subclass that overrides a method.

## Build in memory

`compile` checks `.vts` modules and returns the JavaScript and the declarations in memory. If a check fails, `outputs` is empty.

```ts
import { compile } from '@verifyscript/core';

const { outputs, diagnostics } = await compile(['pixel.vts']);
```

## Check which guarantees were proved

A function without postconditions can pass the built-in checks, such as index bounds, and still return a wrong result. `requirePostconditions` makes a missing postcondition an error, and `onSummary` collects what each verified function states.

```ts
import { verify, type ContractSummary } from '@verifyscript/core';

const summaries: ContractSummary[] = [];
const report = await verify(['discount.js'], {
  requirePostconditions: true,
  onSummary: (summary) => summaries.push(summary),
});
console.log(summaries, report.diagnostics);
```

The CLI equivalents are `vsc check --require-postconditions discount.js` and the `summaries` array of `check --json`, which is in the order of `verified`.

Each summary has the location of the function, the number of explicit preconditions and postconditions, the return refinements, the status of the built-in checks and the numeric mode.

`requirePostconditions` requires at least one postcondition other than literal `true` on every checked function that returns a value, including private and imported helpers. Void functions, specification functions and lemmas are exempt. It tests only that a clause is present, so a weak contract still passes. Use [`--review`](ai-agents.md#review-the-contract) to see how much a contract rules out.

## Limit the solver

Every solver attempt has two limits. Reaching either one can make a check inconclusive, never verified, and the diagnostic says which one it was.

| Option               | Default                                   | Unit                           | Depends on the machine |
| -------------------- | ----------------------------------------- | ------------------------------ | ---------------------- |
| `queryResourceLimit` | 8,000,000, or 12,000,000 in isolated mode | Z3 resource units              | No                     |
| `queryTimeoutMs`     | 10,000                                    | Milliseconds of processor time | Only on its speed      |

Set `queryTimeoutMs` in the core API or pass `--query-timeout 10s` in the CLI to change the processor time budget per attempt. Each retry gets a fresh budget, so a function with multiple attempts can take longer.

Use `queryResourceLimit`, or `--query-resource-limit` on `check` and `build`, to give a hard query more work or to fail faster. Z3 counts a resource unit for each internal step, so the same function with the same options stops at the same point on every machine. `onQuery` and `vsc check --trace-solver` report the resources that each attempt used.

The solver also stops when it runs out of memory at 1 GB. That function is inconclusive, and the other functions are still checked.

## Caching and evidence

### Reuse proofs between edits

For editors and watch processes, keep one session per project. Pass the full set of root files on every edit.

```ts
import { createVerificationSession } from '@verifyscript/core';

const session = createVerificationSession();
const files = ['scan.vts'];
await session.verify(files);
const report = await session.verify(files);
console.log(report.checked, report.reused); // 0 1 for an unchanged scan
```

The report adds three fields to `verified` and `diagnostics`:

| Field          | What it holds                                                                 |
| -------------- | ----------------------------------------------------------------------------- |
| `checked`      | The number of functions submitted for fresh verification.                     |
| `reused`       | The number of successful proofs carried forward.                              |
| `declarations` | The declaration files that the check read, so that a watcher can follow them. |

A proof is reused when the settings, the function, its location and all its dependencies are unchanged. An edit to a callee can therefore cause a fresh proof of its callers. The session keeps its data in memory and discards failed results.

### Inspect proof evidence and restrict trusted contracts

`verifyWithEvidence(paths, options)` returns a JSON report of what each proof showed, as `vsc check --evidence` does. `approvedContracts` names the only contracts a proof may trust.

```sh
vsc check --evidence --require-certificates clamp.vts
vsc build --types node --approved-contracts es,node buffer.vts
```

Each verified function has an `evidence` entry with its ordered `goals`. A goal gives the source location, the `violation` that was ruled out, the query result and the proof method: `checked-linear-certificate` when [certificate checking](#require-checked-certificates) succeeds and `solver` otherwise. Failed functions are in the diagnostics and have no evidence entry.

For each goal that was ruled out, `support.used` lists the groups of assumptions that suffice to prove it, such as external contracts, field bounds and callee summaries. If `support.minimal` is true, the proof needs every group in the list. An empty list does not mean that the proof is free of trusted code: the function's `trusted` declarations and `callees` still list everything it depends on.

Set `approvedContracts` to a list of pack names, package names, `.d.ts` paths or paths of files with trusted functions, as with [`--approved-contracts`](contracts.md#limit-what-is-trusted). `approvedContracts: []` rejects all of them.

### Save and replay a linear proof

```ts
import { generateLinearProof, replayLinearProof } from '@verifyscript/core';

const files = ['clamp.vts'];
const { proof, diagnostics } = await generateLinearProof(files);
if (!proof) throw new Error(JSON.stringify(diagnostics));
const saved = JSON.stringify(proof);
const report = await replayLinearProof(files, JSON.parse(saved));
```

`generateLinearProof` returns a proof only if every check succeeds. `replayLinearProof` rebuilds the obligations from the current files and options and checks the recorded steps against them, without asking the solver to rule out each violation again. Z3 still checks that the preconditions can hold.

- Use the same file paths, source order and numeric settings. A change to one premise can invalidate the recording even if the new theorem is true.
- The recording includes absolute file paths and formulas, so review it before you share it.

### Require checked certificates

```ts
const report = await verify(['clamp.vts'], { requireCertificates: true });
```

With this option of `verify` and `compile`, a proof counts only if a separate checker confirms it with exact `bigint` arithmetic. A proof without a certificate fails with `The solver rules out "Postcondition failed", but this proof has no certificate that the independent checker can check`, and compilation emits nothing. Valid properties can fail this check.

The checker covers integer arithmetic: sums, differences, products, `/` and `%`, string lengths and the order of floating-point values. These proofs get no certificate:

- A proof that needs general quantifier reasoning, rounded arithmetic, bit operations, the content of a string, or two equal indices to give the same element.
- A proof that needs a case split that the formula does not contain, such as `a * a >= a`.
- A proof with more cases or longer sums than the search budget allows.

**What is still trusted.** The translation of your code into formulas, the translation of the formulas into inequalities, and Z3's check that the preconditions can hold. When a proof uses [the length limit](strings.md#the-longest-string) of a string or array, verification and replay also trust Z3 to check that some input can reach a normal return. The emitted program is not certified. [How replay works](internals/index.md#replay-a-proof) describes the certificates.

## Typed memory

These contracts and classes are for code that writes numbers into typed arrays with a fixed layout, such as the vertex attributes of Three.js.

### Strided writes in isolated JavaScript

Run `vsc check --isolated strided-write.js` or use `verify` with `{ isolated: true }`. The [example](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/strided-write.js) writes three coordinates into a row of a strided array.

| Clause                                                                     | Meaning                                                                                                                                              |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@requires stridedFloat64(this.array, this.stride, this.offset, 3, index)` | The view is a fixed, attached Float64Array with ordinary stable fields. Index, stride and offset are nonnegative safe integers, counted in elements. |
| `@requires completeRow(this.array)`                                        | The indexed row fits the view through its last stride element.                                                                                       |
| `@ensures writesRow(this.array, x, y, z)`                                  | The values are stored in order from `index * this.stride + this.offset`, and every other element has the value it had at the start.                  |
| `@ensures unchangedRange(this.saved, 0, this.saved.length)`                | A half-open interval of another fixed Float64Array is unchanged.                                                                                     |
| `@requires sharedFloat64(this.saved, this.array, 4)`                       | The saved view starts four elements after the array origin.                                                                                          |
| `@requires disjointStorage(this.array, this.saved)`                        | The two views share no cells. Without it they may overlap in either direction.                                                                       |

- The width in `stridedFloat64` is a positive literal that must fit in the stride after the offset.
- Without `completeRow`, each write still has to prove its bounds.
- `writesRow` compares as `Object.is` does.
- A method that calls another one with these clauses must state the views in its own contract.
- The model excludes resizable or detached buffers, concurrent modification and user-defined property access.

### Typed views

For comparisons at run time, `TypedStore` models a fixed-size typed buffer. `new TypedStore('Float32', 64).view(4, 8)` creates an eight-element view at byte offset four. Views of one store share its storage.

- `get(index)` and `put(index, value, normalized?)` read and write a scalar.
- `subarray(begin, end)` shares storage, `slice(begin, end)` copies, and `set(source, offset)` snapshots the source.
- Indices and element ranges must be nonnegative, integral and in bounds.
- Supported homogeneous formats include Float32/64 and signed or unsigned 8/16/32-bit integers. Integer normalization accepts the Three.js unit range, signed for signed formats.
- Mixed formats, resizing, shared-memory races and NaN payload identity are outside the model.

## Look up a symbol

The generated reference has the signature, options and fields of every export.

- [`verify`](api/core/functions/verify.md) and its [`Options`](api/core/interfaces/Options.md).
- [`compile`](api/core/functions/compile.md) and its [`CompileReport`](api/core/interfaces/CompileReport.md).
- [`loadProject`](api/core/functions/loadProject.md), for project loading.
- [`Report`](api/core/interfaces/Report.md) and [`Diagnostic`](api/core/interfaces/Diagnostic.md), for the fields of a report.
- [All symbols](api/core/index.md).
