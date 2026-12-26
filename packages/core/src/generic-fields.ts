import ts from 'typescript';
import { scalarSort, type Policy } from './declared-sorts.js';
import type { TypeArguments } from './generics.js';
import { excluded, isGeneric, isNullable, sortParts, type Sort } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import { parameterName, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

const wayOut = (parameter: string) =>
  `Declare it in the constraint as a required field of type number, int, bigint, boolean or string, as in ${parameter} extends { readonly id: number }`;

/**
 * The sort of a field that the constraint of a type parameter declares, or why a function cannot read it. The value
 * of a type parameter can be of any type that has the field, so only the declaration says something about it.
 */
function fieldSort(
  parameter: ts.Type,
  name: string,
  checker: ts.TypeChecker,
  policy: Policy,
  refuse: (why: string) => never,
): Sort {
  const property = checker.getPropertyOfType(checker.getApparentType(parameter), name);
  const declarations = property?.declarations ?? [];
  const declaration = declarations[0]!;
  // A union or two interfaces can declare it twice, with different types.
  if (!property || declarations.length !== 1) return refuse('its constraint does not declare it once');
  // A mapped type or a type argument can give it another type than the one that is written there.
  if (property.flags & ts.SymbolFlags.Transient || !ts.isPropertySignature(declaration) || !declaration.type)
    return refuse(
      'its constraint declares it as a method, an accessor or a member of a class, a mapped type or a type with type arguments',
    );
  if (property.flags & ts.SymbolFlags.Optional) return refuse('it can be missing');
  const annotation = numericAnnotationName(declaration.type, checker);
  // Nothing says that every value has the narrower type, as for the result of a function parameter.
  if (annotation && annotation !== 'int' && annotation !== 'float64')
    return refuse(`the type ${annotation} is unsupported there`);
  const type = checker.getTypeOfSymbol(property);
  // A call says what the type parameter of an argument is, and nothing of another one that only a field has.
  if (type.flags & ts.TypeFlags.TypeParameter && type !== parameter)
    return refuse(`its type ${checker.typeToString(type)} is another type parameter`);
  const members = type.isUnion() ? type.types : [type];
  if (members.some((t) => t.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive | ts.TypeFlags.ESSymbolLike)))
    return refuse(`its type ${checker.typeToString(type)} is not a scalar`);
  const sort = scalarSort(type, declaration, declaration.type, checker, policy);
  if (sort === 'unknown' || sort === 'object' || sort === 'float32' || isNullable(sort))
    return refuse(`a value of the type ${sort} is unsupported there`);
  return sort;
}

/**
 * `x.id` where `x` has the type of a type parameter whose constraint declares `id`. The field is a function of the
 * value that nothing else is known of, like a parameter with `@pure`: the same value has the same field, as for a
 * record parameter, whose fields are assumed to be own data properties that do not change during the call.
 */
export function genericField(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const { checker, policy } = lowering;
  const type = checker.getTypeAtLocation(node.expression);
  // `x.at.y` reads `x.at` first, which says why it cannot be read.
  if (!(type.flags & ts.TypeFlags.TypeParameter)) return void genericField(lowering, node.expression, scope, mode);
  if (!type.symbol.declarations?.some(ts.isTypeParameterDeclaration)) return;
  const sort = scalarSort(type, node.expression, undefined, checker, policy);
  // A constraint that is one scalar type stands for the parameter, and null has no fields.
  if (!isGeneric(sort) || !['null', 'undefined'].every((nil) => excluded(sort).includes(nil))) return;
  const parameter = parameterName(sort);
  const field = node.name.text;
  const refuse = (why: string) =>
    fail(
      node,
      `Cannot read ${field} of a value of the type parameter ${parameter}, because ${why}. ${wayOut(parameter)}`,
    );
  // A method can write to a field of its own object, which a value of the type parameter can be.
  if (lowering.methods) refuse('a class method can change the fields of objects. Read it in a top-level function');
  const result = fieldSort(type, field, checker, policy, refuse);
  lowering.fn.constrained = true;
  const receiver = lowering.expected(node.expression, scope, mode, sort);
  return {
    sort: result,
    expr: { kind: 'apply', loc: location(node), name: '.' + field, sort: result, args: [receiver] },
  };
}

/**
 * A call gives a type parameter of the called function the type parameter of the caller. The called function assumes
 * that a field of type `int` holds a safe integer, so the constraint of the caller has to say the same.
 */
export function checkFieldConstraints(
  node: ts.CallExpression,
  types: TypeArguments,
  callee: { declaration: ts.SignatureDeclaration; policy: Policy; name: string },
  caller: Pick<Lowering, 'declaration' | 'policy' | 'fn'>,
  checker: ts.TypeChecker,
) {
  const skip = () => {
    throw skip;
  };
  const sortOf = (parameter: ts.Type, name: string, policy: Policy) => {
    try {
      return fieldSort(parameter, name, checker, policy, skip);
    } catch (error) {
      if (error === skip) return undefined;
      throw error;
    }
  };
  const own = new Map(
    ts
      .getEffectiveTypeParameterDeclarations(caller.declaration)
      .map((p) => [p.name.text, checker.getTypeAtLocation(p)]),
  );
  for (const declared of ts.getEffectiveTypeParameterDeclarations(callee.declaration)) {
    const given = Object.entries(types).find(([key]) => parameterName(key) === declared.name.text)?.[1];
    const base = given && sortParts(given).base;
    if (!isGeneric(base)) continue;
    const parameter = checker.getTypeAtLocation(declared);
    const passed = own.get(parameterName(base));
    for (const property of checker.getApparentType(parameter).getProperties()) {
      const read = sortOf(parameter, property.name, callee.policy);
      if (read) caller.fn.constrained = true;
      // Only an integer is more than what TypeScript checks for the argument.
      if (read !== 'number') continue;
      if (!passed || sortOf(passed, property.name, caller.policy) !== 'number')
        fail(
          node,
          `The type parameter ${declared.name.text} of ${callee.name} declares the field ${property.name} as an integer, but the constraint of ${parameterName(base)} does not. Declare ${property.name} as int there too`,
        );
    }
  }
}
