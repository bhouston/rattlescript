import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-boundaries-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
/** The first problem, or what verifies. */
async function check(source: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path], { isolated: true, numericMode: 'float64' });
  return diagnostics[0] ?? { verified };
}

function project(body: string, contract = '@ensures result === this', members = '') {
  return check(`
 function identity(x){return x;}
 class Point {
 ${members}
 /** @param {number} n
  * ${contract}
  */
 move(n){${body} return this;}
 }`);
}

test.each([
  ['@ensures this.x +', 'Expected one contract argument'],
  ['@ensures', 'Expected one contract argument'],
  ['@reads this', 'Expected field paths in reads'],
  ['@writes n.x\n * @ensures true', 'Undeclared write of this.x in move'],
  ['@reads this.x\n * @reads this.y', 'Expected one reads list'],
  ['@decreases n', '@decreases is unsupported here'],
])('reports an invalid mutation contract %s', async (contract, message) => {
  expect(await project('this.x=n;', contract)).toMatchObject({ message });
});

test.each([
  ['this.x=identity(n);', 'Expected a parameter with a supported JSDoc type'],
  ['this.x=n[0];', 'Expected a readonly array parameter'],
  ['this.x=(n=1);', 'Unsupported binary operator ='],
  ['this.x=new n();', 'Field x holds new n(), which is not a number. Declare its type'],
  ['this.x=new Point();', 'Field x holds new Point(), which is not a number. Declare its type'],
  ['let n;', 'Expected valid declarations'],
  [
    'while(n>0){}',
    'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
  ],
])('declines unsupported mutation body %s', async (body, message) => {
  expect(await project(body)).toMatchObject({ message });
});

test.each([
  ['set(x){this.x=x;return this;}', 'this.set(n);', 'Expected a parameter with a supported JSDoc type'],
  ['x=0;\n/** @param {Point} x */ set(x){this.x=x.x;return this;}', 'this.set(n);', 'Expected the declared class'],
  ['/** @param {uint8} x */ set(x){this.x=x;return this;}', 'this.set(this);', 'Expected number, got object'],
  ['constructor(){this.init();}', 'const p=new Point();', 'Expected a unique synchronous instance method Point.init'],
  ['constructor(){}', 'const p=new Point(); this.x=p.x;', expect.stringContaining('x can be undefined in a new Point')],
])('validates the inlined declaration %s', async (members, body, message) => {
  expect(await project(body, undefined, members)).toMatchObject({ message });
});

test.each([
  ['if(n<0)return false; for(let i=0;i<2;i++){if(i===n)return true;}', 'Postcondition failed'],
  [
    'for(let i=0;i<n;i++){if(i===n)return true;}',
    'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
  ],
  ['if(n<0)return false; this.x=n;', 'Postcondition failed'],
])('rejects unsupported read-only search %s', async (body, message) => {
  const result = await check(`
 class Search {
 bump(){this.x=1;return true;}
 /** @param {number} n
  * @preserves none
  * @ensures result === true */
 find(n){${body}return false;}
 }`);
  expect(result).toMatchObject({ message });
});

test('reserves result for the postcondition', async () => {
  expect(
    await check(`class Point{
 /** @param {number} result
  * @ensures result === this */
 move(result){this.x=result;return this;}
 }`),
  ).toMatchObject({ message: 'Result cannot shadow a parameter' });
});

test.each([
  ['this.x=this.points.size;', 'Expected the length or an element of an array'],
  ['this.x=this.points[n+1].x;', 'Expected a constant index below a length that a precondition states'],
  ['this.x=this.elements.size;', 'Expected the length or an element of an array'],
])('validates storage references and chained assignments: %s', async (body, message) => {
  const declarations = `
 constructor(){
 /** @type {Array<Point>} */
 this.points=[];
 /** @type {Point} */
 this.min=null;
 }`;
  const contract =
    '@requires this.points.length === 2\n * @requires this.elements.length === 2\n * @ensures result === this';
  expect(await project(body, contract, declarations)).toMatchObject({ message });
});

// Each of these was once outside of the model.
test.each([
  ['a call that may not run', 'const changed=n>0 || this.bump();'],
  ['a chained write', 'this.min.x=this.x=n;'],
  ['an increment', 'this.x++;'],
  ['a local without a value', 'let x; if(n>0){this.x=n;}'],
  ['a return in one branch', 'if(n>0){return this;}else{this.x=n;}'],
  ['a counter that shadows a parameter', 'for(let n=0;n<2;n++){if(n===0)return this;}'],
  ['a constant in a loop', 'for(let i=0;i<2;i++){const m=i;if(m===0)return this;}'],
  ['a call in the test of a loop', 'for(let i=0;i<2;i++){if(this.bump())return this;}'],
])('checks %s', async (_, body) => {
  const members = `constructor(){this.x=0;
 /** @type {Point} */
 this.min=this;}
 bump(){this.x=1; return true;}`;
  expect(await project(body, undefined, members)).toEqual({ verified: ['Point.move'] });
  expect(await project(body, '@ensures result !== this', members)).toMatchObject({ message: 'Postcondition failed' });
});

test.each(['return name;', 'if(this.x>0){return name;}return name;'])(
  'projects opaque string returns: %s',
  async (body) => {
    const result = await check(`class Point{
 /** @param {string} name
  * @ensures result === name */
 getName(name){${body}}
 }`);
    expect(result).not.toHaveProperty('message');
  },
);

test('rejects writes to prototype properties of an output parameter', async () => {
  const result = await check(`class Point{
 /** @param {Point} out
  * @writes out.constructor
  * @ensures result === this */
 copy(out){out.constructor=0;return this;}
 }`);
  expect(result).toMatchObject({ message: 'Expected a data field, but every object inherits constructor' });
});

test('stops expansion of a recursive class invariant', async () => {
  const result = await check(`
 /** @invariant this.child.x >= 0 */
 class Node {
 /** @type {Node} */
 child;
 /** @ensures result === this */
 update(){this.x=1;return this;}
 }`);
  expect(result).toMatchObject({ message: 'An invariant that leads to an object of its own class is unsupported' });
});
