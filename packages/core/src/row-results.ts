import ts from 'typescript';
import { recordPath, firstField, rowSort } from './lower-records.js';
import { arrayValue } from './lower-arrays.js';
import { contract, executable, type Lowering } from './lowering.js';
import type { Scope } from './loop-inference.js';
import { elementSort, type ArraySort, type Expr, type Stmt } from '@verifyscript/ir';
import { fail, location } from './unsupported.js';

// A nested result is represented by its vector of row lengths. Never
// expose those lengths as the elements of the returned JavaScript array.
export function rowReads(
  lowering: Lowering,
  body: ts.Expression,
  param: ts.ParameterDeclaration,
  result: string,
  scope: Scope,
  rows: ArraySort,
) {
  const { checker } = lowering;
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol || !ts.isIdentifier(param.name)) fail(param, 'Name the nested array result');
  scope.set(result, 'number[]');
  const visit = (n: ts.Node): void => {
    if (!ts.isIdentifier(n) || checker.getSymbolAtLocation(n) !== symbol) {
      ts.forEachChild(n, visit);
      return;
    }
    const row = n.parent;
    if (ts.isPropertyAccessExpression(row) && row.expression === n && row.name.text === 'length') return;
    if (!ts.isElementAccessExpression(row) || row.expression !== n)
      fail(n, 'Read the outer length, a row length or an indexed element');
    const loc = location(row);
    if (!ts.isNumericLiteral(row.argumentExpression) && !ts.isIdentifier(row.argumentExpression))
      fail(row, 'Use a named or literal row index');
    const index = lowering.expected(row.argumentExpression, scope, contract, 'number');
    const length: Expr = { kind: 'index', name: result, index, loc };
    const read = row.parent;
    if (ts.isPropertyAccessExpression(read) && read.expression === row && read.name.text === 'length') {
      lowering.updates.set(read, { sort: 'number', expr: length });
      return;
    }
    if (!ts.isElementAccessExpression(read) || read.expression !== row) fail(row, 'Read a row length or index the row');
    if (!ts.isNumericLiteral(read.argumentExpression) && !ts.isIdentifier(read.argumentExpression))
      fail(read, 'Use a named or literal column index');
    const key = lowering.expected(read.argumentExpression, scope, contract, 'number');
    const sort = elementSort(rows);
    const valid: Expr = {
      kind: 'binary',
      op: '&&',
      loc,
      left: { kind: 'binary', op: '>=', left: key, right: { kind: 'literal', value: 0, loc }, loc },
      right: { kind: 'binary', op: '<', left: key, right: length, loc },
    };
    lowering.updates.set(read, {
      sort,
      expr: {
        kind: 'binding',
        name: lowering.freshCallbackBinding(),
        value: length,
        loc,
        check: { expr: valid, message: 'Inner array index out of bounds' },
        body: { kind: 'apply', fresh: true, name: '#row', args: [index, key], sort, loc },
      },
    });
  };
  visit(body);
}

const refuseRows = (n: ts.Node): never =>
  fail(n, 'Return an array of rows or build it by pushing slices with a positive stride');

/** The return of an array literal of rows, such as `[]` or `[[x], xs.slice(1)]`. */
export function returnedRows(lowering: Lowering, value: ts.Expression, scope: Scope, rows: ArraySort): Stmt[] {
  // Copying every row preserves the vector of lengths. The new arrays
  // never expose the input rows themselves to a caller.
  if (
    ts.isCallExpression(value) &&
    !value.questionDotToken &&
    value.arguments.length === 1 &&
    ts.isPropertyAccessExpression(value.expression) &&
    !value.expression.questionDotToken &&
    value.expression.name.text === 'map' &&
    ts.isIdentifier(value.expression.expression)
  ) {
    const [callback] = value.arguments;
    const source = recordPath(lowering, value.expression.expression, scope, executable);
    if (
      source?.array &&
      !source.nil &&
      rowSort(source.sort) === elementSort(rows) &&
      callback &&
      ts.isArrowFunction(callback) &&
      !callback.modifiers?.length &&
      callback.parameters.length === 1 &&
      ts.isArrayLiteralExpression(callback.body) &&
      callback.body.elements.length === 1
    ) {
      const param = callback.parameters[0]!;
      const item = callback.body.elements[0]!;
      if (
        !param.initializer &&
        !param.dotDotDotToken &&
        ts.isIdentifier(param.name) &&
        ts.isSpreadElement(item) &&
        ts.isIdentifier(item.expression) &&
        lowering.checker.getSymbolAtLocation(item.expression)?.valueDeclaration === param
      ) {
        const at = location(value);
        return [{ kind: 'return', expr: { kind: 'slice', name: firstField(source).name, loc: at }, loc: at }];
      }
    }
  }
  if (!ts.isArrayLiteralExpression(value)) return refuseRows(value);
  const loc = location(value);
  const values = value.elements.map((row) => {
    const made = arrayValue(lowering, row, scope, executable, rows, true);
    if (!made || made.sort !== rows) return refuseRows(row);
    return { kind: 'count' as const, array: made.expr, loc: location(row) };
  });
  return [{ kind: 'return', expr: { kind: 'elements', sort: 'number[]', values, loc }, loc }];
}

/** Any statements can stand before the return of a literal, or before the declaration and the loop that build the rows. */
export function rowBody(lowering: Lowering, scope: Scope, body: readonly ts.Statement[], rows: ArraySort): Stmt[] {
  const last = body.at(-1)!;
  const literal =
    !ts.isReturnStatement(last) ||
    !last.expression ||
    ts.isArrayLiteralExpression(last.expression) ||
    ts.isCallExpression(last.expression);
  if (literal) return body.flatMap((s) => lowering.statement(s, scope));
  return [
    ...body.slice(0, -3).flatMap((s) => lowering.statement(s, scope)),
    ...sliceLoop(lowering, scope, body.slice(-3), rows),
  ];
}

function sliceLoop(lowering: Lowering, scope: Scope, body: readonly ts.Statement[], rows: ArraySort): Stmt[] {
  const [start, loop, end] = body;
  const bad = refuseRows;
  const loc = location(start!);
  if (
    !start ||
    !loop ||
    !end ||
    !ts.isVariableStatement(start) ||
    !ts.isForStatement(loop) ||
    !ts.isReturnStatement(end)
  )
    return bad(start!);
  const simple = (list: ts.VariableDeclarationList, flag: ts.NodeFlags) => {
    const d = list.declarations[0];
    if (!d || list.declarations.length !== 1 || !(list.flags & flag) || !ts.isIdentifier(d.name) || !d.initializer)
      return bad(list);
    return { id: d.name, value: d.initializer };
  };
  const { checker } = lowering;
  const same = (node: ts.Node | undefined, id: ts.Identifier) =>
    !!node && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === checker.getSymbolAtLocation(id);
  const out = simple(start.declarationList, ts.NodeFlags.Const);
  const { initializer, condition, incrementor, statement } = loop;
  if (
    !ts.isArrayLiteralExpression(out.value) ||
    out.value.elements.length ||
    !same(end.expression, out.id) ||
    !initializer ||
    !ts.isVariableDeclarationList(initializer)
  )
    return bad(start);
  const i = simple(initializer, ts.NodeFlags.Let);
  if (initializer.declarations[0]!.type) return bad(initializer);
  if (
    !ts.isNumericLiteral(i.value) ||
    i.value.text !== '0' ||
    !condition ||
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !same(condition.left, i.id) ||
    !ts.isPropertyAccessExpression(condition.right) ||
    condition.right.name.text !== 'length' ||
    !ts.isIdentifier(condition.right.expression) ||
    !incrementor ||
    !ts.isBinaryExpression(incrementor) ||
    incrementor.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken ||
    !same(incrementor.left, i.id) ||
    !ts.isIdentifier(incrementor.right)
  )
    return bad(loop);
  const input = condition.right.expression,
    step = incrementor.right;
  const name = lowering.irName(input);
  // The loop changes neither the stride nor the input. Its own names are not in scope here.
  if (same(step, i.id) || same(step, out.id) || same(input, i.id) || same(input, out.id) || scope.get(name) !== rows)
    return bad(loop);
  const push = ts.isBlock(statement) ? statement.statements.length === 1 && statement.statements[0] : statement;
  if (!push || !ts.isExpressionStatement(push) || !ts.isCallExpression(push.expression)) return bad(statement);
  const call = push.expression,
    slice = call.arguments[0];
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== 'push' ||
    !same(call.expression.expression, out.id) ||
    call.arguments.length !== 1 ||
    !slice ||
    !ts.isCallExpression(slice) ||
    !ts.isPropertyAccessExpression(slice.expression) ||
    slice.expression.name.text !== 'slice' ||
    !same(slice.expression.expression, input) ||
    slice.arguments.length !== 2 ||
    !same(slice.arguments[0], i.id)
  )
    return bad(call);
  const to = slice.arguments[1]!;
  if (
    !ts.isBinaryExpression(to) ||
    to.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    !same(to.left, i.id) ||
    !same(to.right, step)
  )
    return bad(to);
  const stride = lowering.expression(step, scope, executable);
  if (stride.sort !== 'number' && stride.sort !== 'float64') return bad(step);
  const least: Expr = { kind: 'literal', value: 1, floating: stride.sort === 'float64', loc };
  return [
    {
      kind: 'assert',
      loc: location(step),
      expr: { kind: 'binary', op: '>=', left: stride.expr, right: least, loc },
      refinement: 'slice stride of at least 1',
    },
    { kind: 'return', loc, expr: { kind: 'chunks', name, stride: stride.expr, loc } },
  ];
}
