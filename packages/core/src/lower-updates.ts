import ts from 'typescript';
import { assign } from './lower-locals.js';
import { executable, type Lowering } from './lowering.js';
import { marker } from './contract-expression.js';
import { unnamed } from './record-results.js';
import { compoundOperator } from './scalar.js';
import { proofOnly } from './syntax.js';
import type { Scope } from './loop-inference.js';
import { isArray, isCollection, type Stmt } from './ir.js';
import { location } from './unsupported.js';
import { isCaptured } from './var-scope.js';

type Update = (ts.PrefixUnaryExpression | ts.PostfixUnaryExpression) & { operand: ts.Identifier };

const isUpdate = (node: ts.Node): node is Update =>
  (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
  !!compoundOperator(node.operator) &&
  ts.isIdentifier(node.operand);

/**
 * Whether a statement that evaluates a node always does so, exactly once. This lists the forms that do, so any other one
 * counts as one that may not. The default of a pattern and a callback may not run, and a call can be a contract.
 */
function always(node: ts.Node, statement: ts.Statement): boolean {
  const { parent } = node;
  if (parent === statement) return true;
  // `?.` can skip what follows it.
  if (ts.isOptionalChain(parent)) return false;
  let runs: boolean;
  if (ts.isConditionalExpression(parent)) runs = parent.condition === node;
  else if (ts.isVariableDeclaration(parent)) runs = parent.initializer === node;
  else if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.getText();
    // On the left of `=`, `[a = b]` and `{ a: a = b }` are patterns with a default.
    runs =
      parent.left === node
        ? operator !== '=' || !(ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node))
        : !['&&', '||', '??', '&&=', '||=', '??='].includes(operator);
  } else
    runs =
      ts.isVariableDeclarationList(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      ts.isPrefixUnaryExpression(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isAwaitExpression(parent) ||
      ts.isAssertionExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isTemplateExpression(parent) ||
      ts.isTemplateSpan(parent);
  return runs && always(parent, statement);
}

/**
 * The `++` and `--` in the indexes of a statement, as in `result[count++] = xs[i]`. The variable has to appear once, so
 * that nothing else in the statement can tell when the update runs. A function that reads it could be called there.
 */
function indexUpdates(node: ts.Statement, checker: ts.TypeChecker): Update[] {
  const assignment = ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression);
  if (!assignment && !ts.isVariableStatement(node) && !ts.isReturnStatement(node)) return [];
  const found: Update[] = [];
  const names = new Map<string, number>();
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child)) names.set(child.text, (names.get(child.text) ?? 0) + 1);
    if (isUpdate(child) && ts.isElementAccessExpression(child.parent) && child.parent.argumentExpression === child)
      found.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  // After an exception, a handler could read the variable.
  if (!found.length || proofOnly(node) || ts.findAncestor(node, ts.isTryStatement)) return [];
  return found.filter(
    (update) => names.get(update.operand.text) === 1 && always(update, node) && !isCaptured(update.operand, checker),
  );
}

/** Lower a statement with the updates in its indexes: `++i` runs before the statement, and `i++` after it. */
export function withUpdates(lowering: Lowering, node: ts.Statement, scope: Scope, lower: () => Stmt[]): Stmt[] {
  const updates = indexUpdates(node, lowering.checker);
  if (!updates.length) return lower();
  const step = (update: Update) => assign(lowering, update, update, scope)!;
  const before = updates.filter(ts.isPrefixUnaryExpression).flatMap(step);
  for (const update of updates) lowering.updates.set(update, lowering.expression(update.operand, scope, executable));
  const statements = lower();
  // Nothing can read a local after `return`.
  const after = ts.isReturnStatement(node) ? [] : updates.filter(ts.isPostfixUnaryExpression).flatMap(step);
  return [...before, ...statements, ...after];
}

type Assignment = ts.BinaryExpression & { left: ts.Identifier };

/** Whether a node is `x = value` for a variable. */
export const isAssignment = (node: ts.Node): node is Assignment =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left);

/** What a store evaluates before its value. The store itself comes last. */
const storeParts = (target: ts.Expression): ts.Expression[] => {
  if (ts.isIdentifier(target)) return [];
  if (ts.isPropertyAccessExpression(target)) return [target.expression];
  return ts.isElementAccessExpression(target) ? [target.expression, target.argumentExpression] : [target];
};

/**
 * What a statement evaluates before a node, from the inside out. Undefined if it might not evaluate the node exactly
 * once. This lists the forms with a known order, so any other one refuses the assignment.
 */
function evaluatedBefore(node: ts.Expression, statement: ts.Statement, checker: ts.TypeChecker): ts.Node[] | undefined {
  const found: ts.Node[] = [];
  let at: ts.Node = node;
  for (; at.parent !== statement; at = at.parent) {
    const { parent } = at;
    if (ts.isOptionalChain(parent)) return;
    if (ts.isVariableDeclaration(parent)) {
      const list = parent.parent;
      // The names of the declaration are not in scope yet.
      return ts.isVariableDeclarationList(list) && list.parent === statement && list.declarations[0] === parent
        ? [...found, parent.name]
        : undefined;
    }
    if (ts.isCallExpression(parent)) {
      // A contract does not run.
      if (marker(checker, parent)) return;
      const { expression: callee, arguments: args } = parent;
      if (callee === at) continue;
      found.push(ts.isPropertyAccessExpression(callee) ? callee.expression : callee);
      found.push(...args.slice(0, args.indexOf(at as ts.Expression)));
    } else if (ts.isBinaryExpression(parent)) {
      if (parent.left === at) continue;
      const operator = parent.operatorToken.getText();
      if (['&&', '||', '??', '&&=', '||=', '??='].includes(operator)) return;
      found.push(...(operator === '=' ? storeParts(parent.left) : [parent.left]));
    } else if (ts.isElementAccessExpression(parent)) {
      if (parent.argumentExpression === at) found.push(parent.expression);
    } else if (ts.isConditionalExpression(parent)) {
      if (parent.condition !== at) return;
    } else if (
      !ts.isParenthesizedExpression(parent) &&
      !ts.isPropertyAccessExpression(parent) &&
      !ts.isPrefixUnaryExpression(parent) &&
      !ts.isAssertionExpression(parent) &&
      !ts.isSatisfiesExpression(parent) &&
      !ts.isNonNullExpression(parent)
    )
      return;
  }
  return found;
}

/**
 * Lower a statement with assignments that are used as values, as in `Number.isFinite(x = +x) ? x : 0`. Each one runs
 * before the statement, in the order of JavaScript, and its value is the variable. So what JavaScript evaluates before
 * it has to be names and constants, and cannot read the variable. `expression` refuses every other assignment.
 */
export function withAssignments(lowering: Lowering, node: ts.Statement, scope: Scope, lower: () => Stmt[]): Stmt[] {
  const { checker, fn, updates } = lowering;
  const root = ts.isVariableStatement(node)
    ? node.declarationList
    : ts.isExpressionStatement(node) || ts.isReturnStatement(node) || ts.isIfStatement(node)
      ? node.expression
      : undefined;
  if (!root || fn.spec || fn.lemma || proofOnly(node)) return lower();
  const made: Stmt[] = [];
  const settled = (part: ts.Node, name: string): boolean => {
    if (ts.isParenthesizedExpression(part)) return settled(part.expression, name);
    if (ts.isIdentifier(part)) return part.text !== name;
    if (isAssignment(part)) return updates.has(part) && part.left.text !== name;
    if (ts.isPrefixUnaryExpression(part)) return ts.isNumericLiteral(part.operand);
    return (
      ts.isLiteralExpression(part) ||
      [
        ts.SyntaxKind.ThisKeyword,
        ts.SyntaxKind.NullKeyword,
        ts.SyntaxKind.TrueKeyword,
        ts.SyntaxKind.FalseKeyword,
      ].some((kind) => part.kind === kind)
    );
  };
  const waits = (part: ts.Node): boolean =>
    ts.isAwaitExpression(part) || ts.isYieldExpression(part) || !!ts.forEachChild(part, waits);
  const visit = (part: ts.Node): void => {
    if (ts.isFunctionLike(part)) return;
    // The assignments inside the value run first.
    ts.forEachChild(part, visit);
    if (!isAssignment(part) || part.parent === node || waits(part)) return;
    // An unrolled loop lowers its body more than once.
    updates.delete(part);
    const { left, right } = part;
    const name = lowering.irName(left);
    const sort = scope.get(name);
    // An array, an object, a `Map` or a `Set` would get a second name.
    if (!sort || sort === 'object' || isArray(sort) || isCollection(sort) || lowering.dates.has(name)) return;
    if (!evaluatedBefore(part, node, checker)?.every((other) => settled(other, left.text))) return;
    const store = () => unnamed(lowering, right, scope, () => assign(lowering, part, part, scope)!);
    const stored = lowering.withCalls(right, store);
    // The other calls of the statement run after the assignment, so a handler sees the new value.
    for (const stmt of stored) stmt.calls ??= false;
    made.push(...stored);
    updates.set(part, { sort, expr: { kind: 'var', name, loc: location(part) } });
  };
  visit(root);
  return [...made, ...lower()];
}
