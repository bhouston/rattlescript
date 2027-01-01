import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

async function check(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'float64-record-'));
  try {
    const file = join(dir, 'case.js');
    writeFileSync(file, source);
    return await verify([file], { isolated: true, numericMode: 'float64' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fill = `/**
 * @param {Array<float64>} target
 * @param {int} offset
 * @requires 0 <= offset && offset < target.length
 * @ensures target: Object.is(target[offset], 1)
 */
export function fill(target, offset) { target[offset] = 1; }`;

test.each([
  [
    'Curve.read',
    `export class Curve {
    constructor() { this.size = 0; }
    /** @return {{min: float64, max: float64}}
     * @ensures target: Object.is(result.min, this.size) */
    read() { return { min: this.size, max: this.size }; }
  }`,
  ],
  [
    'Model.start',
    `export class Model {
    constructor() { this.count = 0; }
    /** @param {{size: float64}} context
     * @ensures target: Object.is(this.count, context.size) */
    start(context) { this.count = context.size; }
  }`,
  ],
  ['fill', fill],
])('isolated float64 input or output in %s', async (name, source) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [] });
  const line = source.slice(0, source.indexOf('@ensures')).split('\n').length;
  expect((await check(source.replace('Object.is', '!Object.is'))).diagnostics).toMatchObject([
    {
      line,
      clause: 'target',
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
});

test('an array of bounded numbers still requires a store check', async () => {
  const result = await check(fill.replace('float64', 'uint8'));
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/Array parameter target is changed/);
});
