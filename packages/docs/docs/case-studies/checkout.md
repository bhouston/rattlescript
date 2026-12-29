---
title: 'Checkout: money that has to add up'
---

# Checkout: money that has to add up

Checkout is a worked example, not someone else's project. We wrote five short functions for this page, put a contract on each, and planted one bug in each.

- **Verified:** all five functions, in their fixed versions.
- **Found:** the five bugs that we planted, each with an input that shows it. This study found no bug in anyone else's code, because it checked none.

**Split a one-cent bill between two people, and each of them pays nothing.** The function gives each payer half, the tests pass, and a cent is lost. VerifyScript finds that input from one line of contract. The counterexamples on this page are real output from VerifyScript.

## How it was integrated

A checkout does simple arithmetic with rules that are easy to state: the shares add up to the total, a refund never exceeds the payment, a reservation is never negative. Each rule is a line of contract in the comment above a function, in JavaScript or TypeScript. There is no configuration: `verifyscript check` takes the file.

`@requires` is what the caller must provide. `@ensures` is what the function promises, and a name such as `addsUp` before a promise is optional. Money is held in whole cents as `bigint`, so nothing here is about floating-point rounding.

The functions are each one to three lines long, and each buggy version passes the unit tests shown beside it. To try one, [install the CLI](../tutorial.md#1-install), save the file and run the command shown. The solver may print different inputs from the ones below. The line numbers are those of the files in `failing/`, which start with a comment.

## What it found

Each example shows the contract with the buggy code, the error, and the correct behavior with its fix.

| Business rule                                                           | Example                                                         |
| ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| The two shares of a bill add up to the total                            | [Split a bill](#split-a-bill)                                   |
| A discount is the exact percentage, rounded down to a cent              | [Take a percentage off](#take-a-percentage-off)                 |
| A line gets its share of an order discount, also when the order is free | [Share a discount across lines](#share-a-discount-across-lines) |
| A refund never exceeds what was paid and not yet refunded               | [Refund a payment](#refund-a-payment)                           |
| A reservation is never negative and never oversells                     | [Reserve stock](#reserve-stock)                                 |

### Split a bill

Two people split a total. This version gives each of them half.

```ts
/**
 * Split a total between two payers. The first pays any odd cent.
 * @requires total >= 0n
 * @ensures addsUp: result.first + result.second === total
 * @ensures fair: 0n <= result.first - result.second && result.first - result.second <= 1n
 */
export function splitInTwo(total: bigint): { readonly first: bigint; readonly second: bigint } {
  const half = total / 2n;
  return { first: half, second: half };
}
```

These tests pass:

```ts
expect(splitInTwo(1000n)).toEqual({ first: 500n, second: 500n });
expect(splitInTwo(0n)).toEqual({ first: 0n, second: 0n });
```

```console
$ verifyscript check split.ts
split.ts:6:21  Postcondition failed [addsUp]
  6 |  * @ensures addsUp: result.first + result.second === total
    |                     ^
  Counterexample  total = 1, $result.first = 0, $result.second = 0
0 verified, 1 diagnostics
```

`bigint` division drops the remainder, so an odd total loses a cent. The fix computes one share and gives the rest to the other person:

```ts
const second = total / 2n;
return { first: total - second, second };
```

### Take a percentage off

```js
/**
 * Take a percentage off a price. A fraction of a cent goes to the store.
 * @param {bigint} price
 * @param {bigint} percent
 * @returns {bigint}
 * @requires price >= 0n && 0n <= percent && percent <= 100n
 * @ensures inRange: 0n <= result && result <= price
 * @ensures capped: (price - result) * 100n <= price * percent
 * @ensures withinOneCent: price * percent < (price - result + 1n) * 100n
 */
export function percentOff(price, percent) {
  return price - (price / 100n) * percent;
}
```

The last two promises say that the discount is the exact percentage, rounded down to a cent. They multiply instead of dividing, so the contract itself does no rounding. These tests pass because their prices are whole dollars:

```js
expect(percentOff(10000n, 20n)).toBe(8000n);
expect(percentOff(2500n, 0n)).toBe(2500n);
expect(percentOff(5000n, 100n)).toBe(0n);
```

```console
$ verifyscript check percent-off.js
percent-off.js:11:28  Postcondition failed [withinOneCent]
  11 |  * @ensures withinOneCent: price * percent < (price - result + 1n) * 100n
     |                            ^
  Counterexample  price = 2, percent = 51, $result = 2
0 verified, 1 diagnostics
```

Dividing first throws away the cents. The counterexample is tiny, but the same bug charges 1049 cents instead of 1000 for half off a $19.99 item. The fix multiplies first:

```js
return price - (price * percent) / 100n;
```

### Share a discount across lines

An order-level discount has to be attributed to individual lines, for example to work out a partial refund.

```js
/**
 * The share of an order discount that belongs to one line, rounded down.
 * @param {bigint} discount
 * @param {bigint} line
 * @param {bigint} order
 * @returns {bigint}
 * @requires 0n <= discount && discount <= order
 * @requires 0n <= line && line <= order
 * @ensures capped: 0n <= result && result <= line
 * @ensures roundsDown: order === 0n || (result * order <= discount * line && discount * line < (result + 1n) * order)
 */
export function discountShare(discount, line, order) {
  return (discount * line) / order;
}
```

```js
expect(discountShare(1000n, 2500n, 10000n)).toBe(250n);
expect(discountShare(0n, 2500n, 10000n)).toBe(0n);
expect(discountShare(100n, 100n, 300n)).toBe(33n);
```

```console
$ verifyscript check discount-share.js
discount-share.js:15:10  Division by zero
  15 |   return (discount * line) / order;
     |          ^
  Counterexample  discount = 0, line = 0, order = 0
0 verified, 1 diagnostics
```

No promise failed here. Division by zero is a built-in check, and a `bigint` division by zero throws a `RangeError` at runtime. An order made up of free items reaches it. The fix returns early:

```js
if (order === 0n) return 0n;
return (discount * line) / order;
```

### Refund a payment

```js
/**
 * Refund a request, limited to what was paid and not yet refunded.
 * @param {bigint} paid
 * @param {bigint} refunded
 * @param {bigint} requested
 * @returns {bigint}
 * @requires 0n <= refunded && refunded <= paid && requested >= 0n
 * @ensures neverOverpays: refunded + result <= paid
 * @ensures nonnegative: result >= 0n
 * @ensures honoured: result === requested || refunded + result === paid
 */
export function refundable(paid, refunded, requested) {
  return requested <= paid ? requested : paid - refunded;
}
```

The tests cover a partial refund, a request for too much and a second refund:

```js
expect(refundable(5000n, 0n, 2000n)).toBe(2000n);
expect(refundable(5000n, 0n, 9000n)).toBe(5000n);
expect(refundable(5000n, 2000n, 1000n)).toBe(1000n);
```

```console
$ verifyscript check refundable.js
refundable.js:10:28  Postcondition failed [neverOverpays]
  10 |  * @ensures neverOverpays: refunded + result <= paid
     |                            ^
  Counterexample  paid = 1, refunded = 1, requested = 1, $result = 1
0 verified, 1 diagnostics
```

The payment was already refunded in full and the function refunds it again. It compares the request with the original payment instead of what is left. The fix:

```js
const remaining = paid - refunded;
return requested < remaining ? requested : remaining;
```

### Reserve stock

Counts are JavaScript numbers. The `int` type means a safe integer.

```js
/**
 * How many units can be reserved, given stock on hand and units already held.
 * @param {int} onHand
 * @param {int} held
 * @param {int} wanted
 * @returns {int}
 * @requires onHand >= 0 && held >= 0 && wanted >= 0
 * @ensures bounded: 0 <= result && result <= wanted
 * @ensures neverOversells: result === 0 || held + result <= onHand
 * @ensures fills: result === wanted || held + result >= onHand
 */
export function reserve(onHand, held, wanted) {
  return Math.min(wanted, onHand - held);
}
```

```js
expect(reserve(10, 0, 3)).toBe(3);
expect(reserve(10, 8, 5)).toBe(2);
expect(reserve(10, 10, 1)).toBe(0);
```

```console
$ verifyscript check reserve.js
reserve.js:10:22  Postcondition failed [bounded]
  10 |  * @ensures bounded: 0 <= result && result <= wanted
     |                      ^
  Counterexample  onHand = 1, held = 2, wanted = 0, $result = -1
0 verified, 1 diagnostics
```

More units are held than exist, which can happen after a stock count is corrected downwards. The function then reserves a negative number. There are two possible fixes. If `held <= onHand` really always holds, say so in `@requires`, and VerifyScript will check the callers it verifies. Otherwise handle it:

```js
const available = Math.max(0, onHand - held);
return Math.min(wanted, available);
```

## Where the contracts and fixes are

The code is in [examples/checkout](https://github.com/bhouston/verifyscript/tree/main/examples/checkout) of the VerifyScript repository: the fixed versions with their contracts in `checkout.js` and `split.ts`, and the buggy versions in `failing/`. All five fixes verify:

```console
$ verifyscript check checkout.js split.ts
✓ percentOff
  1 precondition, 3 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
✓ discountShare
  2 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
✓ refundable
  1 precondition, 3 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
✓ reserve
  1 precondition, 3 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
✓ splitInTwo
  1 precondition, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
5 verified, 0 diagnostics
```

The proofs cover every permitted input, not a sample, under the [stated model and assumptions](../verification.md#what-you-still-have-to-trust).

## What this does not show

- **These bugs are not beyond testing.** One more well-chosen test would catch each of them, and so might a property-based test. The contract saves you from having to think of the input.
- **A proof is only as good as its contract.** A function that must only return at least zero could always return zero. `verifyscript check --review` looks for [simple replacements like that](../diagnostics.md#check-whether-a-contract-permits-a-simpler-implementation).
- **Only these functions are covered.** `discountShare` rounds each share down, so the shares can add up to less than the discount. Its contract says nothing about who gets the leftover cents. Databases, currencies, concurrent requests and unverified callers are also outside the proof.

From `examples/checkout`, run `verifyscript check --require-clause-coverage --json checkout.js split.ts`. The [clause report](../diagnostics.md#find-clauses-that-did-not-get-a-proof) lists 13 proved postconditions and six preconditions that callers must meet.

After reviewing the examples, try `verifyscript replay failing/*.js failing/split.ts`. [Replay](../cli-guide.md#replay-a-counterexample) executes code in Node. It confirms the percentage, refund and reservation failures. It skips the division by zero and the predicate on the two fields of the split result. All five still fail the static check.

The [test for this page](https://github.com/bhouston/verifyscript/blob/main/tests/checkout-example.test.ts) runs the unit tests above against both versions, and checks that each buggy version fails at the contract shown.
