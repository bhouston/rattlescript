import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-json-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map(({ message }) => message) };
}
const text = (type: string, claim: string, args = 'x') =>
  check(`/** @ensures ${claim} */\nexport function f(x: ${type}): string { return JSON.stringify(${args}); }`);

test('JSON.stringify of a number field in a method is never empty', async () => {
  const names = (claim: string) =>
    check(`export class Names {
  count = 0;
  /** @ensures ${claim} */
  toJSON(): string { return JSON.stringify(this.count); }
}`);
  expect(await names('result.length > 0')).toEqual({ verified: ['Names.toJSON'], messages: [] });
  expect(await names('result.length > 1')).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('JSON.stringify gives null for a number that is not finite, and the text of any other', async () => {
  expect(await text('number', "implies(!Number.isFinite(x), result === 'null')")).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await text('number', 'implies(Number.isFinite(x), result === String(x))')).toEqual({
    verified: ['f'],
    messages: [],
  });
  // String(NaN) is 'NaN'.
  expect(await text('number', 'result === String(x)')).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await text('number', "result === '0'", '-0')).toEqual({ verified: ['f'], messages: [] });
  expect(await text('boolean', "result === (x ? 'true' : 'false')")).toEqual({ verified: ['f'], messages: [] });
  expect(await text('number', "result === 'null'", 'null')).toEqual({ verified: ['f'], messages: [] });
  for (const x of [0, -0, 1.5, -1e21, 5e-324, 2 ** 53]) expect(JSON.stringify(x)).toBe(String(x));
  for (const x of [NaN, Infinity, -Infinity]) expect(JSON.stringify(x)).toBe('null');
});

test('JSON.stringify refuses values that throw, give undefined or run toJSON', async () => {
  for (const type of ['bigint', 'unknown', 'number | undefined', 'string | undefined', '{ readonly n: number }'])
    expect(await text(type, 'result.length > 0')).toEqual({
      verified: [],
      messages: [expect.stringContaining('JSON.stringify is supported only for a string, a number')],
    });
  expect((await text('number', 'result.length > 0', 'x, null, 2')).messages).toEqual([
    'Expected JSON.stringify(value) with one argument',
  ]);
  const replaced = await check(`JSON.stringify = () => '';
export class Names {
  count = 0;
  /** @ensures result.length > 0 */
  toJSON(): string { return JSON.stringify(this.count); }
}`);
  expect(replaced.verified).toEqual([]);
});

test('JSON.stringify of a text has its quotes and escapes', async () => {
  const good = { verified: ['f'], messages: [] };
  const bad = { verified: [], messages: ['Postcondition failed'] };
  for (const claim of [
    'result.length >= x.length + 2 && result.length <= 6 * x.length + 2',
    `result.startsWith('"') && result.endsWith('"')`,
    String.raw`implies(/^[a-z ]*$/.test(x), result === '"' + x + '"')`,
    String.raw`!/[\0-\x1f]/.test(result)`,
  ])
    expect(await text('string', claim), claim).toEqual(good);
  expect(await text('string', `result === '"' + x + '"'`)).toEqual(bad);
  expect(await text('string', 'result.length <= 5 * x.length + 2')).toEqual(bad);
  // The compiler knows the text of a literal, also with a surrogate that has no pair.
  for (const value of ['a"b', '\\', '\n\0', '\ud800', '\u{1f600}', '\u2028']) {
    // A line separator would end the line of the tag.
    const quote = (given: string) => JSON.stringify(given).replaceAll('\u2028', String.raw`\u2028`);
    const [code, json] = [quote(value), quote(JSON.stringify(value))];
    expect(await text('string', `result === ${json}`, code), code).toEqual(good);
    expect(await text('string', `result === ${json} + '.'`, code), code).toEqual(bad);
  }
  expect(
    await check(`/** @ensures result === (x === y) */
export function f(x: string, y: string): boolean { return JSON.stringify(x) === JSON.stringify(y); }`),
  ).toEqual(good);
});

// The facts that the solver has about the text, for each code unit alone and beside others.
test('JSON.stringify quotes each code unit as the solver assumes', () => {
  // oxlint-disable-next-line no-control-regex -- JSON escapes them.
  const result = /^"(?:[^"\\\0-\x1f]|\\(?:["\\bfnrt]|u[0-9a-f]{4}))*"$/;
  // oxlint-disable-next-line no-control-regex -- JSON escapes them.
  const plain = /^[^"\\\0-\x1f\ud800-\udfff]*$/;
  for (let code = 0; code <= 0xffff; code++)
    for (const [before, after] of [
      ['', ''],
      ['a', '"'],
      ['\ud83d', ''],
      ['', '\ude00'],
    ]) {
      const source = before + String.fromCharCode(code) + after;
      const json = JSON.stringify(source);
      const holds =
        result.test(json) &&
        json.length >= source.length + 2 &&
        json.length <= 6 * source.length + 2 &&
        (!plain.test(source) || json === '"' + source + '"') &&
        JSON.parse(json) === source;
      if (!holds) expect.fail(code.toString(16));
    }
});

test('JSON.stringify of an object literal has its fields in order', async () => {
  const save = (object: string, claim: string) =>
    check(`/** @ensures ${claim} */
export function save(p: { readonly x: number; readonly name: string }, on: boolean): string {
  const { x } = p;
  return JSON.stringify(${object});
}`);
  const good = { verified: ['save'], messages: [] };
  const bad = { verified: [], messages: ['Postcondition failed'] };
  expect(await save('{ x: p.x, y: p.x }', 'result.length > 0')).toEqual(good);
  expect(await save('{ on, x }', `implies(on && Number.isNaN(p.x), result === '{"on":true,"x":null}')`)).toEqual(good);
  expect(await save('{ on, x }', `implies(on && Number.isNaN(p.x), result === '{"x":null,"on":true}')`)).toEqual(bad);
  expect(
    await save(`{ 'a"b': { z: -0 }, n: null, e: {} }`, String.raw`result === '{"a\\"b":{"z":0},"n":null,"e":{}}'`),
  ).toEqual(good);
  expect(await save('{ name: p.name }', 'result.length >= p.name.length + 11')).toEqual(good);
  expect(await save('{ name: p.name }', 'result.length >= p.name.length + 12')).toEqual(bad);
  expect(JSON.stringify({ 'a"b': { z: -0 }, n: null, e: {} })).toBe('{"a\\"b":{"z":0},"n":null,"e":{}}');
  for (const [object, message] of [
    ['{ 2: x, 1: x }', 'only fields of the form name: value'],
    ["{ '2': x, '1': x }", 'The field 2 of an object in JSON.stringify is unsupported'],
    ['{ __proto__: null }', 'The field __proto__ of an object in JSON.stringify is unsupported'],
    ['{ ...p }', 'only fields of the form name: value'],
    ['{ toJSON() { return 1; } }', 'only fields of the form name: value'],
    ['{ get x() { return 1; } }', 'Field x can be a getter or a setter'],
    ['{ get z() { return 1; } }', 'only fields of the form name: value'],
    ['{ [p.name]: x }', 'only fields of the form name: value'],
    ['{ x: undefined }', ''],
    ['{ toJSON: () => 1 }', ''],
    ['p', 'JSON.stringify is supported only for'],
  ]) {
    const { verified, messages } = await save(object!, 'result.length > 0');
    expect(verified, object).toEqual([]);
    expect(messages.join(), object).toContain(message);
    expect(messages.join(), object).not.toContain('Postcondition failed');
  }
});

test('JSON literal arrays keep order, escaping and punctuation', async () => {
  const good = { verified: ['f'], messages: [] };
  expect(await text('string', 'result.length > 0', "[x, 'host']")).toEqual(good);
  expect(await text('string', `result === '[["host"],[]]'`, "[['host'],[]]")).toEqual(good);
  expect(await text('string', 'result.length > 4', '[x]')).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  for (const arg of ['[,x]', '[...[x]]'])
    expect((await text('string', 'true', arg)).messages.join()).toMatch(/Arrays with holes|explicit array elements/);
});

test('spacing leaves quoted text unchanged and an unknown input can give undefined', async () => {
  const spaced = (n: number) =>
    check(`/** @ensures result.length >= ${n} */
 export function f(value:string, spaces:number):string { return JSON.stringify(value,null,spaces); }`);
  expect(await spaced(2)).toEqual({ verified: ['f'], messages: [] });
  expect(await spaced(3)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  const unknown = (claim: string) =>
    check(`/** @ensures ${claim} */
 export function f(value:unknown):string|undefined {return JSON.stringify(value)}`);
  expect(await unknown("value !== null || result === 'null'")).toEqual({ verified: ['f'], messages: [] });
  expect(await unknown('result !== undefined')).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('JSON.parse gives an unknown result on normal return', async () => {
  const parse = (claim: string, arg = 'x') =>
    check(`/** @ensures ${claim} */
 export function f(x:string):unknown {return x === '' ? null : JSON.parse(${arg})}`);
  expect(await parse("implies(x === '',result === null)")).toEqual({ verified: ['f'], messages: [] });
  expect(await parse('result === null')).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect((await parse('true', 'x, () => 1')).messages.join()).toContain('JSON.parse');
});

test('an unknown value can change array length in toJSON', async () => {
  const source = `/** @ensures x !== null || result === 'null' */
function stringify(x:unknown): string|undefined{return JSON.stringify(x)}
/** @ensures result */
export function stale(xs:number[],x:unknown):boolean {
 const n=xs.length; const text=stringify(x); return n===xs.length;
 }`;
  const result = await check(source);
  expect(result.verified).not.toContain('stale');
  expect(result.messages.join()).toContain('whose own code runs in stringify');
});
