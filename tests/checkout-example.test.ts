/// <reference types="@rattlescript/core/jsdoc" />
import { basename } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { amountDue } from '../examples/amount-due.js';
import * as checkout from '../examples/checkout/checkout.js';
import { splitInTwo } from '../examples/checkout/split.js';
import { amountDue as badAmountDue } from '../examples/failing/amount-due.js';
import { discountShare as badDiscountShare } from '../examples/checkout/failing/discount-share.js';
import { percentOff as badPercentOff } from '../examples/checkout/failing/percent-off.js';
import { refundable as badRefundable } from '../examples/checkout/failing/refundable.js';
import { reserve as badReserve } from '../examples/checkout/failing/reserve.js';
import { splitInTwo as badSplitInTwo } from '../examples/checkout/failing/split.js';

const good = { ...checkout, splitInTwo, amountDue };
const bad: typeof good = {
  percentOff: badPercentOff,
  discountShare: badDiscountShare,
  refundable: badRefundable,
  reserve: badReserve,
  splitInTwo: badSplitInTwo,
  amountDue: badAmountDue,
};

test('the checkout examples verify', async () => {
  const report = await verify([
    'examples/checkout/checkout.js',
    'examples/checkout/split.ts',
    'examples/amount-due.js',
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(Object.keys(good).toSorted());
}, 30_000);

// The solver may choose other inputs, so pin the contract and not the values.
test.each([
  ['examples/checkout/failing/percent-off.js', 'Postcondition failed', 'withinOneCent'],
  ['examples/checkout/failing/discount-share.js', 'Division by zero', undefined],
  ['examples/checkout/failing/refundable.js', 'Postcondition failed', 'neverOverpays'],
  ['examples/checkout/failing/reserve.js', 'Postcondition failed', 'bounded'],
  ['examples/checkout/failing/split.ts', 'Postcondition failed', 'addsUp'],
  ['examples/failing/amount-due.js', 'Postcondition failed', undefined],
])(
  '%s fails at the intended contract',
  async (file, message, clause) => {
    const { verified, diagnostics } = await verify([file]);
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => [basename(d.file), d.message, d.clause])).toEqual([
      [basename(file), message, clause],
    ]);
    expect(diagnostics[0].counterexample).toBeDefined();
    expect(diagnostics[0].abstract).toBeFalsy();
  },
  30_000,
);

// The case study says a few ordinary tests miss each bug. Keep that true.
test.each([
  ['fixed', good],
  ['buggy', bad],
])('the %s versions pass the ordinary unit tests in the case study', (_, shop) => {
  expect(shop.percentOff(10000n, 20n)).toBe(8000n);
  expect(shop.percentOff(2500n, 0n)).toBe(2500n);
  expect(shop.percentOff(5000n, 100n)).toBe(0n);

  expect(shop.discountShare(1000n, 2500n, 10000n)).toBe(250n);
  expect(shop.discountShare(0n, 2500n, 10000n)).toBe(0n);
  expect(shop.discountShare(100n, 100n, 300n)).toBe(33n);

  expect(shop.refundable(5000n, 0n, 2000n)).toBe(2000n);
  expect(shop.refundable(5000n, 0n, 9000n)).toBe(5000n);
  expect(shop.refundable(5000n, 2000n, 1000n)).toBe(1000n);

  expect(shop.reserve(10, 0, 3)).toBe(3);
  expect(shop.reserve(10, 8, 5)).toBe(2);
  expect(shop.reserve(10, 10, 1)).toBe(0);

  expect(shop.splitInTwo(1000n)).toEqual({ first: 500n, second: 500n });
  expect(shop.splitInTwo(0n)).toEqual({ first: 0n, second: 0n });
});

test('the inputs in the case study separate the buggy versions from the fixed ones', () => {
  expect([bad, good].map((shop) => shop.percentOff(1999n, 50n))).toEqual([1049n, 1000n]);
  expect(() => bad.discountShare(0n, 0n, 0n)).toThrow(RangeError);
  expect(good.discountShare(0n, 0n, 0n)).toBe(0n);
  expect([bad, good].map((shop) => shop.refundable(5000n, 4000n, 3000n))).toEqual([3000n, 1000n]);
  expect([bad, good].map((shop) => shop.reserve(1, 2, 0))).toEqual([-1, 0]);
  expect(bad.splitInTwo(1n)).toEqual({ first: 0n, second: 0n });
  expect(good.splitInTwo(1n)).toEqual({ first: 1n, second: 0n });
  expect([bad, good].map((shop) => shop.amountDue(1n, 1n, 1n))).toEqual([-1n, 0n]);
});
