---
sidebar_label: Dafny
---

# VerifyScript versus Dafny

[Dafny](https://dafny.org/) is a language with built-in contracts, loop invariants and termination checks. Its [linear search example](https://dafny.org/dafny/OnlineTutorial/guide#arrays) uses a quantified invariant to show that an unsuccessful search examined every element.

## Prove a search found the first match

Suppose you want the first nonzero element of `[0n, 3n, 5n]`. A contract that only promises a nonzero element allows either index 1 or index 2. To require index 1, describe the elements the search passed over.

### Dafny

Use a [quantified invariant](https://dafny.org/dafny/OnlineTutorial/guide#arrays) to describe the prefix before the current position. This loop starts with `i` equal to zero.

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

In [firstNonzero](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts), `forall` takes a lower bound, an exclusive upper bound and a predicate. The loop uses the same prefix property as its caller.

```text
spec function allZero(items: readonly bigint[], end: int): boolean {
  return end <= items.length && forall(0, end, i => items[i] === 0n);
}

export function firstNonzero(items: readonly bigint[]): int
  ensures 0 <= result && result <= items.length;
  ensures allZero(items, result);
  ensures result === items.length || items[result] !== 0n;
{
  let index = 0;
  while (index < items.length && items[index] === 0n)
    invariant 0 <= index && index <= items.length;
    invariant allZero(items, index);
    decreases items.length - index;
  {
    index = index + 1;
  }
  return index;
}
```

Both loops measure progress by the number of elements left. Each iteration decreases it by one. See [loop invariants](../loop-invariants.md) for the equivalent JSDoc syntax.
