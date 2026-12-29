import { expect, test } from 'vitest';
import { TypedStore } from '@verifyscript/core';

test('Float32 writes follow binary32 rounding including ties and signed zero', () => {
  const cell = new TypedStore('Float32', 4).view();
  for (const input of [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    2 ** -149,
    2 ** -150,
    16777217,
    16777219,
  ]) {
    cell.put(0, input);
    expect(cell.get(0)).toBe(new Float32Array([input])[0]);
  }
});
