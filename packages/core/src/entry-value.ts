// `old(e)` in a postcondition of a function. Only the verifier knows the state at entry, so `old` is no export:
// `annotate` declares it at the end of the text that TypeScript checks, which gives `old(e)` the type of `e`.
import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import type { Typed } from './scalar.js';
import { fail } from './unsupported.js';

/** A field can change which object it holds. A bare reference gives no snapshot of the object's contents. */
export function checkEntryValue(node: ts.Node, value: Typed): Typed {
  if (value.sort === 'object' && value.expr.kind !== 'field')
    fail(node, 'old() cannot snapshot a whole object or array. Put the read inside old(), as in old(b[i]) or old(o.n)');
  return value;
}

export const entryOnly = 'old() is available only in @ensures';

export const scalarSnapshot = 'A snapshot of a function must be a number, bigint, boolean or string';

/** For `old(e)` in a function without a state at entry, where `e` reads more than scalar parameters. */
export const entryScalars =
  'old() can read only scalar parameters here. It can read an object or array only in @ensures of class methods, of async functions and of functions that change an object parameter';

/** The function in `const name = snapshot(e)`, which `annotate` writes for `@snapshot name = e`. No code can use this name. */
export const snapshotCall = '__verifyscript_js_snapshot';

/**
 * Whether the engine has a built-in, for a function that replaces it otherwise, as in `Math.sign || function (x) {}`.
 * `annotate` writes `if (native('Math.sign')) return Math.sign(x);` in that function. No code can use this name.
 */
export const nativeCall = '__verifyscript_js_native';

/** The declaration of `old`, as the last statement of a file, or of {@link snapshotCall} or {@link nativeCall}. */
export const entryDeclaration = (file: string, name = 'old', erased = false) =>
  erased || javascriptFile.test(file)
    ? `/** @type {<T>(value: T) => T} */ var ${name};\n`
    : `declare function ${name}<T>(value: T): T;\n`;

/** Names that a statement declares or imports. */
export function declaredNames(node: ts.Statement): Set<string> {
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  const bindings = clause?.namedBindings;
  const names: (ts.Node | undefined)[] = [
    (node as ts.DeclarationStatement).name,
    clause?.name,
    ...(!bindings ? [] : ts.isNamespaceImport(bindings) ? [bindings.name] : bindings.elements.map((e) => e.name)),
    ...(ts.isVariableStatement(node) ? node.declarationList.declarations.map((d) => d.name) : []),
  ];
  return new Set(names.flatMap((name) => (name && ts.isIdentifier(name) ? [name.text] : [])));
}

/** Whether a statement is the declaration of `old`, {@link snapshotCall} or {@link nativeCall} that `annotate` adds. */
export function isEntryDeclaration(statement: ts.Node | undefined): boolean {
  if (!statement) return false;
  const names = ts.isStatement(statement) ? declaredNames(statement) : undefined;
  if (names?.has(snapshotCall) || names?.has(nativeCall)) return true;
  const source = statement.getSourceFile();
  if (statement !== source.statements.at(-1)) return false;
  // Only the comments with the numeric types of a JavaScript file can follow it.
  return (
    source.text.slice(statement.getStart(source, true), statement.end) + '\n' === entryDeclaration(source.fileName)
  );
}

/** Whether a call is `old(e)` with the `old` that `annotate` declares. */
export function isEntryCall(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'old') return false;
  if (node.arguments.length !== 1 || node.questionDotToken) return false;
  const declaration = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
  return isEntryDeclaration(
    declaration && ts.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration,
  );
}

/** The uses of `old` outside a postcondition. Nothing declares the name when the code runs, so each is an error. */
export function strayEntryValues(source: ts.SourceFile, checker: ts.TypeChecker): ts.Identifier[] {
  const declaration = source.statements.at(-1);
  if (!isEntryDeclaration(declaration)) return [];
  const found: ts.Identifier[] = [];
  const declares = (d: ts.Declaration | undefined) =>
    !!d && (ts.isVariableDeclaration(d) ? d.parent.parent : d) === declaration;
  const visit = (node: ts.Node, post: boolean): void => {
    if (node === declaration) return;
    if (!post && ts.isIdentifier(node) && node.text === 'old')
      if (declares(checker.getSymbolAtLocation(node)?.declarations?.[0])) found.push(node);
    const clause = ts.isCallExpression(node) && /^__verifyscript_(?:js_)?ensures$/.test(node.expression.getText());
    ts.forEachChild(node, (child) => visit(child, post || clause));
  };
  visit(source, false);
  return found;
}
