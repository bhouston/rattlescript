import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';
test('a promise union keeps normal type guards', async () => {
  const property = "implies(typeof value === 'string',result)";
  await expectProofPair({
    source: `/** @ensures target: ${property} */
 export const subject=(value:string|Promise<string>):boolean=>typeof value==='string'`,
    property,
    replacement: "implies(value === '',!result)",
    witness: {},
  });
  const none = "implies(value === null,result === '')";
  await expectProofPair({
    source: `/** @ensures target: ${none} */
 export const subject=(value:string|null|Promise<string>):string=>typeof value==='string'?value:''`,
    property: none,
    replacement: "implies(value === null,result !== '')",
    witness: {},
  });
});
test('Promise.resolve in one arm returns an object', async () => {
  const property = "implies(later,typeof result === 'object')";
  await expectProofPair({
    source: `/** @ensures target: ${property} */
 export const subject=(text:string,later:boolean):string|Promise<string>=>later?Promise.resolve(text):text;`,
    property,
    replacement: "typeof result === 'object'",
    witness: { later: 'false' },
  });
});
test('the contract observes the promise returned by then', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-then-'));
  try {
    const file = join(dir, 'case.js');
    const run = async (tag: string, body = 'x * 2') => {
      writeFileSync(
        file,
        `/**
 * @param {Promise<number>} promise
 * @returns {Promise<number>}
 * @ensures target: typeof result === '${tag}'
 */
 export function twice(promise){return promise.then(x=>${body})}`,
      );
      return verify([file]);
    };
    expect((await run('object')).verified).toEqual(['twice']);
    expect((await run('number')).diagnostics).toMatchObject([
      { line: 4, clause: 'target', message: 'Postcondition failed', counterexample: {} },
    ]);
    expect((await run('object', 'Math.abs(x)')).diagnostics[0]?.message).toContain('numeric promise callback');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
