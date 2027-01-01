import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path, { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';

const dir = mkdtempSync(resolve('node-path-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'input.ts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: node });
}

test('imported path operations and separator', async () => {
  const report = await check(`import {sep,isAbsolute as full} from 'node:path';
 import * as path from 'node:path';
 /** @ensures !result || text !== '' */
 export function absolute(text:string):boolean{return full(text);}
 /** @ensures !result || text !== '' */
 export function folder(text:string):boolean{return text!=='' && text.endsWith(sep);}
 /** @ensures result.endsWith('.md') */
 export function file(text:string):string{return path.join('.data',text+'.md');}
 /** @ensures !result.includes('/') */
 export function base(text:string):string{return path.basename(text);}
 /** @ensures result.length>0 */
 export function parent(text:string):string{return path.dirname(path.relative(text,path.resolve(text)));}
 /** @ensures target: result */
 export function wrong(text:string):boolean{return full(text);}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 13,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['absolute', 'folder', 'file', 'base', 'parent']);
});
test('a network share may acquire a trailing separator', async () => {
  expect(path.win32.join('//host', 'share.md').endsWith('.md')).toBe(false);
  const report = await check(`import path from 'node:path';
 /** @ensures target: result.endsWith('.md') */
 export function wrong():string{return path.join('//host','share.md');}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 2,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});

test('spreading an unknown number of path components stays unsupported', async () => {
  const report = await check(`import {join} from 'node:path';
 /** @ensures true */
 export function unknown(parts:readonly string[]):string{return join(...parts);}`);
  expect(report.diagnostics[0]?.message).toContain('Invalid arguments for path.join');
});
