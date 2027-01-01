import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

test.each(['Float32Array', 'Float64Array'])('%s reads include NaN', async (type) => {
  await expectProofPair({
    source: `/** @requires data.length > 0
 * @ensures target: Object.is(result, data[0]) */
    export function subject(data: ${type}): number {return data[0]!;}`,
    property: 'Object.is(result, data[0])',
    replacement: 'result === data[0]',
    witness: {},
  });
});

test('for...of visits the elements of an integer view', async () => {
  await expectProofPair({
    source: `/** @ensures target: values.length !== 0 || result === 0 */
    export function subject(values: Int32Array, limit: number): number {
      let count = 0;
      for (const value of values) if (value > limit) count++;
      return count;
    }`,
    property: 'values.length !== 0 || result === 0',
    replacement: 'values.length !== 0 || result === 1',
    witness: {},
  });
});

test('a call passes bytes in safe-integer mode', async () => {
  await expectProofPair(
    {
      source: `/** @requires offset >= 0 && offset <= bytes.length - 3
 * @ensures same: result === (bytes[offset] === 255) */
    function isMark(bytes: Uint8Array, offset: number): boolean {return bytes[offset] === 255;}
    /** @requires bytes.length <= 1000000000
     * @ensures target: bytes.length !== 0 || result === false */
    export function subject(bytes: Uint8Array): boolean {
      /** @invariant i >= 0 && i % 4 === 0 */
      for (let i=0;i<bytes.length;i+=4) {
        if (i+4<=bytes.length && isMark(bytes,i)) return true;
      }
      return false;
    }`,
      property: 'bytes.length !== 0 || result === false',
      replacement: 'bytes.length !== 0 || result === true',
      witness: {},
    },
    (files) => verify(files, { numericMode: 'safe-integer' }),
  );
});
