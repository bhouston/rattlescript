# VerifyScript and RefScript

[RefScript](https://github.com/UCSD-PL/refscript) is a research checker for TypeScript. Its strongest lesson for VerifyScript is how to **infer routine loop bounds** while leaving the programmer in charge of what a function promises. VerifyScript at `4abf229` already supports [scalar refinements](../../examples/native/byte.vts) such as a byte constrained to the range 0 through 255. RefScript also lets a refinement refer to another argument, so an index can carry information about which array it belongs to.

## Which facts should a programmer have to write?

Consider a loop that walks an array from left to right. In the [Refined TypeScript paper’s reduce example](https://ranjitjhala.github.io/static/refinement_types_for_typescript.pdf#page=4), the callback expects an index valid for the array being reduced. The checker tracks the initial and updated values of the loop counter separately. It generates constraints at the point where those values meet on successive iterations. Solving them and using the loop guard lets it establish that the index passed to the callback is in bounds. The author supplies the callback contract and the checker works out the local arithmetic.

In [VerifyScript’s findNonzero](../../examples/native/scan.vts), the programmer writes both of these clauses.

```text
invariant 0 <= index && index <= items.length;
decreases items.length - index;
```

The distinction between `<=` and `<` matters. An empty array starts with the counter equal to the length. An all-zero array ends there. Only inside the guarded read must the index be strictly smaller. A suggestion based on copying the guard verbatim would fail on both cases.

VerifyScript’s explicit clauses give a reviewer a short explanation of why the scan stays in range and terminates. The [engine](../../packages/core/src/engine.ts) checks the invariant on entry and after an iteration, and checks progress separately. The cost shows up when porting a collection of ordinary loops. At `4abf229`, the frontend rejected a missing invariant. The [frontend](../../packages/core/src/frontend.ts) now infers these bounds for simple integer scans. RefScript also infers local arithmetic facts in the callback example, where proving an access safe leaves termination as a separate question.

## When is a length stable?

A read-only view can still refer to an array that another reference can shrink. [RefScript’s array interface](https://goto.ucsd.edu/~pvekris/docs/pvekris-thesis.pdf#page=130) distinguishes read-only access from immutability. The latter permits a precise relationship between the length property and the array’s logical length. This distinction guards against stale bounds, but also makes it harder to verify a scan over a shared mutable collection.

[VerifyScript assumes dense, stable arrays](../../packages/docs/docs/verification.md#what-is-checked) for the scan. This keeps the contract small and works well for synchronous code with controlled inputs. If support expands to arbitrary callbacks, a callback that removes the last element could invalidate an earlier length check. Any inference feature needs to respect that limit.

## Action items for VerifyScript

1. **Done** · **Suggest simple bounds first.** For a zero-based counter incremented by one under a strict length guard, suggest the inclusive invariant above. Test the empty, all-zero and early-exit cases. Keep the termination measure explicit. The [scan tests](../../tests/inferred-loops.test.ts) cover all three inputs. VerifyScript infers the bound automatically and accepts an explicit measure.
2. **Done** · **Verify every suggestion.** Reuse the existing entry and preservation checks before displaying a candidate. Change the increment to two and confirm that the suggestion disappears because the counter can overshoot. The [step-of-two test](../../tests/inferred-loops.test.ts) checks the actual behavior. The verifier replaces the invalid bound with a checked overshoot bound and stride congruence. It still rejects the invalid inclusive bound when supplied explicitly.
3. **Open** · **Track stability across calls.** Before extending inference to callbacks, record which array each bound depends on. Test that a call capable of shrinking an alias blocks reuse of the bound until a fresh check establishes it. The [array model](../../packages/docs/docs/verification.md#what-is-checked) still assumes stable inputs. Callback effects need to invalidate dependent bounds.
