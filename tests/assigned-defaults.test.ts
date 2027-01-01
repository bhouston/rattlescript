import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('assigned-defaults-');
const run = (claim: string, extras = '', defaults = '{ minScale: 0.5 }') =>
  check(
    `
 const defaults = ${defaults};
 ${extras}
 export class Shape {
   declare minScale: number;
   constructor() { Object.assign(this, defaults); }
   /** @ensures same: ${claim} */
   getMinScale(): number {return this.minScale;}
 }`,
    { contractsOnly: true },
    'ts',
  );
const same = 'Object.is(result, this.minScale)';
test('constructor copies default values from a private literal (#2479)', async () => {
  expect(await run(same)).toMatchObject({ verified: ['Shape.getMinScale'], diagnostics: [] });
  expect(await run('!Object.is(result, this.minScale)')).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});
test.each([
  'export {defaults};',
  'const alias=defaults; Reflect.deleteProperty(alias,"minScale");',
  'Object.defineProperty(defaults,"minScale",{enumerable:false});',
])('does not trust mutable defaults: %s', async (extra) => {
  expect((await run(same, extra)).diagnostics[0]?.message).toMatch(
    /minScale can be undefined|Field minScale is given a value of another type/,
  );
});

test('the literal must fit the declared field type', async () => {
  expect((await run(same, '', "{ minScale: 'wrong' }")).diagnostics[0]?.message).toContain('another type');
});
