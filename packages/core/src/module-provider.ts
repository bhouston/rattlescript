import ts from 'typescript';
import { bindingOf, bindingsOf, namesOf } from './scopes.js';
import { isModule } from './var-scope.js';
import { assigned } from './untrusted.js';
import { isNative } from './syntax.js';
import { isClause, marker } from './contract-expression.js';

// A replaceable provider can run arbitrary code, including a call back into
// this module. Only check wrappers that cannot observe anything after the call.
const providerType = (type?: ts.TypeNode) =>
  type &&
  ts.isFunctionTypeNode(type) &&
  !type.typeParameters &&
  !type.parameters.length &&
  type.type.kind === ts.SyntaxKind.NumberKeyword;

function setter(store: ts.Node) {
  if (
    !ts.isBinaryExpression(store) ||
    store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(store.left) ||
    !ts.isIdentifier(store.right) ||
    !ts.isExpressionStatement(store.parent)
  )
    return;
  const body = store.parent.parent;
  if (!ts.isBlock(body) || body.statements.length !== 1) return;
  const fn = body.parent;
  if (
    !ts.isFunctionDeclaration(fn) ||
    !ts.isSourceFile(fn.parent) ||
    fn.parameters.length !== 1 ||
    fn.asteriskToken ||
    fn.typeParameters
  )
    return;
  const param = fn.parameters[0]!;
  if (
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    param.questionToken ||
    !providerType(param.type) ||
    bindingOf(store.right) !== param.name
  )
    return;
  return fn;
}

function provider(id: ts.Identifier, checker: ts.TypeChecker) {
  const d = bindingOf(id)?.parent;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    !(d.parent.flags & ts.NodeFlags.Let) ||
    !ts.isIdentifier(d.name) ||
    !providerType(d.type) ||
    !d.initializer ||
    !ts.isArrowFunction(d.initializer) ||
    d.initializer.parameters.length ||
    d.initializer.modifiers?.length ||
    !ts.isNumericLiteral(d.initializer.body)
  )
    return;
  const file = d.getSourceFile();
  if (isNative(file) || !isModule(file, checker)) return;
  const names = namesOf(file);
  if (names.has('eval')) return;
  const writes = names
    .get(id.text)!
    .filter((use) => assigned(use) && bindingsOf(use).includes(d.name as ts.Identifier));
  return writes.length && writes.every((use) => setter(use.parent)) ? d : undefined;
}

export function providerSetter(fn: ts.FunctionDeclaration, checker: ts.TypeChecker) {
  const stmt = fn.body?.statements[0];
  if (!stmt || !ts.isExpressionStatement(stmt)) return false;
  const store = stmt.expression;
  return (
    ts.isBinaryExpression(store) &&
    ts.isIdentifier(store.left) &&
    setter(store) === fn &&
    !!provider(store.left, checker)
  );
}

// A callback can change shared state. The wrapper's postconditions can
// only mention the return value, so no claim relies on preserving that state.
function resultOnly(stmt: ts.Statement, checker: ts.TypeChecker) {
  if (
    !ts.isExpressionStatement(stmt) ||
    !ts.isCallExpression(stmt.expression) ||
    marker(checker, stmt.expression) !== 'ensures' ||
    stmt.expression.arguments.length !== 1
  )
    return false;
  const clause = stmt.expression.arguments[0]!;
  if (!ts.isArrowFunction(clause) || clause.parameters.length !== 1) return false;
  const result = clause.parameters[0]!.name;
  const outside = (node: ts.Node): boolean =>
    ts.isIdentifier(node) ? bindingOf(node) !== result : !!ts.forEachChild(node, outside);
  return !outside(clause.body);
}

export function providerCall(fn: ts.Node, checker: ts.TypeChecker) {
  if (
    !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn)) ||
    !fn.body ||
    fn.parameters.length ||
    fn.asteriskToken ||
    fn.type?.kind !== ts.SyntaxKind.NumberKeyword
  )
    return;
  let call: ts.Expression | undefined;
  if (!ts.isBlock(fn.body)) call = fn.body;
  else {
    const statements = fn.body.statements.filter((stmt) => !isClause(stmt));
    if (statements.length !== 1 || !ts.isReturnStatement(statements[0]!)) return;
    call = statements[0].expression;
  }
  if (
    !call ||
    !ts.isCallExpression(call) ||
    call.arguments.length ||
    call.questionDotToken ||
    !ts.isIdentifier(call.expression) ||
    !provider(call.expression, checker)
  )
    return;
  if (ts.isBlock(fn.body) && !fn.body.statements.filter(isClause).every((stmt) => resultOnly(stmt, checker))) return;
  return call;
}
