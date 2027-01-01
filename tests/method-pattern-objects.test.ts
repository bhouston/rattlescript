import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('vs-method-pattern-objects-');

function run(claim: string, body: string) {
  return check(`export class Item {
  constructor() { this.size = 0; }
}

export class Builder {
  constructor() {
    /** @type {Item} */
    this.a = new Item();
    /** @type {Item} */
    this.b = new Item();
  }
}

export class Material {
  constructor() { this.size = 0; }
  /**
   * @param {Builder} builder
   * @ensures target: ${claim}
   */
  setup(builder) { ${body} }
}`);
}

test('object patterns bind the two references in an isolated method', async () => {
  const body = 'const { a, b } = builder; this.size = a.size * b.size;';
  const claim = 'Object.is(this.size, builder.a.size * builder.b.size)';
  expect(await run('Object.is(this.size, old(builder.a.size * builder.b.size))', body)).toEqual({
    verified: ['Material.setup'],
    diagnostics: [],
  });
  const failure = await run(claim, body);
  expect(failure.diagnostics).toMatchObject([
    { line: 18, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('renaming two fields does not make their objects distinct', async () => {
  const body = 'const { a: left, b: right } = builder; left.size = 1; right.size = 2;';
  expect(await run('builder.b.size === 2', body)).toEqual({ verified: ['Material.setup'], diagnostics: [] });
  const failure = await run('builder.a.size === 1', body);

  expect(failure.diagnostics).toMatchObject([
    {
      line: 18,
      clause: 'target',
      message: 'Postcondition failed',
      counterexample: { 'alias.builder.a.builder.b': 'true' },
    },
  ]);
});

test('a nullable field still requires a separate read and a guard', async () => {
  const result = await check(`export class Item { size = 0; }
  export class Holder {
    constructor() {
      /** @type {?Item} */
      this.item = null;
    }
    /** @ensures result >= 0 */
    size() { const {item} = this; return item.size; }
  }`);
  expect(result.diagnostics[0]?.message).toContain('Declare this field in a separate const');
});
