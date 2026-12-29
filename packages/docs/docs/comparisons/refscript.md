---
sidebar_label: RefScript
---

# VerifyScript versus RefScript

[RefScript](https://github.com/UCSD-PL/refscript) adds predicates to TypeScript types and can [infer bounds inside a loop](https://ranjitjhala.github.io/static/refinement_types_for_typescript.pdf#page=4), and this page ties an index to its array in both tools.

## Tie an index to an array

### RefScript

The [RefScript paper](https://ranjitjhala.github.io/static/refinement_types_for_typescript.pdf#page=2) gives array access a dependent type. In the paper’s notation, the index type depends on the particular array passed in.

```text
type idx<a> = { v:nat | v < len(a) }
get : <T>(a:T[], i:idx<a>) => T
```

For an array of length two, only 0 and 1 inhabit `idx<a>`. A caller must establish that its index has this type before calling `get`.

### VerifyScript

Put the relationship between the arguments on the function. The [lookup example](https://github.com/bhouston/verifyscript/blob/main/examples/lookup.js) uses `int` for safe integers and specifies which element the caller gets back.

```js
/**
 * @param {readonly int[]} samples
 * @param {int} index
 * @returns {int}
 * @requires 0 <= index && index < samples.length
 * @ensures result === samples[index]
 */
export function lookup(samples, index) {
  return samples[index];
}
```

## What carries over

- A range independent of other arguments carries over as a [scalar refinement](../vts/proofs.md#give-a-scalar-type-an-invariant), such as a byte between 0 and 255.
- Inferred loop bounds carry over for a [counted loop](../loop-invariants.md#start-without-one): VerifyScript infers `0 <= i && i <= samples.length`, and the guard `i < samples.length` supplies the stricter bound for a read.
- Array immutability does not. RefScript distinguishes immutable arrays from read-only views. VerifyScript assumes a dense, stable array during the scan. A TypeScript `readonly` annotation alone cannot keep another reference from shortening it.
