import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('method-assign-');
const source = `/** @typedef {{ size: number, name: string }} Options */
export class SchemaController {
  /** @type {Options} */
  options = { size: 1, name: '' };
  /** @type {boolean} */
  isCustom = false;

  /**
   * @param {number} size
   * @returns {void}
   * @ensures this.isCustom
   */
  setSize(size) {
    this.options = Object.assign({}, this.options, { size });
    this.isCustom = true;
  }
}
`;
test('copy a plain options object and update a member (#2864)', async () => {
  const r = await check(source, {});
  expect(r).toMatchObject({ verified: ['SchemaController.setSize'], diagnostics: [] });
});
test('the new record contains the updated number', async () => {
  const proof = source.replace('@ensures this.isCustom', '@ensures Object.is(this.options.size, size)');
  expect(await check(proof, {})).toMatchObject({ verified: ['SchemaController.setSize'], diagnostics: [] });
  expect(await check(proof.replace('Object.is', '!Object.is'), {})).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});
test('an unchanged member comes from the previous record', async () => {
  const body = source
    .replace('name: string', 'scale: number')
    .replace("name: ''", 'scale: 2')
    .replace('@ensures this.isCustom', '@ensures Object.is(this.options.scale, old(this.options.scale))');
  expect(await check(body, {})).toMatchObject({ verified: ['SchemaController.setSize'], diagnostics: [] });
});

test.each([
  source.replace('size: 1,', 'get size(){return 1;},'),
  source.replace('Object.assign({},', 'Object.assign(this.options,'),
  source.replace('class SchemaController {', 'class SchemaController { reset(x) { this.options = x; }'),
])('requires an ordinary record and a new target', async (code) => {
  expect(await check(code, {})).toMatchObject({
    verified: [],
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ message: expect.stringMatching(/Unsupported library method|accessor|another type/) }),
    ]),
  });
});
