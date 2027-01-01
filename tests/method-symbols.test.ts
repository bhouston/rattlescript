import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { MethodSymbols, resultAnnotation } from '../packages/core/src/method-symbols.js';

test('class declarations and overloads belong to their original source nodes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-method-symbols-'));
  try {
    const path = join(dir, 'methods.ts');
    const text = `class Base { get id(): number { return 1; } }
class Item extends Base {
  static read(): string { return 'one'; }
  read(x: string): number;
  read(x: number): string;
  read(x: string | number) { return x; }
}
const item = new Item();
export { Item };`;
    writeFileSync(path, text);
    const program = ts.createProgram([path], { noLib: true, noResolve: true });
    const symbols = new MethodSymbols(() => program);
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
    const item = symbols.local(file, 'Item', ts.isClassDeclaration)!;
    expect(item).toBe(file.statements[1]);
    const statement = file.statements[2] as ts.VariableStatement;
    const created = statement.declarationList.declarations[0]!.initializer as ts.NewExpression;
    expect(symbols.binding(created.expression as ts.Identifier)).toBe(item.name);
    expect(symbols.members(item, 'id')).toEqual([]);
    const base = symbols.local(file, 'Base', ts.isClassDeclaration)!;
    const getter = symbols.signatures(base, 'id')![0]!;
    expect(getter).toBe(base.members[0]);
    expect(resultAnnotation(getter)?.getText()).toBe('number');
    expect(symbols.members(item, 'read', true)[0]).toBe(item.members[0]);
    expect(symbols.signatures(item, 'read')).toEqual([undefined]);
    const changed = ts.createSourceFile(
      path,
      text.replace('read(x: number): string', 'read(x: number): number'),
      ts.ScriptTarget.ES2022,
      true,
    );
    const updated = symbols.local(changed, 'Item', ts.isClassDeclaration)!;
    expect(symbols.signatures(updated, 'read')![0]).toBe(updated.members[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
