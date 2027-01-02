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

const identity = `/**
 * @flow
 */
/** @ensures result === x */
export function identity(x: string): string { return x; }`;

test('reads the multiline Flow header and keeps the contract location', async () => {
  expect(await check(identity)).toMatchObject({ verified: ['identity'], diagnostics: [] });
  const wrong = await check(identity.replace('===', '!=='));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics).toMatchObject([
    { line: 4, column: 14, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('recognizes a pragma below a license in a decorated block', async () => {
  const source = identity.replace(' * @flow', ' * Copyright Example.\n *\n * @flow strict-local');
  expect(await check(source.replaceAll('\n', '\r\n'))).toMatchObject({ verified: ['identity'], diagnostics: [] });
});

test.each([
  ' * Notes about @flow',
  ' * @flowing',
  ' * @flow-ignore',
  ' * @example\n * @flow',
  ' * ~~~js\n * @flow\n * ~~~',
])('a mention is not a pragma: %s', async (line) => {
  const result = await check(identity.replace(' * @flow', line));
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain('TS8010');
});

test.each([
  ['type Row = {| id: string |};', 'Flow exact object types'],
  ['opaque type Id = string;', 'Flow opaque type declarations'],
  ['function isId(x: string): boolean %checks { return !!x; }', 'Flow %checks predicates'],
])('identifies unsupported Flow syntax in %s', async (declaration, message) => {
  const result = await check(identity.replace('/** @ensures', declaration + '\n/** @ensures'));
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]).toMatchObject({ line: 4, message: expect.stringContaining(message) });
});

test.each(['type Metadata = {id: string};', 'function unrelated(id: string): string {return id;}'])(
  'keeps JSDoc types while leaving out %s',
  async (declaration) => {
    const source = `/**
 * Copyright Example
 * @flow
 */
${declaration}
/** @param {string} requestId
 * @returns {string}
 * @ensures target: result === requestId
 */
export function create(requestId /*: string */) {return requestId;}`;
    expect(await check(source)).toMatchObject({ verified: ['create'], diagnostics: [] });
    expect((await check(source.replace('===', '!=='))).diagnostics).toMatchObject([
      {
        line: 8,
        clause: 'target',
        message: 'Postcondition failed',
        counterexample: expect.objectContaining({ requestId: expect.any(String) }),
      },
    ]);
  },
);
