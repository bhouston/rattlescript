import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';

const dir = mkdtempSync(resolve('node-process-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'input.ts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: node });
}

test('the default import and global share a stable platform', async () => {
  const report = await check(`import proc from 'node:process';
 /** @ensures implies(!result, process.platform !== 'win32') */
 export function windows(): boolean {return proc.platform === 'win32';}
 /** @ensures target: result */
 export function wrong(): boolean {return process.platform === 'win32';}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 4,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['windows']);
});

test('cwd returns text, nextTick can schedule an empty arrow', async () => {
  const report = await check(`
 /** @ensures result.endsWith(name) */
 export function folder(name:string):string {return process.cwd() + '/' + name;}
 /** @ensures result === text */
 export function later(text:string):string {process.nextTick(()=>{});return text;}
 /** @ensures target: result */
 export function wrong():boolean {return process.cwd() === process.cwd();}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 6,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['folder', 'later']);
});

test('callbacks with code remain unsupported', async () => {
  const report = await check(`/** @ensures true */
 export function later(text:string):string {process.nextTick(()=>{console.log(text)});return text;}`);
  expect(report.diagnostics[0]?.message).toContain('empty arrow');
});

test('a local process does not alias the imported process', async () => {
  const report = await check(`import proc from 'node:process';
  /** @ensures target: result */
  export function wrong(process: {platform:string}): boolean {
    return process.platform === proc.platform;
  }`);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 2,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
