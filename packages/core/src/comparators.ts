import ts from 'typescript';
import type { Expr } from '@verifyscript/ir';
import { platformGlobal } from './library.js';
import { callbackArgument, strip } from './inner-functions.js';
import type { Scope } from './loop-inference.js';
import { parameterName, type Lowering } from './lowering.js';
import { fail, location } from './unsupported.js';

// The comparators of sort and toSorted that the solver knows: `a - b`, `b - a` and three-way comparisons.

// Numeric const bindings can normalize exceptional values before comparison.
// Check every expression, but make no ordering assumption for this form.
function numericBlock(lowering: Lowering, arrow: ts.ArrowFunction): boolean {
  if (!ts.isBlock(arrow.body) || arrow.parameters.length !== 2 || arrow.modifiers?.length) return false;
  const { checker } = lowering;
  const names = new Set<ts.Symbol>();
  const add = (name: ts.BindingName) => {
    const symbol = ts.isIdentifier(name) && checker.getSymbolAtLocation(name);
    if (!symbol) return false;
    names.add(symbol);
    return true;
  };
  if (!arrow.parameters.every((p) => !p.initializer && !p.dotDotDotToken && add(p.name))) return false;
  function safe(expr: ts.Expression): boolean {
    const value = strip(expr);
    if (ts.isNumericLiteral(value)) return true;
    if (ts.isIdentifier(value))
      return (
        names.has(checker.getSymbolAtLocation(value)!) || (value.text === 'Infinity' && platformGlobal(value, checker))
      );
    if (ts.isPrefixUnaryExpression(value)) return value.operator === ts.SyntaxKind.MinusToken && safe(value.operand);
    if (ts.isBinaryExpression(value))
      return value.operatorToken.kind === ts.SyntaxKind.MinusToken && safe(value.left) && safe(value.right);
    if (!ts.isConditionalExpression(value)) return false;
    const test = strip(value.condition);
    return (
      ts.isCallExpression(test) &&
      ts.isPropertyAccessExpression(test.expression) &&
      test.expression.name.text === 'isNaN' &&
      platformGlobal(test.expression.expression, checker) &&
      test.expression.expression.text === 'Number' &&
      test.arguments.length === 1 &&
      safe(test.arguments[0]!) &&
      safe(value.whenTrue) &&
      safe(value.whenFalse)
    );
  }
  const statements = [...arrow.body.statements];
  const last = statements.pop();
  return (
    !!last &&
    ts.isReturnStatement(last) &&
    !!last.expression &&
    statements.length > 0 &&
    statements.every(
      (s) =>
        ts.isVariableStatement(s) &&
        !!(s.declarationList.flags & ts.NodeFlags.Const) &&
        s.declarationList.declarations.every((d) => !!d.initializer && safe(d.initializer) && add(d.name)),
    ) &&
    safe(last.expression)
  );
}

/** The numbers of `xs.sort((a, b) => a - b)`, in the order of the new array. */
export function sortedNumbers(
  lowering: Lowering,
  call: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  name: string,
  scope: Scope,
): Expr {
  const method = call.expression.name.text;
  const type = scope.get(name);
  const arg = call.arguments[0];
  const nonNumeric = type === 'string[]' || type === 'bigint[]';
  if (
    arg &&
    call.arguments.length === 1 &&
    !call.typeArguments &&
    (nonNumeric || type === 'float64[]' || type === 'number[]' || type === 'float32[]')
  ) {
    const param = ts.isIdentifier(arg) && lowering.checker.getSymbolAtLocation(arg)?.valueDeclaration;
    const pure =
      param &&
      ts.isParameter(param) &&
      param.parent === lowering.declaration &&
      lowering.fn.functions?.[param.name.getText()];
    if (
      (pure &&
        !pure.nullable &&
        !pure.void &&
        !pure.second &&
        pure.params.length === 2 &&
        pure.params.every((t) => t + '[]' === type) &&
        ['number', 'float64', 'float32'].includes(pure.sort)) ||
      (!nonNumeric && ts.isArrowFunction(arg) && numericBlock(lowering, arg))
    )
      return { kind: 'sorted', name, descending: false, values: true, unordered: true, loc: location(call) };
  }
  if (!(nonNumeric && arg) && !/^(?:number|float64|float32)\[\]$/.test(String(scope.get(name))))
    fail(call, `${method} is supported only for an array of numbers without null and undefined`);
  const params: (ts.Symbol | undefined)[] = [];
  const { descending } = comparison(
    lowering,
    call,
    scope,
    `Expected ${method}((a, b) => a - b) or ${method}((a, b) => b - a)`,
    (param) => params.push(lowering.checker.getSymbolAtLocation(parameterName(param))),
    (side) => {
      const i = ts.isIdentifier(side) ? params.indexOf(lowering.checker.getSymbolAtLocation(side)) : -1;
      return i < 0 ? undefined : { second: i === 1, field: '' };
    },
  );
  return {
    kind: 'sorted',
    name,
    descending,
    values: true,
    ...(nonNumeric && { unordered: true as const }),
    loc: location(call),
  };
}

/** What a comparator reads of both arguments, and whether it puts larger values first. */
export function comparison(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  message: string,
  bind: (param: ts.ParameterDeclaration, i: number) => void,
  read: (side: ts.Expression) => { second: boolean; field: string } | undefined,
  text?: (side: ts.Expression) => boolean,
): { field: string; descending: boolean; unordered?: true } {
  const refuse = () => fail(call, message);
  const arrow = callbackArgument(lowering, call.arguments[0], scope);
  if (call.arguments.length !== 1 || call.typeArguments) return refuse();
  if (!arrow || !ts.isArrowFunction(arrow) || arrow.parameters.length !== 2 || arrow.modifiers?.length) return refuse();
  const body = ts.isBlock(arrow.body) ? arrow.body.statements[0] : arrow.body;
  if (!body || (ts.isBlock(arrow.body) && arrow.body.statements.length !== 1)) return refuse();
  const value = ts.isReturnStatement(body) ? body.expression : body;
  if (!value || !ts.isExpression(value)) return refuse();
  if (arrow.parameters.some((p) => p.initializer || p.dotDotDotToken)) return refuse();
  arrow.parameters.forEach(bind);
  // Compute the sign for a smaller, equal and larger first key. The sorted array model
  // separately requires that no key is NaN. Every test must read the same pair of fields.
  let field: string | undefined;
  function order(node: ts.BinaryExpression) {
    const [left, right] = [node.left, node.right].map((side) => read(strip(side)));
    if (!left || !right || left.second === right.second || left.field !== right.field) return refuse();
    field ??= left.field;
    if (left.field !== field) return refuse();
    return left.second ? [1, 0, -1] : [-1, 0, 1];
  }
  function signs(expression: ts.Expression): number[] {
    const node = strip(expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken) {
      if (lowering.checker.getTypeAtLocation(node.left).flags & (ts.TypeFlags.BigIntLike | ts.TypeFlags.StringLike))
        return refuse();
      return order(node);
    }
    if (ts.isConditionalExpression(node)) {
      const test = strip(node.condition);
      if (!ts.isBinaryExpression(test)) return refuse();
      const yes = signs(node.whenTrue);
      const no = signs(node.whenFalse);
      return order(test).map((sign, i) => {
        const op = test.operatorToken.kind;
        const matches =
          op === ts.SyntaxKind.LessThanToken
            ? sign < 0
            : op === ts.SyntaxKind.GreaterThanToken
              ? sign > 0
              : op === ts.SyntaxKind.EqualsEqualsEqualsToken
                ? sign === 0
                : refuse();
        return matches ? yes[i]! : no[i]!;
      });
    }
    const negative = ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken;
    const literal = negative ? strip(node.operand) : node;
    if (!ts.isNumericLiteral(literal)) return refuse();
    const sign = Math.sign(Number(literal.text)) * (negative ? -1 : 1);
    return [sign, sign, sign];
  }
  let primary = strip(value);
  let unordered: true | undefined;
  if (text && ts.isBinaryExpression(primary) && primary.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    const tie = strip(primary.right);
    if (
      !ts.isCallExpression(tie) ||
      !ts.isPropertyAccessExpression(tie.expression) ||
      tie.expression.name.text !== 'localeCompare' ||
      tie.arguments.length !== 1 ||
      !text(strip(tie.expression.expression)) ||
      !text(strip(tie.arguments[0]!))
    )
      return refuse();
    primary = primary.left;
    unordered = true;
  }
  const [less, equal, greater] = signs(primary);
  if (field === undefined || equal !== 0 || !less || greater !== -less) return refuse();
  return { field, descending: less > 0, unordered };
}
