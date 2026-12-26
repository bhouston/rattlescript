import ts from 'typescript';
import { assign } from './lower-locals.js';
import { executable, type Lowering } from './lowering.js';
import { compoundOperator } from './scalar.js';
import { proofOnly } from './syntax.js';
import type { Scope } from './loop-inference.js';
import type { Stmt } from './ir.js';

type Update = (ts.PrefixUnaryExpression | ts.PostfixUnaryExpression) & { operand: ts.Identifier };

const isUpdate = (node: ts.Node): node is Update =>
  (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
  !!compoundOperator(node.operator) &&
  ts.isIdentifier(node.operand);

/** Whether a statement that evaluates a node always does so, exactly once. */
function always(node: ts.Node, statement: ts.Statement): boolean {
  const { parent } = node;
  if (parent === statement) return true;
  if (ts.isConditionalExpression(parent) && parent.condition !== node) return false;
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === node &&
    ['&&', '||', '??', '&&=', '||=', '??='].includes(parent.operatorToken.getText())
  )
    return false;
  // A call can be a contract, which does not run, or have a callback. `?.` can skip what follows it.
  if (ts.isCallLikeExpression(parent) || ts.isFunctionLike(parent) || ts.isOptionalChain(parent)) return false;
  return always(parent, statement);
}

/**
 * The `++` and `--` in the indexes of a statement, as in `result[count++] = xs[i]`. The variable has to appear once, so
 * that nothing else in the statement can tell when the update runs.
 */
function indexUpdates(node: ts.Statement): Update[] {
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
  return found.filter((update) => names.get(update.operand.text) === 1 && always(update, node));
}

/** Lower a statement with the updates in its indexes: `++i` runs before the statement, and `i++` after it. */
export function withUpdates(lowering: Lowering, node: ts.Statement, scope: Scope, lower: () => Stmt[]): Stmt[] {
  const updates = indexUpdates(node);
  if (!updates.length) return lower();
  const step = (update: Update) => assign(lowering, update, update, scope)!;
  const before = updates.filter(ts.isPrefixUnaryExpression).flatMap(step);
  for (const update of updates) lowering.updates.set(update, lowering.expression(update.operand, scope, executable));
  const statements = lower();
  // Nothing can read a local after `return`.
  const after = ts.isReturnStatement(node) ? [] : updates.filter(ts.isPostfixUnaryExpression).flatMap(step);
  return [...before, ...statements, ...after];
}
