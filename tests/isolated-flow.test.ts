import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-isolated-flow-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string, isolated = true) {
  const path = join(dir, 'array' + ++id + '.js');
  writeFileSync(path, body);
  return verify([path], { isolated });
}

const example = `// @flow
type Size = {width: number, height: number};

/**
 * @requires size.width >= 0 && size.height >= 0
 * @ensures result >= 0
 */
export function area(size: Size): number {
  return size.width * size.height;
}
`;
test('checks the Flow contract and preserves the original line for a counterexample', async () => {
  expect((await check(example)).diagnostics).toMatchObject([
    { line: 6, message: 'Postcondition failed', counterexample: expect.objectContaining({ $result: 'NaN' }) },
  ]);
  const bounded = example.replace(
    'size.height >= 0',
    'size.height >= 0 && Number.isFinite(size.width) && Number.isFinite(size.height)',
  );
  expect(await check(bounded)).toMatchObject({ verified: ['area'], diagnostics: [] });
});
test('a block pragma admits a transitive type alias', async () => {
  const source = `// License
/* @flow */
type Scalar = number;
type Size = {width: Scalar};
/** @ensures Object.is(result,size.width) */
export function width(size:Size):number {return size.width;}`;
  expect(await check(source)).toMatchObject({ verified: ['width'], diagnostics: [] });
});
test.each([
  [example, false],
  [example.replace('// @flow', '// regular'), true],
] as const)('typed JavaScript still needs a Flow pragma and isolated mode %#', async (source, isolated) => {
  const report = await check(source, isolated);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.some((d) => d.message.includes('TypeScript files'))).toBe(true);
});
