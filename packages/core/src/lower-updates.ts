import ts from 'typescript';
import { always } from './evaluation-order.js';
import { shift } from './lower-arrays.js';
import { assign } from './lower-locals.js';
import { convert, nothing, executable, type Lowering } from './lowering.js';
import { marker } from './contract-expression.js';
import { unnamed } from './record-results.js';
import { compoundOperator, type Typed } from './scalar.js';
import { proofOnly } from './syntax.js';
import type { Scope } from './loop-inference.js';
import { nullable, isArray, isCollection, type Expr, type Stmt } from '@verifyscript/ir';
import { location } from './unsupported.js';
import { isCaptured } from './var-scope.js';

type Update = (ts.PrefixUnaryExpression | ts.PostfixUnaryExpression) & { operand: ts.Identifier };

const isUpdate = (node: ts.Node): node is Update =>
  (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
  !!compoundOperator(node.operator) &&
  ts.isIdentifier(node.operand);

/**
 * The `++` and `--` in indexes or arguments of a statement, as in `result[count++] = xs[i]`. The variable has to appear once, so
 * that nothing else in the statement can tell when the update runs. A function that reads it could be called there.
 */
function valueUpdates(node: ts.Statement, checker: ts.TypeChecker): Update[] {
  const assignment = ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression);
  if (!assignment && !ts.isVariableStatement(node) && !ts.isReturnStatement(node)) return [];
  const found: Update[] = [];
  const names = new Map<string, number>();
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child)) names.set(child.text, (names.get(child.text) ?? 0) + 1);
    if (isUpdate(child)) {
      const { parent } = child;
      if (ts.isElementAccessExpression(parent) && parent.argumentExpression === child && always(child, node))
        found.push(child);
      // Calls can be optional, conditional or erased contract markers.
      if (ts.isCallExpression(parent) && parent.arguments.includes(child) && evaluatedBefore(child, node, checker))
        found.push(child);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  // After an exception, a handler could read the variable.
  if (!found.length || proofOnly(node) || ts.findAncestor(node, ts.isTryStatement)) return [];
  return found.filter((update) => names.get(update.operand.text) === 1 && !isCaptured(update.operand, checker));
}

/** Lower a statement with updates in indexes and arguments: `++i` runs before the statement, and `i++` after it. */
export function withUpdates(lowering: Lowering, node: ts.Statement, scope: Scope, lower: () => Stmt[]): Stmt[] {
  const field = fieldIndex(lowering, node, scope, lower);
  if (field) return field;
  const updates = valueUpdates(node, lowering.checker);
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
export function evaluatedBefore(
  node: ts.Expression,
  statement: ts.Statement,
  checker: ts.TypeChecker,
): ts.Node[] | undefined {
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

const isFieldUpdate = ({ expression: callee }: ts.CallExpression) =>
  ts.isPropertyAccessExpression(callee) && (callee.name.text === 'delete' || callee.name.text === 'pop');

/** Leading updates in arithmetic returns. Only descend through the first operand.
 * Save a conditional's test before either arm can change the value it read. */
function arithmeticUpdates(lowering: Lowering, root: ts.Expression, scope: Scope): Stmt[] {
  const { updates } = lowering;
  const plain = (e: ts.Expression): boolean =>
    ts.isIdentifier(e) ||
    ts.isNumericLiteral(e) ||
    (ts.isParenthesizedExpression(e) && plain(e.expression)) ||
    (ts.isBinaryExpression(e) &&
      /^[+*/%<>-]=?$/.test(e.operatorToken.getText()) &&
      !compoundOperator(e.operatorToken.kind) &&
      plain(e.left) &&
      plain(e.right));
  const first = (e: ts.Expression): ts.Expression => {
    if (ts.isParenthesizedExpression(e)) return first(e.expression);
    if (ts.isBinaryExpression(e) && /^(?:[+*/%-]|[<>]=?|===|!==)$/.test(e.operatorToken.getText()) && plain(e.right))
      return first(e.left);
    return e;
  };
  const step = (e: ts.Expression): Stmt[] => {
    const left =
      ts.isPrefixUnaryExpression(e) && isUpdate(e)
        ? e.operand
        : ts.isBinaryExpression(e) &&
            compoundOperator(e.operatorToken.kind) &&
            ts.isIdentifier(e.left) &&
            plain(e.right)
          ? e.left
          : undefined;
    if (!left) return [];
    const name = lowering.irName(left);
    const sort = scope.get(name);
    if (sort !== 'float64' && sort !== 'number') return [];
    updates.delete(e);
    const result = assign(lowering, e, e, scope)!;
    updates.set(e, { sort, expr: { kind: 'var', name, loc: location(e) } });
    return result;
  };
  const head = first(root);
  if (!ts.isConditionalExpression(head)) return step(head);
  const before = step(first(head.condition));
  const yes = step(first(head.whenTrue));
  const no = step(first(head.whenFalse));
  if (!yes.length && !no.length) return before;
  const { condition } = head;
  const loc = location(condition);
  const name = lowering.freshCallbackBinding();
  const test: Expr = { kind: 'var', name, loc };
  updates.delete(condition);
  const expr = lowering.condition(condition, scope, executable);
  updates.set(condition, { sort: 'boolean', expr: test });
  return [...before, { kind: 'const', name, expr, loc }, { kind: 'if', test, yes, else: no, loc }];
}

/**
 * Lower a statement with assignments that are used as values, as in `Number.isFinite(x = +x) ? x : 0`, or with calls of
 * `parts.shift()`, `this.items.pop()` or `this.names.delete(k)`, whose value is in a const. Each one runs before the statement, in the order of JavaScript, and its
 * value is the variable. So what JavaScript evaluates before it has to be names and constants, and cannot read the
 * variable. `expression` refuses every other one.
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
    if (ts.isCallExpression(part) && isFieldUpdate(part) && !(ts.isExpressionStatement(node) && part.parent === node)) {
      updates.delete(part);
      if (waits(part) || !evaluatedBefore(part, node, checker)?.every((other) => settled(other, ''))) return;
      made.push(
        ...lowering.withCalls(part, () => {
          const change = lowering.methods?.update?.(lowering, part, scope);
          if (change) updates.set(part, change.value);
          return change?.statements ?? [];
        }),
      );
      return;
    }
    if (ts.isCallExpression(part) && part.parent !== node) {
      const change = shift(lowering, part, scope);
      if (!change) return;
      updates.delete(part);
      const { text } = (part.expression as ts.PropertyAccessExpression).expression as ts.Identifier;
      if (!evaluatedBefore(part, node, checker)?.every((other) => settled(other, text))) return;
      made.push(change.first, ...change.rest);
      updates.set(part, change.value);
      return;
    }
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
  if (!made.length && ts.isReturnStatement(node) && node.expression)
    made.push(...arithmeticUpdates(lowering, node.expression, scope));
  return [...made, ...lower()];
}

// For `bytes[cursor.value++]`, save the old index, write the field, then access the view.
function fieldIndex(lowering: Lowering, node: ts.Statement, scope: Scope, lower: () => Stmt[]): Stmt[] | undefined {
  if (!lowering.methods?.step || proofOnly(node)) return;
  let access: ts.Expression | undefined;
  if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
    const d = node.declarationList.declarations[0]!;
    if (ts.isIdentifier(d.name)) access = d.initializer;
  } else if (ts.isReturnStatement(node)) access = node.expression;
  else if (
    ts.isExpressionStatement(node) &&
    ts.isBinaryExpression(node.expression) &&
    node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (ts.isIdentifier(node.expression.right) || ts.isNumericLiteral(node.expression.right))
  )
    access = node.expression.left;
  if (access && ts.isNonNullExpression(access)) access = access.expression;
  if (!access || !ts.isElementAccessExpression(access) || ts.isOptionalChain(access)) return;
  const { expression: array, argumentExpression: step } = access;
  if (!ts.isPostfixUnaryExpression(step) || !ts.isPropertyAccessExpression(step.operand)) return;
  const { expression: owner } = step.operand;
  if (!ts.isIdentifier(owner) && owner.kind !== ts.SyntaxKind.ThisKeyword) return;
  if (
    !ts.isIdentifier(array) &&
    !(ts.isPropertyAccessExpression(array) && array.expression.kind === ts.SyntaxKind.ThisKeyword)
  )
    return;
  const view = lowering.expression(array, scope, executable);
  if (!view.object?.view || (view.expr.kind !== 'var' && view.expr.kind !== 'field')) return;
  const old = lowering.expression(step.operand, scope, executable);
  if ((old.sort !== 'number' && old.sort !== 'float64') || old.expr.kind !== 'field' || old.expr.object.kind !== 'var')
    return;
  // Both reads name data fields. The update cannot replace the view.
  if (view.expr.kind === 'field' && (view.expr.field === old.expr.field || view.expr.object.kind !== 'var')) return;
  const write = lowering.methods.step(lowering, step, scope);
  if (!write) return;
  const name = lowering.freshCallbackBinding();
  const loc = location(step);
  const saved: Typed = { sort: old.sort, expr: { kind: 'var', name, loc } };
  lowering.updates.set(step, saved);
  if (ts.isVariableStatement(node) && access === node.declarationList.declarations[0]?.initializer) {
    const read = lowering.expression(access, scope, executable);
    if (read.expr.kind === 'field' && read.expr.index && (read.sort === 'number' || read.sort === 'float64')) {
      const index = read.expr.index;
      const sort = nullable(read.sort, { null: false, undefined: true });
      const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
      const lower = binary('<=', { kind: 'literal', value: 0, loc }, index);
      const upper = binary('<', index, { kind: 'field', object: read.expr.object, field: 'length', loc });
      const inside = binary('&&', lower, upper);
      const whole: Expr = { kind: 'math', method: 'isSafeInteger', args: [saved.expr], loc };
      const test = saved.sort === 'number' ? inside : binary('&&', whole, inside);
      lowering.updates.set(access, {
        sort,
        expr: {
          kind: 'conditional',
          test,
          yes: convert(read, sort, access),
          else: convert(nothing(undefined, loc), sort, access),
          loc,
        },
      });
    }
  }
  const rest = lower();
  lowering.updates.delete(step);
  lowering.updates.delete(access);
  return [{ kind: 'const', name, expr: old.expr, loc }, ...write, ...rest];
}
