import { validLoopCount } from './verified-es.js';
import ts from 'typescript';
import { sortParts, type Sort, type Stmt, type Expr } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { marker, type Lowering } from './lowering.js';
import { binary, compoundOperator, numeric, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node;

/** Evaluate all the values before the first target, then assign from left to right. */
export function parallelStores(
  lowering: Lowering,
  scope: Scope,
  pattern: ts.ArrayLiteralExpression,
  source: ts.Expression,
  refers: (receiver: ts.Expression) => boolean,
  fresh: () => number,
  store: (target: ts.AccessExpression, value: ts.Expression) => Stmt[],
): Stmt[] | undefined {
  const targets = pattern.elements.map(unwrap);
  const right = unwrap(source);
  if (!ts.isArrayLiteralExpression(right) || right.elements.length !== targets.length) return;
  if (
    !targets.length ||
    !targets.every(
      (at): at is ts.AccessExpression =>
        (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) && refers(at.expression),
    )
  )
    return;
  if (right.elements.some((node) => ts.isSpreadElement(node) || ts.isOmittedExpression(node))) return;
  const values = right.elements.map((node): Stmt => {
    const name = '#part' + fresh();
    const value = lowering.expression(node, scope, {});
    lowering.updates.set(node, { ...value, expr: { kind: 'var', name, loc: location(node) } });
    return { kind: 'const', name, expr: value.expr, loc: location(node) };
  });
  const writes = targets.flatMap((node, i) => store(node, right.elements[i]!));
  for (const node of right.elements) lowering.updates.delete(node);
  return [...values, ...writes];
}

/** The new value of `target` in an update such as `target += 1` or `target++`. */
export const combined = (
  lowering: Lowering,
  update: ts.Expression,
  scope: Scope,
  target: ts.Expression,
  sort: Sort,
  operand?: Typed,
): Typed => {
  const loc = location(update);
  // Exactly the lowering of `a.x = a.x op e`, so every obligation of the long form applies.
  const assignment = ts.isBinaryExpression(update) ? update : undefined;
  const step = assignment ? undefined : (update as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression);
  const op = compoundOperator(assignment ? assignment.operatorToken.kind : step!.operator);
  if (!op) return fail(update, 'Unsupported assignment to a field');
  const { float64, mixed } = lowering;
  const one: Typed =
    sortParts(sort).base === 'bigint'
      ? { sort: 'bigint', expr: { loc, kind: 'literal', value: 1n } }
      : {
          sort: float64 && !mixed ? 'float64' : 'number',
          expr: { loc, kind: 'literal', value: 1, floating: float64 && !mixed },
        };
  const right = assignment ? assignment.right : target;
  const value = binary(
    update,
    loc,
    op,
    target,
    operand ?? lowering.expression(target, scope, {}),
    right,
    assignment ? lowering.expression(right, scope, {}) : one,
    float64,
    mixed,
    fail,
  );
  // `+` joins a string, but `++` makes a number of it.
  if (step && !numeric(value.sort) && value.sort !== 'bigint') fail(step, 'Expected a number');
  return value;
};

/** Expand a small counted loop. A method may also supply a bound from its preconditions. */
export function unroll(
  lowering: Lowering,
  node: ts.ForStatement,
  scope: Scope,
  {
    checker,
    counters,
    fixed,
    bounds,
  }: {
    checker: ts.TypeChecker;
    counters: Map<ts.Symbol, number>;
    fixed: (node: ts.Expression, entry?: boolean) => number | undefined;
    bounds?: ReadonlyMap<string, number>;
  },
): Stmt[] | undefined {
  const first = ts.isBlock(node.statement) ? node.statement.statements[0] : undefined;
  const annotation = first && ts.isExpressionStatement(first) ? first.expression : undefined;
  if (annotation && ts.isCallExpression(annotation) && marker(checker, annotation) === 'invariant') return;

  const { initializer: init, condition: test, incrementor: update, statement: body } = node;
  const [counter, other] = init && ts.isVariableDeclarationList(init) ? init.declarations : [];
  const isCounter = (x: ts.Node) => x.getText() === counter?.name.getText();
  if (!counter?.initializer || other || !test || !ts.isBinaryExpression(test)) return;
  const up = test.operatorToken.kind === ts.SyntaxKind.LessThanToken;
  if (!up && test.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return;
  if (!update || !(ts.isPostfixUnaryExpression(update) || ts.isPrefixUnaryExpression(update))) return;
  const step = { [ts.SyntaxKind.PlusPlusToken]: 1, [ts.SyntaxKind.MinusMinusToken]: up ? 0 : -1 }[
    update.operator as number
  ];
  if (!step || ![test.left, update.operand].every(isCounter)) return;
  const exits = (x: ts.Node): boolean =>
    ts.isBreakStatement(x) || ts.isContinueStatement(x) || !!ts.forEachChild(x, exits);
  if (exits(body)) return;
  const start = fixed(counter.initializer);
  const stated = fixed(test.right, true);
  const end = stated ?? (up ? bounds?.get(test.right.getText()) : undefined);
  if (start === undefined || end === undefined || !validLoopCount((end - start) * step)) return;
  const loc = location(test);
  const assert = (expr: Expr): Stmt => ({ kind: 'assert', expr, loc });
  // An assignment to the counter does not lower, because the counter is not in scope.
  const iterate = (value: number): Stmt[] =>
    lowering.withCalls(test, () => {
      counters.set(checker.getSymbolAtLocation(counter.name)!, value);
      // The value of a field at entry need not be its value here.
      const expr = ts.isNumericLiteral(test.right) ? undefined : lowering.expected(test, scope, {}, 'boolean');
      if (value === end) return expr ? [assert({ kind: 'unary', op: '!', operand: expr, loc })] : [];
      const inner = new Map(scope);
      const statements = (ts.isBlock(body) ? body.statements : [body]).flatMap((s) => lowering.statement(s, inner));
      const all = [...statements, ...iterate(value + step)];
      if (stated !== undefined) return expr ? [assert(expr), ...all] : all;
      return [{ kind: 'if', test: expr!, yes: all, else: [], loc }];
    });
  const statements = iterate(start);
  // Another loop can have a var of the name, with the same symbol.
  counters.delete(checker.getSymbolAtLocation(counter.name)!);
  return statements;
}
