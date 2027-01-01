import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const property = 'Object.is(result.x, this.a * old(pos.x))';
const source = `interface PointData { x: number; y: number }
export class Matrix {
 a: number = 1;
 /** @ensures target: ${property} */
 apply<P extends PointData = PointData>(pos: PointData, newPos?: P): P {
   newPos = (newPos || { x: 0, y: 0 }) as P;
   newPos.x = this.a * pos.x;
   return newPos;
 }
}`;
test.each(['result.x === this.a * old(pos.x)', 'Object.is(result.x, this.a * pos.x)', 'result.y === 0'])(
  'the output might be supplied and might alias the input: %s',
  async (replacement) => {
    await expectProofPair({ source, name: 'Matrix.apply', property, replacement, witness: {} });
  },
);
test.each([
  source
    .replace('x: 0, y: 0', 'y: 0')
    .replace('newPos.x = this.a * pos.x;', '')
    .replace(property, 'result.x !== undefined'),
  source.replace(property, 'result === old(newPos)'),
  source.replace('x: 0, y: 0', 'x: 0, y: 0, z: 1'),
])('rejects a default that does not match or appears in a contract', async (text) => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-point-'));
  try {
    const file = join(dir, 'point.ts');
    writeFileSync(file, text);
    const result = await verify([file]);
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
