import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, test, expect } from 'vitest';
import { verify, compile } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'strides-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(source: string) {
  const file = join(dir, 'scan.rts');
  writeFileSync(file, source);
  return [file];
}
const vertex = `export function scan(xs: readonly int[]): int
 ensures result % 3 === 0;
 ensures result <= xs.length;
 ensures result + 2 >= xs.length;
{
 let i=0;
 while(i+2 < xs.length){
   const x=xs[i];
   const y=xs[i+1];
   const z=xs[i+2];
   i+=3;
 }
 return i;
}`;
test('Box3.setFromArray traversal checks all three reads only for complete triples', async () => {
  const result = await compile(fixture(vertex));
  expect(result.diagnostics).toEqual([]);
  const { scan } = await import('data:text/javascript,' + encodeURIComponent(result.outputs[0]!.javascript));
  expect([[], [1], [1, 2], [1, 2, 3], [1, 2, 3, 4]].map(scan)).toEqual([0, 0, 0, 3, 3]);
  const original = vertex.replace('i+2 <', 'i <');
  expect((await verify(fixture(original))).diagnostics[0]?.message).toMatch(/out of bounds/);
  expect(
    (await verify(fixture(original.replace(' ensures', ' requires xs.length % 3 === 0; ensures')))).diagnostics,
  ).toEqual([]);
});
test('reduces a prefix with a quantified maximum and rejects a lost earlier element', async () => {
  const source = `function max(xs:readonly bigint[]):bigint
 ensures forall(0,xs.length,j=>xs[j]<=result);
 {
 let i=0; let value=0n;
 while(i<xs.length)
 invariant 0<=i && i<=xs.length;
 invariant forall(0,i,j=>xs[j]<=value);
 {
 if(xs[i]>value)value=xs[i];
 i=i+1;
 }
 return value;
 }`;
  expect((await verify(fixture(source))).diagnostics).toEqual([]);
  const broken = await verify(fixture(source.replace('if(xs[i]>value)', '')));
  expect(broken.diagnostics[0]).toMatchObject({
    message: 'Loop invariant not preserved',
    counterexample: expect.any(Object),
  });
});
test('checks a quantified prefix and all early returns in a projection of Interpolant.evaluate', async () => {
  const source = `export function upper(pp: readonly int[],t:int):int
 ensures result>=0 && result<=pp.length;
 ensures forall(0,result,k=>pp[k]<=t);
 ensures result===pp.length || t<pp[result];
 {
 let i=0;
 while(i<pp.length)
 invariant 0<=i && i<=pp.length;
 invariant forall(0,i,k=>pp[k]<=t);
 {
 if(t<pp[i])return i;
 i=i+1;
 }
 return i;
 }`;
  const result = await compile(fixture(source));
  expect(result.diagnostics).toEqual([]);
  const { upper } = await import('data:text/javascript,' + encodeURIComponent(result.outputs[0]!.javascript));
  const path = resolve('submodules/three.js/src/math/interpolants/DiscreteInterpolant.js');
  const { DiscreteInterpolant } = await import(/* @vite-ignore */ pathToFileURL(path).href);
  const pp = [0, 2, 4, 6, 8, 10, 12, 14];
  const interpolant = new DiscreteInterpolant(new Float64Array(pp), new Float64Array(pp.map((_, i) => i)), 1);
  for (const t of [-1, 0, 1, 12, 14, 15, 4, 5, 2, 13, 0]) {
    const bound = upper(pp, t);
    expect(interpolant.evaluate(t)[0]).toBe(Math.max(0, bound - 1));
  }
  expect((await verify(fixture(source.replace('return i;', 'return i+1;')))).diagnostics[0]?.message).toMatch(
    /Postcondition failed/,
  );
});
test('checks a nested scan and rejects a stalled inner loop', async () => {
  const code = `function pairs(xs:readonly int[]):boolean
 ensures !result || xs.length>0;
 {
 let i=0;
 while(i+2<xs.length){
 let j=0;
 while(j+2<xs.length){
 if(xs[i]===xs[j])return true;
 j=j+3;
 }
 i=i+3;
 }
 return false;
 }`;
  expect((await verify(fixture(code))).diagnostics).toEqual([]);
  expect((await verify(fixture(code.replace('j=j+3', 'j=j')))).diagnostics[0]?.message).toMatch(/strictly decrease/);
});
test('validates every transformed element, including earlier corrupted output', async () => {
  const source = `export function doubled(xs:readonly bigint[],ys:readonly bigint[]):boolean
 requires xs.length===ys.length;
 ensures result===forall(0,xs.length,j=>ys[j]===2n*xs[j]);
 {
 let i=0;
 while(i<xs.length)
 invariant 0<=i && i<=xs.length;
 invariant forall(0,i,j=>ys[j]===2n*xs[j]);
 {
 if(ys[i]!==2n*xs[i])return false;
 i=i+1;
 }
 return true;
 }`;
  const result = await compile(fixture(source));
  expect(result.diagnostics).toEqual([]);
  const { doubled } = await import('data:text/javascript,' + encodeURIComponent(result.outputs[0]!.javascript));
  expect(doubled([2n, 3n], [5n, 6n])).toBe(false);
  const mutant = source.replace('if(ys[i]', 'if(i>0 && ys[i]');
  expect((await verify(fixture(mutant))).diagnostics[0]).toMatchObject({
    message: 'Loop invariant not preserved',
    counterexample: expect.any(Object),
  });
});
test('tracks signed integer remainders and rejects invalid inferred congruence', async () => {
  expect((await verify(fixture('function residue():int ensures result===-1; {return -7 % 3;}'))).diagnostics).toEqual(
    [],
  );
  const report = await verify(fixture(vertex.replace('let i=0', 'let i=1')));
  expect(report.diagnostics[0]?.message).toMatch(/^Postcondition failed/);
});
