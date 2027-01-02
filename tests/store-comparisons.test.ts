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

test('a missed comparison of ordinary shapes checks each direction once (#4350)', () => {
  const file = join(directory, 'shapes.ts');
  writeFileSync(file, 'interface A { value: number }\ninterface B { value: string }');
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const [a, b] = source.statements.map((node) => checker.getTypeAtLocation(node));
  const { maySame } = outsideStores([source], program, new Map());
  const compare = vi.spyOn(checker, 'isTypeAssignableTo');
  const arrayLike = vi.spyOn(checker, 'isArrayLikeType');
  expect(maySame(a!, b!)).toBe(false);
  expect(compare).toHaveBeenCalledTimes(2);
  expect(arrayLike).not.toHaveBeenCalled();
});

test('the original owner can still match as an intersection or a dictionary (#4350)', () => {
  const file = join(directory, 'owners.ts');
  writeFileSync(
    file,
    `
    interface Pair { x: number; y: number }
    type Joined = { x: number; extra: true } & { y: number; extra: true };
    interface Values<T> { [key: string]: T }
    interface Numbers { [key: string]: number }
  `,
  );
  const program = ts.createProgram([file], { noLib: true, strict: true });
  const source = program.getSourceFile(file)!;
  const checker = program.getTypeChecker();
  const [pair, joined, values, numbers] = source.statements.map((node) => checker.getTypeAtLocation(node));
  const { maySame } = outsideStores([source], program, new Map());
  expect(maySame(pair!, joined!)).toBe(true);
  expect(maySame(values!, numbers!)).toBe(true);
  expect(maySame(pair!, joined!, true)).toBe(false);
  expect(maySame(values!, numbers!, true)).toBe(false);
});
