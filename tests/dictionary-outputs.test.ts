import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-dictionary-outputs-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let i = 0;
async function check(source: string, ext = 'ts') {
  const path = join(dir, 'case' + ++i + '.' + ext);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const source = `/**
 * @param {Record<string, number>} obj
 * @param {string} key
 * @returns {void}
 * @requires key !== '__proto__'
 * @ensures obj[key] === 1
 */
export function set(obj,key){obj[key]=1;}`;
test('read a calculated key after a write', async () => {
  expect(await check(source, 'js')).toEqual({ verified: ['set'], messages: [] });
  expect((await check(source.replace('=== 1', '=== 2'), 'js')).messages.join()).toContain('Postcondition failed');
  expect((await check(source.replace('obj[key] ===', 'obj["different"] ==='), 'js')).verified).toEqual([]);
  expect((await check(source.replace("key !== '__proto__'", 'true'), 'js')).messages.join()).toContain('__proto__');
});
test('a later write through a possible alias can replace the value', async () => {
  const code = `/** @requires key !== '__proto__'
 * @ensures a[key] === "first" */
export function set(a:Record<string,string>,b:Record<string,string>,key:string):void{
 a[key]="first";b[key]="second";
}`;
  expect((await check(code)).messages.join()).toContain('Postcondition failed');
  expect(await check(code.replace('key !==', 'a !== b && key !=='))).toEqual({ verified: ['set'], messages: [] });
});
test('a conditional write cannot establish a read on the skipped branch', async () => {
  expect((await check(source.replace('obj[key]=1;', 'if(key.length) obj[key]=1;'), 'js')).messages.join()).toContain(
    'written before',
  );
});

test('store an opaque dictionary value without a type assumption', async () => {
  const code = `/**
 * @param {Record<string, any>} object
 * @param {string} key
 * @param {any} value
 * @returns {boolean}
 * @requires key !== '__proto__'
 * @ensures stored: result
 */
export function assign(object, key, value) {
  object[key] = value;
  return true;
}`;
  const run = (s: string) => {
    const path = join(dir, 'case' + ++i + '.js');
    writeFileSync(path, s);
    return verify([path]);
  };
  expect(await run(code)).toMatchObject({ verified: ['assign'], diagnostics: [] });
  const read = code.replace('stored: result', 'stored: result && typeof object[key] === typeof value');
  expect(await run(read)).toMatchObject({ verified: ['assign'], diagnostics: [] });
  expect((await run(code.replace('stored: result', 'stored: !result'))).diagnostics).toMatchObject([
    { line: 7, clause: 'stored', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect((await run(code.replace("key !== '__proto__'", 'true'))).diagnostics[0]?.message).toContain('__proto__');
});

test('write one named key of a dictionary field', async () => {
  const code = `/**
 * @param {{ type: string, parameters: Record<string, string> }} parsed
 * @param {string} charset
 * @returns {void}
 * @ensures original: parsed.type === old(parsed.type)
 */
export function setCharset(parsed, charset) {
  parsed.parameters.charset = charset;
}`;
  const run = (s: string) => {
    const path = join(dir, 'case' + ++i + '.js');
    writeFileSync(path, s);
    return verify([path]);
  };
  expect(await run(code)).toMatchObject({ verified: ['setCharset'], diagnostics: [] });
  expect((await run(code.replace('=== old', '!== old'))).diagnostics).toMatchObject([
    { line: 5, clause: 'original', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect(
    (await run(code.replace('parameters.charset', 'parameters[charset]').replace('old(parsed.type)', 'parsed.type')))
      .diagnostics[0]?.message,
  ).toContain('can only read it');
});
