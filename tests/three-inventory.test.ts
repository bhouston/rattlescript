import { expect, test } from 'vitest';
import { compareThree } from '../scripts/three-inventory.js';

test('the Three.js comparison retains every proof and retries each affected file once', () => {
  const keys = ['a.js#f', 'b.js#f', 'b.js#g', 'c.js#h', 'd.js#f'];
  const calls: string[] = [];
  const proofLevels = [
    { file: 'D:\\checkout\\target\\src\\a.js', name: 'f (a.js)' },
    { file: 'target/src/c.js', name: 'h' },
  ];
  const records = compareThree(keys, [{ proofLevels }, { proofLevels: [] }], (file) => {
    calls.push(file);
    return { proofLevels: [{ file: '/ci/target/src/b.js', name: 'f' }] };
  });
  expect(calls).toEqual(['b.js', 'd.js']);
  expect(records.map((row) => row.key)).toEqual(keys);
  expect(records.map((row) => row.status)).toEqual([
    'verified',
    'separate-only',
    'unverified',
    'verified',
    'unverified',
  ]);
  expect(records.at(-1)?.report).toBe('three-3.json');
});

const empty = () => ({ proofLevels: [] });

test('missing batches or duplicate keys cannot disappear from the comparison', () => {
  expect(() => compareThree(['a.js#f'], [], empty)).toThrow(/Incomplete/);
  expect(() => compareThree(['a.js#f', 'a.js#f'], [empty()], empty)).toThrow(/Duplicate/);
});
