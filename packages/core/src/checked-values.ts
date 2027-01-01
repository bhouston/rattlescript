import ts from 'typescript';
import { isLabel } from './constant-tables.js';
import { alwaysLeaves } from './contract-expression.js';
import { changed } from './field-types.js';
import { literalKey, reflected, unwrap } from './module-writes.js';
import { bindingOf, isGlobal, isVoidZero, namesOf } from './scopes.js';
import { assigned } from './untrusted.js';

const isBoundary = (node: ts.Node) => ts.isFunctionLike(node) || ts.isClassElement(node) || ts.isSourceFile(node);
const around = (node: ts.Node) => ts.findAncestor(node.parent, isBoundary);
const isAccess = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
/** The built-in tests that no `undefined` passes. */
const tests = /^(?:Number\.is(?:Integer|SafeInteger|Finite|NaN)|Array\.isArray|isFinite)$/;
const equal = new Map([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, { same: true, loose: false }],
  [ts.SyntaxKind.EqualsEqualsToken, { same: true, loose: true }],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, { same: false, loose: false }],
  [ts.SyntaxKind.ExclamationEqualsToken, { same: false, loose: true }],
]);
const order = [
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
];
const isUndefined = (node: ts.Expression) =>
  isVoidZero(node) || (ts.isIdentifier(node) && node.text === 'undefined' && isGlobal(node));

/** Whether a value cannot be `undefined` where a test gave `outcome`. */
function excludes(given: ts.Expression, outcome: boolean, isValue: (node: ts.Expression) => boolean): boolean {
  const test = unwrap(given);
  const inner = (node: ts.Expression, result = outcome) => excludes(node, result, isValue);
  if (isValue(test)) return outcome;
  if (ts.isPrefixUnaryExpression(test))
    return test.operator === ts.SyntaxKind.ExclamationToken && inner(test.operand, !outcome);
  if (ts.isCallExpression(test)) {
    const { expression: callee, arguments: args } = test;
    const root = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
    const known = ts.isIdentifier(root) && isGlobal(root) && !!args[0] && isValue(unwrap(args[0]));
    return known && (outcome ? tests.test(callee.getText()) : callee.getText() === 'isNaN');
  }
  if (!ts.isBinaryExpression(test)) return false;
  const { left, right, operatorToken } = test;
  const { kind } = operatorToken;
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) {
    // Both sides of `a && b` are true if it is true. If it is false, only one of them has to be.
    const both = (kind === ts.SyntaxKind.AmpersandAmpersandToken) === outcome;
    return both ? inner(left) || inner(right) : inner(left) && inner(right);
  }
  const sides = [unwrap(left), unwrap(right)];
  // No order holds for `undefined`, which counts as NaN there.
  if (order.includes(kind)) return outcome && sides.some(isValue);
  const operator = equal.get(kind);
  if (!operator) return false;
  const same = operator.same === outcome;
  return [sides, sides.toReversed()].some(([value, other]) => {
    if (ts.isTypeOfExpression(value!))
      return (
        isValue(unwrap(value.expression)) && ts.isStringLiteralLike(other!) && same === (other.text !== 'undefined')
      );
    if (!isValue(value!)) return false;
    if (isUndefined(other!)) return !same;
    if (other!.kind === ts.SyntaxKind.NullKeyword) return operator.loose ? !same : same;
    return same && ts.isLiteralExpression(other!);
  });
}

/** The tests whose outcome is known where the code gets to a node, in the function or the file around it. */
export function passed(node: ts.Node): [test: ts.Expression, outcome: boolean][] {
  const found: [ts.Expression, boolean][] = [];
  for (let at = node; !isBoundary(at); at = at.parent) {
    const { parent } = at;
    if (ts.isIfStatement(parent) && at !== parent.expression)
      found.push([parent.expression, at === parent.thenStatement]);
    if (ts.isConditionalExpression(parent) && at !== parent.condition)
      found.push([parent.condition, at === parent.whenTrue]);
    if (ts.isBinaryExpression(parent) && at === parent.right) {
      const { kind } = parent.operatorToken;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) found.push([parent.left, true]);
      if (kind === ts.SyntaxKind.BarBarToken) found.push([parent.left, false]);
    }
    if (ts.isWhileStatement(parent) && at === parent.statement) found.push([parent.expression, true]);
    if (ts.isForStatement(parent) && at === parent.statement && parent.condition) found.push([parent.condition, true]);
    if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseOrDefaultClause(parent))
      for (const before of parent.statements.slice(0, Math.max(0, parent.statements.indexOf(at as ts.Statement))))
        if (ts.isIfStatement(before)) {
          if (alwaysLeaves(before.thenStatement)) found.push([before.expression, false]);
          else if (before.elseStatement && alwaysLeaves(before.elseStatement)) found.push([before.expression, true]);
        }
  }
  return found;
}

/** The `typeof` that a value has where a test gave `outcome`, if the test shows it. */
function kindAfter(
  given: ts.Expression,
  outcome: boolean,
  isValue: (node: ts.Expression) => boolean,
): string | undefined {
  const test = unwrap(given);
  if (ts.isPrefixUnaryExpression(test))
    return test.operator === ts.SyntaxKind.ExclamationToken ? kindAfter(test.operand, !outcome, isValue) : undefined;
  if (!ts.isBinaryExpression(test)) return;
  const { left, right, operatorToken } = test;
  const { kind } = operatorToken;
  if (kind === (outcome ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken))
    return kindAfter(left, outcome, isValue) ?? kindAfter(right, outcome, isValue);
  if (equal.get(kind)?.same !== outcome) return;
  const sides = [unwrap(left), unwrap(right)];
  for (const [value, other] of [sides, sides.toReversed()])
    if (ts.isTypeOfExpression(value!) && isValue(unwrap(value.expression)) && ts.isStringLiteralLike(other!))
      return other.text;
}

/**
 * The `typeof` of a constant where the code reads it, if a test on every path to the read shows it. No other code can
 * change the constant, and a primitive value has no members that could change.
 */
export function testedKind(read: ts.Identifier): string | undefined {
  const variable = bindingOf(read);
  const declaration = variable?.parent;
  if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration))) return;
  if (!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return;
  const isValue = (node: ts.Expression) => ts.isIdentifier(node) && bindingOf(node) === variable;
  for (const [test, outcome] of passed(read)) {
    const kind = kindAfter(test, outcome, isValue);
    if (kind) return kind;
  }
}

/** Whether a use of a variable does no more than read a member of its object or copy it, so nothing can change it. */
function onlyReads(use: ts.Expression) {
  let node = use;
  while (unwrap(node.parent as ts.Expression) === unwrap(node)) node = node.parent as ts.Expression;
  const { parent } = node;
  if (ts.isSpreadAssignment(parent)) return true;
  if (ts.isVariableDeclaration(parent)) return ts.isObjectBindingPattern(parent.name);
  if (!isAccess(parent) || parent.expression !== node || changed(parent) || assigned(parent)) return false;
  let access: ts.Expression = parent;
  while (unwrap(access.parent as ts.Expression) === unwrap(access)) access = access.parent as ts.Expression;
  // A method of the object can change it.
  return !(ts.isCallExpression(access.parent) && access.parent.expression === access);
}

/** Whether only the code that names its variable can get to the object that an expression makes. */
function isNew(value: ts.Expression) {
  const made = unwrap(value);
  if (reflected(made) !== 'assign') return ts.isObjectLiteralExpression(made);
  const target = (made as ts.CallExpression).arguments[0];
  const literal = target && unwrap(target);
  return !!literal && ts.isObjectLiteralExpression(literal) && !literal.properties.some(ts.isAccessor);
}

const usesOf = (variable: ts.Identifier) =>
  (namesOf(variable.getSourceFile()).get(variable.text) ?? []).filter(
    (use) => use !== variable && !isLabel(use) && bindingOf(use) === variable,
  );

/** Whether the code only compares a value or asks for its type, so that nothing else gets it. */
function isTested(value: ts.Expression) {
  const { parent } = value;
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    return kind >= ts.SyntaxKind.LessThanToken && kind <= ts.SyntaxKind.ExclamationEqualsEqualsToken;
  }
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression))
    return parent.expression.expression.getText() === 'Number';
  return ts.isTypeOfExpression(parent);
}

/**
 * Whether each place that gets a new object is a field with a type, whose store is checked by itself: a statement such
 * as `this.o = object`, also through a variable without a type that the code only stores in this way, or of which it
 * tests or stores a member. Another object can have a wider type for the same field.
 */
export function onlyStored(value: ts.Expression, checker: ts.TypeChecker): boolean {
  let node = value;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && !parent.type)
    return (
      // Another file can read an exported variable.
      !(ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export) &&
      usesOf(parent.name).every(
        (use) =>
          onlyStored(use, checker) ||
          (ts.isPropertyAccessExpression(use.parent) && (isTested(use.parent) || onlyStored(use.parent, checker))),
      )
    );
  // The value of an assignment that is part of a larger expression goes to another place too.
  if (!ts.isBinaryExpression(parent) || parent.right !== node || !ts.isExpressionStatement(parent.parent)) return false;
  const { left, operatorToken } = parent;
  if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(left)) return false;
  const field = left.expression.kind === ts.SyntaxKind.ThisKeyword && checker.getSymbolAtLocation(left.name);
  // A field of the type `any`, `object` or `T` says nothing about the members.
  const type = checker.getTypeAtLocation(left);
  return (
    !!field &&
    !(field.flags & ts.SymbolFlags.Accessor) &&
    !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.TypeParameter)) &&
    checker.getPropertiesOfType(checker.getNonNullableType(type)).length > 0
  );
}

/**
 * What the code has checked where it reads a variable: whether the variable, or a member of the new object in it, cannot
 * be `undefined` there. Nothing for a variable without a check. The check has to be in the same function, on every path
 * to the read, and nothing before the read may change the value:
 *
 *     const c = { ...defaults, ...options };
 *     if (!Number.isInteger(c.width)) throw new RangeError('width');
 *     this.width = c.width;
 */
export function checksOf(read: ts.Identifier): ((member: string | undefined) => boolean) | undefined {
  const variable = bindingOf(read);
  const declaration = variable && ts.findAncestor(variable, ts.isVariableDeclaration);
  if (!variable || !declaration?.initializer || variable === read) return;
  const place = around(read);
  if (around(declaration) !== place) return;
  const known = passed(read).filter(([test]) => test.pos >= declaration.end);
  if (!known.length) return;

  // The code of a function or of the next round of a loop can run before the read.
  const canPrecede = (use: ts.Node) =>
    use.pos < read.pos ||
    around(use) !== place ||
    !!ts.findAncestor(
      use,
      (n) => ts.isIterationStatement(n, false) && n.pos <= read.pos && read.end <= n.end && n.pos > declaration.pos,
    );
  const before = usesOf(variable).filter((use) => use !== read && canPrecede(use));
  if (before.some(assigned)) return;
  const object = declaration.name === variable && isNew(declaration.initializer) && before.every(onlyReads);

  return (member) => {
    if (member !== undefined && !object) return false;
    const isValue = (node: ts.Expression) => {
      if (member === undefined) return ts.isIdentifier(node) && bindingOf(node) === variable;
      if (!isAccess(node)) return false;
      const holder = unwrap(node.expression);
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : literalKey(node.argumentExpression);
      return name === member && ts.isIdentifier(holder) && bindingOf(holder) === variable;
    };
    return known.some(([test, outcome]) => excludes(test, outcome, isValue));
  };
}
