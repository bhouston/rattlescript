import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-scene-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(source: string) {
  const file = join(dir, 'case' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}

const source = `class Position {
  constructor(x,y,z){this.x=x;this.y=y;this.z=z;}
  /** @param {Position} axis */
  shift(axis){this.x+=axis.x;this.y+=axis.y;this.z+=axis.z;return this;}
}
/** @fixedXYZ */
const X = new Position(1,0,0);
class Scene {
  constructor(){
    const pos = new Position(0,0,0);
    Object.defineProperties(this,{
      /** @type {Position} */
      position:{enumerable:true, value:pos}
    });
  }
  /** @ensures result === this
   * @ensures Object.is(this.position.x,old(this.position.x)+1)
   * @ensures Object.is(this.position.y,old(this.position.y)+0)
   * @ensures Object.is(this.position.z,old(this.position.z)+0)
   */
  translate(){this.position.shift(X);return this;}
}`;

test('checks a translation on a data descriptor against literal axis coordinates', async () => {
  expect(await check(source)).toMatchObject({
    warnings: [{ tag: 'fixedXYZ', message: 'Use @fixed x y z instead of @fixedXYZ' }],
    verified: ['Scene.translate'],
    diagnostics: [],
  });
  const bad = await check(source.replace('1,0,0', '0,1,0'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['value:pos', 'get:()=>pos'],
  ['value:pos', '...other,value:pos'],
  ['value:pos', 'value:pos,value:pos'],
  ['value:pos', 'value:pos,get:()=>pos'],
  ['value:pos', 'value:pos},position:{value:pos'],
  ['@type {Position}', 'missing type'],
  ['@fixedXYZ', '@scratch'],
  ['const X', 'export const X'],
  ['const X', 'let X'],
  ['1,0,0', '1,0'],
  ['1,0,0', '1,0,Math.random()'],
  ['this.position.shift(X)', 'X.shift(this.position);this.position.shift(X)'],
])('rejects unsafe descriptor or axis %s -> %s', async (from, to) => {
  const report = await check(source.replace(from, to));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0]?.message).not.toBe('Postcondition failed');
});

test('@fixed names any number of fields and keeps @fixedXYZ as its legacy alias', async () => {
  const generic = source.replace('@fixedXYZ', '@fixed x y z');
  expect(await check(generic)).toEqual({ verified: ['Scene.translate'], diagnostics: [] });
  // The named field order must match the fields the constructor stores.
  expect((await check(generic.replace('@fixed x y z', '@fixed y x z'))).diagnostics[0]?.message).toBe(
    'A @fixed class constructor must store each argument unchanged in its named field, in order',
  );
  const pair = source
    .replace('constructor(x,y,z){this.x=x;this.y=y;this.z=z;}', 'constructor(x,y){this.x=x;this.y=y;}')
    .replace('this.x+=axis.x;this.y+=axis.y;this.z+=axis.z;', 'this.x+=axis.x;this.y+=axis.y;')
    .replace('new Position(0,0,0)', 'new Position(0,0)')
    .replace('@fixedXYZ', '@fixed x, y')
    .replace('new Position(1,0,0)', 'new Position(1,0)')
    .replace(/\n\s*\* @ensures Object\.is\(this\.position\.z[^\n]*/, '');
  expect(await check(pair)).toEqual({ verified: ['Scene.translate'], diagnostics: [] });
  expect((await check(pair.replace('new Position(1,0)', 'new Position(1,1)'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  for (const [from, to] of [
    ['@fixed x, y', '@fixed'],
    ['@fixed x, y', '@fixed x'],
    ['@fixed x, y', '@fixed x x'],
    ['@fixed x, y', '@fixed x y\n * @fixedXYZ'],
    ['new Position(1,0)', 'new Position(1,0,0)'],
  ]) {
    const report = await check(pair.replace(from, to));
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).not.toBe('Postcondition failed');
  }
});

// #209: the checker validates the @fixed constructor and module obligations.
test('accepts @fixed reads, prototype flags and defaults that follow the obligations', async () => {
  const ok = source
    .replace('constructor(x,y,z)', 'static { this.prototype.isPosition = true; }\n  constructor(x = 0,y = 0,z = 0)')
    .replace('class Scene', 'function size(){return {X: X.x + X.y}.X;}\nclass Scene');
  expect(await check(ok)).toMatchObject({
    warnings: [{ tag: 'fixedXYZ', message: 'Use @fixed x y z instead of @fixedXYZ' }],
    verified: ['Scene.translate'],
    diagnostics: [],
  });
});

test('a descriptor reports a bad constructor argument at the field it initializes', async () => {
  const report = await check(source.replace('constructor(x,y,z){', 'constructor({x},y,z){'));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(
    /^Field position is given a value of another type .*Argument of type 'number' is not assignable/,
  );
});

test.each([
  ['class Position {', 'class Base {}\nclass Position extends Base {'],
  ['constructor(x,y,z){', 'constructor(...x){'],
  ['constructor(x,y,z){', 'constructor(x,y){'],
  ['this.z=z;}', '}'],
  ['this.z=z;}', 'this.z=z;}\n  constructor(){}'],
  ['this.z=z;}', 'this.z=z;}\n  w = 0;'],
  ['this.z=z;}', 'this.z=z;}\n  static { this.prototype.x = true; }'],
  ['this.z=z;}', 'this.z=z;}\n  static { this.prototype.isPosition = 1; }'],
  ['this.z=z;}', 'this.z=z;}\n  static { this.isPosition = true; }'],
  ['this.x=x;', 'this.x+=x;'],
  ['this.x=x;', 'this.x=y;'],
  ['this.x=x;', 'x;'],
  ['this.x=x;', 'that.x=x;'],
  ['this.x=x;', 'this.x=x*1;'],
  ['class Scene', 'function bad(){X.x++;}\nclass Scene'],
  ['class Scene', 'function bad(){delete X.x;}\nclass Scene'],
  ['class Scene', 'function bad(){X.x+=1;}\nclass Scene'],
  ['class Scene', 'function bad(){X.shift(X);}\nclass Scene'],
  ['class Scene', 'function bad(){return [X];}\nclass Scene'],
  ['class Scene', 'function bad(){register(X);}\nclass Scene'],
  ['class Scene', 'function bad(){this.position.items.push(X);}\nclass Scene'],
  ['class Scene', 'function bad(){return {X};}\nclass Scene'],
  ['class Scene', 'function bad(){X();}\nclass Scene'],
  ['class Scene', 'const y = X.x;\nclass Scene'],
])('rejects a broken @fixed obligation %s -> %s', async (from, to) => {
  const code = source.replace(from, to);
  expect(code).not.toBe(source);
  const report = await check(code);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/^A @fixed |^Field x is given a value of another type/);
});
