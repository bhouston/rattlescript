import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test, vi } from 'vitest';
import { outsideStores } from '../packages/core/src/outside-stores.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-store-scalars-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

test.each([true, false])(
  'compares the shape of primitive owners once with strictNullChecks=%s (#3860)',
  (strictNullChecks) => {
    const file = join(directory, 'owners.ts');
    writeFileSync(
      file,
      'interface Sized { length: number }\ninterface Fixed { length: 3 }\ninterface Data { value: string }',
    );
    const program = ts.createProgram([file], { strictNullChecks, types: [], lib: ['lib.es5.d.ts'] });
    const source = program.getSourceFile(file)!;
    const checker = program.getTypeChecker();
    const [sized, fixed, data] = source.statements.map((node) => checker.getTypeAtLocation(node));
    const { maySame } = outsideStores([source], program, new Map());
    const compare = vi.spyOn(checker, 'isTypeAssignableTo');
    for (let i = 0; i < 40; i++) {
      const tag = checker.getStringLiteralType(String(i).padStart(3, '0'));
      expect(maySame(sized!, tag)).toBe(true);
      expect(maySame(fixed!, tag)).toBe(false);
      expect(maySame(data!, checker.getNumberLiteralType(i))).toBe(false);
    }
    expect(compare.mock.calls.some(([a, b]) => a.isLiteral() || b.isLiteral())).toBe(false);
    compare.mockClear();
    for (const absent of [checker.getUndefinedType(), checker.getNullType()])
      expect(maySame(data!, absent)).toBe(!strictNullChecks);
    if (strictNullChecks) expect(compare).not.toHaveBeenCalled();
  },
);
