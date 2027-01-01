import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-method-record-literals-');
const camera = (nullable: boolean, body: string, claim: string) => `export class Camera {
  constructor() {
    /** @type {${nullable ? '?' : ''}{enabled: boolean, width: float64}} */
    this.view = ${nullable ? 'null' : '{ enabled: false, width: 0 }'};
  }
  /** @param {float64} width
   * @ensures target: ${claim} */
  setView(width) { ${body} }
}`;

test.each([
  [false, 'this.view.width = width;', 'Object.is(this.view.width, width)'],
  [false, 'this.view = { enabled: true, width: width };', 'this.view.enabled && Object.is(this.view.width, width)'],
  [false, 'this.view = { enabled: true, width: this.view.width };', 'Object.is(this.view.width, old(this.view.width))'],
  [true, 'this.view = { enabled: true, width: width };', 'this.view !== null'],
] as const)('store into an inline record field (#3061, #3044) %s %s', async (nullable, body, claim) => {
  const ok = await check(camera(nullable, body, claim));
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toEqual(['Camera.setView']);
  const bad = await check(camera(nullable, body, `!(${claim})`));
  expect(bad.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 7, clause: 'target', counterexample: expect.any(Object) },
  ]);
});

test('a replacement must set every record member (#3061)', async () => {
  const bad = await check(camera(false, 'this.view = { width: width };', 'true'));
  expect(bad.diagnostics).toMatchObject([{ message: expect.stringContaining("Property 'enabled' is missing") }]);
});

test('a fresh empty Object keeps a receiver field unchanged even for NaN (#3044)', async () => {
  const code = `export class Curve {
    constructor() { this.size = 0; }
    /** @return {Object}
     * @ensures target: Object.is(this.size, old(this.size)) */
    toJSON() { return {}; }
  }`;
  const ok = await check(code);
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toEqual(['Curve.toJSON']);
  const bad = await check(code.replace('Object.is(this.size, old(this.size))', 'this.size === old(this.size)'));
  expect(bad.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 4, clause: 'target', counterexample: expect.any(Object) },
  ]);
});
