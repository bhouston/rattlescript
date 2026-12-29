---
sidebar_label: Rattle
---

# VerifyScript and Rattle

[Anthropic’s Rattle](https://github.com/anthropics/rattle) is a Rust-like language with contracts and proofs written in AnTT. Rattle inspired VerifyScript’s approach to keeping contracts beside the code they describe.

## Give callers more than one guarantee

Rattle’s [`halves` example](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/by_hand/clauses/src/lib.rt) returns two values. One guarantee says they add up to the input. Another says they are in order.

In [VerifyScript’s version](https://github.com/bhouston/verifyscript/blob/main/examples/native/halves.vts), return a record and give each guarantee a name.

```text
export function halves(n: bigint): { readonly low: bigint; readonly high: bigint }
  requires n >= 0n;
  ensures sum: result.low + result.high === n;
  ensures ordered: result.low <= result.high;
{
  const low = n / 2n;
  return { low, high: n - low };
}
```

A caller can prove `2n * pair.high >= n` without knowing how the split was calculated. Since `high` is at least `low`, doubling `high` gives at least their sum, which is `n`. These two guarantees still allow a split of zero and the entire input. To require nearly equal halves, add `ensures result.high - result.low <= 1n;`.

## Apply the same idea to JavaScript

Use one [`@requires` or `@ensures` tag](../jsdoc.md) per condition. For example, [lookup](https://github.com/bhouston/verifyscript/blob/main/examples/lookup.js) requires an index in bounds and promises the exact element at that index. The caller must supply a dense array whose contents stay stable during the read.

## What the proof covers

Rattle’s [backend theorem](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md) relates a model of x86-64 Linux execution to its intermediate representation. VerifyScript checks source-level obligations with Z3. It has no equivalent backend proof. The [trust assumptions](../verification.md#what-you-still-have-to-trust) include the translator, JavaScript emitter and runtime.
