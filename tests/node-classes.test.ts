import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';
const dir = mkdtempSync(resolve('node-classes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string, ext = 'ts') {
  const file = join(dir, 'input.' + ext);
  writeFileSync(file, source);
  return verify([file], { compilerOptions: { ...node, allowJs: true, checkJs: true } });
}
test('a stream must be an object and storage is optional', async () => {
  const report = await check(`import {Stream} from 'node:stream';
 import {AsyncLocalStorage} from 'node:async_hooks';
 /** @ensures value !== null || !result */
 export function stream(value:unknown):boolean{return value instanceof Stream;}
 /** @ensures wanted || result === undefined */
 export function create(wanted:boolean):AsyncLocalStorage<string>|undefined{return wanted?new AsyncLocalStorage<string>():undefined;}
 /** @ensures target: result */
 export function wrong(value:unknown):boolean{return value instanceof Stream;}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 7,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['stream', 'create']);
});
test('null selects the global agent', async () => {
  const report = await check(
    `import http from 'node:http';
 /** @param {http.Agent | null} agent
  * @returns {boolean}
  * @ensures implies(agent === null,result) */
 export function usesDefault(agent){return (agent??http.globalAgent)===http.globalAgent;}`,
    'js',
  );
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['usesDefault']);
});

test('an explicit agent and a constructed storage instance need not be absent', async () => {
  const report = await check(`import http from 'node:http';
 import {AsyncLocalStorage} from 'node:async_hooks';
 /** @ensures storage: result === undefined */
 export function wrongStorage(wanted:boolean):AsyncLocalStorage<string>|undefined{return wanted?new AsyncLocalStorage<string>():undefined;}
 /** @ensures agent: result */
 export function wrongAgent(a:http.Agent|null):boolean{return (a??http.globalAgent)===http.globalAgent;}`);
  expect(report.diagnostics).toMatchObject(
    ['storage', 'agent'].map((clause, i) => ({
      message: expect.stringMatching(/^Postcondition failed/),
      line: 3 + 2 * i,
      clause,
      counterexample: expect.any(Object),
    })),
  );
});

test('the constructor model excludes options', async () => {
  const report = await check(`import {AsyncLocalStorage} from 'node:async_hooks';
 /** @ensures true */
 export function create():AsyncLocalStorage<string>{return new AsyncLocalStorage<string>({name:"storage"});}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/Expected 0 arguments|Unsupported expression: NewExpression/);
});
