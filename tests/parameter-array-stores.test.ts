import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('parameter-arrays-');
const lights = `export class Lights {
  constructor() {
    /** @type {Array<float64>} */
    this.values = [];
  }

  /**
   * @param {Array<float64>} values
   * @ensures this.values === values
   */
  setValues(values) {
    this.values = values;
  }
}
`;
const group = `export class Group {
  /**
   * @param {string} name
   * @param {Array<float64>} bindings
   */
  constructor(name, bindings) {
    this.name = name;
    /** @type {Array<float64>} */
    this.bindings = bindings;
    this.first = bindings.length;
  }

  /**
   * @return {Group}
   * @ensures result.name === this.name
   */
  clone() {
    return new Group(this.name, this.bindings);
  }
}
`;
test('assign numeric arrays to a field (#3049)', async () => {
  expect(await check(lights)).toMatchObject({ verified: ['Lights.setValues'], diagnostics: [] });
});
test('keep a numeric array and read its length (#3049)', async () => {
  expect(await check(group)).toMatchObject({ verified: ['Group.clone'], diagnostics: [] });
});

test.each([
  lights.replace('=== values', '!== values'),
  group.replace('=== this.name', '!== this.name'),
  lights.replace('this.values === values', 'this.values.length === 0'),
])('a stored array keeps its identity and length (#3049)', async (source) => {
  expect(await check(source)).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});
test('a parameter with a narrower element type cannot escape into a wider array field', async () => {
  const bad = lights.replace('@param {Array<float64>}', '@param {Array<uint8>}');
  expect((await check(bad)).diagnostics[0]?.message).toContain('can only be read here');
});
