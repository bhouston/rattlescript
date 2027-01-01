import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each(['Result<number>', '{ value: number; rest: string } | null'])(
  'checks nullable method result %s',
  async (type) => {
    const property = "(result === null) === (text === '')";
    await expectProofPair({
      source: `type Result<T> = { value: T; rest: string } | null;
export class Parser {
 /** @ensures target: ${property} */
 parse(text: string): ${type} {
   if (text === '') return null;
   return {value: 1, rest: text.slice(1)};
 }
}`,
      name: 'Parser.parse',
      property,
      replacement: 'result !== null',
      witness: { text: '""' },
    });
  },
);

test('tuple equality keeps the NaN case', async () => {
  const property = 'Object.is(result[0], value) && result[1]';
  await expectProofPair({
    source: `export class Setter {
 /** @ensures target: ${property} */
 set(value: number): [number, boolean] { return [value, true]; }
}`,
    name: 'Setter.set',
    property,
    replacement: 'result[0] === value',
    witness: { value: 'NaN' },
  });
});

test('JSDoc tuples preserve the order of returned elements', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-range-'));
  try {
    const file = join(dir, 'range.js');
    for (const value of [0, 2]) {
      writeFileSync(
        file,
        `export class Type {
 constructor(){this.scale=1;}
 /** @returns {[number, number]}
  * @ensures target: result[0] === ${value} */
 range(){return [0,this.scale];}
}`,
      );
      const result = await verify([file]);
      if (!value) {
        expect(result.diagnostics).toEqual([]);
        expect(result.verified).toContain('Type.range');
      } else
        expect(result.diagnostics).toMatchObject([
          { line: 4, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
        ]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
