# Core API guide

Use `@verifyscript/core` to check files from Node.js, without the CLI.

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

Each diagnostic has a `file`, `line`, `column` and `message`. A failed check can also have a `counterexample`, which maps each name to its value as a string. `abstract: true` marks a model that may describe a state the program never reaches. Reproduce such an input in JavaScript before you treat it as a bug. [Diagnostics](diagnostics.md) explains each kind of result.

The file names on this page are from the [example gallery](https://github.com/bhouston/verifyscript/blob/main/examples/README.md). The `vsc` commands need the [CLI](tutorial.md#1-install), and the [CLI guide](cli-guide.md) covers its exit codes and build output.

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

`check` and `build` show the number of explicit preconditions and postconditions for each verified function. Each entry also shows the effective default for plain `number` after applying per-function annotations. Explicit numeric types keep their own semantics. The counts reflect source clauses even when several return paths create separate proof obligations. Parameter refinements do not count as explicit preconditions. Return refinements and the status of applicable built-in checks, such as index bounds and safe arithmetic, appear separately. A function with no postconditions can pass those checks without establishing its intended result.

For CI, run `vsc check --require-postconditions discount.js`. This policy requires at least one explicit postcondition other than literal `true` on every checked executable function returning a value, including private and imported helpers. It exempts void functions, specification functions and lemmas. Return refinements alone do not qualify. Isolated mode applies the policy to the selected projections and counts the original JSDoc tags, including guarantees about writes. Unannotated methods outside that selection remain unchecked.

A missing guarantee produces a diagnostic and exit code 1. The same flag on `build` prevents emission. Omit the flag to allow safety-only checks. This is a syntax check for the presence of a clause. More complicated tautologies and incomplete specifications can still pass.

`check --json` includes a `summaries` array in the order of `verified`. Each summary includes the numeric policy (`numericMode`) and the interpretation of plain `number` (`defaultNumber`). Use `onSummary` with any verification run to collect the same entries in Node, including reused proofs.

```ts
import { verify, type ContractSummary } from '@verifyscript/core';

const summaries: ContractSummary[] = [];
const report = await verify(['discount.js'], {
  requirePostconditions: true,
  onSummary: (summary) => summaries.push(summary),
});
console.log(summaries, report.diagnostics);
```

## Limit the solver

Every solver attempt has two limits. Reaching either one can make a check inconclusive, never verified, and the diagnostic says which one it was.

| Option               | Default                                   | Unit                           | Depends on the machine |
| -------------------- | ----------------------------------------- | ------------------------------ | ---------------------- |
| `queryResourceLimit` | 8,000,000, or 12,000,000 in isolated mode | Z3 resource units              | No                     |
| `queryTimeoutMs`     | 60,000                                    | Milliseconds of processor time | Only on its speed      |

Use `queryResourceLimit` to give a hard query more work, or to fail faster. It applies to the main attempt at each query. Sampling, retries and the [search for a simple counterexample](diagnostics.md#read-a-model) have fixed limits. Z3 counts a resource unit for each internal step, so checking the same function with the same options stops at the same point, however fast or busy the machine is and whatever else is checked. The count for a query can change with another Z3 version.

`queryTimeoutMs` applies to every attempt. It counts the processor time of the whole process, so other programs on the machine do not use it up. A browser cannot measure that, so there it is time on the clock. A low value makes the result depend on the speed of the machine. Some steps of Z3 look at neither limit. If an attempt uses half the time limit more, but at least five seconds, the checker stops the solver. It also does so after ten times the limit on the clock. That function is then inconclusive, with `The solver did not stop at its time limit`, and the others are still checked.

The solver can also run out of memory, at 1 GB. That function is then inconclusive, and the others are still checked. Counterexamples found before that point are reported without the search for simpler values.

`onQuery` and `vsc check --trace-solver` report `resources`, `resourceLimit` and `timeoutMs` for each attempt.

## Caching and evidence

These functions keep proofs between runs, show what a proof used, and check a proof a second time.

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

Each call rereads the sources and contract packs, checks types and rebuilds the verification input. A successful proof from the previous completed call is reusable when the settings, lowered function (including locations and library assumptions) and all its dependencies match. Even an implementation edit that preserves a callee’s public contract can trigger a fresh proof of its callers. Moving code to a new line can also invalidate a proof. The session keeps this data in memory and discards failed results.

The report includes the usual `verified` names and `diagnostics`. The `checked` count records functions submitted for fresh verification and `reused` counts successful proofs carried forward. Functions blocked by a frontend error or a failed dependency contribute to neither count. The `declarations` list names the declaration files that the check read, so that a watcher can follow them.

### Inspect proof evidence and restrict trusted contracts

```sh
vsc check --evidence --require-certificates clamp.vts
vsc build --types node --approved-contracts es,node buffer.vts
```

Use `verifyWithEvidence(paths, options)` from `@verifyscript/core` or `check --evidence` for a JSON report. Each verified function has an `evidence` entry with its proof inputs and ordered `goals`. Each goal identifies the source location, the potential `violation` ruled out, the query result and the proof method. For example, clamp's preconditions have a `sat` witness from the solver. Each postcondition has an `unsat` result for its violation, marked `checked-linear-certificate` when certificate checking succeeds or `solver` under default settings. Several paths may generate goals at the same location. Failed functions appear in diagnostics and have no evidence entry.

For an `unsat` goal, inspect `support.used` to see which groups of assumptions suffice to prove it. These groups cover external return contracts, receiver field bounds, abstract reads, the growth contract and callee summaries. For example, a goal can depend on `Meter.sample` while another in the same function needs only the lower bound on `m.capacity`. The audit removes one group at a time and asks a separate solver whether the violation remains impossible. If `support.minimal` is true, removing any remaining group admits a violation. Other sufficient sets may exist. If a query is inconclusive or the audit reaches its limits, the remaining set is conservative. Witnesses have no support report.

This audit uses the solver even for certified proofs. The certificate covers the original query. Entry requirements, path conditions and the semantics of primitives such as byte decoding remain fixed. An empty list therefore does not imply freedom from trusted code. The enclosing function's `trusted` declarations and `callees` still enumerate conservative transitive dependencies. A method's preconditions generate caller obligations. Its declared guarantees remain trusted even when the caller's goals have certificates.

By default all [packs that `lib` and `types` select](contracts.md) are allowed, and so are contracts in the `.d.ts` files of the project and of the [packages you import](contracts.md#limit-what-is-trusted). So are the functions with [`@trusted`](contracts.md#trust-a-function-of-your-own). Set `approvedContracts` to a list of pack names, package names, `.d.ts` paths or paths of files with trusted functions, or use `--approved-contracts es,node`. To reject all of them use `approvedContracts: []` or `--approved-contracts none`. Approval alone loads nothing. An unapproved bundled pack is not loaded, so code that needs it fails. An unapproved contract declaration in the project always fails the check, and so does an import from an unapproved package. Approving a pack also approves the files it references. Approval compares names and resolved paths only. Review pack contents and any changes separately.

### Save and replay a linear proof

```ts
import { generateLinearProof, replayLinearProof } from '@verifyscript/core';

const files = ['clamp.vts'];
const { proof, diagnostics } = await generateLinearProof(files);
if (!proof) throw new Error(JSON.stringify(diagnostics));
const saved = JSON.stringify(proof);
const report = await replayLinearProof(files, JSON.parse(saved));
```

Generation returns a complete versioned proof only if every check succeeds. It records ordered goals, original formulas and, for each branch, nonnegative decimal weights or the steps of a derivation. Replay rebuilds the obligations from the current files and options, compares every premise and goal, and checks the weights or steps against the newly reconstructed inequalities. It skips witness search and solver checks for unsatisfiability. Z3 still checks precondition feasibility and supplies the expression representation.

Use the same resolved file paths, source order and numeric settings. Changing even one premise can invalidate the recording despite the new theorem still being true. Missing, extra, unsupported and invalid steps produce diagnostics. The recording includes absolute file paths and symbolic formulas, so review it before sharing.

### Require checked certificates

```ts
const report = await verify(['clamp.vts'], { requireCertificates: true });
```

Both `verify` and `compile` accept this opt-in API option. Inspired by [formver-ts](https://github.com/n3m6/formver-ts), VerifyScript checks each successful unsatisfiability proof against the original query and assumptions. It splits Boolean combinations of integer comparisons into cases and writes each case as a list of inequalities between polynomials with integer coefficients. Bounded Fourier–Motzkin elimination then looks for a certificate of one of two kinds. A separate checker uses exact `bigint` arithmetic to confirm it. This option checks certificates in memory.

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

Negating a floating-point value negates its rank. The checker knows that an absolute value bounds its input and its negation, and that a square is nonnegative if its input is not NaN. It makes no strict positivity claim about a square, because a positive input can underflow to zero. These ranks describe order only. They do not encode the value of a rounded sum or product, and `Object.is` still distinguishes the two zeros.

A universal premise over a single integer can supply array bounds. For example, `forall(0, xs.length, k => xs[k] >= 0n)` and `0 <= i && i < xs.length` let the checker certify `xs[i] >= 0n`. The premise must index an array with the bound variable. The checker tries up to four distinct integer indices that occur in array reads outside quantifiers. If there are none, it uses zero to check that the body is supported. It reconstructs those instances during replay and keeps the range guard on each.

If any proof lacks a certificate, verification fails with the message `The solver rules out "Postcondition failed", but this proof has no certificate that the independent checker can check`, and compilation emits nothing. Even valid properties can fail this check. There is no certificate for a proof that needs general quantifier reasoning, general rounded arithmetic, bit operations, the content of a string, or two equal indices to give the same element. A proof that needs a case split that the formula does not contain has none, such as `a * a >= a`, and neither has one with more cases or longer sums than the search budget allows. The checker still trusts the frontend, symbolic execution, Z3 expression construction and inspection, translation into inequalities, and Z3's satisfiability checks for preconditions. When a proof uses [the length limit](strings.md#the-longest-string) of a string or array, the recording marks its steps with `limited: true`. Verification and replay also trust Z3 to check that some input can reach a normal return in that case. It does not certify the emitted program.

## Typed memory

These contracts and classes are for code that writes numbers into typed arrays with a fixed layout, such as the vertex attributes of Three.js. Most projects do not need them.

### Strided writes in isolated JavaScript

Run `vsc check --isolated strided-write.js` or use `verify` with `{ isolated: true }`. The [example](https://github.com/bhouston/verifyscript/blob/main/examples/isolated/strided-write.js) writes three coordinates into an arbitrary row. The checker also accepts the [original setXYZ bodies](https://github.com/bhouston/verifyscript/blob/main/tests/strided-store.test.ts) from both Three.js attribute classes under replacement contracts.

- `@requires stridedFloat64(this.array, this.stride, this.offset, 3, index)` describes a fixed, attached Float64Array with ordinary stable fields. The index, stride and offset are nonnegative safe integers in elements. The positive literal width must fit in the stride after the offset. The offset may be a sum of fields, literals and integer parameters, so `stridedFloat64(this.array, this.stride, this.offset + component, 1, index)` with `@ensures writesRow(this.array, value)` specifies a single-component store such as `setComponent(index, component, value)`.
- `@requires completeRow(this.array)` requires the indexed row through its last stride element to fit the view. Without this clause the actual writes still have to prove their bounds. An impossible layout or a complete-row claim on an empty view fails the precondition consistency check.
- `@ensures writesRow(this.array, x, y, z)` requires the values in order starting at `index * this.stride + this.offset`. At the end, every other element must have the value it had at the start. The comparison is that of `Object.is`. Every index must be inside the view. Each address calculation is checked for safe integer arithmetic. Field permissions still apply. The evidence report includes the original range clauses under `permissions.ranges`.
- `@ensures unchangedRange(this.saved, 0, this.saved.length)` additionally protects a half-open interval of another fixed Float64Array. By default the views may overlap in either direction. `@requires sharedFloat64(this.saved, this.array, 4)` places the start of the saved view four elements after the array origin. `@requires disjointStorage(this.array, this.saved)` rules out overlapping cells.

The body can use the supported statements of any other method. A precondition `@requires this.flag === false` names a guard field: a branch `if (this.flag) ...` without `else` is then dead and its statements are not checked. For example, `@requires this.normalized === false` excludes a normalization branch. A guard field cannot also be the view or a layout field. A method that calls another one with these clauses must state the views in its own contract. This model excludes resizable or detached buffers, concurrent modification and user-defined property access.

### Typed views

For executable comparisons, `new TypedStore('Float32', 64).view(4, 8)` creates an eight-element view at byte offset four. Use the same store object for shared storage. `subarray(begin, end)` shares storage and `slice(begin, end)` copies. `set(source, offset)` snapshots the source. Indices and element ranges must be nonnegative, integral and in bounds. Use `get(index)` and `put(index, value, normalized?)` for scalar access. Supported homogeneous formats include Float32/64 and signed or unsigned 8/16/32-bit integers. Integer normalization accepts the Three.js unit range, signed for signed formats. Mixed formats, resizing, shared-memory races and NaN payload identity are outside the model.

## Look up a symbol

The generated reference has the signature, options and fields of every export.

- [`verify`](api/core/functions/verify.md) and its [`Options`](api/core/interfaces/Options.md).
- [`compile`](api/core/functions/compile.md) and its [`CompileReport`](api/core/interfaces/CompileReport.md).
- [`loadProject`](api/core/functions/loadProject.md), for project loading.
- [`Report`](api/core/interfaces/Report.md) and [`Diagnostic`](api/core/interfaces/Diagnostic.md), for the fields of a report.
- [All symbols](api/core/index.md).
