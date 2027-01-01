import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-neighboring-comments-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(code: string, mode: string) {
  const path = join(mkdtempSync(join(root, 'src')), 'comment.' + (mode === 'ts' ? 'ts' : 'js'));
  writeFileSync(path, code);
  return verify([path], { isolated: mode === 'isolated' });
}

const fn = (name: string, body = 'true') => `/** @returns {boolean}
 * @ensures result */
export function ${name}(){return ${body};}`;

test.each(['ts', 'js', 'isolated'])('a trailing condition between functions stays local in %s', async (mode) => {
  for (const comment of ['// @ensures false', '/* @ensure false */', '/** @requires false */']) {
    const source = fn('last') + ' ' + comment + '\n' + fn('other') + '\n' + fn('caller', 'last()');
    const result = await check(source, mode);
    expect(result.verified).toEqual(['other']);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 3, column: source.split('\n')[2]!.indexOf('@') + 1 }),
        expect.objectContaining({ message: 'Unverified callee last' }),
      ]),
    );
  }
});

test('an ambiguous condition on the same line as both functions cannot lead to a proof of either', async () => {
  const source = fn('left') + ' /* @requires false */ export function right(){return true;}\n' + fn('other');
  const result = await check(source, 'ts');
  expect(result.verified).toEqual(['other']);
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({ line: 3, column: source.split('\n')[2]!.indexOf('@') + 1 });
});
