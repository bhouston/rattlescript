import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-detached-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test.each(['ts', 'js', 'isolated'])('detached clauses after the final function stay local in %s', async (mode) => {
  const source = `/** @returns {boolean}
 * @ensures result */
export function first(){return true;}
/** @returns {boolean}
 * @ensures result */
export function caller(){return last();}
/** @returns {boolean}
 * @ensures result */
export function last(){return true;}
`;
  for (const comment of ['/** @ensures false */', '// @requires false', '/* @ensure false */']) {
    const path = join(mkdtempSync(join(root, 'src')), mode === 'ts' ? 'f.ts' : 'f.js');
    const code = comment.startsWith('//') ? source.replace('function last()', 'const last = () =>') : source;
    writeFileSync(path, code + comment);
    const result = await verify([path], { isolated: mode === 'isolated' });
    expect(result.verified).toEqual(['first']);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          line: 10,
          column: comment.indexOf('@') + 1,
          message: expect.stringMatching(/Expected a contract|Unknown contract tag|ignored in an ordinary/),
        }),
        expect.objectContaining({ message: 'Unverified callee last' }),
      ]),
    );
  }
});
