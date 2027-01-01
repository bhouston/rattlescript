import ts from 'typescript';
import { elementSort, isGeneric, nullable, sortParts, type ArraySort, type Expr } from '@verifyscript/ir';
import { convert, once, type Lowering, type Mode } from './lowering.js';
import type { Scope } from './loop-inference.js';
import { binary, numeric, type Typed } from './scalar.js';
import { typeofSwitch } from './lower-unknown.js';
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
  const [argument, from] = node.arguments;
  const withStart = method === 'indexOf' && !keys && node.arguments.length === 2;
  if (node.typeArguments || (!withStart && node.arguments.length !== 1) || node.arguments.some(ts.isSpreadElement))
    return fail(
      node,
      method === 'indexOf' && !keys
        ? 'Expected indexOf(value) or indexOf(value, start)'
        : method === 'position'
          ? 'Expected get(key) with one argument'
          : `Expected ${method}(value) on an array with one argument. A start position is unsupported`,
    );
  return once(lowering, lowering.expression(argument!, scope, mode), (wanted) => {
    // Nested indexOf must not introduce a first-match assumption about a
    // free callback variable. Keep the search dependent on the string sought.
    if (mode.inCallback && method === 'indexOf' && !keys && !from && sort === 'string[]' && wanted.sort === 'string') {
      return {
        sort: 'number',
        expr: { kind: 'apply', name: '#nestedIndex', sort: 'number', fresh: true, args: [wanted.expr], loc },
      };
    }
    const element = lowering.freshCallbackBinding();
    const found: Typed = { sort: elementSort(sort), expr: { kind: 'var', loc, name: element } };
    const body =
      method === 'includes' || method === 'position'
        ? sameValueZero(lowering, node, [node, found], [argument!, wanted])
        : binary(node, loc, '===', node, found, argument!, wanted, float64, mixed, fail).expr;
    if (from) {
      const start = lowering.expected(from, scope, mode, 'number');
      return once(lowering, { sort: 'number', expr: start }, ({ expr }) => {
        const position = lowering.freshCallbackBinding();
        const index: Expr = { kind: 'var', name: position, loc };
        // Compare relative positions so even a very negative start cannot overflow.
        const relative: Expr = { kind: 'binary', op: '-', left: index, right: { kind: 'length', name, loc }, loc };
        const offset: Expr = {
          kind: 'conditional',
          test: { kind: 'binary', op: '<', left: expr, right: { kind: 'literal', value: 0, loc }, loc },
          yes: relative,
          else: index,
          loc,
        };
        const eligible: Expr = { kind: 'binary', op: '>=', left: offset, right: expr, loc };
        return {
          sort: 'number',
          expr: {
            kind: 'iterate',
            loc,
            method: 'findIndex',
            name,
            element,
            position,
            body: { kind: 'binary', op: '&&', left: eligible, right: body, loc },
          },
        };
      });
    }
    const known = wanted.sort === found.sort || (found.sort === 'float64' && wanted.sort === 'number');
    const key = keys && known && { key: convert(wanted, found.sort, argument!) };
    return {
      sort: method === 'includes' ? 'boolean' : 'number',
      expr: { kind: 'iterate', loc, method: visits(method), name, element, body, ...key },
    };
  });
}

/** `['a', 'b'].includes(e)` and `['a', 'b'].indexOf(e)`, which compare each element of a new array. */
export function searchLiteral(
  lowering: Lowering,
  node: ts.CallExpression,
  elements: readonly ts.Expression[],
  method: 'includes' | 'indexOf',
  scope: Scope,
  mode: Mode,
): Typed {
  const { float64, mixed } = lowering;
  const loc = location(node);
  const [argument] = node.arguments;
  if (node.typeArguments || node.arguments.length !== 1 || ts.isSpreadElement(argument!))
    return fail(node, `Expected ${method}(value) on an array with one argument. A start position is unsupported`);
  if (elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e)))
    return fail(node, `Expected ${method} on an array literal without spreads or holes`);
  const index = (value: number): Expr => ({ kind: 'literal', value, loc });
  // JavaScript evaluates all elements and the argument before it compares them.
  const evaluated = (rest: readonly ts.Expression[], found: Typed[]): Typed => {
    const [next, ...others] = rest;
    if (next)
      return once(lowering, lowering.expression(next, scope, mode), (value) => evaluated(others, [...found, value]));
    const type = typeofSwitch(lowering, argument!, scope, mode);
    return once(
      lowering,
      type ? { sort: 'unknown', expr: type.expr } : lowering.expression(argument!, scope, mode),
      (wanted) => {
        const same = found.map((value, i) =>
          type
            ? type.is(wanted.expr, elements[i]!)
            : method === 'includes'
              ? sameValueZero(lowering, node, [elements[i]!, value], [argument!, wanted])
              : binary(node, loc, '===', elements[i]!, value, argument!, wanted, float64, mixed, fail).expr,
        );
        if (method === 'indexOf') {
          const first = same.reduceRight<Expr>(
            (rest, test, i) => ({ kind: 'conditional', test, yes: index(i), else: rest, loc }),
            index(-1),
          );
          return { sort: 'number', expr: first };
        }
        const none: Expr = { kind: 'literal', value: false, loc };
        const any = same.length
          ? same.reduce((left, right): Expr => ({ kind: 'binary', op: '||', left, right, loc }))
          : none;
        return { sort: 'boolean', expr: any };
      },
    );
  };
  return evaluated(elements, []);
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
