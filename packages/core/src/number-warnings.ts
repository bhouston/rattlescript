// The warnings of `warnNumberTypes`: each declaration of checked code with a `number` instead of a numeric type. They
// come from the source as it was written, and no proof depends on them.
import ts from 'typescript';
import { classInvariants, contractClass } from './methods.js';
import { hasContractTag } from './contract-expression.js';
import { boundArrow } from './module-scope.js';
import { javascriptFile } from './extensions.js';
import { statesContract } from './frontend.js';
import { marker } from './lowering.js';
import { location } from './unsupported.js';
import type { Diagnostic } from '@verifyscript/ir';
import { commentType } from './syntax.js';

const anyNumber = 'if it can be any number';

const tagged = (node: ts.Node, ...names: string[]) =>
  ts.getJSDocTags(node).some(({ tagName }) => names.includes(tagName.text));

/** A whole number as it is written, which says neither `int` nor `float64`. */
const wholeLiteral = (e: ts.Expression | undefined): boolean =>
  !!e &&
  (ts.isPrefixUnaryExpression(e)
    ? wholeLiteral(e.operand)
    : ts.isNumericLiteral(e) && Number.isInteger(Number(e.text)));

const typeOf = (node: ts.Node & { type?: ts.TypeNode }) => node.type ?? commentType(node);

/** The field that a statement such as `this.x = 0` in a constructor declares. */
const fieldStore = (node: ts.Node) =>
  ts.isExpressionStatement(node) &&
  ts.isBinaryExpression(node.expression) &&
  node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  ts.isPropertyAccessExpression(node.expression.left) &&
  node.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword
    ? { name: node.expression.left.name, value: node.expression.right }
    : undefined;

/** The name of the declaration that a comment or a function belongs to. */
function nameOf(node: ts.Node | undefined): ts.Node | undefined {
  if (!node || ts.isSourceFile(node) || ts.isBlock(node)) return;
  if (ts.isVariableStatement(node)) return node.declarationList.declarations[0]!.name;
  return fieldStore(node)?.name ?? (node as ts.NamedDeclaration).name ?? nameOf(node.parent);
}

/** The declaration that a `number` in a type belongs to: where it is, what it is called and its whole type. */
function ownerOf(keyword: ts.Node): { at: ts.Node; name: ts.Node; type: ts.Node; result?: boolean } | undefined {
  for (let type = keyword, node = type.parent; node && !ts.isSourceFile(node); type = node, node = node.parent) {
    if (ts.isJSDocTypeExpression(node)) continue;
    // `T[number]` is the type of an element, and `T extends number` has the type of its argument.
    if (ts.isTypeParameterDeclaration(node) || (ts.isIndexedAccessTypeNode(node) && node.indexType === type)) return;
    const written = ts.isJSDocTypeExpression(type) ? type.type : type;
    if (ts.isJSDocReturnTag(node) || ts.isJSDocTypeTag(node)) {
      const name = nameOf(node.parent.parent);
      const result = ts.isJSDocReturnTag(node);
      return name && { at: written, name, type: written, result };
    }
    if (ts.isJSDocParameterTag(node) || ts.isJSDocPropertyTag(node) || ts.isJSDocTypedefTag(node))
      return node.name && { at: node.name, name: node.name, type: written };
    if (ts.isTypeAliasDeclaration(node))
      return node.type === type ? { at: node.name, name: node.name, type } : undefined;
    if ((node as ts.Node & { type?: ts.Node }).type !== type) {
      if (ts.isExpression(node) || ts.isStatement(node)) return;
      continue;
    }
    if (ts.isParameter(node) && ts.isIndexSignatureDeclaration(node.parent)) return;
    if (ts.isParameter(node) || ts.isPropertySignature(node) || ts.isPropertyDeclaration(node))
      return node.name && { at: node.name, name: node.name, type };
    if (ts.isVariableDeclaration(node)) return { at: node.name, name: node.name, type };
    if (ts.isFunctionLike(node) && !ts.isIndexSignatureDeclaration(node)) {
      const name = nameOf(node);
      return name && { at: type, name, type, result: true };
    }
    if (ts.isExpression(node)) return;
  }
}

/**
 * Find the numbers without a numeric type in the functions, methods and classes of `files` that have a contract, and in
 * the types and constants that these use. `own` tells the files of the project from those of a package.
 */
export function numberWarnings(
  files: ts.SourceFile[],
  checker: ts.TypeChecker,
  own: (source: ts.SourceFile) => boolean,
): Diagnostic[] {
  const found = new Map<ts.Node, Diagnostic>();
  const seen = new Set<ts.Node>();
  // The variables that an array or a string is read with.
  const indices = new Set<ts.Symbol>();

  const warn = (at: ts.Node, name: ts.Node, type = 'number', result = false) => {
    const subject = (result ? 'The result of ' : '') + name.getText();
    const symbol = checker.getSymbolAtLocation(name);
    const advice =
      type !== 'number'
        ? `In place of number, write int, uint32, float32 or another numeric type, or float64 ${anyNumber}`
        : !result && symbol && indices.has(symbol)
          ? `Declare ${subject} as int if it is always whole, or as float64 ${anyNumber}`
          : `Declare it as int, uint32, float32 or another numeric type, or as float64 ${anyNumber}`;
    found.set(at, { ...location(at), message: `${subject} has the type ${type}. ${advice}` });
  };

  const symbolOf = (name: ts.Node) => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };

  function findIndices(node: ts.Node): void {
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.argumentExpression)) {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
      const symbol = checker.getSymbolAtLocation(node.argumentExpression);
      if (symbol && (type.flags & ts.TypeFlags.StringLike || checker.getIndexTypeOfType(type, ts.IndexKind.Number)))
        indices.add(symbol);
    }
    ts.forEachChild(node, findIndices);
  }

  /** Whether a variable only counts in whole steps, so that its type follows from its values. */
  function counts(d: ts.VariableDeclaration, scope: ts.Node) {
    const symbol = checker.getSymbolAtLocation(d.name);
    const steps = (node: ts.Node): boolean => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        ts.isIdentifier(node.left) &&
        checker.getSymbolAtLocation(node.left) === symbol &&
        !(/^[-+*]?=$/.test(node.operatorToken.getText()) && wholeLiteral(node.right))
      )
        return false;
      return !ts.forEachChild(node, (child) => !steps(child));
    };
    return steps(scope);
  }

  function visit(node: ts.Node, scope: ts.Node): void {
    if (seen.has(node)) return;
    seen.add(node);
    const inside = (child: ts.Node) => visit(child, scope);
    // A clause declares nothing that runs.
    if (ts.isCallExpression(node) && marker(checker, node)) return;
    if (node.kind === ts.SyntaxKind.NumberKeyword) {
      const owner = ownerOf(node);
      if (owner) warn(owner.at, owner.name, owner.type.getText().replace(/\s*\n[\s*]*/g, ' '), owner.result);
      return;
    }
    if (javascriptFile.test(node.getSourceFile().fileName))
      for (const doc of ts.getJSDocCommentsAndTags(node))
        if (ts.isJSDoc(doc) && doc.parent === node)
          // A type that a comment declares counts where code uses it.
          doc.tags?.filter((tag) => !ts.isJSDocTypedefTag(tag) && !ts.isJSDocCallbackTag(tag)).forEach(inside);
    if (ts.isTypeReferenceNode(node)) used(node.typeName);
    else if (ts.isImportTypeNode(node) && node.qualifier) used(node.qualifier);
    else if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)) used(node.expression);
    else if (ts.isIdentifier(node)) constant(node);
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node)) {
      const fixed = ts.isVariableDeclaration(node)
        ? ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const || counts(node, scope)
        : ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Readonly;
      if (!typeOf(node) && wholeLiteral(node.initializer) && !fixed) warn(node.name, node.name);
    }
    ts.forEachChild(node, inside);
  }

  /** Visit a type that checked code names, if the project declares it. */
  function used(name: ts.Node) {
    for (const d of symbolOf(name)?.declarations ?? [])
      if (
        own(d.getSourceFile()) &&
        (ts.isInterfaceDeclaration(d) ||
          ts.isTypeAliasDeclaration(d) ||
          ts.isJSDocTypedefTag(d) ||
          ts.isJSDocCallbackTag(d))
      )
        visit(d, d);
  }

  /** Visit the type of a variable of a module that checked code reads. */
  function constant(name: ts.Identifier) {
    const d = symbolOf(name)?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !ts.isVariableStatement(d.parent.parent)) return;
    const statement = d.parent.parent;
    if (!ts.isSourceFile(statement.parent) || !own(statement.parent) || seen.has(d)) return;
    const type = typeOf(d);
    if (type) visit(type, type);
    // The value is code of the module, not of the function.
    else if (!(d.parent.flags & ts.NodeFlags.Const)) visit(d, statement.parent);
  }

  function visitFunction(node: ts.Node, fn: ts.Node) {
    if (tagged(fn, 'numeric', 'trusted')) return;
    findIndices(node);
    visit(node, node);
  }

  function visitClass(cls: ts.ClassDeclaration) {
    const invariants = classInvariants(cls).length > 0;
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m)) visit(m, m);
      else if (invariants || hasContractTag(m)) visitFunction(m, m);
      if (!ts.isConstructorDeclaration(m)) continue;
      const declared = (name: string) =>
        cls.members.some((f) => ts.isPropertyDeclaration(f) && f.name.getText() === name);
      for (const statement of m.body?.statements ?? []) {
        const field = fieldStore(statement);
        if (!field || declared(field.name.text)) continue;
        // Without a contract, only the fields of the constructor count.
        const type = commentType(statement);
        if (type) visit(type, type);
        else if (wholeLiteral(field.value)) warn(field.name, field.name);
      }
    }
  }

  for (const source of files)
    for (const statement of source.statements) {
      if (contractClass(statement)) visitClass(statement);
      const fn = ts.isFunctionDeclaration(statement) ? statement : boundArrow(statement)?.fn;
      if (fn && statesContract(fn, checker)) visitFunction(statement, fn);
    }
  return [...found.values()].sort(
    (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line || a.column - b.column,
  );
}
