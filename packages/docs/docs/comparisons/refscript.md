---
sidebar_label: RefScript
---

# VerifyScript versus RefScript

[RefScript](https://github.com/UCSD-PL/refscript) adds predicates to TypeScript types. It can express that an index belongs to a particular array and [infer bounds inside a loop](https://ranjitjhala.github.io/static/refinement_types_for_typescript.pdf#page=4).

## Tie an index to an array

### RefScript

The [RefScript paper](https://ranjitjhala.github.io/static/refinement_types_for_typescript.pdf#page=2) gives array access a dependent type. In the paper’s notation, the index type depends on the particular array passed in.

```text
type idx<a> = { v:nat | v < len(a) }
get : <T>(a:T[], i:idx<a>) => T
```

For an array of length two, only 0 and 1 inhabit `idx<a>`. A caller must establish that its index has this type before calling `get`.

### VerifyScript

In VerifyScript, put the relationship between the arguments on the function. The [lookup example](https://github.com/bhouston/verifyscript/blob/main/examples/lookup.js) uses `int` for safe integers and specifies which element the caller gets back.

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

For a range independent of other arguments, define a [scalar refinement](../vts/proofs.md#give-a-scalar-type-an-invariant) such as a byte between 0 and 255.

## Check a scan

Start with a [counted loop](../loop-invariants.md#start-without-one). VerifyScript can infer `0 <= i && i <= samples.length`. The guard `i < samples.length` supplies the stricter bound for a read. Equality is valid at the end of the scan, including when the array is empty.

RefScript distinguishes immutable arrays from read-only views. VerifyScript assumes a dense, stable array during the scan. A TypeScript `readonly` annotation alone cannot keep another reference from shortening it.
