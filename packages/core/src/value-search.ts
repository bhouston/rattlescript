import ts from 'typescript';
import { elementSort, isGeneric, nullable, sortParts, type ArraySort, type Expr } from '@verifyscript/ir';
import { convert, once, type Lowering, type Mode } from './lowering.js';
import type { Scope } from './loop-inference.js';
import { binary, numeric, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

/** The method that finds the same element with a callback. */
export const visits = (method: string) =>
  method === 'includes' ? 'some' : method === 'lastIndexOf' ? 'findLastIndex' : 'findIndex';

// `xs.includes(e)` is `xs.some((x) => x === e)`, except that NaN equals itself. `xs.indexOf(e)` is
// `xs.findIndex((x) => x === e)`, and `lastIndexOf` is `findLastIndex`. Neither equality separates 0 from -0.
export function search(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  name: string,
  sort: ArraySort,
  /** `position` is `indexOf` that finds NaN too, as the keys of a Map do. */
  method: 'includes' | 'indexOf' | 'lastIndexOf' | 'position',
  /** Whether the array has the keys of a Map. */
  keys = false,
): Typed {
  const { float64, mixed } = lowering;
  const loc = location(node);
  const [argument] = node.arguments;
  if (node.typeArguments || node.arguments.length !== 1 || ts.isSpreadElement(argument!))
    return fail(
      node,
      method === 'position'
        ? 'Expected get(key) with one argument'
        : `Expected ${method}(value) on an array with one argument. A start position is unsupported`,
    );
  return once(lowering, lowering.expression(argument!, scope, mode), (wanted) => {
    const element = lowering.freshCallbackBinding();
    const found: Typed = { sort: elementSort(sort), expr: { kind: 'var', loc, name: element } };
    const body =
      method === 'includes' || method === 'position'
        ? sameValueZero(lowering, node, [node, found], [argument!, wanted])
        : binary(node, loc, '===', node, found, argument!, wanted, float64, mixed, fail).expr;
    const known = wanted.sort === found.sort || (found.sort === 'float64' && wanted.sort === 'number');
    const key = keys && known && { key: convert(wanted, found.sort, argument!) };
    return {
      sort: method === 'includes' ? 'boolean' : 'number',
      expr: { kind: 'iterate', loc, method: visits(method), name, element, body, ...key },
    };
  });
}

/** Whether two values are equal, where NaN equals itself, as in `includes` and the keys of a Map or Set. */
export function sameValueZero(
  { float64, mixed }: Lowering,
  node: ts.Node,
  [foundNode, found]: [ts.Expression, Typed],
  [wantedNode, wanted]: [ts.Expression, Typed],
): Expr {
  const loc = location(node);
  const { expr } = binary(node, loc, '===', foundNode, found, wantedNode, wanted, float64, mixed, fail);
  const { base } = sortParts(found.sort);
  // Only a value can be NaN, so null, undefined and any other literal need no other test than `===`.
  const literal = found.expr.kind === 'literal' && !Number.isNaN(found.expr.value);
  if (!sortParts(wanted.sort).base || literal) return expr;
  // Any value can be NaN.
  const other = [found, wanted].some(({ sort }) => sort === 'unknown') && 'unknown';
  const float = (value: Typed, at: ts.Node) => convert(value, other || nullable('float64', sortParts(value.sort)), at);
  const same: Expr | undefined =
    other || (base && numeric(base) && base !== 'number')
      ? { kind: 'binary', op: 'is', loc, left: float(found, foundNode), right: float(wanted, wantedNode) }
      : isGeneric(base)
        ? { kind: 'binary', op: 'is', loc, left: found.expr, right: wanted.expr }
        : undefined;
  return same ? { kind: 'binary', op: '||', loc, left: expr, right: same } : expr;
}
