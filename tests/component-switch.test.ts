import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-components-'));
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
  read.replace('case 1', 'case 0'),
  read.replace('this.x', 'this.x++'),
  write.replace('break;', ''),
  write.replace('throw Error();', 'break;'),
])('rejects unsupported control flow %s', async (code) => {
  expect((await check(code, 'true')).diagnostics).toHaveLength(1);
});

test.each([
  [write.replace('return this;', 'return v;'), 'return this'],
  [write.replace('this.x=v', 'this.x=i+v'), 'numeric parameter'],
  [read.replace('switch(i)', 'switch(this.x)'), 'numeric parameter'],
  [read.replace('case 0', 'case "0"'), 'numeric switch labels'],
  [read.replace('return this.x;', ''), 'fallthrough'],
])('rejects an ambiguous component selector or assignment in %s', async (body, reason) => {
  const report = await check(body, 'true');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0].message).toContain(reason);
});

test('rejects a non-numeric selector even when every label is numeric', async () => {
  const report = await check(read, 'true', 'true', 'boolean');
  expect(report.diagnostics[0]?.message).toContain('numeric parameter');
});
