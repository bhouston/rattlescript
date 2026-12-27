---
title: Specifications, lemmas and induction
sidebar_label: Lemmas and induction
---

# Specifications, lemmas and induction

A [`.rts` module](../rts.md) can name a property with a `spec function`, prove a fact once with a `lemma function` and prove recursive code by induction. None of this appears in the emitted JavaScript.

## Specify an algorithm

A search can return a matching index and still skip the first match. The [first-match example](https://github.com/bhouston/rattlescript/blob/main/examples/native/first.rts) proves a stronger guarantee by describing the entire prefix before the result.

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

- `forall(lo, hi, i => ...)` checks every integer in the half-open interval. `exists` requires at least one witness. On an empty interval, `forall` is true and `exists` is false. Even an existential predicate must be defined at every candidate index.
- A `spec function` names a pure expression. It must contain one return statement and be defined on all its inputs. Specifications can compose earlier specifications.
- A `ghost const` records a proof-only value. The compiler rejects references to it in executable conditions or results. Neither the snapshot nor the specification function appears in emitted code.
- Once a callee is proven, callers can rely on its declared postconditions. If those guarantees are too weak, strengthen the contract. The verifier still expands functions without postconditions.

## Reuse a proof in a native module

A private `lemma function` proves a property of its inputs. For example, [stride.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/stride.rts) checks that the last component of an interleaved attribute lies within a vertex stride.

```text
lemma function fits(stride: bigint, offset: bigint, width: bigint): void
  requires 0n <= offset && 0n < width && offset + width <= stride;
  ensures offset + width - 1n < stride;
{
  assert offset + width <= stride;
}
```

Write `fits(stride, offset, width);` as a standalone statement. The verifier checks the precondition at that point and makes the proven guarantee available on that path. RattleScript checks the lemma independently, even if nobody calls it. The compiler erases both the lemma and its calls.

Lemmas take scalar or read-only array parameters, return `void` and need at least one `ensures` clause. They can use local reasoning, specifications and other lemmas. Library effects, calls to executable functions and using a lemma as a value are unsupported.

A TypeScript or JavaScript file states a lemma as a [function with `@lemma`](../jsdoc.md#state-and-use-a-lemma) and uses it in a comment before a statement.

## Share proofs between native modules

Mark a proof with `export spec function` or `export lemma function`. For example, save these declarations in `prefix.rts`.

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
import { extend, zeroPrefix } from './prefix.rts';

export function advance(a: readonly bigint[], i: int): int
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, result);
{
  extend(a, i);
  return i + 1;
}
```

Pass the caller to `check` or `build`. RattleScript follows relative `.rts` imports, checks each dependency once and emits only the requested modules and those whose [types they import](publishing.md#share-types-between-native-modules). The imports, proof declarations and lemma calls disappear from JavaScript and declaration files. A verification session rechecks dependent callers after a proof changes.

Files can [repeat function names](../tsconfig.md), and an import can rename a function. Cycles, default and namespace imports, re-exports and importing executable functions are unsupported.

## Prove mutually recursive calls

A group of mutually recursive functions or lemmas uses simultaneous induction. Give every member a nonnegative integer `decreases` expression. Each call within the group must establish the target preconditions and a strictly smaller measure than the caller had at entry. For example, `even(n)` and `odd(n)` on nonnegative bigints can both decrease `n` and call each other on `n - 1n` when `n > 0n`. Each member may use the smaller call's declared postconditions. The verifier publishes the group only after every proof succeeds. Editing one body invalidates the group and its transitive callers. This proof does not bound JavaScript stack use.

## Prove a lemma by induction

A lemma can call itself with an explicit integer measure. In [monotone.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/monotone.rts), the lemma proves that the product of two consecutive nonnegative integers grows with the starting value.

```text
lemma function monotone(i: bigint, j: bigint): void
  requires 0n <= i && i <= j;
  ensures i * (i + 1n) <= j * (j + 1n);
  decreases j;
{
  if (i < j) monotone(i, j - 1n);
}
```

When `i === j`, the two products are equal. On the other path the verifier checks the recursive precondition and proves that the new measure is nonnegative and strictly smaller. Only then can it use the guarantee for `j - 1n`. The induction adds no recursive calls to the emitted JavaScript.

## Give a scalar type an invariant

[byte.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/byte.rts) defines a byte as a number that satisfies a named predicate.

```text
/** @numeric int */
spec function isByte(value: number): boolean {
  return 0 <= value && value <= 255;
}

export type Byte = number where isByte;
```

RattleScript checks the predicate on arguments, return values, and writes to explicitly typed locals. This works for direct annotations such as `Byte`, also beside `null` or `undefined` as in `Byte | null`, in the file of the type and in files that import it. Any other use is an error, such as a second name in `type Small = Byte` or an array element. The generated declaration exposes `Byte` as a TypeScript alias for `number`. An external TypeScript caller still has to enforce the range.

## Use a helper's implementation in a proof

Suppose `next(n)` returns `n + 1n` but promises only `result > n`. By default, a caller can prove that the result increases, but cannot prove the exact increment. For a proof that depends on the implementation, pass `--inline-calls` to `check` or `build`, or set `{ inlineCalls: true }` in `verify` or `compile`. Emitted JavaScript is unchanged.

Inspired by [esverify](https://github.com/levjj/esverify#supported-features), this option expands one level of direct calls to verified functions with postconditions. Calls inside the expanded body use the usual rules. Functions with a `decreases` clause keep their summaries, and functions without postconditions are expanded as usual. Preconditions still apply. Expansion shares the caller's expression budget and can make verification more expensive.
