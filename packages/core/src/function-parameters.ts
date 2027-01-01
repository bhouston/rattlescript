import ts from 'typescript';
import { mapShape, parameterSort, scalarSort, type Policy } from './declared-sorts.js';
import {
  elementSort,
  isArray,
  isGeneric,
  isCollection,
  isNullable,
  type CollectionSort,
  type Expr,
  type FunctionType,
  type Shape,
} from '@verifyscript/ir';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import { pureParameters } from './module-writes.js';
import { runs, someValue } from './lower-matches.js';
import { parameterName, type Lowering, type Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { assigned } from './untrusted.js';
import { namesOf } from './scopes.js';
import { valueSymbol } from './module-scope.js';
import { commentType } from './syntax.js';

/** The data half of a callable intersection, if the parameter only supplies fields. */
export function functionFields(param: ts.ParameterDeclaration, type: ts.TypeNode | undefined, checker: ts.TypeChecker) {
  if (!type || !ts.isIntersectionTypeNode(type) || type.types.length !== 2 || !ts.isIdentifier(param.name)) return;
  const fields = type.types.find(ts.isTypeLiteralNode);
  const other = type.types.find((part) => part !== fields);
  if (!fields || !other || !ts.isFunctionTypeNode(ts.isParenthesizedTypeNode(other) ? other.type : other)) return;
  const keys = new Set<string>();
  for (const field of fields.members) {
    if (
      !ts.isPropertySignature(field) ||
      !ts.isIdentifier(field.name) ||
      field.questionToken ||
      !field.type ||
      field.name.text in Function.prototype ||
      field.name.text === 'prototype'
    )
      return;
    keys.add(field.name.text);
  }
  const symbol = checker.getSymbolAtLocation(param.name);
  for (const id of namesOf(param.getSourceFile()).get(param.name.text) ?? []) {
    if (id === param.name || valueSymbol(id, checker) !== symbol) continue;
    const read = id.parent;
    if (
      !ts.isPropertyAccessExpression(read) ||
      read.expression !== id ||
      !keys.has(read.name.text) ||
      assigned(read) ||
      ts.isDeleteExpression(read.parent)
    )
      return;
  }
  return fields;
}

/** The declaration of the type of a parameter that is a function, as in `test: (x: number) => boolean`. */
function functionDeclaration(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const given = checker.getTypeAtLocation(param);
  const nullable =
    given.isUnion() &&
    given.types.length === 2 &&
    given.types.some((t) => t.flags & ts.TypeFlags.Null) &&
    pureParameters(param.parent).includes(param.name.getText());
  const type = nullable ? checker.getNonNullableType(given) : given;
  // A type parameter keeps its meaning, and `.vts` has rules of its own for the callbacks of this package.
  if (
    type.flags & ts.TypeFlags.TypeParameter ||
    ['IncreasingBigInt', 'GrowingStep'].includes(type.aliasSymbol?.name ?? '')
  )
    return;
  const signatures = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
  if (!signatures.length) return;
  const [signature] = signatures;
  // A generic function can be inspected as a value. Only an application
  // would need an instantiation of its signature and a purity guarantee.
  if (
    signatures.length === 1 &&
    !type.isUnion() &&
    signature?.typeParameters?.length &&
    !type.getProperties().length &&
    !type.getConstructSignatures().length &&
    !pureParameters(param.parent).includes(param.name.getText())
  )
    return;
  if (
    signatures.length > 1 ||
    // TypeScript gives a union one signature, with the declaration of its first member.
    type.isUnion() ||
    signature!.typeParameters?.length ||
    checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length ||
    type.getProperties().length
  )
    fail(param, 'A function parameter needs one signature, without type parameters or properties of its own');
  const { declaration } = signature!;
  const owner =
    declaration && ts.findAncestor(declaration, (n) => !!(n as { typeParameters?: unknown }).typeParameters);
  if (!declaration || ts.isJSDocSignature(declaration) || (owner && owner !== param.parent))
    fail(param, 'Write the type of a function parameter itself, as in test: (x: number) => boolean');
  return { signature: signature!, declaration, nullable };
}

/** Tells the types of Maps apart. */
const mapSort = ([key, value]: Shape) => `Map<${key!.sort as string},${value!.sort as string}>` as CollectionSort;

/** The arguments and the result of a parameter that is a function, or undefined for any other parameter. */
export function functionType(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
): FunctionType | undefined {
  const found = functionDeclaration(param, checker);
  if (!found) return;
  const { signature, declaration } = found;
  const result = checker.getReturnTypeOfSignature(signature);
  // An effectful callback may close over any of the caller's objects. The engine also
  // checks the complete lowered body and its callees for observations of shared state.
  const scalar = (p: ts.ParameterDeclaration) =>
    !!(
      checker.getTypeAtLocation(p).flags &
      (ts.TypeFlags.NumberLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.StringLike |
        ts.TypeFlags.Boolean)
    );
  const effect =
    result.flags & ts.TypeFlags.Void &&
    ts.isFunctionDeclaration(param.parent) &&
    !!param.parent.body &&
    param.parent.parameters.every((p) => p === param || scalar(p)) &&
    declaration.parameters.every(scalar);
  if (!ts.isIdentifier(param.name) || (!effect && !pureParameters(param.parent).includes(param.name.text)))
    fail(
      param,
      `A call of ${param.name.getText()} could change something or give another result each time. If callers only pass functions that change nothing, always return and give the same result for the same arguments, add @pure ${param.name.getText()} to the contract`,
    );
  // The solver knows nothing of a narrower type here, so a proof would lack it without saying why.
  const plain = (type: ts.TypeNode | undefined, node: ts.Node) => {
    const name = numericAnnotationName(type, checker);
    if (name && name !== 'int' && name !== 'float64')
      fail(node, `The type ${name} is unsupported in the type of a function parameter. Use number or int`);
  };
  const refuse = (node: ts.Node, sort: string) =>
    fail(node, `A value of the type ${sort} is unsupported as an argument or a result of a function parameter`);
  const alternatives: NonNullable<FunctionType['alternatives']> = {};
  // Represent only the required prefix. Every checked call must omit the same
  // trailing arguments, even if their types would otherwise be supported.
  let count = declaration.parameters.length;
  while (declaration.parameters[count - 1]?.questionToken) count--;
  const rest = !!declaration.parameters.at(-1)?.dotDotDotToken;
  if (rest && declaration.parameters.some((p) => p.questionToken))
    fail(param, 'A rest callback cannot have optional parameters');
  const params = declaration.parameters.slice(0, count).map((p, index) => {
    // `function(number): boolean` in a comment has no names.
    if ((p as { name?: ts.Node }).name) parameterName(p, !!p.dotDotDotToken);
    else if (p.dotDotDotToken) fail(p, 'Only simple required parameters are supported');
    if (p.dotDotDotToken) {
      const sort = parameterSort(p, checker, policy, true);
      if (!isArray(sort) || !['number', 'float64', 'bigint', 'string', 'boolean'].includes(elementSort(sort)))
        return fail(p, 'A rest callback requires scalar array elements');
      return sort;
    }
    plain(p.type, p);
    const map = mapShape(p.type ?? commentType(p), checker, policy);
    if (map) return mapSort(map);
    const type = checker.getTypeAtLocation(p);
    if (type.isUnion() && type.types.every((member) => member.flags & ts.TypeFlags.TypeParameter)) {
      const choices = type.types.map((member) => scalarSort(member, p, undefined, checker, policy));
      if (choices.every(isGeneric)) {
        alternatives[index] = choices;
        return choices[0]!;
      }
    }
    const sort = parameterSort(p, checker, policy, true);
    if (
      (sort === 'unknown' && !(checker.getTypeAtLocation(p).flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))) ||
      sort === 'object' ||
      isCollection(sort) ||
      isNullable(sort) ||
      sort === 'float32'
    )
      return refuse(p, sort);
    return sort;
  });
  const input = {
    params,
    ...(rest && { rest: true as const }),
    ...(found.nullable && { nullable: true as const }),
    ...(Object.keys(alternatives).length && { alternatives }),
  };
  if (result.flags & ts.TypeFlags.Void) return { ...input, sort: 'boolean', void: true };
  const note = declaration.type;
  if (
    note &&
    ts.isTypeOperatorNode(note) &&
    note.operator === ts.SyntaxKind.ReadonlyKeyword &&
    ts.isTupleTypeNode(note.type) &&
    note.type.elements.length === 2
  ) {
    const item = (at: number) => {
      const part = note.type as ts.TupleTypeNode;
      const field = part.elements[at]!;
      if (ts.isOptionalTypeNode(field) || ts.isNamedTupleMember(field) || ts.isRestTypeNode(field))
        return fail(field, 'A pure callback pair needs two required scalar items');
      plain(field, field);
      const sort = scalarSort(checker.getTypeFromTypeNode(field), field, field, checker, policy);
      if (!['number', 'float64', 'bigint', 'boolean', 'string'].includes(sort)) return refuse(field, sort);
      return sort;
    };
    return { ...input, sort: item(0), second: item(1) };
  }
  plain(declaration.type, declaration);
  const sort = scalarSort(result, declaration, declaration.type, checker, policy);
  if (
    (sort === 'unknown' && !(result.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))) ||
    (isNullable(sort) && sort !== 'boolean|undefined') ||
    sort === 'float32'
  )
    return refuse(declaration, sort);
  return { ...input, sort };
}

/** The name of an expression that is a parameter with a function, if it is one of the function that is checked. */
function functionName({ checker, declaration, fn }: Lowering, node: ts.Expression): string | undefined {
  const param = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!param || !ts.isParameter(param) || param.parent !== declaration) return;
  const name = param.name.getText();
  return fn.functions?.[name] && name;
}
export const calledParameter = (lowering: Lowering, node: ts.CallExpression) => functionName(lowering, node.expression);

/** Refuse a function where a value has to be. Promises and streams use function entries too. */
export function refuseFunction(lowering: Lowering, node: ts.Identifier) {
  const name = functionName(lowering, node);
  const entry = name === undefined ? undefined : lowering.fn.functions![name]!;
  if (entry && !entry.promise && !entry.asyncIterable)
    fail(
      node,
      `${name} is a function. It can only be called, passed to a checked function, tested with typeof or converted with String(${name})`,
    );
}

/** `String(f)` for a parameter that is a function. The text is unknown, and a function can have a conversion that throws. */
export function functionText(lowering: Lowering, node: ts.Expression, mode: Mode): Expr | undefined {
  const name = functionName(lowering, node);
  const entry = name === undefined ? undefined : lowering.fn.functions![name]!;
  if (!entry || entry.promise || entry.asyncIterable) return;
  if (!runs(lowering, mode))
    return fail(node, `The text of ${name} can only be used in code that runs, outside callbacks`);
  return someValue('String', 'string', location(node), { throws: true });
}

/** A call of a parameter that is a function. */
export function parameterCall(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  statement: boolean | undefined,
  index?: 0 | 1,
): Typed | undefined {
  const { fn, mutable } = lowering;
  const name = calledParameter(lowering, node);
  if (!name) return;
  const type = fn.functions![name]!;
  if ((index === undefined) !== (type.second === undefined)) fail(node, 'Read item 0 or 1 of a pure callback pair');
  if (type.void && !statement) fail(node, 'Void functions cannot be used as values');
  const fixed = type.params.length - Number(!!type.rest);
  if (type.rest && (node.questionDotToken || node.arguments.length < fixed || node.arguments.some(ts.isSpreadElement)))
    fail(node, 'Pass each argument of a rest callback separately, including its required prefix');
  if (
    !type.rest &&
    (node.questionDotToken || node.arguments.length !== type.params.length || node.arguments.some(ts.isSpreadElement))
  )
    fail(node, `Pass exactly the ${type.params.length} required arguments of ${name} and omit optional arguments`);
  // Pure callbacks can distinguish argument counts, even when the rest is empty.
  const arrays: string[] = type.rest ? ['rest ' + (node.arguments.length - fixed)] : [];
  const args = node.arguments.flatMap((arg, i): Expr[] => {
    const sort = type.params[Math.min(i, fixed)]!;
    if (type.rest && i >= fixed && isArray(sort)) return [lowering.expected(arg, scope, mode, elementSort(sort))];
    const choices = type.alternatives?.[i];
    if (choices) {
      const value = lowering.expression(arg, scope, mode);
      if (!choices.includes(value.sort)) return fail(arg, 'Expected a value of a declared type parameter');
      // Distinct type parameters need not share the same representation.
      arrays.push(i + ' type ' + value.sort);
      return [value.expr];
    }
    if (isCollection(sort)) {
      const map = lowering.mapOf(arg);
      if (!map || mapSort(map.sort as Shape) !== sort)
        return fail(arg, 'Expected the name of a parameter that is a Map with the same types of keys and values');
      arrays.push(`${i} ${map.name}`);
      return [];
    }
    if (!isArray(sort)) return [lowering.expected(arg, scope, mode, sort)];
    // A type assertion preserves the binding. Check its original sort against the callback.
    const source = ts.isAssertionExpression(arg) ? arg.expression : arg;
    const array = ts.isIdentifier(source) ? lowering.irName(source) : '';
    if (!fn.params.some((p) => p.name === array && p.sort === sort) || scope.get(array) !== sort || mutable.has(array))
      fail(arg, `Expected the name of a parameter of type ${sort}`);
    arrays.push(`${i} ${array}`);
    return [];
  });
  // Each array that it gets makes it another function, because nothing changes a parameter.
  if (index === 1) arrays.push('item 1');
  const sort = index === 1 ? type.second! : type.sort;
  const loc = location(node);
  if (type.void && !pureParameters(lowering.declaration).includes(name)) {
    if (!runs(lowering, mode)) fail(node, 'A callback with effects can only be called in executable code');
    const params = type.params.map((input, i) => {
      if (isArray(input) || isCollection(input))
        return fail(node, 'Pass only scalar values to a callback with effects');
      return { name: 'arg' + i, sort: input };
    });
    // A statement discards the dummy Boolean. Evaluate each argument, including its
    // safety obligations, and account for the possibility of an exception.
    return {
      sort,
      expr: {
        kind: 'external',
        loc,
        receiver: '',
        args,
        spec: {
          name: '#effectCallback',
          params,
          fields: new Set(),
          float64: true,
          sort,
          requires: [],
          ensures: [],
          calculated: true,
          throws: true,
          declaration: { ...loc, name, declaration: node.expression.getText() },
        },
      },
    };
  }
  const expr: Expr = { kind: 'apply', loc, name: [name, ...arrays].join(', '), sort, args };
  if (!type.nullable) return { sort, expr };
  const value: Expr = { kind: 'var', name, loc };
  return {
    sort,
    expr: {
      kind: 'binding',
      name: lowering.freshCallbackBinding(),
      value,
      body: expr,
      loc,
      check: {
        expr: { kind: 'test', test: 'typeof', of: 'function', operand: value, loc },
        message: 'The callback may be null',
      },
    },
  };
}
