import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { dom } from './platforms.js';
import { verify } from '../packages/core/src/verify.js';
test('Error.message only follows the Error branch', async () => {
  const property = "implies(typeof error === 'string', result === error)";
  await expectProofPair({
    source: `/** @ensures target: ${property} */
 export function subject(error: unknown):string {
 if(error instanceof Error) return error.message;
 return String(error);
 }`,
    property,
    replacement: "implies(error === 'a',result === 'b')",
    witness: {},
  });
});
test('DOMException.name only follows the instance test', async () => {
  const property = 'implies(result,error !== undefined)';
  await expectProofPair(
    {
      source: `/** @ensures target: ${property} */
 export const subject=(error:unknown):boolean=>error instanceof DOMException && error.name === 'InvalidCharacterError';`,
      property,
      replacement: 'implies(error === undefined,result)',
      witness: {},
    },
    (files) => verify(files, { compilerOptions: dom }),
  );
});
test('a cast alone cannot prove an Error read', async () => {
  const source = `/** @ensures true */
 export function read(x:unknown):string { return (x as Error).message; }`;
  const dir = mkdtempSync(join(tmpdir(), 'vts-error-'));
  try {
    const file = join(dir, 'read.ts');
    writeFileSync(file, source);
    const result = await verify([file]);
    expect(result.verified).toEqual([]);
    expect(result.diagnostics[0]?.message).toMatch(/unsupported|instanceof|unknown|may not be an Error/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
