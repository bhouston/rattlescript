# VerifyScript and TheoremTS

VerifyScript already borrows [TheoremTS’s idea of turning counterexamples into regression tests](https://github.com/theoremts/theorem#counterexamples-as-regression-tests). Preserving **object identity** is essential when turning a solver result into a test. Two arguments can have identical fields yet behave differently depending on whether they refer to the same object.

This comparison covers [VerifyScript at 4abf229](https://github.com/bhouston/verifyscript/tree/4abf229) and [TheoremTS at 0551ca3](https://github.com/theoremts/theorem/tree/0551ca3ab853823b2c6235e82d3303a0595ea242). It draws on source and examples.

## Starting with TypeScript

Both tools use Z3 to check preconditions and postconditions. TheoremTS also offers a path into an unannotated project. Its [CLI](https://github.com/theoremts/theorem#the-five-commands) can scan for hazards, suggest predicates and extract contracts from guards or schemas. A suggested requirement still needs review. Adding a nonzero divisor requirement, for instance, could rule out an input the API should handle.

VerifyScript’s [CLI](../../packages/cli/src/cli.ts) focuses on checking and building. A maintainer supplies the intended contract up front. For existing JavaScript, JSDoc lets the maintainer do that without introducing executable expressions. This choice matters for nullable data. [TheoremTS’s inline helpers](https://github.com/theoremts/theorem#writing-contracts) do nothing at runtime, but JavaScript evaluates arguments before calling them. A property access can throw unless deferred inside an arrow. Conversely, [VerifyScript’s imported helpers](../../packages/core/src/annotations.ts) can enforce a precondition at runtime, useful for callers outside the verified code, at the cost of retaining checks in production.

## From scalar failures to shared objects

In [brokenClamp](../../examples/failing/clamp.ts), the upper branch returns its input. With arguments `(9n, 0n, 5n)`, the result exceeds five. VerifyScript can generate a Node test that checks the range against the real export. The [regression suite](../../tests/regression.test.ts) demonstrates how the same test catches an error and passes after a repair. Both tools can assert a contract instead of recording the buggy result as the expected value.

Now consider a faulty version of [VerifyScript’s swapFrom example](../../packages/docs/docs/classes.md#check-class-methods-in-isolation).

```js
this.x = p.y;
this.y = p.x;
```

Start with coordinates `(2, 7)`. Passing a separate point with those coordinates gives the expected `(7, 2)`. Passing the receiver itself gives `(7, 7)` because the first write changes the second read. VerifyScript’s isolated verifier reports the alias. At the original comparison revision, test generation covered scalar functions. Today, `--isolated --float64 --gen-tests swap.test.mjs` can replay this failure for a named exported class with plain numeric fields.

[TheoremTS’s generator](https://github.com/theoremts/theorem/blob/0551ca3ab853823b2c6235e82d3303a0595ea242/packages/cli/src/gen-tests.ts) reconstructs simple object arguments and reuses a binding when model references coincide. It counts skipped cases, too. It still excludes class methods and predicates involving `old()`, so those two features matter when choosing a tool for this example. VerifyScript has a useful foundation here. Its renderer walks structured expressions, whereas TheoremTS rewrites contract text. VerifyScript’s [method replay](../../packages/core/src/method-replay.ts) saves entry values in local variables before invoking the method.

## Action items for VerifyScript

1. **Done** · **Explain skipped tests.** Expose counts and reasons through the API and JSON output. Test a mixed file with one runnable failure and one unsupported predicate. The [mixed-input test](../../tests/regression.test.ts) checks generated and skipped counts and the diagnostic index for each reason.
2. **Done** · **Preserve identity.** Build fixtures for concrete, flat numeric objects. Test shared references, equal but distinct objects and transitive aliases. Skip incomplete models with a reason. The [fixture generator](../../packages/core/src/method-replay.ts) reuses one object per alias group. The [tests](../../tests/regression.test.ts) include equal but distinct inputs and incomplete field sets.
3. **Done** · **Replay isolated methods.** For exported classes with ordinary fields, snapshot each required `old()` value before invocation. Generate a test that fails on the in-place swap above and passes after saving `p.x` before the first write. Keep module execution confined to the test run. The [swap test](../../tests/regression.test.ts) runs the generated file against both versions. It calls the exported prototype on plain objects without invoking constructors. Nested fields and method calls remain outside this subset.
