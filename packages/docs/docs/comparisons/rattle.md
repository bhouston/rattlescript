---
sidebar_label: Rattle
---

# VerifyScript versus Rattle

[Anthropic’s Rattle](https://github.com/anthropics/rattle) is a Rust-like language with contracts and proofs written in AnTT, which inspired VerifyScript, and this page gives one result two named guarantees in both tools.

## Give callers more than one guarantee

Split an integer into two ordered parts that add up to the input.

### Rattle

In [Rattle’s example](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/by_hand/clauses/src/lib.rt), `result.0` and `result.1` select the tuple’s two elements. Here are the two postconditions.

```text
ensures sum { result.0 + result.1 ≡ n }
ensures ordered { result.0 ≤ result.1 }
```

The function takes a `u8` below 100. For 7 it returns `(3, 4)`. Both promises hold because 3 + 4 is 7 and 3 ≤ 4.

### VerifyScript

The [TypeScript example](https://github.com/bhouston/verifyscript/blob/main/examples/comparisons/halves.ts) returns a record and gives each guarantee a name. The caller `largerHalf` uses both guarantees.

```ts
/**
 * @requires n >= 0n
 * @ensures sum: result.low + result.high === n
 * @ensures ordered: result.low <= result.high
 */
export function halves(n: bigint): { readonly low: bigint; readonly high: bigint } {
  const low = n / 2n;
  return { low, high: n - low };
}

/**
 * @requires n >= 0n
 * @ensures 2n * result >= n
 */
export function largerHalf(n: bigint): bigint {
  const pair = halves(n);
  return pair.high;
}
```

The caller proves `2n * pair.high >= n` without knowing how the split was calculated. Since `high` is at least `low`, doubling `high` gives at least their sum, which is `n`. These two guarantees still allow a split of zero and the entire input. To require nearly equal halves, add `@ensures result.high - result.low <= 1n`.

## What carries over

In TypeScript and JavaScript, give each guarantee a name after its [`@ensures` tag](../diagnostics.md#name-individual-guarantees). A failure then identifies the guarantee by name.

Rattle’s [backend theorem](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md) relates a model of x86-64 Linux execution to its intermediate representation. VerifyScript checks contracts at the source level. It has no equivalent backend proof. The [trust assumptions](../verification.md#what-you-still-have-to-trust) include the translator, JavaScript emitter and runtime.
