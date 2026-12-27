import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { Methods, scalarDefault, overloadDefault } from '../packages/core/src/methods.js';
import { methodReplay } from '../packages/core/src/method-replay.js';

const dir = mkdtempSync(join(tmpdir(), 'method-boundaries-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function source(text: string) {
  return ts.createSourceFile(join(dir, 'main.js'), text, ts.ScriptTarget.ES2022, true);
}

test('resolves JSDoc sibling classes only when an explicit import is optional', () => {
  writeFileSync(join(dir, 'Point.js'), 'class Point {} export {Point};');
  const methods = new Methods();
  const type = { file: source("import Other from './other.js';"), name: 'Point' };
  expect(methods.resolve(type).name?.text).toBe('Point');
  expect(() => methods.resolve(type, true)).toThrow('Cannot resolve isolated method receiver type Point');
});

test('distinguishes missing dependencies from syntax errors', () => {
  const file = source("import {Point} from './dep.js';");
  const methods = new Methods();
  expect(() => methods.resolve({ file, name: 'Point' })).toThrow('Cannot resolve method dependency');
  writeFileSync(join(dir, 'dep.js'), 'export class Point {');
  expect(() => methods.resolve({ file, name: 'Point' })).toThrow('Invalid JavaScript in');
});

test('folds parenthesized imported constants only inside a function', () => {
  writeFileSync(join(dir, 'constants.js'), 'export const step=(2+3);');
  const file = source("import other from 'other'; import {step} from './constants.js'; function f(){return step;}");
  const methods = new Methods();
  const folded: (string | undefined)[] = [];
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === 'step') folded.push(methods.numericImport(node));
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(folded).toEqual([undefined, '(2 + 3)']);
});

test.each([
  'async function f(){return 1;}',
  'function* f(){return 1;}',
  'const f = () => 1;',
  'function f(){} function f(){return 1;}',
])('rejects helper %s', (text) => {
  expect(() => new Methods().helper({ file: source(text), name: 'f' })).toThrow(
    'Expected a synchronous top-level function: f',
  );
});

test('accepts only scalar defaults of the declared kind over earlier numeric parameters', () => {
  const file = source(`
 /** @param {number} n
  * @param {boolean} enabled
  * @param {number} x
  * @param {number} y
  * @param {number} later
  * @param {number} self
  * @param {number} flag
  * @param {boolean} copy
  * @param {number} effect
  * @param {number} call
  * @param {number} field
  * @param {number} outer */
 function f(n=-1,enabled=false,x=-(n+1)*0.2/2,y,later=outer,self=self,flag=enabled,copy=enabled,effect=n++,call=g(n),field=this.n,outer=limit){}
 `);
  const fn = file.statements.find(ts.isFunctionDeclaration)!;
  expect(fn.parameters.map(scalarDefault)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

function method(body: string) {
  const file = source('class Point {' + body + '}');
  return file.statements.find(ts.isClassDeclaration)!.members.find(ts.isMethodDeclaration)!;
}

test('only folds a strict undefined test into an overload default', () => {
  expect(overloadDefault(method('set(x){if(x == undefined)x=this.x;}'), 'x')).toBeUndefined();
  expect(overloadDefault(method('set(x){if(x === undefined)x=this.x;}'), 'x')?.getText()).toBe('this.x');
});

function replay(condition: string, model: Record<string, string>, body = 'this.x += n;', type = 'number') {
  const text = `export class Point { reset(){}
 /** ${type ? '@param {' + type + '} n' : ''}
  * @ensures ${condition} */
 add(n){${body}}
 }`;
  return methodReplay(
    text,
    { file: 'point.js', line: 3, column: 5, message: 'Postcondition failed', counterexample: model },
    './point.js',
    2,
  );
}

test('captures old fields before replay and prints a closed implication', () => {
  const code = replay('ok: implies(true, Object.is(this.x, old(this.x) + 1));', { 'this.x': '-0', n: '1' });
  expect(code).toContain('const before1 = object0["x"];');
  expect(code).toContain('subject2.prototype["add"].call(object0, 1)');
  expect(code).toContain('(!(true) || (Object.is(object0["x"], (before1 + 1))))');
});

test.each([
  ['this.x === 0', { n: '1' }],
  ['this.x === 0', { 'this.x': '0' }],
  ['this.x === 0', { 'this.x': '0', 'this.x.y': '1', n: '1' }],
  ['this.x === 0', { 'this.x': '0', n: 'call()' }],
  ['unknown(this.x)', { 'this.x': '0', n: '1' }],
  ['true); call(); (false', { 'this.x': '0', n: '1' }],
] as const)('declines replay of unsupported predicates or incomplete models: %s', (condition, model) => {
  expect(replay(condition, model)).toBeUndefined();
});

test('declines replay with unknown aliasing or unmodeled method effects', () => {
  expect(replay('this.x === n.x', { 'this.x': '0', 'n.x': '1' }, 'this.x=n.x;', 'Point')).toBeUndefined();
  expect(replay('this.x === 0', { 'this.x': '0', n: '1' }, 'this.reset();')).toBeUndefined();
});

test('resolves only matching instance data descriptors', () => {
  const file = source(`class Point {
  static x=1;
  constructor(descriptors){
   Object.defineProperties(this,descriptors);
   Object.defineProperties(this,{y:{value:0}});
   Object.defineProperties(this,{
     /** @type {float64} */
     x:{value:1}
   });
  }
 }`);
  expect(new Methods().field({ file, name: 'Point' }, 'x')).toBe('float64');
});

test('rejects replay when a parameter has no type or a nested expression has no translation', () => {
  const model = { 'this.x': '0', n: '1' };
  expect(replay('result === true', model, 'this.x=n;', '')).toBeUndefined();
  expect(replay('result === unknown(this.x)', model)).toBeUndefined();
  expect(replay('arbitrary(this.x,1)', model)).toBeUndefined();
});

const lookupMagnitude = (extra: string) =>
  new Methods().method({ file: source(`class Box { magnitude(){return 1;} ${extra} }`), name: 'Box' }, 'magnitude');

test('isolated calls reject an overwritten method and allow disjoint keys', () => {
  expect(() => lookupMagnitude("'magnitude'(){return -1}")).toThrow('Expected a unique synchronous instance method');
  expect(() => lookupMagnitude('[key](){return -1}')).toThrow('Expected a unique synchronous instance method');
  expect(lookupMagnitude("static magnitude(){} ['other'](){} *[Symbol.iterator](){}").name.getText()).toBe('magnitude');
});
