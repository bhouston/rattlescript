# Roadmap

VerifyScript asks whether contracts on ordinary JavaScript can be checked at build time, without a rewrite and without runtime cost. This page lists what works, what comes next and what remains open research. There are no dates.

Each feature ships with a program that verifies and a broken one that must fail.

## Working today

**Existing JavaScript and TypeScript**

- [JSDoc contracts](examples/discount.js) on functions and on class methods, without a runtime import
- Counterexamples for [failing branches, unmet caller obligations and unsafe arithmetic](examples/failing), with array cells and loop state
- Checked calls between modules connected by relative imports and re-exports
- Other functions are still checked when one function is unsupported

**Language coverage**

- Binary64 `number` by default, with [NaN, signed zeros, overflow and rounding](examples/failing/rounding.vts), alongside [checked integers and binary32](examples/native/samples.vts)
- [Strings](examples/slug.ts) as UTF-16 code units, and regular-expression tests for a regular subset
- `while`, [counted `for` and `for...of`](examples/count.js) loops, `break` and `continue`, with inferred invariants for common patterns
- [Array callbacks](examples/curve.js), arrays built locally with `push`, `Map` and `Set`, and record parameters
- Recursion with a decreasing measure, including mutual recursion
- `throw` of a standard error, `try`, `catch` and `finally`. The report names the functions that may throw

**The `.vts` language**

- Modules that [compile to JavaScript and TypeScript declarations](examples/native/triangular.vts). Nothing is emitted when a proof fails
- [Quantifiers, specification functions and ghost snapshots](examples/native/first.vts), [scalar type invariants](examples/native/byte.vts), and lemmas shared between modules
- Optional runtime checks on exported functions

**Trust and tooling**

- [Contract packs](packages/core/contracts/README.md) for parts of the JavaScript standard library, the DOM and Node, plus your own
- Reports of the trusted declarations each proof used, and checked certificates for linear arithmetic
- Generated regression tests from counterexamples
- An API session that reuses proofs of unchanged functions in memory
- Comparison of generated programs with Node, and self-checks of selected helpers in CI

## Next

1. **Accept more ordinary code.** Support [nullable parameters and results](https://github.com/bhouston/verifyscript/issues/271) and [explicit loop invariants in JSDoc](https://github.com/bhouston/verifyscript/issues/230).
2. **Make results repeatable.** Replace wall-clock solver budgets with a [deterministic limit](https://github.com/bhouston/verifyscript/issues/308), so a loaded machine gives the same answer as an idle one. Reduce [inconclusive floating-point queries](https://github.com/bhouston/verifyscript/issues/235).
3. **Report more in one run.** Keep checking a class after its [first unsupported method](https://github.com/bhouston/verifyscript/issues/282).
4. **Bring results into the editor.** The [TypeScript plugin](packages/docs/docs/editor.md) covers `.ts` and `.js` files. Build a language server for `.vts` files and for TypeScript 7, whose own server loads no plugins, and report the range of each problem from core.
5. **Scale to larger projects.** Keep proofs between runs, and discard them when code or trusted declarations change.

## Reducing what must be trusted

The translator, Z3, the JavaScript emitter and the runtime are [trusted](packages/docs/docs/internals/pipeline.md#where-a-mistake-can-cause-a-false-proof). Work in this direction includes comparing more emitted code with the intermediate representation, extending independently checked proofs beyond linear arithmetic, and documenting which lowering steps still need a correctness argument.

## Open research

A verified backend, full JavaScript semantics and verification of external runtime implementations remain open problems. They are not planned features.
