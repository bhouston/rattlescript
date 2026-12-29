# Compare VerifyScript with other verifiers

Choose a tool you know or a task you want to perform. Each guide shows the corresponding VerifyScript code and explains which guarantees carry over.

## How the JavaScript and TypeScript tools compare

| Tool                          | What it offers                                       | How to do it in VerifyScript                                                                           |
| ----------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [LemmaScript](lemmascript.md) | Specifications in TypeScript comments                | Put `@requires` and `@ensures` in a JSDoc comment above the function.                                  |
| [Theorem](theoremts.md)       | Contract suggestions and tests from counterexamples  | Run `vsc suggest` to find candidate contracts and `vsc check --gen-tests` to save a failing case.      |
| [formver-ts](formver-ts.md)   | Runtime checks for callers of verified functions     | Build a copy with `vsc build --checked-exports` and import that copy in the application.               |
| [esverify](esverify.md)       | Contracts for functions passed as arguments          | Give a callback a TypeScript type alias with its own contract.                                         |
| [RefScript](refscript.md)     | Refinement types and inferred array bounds           | State the relationship between an index and its array in `@requires`. Use a counted loop for the scan. |
| [JaVerT](javert.md)           | Reasoning about JavaScript property reads and writes | Verify the method and test its field assumptions on real objects with `assertDataFields`.              |

## Verification languages

| Tool                | What it offers                                    | How to do it in VerifyScript                                                                 |
| ------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Rattle](rattle.md) | Multiple guarantees about one result              | Name each postcondition and use them together at the call site.                              |
| [Dafny](dafny.md)   | Quantified loop invariants and termination checks | Describe the part of an array already searched with `forall` and track the remaining length. |
| [Verus](verus.md)   | Induction and reusable proofs in Rust             | Give recursive functions a decreasing measure and share facts with lemmas.                   |

For a first example, follow the [JavaScript tutorial](../../packages/docs/docs/tutorial.md). For a language feature such as `await` or a particular array method, see [supported JavaScript and TypeScript](../../packages/docs/docs/supported.md).
