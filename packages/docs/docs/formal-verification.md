---
description: See how formal verification checks a rule across permitted inputs and how a counterexample can reveal a bug that unit tests missed.
title: Why use formal verification?
sidebar_label: Formal verification
---

# Why use formal verification?

A test asks what happens on a particular input. **Formal verification asks whether a rule holds for every input you allow.** You write that rule as a contract. VerifyScript translates your function and the contract into mathematical statements, then asks a solver to find a way to break the rule.

## Can two valid discounts make a bill negative?

A shop takes a coupon and store credit off a price. Each discount is limited to the price. Can the shop still end up owing the customer money?

Save this as `checkout.js`. All amounts are whole cents.

```js
/**
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}
```

- **Types** tell us that the result is a `bigint`. That includes negative numbers.
- **A test** with `amountDue(100n, 10n, 20n)` returns `70n`, just as we expect.
- **The contract** asks whether the amount due can ever be negative when both discounts meet their individual limits.

Run `vsc checkout.js` after [installing the CLI](index.md). VerifyScript finds a counterexample. On a one-cent purchase, a one-cent coupon and one cent of credit are each valid. Together they leave a balance of **−1 cent**.

## What a proof buys you

Suppose the shop accepts both discounts and caps the total discount at the price. Keep the contract and replace the return statement with these two lines.

```js
const due = price - coupon - credit;
return due > 0n ? due : 0n;
```

Run the check again. It reports `1 verified, 0 diagnostics`. You can see the proof in the two branches. A positive balance stays positive. Every other balance becomes zero. That covers every permitted combination of price, coupon and credit, including ones nobody thought to test.

Keep the check in [continuous integration](tutorial.md#8-run-it-in-ci). If a later edit breaks the guarantee, the same contract can catch it.

## Would giving everything away pass?

Yes. `return 0n` also satisfies `result >= 0n`. Run `vsc check --review checkout.js` to see which simple replacements the contract allows.

To protect the shop as well as the customer, add these two promises to the same JSDoc comment.

```text
 * @ensures coupon + credit < price || result === 0n
 * @ensures coupon + credit >= price || result === price - coupon - credit
```

Now the customer pays exactly the remaining balance when the discounts fall short. When they cover the bill, the customer pays zero. Both rules verify for the fixed function. Returning zero for every order breaks the second rule.

A short contract gives reviewers something concrete to check against the business decision, including when [an AI agent wrote the implementation](ai-agents.md). In this example, someone still has to decide whether unused credit should be saved for the next order. None of these guarantees addresses that question.

## Where tests still help

The proof depends on the [verifier's model and assumptions](verification.md#what-you-still-have-to-trust). It assumes callers supply the declared types and respect the input limits. Keep tests that exercise real callers, payment services and the code that converts prices into cents. An unsupported or inconclusive check leaves the question open.

Try the [tutorial](tutorial.md) to turn a counterexample into a regression test, or see [five more checkout rules](case-studies/checkout.md).
