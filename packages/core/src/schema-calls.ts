import ts from 'typescript';
import { resolveSymbol } from './module-scope.js';

/** The top-level `const` with an initializer that a name stands for, also through an import. */
export function schemaConst(name: ts.Node, checker: ts.TypeChecker): ts.VariableDeclaration | undefined {
  if (!ts.isIdentifier(name)) return;
  const d = resolveSymbol(name, checker)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !ts.isIdentifier(d.name)) return;
  if (!ts.isVariableDeclarationList(d.parent)) return;
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
  const statement = d.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent)) return;
  return d.getSourceFile().isDeclarationFile ? undefined : d;
}
