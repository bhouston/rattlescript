import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-scratch-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
const temp = '/** @scratch */\nconst tmp = new Point();';
function check(body: string, contract = 'result === this.x', declaration = temp) {
  const path = join(directory, 'case' + ++index + '.js');
  writeFileSync(
    path,
    `
    class Point {
      x = 0;
      /** @param {number} x */
      set(x){this.x = x;return this;}
      /** @param {Point} p */
      copy(p){this.x = p.x;return this;}
      /** @param {number} x */
      add(x){this.x += x;return this;}
    }
    ${declaration}
    class Holder {
      prepare(){return tmp.set(1);}
      /** @ensures ${contract} */
      value(){${body}}
    }
  `,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('preserves private identity across chained and nested method calls', async () => {
  const report = await check('const p = this.prepare(); tmp.add(2); return p.x;', 'result === 3');
  expect(report).toEqual({ verified: ['Holder.value'], diagnostics: [] });
  const bad = await check('const p = this.prepare(); tmp.add(2); return p.x;', 'result === 1');
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('distinguishes scratch declarations from each other and the caller', async () => {
  const report = await check(
    'tmp.set(2); other.set(5); return tmp.x + other.x;',
    'result === 7',
    temp + '\n/** @scratch */\nconst other = new Point();',
  );
  expect(report).toEqual({ verified: ['Holder.value'], diagnostics: [] });
});

test.each([
  ['return tmp.x;', temp],
  ['return tmp.add(1).x;', temp],
  ['return tmp.set(1);', temp],
  ['return tmp.set(1).x;', temp + '\nexport { tmp as leak };'],
  ['return tmp.set(1).x;', temp + '\nexport const leak = tmp;'],
  ['return tmp.set(1).x;', temp + '\nfunction leak(){return tmp;}'],
  ['return tmp.set(1).x;', temp.replace('const', 'export const')],
  ['return tmp.set(1).x;', temp.replace('const', 'let')],
  ['return tmp.set(1).x;', temp.replace('@scratch', 'unmarked')],
  ['const n = tmp.set(1).x; const tmp = this; return n;', temp],
])('rejects unsupported temporary use %s %s', async (body, decl) => {
  const report = await check(body, 'true', decl);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('writes a temporary only when the operand of && runs', async () => {
  const body = 'tmp.set(2); const c = this.x === 0 && tmp.set(1).x === 1; return tmp.x;';
  expect((await check(body, 'result === (this.x === 0 ? 1 : 2)')).diagnostics).toEqual([]);
  expect((await check(body, 'result === 1')).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('folds identity comparisons between private scratch objects and the receiver', async () => {
  const body = 'const p=this.prepare(); if(p===this){return 1;} return 2;';
  expect((await check(body, 'result === 2')).diagnostics).toEqual([]);
  const changed = await check(body.replace('===', '!=='), 'result === 2');
  expect(changed.diagnostics[0]?.message).toBe('Postcondition failed');
});
