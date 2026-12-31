---
sidebar_label: Overview
---

# Compare VerifyScript with other tools

Each guide shows the same task in two tools. The VerifyScript examples use TypeScript with [JSDoc contracts](../jsdoc.md#check-a-typescript-function). To try one, install `verifyscript` and `@verifyscript/core` as development dependencies, save the function in `example.ts` and run `npx vsc check example.ts`.

## JavaScript and TypeScript tools

| Tool                                          | What it offers                                       | How to do it in VerifyScript                                                                           |
| --------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [fast-check](fast-check.md)                   | Generated tests and shrinking of failing inputs      | State a numeric property once and run `vsc check` to look for counterexamples and prove the contract.  |
| [LemmaScript](lemmascript.md)                 | Specifications in TypeScript comments                | Put `@requires` and `@ensures` in a JSDoc comment above the function.                                  |
| [Theorem](theoremts.md)                       | Contract suggestions and tests from counterexamples  | Run `vsc suggest` to find candidate contracts and `vsc check --gen-tests` to save a failing case.      |
| [FormalJS and TLA-ts](../exports/formaljs.md) | Model checking of npm packages                       | Prove a function contract for all permitted inputs and export a Lean model for independent checking.   |
| [formver-ts](formver-ts.md)                   | Runtime checks for callers of verified functions     | Build a copy with `vsc build --checked-exports` and import that copy in the application.               |
| [esverify](esverify.md)                       | Contracts for functions passed as arguments          | Give a callback a TypeScript type alias with its own contract.                                         |
| [RefScript](refscript.md)                     | Refinement types and inferred array bounds           | State the relationship between an index and its array in `@requires`. Use a counted loop for the scan. |
| [JaVerT](javert.md)                           | Reasoning about JavaScript property reads and writes | Verify the method and test its field assumptions on real objects with `assertDataFields`.              |

## Verification languages

| Tool                | What it offers                                    | How to do it in VerifyScript                                                                 |
| ------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Rattle](rattle.md) | Multiple guarantees about one result              | Name each postcondition and use them together at the call site.                              |
| [Dafny](dafny.md)   | Quantified loop invariants and termination checks | Describe the part of an array already searched with `forall` and track the remaining length. |
| [Verus](verus.md)   | Induction and reusable proofs in Rust             | Give recursive functions a decreasing measure and share facts with lemmas.                   |

For a first example, follow the [tutorial](../tutorial.md). For a language feature, see [supported JavaScript and TypeScript](../supported.md).
