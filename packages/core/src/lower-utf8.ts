import ts from 'typescript';
import type { Expr, ExternalCall } from '@verifyscript/ir';
import { platformGlobal } from './library.js';
import type { Scope } from './loop-inference.js';
import { fieldValue } from './lower-objects.js';
import { integer } from './lower-strings.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

/** UTF-8 encodes every UTF-16 unit in one to three bytes, including replacement characters for lone surrogates.
 * A surrogate pair takes four. Decoding without fatal errors consumes at least one byte per output code unit. */
export function utf8(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const length =
    ts.isPropertyAccessExpression(node) && !node.questionDotToken && ['length', 'byteLength'].includes(node.name.text);
  const call = length ? node.expression : node;
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.questionDotToken
  )
    return;
  const {
    expression: receiver,
    name: { text: key },
  } = call.expression;
  const { checker } = lowering;
  const [arg, encoding] = call.arguments;
  const decode = key === 'decode';
  let name: string;
  if (
    (length ? key === 'from' : key === 'byteLength') &&
    platformGlobal(receiver, checker) &&
    receiver.text === 'Buffer'
  ) {
    if (
      !arg ||
      call.arguments.length > 2 ||
      (encoding && (!ts.isStringLiteral(encoding) || !['utf8', 'utf-8'].includes(encoding.text)))
    )
      fail(call, 'Use a text and UTF-8 encoding for Buffer.' + key);
    name = 'Buffer.' + key;
  } else if (
    (length ? key === 'encode' : decode) &&
    ts.isNewExpression(receiver) &&
    platformGlobal(receiver.expression, checker) &&
    receiver.expression.text === (decode ? 'TextDecoder' : 'TextEncoder')
  ) {
    if (receiver.arguments?.length || call.arguments.length > 1)
      fail(call, 'Use the default UTF-8 codec without options');
    name = receiver.expression.text + '.' + key;
  } else return;
  if (lowering.proofContext(mode) || mode.quantified) fail(node, 'Use UTF-8 conversions in executable code');
  const loc = location(node);
  const literal = (value: number | string): Expr => ({ kind: 'literal', value, loc });
  const textLength = (expr: Expr): Expr => ({ kind: 'string', method: 'length', args: [expr], loc });
  const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  let input: Expr;
  if (decode) {
    if (!arg) return { sort: 'string', expr: literal('') };
    if (!ts.isIdentifier(arg)) fail(arg, 'Decode a Uint8Array parameter');
    const path = lowering.nameOf(arg);
    if (!lowering.objects.has(path) || lowering.objects.get(path) !== lowering.libs.get('Uint8Array'))
      fail(arg, 'Decode a Uint8Array parameter');
    input = fieldValue(lowering, loc, [path, 'length']).expr;
  } else input = textLength(arg ? lowering.expected(arg, scope, mode, 'string') : literal(''));
  const result: Expr = { kind: 'var', name: 'result', loc };
  const size: Expr = { kind: 'var', name: 'size', loc };
  const ensures = decode
    ? [binary('<=', textLength(result), size)]
    : [binary('>=', result, size), binary('<=', result, binary('*', size, literal(3)))];
  const expr: ExternalCall = {
    kind: 'external',
    loc,
    receiver: name,
    args: [input],
    spec: {
      name,
      sort: decode ? 'string' : 'number',
      float64: false,
      params: [{ name: 'size', sort: 'number' }],
      fields: new Set(),
      throws: true,
      requires: [],
      ensures,
      declaration: {
        name,
        ...loc,
        declaration: decode
          ? 'UTF-8 decoding produces at most one UTF-16 unit per byte'
          : 'UTF-8 encoding takes one to three bytes per UTF-16 unit',
      },
    },
  };
  return decode ? { sort: 'string', expr } : integer(lowering, expr);
}
