import ts from 'typescript';
import type { Expr, Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { convert, executable, nothing, type Lowering } from './lowering.js';
import { platformGlobal } from './library.js';
import { webType } from './patches.js';
import { fail, location } from './unsupported.js';

/** The host can throw. Successful operations on fresh objects affect no input. */
function operation(name: string, node: ts.Node, args: Expr[]): Stmt {
  const loc = location(node);
  return {
    kind: 'external',
    loc,
    receiver: '',
    args,
    spec: {
      name,
      params: args.map((_, i) => ({ name: 'arg' + i, sort: 'string' })),
      fields: new Set(),
      sort: 'void',
      float64: false,
      requires: [],
      ensures: [],
      throws: true,
      declaration: { name, ...loc, declaration: name + ' may throw and preserves the inputs on normal return.' },
    },
  };
}

function privateElement(lowering: Lowering, node: ts.Expression) {
  return ts.isIdentifier(node) && lowering.elementsMade.has(lowering.checker.getSymbolAtLocation(node)!);
}

/** A newly created, detached, ordinary HTML element. Exclude custom elements and options,
 * either of which could cause user code to run during construction. */
export function elementStatement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined {
  const { checker } = lowering;
  if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const) {
    const [local, ...more] = node.declarationList.declarations;
    const init = local?.initializer;
    if (
      more.length ||
      !local ||
      !ts.isIdentifier(local.name) ||
      !init ||
      !ts.isCallExpression(init) ||
      init.questionDotToken ||
      !ts.isPropertyAccessExpression(init.expression) ||
      init.expression.questionDotToken ||
      !platformGlobal(init.expression.expression, checker) ||
      init.expression.expression.text !== 'document' ||
      init.expression.name.text !== 'createElement' ||
      !checker.getSymbolAtLocation(init.expression.name)?.declarations?.every(webType)
    )
      return;
    const [tag, ...options] = init.arguments;
    if (!tag || !ts.isStringLiteralLike(tag) || !/^[a-z][a-z0-9]*$/.test(tag.text) || options.length)
      fail(init, 'Use a plain HTML tag name without options');
    lowering.introduce(local.name, scope);
    lowering.elementsMade.add(checker.getSymbolAtLocation(local.name)!);
    return [operation('Document.createElement', init, [lowering.expected(tag, scope, executable, 'string')])];
  }
  const write = ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) && node.expression;
  if (
    !write ||
    write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(write.left) ||
    !privateElement(lowering, write.left.expression)
  )
    return;
  const field = write.left.name.text;
  if (!['textContent', 'id', 'className', 'title'].includes(field))
    fail(write.left, 'Unsupported field of a new HTML element');
  return [operation('HTMLElement.' + field, write, [lowering.expected(write.right, scope, executable, 'string')])];
}

export function browserReturn(lowering: Lowering, value: ts.Expression, scope: Scope): Stmt[] {
  const loc = location(value);
  const made: Expr = { kind: 'literal', value: true, loc };
  if (lowering.browserResult === 'HTMLElement') {
    const result =
      value.kind === ts.SyntaxKind.NullKeyword
        ? nothing(null, loc)
        : privateElement(lowering, value)
          ? { sort: 'boolean' as const, expr: made }
          : fail(value, 'Return null or a local constant initialized by document.createElement');
    return [{ kind: 'return', loc, expr: convert(result, lowering.fn.sort, value) }];
  }
  if (
    !ts.isNewExpression(value) ||
    !platformGlobal(value.expression, lowering.checker) ||
    value.expression.text !== 'Response'
  )
    return fail(value, 'Return new Response with a string or null body and a literal status');
  const [body, options, ...rest] = value.arguments ?? [];
  let status = 200;
  if (options) {
    const [prop, ...other] = ts.isObjectLiteralExpression(options) ? options.properties : [];
    if (
      rest.length ||
      other.length ||
      !prop ||
      !ts.isPropertyAssignment(prop) ||
      !ts.isIdentifier(prop.name) ||
      prop.name.text !== 'status' ||
      !ts.isNumericLiteral(prop.initializer)
    )
      return fail(options, 'Use a Response initializer with only a literal status');
    status = Number(prop.initializer.text);
  }
  if (!Number.isInteger(status) || status < 200 || status > 599)
    fail(value, 'Response status must be an integer from 200 through 599');
  const text =
    body && body.kind !== ts.SyntaxKind.NullKeyword ? [lowering.expected(body, scope, executable, 'string')] : [];
  if (text.length && [204, 205, 304].includes(status)) fail(value, 'This Response status needs a null body');
  const field: Expr = { kind: 'literal', value: status, loc, floating: lowering.policy.defaultSort === 'float64' };
  return [operation('Response', value, text), { kind: 'return', loc, expr: made, fields: [field] }];
}
