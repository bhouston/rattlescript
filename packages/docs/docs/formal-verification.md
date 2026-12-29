---
description: See how formal verification checks a rule across permitted inputs and how a counterexample can reveal a bug that unit tests missed.
title: Why use formal verification?
sidebar_label: Formal verification
---

# Why use formal verification?

A test asks what happens on a particular input; **formal verification asks whether a rule holds for every input you allow**, and this page shows the difference on one checkout function.

## Can two valid discounts make a bill negative?

A shop takes a coupon and store credit off a price. Each discount is limited to the price. Save this as `checkout.js`. All amounts are whole cents.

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

- **Types** say that the result is a `bigint`. That includes negative numbers.
- **A test** with `amountDue(100n, 10n, 20n)` returns `70n`, as expected.
- **The contract** asks whether the amount due can ever be negative when both discounts meet their limits.

Run `vsc checkout.js` after [installing the CLI](index.md). VerifyScript translates the function and the contract into mathematical statements and asks a solver to break the rule. It finds a counterexample: on a one-cent purchase, a one-cent coupon and one cent of credit are each valid, and together they leave a balance of **−1 cent**.

## What a proof buys you

Suppose the shop caps the total discount at the price. Keep the contract and replace the return statement with these two lines.

```js
const due = price - coupon - credit;
return due > 0n ? due : 0n;
```

The check now reports `1 verified, 0 diagnostics`. A positive balance stays positive and every other balance becomes zero. That covers every permitted combination of price, coupon and credit, including ones nobody thought to test.

Keep the check in [continuous integration](tutorial.md#8-run-it-in-ci), so the same contract catches a later edit that breaks the guarantee.

## Would giving everything away pass?

Yes. `return 0n` also satisfies `result >= 0n`. Run `vsc check --review checkout.js` to see an input for which the contract allows two results, and the simple replacements that it allows.

To protect the shop as well as the customer, add these two promises to the same JSDoc comment.

```text
 * @ensures coupon + credit < price || result === 0n
 * @ensures coupon + credit >= price || result === price - coupon - credit
```

Now the customer pays exactly the remaining balance when the discounts fall short, and zero when they cover the bill. Both rules verify for the fixed function. Returning zero for every order breaks the second rule.

A short contract gives reviewers something concrete to check against the business decision, including when [an AI agent wrote the implementation](ai-agents.md). Someone still has to decide whether unused credit should be saved for the next order. None of these guarantees addresses that question.

## Where tests still help

The proof depends on the [verifier's model and assumptions](verification.md#what-you-still-have-to-trust). It assumes callers supply the declared types and respect the input limits. Keep tests that exercise real callers, payment services and the code that converts prices into cents. An unsupported or inconclusive check leaves the question open.

Try the [tutorial](tutorial.md) to turn a counterexample into a regression test.
