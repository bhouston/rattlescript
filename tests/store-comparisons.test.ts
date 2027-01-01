import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test, vi } from 'vitest';
import { outsideStores } from '../packages/core/src/outside-stores.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-store-comparisons-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

test('distinct literal tags do not fill the TypeScript cache with pairs of store types (#3860)', () => {
  const file = join(directory, 'tags.ts');
  const tags = Array.from({ length: 40 }, (_, i) => `interface Tag${i} { kind: 't${i}'; value: number }`);
  writeFileSync(
    file,
    [...tags, 'interface Wide { kind: string; value: number }', 'interface Dictionary { [key: string]: number }'].join(
      '\n',
    ),
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const types = source.statements.map((node) => checker.getTypeAtLocation(node));
  const dictionary = types.pop()!;
  const wide = types.pop()!;
  const { maySame } = outsideStores([source], program, new Map());
  const compare = vi.spyOn(checker, 'isTypeAssignableTo');
  for (const a of types) expect(types.filter((b) => maySame(a, b))).toEqual([a]);
  expect(compare.mock.calls.length).toBeLessThan(types.length * 2);
  compare.mockClear();
  expect(types.some((type) => maySame(type, dictionary))).toBe(false);
  expect(compare.mock.calls.some(([from]) => from === dictionary)).toBe(false);
  for (const type of types) expect(maySame(type, wide)).toBe(true);
});
