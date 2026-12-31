---
sidebar_label: Dafny
---

# VerifyScript versus Dafny

[Dafny](https://dafny.org/) is a language with built-in contracts, loop invariants and termination checks. Compare the proofs of the [linear search example](https://dafny.org/dafny/OnlineTutorial/guide#arrays) in both tools.

## Prove a search found the first match

For `[0n, 3n, 5n]`, a contract that only promises a nonzero element allows index 1 or index 2. To require index 1, describe the elements the search passed over.

### Dafny

A quantified invariant describes the prefix before the current position. This loop starts with `i` equal to zero.

```text
while i < a.Length && a[i] == 0
  invariant 0 <= i <= a.Length
  invariant forall j :: 0 <= j < i ==> a[j] == 0
  decreases a.Length - i
{
  i := i + 1;
}
```

When the loop stops, either `i` is the length or `a[i]` is nonzero. The invariant rules out any earlier match.

### VerifyScript

In [firstNonzero](https://github.com/bhouston/verifyscript/blob/main/examples/comparisons/first-nonzero.ts), `forall` checks every index from its lower bound up to, but excluding, its upper bound. The loop invariant says all earlier elements are zero. The last `@ensures` uses `exists` to promise that the function returns an index inside the array exactly when a nonzero element exists.

```ts
/**
 * @numeric int
 * @ensures 0 <= result && result <= items.length
 * @ensures forall(0, result, (i) => items[i] === 0n)
 * @ensures result === items.length || items[result] !== 0n
 * @ensures (result < items.length) === exists(0, items.length, (i) => items[i] !== 0n)
 */
export function firstNonzero(items: readonly bigint[]): number {
  let index = 0;
  /**
   * @invariant 0 <= index && index <= items.length
   * @invariant forall(0, index, (i) => items[i] === 0n)
   * @decreases items.length - index
   */
  while (index < items.length && items[index] === 0n) {
    index = index + 1;
  }
  return index;
}
```

## What carries over

Both loops use a [quantified invariant](../jsdoc.md#loop-invariants-and-assertions) for the prefix and measure progress by the number of elements left.
