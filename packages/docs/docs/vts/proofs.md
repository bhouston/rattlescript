---
title: Specifications, lemmas and induction
sidebar_label: Lemmas and induction
---

# Specifications, lemmas and induction

This page shows how a [`.vts` module](../vts.md) names a property with a `spec function`, proves a fact once with a `lemma function` and proves recursive code by induction, none of which appears in the emitted JavaScript.

## Specify an algorithm

A `spec function` names a property that contracts and invariants can use. In the [first-match example](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts), it says that no element before the result matches, so the search cannot skip the first match.

```text
// The prefix before the result contains no matches.
spec function allZero(items: readonly bigint[], end: int): boolean {
  return end <= items.length && forall(0, end, i => items[i] === 0n);
}

export function firstNonzero(items: readonly bigint[]): int
  ensures 0 <= result && result <= items.length;
  ensures allZero(items, result);
  ensures result === items.length || items[result] !== 0n;
  ensures (result < items.length) === exists(0, items.length, i => items[i] !== 0n);
{
  let index = 0;
  while (index < items.length && items[index] === 0n)
    invariant 0 <= index && index <= items.length;
    invariant allZero(items, index);
    decreases items.length - index;
  {
    ghost const before = index;
    index = index + 1;
    assert before < index;
  }
  return index;
}
```

`forall(lo, hi, i => ...)` checks every integer in the half-open interval, and `exists` requires at least one. The `ghost const` records a value that only the proof uses. Callers of `firstNonzero` rely on its postconditions.

**Limits.**

- A `spec function` contains one return statement and is defined on all its inputs. It can call earlier specifications.
- On an empty interval, `forall` is true and `exists` is false. The predicate of `exists` must also be defined at every index.
- Executable conditions and results cannot refer to a `ghost const`.
- If the postconditions of a callee are too weak for a caller, strengthen the contract. The verifier expands only functions without postconditions.

## Reuse a proof in a native module

A `lemma function` proves a property of its inputs once. In [stride.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/stride.vts), it proves that the last component of an interleaved attribute lies within a vertex stride.

```text
lemma function fits(stride: bigint, offset: bigint, width: bigint): void
  requires 0n <= offset && 0n < width && offset + width <= stride;
  ensures offset + width - 1n < stride;
{
  assert offset + width <= stride;
}
```

Write `fits(stride, offset, width);` as a standalone statement. The verifier checks the precondition there and makes the guarantee available on that path. VerifyScript checks the lemma even if nothing calls it. A TypeScript or JavaScript file states a lemma as a [function with `@lemma`](../jsdoc.md#state-and-use-a-lemma).

**Limits.**

- A lemma takes scalar or read-only array parameters, returns `void` and needs at least one `ensures` clause.
- It can use specifications and other lemmas. It cannot call executable or library functions, and it cannot be used as a value.

## Share proofs between native modules

Mark a proof with `export spec function` or `export lemma function`. Save these declarations as `prefix.vts`.

```ts
export spec function zeroPrefix(a: readonly bigint[], end: int): boolean {
  return end <= a.length && forall(0, end, i => a[i] === 0n);
}

export lemma function extend(a: readonly bigint[], i: int): void
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, i + 1);
{}
```

A neighboring module can import both names.

```ts
import { extend, zeroPrefix } from './prefix.vts';

export function advance(a: readonly bigint[], i: int): int
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, result);
{
  extend(a, i);
  return i + 1;
}
```

Pass the caller to `check` or `build`. VerifyScript follows relative `.vts` imports, checks each dependency once and emits only the requested modules and those whose [types they import](publishing.md#share-types-between-native-modules). A verification session rechecks dependent callers after a proof changes.

**Limits.**

- Files can [repeat function names](../tsconfig.md), and an import can rename a function.
- Cycles, default and namespace imports, re-exports and imports of executable functions are unsupported.

## Prove a lemma by induction

A lemma can call itself if it has an integer measure after `decreases`. In [monotone.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/monotone.vts), the lemma proves that the product of two consecutive nonnegative integers grows with the starting value.

```text
lemma function monotone(i: bigint, j: bigint): void
  requires 0n <= i && i <= j;
  ensures i * (i + 1n) <= j * (j + 1n);
  decreases j;
{
  if (i < j) monotone(i, j - 1n);
}
```

When `i === j`, the two products are equal. On the other path the verifier checks the recursive precondition and proves that the new measure is nonnegative and strictly smaller. Only then can it use the guarantee for `j - 1n`.

## Prove mutually recursive calls

Give every member of a group of mutually recursive functions or lemmas a nonnegative integer `decreases` expression. For example, `even(n)` and `odd(n)` on nonnegative bigints can both decrease `n` and call each other on `n - 1n` when `n > 0n`.

Each call within the group must establish the preconditions of its target and a strictly smaller measure than the caller had at entry. In return, each member can use the postconditions of the smaller call.

**Limits.**

- The verifier publishes the group only after every proof succeeds. Editing one body invalidates the group and its transitive callers.
- The proof does not bound JavaScript stack use.

## Give a scalar type an invariant

[byte.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/byte.vts) defines a byte as a number that satisfies a named predicate.

```text
/** @numeric int */
spec function isByte(value: number): boolean {
  return 0 <= value && value <= 255;
}

export type Byte = number where isByte;
```

VerifyScript checks the predicate on arguments, return values and writes to explicitly typed locals, in the file of the type and in files that import it.

**Limits.**

- Annotate with the type directly, as in `Byte` or `Byte | null`. Any other use is an error, such as a second name in `type Small = Byte` or an array element.
- The generated declaration exposes `Byte` as a TypeScript alias for `number`, so an external TypeScript caller still has to enforce the range.

## Use a helper's implementation in a proof

For a proof that depends on the body of a callee and not only on its postconditions, pass `--inline-calls` to `check` or `build`, or set `{ inlineCalls: true }` in `verify` or `compile`. Suppose `next(n)` returns `n + 1n` but promises only `result > n`. By default a caller can prove that the result increases. With the option it can also prove the exact increment.

**Limits.**

- The option, inspired by [esverify](https://github.com/levjj/esverify#supported-features), expands one level of direct calls to verified functions with postconditions. Calls inside the expanded body use the usual rules.
- Functions with a `decreases` clause keep their summaries. Preconditions still apply.
- Expansion shares the caller's expression budget and can make verification slower.
