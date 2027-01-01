import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';

const check = checker('vs-builtin-alias-');
test.each([
  [
    'const O = Object;',
    'value: any',
    'value === null || O.is(value,value)',
    'implies(value === null, result)',
    'implies(value === null, !result)',
  ],
  [
    'const keys = Object.keys;',
    'o: Readonly<Record<string,number>>',
    'keys(o).length === 0',
    'result || !result',
    'result',
  ],
  ['const testNaN = isNaN;', 'x: number', 'testNaN(x)', 'result === Number.isNaN(x)', 'result'],
  [
    'const now = Date.now || function () { return new Date().getTime(); };',
    '',
    'now() === now()',
    'result || !result',
    'result',
  ],
])('calls through %s', async (binding, parameters, body, property, replacement) => {
  await expectProofPair({
    source: `${binding}
/** @ensures target: ${property} */
export function subject(${parameters}): boolean {return ${body};}`,
    property,
    replacement,
    witness: {},
  });
});

test('a local Object does not designate the standard library', async () => {
  const report = await check(
    `const Object = {is: () => false};
const O = Object;
/** @ensures result */
export function subject(): boolean { return O.is(); }`,
    {},
    'ts',
  );
  expect(report.diagnostics[0]?.message).toMatch(/unknown here|global Object/);
});
