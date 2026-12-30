import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { runCases } from './record-cases.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-local-rows-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const head = `import { ensures, invariant, requires } from '@verifyscript/core';
`;
const two = { params: 'a: number, b: number', result: 'number', requires: '!Number.isNaN(a) && !Number.isNaN(b)' };
const rows = 'const rows = [[a, b], [b, a]];';

test('reads the rows of a local array literal', async () => {
  await runCases(head, [
    { ...two, name: 'rightFirst', ensures: 'r === a', body: `${rows} return rows[0][0];` },
    {
      ...two,
      name: 'rightIndex',
      params: 'a: number, b: number, i: number',
      requires: '(i === 0 || i === 1) && a < b',
      ensures: 'r === (i === 0 ? a : b)',
      body: `${rows} return rows[i][0];`,
    },
    {
      ...two,
      name: 'rightLoop',
      ensures: 'r === 0 || r === a || r === b',
      body: `${rows} let last = 0; for (const [x, y] of rows) { invariant(last === 0 || last === a || last === b); last = y; } return last;`,
    },
    {
      ...two,
      name: 'rightSome',
      result: 'boolean',
      ensures: 'r === (a > b || b > a)',
      body: `${rows} return rows.some(([x, y]) => x > y);`,
    },
    // One column can have whole numbers in one row and other numbers in another.
    {
      ...two,
      name: 'rightColumn',
      ensures: 'r === a + 3.5',
      body: 'const rows = [[0, 1], [a, 3.5]]; return rows[1][0] + rows[1][1];',
    },
    {
      ...two,
      name: 'rightLength',
      ensures: 'r === 5',
      body: `${rows} rows.push([1, 2]); return rows.length + rows[2].length;`,
    },
    { ...two, name: 'wrongRow', ensures: 'r === a', body: `${rows} return rows[1][0];`, breaks: '[1, 2]' },
    { ...two, name: 'wrongPlace', ensures: 'r === a', body: `${rows} return rows[0][1];`, breaks: '[1, 2]' },
    {
      ...two,
      name: 'wrongSame',
      result: 'boolean',
      ensures: 'r',
      body: 'const rows = [[a, b], [a, b]]; return rows[0] === rows[1];',
      breaks: '[1, 2]',
    },
  ]);
}, 60_000);

const changed = 'is changed here, but a checked function can only read it';
test.each([
  ['rows[0][0] = 9; return rows[0][0];', changed],
  ['const row = rows[0]; row[0] = 9; return rows[0][0];', changed],
  ['for (const row of rows) row[0] = 9; return rows[0][0];', changed],
  ['rows[0] = rows[1]; return rows[0][0];', changed],
  ['rows[0].push(9); return rows[0].length;', 'push is supported only on a local array'],
  ['rows.push([1]); return rows[2].length;', 'This array needs the length'],
  ['return rows[2][0];', 'Array index out of bounds'],
  ['const other = [[a, b], [b]]; return other[1][0];', 'needs new rows of one length'],
  ['const row = [a, b]; const other = [row, [a, b]]; row[0] = 9; return other[0][0];', 'needs new rows of one length'],
])('refuses %s', async (body, message) => {
  const path = join(dir, 'refused.ts');
  writeFileSync(path, `export function f(a: number, b: number): number { ${rows} ${body} }`);
  const { verified, diagnostics } = await verify([path]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('reads objects whose numbers are whole in the first one only', async () => {
  const path = join(dir, 'objects.js');
  writeFileSync(
    path,
    `/** @param {number} a
 * @returns {number}
 * @requires !Number.isNaN(a)
 * @ensures result === a */
export function f(a) { const xs = [{ at: { x: 1 } }, { at: { x: a } }]; return xs[1].at.x; }`,
  );
  for (const isolated of [true, false])
    expect(await verify([path], { isolated })).toMatchObject({ verified: ['f'], diagnostics: [] });
});
