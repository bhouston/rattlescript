---
sidebar_label: Overview
---

# Choose a proof or model to export

Start with the question you want a reviewer or CI job to answer.

| Question                                                                             | What to produce                                                                       | How to check it                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Does the translated function satisfy its contract for every permitted integer input? | [Lean 4 file](lean.md) from `vsc export-lean`                                         | Run Lean with warnings as errors.                                        |
| Do these proof steps still establish the goals in my source?                         | [Linear proof JSON](lean.md#save-and-replay-a-certificate) from `generateLinearProof` | Run `replayLinearProof` with the current source and the saved recording. |
| Does the published export satisfy the contract on these inputs?                      | [TLA-ts model](tla-ts.md) from `vsc export-tla`                                       | Model check the installed package with TLA-ts.                           |

[FormalJS](formaljs.md) accepts Lean and TLA-ts files. Its runner can check both for the same package. Keep the package version, source and contract together so that a reviewer can regenerate the files.

## What about Z3?

VerifyScript uses Z3 internally. It does not currently export standalone [SMT-LIB 2](https://smt-lib.org/language.shtml) files. The expressions in a linear proof recording need declarations and a query before a solver can check them.

Here is a hand-written example of one [solver query](https://microsoft.github.io/z3guide/docs/logic/basiccommands/) for the discount function. Save it as `discount.smt2` and run `z3 discount.smt2`.

```lisp
(set-logic QF_LIA)
(declare-const price Int)
(declare-const coupon Int)
(assert (and (>= price 0) (>= coupon 0)))
(check-sat)
(define-fun result () Int (ite (>= coupon price) 0 (- price coupon)))
(assert (< result 0))
(check-sat)
```

The first answer, `sat`, says the preconditions admit inputs. The second, `unsat`, says none of them makes the result negative. This query covers one guarantee. It leaves the other postconditions and the connection to JavaScript unchecked. A solver must do the reasoning again each time it reads this file.
