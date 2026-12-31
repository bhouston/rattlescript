import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('an undefined result has no scalar value', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === undefined */
export function subject(): undefined { return undefined; }`,
    property: 'result === undefined',
    replacement: 'result !== undefined',
    witness: {},
  });
});

test.each(['null', 'undefined'])('a nullish parameter can be %s', async (value) => {
  await expectProofPair({
    source: `/** @ensures target: result === (value === null) */
export function subject(value: null | undefined): boolean { return value === null; }`,
    property: 'result === (value === null)',
    replacement: value === 'null' ? '!result' : 'result',
    witness: { value },
  });
});

test('a call returning a missing value cannot produce a third value', async () => {
  await expectProofPair({
    source: `/** @ensures result === value */
function echo(value: null | undefined): null | undefined { return value; }
/** @ensures target: result === null || result === undefined */
export function subject(value: null | undefined): null | undefined { return echo(value); }`,
    property: 'result === null || result === undefined',
    replacement: 'result === null',
    witness: { value: 'undefined' },
  });
});
