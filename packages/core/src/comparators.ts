import ts from 'typescript';
import type { Expr } from '@verifyscript/ir';
import { callbackArgument, strip } from './inner-functions.js';
import type { Scope } from './loop-inference.js';
import { parameterName, type Lowering } from './lowering.js';
import { fail, location } from './unsupported.js';

// The comparators of sort and toSorted that the solver knows: `a - b`, `b - a` and three-way comparisons.

/** The numbers of `xs.sort((a, b) => a - b)`, in the order of the new array. */
export function sortedNumbers(
  lowering: Lowering,
  call: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  name: string,
  scope: Scope,
): Expr {
  const method = call.expression.name.text;
  if (!/^(?:number|float64|float32)\[\]$/.test(String(scope.get(name))))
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
  return { kind: 'sorted', name, descending, values: true, loc: location(call) };
}

/** What a comparator reads of both arguments, and whether it puts larger values first. */
export function comparison(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  message: string,
  bind: (param: ts.ParameterDeclaration, i: number) => void,
  read: (side: ts.Expression) => { second: boolean; field: string } | undefined,
): { field: string; descending: boolean } {
  const refuse = () => fail(call, message);
  const arrow = callbackArgument(lowering, call.arguments[0], scope);
  if (call.arguments.length !== 1 || call.typeArguments) return refuse();
  if (!arrow || !ts.isArrowFunction(arrow) || arrow.parameters.length !== 2 || arrow.modifiers?.length) return refuse();
  const body = ts.isBlock(arrow.body) ? arrow.body.statements[0] : arrow.body;
  if (!body || (ts.isBlock(arrow.body) && arrow.body.statements.length !== 1)) return refuse();
  const value = ts.isReturnStatement(body) ? body.expression : body;
  if (!value || !ts.isExpression(value)) return refuse();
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
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken) return order(node);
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
  const [less, equal, greater] = signs(value);
  if (field === undefined || equal !== 0 || !less || greater !== -less) return refuse();
  return { field, descending: less > 0 };
}
