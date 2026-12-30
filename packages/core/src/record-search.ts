import ts from 'typescript';
import type { Expr } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { elementPath, firstField, isElement, optionalPath, recordPath, withIndex } from './lower-records.js';
import type { Lowering, Mode } from './lowering.js';
import { samePaths } from './record-results.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { visits } from './value-search.js';

/**
 * `xs.includes(e)`, `xs.indexOf(e)` and `xs.lastIndexOf(e)` on an array of records, where `e` names an element, as
 * `xs[i]` or the result of `find` does. They are `some`, `findIndex` and `findLastIndex` with `(x) => x === e`, which
 * compare objects by identity. An `e` that is undefined equals no element. Undefined for any other call.
 */
export function elementSearch(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !lowering.isName(callee.expression)) return;
  const method = callee.name.text;
  if (method !== 'includes' && method !== 'indexOf' && method !== 'lastIndexOf') return;
  const records = recordPath(lowering, callee.expression, scope, mode);
  if (!records?.array) return;
  if (node.questionDotToken || callee.questionDotToken) fail(node, 'Optional chaining is unsupported');
  const [argument] = node.arguments;
  if (node.typeArguments || node.arguments.length !== 1 || ts.isSpreadElement(argument!))
    return fail(node, `Expected ${method}(value) on an array with one argument. A start position is unsupported`);
  const wanted = optionalPath(lowering, argument!, scope, mode);
  if (!wanted?.index || !isElement(wanted) || wanted.optional)
    return fail(
      argument!,
      `Expected an object of an array here, such as xs[i] or the result of find. ${method} compares objects by identity, so a new object is never found. Use some or findIndex to compare fields`,
    );
  const loc = location(node);
  const position = lowering.freshCallbackBinding();
  const here = elementPath(records, { kind: 'var', name: position, loc });
  // JavaScript evaluates the argument once, before it visits the array.
  return withIndex(lowering, wanted, (at) => {
    const expr: Expr = {
      kind: 'iterate',
      loc,
      method: visits(method),
      name: firstField(records).name,
      element: lowering.freshCallbackBinding(),
      position,
      body: samePaths(lowering, here, { ...wanted, index: at }, argument!).expr,
    };
    return { sort: method === 'includes' ? 'boolean' : 'number', expr };
  });
}
