---
sidebar_label: Dafny
---

# VerifyScript and Dafny

[Dafny](https://dafny.org/) is a language with built-in contracts, loop invariants and termination checks. Its [linear search example](https://dafny.org/dafny/OnlineTutorial/guide#arrays) uses a quantified invariant to show that an unsuccessful search examined every element.

## Prove a search found the first match

Suppose you want the first nonzero element of `[0n, 3n, 5n]`. A contract that only promises a nonzero element allows either index 1 or index 2. To require index 1, describe the elements the search passed over.

In VerifyScript’s [firstNonzero](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts), the following expression says every element before `index` is zero. The upper bound is exclusive.

```text
forall(0, index, i => items[i] === 0n)
```

The function names this property `allZero(items, index)`. It uses it as a loop invariant and promises `allZero(items, result)` on return. If the result equals the array length, the entire array must be zero. Otherwise the result points to a nonzero element and every earlier element is zero.

## Show the loop stops

Dafny can [infer a decreasing measure](https://dafny.org/dafny/OnlineTutorial/Termination) from a loop guard. VerifyScript also infers progress for [simple scans](../loop-invariants.md#start-without-one). To make the argument explicit, write `decreases items.length - index;`. Each step leaves one fewer element to search.
