import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { annotate } from '../packages/core/src/jsdoc.js';
import { contractCalls, ownFunction } from '../packages/core/src/module-writes.js';

vi.mock('typescript', async (importOriginal) => {
  const { default: compiler } = await importOriginal<{ default: typeof ts }>();
  return { default: { ...compiler, createSourceFile: vi.fn(compiler.createSourceFile) } };
});

function source(expression: string) {
  return ts.createSourceFile(
    'example.ts',
    `/** @ensures resultOk: ${expression}; */
    function f(implies: boolean) { return true; }`,
    ts.ScriptTarget.ES2022,
    true,
  );
}

test('only bare calls refer to contract functions, regardless of spacing around a property', () => {
  for (const access of ['obj.implies', 'obj. implies', 'obj . implies', 'obj?. implies']) {
    const file = source(`${access}(outer(inner()), "implies()")`);
    expect(contractCalls(file, true).map(({ name }) => name)).toEqual(['outer', 'inner']);
    expect(ownFunction(file, true)).toBeUndefined();
  }
  const file = source('`ignored() ${implies(a, b)}`');
  expect(contractCalls(file, true).map(({ name }) => name)).toEqual(['implies']);
  expect(ownFunction(file, true)?.name).toBe('implies');
});

test('a projected clause is parsed once across name checks, validation and rewrites', () => {
  const expression = 'implies(x > 0, x <= Int32.MAX_VALUE)';
  const input = `/** @requires ${expression} */\nexport function f(x: number) { return x; }`;
  const parser = vi.mocked(ts.createSourceFile);
  parser.mockClear();
  const parsed = annotate('f.ts', input, false, false, undefined, new Set(), true);
  expect(parsed).toHaveProperty('text', expect.stringContaining('2147483647'));
  expect(parser.mock.calls.filter(([, text]) => text === '(' + expression + ')')).toHaveLength(1);
});
