# Core API guide

This guide shows how to check files from Node.js with `@verifyscript/core`: the basic call first, then its options, then the functions for caching, proof evidence and typed memory.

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

A failed check can have a `counterexample`, which maps each name to its value as a string. `abstract: true` marks a model that may describe a state the program never reaches, so reproduce such an input in JavaScript before you treat it as a bug. [Diagnostics](diagnostics.md) explains each kind of result.

The file names on this page are from the [example gallery](https://github.com/bhouston/verifyscript/blob/main/examples/README.md). The `vsc` commands need the [CLI](tutorial.md#1-install).

## Test command sequences

Use `findCommandCounterexample` to test a stateful implementation against a simple model. The example below has a faulty withdrawal. It debits the model and leaves the real account unchanged. Save it as `account.mjs` and run `node account.mjs`.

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

The default seed of 114 finds `['deposit', 'withdraw']`. Replay reports `{ status: 'diverged', step: 2 }`. Add `real.balance--` after `model.balance--` and replay the same trace. Both balances now return to zero and the status is `matched`. Replaying only `withdraw` reports `illegal` at step 1 without calling it.

The search tries up to 100 runs of at most 16 commands each, then tries up to 100 deletions to shorten the shortest failure it found. Each attempt starts from `setup()` and checks command preconditions again. Save the returned `trace` for replay. The first mismatch ends that run. Step numbers start at 1. An `undefined` result means no generated run found a mismatch. A bounded test cannot prove that every sequence works.

These helpers execute trusted synchronous callbacks in your process. Create fresh state in `setup`, keep `enabled` and `matches` free of side effects and keep commands deterministic. Exceptions propagate to the caller.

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

A function with no postconditions can pass the built-in checks, such as index bounds and safe arithmetic, without establishing its intended result. `requirePostconditions` makes that an error, and `onSummary` collects what each verified function states.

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

Each summary has the `file`, `line` and `column` of the function or method in your source.

**What a summary counts**

- The explicit preconditions and postconditions, as source clauses, even when several return paths create separate proof obligations.
- Return refinements and the status of the built-in checks, separately. Parameter refinements do not count as preconditions.
- The numeric policy (`numericMode`) and the meaning of plain `number` after per-function annotations (`defaultNumber`).
- Reused proofs get a summary too.

**What `requirePostconditions` requires**

- At least one explicit postcondition other than literal `true` on every checked executable function that returns a value, including private and imported helpers. A return refinement alone does not qualify.
- Void functions, specification functions and lemmas are exempt.
- A missing guarantee is a diagnostic with exit code 1, and `build` emits nothing.
- In isolated mode the policy applies to the selected projections and counts the original JSDoc tags, including guarantees about writes. Unannotated methods outside that selection remain unchecked.
- It tests only that a clause is present. Other tautologies and incomplete specifications still pass.

## Limit the solver

Every solver attempt has two limits. Reaching either one can make a check inconclusive, never verified, and the diagnostic says which one it was.

| Option               | Default   | Unit                           | Depends on the machine |
| -------------------- | --------- | ------------------------------ | ---------------------- |
| `queryResourceLimit` | 1,000,000 | Z3 resource units              | No                     |
| `queryTimeoutMs`     | 60,000    | Milliseconds of processor time | Only on its speed      |

Most queries take less than 10,000 units. Products, quotients and square roots of `float64` numbers can take millions. Use `queryResourceLimit`, or `--query-resource-limit` on `check` and `build`, to give a hard query more work, or to fail faster. Z3 counts a resource unit for each internal step, so the same function with the same options stops at the same point on every machine. `onQuery` and `vsc check --trace-solver` report `resources`, `resourceLimit` and `timeoutMs` for each attempt.

**Details**

- `queryResourceLimit` applies to the main attempt at each query and to the retries that can prove it. Sampling, the other retries and the [search for a simple counterexample](diagnostics.md#read-a-model) have lower fixed limits. The search for a contradiction, such as a function that always throws, takes up to 8,000,000 units, because a function passes when that search finds nothing. A `queryResourceLimit` below the default applies to it too. The count for a query can change with another Z3 version.
- `queryTimeoutMs` applies to every attempt. It counts the processor time of the whole process, so other programs do not use it up. In a browser it is time on the clock.
- Some steps of Z3 look at neither limit. The checker stops the solver if an attempt runs past the time limit by half of it, but at least five seconds, or after ten times the limit on the clock. That function is inconclusive, with `The solver did not stop at its time limit`.
- The solver runs out of memory at 1 GB. That function is inconclusive, and counterexamples found before that point are reported without the search for simpler values.
- In both cases the other functions are still checked.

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

Functions blocked by a frontend error or a failed dependency count as neither checked nor reused.

Each call rereads the sources and contract packs, checks types and rebuilds the verification input. A successful proof from the previous completed call is reused when the settings, the lowered function (including locations and library assumptions) and all its dependencies match. An edit to a callee can therefore trigger a fresh proof of its callers even if its contract is the same, and so can moving code to a new line. The session keeps this data in memory and discards failed results.

### Inspect proof evidence and restrict trusted contracts

`verifyWithEvidence(paths, options)` returns a JSON report of what each proof showed, as `vsc check --evidence` does. `approvedContracts` names the only contracts a proof may trust.

```sh
vsc check --evidence --require-certificates clamp.vts
vsc build --types node --approved-contracts es,node buffer.vts
```

**Goals.** Each verified function has an `evidence` entry with its proof inputs and ordered `goals`. A goal gives the source location, the `violation` ruled out, the query result and the proof method. For clamp, each precondition has a `sat` witness from the solver, and each postcondition has an `unsat` result for its violation, marked `checked-linear-certificate` when certificate checking succeeds and `solver` otherwise. Several paths can generate goals at the same location. Failed functions are in the diagnostics and have no evidence entry.

**Support.** For an `unsat` goal, `support.used` lists the groups of assumptions that suffice to prove it: external return contracts, receiver field bounds, abstract reads, the growth contract and callee summaries. One goal can depend on `Meter.sample` while another in the same function needs only the lower bound on `m.capacity`.

- The audit removes one group at a time and asks a separate solver whether the violation remains impossible, also for certified proofs.
- If `support.minimal` is true, removing any remaining group admits a violation. Other sufficient sets may exist. If a query is inconclusive or the audit reaches its limits, the remaining set is conservative.
- Witnesses have no support report.
- An empty list does not mean that the proof is free of trusted code. Entry requirements, path conditions and the semantics of primitives such as byte decoding stay fixed, and the function's `trusted` declarations and `callees` still list its transitive dependencies.
- A method's preconditions are obligations of the caller. Its declared guarantees remain trusted even when the caller's goals have certificates.

**Approved contracts.** Set `approvedContracts` to a list of pack names, package names, `.d.ts` paths or paths of files with trusted functions, as with [`--approved-contracts`](contracts.md#limit-what-is-trusted). `approvedContracts: []` rejects all of them.

### Save and replay a linear proof

```ts
import { generateLinearProof, replayLinearProof } from '@verifyscript/core';

const files = ['clamp.vts'];
const { proof, diagnostics } = await generateLinearProof(files);
if (!proof) throw new Error(JSON.stringify(diagnostics));
const saved = JSON.stringify(proof);
const report = await replayLinearProof(files, JSON.parse(saved));
```

`generateLinearProof` returns a complete versioned proof only if every check succeeds. It records the ordered goals, the original formulas and, for each branch, nonnegative decimal weights or the steps of a derivation. `replayLinearProof` rebuilds the obligations from the current files and options, compares every premise and goal, and checks the weights or steps against the rebuilt inequalities. It skips the witness search and the solver checks for unsatisfiability. Z3 still checks that the preconditions can hold and supplies the expression representation.

- Use the same resolved file paths, source order and numeric settings. A change to one premise can invalidate the recording even if the new theorem is true.
- Missing, extra, unsupported and invalid steps produce diagnostics.
- The recording includes absolute file paths and symbolic formulas, so review it before you share it.

### Require checked certificates

```ts
const report = await verify(['clamp.vts'], { requireCertificates: true });
```

With this option of `verify` and `compile`, a proof counts only if a separate checker confirms it with exact `bigint` arithmetic. If a proof has no certificate, verification fails with `The solver rules out "Postcondition failed", but this proof has no certificate that the independent checker can check`, and compilation emits nothing. Valid properties can fail this check.

Inspired by [formver-ts](https://github.com/n3m6/formver-ts), VerifyScript splits Boolean combinations of integer comparisons into cases and writes each case as a list of inequalities between polynomials with integer coefficients. Bounded Fourier–Motzkin elimination then looks for a certificate of one of two kinds:

- **Weights.** A nonnegative weighted sum of the inequalities of the case is a negative constant.
- **Derivation.** A list of steps, each of which adds one inequality that follows from two earlier ones, ends in a negative constant. A step either adds the two with nonnegative scales, divides the sum by the common divisor of its coefficients and rounds the constant down, or multiplies the two. The first proves facts about divisibility, such as `2n * a !== 1n`. The second proves facts about the sign and size of a product, such as `a * b <= 100n` for `a` and `b` from 0 to 10.

The checker reads the following from a formula. It refuses a formula with anything else in the position of an integer.

| In the formula                                              | What the checker knows                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Sums, differences and products of integers                  | The polynomial, up to degree 4. So `a * b` and `b * a` are the same, and a square is not negative |
| `/` and `%` of integers                                     | The dividend is the divisor times the quotient plus the remainder, and the range of the remainder |
| The length of a string                                      | It is not negative, and the length of `a + b` is the sum of the two lengths                       |
| An element of an array or the result of an unknown function | One unknown integer for each distinct term. Equal indices are not known to give equal elements    |
| Floating-point order and zero tests                         | An integer rank and a separate NaN flag. The two zeros have the same rank                         |
| Any other Boolean predicate                                 | One unknown truth value for each distinct term                                                    |

**Floating-point ranks.** Negating a value negates its rank. An absolute value bounds its input and its negation, and a square is nonnegative if its input is not NaN. A square is not known to be strictly positive, because a positive input can underflow to zero. Ranks describe order only: they do not encode the value of a rounded sum or product, and `Object.is` still distinguishes the two zeros.

**Quantified premises.** A universal premise over a single integer can supply array bounds: `forall(0, xs.length, k => xs[k] >= 0n)` and `0 <= i && i < xs.length` let the checker certify `xs[i] >= 0n`. The premise must index an array with the bound variable. The checker tries up to four distinct integer indices that occur in array reads outside quantifiers, or zero if there are none, to check that the body is supported. Replay reconstructs those instances and keeps the range guard on each.

**Proofs without a certificate**

- A proof that needs general quantifier reasoning, general rounded arithmetic, bit operations, the content of a string, or two equal indices to give the same element.
- A proof that needs a case split that the formula does not contain, such as `a * a >= a`.
- A proof with more cases or longer sums than the search budget allows.

**What is still trusted.** The frontend, symbolic execution, the construction and inspection of Z3 expressions, the translation into inequalities, and Z3's satisfiability checks for preconditions. When a proof uses [the length limit](strings.md#the-longest-string) of a string or array, the recording marks its steps with `limited: true`, and verification and replay also trust Z3 to check that some input can reach a normal return. The emitted program is not certified.

## Typed memory

These contracts and classes are for code that writes numbers into typed arrays with a fixed layout, such as the vertex attributes of Three.js.

### Strided writes in isolated JavaScript

Run `vsc check --isolated strided-write.js` or use `verify` with `{ isolated: true }`. The [example](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/strided-write.js) writes three coordinates into an arbitrary row. The checker also accepts the [original setXYZ bodies](https://github.com/bhouston/verifyscript/blob/main/tests/strided-store.test.ts) from both Three.js attribute classes under replacement contracts.

| Clause                                                                     | Meaning                                                                                                                                              |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@requires stridedFloat64(this.array, this.stride, this.offset, 3, index)` | The view is a fixed, attached Float64Array with ordinary stable fields. Index, stride and offset are nonnegative safe integers, counted in elements. |
| `@requires completeRow(this.array)`                                        | The indexed row fits the view through its last stride element.                                                                                       |
| `@ensures writesRow(this.array, x, y, z)`                                  | The values are stored in order from `index * this.stride + this.offset`, and every other element has the value it had at the start.                  |
| `@ensures unchangedRange(this.saved, 0, this.saved.length)`                | A half-open interval of another fixed Float64Array is unchanged.                                                                                     |
| `@requires sharedFloat64(this.saved, this.array, 4)`                       | The saved view starts four elements after the array origin.                                                                                          |
| `@requires disjointStorage(this.array, this.saved)`                        | The two views share no cells. Without it they may overlap in either direction.                                                                       |

**Details**

- The width in `stridedFloat64` is a positive literal that must fit in the stride after the offset. The offset can be a sum of fields, literals and integer parameters, so `stridedFloat64(this.array, this.stride, this.offset + component, 1, index)` with `@ensures writesRow(this.array, value)` specifies a single-component store such as `setComponent(index, component, value)`.
- Without `completeRow`, the writes still have to prove their bounds. An impossible layout, or `completeRow` on an empty view, fails the precondition consistency check.
- `writesRow` compares as `Object.is` does. Every index must be inside the view, each address calculation is checked for safe integer arithmetic, and field permissions still apply. The evidence report has the original range clauses under `permissions.ranges`.
- A precondition `@requires this.flag === false` names a guard field: a branch `if (this.flag) ...` without `else` is dead and its statements are not checked. For example, `@requires this.normalized === false` excludes a normalization branch. A guard field cannot also be the view or a layout field.
- A method that calls another one with these clauses must state the views in its own contract.
- The model excludes resizable or detached buffers, concurrent modification and user-defined property access.

### Typed views

For executable comparisons, `new TypedStore('Float32', 64).view(4, 8)` creates an eight-element view at byte offset four. Use the same store object for shared storage.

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
