import { requires } from '@verifyscript/core';

function withdraw(balance: bigint, amount: bigint): bigint {
  requires(amount >= 0n && amount <= balance);
  return balance - amount;
}

export function payFee(balance: bigint): bigint {
  requires(balance >= 0n);
  // A zero balance satisfies payFee's contract but cannot cover the fee.
  return withdraw(balance, 1n);
}
