import ts from 'typescript';
import type { Expr, Shape, Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import { denseElement } from './object-array-writes.js';
import { literal } from './store-identity.js';
import { fail, location } from './unsupported.js';

function names(node: ts.Expression, declaration: ts.Declaration, checker: ts.TypeChecker) {
  return ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration === declaration;
}

/** Only a full traversal with one idempotent store. In particular, neither the
 * array reference nor the bound nor the assigned value can change in the body. */
export function resetStore(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isForOfStatement(node) && !ts.isForStatement(node)) return;
  const init = node.initializer;
  if (!init || !ts.isVariableDeclarationList(init) || init.declarations.length !== 1) return;
  const binding = init.declarations[0]!;
  if (!ts.isIdentifier(binding.name)) return;
  const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
  const statement = statements[0];
  if (statements.length !== 1 || !statement || !ts.isExpressionStatement(statement)) return;
  const store = statement.expression;
  if (
    !ts.isBinaryExpression(store) ||
    store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(store.left) ||
    !literal(store.right)
  )
    return;
  const receiver = store.left.expression;
  let array: ts.Expression;
  if (ts.isForOfStatement(node)) {
    if (
      node.awaitModifier ||
      binding.initializer ||
      !(init.flags & ts.NodeFlags.Const) ||
      !names(receiver, binding, checker)
    )
      return;
    array = node.expression;
  } else {
    const { condition, incrementor } = node;
    if (
      !(init.flags & ts.NodeFlags.Let) ||
      !binding.initializer ||
      !ts.isNumericLiteral(binding.initializer) ||
      binding.initializer.text !== '0' ||
      !condition ||
      !ts.isBinaryExpression(condition) ||
      condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
      !names(condition.left, binding, checker) ||
      !ts.isPropertyAccessExpression(condition.right) ||
      condition.right.name.text !== 'length' ||
      !incrementor ||
      !(ts.isPostfixUnaryExpression(incrementor) || ts.isPrefixUnaryExpression(incrementor)) ||
      incrementor.operator !== ts.SyntaxKind.PlusPlusToken ||
      !names(incrementor.operand, binding, checker) ||
      !ts.isElementAccessExpression(receiver) ||
      !names(receiver.argumentExpression, binding, checker)
    )
      return;
    array = condition.right.expression;
    if (
      !ts.isIdentifier(array) ||
      !ts.isIdentifier(receiver.expression) ||
      checker.getSymbolAtLocation(receiver.expression) !== checker.getSymbolAtLocation(array)
    )
      return;
  }
  if (!ts.isIdentifier(array)) return;
  const parameter = checker.getSymbolAtLocation(array)?.valueDeclaration;
  if (!parameter || !ts.isParameter(parameter) || !checker.isArrayType(checker.getTypeAtLocation(parameter))) return;
  return { parameter, array, key: store.left.name.text, right: store.right };
}

function cell(object: Expr, index: Expr, entry?: boolean): Expr {
  return { kind: 'field', object, field: denseElement, index, loc: object.loc, entry };
}

function value(lowering: Lowering, scope: Scope, records: Shape, key: string, right: ts.Expression) {
  const field = records.find((f) => f.name === key);
  if (!field || typeof field.sort !== 'string') return fail(right, 'Use a required scalar field of the array element');
  return lowering.expected(right, scope, {}, field.sort);
}

/** A write through a repeated reference preserves the prefix invariant since
 * the same value is stored each time. The engine proves this on the shared heap. */
export function resetLoop(
  lowering: Lowering,
  scope: Scope,
  store: NonNullable<ReturnType<typeof resetStore>>,
  owner: Expr,
  records: Shape,
): Stmt[] {
  const loc = location(store.right);
  const name = lowering.freshCallbackBinding();
  const index: Expr = { kind: 'var', name, loc };
  const bound: Expr = { kind: 'field', field: 'length', object: owner, loc };
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const op = (left: Expr, operator: string, right: Expr): Expr => ({ kind: 'binary', left, op: operator, right, loc });
  const rhs = value(lowering, scope, records, store.key, store.right);
  const j = lowering.freshCallbackBinding();
  const read: Expr = { kind: 'field', object: cell(owner, { kind: 'var', name: j, loc }), field: store.key, loc };
  return [
    { kind: 'let', name, expr: zero, loc },
    {
      kind: 'while',
      test: op(index, '<', bound),
      decreases: op(bound, '-', index),
      inferred: {},
      loc,
      invariants: [
        op(zero, '<=', index),
        op(index, '<=', bound),
        { kind: 'quantifier', op: 'forall', name: j, lower: zero, upper: index, body: op(read, '===', rhs), loc },
      ],
      body: [
        { kind: 'write', object: cell(owner, index), field: store.key, value: rhs, loc },
        { kind: 'assign', name, expr: op(index, '+', { kind: 'literal', value: 1, loc }), loc },
      ],
      update: [],
    },
  ];
}

export function recordTest(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  owner: Expr,
  records: Shape,
  op: 'forall' | 'exists',
): Expr {
  const arrow = node.arguments[0];
  const error = 'Compare one field to a literal, as in items.every(item => item.score === 1)';
  if (
    node.arguments.length !== 1 ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers?.length ||
    arrow.parameters.length !== 1
  )
    return fail(node, error);
  const param = arrow.parameters[0]!;
  const test = arrow.body;
  if (
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    !ts.isBinaryExpression(test) ||
    !(
      test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
    ) ||
    !ts.isPropertyAccessExpression(test.left) ||
    !names(test.left.expression, param, lowering.checker) ||
    !literal(test.right)
  )
    return fail(node, error);
  const loc = location(node);
  const name = lowering.freshCallbackBinding();
  const field = test.left.name.text;
  const left: Expr = {
    kind: 'field',
    object: cell(owner, { kind: 'var', name, loc }, mode.entry),
    field,
    loc,
    entry: mode.entry,
  };
  const right = value(lowering, scope, records, field, test.right);
  return {
    kind: 'quantifier',
    op,
    name,
    loc,
    lower: { kind: 'literal', value: 0, loc },
    upper: { kind: 'field', field: 'length', object: owner, loc, entry: mode.entry },
    body: { kind: 'binary', op: test.operatorToken.getText(), left, right, loc },
  };
}
