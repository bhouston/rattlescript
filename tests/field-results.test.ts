import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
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
