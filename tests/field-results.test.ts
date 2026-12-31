import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { misfitOf } from '../packages/core/src/methods.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-field-results-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string) {
  const path = join(dir, `${++index}.ts`);
  writeFileSync(path, code);
  return verify([path], { contractsOnly: true });
}

const helper = `function get<T>(table:Record<number,T> | T[],index:number):T {
 const value=(table as Record<number,T>)[index];
 if(value===undefined) throw new Error();
 return value;
}`;
const settings = (tables: string, read = helper) => `type Mode='gray'|'rgb';
interface Settings { mode:Mode; }
${tables}
${read}
function put(s: Settings, i:number) {s.mode=get(MODES,i);}
/** @ensures result */
export function known(s: Settings):boolean {return s.mode==='gray' || s.mode==='rgb'}`;

const modes = "const MODES: Mode[]=['gray','rgb'];";
test.each([modes, "const MODES:Record<number,Mode>={1:'gray',2:'rgb'};"])(
  'checks the possible values in a private table %s',
  async (table) => {
    expect(await check(settings(table))).toMatchObject({ verified: ['known'], diagnostics: [] });
  },
);

test('follows the checked lookup through a nested record', async () => {
  const report = await check(
    settings(modes) +
      `
interface Header { settings: Settings }
function load(h: Header, i: number) {
  const s: Settings = {mode: 'rgb'};
  put(s,i);
  h.settings = s;
}
/** @ensures result */
export function valid(h:Header):boolean {return h.settings.mode==='gray' || h.settings.mode==='rgb'}`,
  );
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('valid');
});

test.each([
  ["const MODES:Mode[]=['bad' as Mode];", helper],
  ["const MODES:Record<number,Mode>={1:'bad' as any};", helper],
  [modes + "\n(MODES as any)[0]='bad';", helper],
  [modes, helper.replace('if(value===undefined) throw new Error();', '')],
  [modes, helper.replace('throw new Error();', "throw ((table as any)[0]='bad');")],
  [modes, helper.replace('return value;', "return 'bad' as any as T;")],
])('retains the store check for %s and %s', async (table, read) => {
  const report = await check(settings(table, read));
  expect(report.verified).not.toContain('known');
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(/Field mode/);
});

const coords = `type Coords = {x:number;y:number};
function other(s:Coords,patch:Partial<Coords>){return {...s,...patch}}
`;
test('a spread elsewhere cannot replace the scalar expressions of a new result', async () => {
  const report = await check(
    coords +
      `/** @ensures Object.is(result.x,x+1) */
export function made(x:number, flip:boolean):Coords {
  const y=x*2;
  if(flip) return {x:x+1, y:-y};
  return {x:x+1, y};
}`,
  );
  expect(report).toMatchObject({ verified: ['made'], diagnostics: [] });
});

test.each([
  "export function read(point:Coords):boolean { return typeof point.x==='number'; }",
  'export function make(point:Coords, patch:Partial<Coords>):Coords {return {...point,...patch};}',
  "export function make(x:number):Coords {return {x:'bad' as unknown as number, y:x+1};}",
])('retains checks on %s', async (code) => {
  const claim = code.includes(':boolean') ? 'result' : "typeof result.x === 'number'";
  const report = await check(coords + `/** @ensures ${claim} */\n` + code);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(/Field x/);
});

const define = `function define<T>(table:Record<string,T>,key:string,value:T){
 Object.defineProperty(table,key,{value});
}
`;
const point = `interface Point {x:number}
 /** @ensures result */
 export function valid(point:Point):boolean {return typeof point.x==='number';}
`;
test('a private descriptor helper fills only new dictionaries', async () => {
  const report = await check(
    point +
      define +
      `
 export function numbers(key:string){const table:Record<string,number>={};define(table,key,1);return table;}
 function make<T>(key:string,value:T):Record<string,T>{
 const table:Record<string,T>={}; define(table,key,value); return table;
 }
 function text(key:string,s:string):string|{en:string;[key:string]:string}{
 const table:Record<string,string>={}; define(table,key,s);
 if(!Object.hasOwn(table,'en')) throw new Error();
 return table as {en:string;[key:string]:string};
 }`,
  );
  expect(report).toMatchObject({ verified: ['valid'], diagnostics: [] });
});
test.each([
  'function write(table:Record<string,unknown>){define(table,"x","bad");}',
  'function write(){const table:Record<string,string>={};define(table,"x","bad");return table as unknown as Point;}',
  'function write(){const table:Record<string,string>={};define(table,"x","bad");const alias=table;return alias;}',
  'export {define};',
])('keeps descriptor checks for %s', async (code) => {
  const report = await check(point + define + code);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(/Field x/);
});
test('unrelated writes cannot reach the object made at a scalar return', async () => {
  const report = await check(`type Point = {x:number};
 function write(p:Point){p.x=undefined as any;}
 /** @ensures Object.is(result.x,x+1) */
 export function make(x:number):Point{return {x:x+1};}`);
  expect(report).toMatchObject({ verified: ['make'], diagnostics: [] });
});

test.each([
  ['name: local', false],
  ['[name]: local', true],
  ['key: local = name', true],
] as const)('traces variables in destructuring %s', (pattern, reaches) => {
  const code = `function write(record, value) { record.x = value; }
 function update(input) {
 const name = invalid();
 const {${pattern}} = input;
 write({},local);
 }`;
  const source = ts.createSourceFile('example.ts', code, ts.ScriptTarget.Latest, true);
  const start = code.indexOf('invalid()');
  const misfit = { start, end: start + 9, argument: true, message: 'unexpected argument', provable: false };
  const write = source.statements[0] as ts.FunctionDeclaration;
  const statement = write.body!.statements[0] as ts.ExpressionStatement;
  const store = (statement.expression as ts.BinaryExpression).left;
  expect(!!misfitOf(store, [misfit])).toBe(reaches);
});

const options = `interface Options {ctrl?:boolean}
/** @ensures result */
export function valid(o:Options):boolean{return o.ctrl===undefined || typeof o.ctrl==='boolean';}
`;
const copyOptions = `export function collect(extra:Record<string,unknown>){
 const values:Record<string,unknown>={};
 values.name='title';
 Object.assign(values,extra);
 consume(values);
}
function consume(input?:Record<string,unknown>){
 const copy = input ?? {};
 for(const [key,value] of Object.entries(copy)) console.log(key,value);
 log(copy,'ctrl');
}
function log(dict:Record<string,unknown>,key:string){
 if(key in dict) console.log(dict[key]);
}
`;
test('a local assignment used only as dictionary entries cannot reach an options object', async () => {
  expect(await check(options + copyOptions)).toMatchObject({ verified: ['valid'], diagnostics: [] });
});
test.each([
  copyOptions.replace('consume(values);', 'valid(values);'),
  copyOptions.replace('consume(values);', 'return {values};'),
  copyOptions.replace('consume(values);', 'return () => values;'),
  copyOptions.replace("log(copy,'ctrl');", "log(copy,'ctrl');valid(copy);"),
  copyOptions.replace('if(key in dict)', 'valid(dict);if(key in dict)'),
  copyOptions.replace('consume(values);', 'return values;'),
  copyOptions.replace('Object.assign(values,extra);', 'valid(Object.assign(values,extra));'),
  'export function collect(values:Record<string,unknown>,extra:Record<string,unknown>){Object.assign(values,extra);}',
])('rejects a dictionary assignment with a possible alias %s', async (code) => {
  const report = await check(options + code);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(/Field ctrl/);
});
const nullablePoint = `type Point={x:number;y:number};
function update(p:Point,value:unknown){p.x=value as number;}
`;
test.each(['return ok?{x,y}:null;', 'if(!ok)return null;return {x:x+1,y};'])(
  'fresh nullable scalar return %s',
  async (body) => {
    const report = await check(
      nullablePoint +
        `/** @ensures result===null || Object.is(result.y,y) */
 export function make(x:number,y:number,ok:boolean):Point|null{${body}}`,
    );
    expect(report).toMatchObject({ verified: ['make'], diagnostics: [] });
  },
);
test.each(['return ok?p:null;', "return ok?{x:'bad' as unknown as number,y:0}:null;"])(
  'retains checks on nullable returns %s',
  async (body) => {
    const report = await check(
      nullablePoint +
        `/** @ensures result===null || typeof result.x==='number' */
 export function read(${body.includes('bad') ? '' : 'p:Point,'}ok:boolean):Point|null{${body}}`,
    );
    expect(report.diagnostics.map((d) => d.message).join()).toMatch(/Field x/);
  },
);

test.each([true, false])('validates an unknown coordinate with a finite check: %s', async (guard) => {
  const report = await check(`
function copy<T extends {id:string}>(item:T, previous:T) {
  const captured = {...item};
  for (const key of Object.keys(item) as (keyof T)[]) captured[key] = previous[key];
  return captured;
}
type Point = {x:number};
/** @ensures result === null || Number.isFinite(result.x) */
export function bounds(source?: {id:string; x?:unknown} | null): Point | null {
  if (!source) return null;
  const {x} = source;
  if (typeof x !== 'number'${guard ? ' || !Number.isFinite(x)' : ''}) return null;
  return {x};
}`);
  if (guard) expect(report).toMatchObject({ verified: ['bounds'], diagnostics: [] });
  else expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
});
