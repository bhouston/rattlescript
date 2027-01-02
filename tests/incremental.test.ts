import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-edits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function write(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

test('sessions reject batch-only settings before checking files', async () => {
  const session = createVerificationSession();
  for (const options of [{ modular: true }, { workers: 4 }, { onModuleBatch: () => {} }])
    await expect(session.verify([], options)).rejects.toThrow('Use verify for modular checks or workers');
  const file = write('serial.ts', 'export function one(): bigint { return 1n; }');
  await expect(session.verify([file], { modular: false, workers: 1 })).resolves.toMatchObject({ checked: 1 });
});

function edits(...files: string[]) {
  const session = createVerificationSession();
  return async (checked: number, reused: number, options: Options = {}) => {
    const result = await session.verify(files, options);
    const declarations = files.filter((path) => path.endsWith('.d.ts'));
    expect(result).toEqual({ ...(await verify(files, options)), checked, reused, declarations });
    return result;
  };
}

test('a body edit invalidates transitive callers but leaves unrelated functions reusable', async () => {
  const file = write(
    'app.ts',
    `
    import { leaf } from './leaf.js';
    import { ensures } from '@verifyscript/core';
    function middle(): bigint { return leaf(); }
    function top(): bigint { ensures((r: bigint) => r === 1n); return middle(); }
    function unrelated(): bigint { return 10n; }`,
  );
  const leaf = (n: string) => write('leaf.ts', 'export function leaf(): bigint { return ' + n + '; }');
  const check = edits(file);
  leaf('1n');
  await check(4, 0);
  await check(0, 4);
  leaf('2n');
  expect((await check(3, 1)).diagnostics[0]?.message).toBe('Postcondition failed');
  await check(1, 3);
  leaf('true');
  expect((await check(0, 0)).diagnostics.length).toBeGreaterThan(0);
  leaf('1n');
  await check(4, 0);
});

const writeContract = (op: string) =>
  write(
    'weak.vts',
    `
    function next(): bigint ensures result ${op} 1n; { return 1n; }
    function caller(): bigint ensures result === 1n; { return next(); }`,
  );

test('rechecks after contract edits and changes to inlining and certificate settings', async () => {
  const check = edits(writeContract('==='));
  await check(2, 0);
  writeContract('>=');
  expect((await check(2, 0)).diagnostics[0]?.message).toBe('Postcondition failed');
  const options = { inlineCalls: true, requireCertificates: false };
  await check(2, 0, options);
  await check(0, 2, options);
  options.requireCertificates = true;
  await check(2, 0, options);
});

test('a changed pack at the same path invalidates its clients', async () => {
  const pack = (value: number) =>
    write(
      'device.d.ts',
      `
    interface Device {
      /** @ensures result === ${value} */
      read(): number;
    }`,
    );
  const check = edits(
    write(
      'read.vts',
      `
    function read(d: Device): number ensures result === 1; { return d.read(); }`,
    ),
    pack(1),
  );
  await check(1, 0);
  await check(0, 1);
  pack(2);
  expect((await check(1, 0)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('numeric mode switches force new obligations and sessions are independent', async () => {
  const file = write('round.vts', 'function self(x: number): number ensures result === x; { return x; }');
  const check = edits(file);
  const integers = { numericMode: 'safe-integer' } as const;
  await check(1, 0, integers);
  await check(0, 1, integers);
  await edits(file)(1, 0, integers);
  expect((await check(1, 0)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('invalidates an induction group and transitive callers as a unit', async () => {
  const source = `
 function unrelated():boolean{return true;}
 function top():boolean{return client();}
 function client():boolean{return a(4n);}
 function a(n:bigint):boolean requires n>=0n; decreases n; ensures result; {return n===0n?true:b(n-1n);}
 function b(n:bigint):boolean requires n>=0n; decreases n; ensures result; {return n===0n?true:c(n-1n);}
 function c(n:bigint):boolean requires n>=0n; decreases n; ensures result; {return n===0n?true:a(n-1n);}
 `;
  const check = edits(write('mutual.vts', source));
  expect((await check(6, 0)).diagnostics).toEqual([]);
  await check(0, 6);
  write('mutual.vts', source.replace('a(n-1n)', 'a(n+(-1n))'));
  expect((await check(5, 1)).diagnostics).toEqual([]);
  write('mutual.vts', source.replace('a(n-1n)', 'a(n)'));
  expect((await check(3, 1)).verified).toEqual(['unrelated']);
  write('mutual.vts', source);
  expect((await check(5, 1)).diagnostics).toEqual([]);
});

test('changing observers keeps proofs and sends counts only to the current observer', async () => {
  const file = write('observed.ts', 'export function observed(): bigint { return 1n; }');
  const session = createVerificationSession();
  const first: number[] = [],
    second: number[] = [];
  await session.verify([file], { onChecked: (n) => first.push(n) });
  const report = await session.verify([file], { onChecked: (n) => second.push(n) });
  expect(report.reused).toBe(1);
  expect(first).toEqual([1]);
  expect(second).toEqual([1]);
});
