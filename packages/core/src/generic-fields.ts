import ts from 'typescript';
import { builtIn } from './extensions.js';
import { isClause } from './contract-expression.js';
import { identitySort, scalarAnnotation, scalarSort, type Policy } from './declared-sorts.js';
import {
  recordFields,
  recordSort,
  type TypeArguments,
  declaredName,
  excluded,
  identities,
  isGeneric,
  isNullable,
  nullable,
  sortParts,
  type Expr,
  type Shape,
  type Sort,
  type Stmt,
} from '@verifyscript/ir';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import { executable, narrowTo, convert, nothing, type Lowering, type Mode } from './lowering.js';
import { closed, constantTable, valueSymbol } from './module-scope.js';
import { parameterName, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { commentType } from './syntax.js';

const wayOut = (parameter: string) =>
  `Declare it in the constraint as a field of type number, int, bigint, boolean or string, as in ${parameter} extends { readonly id: number }`;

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
  const optional = !!(property.flags & ts.SymbolFlags.Optional);
  if (optional && name in Object.prototype) return refuse('an absent field can read a member of Object.prototype');
  const annotation = numericAnnotationName(scalarAnnotation(declaration.type), checker);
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
  const { base, null: admitsNull } = sortParts(sort);
  if (
    !base ||
    base === 'unknown' ||
    base === 'object' ||
    base === 'float32' ||
    admitsNull ||
    (optional ? isGeneric(base) : isNullable(sort))
  )
    return refuse(`a value of the type ${sort} is unsupported there`);
  return optional ? nullable(base, { null: false, undefined: true }) : sort;
}

/** The sort of a value of a type parameter that has fields. */
function receiverSort({ checker, policy }: Lowering, node: ts.Expression): Sort | undefined {
  const type = checker.getTypeAtLocation(node);
  if (!(type.flags & ts.TypeFlags.TypeParameter)) return;
  if (!type.symbol.declarations?.some(ts.isTypeParameterDeclaration)) return;
  const sort = scalarSort(type, node, undefined, checker, policy);
  // A constraint that is one scalar type stands for the parameter, and null has no fields.
  return isGeneric(sort) && ['null', 'undefined'].every((nil) => excluded(sort).includes(nil)) ? sort : undefined;
}

/** The sort of the field that `node` reads of a value of a type parameter. */
function readSort(lowering: Lowering, node: ts.Node, type: ts.Type, field: string): Sort {
  const parameter = type.symbol.name;
  const refuse = (why: string) =>
    fail(
      node,
      `Cannot read ${field} of a value of the type parameter ${parameter}, because ${why}. ${wayOut(parameter)}`,
    );
  // A method can write to a field of its own object, which a value of the type parameter can be.
  if (lowering.methods) refuse('a class method can change the fields of objects. Read it in a top-level function');
  const sort = fieldSort(type, field, lowering.checker, lowering.policy, refuse);
  lowering.fn.constrained = true;
  return sort;
}

/** A constraint such as `{ session: { used: number } | null }` supplies a null test and separate
 * scalar projections. Never treat the session itself as a scalar or give it an invented identity. */
function nestedField(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const test =
    ts.isBinaryExpression(node) &&
    node.right.kind === ts.SyntaxKind.NullKeyword &&
    /^(===|!==)$/.test(node.operatorToken.getText());
  const access = test
    ? node.left
    : ts.isPropertyAccessExpression(node) && !node.questionDotToken
      ? node.expression
      : undefined;
  if (
    !access ||
    !ts.isPropertyAccessExpression(access) ||
    access.questionDotToken ||
    !ts.isIdentifier(access.expression) ||
    lowering.methods
  )
    return;
  const { checker } = lowering;
  const own = receiverSort(lowering, access.expression);
  if (!own) return;
  const declaration = checker.getTypeAtLocation(access.expression).getProperty(access.name.text)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isPropertySignature(declaration) ||
    declaration.questionToken ||
    !declaration.type ||
    !ts.isUnionTypeNode(declaration.type)
  )
    return;
  const members = declaration.type.types;
  const object = members.find(ts.isTypeLiteralNode);
  if (!object || members.length !== 2 || !members.some((m) => checker.getTypeFromTypeNode(m).flags & ts.TypeFlags.Null))
    return;
  lowering.fn.constrained = true;
  const receiver = lowering.expected(access.expression, scope, mode, own);
  const loc = location(node);
  const base = '.' + access.name.text + '.';
  const missing: Expr = { kind: 'apply', name: base + '#null', sort: 'boolean', args: [receiver], loc };
  if (test)
    return {
      sort: 'boolean',
      expr:
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
          ? missing
          : { kind: 'unary', op: '!', operand: missing, loc },
    };
  if (!ts.isPropertyAccessExpression(node)) return;
  const sort = readSort(lowering, node, checker.getTypeFromTypeNode(object), node.name.text);
  if (!['float64', 'string', 'bigint', 'boolean'].includes(sort))
    return fail(node, 'A nested generic field needs a required scalar');
  const held = nullable(sort, { null: true, undefined: false });
  const field: Typed = { sort, expr: { kind: 'apply', name: base + node.name.text, sort, args: [receiver], loc } };
  return narrowTo(
    {
      sort: held,
      expr: {
        kind: 'conditional',
        test: missing,
        yes: convert(nothing(null, loc), held, node),
        else: convert(field, held, node),
        loc,
      },
    },
    sort,
    access.getText() + ' can be null',
  );
}

/**
 * `x.id` where `x` has the type of a type parameter whose constraint declares `id`. The field is a function of the
 * value that nothing else is known of, like a parameter with `@pure`: the same value has the same field, as for a
 * record parameter, whose fields are assumed to be own data properties that do not change during the call.
 */
export function genericField(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const nested = nestedField(lowering, node, scope, mode);
  if (nested) return nested;
  if (!ts.isPropertyAccessExpression(node)) return;
  const type = lowering.checker.getTypeAtLocation(node.expression);
  if (node.questionDotToken) {
    if (!ts.isIdentifier(node.expression)) return;
    const declaration = lowering.checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
    if (!declaration || !ts.isParameter(declaration)) return;
    const declared = lowering.checker.getTypeAtLocation(declaration);
    if (!(declared.flags & ts.TypeFlags.TypeParameter)) return;
    const constraint = declared.getConstraint();
    const held = constraint && lowering.checker.getNonNullableType(constraint);
    if (!held?.symbol || !(held.flags & ts.TypeFlags.Object)) return;
    const receiver = lowering.expression(node.expression, scope, mode);
    if (!isGeneric(receiver.sort)) return;
    const field = readSort(lowering, node, held, node.name.text);
    if (!['float64', 'string', 'bigint', 'boolean'].includes(field))
      return fail(node, 'An optional chain on a type parameter needs a required field');
    const loc = location(node);
    const sort = nullable(field, { null: false, undefined: true });
    const value: Typed = {
      sort: field,
      expr: { kind: 'apply', loc, name: '.' + node.name.text, sort: field, args: [receiver.expr] },
    };
    return {
      sort,
      expr: {
        kind: 'conditional',
        loc,
        test: { kind: 'binary', op: '==', loc, left: receiver.expr, right: nothing(null, loc).expr },
        yes: convert(nothing(undefined, loc), sort, node),
        else: convert(value, sort, node),
      },
    };
  }
  if (ts.isIdentifier(node.expression) && scope.get(lowering.nameOf(node.expression)) === identitySort && type.symbol) {
    const prop = type.getProperty(node.name.text)?.valueDeclaration;
    if (
      !prop ||
      !ts.isPropertySignature(prop) ||
      prop.questionToken ||
      !prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    )
      fail(node, 'Object map entries support only required readonly scalar fields');
    const sort = readSort(lowering, node, type, node.name.text);
    const receiver = lowering.expected(node.expression, scope, mode, identitySort);
    return { sort, expr: { kind: 'apply', loc: location(node), name: '.' + node.name.text, sort, args: [receiver] } };
  }
  // `x.at.y` reads `x.at` first, which says why it cannot be read.
  if (!(type.flags & ts.TypeFlags.TypeParameter)) return void genericField(lowering, node.expression, scope, mode);
  if (
    ts.isIdentifier(node.expression) &&
    lowering.recordParams.has(lowering.checker.getSymbolAtLocation(node.expression)!)
  )
    return;
  const own = receiverSort(lowering, node.expression);
  if (!own) return;
  const sort = readSort(lowering, node, type, node.name.text);
  const receiver = lowering.expected(node.expression, scope, mode, own);
  return { sort, expr: { kind: 'apply', loc: location(node), name: '.' + node.name.text, sort, args: [receiver] } };
}

export const scalarDefault = 'Use a literal or a constant as the default of a scalar field';
export const namedFields = 'Name each field in this pattern, without rest elements, nested patterns or computed keys';

/** Whether a default is a constant or a field of a constant table, so reading it has no effect and cannot throw. */
const isConstant = (node: ts.Expression, { checker, constants }: Lowering): boolean =>
  closed(node, checker, constants, true) ||
  (ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    !!constantTable(node.expression, checker, constants));

/** The local of `{ id = 'a' }` in a pattern, where `value` is the field. The default replaces only undefined. */
export function bindDefault(lowering: Lowering, element: ts.BindingElement, value: Typed, scope: Scope): Stmt {
  const fallback = element.initializer!;
  const { base, null: admitsNull, undefined: optional } = sortParts(value.sort);
  if (
    !ts.isIdentifier(element.name) ||
    !isConstant(fallback, lowering) ||
    !base ||
    !['boolean', 'number', 'float64', 'bigint', 'string', 'unknown'].includes(base)
  )
    return fail(element, scalarDefault);
  const loc = location(element);
  const { expr } = value;
  const sort = nullable(base, { null: admitsNull, undefined: false });
  const yes = lowering.expected(fallback, scope, executable, sort);
  const name = lowering.introduce(element.name, scope);
  scope.set(name, sort);
  // A present null remains null.
  const test: Expr =
    base === 'unknown'
      ? { kind: 'test', test: 'typeof', of: 'undefined', operand: expr, loc }
      : { kind: 'binary', op: '===', left: expr, right: { kind: 'literal', value: undefined, loc }, loc };
  const given = narrowTo(value, sort);
  return {
    kind: 'const',
    name,
    loc,
    expr: optional || base === 'unknown' ? { kind: 'conditional', test, yes, else: given.expr, loc } : expr,
  };
}

/**
 * `const { id = '' } = x` for such an `x`. JavaScript evaluates `x` once, throws if it is null or undefined, and then
 * reads the fields in the order of the pattern.
 */
export function genericPattern(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (!d.initializer || !ts.isObjectBindingPattern(d.name)) return;
  const own = receiverSort(lowering, d.initializer);
  if (!own) return;
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    fail(d, 'Names for the fields of an object must be const');
  // It could give a field another type than the constraint.
  const note = d.type ?? commentType(d);
  if (note)
    fail(note, 'Omit the type of this pattern. The constraint of the type parameter has the types of the fields');
  const type = lowering.checker.getTypeAtLocation(d.initializer);
  const loc = location(d.initializer);
  const value: Expr = { kind: 'var', name: lowering.freshCallbackBinding(), loc };
  const receiver = lowering.expected(d.initializer, scope, executable, own);
  return [
    { kind: 'const', name: value.name, expr: receiver, loc },
    ...d.name.elements.map((element): Stmt => {
      const key = element.propertyName ?? element.name;
      if (element.dotDotDotToken || !ts.isIdentifier(key) || !ts.isIdentifier(element.name))
        return fail(element, namedFields);
      const sort = readSort(lowering, element, type, key.text);
      const at = location(element);
      const expr: Expr = { kind: 'apply', loc: at, name: '.' + key.text, sort, args: [value] };
      if (element.initializer) return bindDefault(lowering, element, { sort, expr }, scope);
      const name = lowering.introduce(element.name, scope);
      scope.set(name, sort);
      return { kind: 'const', name, expr, loc: at };
    }),
  ];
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
    const fields = recordFields(base);
    for (const property of checker.getApparentType(parameter).getProperties()) {
      const read = sortOf(parameter, property.name, callee.policy);
      if (read) caller.fn.constrained = true;
      if (fields) {
        // The field is one function of the value in both, and an integer is more than what TypeScript checks.
        const held = fields.find((field) => field.name === property.name)?.sort;
        if (read && read !== held)
          fail(
            node,
            `The type parameter ${declared.name.text} of ${callee.name} declares the field ${property.name} as ${typeName(read)}, but the object of this call declares it as ${typeName(held)}. Declare ${property.name} with the same type in both`,
          );
        continue;
      }
      // Only an integer is more than what TypeScript checks for the argument.
      if (read !== 'number' && read !== 'number|undefined') continue;
      const held = passed && sortOf(passed, property.name, caller.policy);
      if (held !== 'number' && held !== read)
        fail(
          node,
          `The type parameter ${declared.name.text} of ${callee.name} declares the field ${property.name} as an integer, but the constraint of ${parameterName(base)} does not. Declare ${property.name} as int there too`,
        );
    }
  }
}

const typeName = (sort: Sort | undefined) =>
  sort === 'number' ? 'int' : sort === 'float64' ? 'number' : (sort ?? 'another type');

const plainFields =
  'Only an object with required fields of type number, int, bigint, boolean or string can be one: a parameter, or the result of such a call in a const';

/** The sort of a record as a value of a type parameter, if every field is a required scalar that is all its type says. */
const shapeSort = (shape: Shape) =>
  shape.every((f) => !f.array && !f.refinement && !f.optional && !f.indexed && !f.tag && !f.when && !f.cases)
    ? recordSort(shape)
    : undefined;

/**
 * A record that a call gives to a type parameter, as `p` in `identity(p)`. The called function was proved for every
 * value, so the record is a value that nothing is known of but its fields, which are those of the parameter. It is one
 * value in the whole function, and nothing says that two records are two objects.
 */
export function givenRecord(
  lowering: Lowering,
  arg: ts.Expression,
  parameter: string,
  callee: string,
): Typed | undefined {
  const { checker, recordParams, codes, fn } = lowering;
  let node = arg;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  const refuse = (why: string) =>
    fail(
      arg,
      `${arg.getText()} cannot be a value of the type parameter ${parameter} of ${callee}, because ${why}. ${plainFields}`,
    );
  const binding = ts.isIdentifier(node) ? valueSymbol(node, checker) : undefined;
  const path = binding && recordParams.get(binding);
  if (!path) {
    // A call gives a value that is lowered like any other.
    const type = checker.getTypeAtLocation(node);
    if (!ts.isCallExpression(node) && type.flags & ts.TypeFlags.Object && !checker.isArrayType(type))
      refuse('it is not the name of a record parameter');
    return;
  }
  // A method can write to a field of its own object, which the record can be.
  if (lowering.methods) refuse('a class method can change the fields of objects');
  if (path.array) refuse('it is an array of objects');
  if (path.index) refuse('it is an object of an array');
  if (path.nil) refuse('it can be null or undefined');
  const sort = (typeof path.sort !== 'string' && !path.when && !path.optional && shapeSort(path.sort)) || undefined;
  if (!sort)
    return refuse('one of its fields is optional, an object or an array, or has a literal type or one such as uint8');
  const loc = location(arg);
  if (!codes.has(path.name)) {
    const name = '#id:' + path.name;
    const values = recordFields(sort)!.map((field): Expr => ({ kind: 'var', name: `${path.name}.${field.name}`, loc }));
    // The fields are inputs, so the value is the same at the start of the body, where every call can use it.
    fn.body.unshift({ kind: 'const', name, expr: { kind: 'record', sort, values, loc }, loc });
    codes.set(path.name, { kind: 'var', name, loc });
  }
  // No guard checks the fields of the objects that the called function gives back.
  fn.constrained = true;
  return { sort, expr: codes.get(path.name)! };
}

/**
 * An array of records that a call gives to an array of a type parameter, as `items` in `indexByKey(items, key)`. Each
 * object in it is such a value. Only a parameter is one, because its objects are the same ones on every path. The
 * result has the sort of the elements and the array as its expression.
 */
export function givenRecords(
  lowering: Lowering,
  arg: ts.Expression,
  parameter: string,
  callee: string,
): Typed | undefined {
  const { checker, recordParams, codes, fn } = lowering;
  const binding = ts.isIdentifier(arg) ? valueSymbol(arg, checker) : undefined;
  const path = binding && recordParams.get(binding);
  if (!path?.array) return;
  const refuse = (why: string) =>
    fail(
      arg,
      `The objects of ${arg.getText()} cannot be values of the type parameter ${parameter} of ${callee}, because ${why}. Only the objects of a parameter can be, if they have required fields of type number, int, bigint, boolean or string`,
    );
  if (lowering.methods) refuse('a class method can change the fields of objects');
  if (!fn.records?.some((record) => record.array && record.name === path.name && !record.nil))
    refuse('the array is not a parameter');
  const sort = typeof path.sort !== 'string' && shapeSort(path.sort);
  if (!sort)
    return refuse('one of their fields is optional, an object or an array, or has a literal type or one such as uint8');
  const loc = location(arg);
  const name = '#ids:' + path.name;
  if (!codes.has(name)) {
    const values = recordFields(sort)!.map((field): Expr => ({
      kind: 'array',
      name: `${path.name}[].${field.name}`,
      loc,
    }));
    fn.body.unshift({
      kind: 'const',
      name,
      expr: { kind: 'record', sort, values, elements: identities(path.name), loc },
      loc,
    });
    codes.set(name, { kind: 'var', name, loc });
  }
  fn.constrained = true;
  return { sort, expr: codes.get(name)! };
}

/**
 * `const r = pick(a, b)` where the call gives the type parameter a record. The name stands for the value and for a
 * record with its fields, each of which is all that its type says, unless the contract says which object it is.
 */
export function heldRecord(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  initial: Typed,
  scope: Scope,
  fixed: boolean,
): Stmt[] | undefined {
  const { base, ...nil } = sortParts(initial.sort);
  const fields = recordFields(base);
  if (!fields) return;
  if (nil.null || nil.undefined)
    fail(
      d,
      `The result of this call is an object that a type parameter stands for, and it can be ${nil.null ? 'null' : 'undefined'}. Only a result that is always an object is supported there`,
    );
  if (!fixed) fail(d, 'A name for an object that a type parameter stands for must be const');
  const loc = location(d);
  const code: Expr = { kind: 'var', name, loc };
  scope.set(name, base as Sort);
  lowering.recordParams.set(lowering.checker.getSymbolAtLocation(d.name)!, { name, sort: fields });
  lowering.codes.set(name, code);
  return [
    { kind: 'const', name, expr: initial.expr, loc },
    ...fields.map(({ name: field, sort }): Stmt => {
      scope.set(`${name}.${field}`, sort);
      const expr: Expr = { kind: 'apply', name: '.' + field, sort, args: [code], loc };
      return { kind: 'const', name: `${name}.${field}`, expr, loc };
    }),
  ];
}

export const isObject = (type: ts.Type): boolean =>
  type.isUnion() ? type.types.every(isObject) : !!(type.flags & ts.TypeFlags.Object);

/** `pick(a, b).name`, a field of such a result without a name for the object. */
export function resultField(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  let call: ts.Expression = node.expression;
  // `first(xs)!.x` and `identity(xs)[0].x` lead to the call too, which says why its result has no field to read.
  while (ts.isParenthesizedExpression(call) || ts.isNonNullExpression(call) || ts.isElementAccessExpression(call))
    call = call.expression;
  const { checker } = lowering;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(call));
  // `pick(a, b).at.x` reads `pick(a, b).at` first, which says why it cannot be read.
  if (ts.isPropertyAccessExpression(call) && isObject(type)) return void resultField(lowering, call, scope, mode);
  const target = ts.isCallExpression(call) ? lowering.signatureOf(call.expression) : undefined;
  if (!target || !isGeneric(sortParts(target.fn.sort).base) || !isObject(type)) return;
  // A method or a field of a built-in object is not the field of a record.
  const property = checker.getPropertyOfType(type, node.name.text);
  const elements = checker.isArrayType(type) && isObject(checker.getTypeArguments(type as ts.TypeReference)[0]!);
  if (!elements && (checker.isArrayType(type) || !property || !(property.flags & ts.SymbolFlags.Property))) return;
  const value = lowering.expression(call, scope, mode);
  const field = recordFields(value.sort)?.find(({ name }) => name === node.name.text);
  let object: ts.Expression = node.expression;
  while (ts.isParenthesizedExpression(object)) object = object.expression;
  if (!field || object !== call)
    return fail(
      node,
      `Cannot read ${node.name.text} of the result of ${declaredName(target.fn.name)}, which is a value of its type parameter ${parameterName(sortParts(target.fn.sort).base!)}. Only a required field of type number, int, bigint, boolean or string of a result that is always one object can be read`,
    );
  return {
    sort: field.sort,
    expr: { kind: 'apply', loc: location(node), name: '.' + node.name.text, sort: field.sort, args: [value.expr] },
  };
}

/** A utility type can hide fields of a parameter that the function returns
 * unchanged. Preserve the identity only for a direct return of the same T.
 */
export function projectedIdentity(
  node: ts.FunctionLikeDeclaration,
  written: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
) {
  if (
    !written ||
    !ts.isTypeReferenceNode(written) ||
    !ts.isIdentifier(written.typeName) ||
    !['Partial', 'Omit'].includes(written.typeName.text) ||
    !checker.getSymbolAtLocation(written.typeName)?.declarations?.every(builtIn)
  )
    return;
  const arg = written.typeArguments?.[0];
  const type = arg && checker.getTypeFromTypeNode(arg);
  if (!type || !(type.flags & ts.TypeFlags.TypeParameter) || !node.body || !ts.isBlock(node.body)) return;
  const [step, ...more] = node.body.statements.filter((s) => !isClause(s));
  if (more.length || !step || !ts.isReturnStatement(step) || !step.expression || !ts.isIdentifier(step.expression))
    return;
  const param = checker.getSymbolAtLocation(step.expression)?.valueDeclaration;
  if (
    param &&
    ts.isParameter(param) &&
    param.parent === node &&
    ts.isIdentifier(param.name) &&
    checker.getTypeAtLocation(param) === type
  )
    return arg;
}

/** A direct lookup preserves the association of the key and the object in T[keyof T].
 * Neither a cast nor a different object with the same constraint is sufficient. */
export function indexedProjection(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.type ||
    !ts.isIndexedAccessTypeNode(fn.type) ||
    !fn.body ||
    fn.parameters.length !== 2
  )
    return;
  const [statement, ...rest] = fn.body.statements.filter((s) => !isClause(s));
  if (rest.length || !statement || !ts.isReturnStatement(statement)) return;
  const read = statement.expression;
  if (!read || !ts.isElementAccessExpression(read) || read.questionDotToken) return;
  const parameter = (id: ts.Expression) => {
    const p = ts.isIdentifier(id) && checker.getSymbolAtLocation(id)?.valueDeclaration;
    if (
      p &&
      ts.isParameter(p) &&
      p.parent === fn &&
      ts.isIdentifier(p.name) &&
      !p.initializer &&
      !p.questionToken &&
      !p.dotDotDotToken
    )
      return p;
  };
  const object = parameter(read.expression);
  const key = parameter(read.argumentExpression);
  if (!object || !key) return;
  const type = checker.getTypeAtLocation(object);
  const index = checker.getTypeAtLocation(key);
  if (
    !(type.flags & ts.TypeFlags.TypeParameter) ||
    type.getConstraint()?.flags !== ts.TypeFlags.NonPrimitive ||
    !(index.flags & ts.TypeFlags.Index) ||
    (index as ts.IndexType).type !== type ||
    checker.getTypeFromTypeNode(fn.type.objectType) !== type ||
    checker.getTypeFromTypeNode(fn.type.indexType) !== index
  )
    return;
  return { key, read };
}
