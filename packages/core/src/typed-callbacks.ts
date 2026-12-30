import type ts from 'typescript';
import { isNullable, nullable, sortParts, type Sort } from '@verifyscript/ir';
import { declared, refuseRestricted, scalarAnnotation } from './declared-sorts.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { convert, type Lowering } from './lowering.js';
import { numeric, type Typed } from './scalar.js';
import { commentReturnType, commentType } from './syntax.js';
import { fail, location } from './unsupported.js';

/**
 * Give a value the numeric type of a callback parameter or result, as `const name: type = value` does. TypeScript takes
 * any number for it, so `check` makes the proof show that the value fits. Without such a type there is no `check`.
 */
function typedAs(
  lowering: Lowering,
  type: ts.TypeNode | undefined,
  name: string,
  value: Typed,
): { sort: Sort; check?: (body: Typed) => Typed } {
  const { checker, policy } = lowering;
  const { sort } = value;
  if (!type) return { sort };
  const scalar = scalarAnnotation(type);
  const numericName = numericAnnotationName(scalar, checker);
  if (!numericName) refuseRestricted(scalar, checker, policy);
  // `number` and `float64` say nothing more about a number.
  if (!numericName || numericName === 'float64') return { sort };
  const parts = sortParts(sort);
  if (!parts.base || !numeric(parts.base)) fail(type, `This value cannot have the type ${numericName}`);
  const base = declared('number', scalar, checker, policy);
  const wanted = isNullable(sort) ? nullable(base, parts) : base;
  const converted = convert(value, wanted, type);
  const obligation = lowering.obligation(type, name, type, wanted);
  if (wanted === sort && !obligation) return { sort };
  // Its callers would take the converted value for a fact.
  if (lowering.fn.trusted)
    fail(
      type,
      `Nothing proves in a trusted contract that this value is ${numericName}. Write number and state the range`,
    );
  const check = ({ sort: result, expr: body }: Typed): Typed => ({
    sort: result,
    expr: {
      kind: 'binding',
      loc: location(type),
      name,
      value: converted,
      body,
      ...(obligation && { check: obligation }),
    },
  });
  return { sort: wanted, check };
}

/** The type of a parameter, also from a JSDoc comment. */
export const typeOf = (param: ts.ParameterDeclaration) => param.type ?? commentType(param);

/** {@link typedAs} for a parameter whose value has the given name and sort. */
export const typedParameter = (lowering: Lowering, param: ts.ParameterDeclaration, name: string, sort: Sort) =>
  typedAs(lowering, typeOf(param), name, { sort, expr: { kind: 'var', name, loc: location(param) } });

/** {@link typedAs} for the result of a callback. */
export function typedResult(lowering: Lowering, arrow: ts.SignatureDeclaration, value: Typed): Typed {
  const name = '#returned';
  const { sort, check } = typedAs(lowering, arrow.type ?? commentReturnType(arrow), name, value);
  return check ? check({ sort, expr: { kind: 'var', name, loc: value.expr.loc } }) : value;
}
