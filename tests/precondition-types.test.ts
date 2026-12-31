import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['value / 2', 'number', 'Object.is(result, value / 2)'],
  ['value % 2 === 0', 'boolean', 'result === (value % 2 === 0)'],
  ['Math.round(value)', 'number', 'Object.is(result, Math.round(value))'],
  ['value.toString()', 'string', 'result === value'],
] as const)('use a typeof precondition for %s', async (expression, result, property) => {
  await expectProofPair({
    source: `/** @requires typeof value === '${result === 'string' ? 'string' : 'number'}'
 * @ensures target: ${property} */
export function subject(value: any): ${result} { return ${expression}; }`,
    property,
    replacement: `!(${property})`,
    witness: {},
  });
});

test('both operands can have a typeof precondition', async () => {
  await expectProofPair({
    source: `/** @requires typeof a === 'number' && typeof b === 'number'
 * @ensures target: result === (a < b) */
export function subject(a: any, b: any): boolean { return a < b; }`,
    property: 'result === (a < b)',
    replacement: 'result !== (a < b)',
    witness: {},
  });
});
