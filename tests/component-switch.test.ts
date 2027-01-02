import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-components-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let index = 0;
function check(body: string, post: string, pre = 'i === 0 || i === 1', selectorType = 'number') {
  const file = join(dir, 'case' + ++index + '.js');
  writeFileSync(
    file,
    `class Point {
    x = 0;
    y = 0;
    /** @param {${selectorType}} i
     * @param {number} v
     * @requires ${pre}
     * @ensures ${post}
     */
    access(i,v){ ${body} }
  }`,
  );
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const read = 'switch(i){case 0: return this.x; case 1: return this.y; default: throw Error();}';
const write = 'switch(i){case 0: this.x=v; break; case 1: this.y=v; break; default: throw Error();} return this;';
test('proves numeric switch selection and unchanged fields', async () => {
  expect((await check(read, 'Object.is(result,i === 0 ? this.x : this.y)')).verified).toEqual(['Point.access']);
  expect((await check(write, 'Object.is(this.y,i === 1 ? v : old(this.y))')).verified).toEqual(['Point.access']);
  expect((await check(write, 'Object.is(this.x,v)')).diagnostics[0].message).toBe('Postcondition failed');
});
test('a reachable throwing default is a verification failure', async () => {
  const report = await check(read, 'true', 'i === 2');
  expect(report.diagnostics[0]).toMatchObject({ counterexample: { i: '2' } });
});
test.each([
  [write.replace('break;', ''), 'Object.is(this.y, v)', 'Object.is(this.y, old(this.y))'],
  [write.replace('throw Error();', 'break;'), 'Object.is(this.x, i === 0 ? v : old(this.x))', 'Object.is(this.x, v)'],
  [write.replace('return this;', 'return v;'), 'Object.is(result, v)', 'Object.is(result, 1)'],
  [write.replace('this.x=v', 'this.x=i+v'), 'Object.is(this.x, i === 0 ? i + v : old(this.x))', 'this.x === 42'],
  [read.replace('return this.x;', ''), 'Object.is(result, this.y)', 'Object.is(result, this.x)'],
])('checks the selected path of %s', async (body, post, wrong) => {
  expect((await check(body, post)).verified).toEqual(['Point.access']);
  expect((await check(body, wrong)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  read.replace('case 1', 'case 0'),
  read.replace('switch(i)', 'switch(this.x)'),
  'const k = i + 2; ' + read.replace('switch(i)', 'switch(k)'),
])('requires an unreachable throwing default in %s', async (body) => {
  const report = await check(body, 'true');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Assertion failed');
});

test('refuses an increment whose result is returned', async () => {
  expect((await check(read.replace('this.x', 'this.x++'), 'true')).diagnostics).toHaveLength(1);
});

test('checks the type of the labels against the selector', async () => {
  expect((await check(read.replace('case 0', 'case "0"'), 'true')).diagnostics[0]?.message).toContain(
    'Expected float64, got string',
  );
  expect((await check(read, 'true', 'true', 'boolean')).diagnostics[0]?.message).toContain(
    'Expected boolean, got float64',
  );
});
