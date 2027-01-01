import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-package-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const tree = join(dir, 'node_modules', 'tiny-tree');
mkdirSync(tree, { recursive: true });
writeFileSync(
  join(tree, 'package.json'),
  JSON.stringify({ name: 'tiny-tree', version: '1.0.0', type: 'module', types: 'index.d.ts' }),
);
writeFileSync(
  join(tree, 'index.d.ts'),
  `export interface Token { readonly width: number }
export interface Term<Name extends string> { readonly context: Name; readonly width: number }
export interface Dynamic { get width(): number }`,
);

let count = 0;
async function check(code: string) {
  const file = join(dir, 'user' + count++ + '.ts');
  writeFileSync(
    file,
    `import type * as tree from 'tiny-tree';
import type { Term } from 'tiny-tree';
export type Bool = Term<'main'>;
export class Reader {
  private seen = 0;
  ${code}
}`,
  );
  return verify([file]);
}

test.each([
  ['parameter', 'Object.is(result, token.width)', 'read(token: tree.Token): number { return token.width; }'],
  ['result', 'result === token', 'read(token: tree.Token): tree.Token { return token; }'],
  ['field', 'Object.is(result, this.root.width)', 'read(): number { return this.root.width; }'],
  ['alias', 'Object.is(result, token.width)', 'read(token: Bool): number { return token.width; }'],
])('an imported package interface in a method %s', async (where, post, method) => {
  const field =
    where === 'field' ? 'private readonly root: tree.Token; constructor(root: tree.Token) { this.root = root; }' : '';
  const run = (claim: string) =>
    check(`${field}
  /** @ensures ${claim} */
  ${method}`);
  expect(await run(post)).toMatchObject({ verified: ['Reader.read'], diagnostics: [] });
  expect((await run('!(' + post + ')')).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a getter in a package interface does not become a data field', async () => {
  const result = await check(`/** @ensures Object.is(result, token.width) */
  read(token: tree.Dynamic): number { return token.width; }`);
  expect(result.diagnostics[0]?.message).toContain('Expected a parameter with a supported JSDoc type');
});

test('the original package interface still identifies stores through aliases', async () => {
  const result = await check(`/** @ensures typeof result === "number" */
  read(token: tree.Token): number { return token.width; }
}
export function overwrite(token: tree.Token) {
  const mutable: { width: unknown } = token;
  mutable.width = 'wrong';`);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringMatching(/^Field width is given a value of another type/),
  );
});
