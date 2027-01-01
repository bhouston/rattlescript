# Should VerifyScript use Viper permissions?

Keep the existing engine and checked call frames. The most useful lesson from [Viper](https://viper.ethz.ch/tutorial/) is how to preserve a field across a loop when the loop can write that field on a different object. [#4017](https://github.com/bhouston/verifyscript/issues/4017) records a small failure and the acceptance test. The other clear gain is reasoning recursively about a list of arbitrary length. That requires a user-supplied shape predicate and a sound translation of its ownership assumptions.

## Reproduce the comparison

Run the repository setup in [CONTRIBUTING.md](../../../CONTRIBUTING.md). Install Java and extract the matching [ViperTools archive](https://github.com/viperproject/viper-ide/releases/tag/v.26.08-release). The measured run used ViperToolsMacARM, OpenJDK 27.0.1.1, Silicon 6b540aa4, the bundled Z3 4.16.0, Node 26.3 and VerifyScript dcc890520.

```sh
pnpm exec tsx docs/design/viper/run.mjs /path/to/extracted/tools
```

The tools directory contains `backends/viperserver.jar` and `z3/bin/z3`. The [runner](run.mjs) prints the temporary directory with all ten pairs of source files, exit codes, diagnostics, selected call summaries and elapsed milliseconds. Each Silver file gets a fresh JVM with one verifier, a 60 second timeout and a 32 MiB stack. The default stack overflowed on the box example. Silicon's default greedy permission search failed to find the read permission for the other upper bound. The run uses `--exhaleMode 1` throughout.

These are single observations on a busy machine. Silicon time includes JVM startup. The JavaScript files use one Node process and separate isolated verification calls. The first includes solver initialization. These measurements illustrate the cost of invoking the tools, with no estimate of steady-state solver throughput.

## What each proof needs

Counts are specification clauses in the good case, including preconditions, postconditions, loop invariants, decreases clauses and explicit read and write tags. One conjunction counts once. Types, predicate and function definitions, fold instructions and the binary64 library are extra. Silicon verifies partial correctness here. The JavaScript loop also has a termination measure.

| Case       | Silver clauses | JSDoc clauses | Silicon good / bad (ms) | VerifyScript good / bad (ms) |
| ---------- | -------------: | ------------: | ----------------------: | ---------------------------: |
| Two writes |              3 |             1 |             5362 / 2300 |                     537 / 64 |
| Call       |              5 |             4 |             4823 / 2818 |                    177 / 158 |
| Loop       |              4 |             3 |             5199 / 4138 |                    140 / 118 |
| List       |              4 |             1 |            2585 / 10023 |                      16 / 18 |
| Box union  |              5 |             5 |             3097 / 9783 |                    196 / 411 |

**Two writes.** Both tools prove the guarded claim and reject the unconditional one. In `a.take(b)`, the assignment to `b.x` destroys the first store if the references coincide. VerifyScript reports the alias and the original value 1. Silver must request `acc(a.x) && (a != b ==> acc(b.x))`. Asking unconditionally for two full permissions excludes the failing call. For the first three examples Silver uses integers for the copied or zeroed fields. The claims require no arithmetic, and JavaScript uses `Object.is` to compare even NaN and signed zeros.

**Call.** Both tools prove that clearing x preserves y and reject the opposite claim. Silicon verifies the body of `clear` separately and uses its contract at the call. VerifyScript's observer records a checked summary for `Point.clear`. The caller can keep y because the checker establishes the write set. The existing [checked frames](../checked-frames.md) already support this JSDoc.

```js
/** @reads none
 * @writes this.x
 * @ensures Object.is(this.x, 0)
 */
clear() { this.x = 0; }
```

**Loop.** Silicon transfers only permission to the receiver's x into the loop. The conditional permission for a distinct b stays outside. Silicon proves the guarded clause and rejects the other. VerifyScript reports failure for both with flag false. Neither witness replays. For the wrong clause, use flag true and the same point with x equal to 1. A stable write target would allow the engine to retain each other field value under a disequality guard. If the receiver can change or a call can reach additional targets, the check must still forget those values. This needs no new JSDoc.

**List.** Silicon proves that prepending increases the length by one and rejects an increase by two. The recursive predicate owns every link, so the proof applies to finite acyclic chains. Folding the new head packages the existing chain with one new link. VerifyScript rejects both calls to `result.size()` in the contract before proving anything. An ordinary JavaScript reference allows cycles. Inferring exclusive ownership from its type would silently restrict the inputs.

**Box union.** The example expands the three componentwise minimum writes followed by the three maximum writes from [the Three.js study](../../../packages/docs/docs/case-studies/threejs.md). Silver receives the four vectors directly. Its SMT floating-point domain uses 11 exponent bits and 53 significand bits. The min and max definitions propagate NaN and break zero ties by sign. The permission formula asks for each vector only once, including when inputs alias outputs. Both models require distinct lower and upper output vectors. Both tools prove the guarded contract and reject the unguarded one. Dropping the guard against the output lower vector also being the input upper vector loses information. With lower 5, upper 3, other lower 1 and other upper sharing lower, the maximum reads 1 and leaves 3 instead of 5.

## What carries over from Nagini

[Nagini's contract translator](https://github.com/viperproject/nagini/blob/master/src/nagini_translation/translators/contract.py) turns access to a Python field into a permission on a receiver and a field. It also supports predicates for groups of locations. A [fractional permission](https://github.com/viperproject/nagini/blob/master/src/nagini_translation/translators/permission.py) can authorize shared reads. Full permission permits a write. JavaScript would still need to establish that a property is a data field and account for getters, prototype changes, proxies and aliases.

[Nagini's float options](https://github.com/viperproject/nagini#readme) include an abstract default, reals and [IEEE binary32](https://github.com/viperproject/nagini/blob/master/src/nagini_translation/resources/float_ieee32.sil). None models JavaScript number directly. The box trial demonstrates that an SMT-specific binary64 domain is possible. A production translation would still own the semantics of each operation.

A Viper backend would add a JVM dependency to the npm workflow and require a different deployment for the browser. Silicon points to a failed Silver assertion. Recovering a source-level replay, preserving resource limits and checking certificates would require separate work. The paired results in [#1481](https://github.com/bhouston/verifyscript/issues/1481) support improving loop frames in the current engine without asking users for a permission calculus.
