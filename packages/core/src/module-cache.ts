import ts from 'typescript';
import { builtIn } from './extensions.js';
import { generated, marker } from './lowering.js';
import { bindingsOf, namesOf } from './scopes.js';
import { isNative } from './syntax.js';
import { viewNamed } from './library.js';
import { countedRange, isModule, numberVariable } from './var-scope.js';

// A null-prototype dictionary, filled only by this function from the same counter.
// On a hit, the stored number is a previous reading of that counter. On a miss,
// the function returns the reading it just stored. Both satisfy countedRange.
// No intervening calls or coercions can change the key or the selected entry.
export function counterCache(fn: ts.Node, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    fn.type?.kind !== ts.SyntaxKind.NumberKeyword ||
    !ts.isSourceFile(fn.parent) ||
    !ts.isExternalModule(fn.parent) ||
    isNative(fn.parent)
  )
    return;
  const statements = fn.body.statements;
  const test = statements.at(-2),
    ret = statements.at(-1);
  if (
    !test ||
    !ret ||
    !ts.isIfStatement(test) ||
    test.elseStatement ||
    !ts.isReturnStatement(ret) ||
    !ret.expression ||
    !ts.isElementAccessExpression(ret.expression) ||
    !ts.isIdentifier(ret.expression.expression) ||
    !ts.isIdentifier(ret.expression.argumentExpression)
  )
    return;
  const { expression: id, argumentExpression: key } = ret.expression;
  const param = checker.getSymbolAtLocation(key)?.valueDeclaration;
  if (
    !param ||
    !ts.isParameter(param) ||
    param.parent !== fn ||
    param.type?.kind !== ts.SyntaxKind.StringKeyword ||
    param.initializer ||
    param.dotDotDotToken
  )
    return;
  const d = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    d.parent.parent.parent !== fn.parent ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export
  )
    return;
  const init = d.initializer;
  if (
    !init ||
    !ts.isCallExpression(init) ||
    init.expression.getText() !== 'Object.create' ||
    !ts.isPropertyAccessExpression(init.expression) ||
    !builtIn(checker.getSymbolAtLocation(init.expression.expression)?.valueDeclaration) ||
    init.arguments.length !== 1 ||
    init.arguments[0]!.kind !== ts.SyntaxKind.NullKeyword
  )
    return;
  const same = (at: ts.Expression) =>
    ts.isElementAccessExpression(at) &&
    !at.questionDotToken &&
    ts.isIdentifier(at.expression) &&
    ts.isIdentifier(at.argumentExpression) &&
    checker.getSymbolAtLocation(at.expression)?.valueDeclaration === d &&
    checker.getSymbolAtLocation(at.argumentExpression)?.valueDeclaration === param;
  const condition = test.expression;
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !same(condition.left) ||
    !ts.isIdentifier(condition.right) ||
    condition.right.text !== 'undefined' ||
    checker.getSymbolAtLocation(condition.right)?.valueDeclaration
  )
    return;
  const branch = test.thenStatement;
  const store = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0]! : branch;
  if (
    !ts.isExpressionStatement(store) ||
    !ts.isBinaryExpression(store.expression) ||
    store.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !same(store.expression.left)
  )
    return;
  const step = store.expression.right;
  if (!ts.isPostfixUnaryExpression(step) || !ts.isIdentifier(step.operand)) return;
  const counter = checker.getSymbolAtLocation(step.operand)?.valueDeclaration;
  if (
    !counter ||
    !ts.isVariableDeclaration(counter) ||
    !ts.isIdentifier(counter.name) ||
    numberVariable(counter, checker) !== undefined ||
    !countedRange(counter as Parameters<typeof countedRange>[0])
  )
    return;
  const reads: ts.ElementAccessExpression[] = [];
  const allowed = new Set<ts.Node>([condition.left, store.expression.left, ret.expression]);
  for (const stmt of statements.slice(0, -2)) {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression) || !generated(stmt.expression)) return;
    const call = stmt.expression;
    const tag = marker(checker, call);
    if (tag === 'requires') continue;
    const arg = call.arguments[0];
    if (tag !== 'ensures' || !arg || !ts.isArrowFunction(arg)) return;
    function visit(node: ts.Node) {
      if (ts.isElementAccessExpression(node) && same(node)) {
        reads.push(node);
        allowed.add(node);
      }
      if (!ts.isFunctionLike(node) && !ts.isCallExpression(node)) ts.forEachChild(node, visit);
    }
    visit(arg.body);
  }
  const names = namesOf(fn.parent);
  if (names.has('eval')) return;
  for (const use of names.get(id.text) ?? [])
    if (use !== d.name && bindingsOf(use).includes(d.name) && !allowed.has(use.parent)) return;
  return { d, reads, test, step, ret };
}

/** The initial built-in of a mutable typed array constructor binding, before any setter runs. */
export function moduleConstructor(target: ts.Declaration | undefined, checker: ts.TypeChecker) {
  if (
    !target ||
    !ts.isVariableDeclaration(target) ||
    !ts.isIdentifier(target.name) ||
    !ts.isVariableStatement(target.parent.parent) ||
    !ts.isSourceFile(target.parent.parent.parent) ||
    (target.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let ||
    !target.initializer ||
    !ts.isIdentifier(target.initializer) ||
    !builtIn(checker.getSymbolAtLocation(target.initializer)?.valueDeclaration)
  )
    return;
  return viewNamed(target.initializer.text);
}

// A direct final assignment cannot run other code before the postcondition. The argument's
// identity survives, even for a subclass. This says nothing about what its constructor does.
export function constructorStore(fn: ts.Node, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    !ts.isSourceFile(fn.parent) ||
    fn.asteriskToken ||
    fn.typeParameters ||
    fn.parameters.length !== 1 ||
    isNative(fn.parent)
  )
    return;
  const store = fn.body.statements.at(-1);
  if (!store || !ts.isExpressionStatement(store) || !ts.isBinaryExpression(store.expression)) return;
  const param = fn.parameters[0]!;
  if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken || checker.isOptionalParameter(param))
    return;
  const type = checker.getTypeAtLocation(param).getSymbol();
  if (!type?.name.endsWith('ArrayConstructor') || !type.declarations?.some(builtIn) || !isModule(fn.parent, checker))
    return;
  const { left, right, operatorToken } = store.expression;
  if (
    !ts.isIdentifier(left) ||
    operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(right) ||
    checker.getSymbolAtLocation(right)?.valueDeclaration !== param
  )
    return;
  const target = checker.getSymbolAtLocation(left)?.valueDeclaration;
  const initial = moduleConstructor(target, checker);
  if (!initial || type.name !== initial + 'Constructor' || target?.getSourceFile() !== fn.parent) return;
  const reads: ts.Identifier[] = [];
  for (const stmt of fn.body.statements.slice(0, -1)) {
    if (
      !ts.isExpressionStatement(stmt) ||
      !ts.isCallExpression(stmt.expression) ||
      !generated(stmt.expression) ||
      marker(checker, stmt.expression) !== 'ensures'
    )
      return;
    const arg = stmt.expression.arguments.at(0);
    if (
      !arg ||
      !ts.isArrowFunction(arg) ||
      !ts.isBinaryExpression(arg.body) ||
      ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        arg.body.operatorToken.kind,
      )
    )
      return;
    for (const operand of [arg.body.left, arg.body.right]) {
      if (!ts.isIdentifier(operand)) return;
      const binding = checker.getSymbolAtLocation(operand)?.valueDeclaration;
      if (binding === target) reads.push(operand);
      else if (binding !== param) return;
    }
  }
  return { store, left, reads };
}

// All fields are own data properties of a private literal. The function writes
// each field exactly once, with no reads, calls, coercions or other effects.
export function moduleReset(fn: ts.Node, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    !ts.isSourceFile(fn.parent) ||
    !ts.isExternalModule(fn.parent) ||
    isNative(fn.parent)
  )
    return;
  const last = fn.body.statements.at(-1);
  if (
    !last ||
    !ts.isExpressionStatement(last) ||
    !ts.isBinaryExpression(last.expression) ||
    !ts.isPropertyAccessExpression(last.expression.left)
  )
    return;
  const writes = new Set<ts.Statement>();
  const values = new Map<string, ts.Expression>();
  const allowed = new Set<ts.Node>();
  const guarantees: ts.Node[] = [];
  let d: ts.VariableDeclaration | undefined;
  const literal = (v: ts.Expression) =>
    ts.isNumericLiteral(v) ||
    ts.isStringLiteral(v) ||
    v.kind === ts.SyntaxKind.TrueKeyword ||
    v.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isArrayLiteralExpression(v) && !v.elements.length);
  for (const statement of fn.body.statements) {
    if (!ts.isExpressionStatement(statement)) return;
    const expr = statement.expression;
    if (ts.isCallExpression(expr) && generated(expr)) {
      const arg = expr.arguments[0];
      if (marker(checker, expr) !== 'ensures' || !arg || !ts.isArrowFunction(arg)) return;
      guarantees.push(arg.body);
      continue;
    }
    if (
      !ts.isBinaryExpression(expr) ||
      expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(expr.left) ||
      !ts.isIdentifier(expr.left.expression) ||
      !literal(expr.right) ||
      values.has(expr.left.name.text)
    )
      return;
    const id = expr.left.expression;
    const target = checker.getSymbolAtLocation(id)?.valueDeclaration;
    if (!target || !ts.isVariableDeclaration(target) || (d && target !== d)) return;
    d = target;
    values.set(expr.left.name.text, expr.right);
    allowed.add(id);
    writes.add(statement);
  }
  if (
    !d ||
    !ts.isIdentifier(d.name) ||
    d.parent.parent.parent !== fn.parent ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    !d.initializer ||
    !ts.isObjectLiteralExpression(d.initializer)
  )
    return;
  const keys = new Set(values.keys());
  for (const field of d.initializer.properties) {
    if (
      !ts.isPropertyAssignment(field) ||
      !ts.isIdentifier(field.name) ||
      field.name.text === '__proto__' ||
      !literal(field.initializer) ||
      !keys.delete(field.name.text)
    )
      return;
  }
  if (keys.size) return;
  const reads = new Map<ts.PropertyAccessExpression, ts.Expression>();
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      checker.getSymbolAtLocation(node.expression)?.valueDeclaration === d
    ) {
      const value = values.get(node.name.text);
      if (value && !ts.isArrayLiteralExpression(value)) {
        allowed.add(node.expression);
        reads.set(node, value);
      }
    }
    // In particular, do not replace a read in old(...).
    if (!ts.isCallExpression(node) && !ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  guarantees.forEach(visit);
  const names = namesOf(fn.parent);
  const name = d.name;
  if (names.has('eval') || names.get(name.text)?.some((use) => use !== name && !allowed.has(use))) return;
  return { d, writes, reads };
}
