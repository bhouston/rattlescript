import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test.each([
  [
    '{tangents: Array<float64>, normals: Array<float64>}',
    'return {tangents: [], normals: [1]};',
    'result.tangents.length === 0 && result.normals.length === 1',
  ],
  [
    '{type: string, metadata: {version: float64}, divisions: float64}',
    "const data = {type:'Curve',metadata:{version:4.7},divisions:this.divisions}; return data;",
    'Object.is(result.divisions, this.divisions) && result.metadata.version === 4.7',
  ],
])('isolated method result %s', async (type, body, claim) => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-curve-'));
  try {
    const file = join(dir, 'curve.js');
    for (const positive of [true, false]) {
      writeFileSync(
        file,
        `export class Curve {
 constructor(){this.divisions=200;}
 /** @return {${type}}
  * @ensures target: ${positive ? claim : '!(' + claim + ')'} */
 read(){${body}}
}`,
      );
      const result = await verify([file], { isolated: true, numericMode: 'float64' });
      if (positive) {
        expect(result.diagnostics).toEqual([]);
        expect(result.verified).toContain('Curve.read');
      } else
        expect(result.diagnostics).toMatchObject([
          { line: 4, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
        ]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a nested local changed before return cannot keep its initial value', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-curve-'));
  try {
    const file = join(dir, 'curve.js');
    writeFileSync(
      file,
      `export class Curve {
 constructor(){this.divisions=200;}
 /** @return {{metadata:{version: float64}}}
  * @ensures result.metadata.version === 4.7 */
 read(){
   const data = {metadata:{version:4.7}};
   data.metadata.version=0;
   return data;
 }
}`,
    );
    const result = await verify([file], { isolated: true, numericMode: 'float64' });
    expect(result.verified).not.toContain('Curve.read');
    expect(result.diagnostics).toMatchObject([{ message: 'A local object in a method needs scalar fields' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
