import { validLoopCount } from './verified-es.js';
import ts from 'typescript';
import { numericRefinement, sortParts, type Sort, type Stmt, type Expr } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { marker, type Lowering } from './lowering.js';
import { binary, compoundOperator, numeric, type ObjectType, type Typed } from './scalar.js';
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

/** Resolve the class or shape first. Both then read the same heap slot. */
export function readField(
  receiver: Typed,
  key: string,
  sort: Sort,
  loc: Expr['loc'],
  { entry, index, object }: { entry?: boolean; index?: Expr; object?: ObjectType } = {},
): Typed {
  const parent = receiver.object?.path;
  const path = parent && parent + '.' + key;
  return {
    sort,
    expr: { kind: 'field', object: receiver.expr, field: key, loc, ...(entry && { entry }), ...(index && { index }) },
    ...(object && { object: { ...object, path } }),
  };
}

/** An object pattern reads its receiver once, then binds each field in source order. */
export function bindFields(
  lowering: Lowering,
  scope: Scope,
  pattern: ts.ObjectBindingPattern,
  receiver: Typed,
  name: string,
  read: (saved: Typed, key: string, item: ts.BindingElement) => Typed | undefined,
  shadow = false,
): Stmt[] {
  const loc = receiver.expr.loc;
  const saved: Typed = { ...receiver, expr: { kind: 'var', name, loc } };
  const result: Stmt[] = [{ kind: 'const', name, expr: receiver.expr, loc }];
  for (const item of pattern.elements) {
    const key = item.propertyName ?? item.name;
    if (!ts.isIdentifier(key) || !ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer)
      fail(item, 'Name each field separately, as in const { x, y } = point');
    const value = read(saved, key.text, item);
    if (!value) continue;
    const id = lowering.introduce(item.name, scope, shadow);
    scope.set(id, value.sort);
    if (value.object) lowering.methods!.known.set(id, value.object);
    result.push({ kind: 'const', name: id, expr: value.expr, loc: location(item) });
  }
  return result;
}

/** A missing object has the null heap reference. */
export const isNil = (op: '===' | '!==', left: Expr, loc = left.loc): Expr => {
  return { kind: 'binary', op, left, right: { kind: 'null', loc }, loc };
};

/** A nullable scalar uses null/undefined directly or a separate presence tag on a class. */
export function absentField(value: Expr, loc: Expr['loc'], tags?: { null: boolean; undefined: boolean }): Expr {
  if (!tags) return { kind: 'binary', op: '==', left: value, right: { kind: 'literal', value: null, loc }, loc };
  const is = (tag: bigint): Expr => ({
    kind: 'binary',
    op: '===',
    left: value,
    right: { kind: 'literal', value: tag, loc },
    loc,
  });
  if (tags.null && tags.undefined) return { kind: 'binary', op: '||', left: is(0n), right: is(1n), loc };
  return is(tags.null ? 0n : 1n);
}

interface Slot {
  key: string;
  object: Expr;
  sort: Sort;
  refinement?: string;
  objectParameter?: string;
  /** A calculated tuple key selects just one of several possible fields. */
  test?: Expr;
  resize?: (next: Expr, old: Expr) => Expr;
}

/** Check the declared range before updating the heap. A conditional store only
 * owes this proof on the selected arm. The value is already evaluated. */
export function writeSaved(slot: Slot, name: string, loc: Expr['loc']): Stmt[] {
  const { object, key, sort, refinement, test, objectParameter, resize } = slot;
  const domain = refinement && numericRefinement(refinement, name, loc, false, sort);
  const expr: Expr | undefined =
    domain && test
      ? { kind: 'binary', op: '||', left: { kind: 'unary', op: '!', operand: test, loc }, right: domain, loc }
      : domain || undefined;
  const old: Expr = { kind: 'field', object, field: key, loc };
  const next: Expr = { kind: 'var', name, loc };
  const value: Expr = test
    ? { kind: 'conditional', test, yes: next, else: old, loc }
    : resize
      ? resize(next, old)
      : next;
  const result: Stmt[] = [];
  if (expr) result.push({ kind: 'assert', expr, refinement: refinement!, loc });
  result.push({ kind: 'write', object, field: key, value, loc, ...(objectParameter && { objectParameter }) });
  return result;
}

export function arrayLength(object: Expr, entry = false, field = 'length'): Expr {
  return { kind: 'field', object, field, entry, loc: object.loc };
}

/** Read the last cell, if requested, before shrinking. Empty arrays keep length zero. */
export function popArray(array: Expr, length: Expr, last?: (present: Expr, index: Expr) => Stmt): Stmt[] {
  const { loc } = array;
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const present: Expr = { kind: 'binary', op: '>', left: length, right: zero, loc };
  const index: Expr = { kind: 'binary', op: '-', left: length, right: { kind: 'literal', value: 1, loc }, loc };
  const value: Expr = { kind: 'conditional', test: present, yes: index, else: zero, loc };
  return [...(last ? [last(present, index)] : []), { kind: 'write', object: array, field: 'length', value, loc }];
}

/** The caller saves the array and arguments in source order. Only then does push read
 * the length. Grow first so every write is in bounds, including the last one. A
 * record or tuple can occupy a position without a readable scalar value. */
export function pushArray(
  array: Expr,
  length: Expr,
  name: string,
  cells: string | undefined,
  values: readonly (Expr | undefined)[],
  refinement: string,
): Stmt[] {
  const { loc } = array;
  const end: Expr = { kind: 'var', name, loc };
  const after = (i: number): Expr => ({
    kind: 'binary',
    op: '+',
    left: end,
    right: { kind: 'literal', value: i, loc },
    loc,
  });
  const next = after(values.length);
  return [
    { kind: 'const', name, expr: length, loc },
    {
      kind: 'assert',
      expr: { kind: 'binary', op: '<=', left: next, right: { kind: 'literal', value: 0xffffffff, loc }, loc },
      refinement,
      loc,
    },
    { kind: 'write', object: array, field: 'length', value: next, loc },
    ...values.flatMap((value, i): Stmt[] =>
      cells && value ? [{ kind: 'write', object: array, field: cells, index: i ? after(i) : end, value, loc }] : [],
    ),
  ];
}

/** The target of one assignment. `before` includes evaluation of the owner and
 * index. `writes` can bind the result for the next outer target or a return. */
export interface FieldAssignment {
  before: Stmt[];
  writes: Stmt[];
}

/** a.x = b.y = rhs saves both owners left to right before evaluating rhs.
 * A call in rhs can replace either path. Then write from right to left. */
export function assignFields(targets: readonly FieldAssignment[], rhs: Stmt[] = []): Stmt[] {
  return [
    ...targets.flatMap((target) => target.before),
    ...rhs,
    ...targets.toReversed().flatMap((target) => target.writes),
  ];
}
