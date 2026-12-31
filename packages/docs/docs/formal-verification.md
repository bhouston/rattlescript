---
description: See how formal verification checks a rule across permitted inputs, why AI agents make it practical and how it finds bugs that unit tests missed.
title: Why use formal verification?
sidebar_label: Formal verification
---

# Why use formal verification?

A test checks one input at a time. **Formal verification checks whether a rule holds for every input you allow** within the verifier’s model.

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

## Why it is practical now

Formal verification is decades old. Few teams used it, because the contracts, loop invariants and lemmas had to be written by hand, and that often took longer than writing the code.

Coding agents change the cost. They are good at the reasoning that a proof needs, and they do not tire of it.

- **The agent writes the contracts.** Give it the [setup prompt](agent-setup.md) and it adds contracts to your functions, one at a time. VerifyScript helps: it [infers many loop invariants](loop-invariants.md#sum-an-array-in-order) and [suggests guarantees](diagnostics.md#suggest-postconditions-and-loop-annotations).
- **The verifier checks the agent.** A proof does not depend on who wrote the code. If the agent is wrong, the check fails, and the counterexample gives the agent an exact input to fix.
- **You review the contract.** A few lines of `@requires` and `@ensures` state what the function promises. They are shorter than the implementation and easier to compare with what you asked for.

[Use it with AI agents](ai-agents.md) describes the workflow.

## What it finds in tested code

Formal verification complements unit tests. A test suite covers the inputs its authors thought of. A contract makes the solver search the rest.

We added contracts to widely used open-source projects that have test suites of their own, and found [hundreds of bugs](case-studies/index.md).

| Project                              | A bug that VerifyScript found                             |
| ------------------------------------ | --------------------------------------------------------- |
| [lodash](case-studies/lodash.md)     | `lastIndexOf` returned an index outside the array.        |
| [date-fns](case-studies/date-fns.md) | A calendar day skipped by a time zone broke 23 functions. |
| [Day.js](case-studies/dayjs.md)      | A negative duration became positive.                      |
| [PixiJS](case-studies/pixijs.md)     | Multiplying a matrix by itself gave a wrong matrix.       |

Many of these bugs need an input that nobody thought to test: a calendar day that a time zone skips, a duration of zero, a very large number or the same object passed twice.

## Where tests still help

The proof depends on the [verifier's model and assumptions](verification.md#what-you-still-have-to-trust). It assumes callers supply the declared types and respect the input limits. Keep tests that exercise real callers, payment services and the code that converts prices into cents. An unsupported or inconclusive check leaves the question open.

Try the [tutorial](tutorial.md) to turn a counterexample into a regression test.
