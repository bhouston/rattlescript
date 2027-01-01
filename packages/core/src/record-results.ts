import { freshWrapper } from './patches.js';
import { fillLoop } from './refused-features.js';
import { checkArrayBinding } from './var-scope.js';
import ts from 'typescript';
import { builtIn } from './extensions.js';
import {
  aliased,
  allKinds,
  arraySort,
  arrayType,
  isList,
  nilOf,
  scalarIn,
  scalarSort,
  type Policy,
} from './declared-sorts.js';
import { canRunFirst } from './evaluation-order.js';
import { isAccess, returnsOnly } from './module-writes.js';
import { changedParameter } from './field-types.js';
import { marker } from './contract-expression.js';
import type { ArraySort, Expr, Fn, Nullable, Shape, Stmt } from '@verifyscript/ir';
import {
  arrayName,
  arrayOf,
  elementSort,
  expressions,
  identities,
  isArray,
  isGeneric,
  isPair,
  newObject,
  nullable,
  presenceOf,
  resultField,
  sortParts,
  statements,
  fieldArrays,
  inputsOf,
  leaves,
  objectLeaves,
} from '@verifyscript/ir';
import { strip } from './inner-functions.js';
import type { Scope } from './loop-inference.js';
import {
  iteratedText,
  arrayValue,
  isArrayFrom,
  reversedText,
  dropsMissing,
  isChoice,
  isNewArray,
  makesNewArray,
  iterate,
  noteArrays,
  refuseSharedArray,
  skippedArray,
  sliced,
  type Choice,
  type Naming,
  type Source,
} from './lower-arrays.js';
import {
  bindPath,
  checkFields,
  choiceOf,
  counted,
  countedEntries,
  dataFields,
  existing,
  firstField,
  hasAny,
  hasObject,
  inside,
  elementPath,
  isElement,
  isObjectKeys,
  keysAlias,
  nullableArgument,
  optionalPath,
  reached,
  read,
  recordArgument,
  recordPath,
  arraysFor,
  withIndex,
  there,
  whether,
} from './lower-records.js';
import {
  convert,
  executable,
  isUndefined,
  narrowTo,
  plainName,
  type Lowering,
  type Mode,
  type RecordPath,
  visitedPart,
} from './lowering.js';
import {
  elementFields,
  isObject,
  maybeOf,
  objectShape,
  padding,
  objectUnion,
  pairShape,
  presentType,
  reading,
  recordShape,
  jsdocFields,
  presentRecordShape,
} from './records.js';
import {
  anyNumbers,
  arraysOf as fieldsOf,
  checkRanges,
  declaredObjects,
  elementsLike,
  growing,
  holdsObjects,
  listsRows,
  listed,
  mapped,
  moveTo,
  needsAnyNumber,
  objectFields,
  pushObjects,
  sortedPositions,
  type Declared,
} from './record-storage.js';
import { arrayKeys, givesElement, givesArrays } from './read-keys.js';
import { notItself, numeric, type Typed } from './scalar.js';
import { parameterType, resultType } from './signature-types.js';
import { canBe, elementsShape, taggedShape, withUnions } from './tagged-unions.js';
import { primitive } from './class-types.js';
import { frozenValue, unwrap } from './constant-tables.js';
import { closed, namedConstant, valueSymbol } from './module-scope.js';
import { fail, literalResult, location } from './unsupported.js';
import { unsupportedStyle } from './unsupported-styles.js';
import { globalMatch } from './lower-matches.js';
import { parsed } from './schema-parses.js';
import { isParse, schemaElement, unnamedParse } from './schemas.js';
import { platformFile } from './library.js';
import { isVoidZero, namesOf } from './scopes.js';
import { commentReturnType, commentType } from './syntax.js';

type RecordResult = NonNullable<Fn['recordResult']>;

/** The result type of a function that gives an element of an array of records, or an array of them. */
export function recordResult(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): RecordResult | undefined {
  const type = resultType(node, checker);
  if (!type) return inferredResult(node, result, checker, policy);
  const indexed = indexedLiteral(node, result, checker, policy);
  if (indexed) return { sort: indexed };
  const ofSchema = schemaElement(type, checker, policy);
  if (ofSchema?.array) return ofSchema;
  const elements = elementsShape(type, checker, policy);
  if (elements) return { sort: elements, array: true };
  let union: ts.TypeNode | undefined = type;
  while (union && !ts.isUnionTypeNode(union))
    union = ts.isParenthesizedTypeNode(union) ? union.type : aliased(union, checker);
  const parts = union?.types ?? [];
  const others = parts.filter((part) => part.kind !== ts.SyntaxKind.UndefinedKeyword);
  const optional = others.length === 1 && parts.length === 2;
  let element = optional ? others[0]! : type;
  while (ts.isParenthesizedTypeNode(element)) element = element.type;
  const given = schemaElement(element, checker, policy);
  if (given) return { ...given, made: true, ...(optional && { optional }) };
  const freshResult = freshScalars(node, result, checker);
  let shape =
    taggedShape(element, checker, policy) ??
    objectShape(element, checker, policy, { ...withUnions(checker, policy), freshResult });
  // No value can be manufactured for an arbitrary T. Omit a generic payload only when
  // the literals at every return prove that its variant is absent.
  if (shape && node.typeParameters?.length) {
    const tag = shape.find((field) => field.tag && field.sort === 'boolean');
    if (tag) {
      const fixed = fixedTag(node, tag.name);
      if (fixed !== undefined)
        shape = shape.filter(
          (field) =>
            !(
              field.when?.tag === tag.name &&
              field.when.values === String(!fixed) &&
              typeof field.sort === 'string' &&
              isGeneric(field.sort)
            ),
        );
    }
  }
  // A final spread can overwrite earlier properties through extra keys hidden
  // by the parameter type. Expose only the fields declared by that source.
  if (shape && shape.some((f) => f.optional)) {
    const body = (node as ts.FunctionLikeDeclaration).body;
    const last = body && ts.isBlock(body) && body.statements.at(-1);
    const value = last && ts.isReturnStatement(last) && last.expression;
    const spread =
      value &&
      ts.isObjectLiteralExpression(value) &&
      value.properties.filter(ts.isSpreadAssignment).length === 1 &&
      value.properties.at(-1);
    if (spread && ts.isSpreadAssignment(spread) && ts.isIdentifier(spread.expression)) {
      const type = checker.getTypeAtLocation(spread.expression);
      const kept = shape.filter((field) => type.getProperty(field.name));
      if (kept.length) shape = kept;
    }
  }
  // Diagnose the assertion before an identity claim on the result is lowered
  // through the internal array representation of a record.
  if (shape && !freshResult) {
    const check = (value: ts.Expression) => {
      const cast = strip(value);
      if (
        !ts.isAsExpression(cast) ||
        checker.getTypeAtLocation(cast.expression) === checker.getTypeFromTypeNode(cast.type)
      )
        return;
      const symbol = ts.isIdentifier(cast.expression) && checker.getSymbolAtLocation(cast.expression);
      const declared = symbol ? checker.getTypeOfSymbol(symbol) : checker.getTypeAtLocation(cast.expression);
      if (declared.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))
        fail(
          cast,
          'An assertion cannot establish the fields of an unknown result. Test the value and its fields before returning a record',
        );
    };
    const visit = (part: ts.Node): void => {
      if (ts.isReturnStatement(part) && part.expression) check(part.expression);
      else if (!ts.isFunctionLike(part)) ts.forEachChild(part, visit);
    };
    const { body } = node as ts.FunctionLikeDeclaration;
    if (body) {
      if (ts.isBlock(body)) visit(body);
      else check(body);
    }
  }
  return shape && { sort: elementFields(shape, element), ...(optional && { optional }) };
}

// A dictionary type promises no particular keys. Keep the keys that every return actually creates.
function indexedLiteral(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  if (!(result.flags & ts.TypeFlags.Object) || result.getProperties().length) return;
  const index = checker.getIndexInfoOfType(result, ts.IndexKind.String);
  if (!index?.isReadonly) return;
  const flags = index.type.flags;
  const sort =
    flags & ts.TypeFlags.String
      ? 'string'
      : flags & ts.TypeFlags.Number
        ? policy.defaultSort
        : flags & ts.TypeFlags.Boolean
          ? 'boolean'
          : flags & ts.TypeFlags.BigInt
            ? 'bigint'
            : undefined;
  if (!sort) return;
  const keys: string[] = [];
  const fixed = returnsLiterals(node, (literal) => {
    const names = [];
    for (const field of literal.properties) {
      if (
        !(ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) ||
        !ts.isIdentifier(field.name) ||
        field.name.text === '__proto__' ||
        field.name.text !== field.name.getText()
      )
        return false;
      names.push(field.name.text);
    }
    if (!keys.length) keys.push(...names);
    return names.length > 0 && names.length === keys.length && names.every((name, i) => name === keys[i]);
  });
  if (fixed && keys.length) return keys.map((name) => ({ name, sort }));
}

function freshScalars(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  nullableResult = false,
): 'inputs' | 'expressions' | undefined {
  // An object made from scalar parameters at the return cannot be an object modified elsewhere.
  let parametersOnly = true;
  const scalarResult = returnsLiterals(
    node,
    (literal) =>
      literal.properties.every((field) => {
        if (
          !(ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) ||
          !ts.isIdentifier(field.name)
        )
          return false;
        const value = ts.isPropertyAssignment(field) ? strip(field.initializer) : field.name;
        const expected = checker.getPropertyOfType(result, field.name.text);
        if (!expected) return false;
        const actual = checker.getTypeAtLocation(value);
        if (!(actual.flags & primitive) || !checker.isTypeAssignableTo(actual, checker.getTypeOfSymbol(expected)))
          return false;
        const declaration = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
        if (!declaration || !ts.isParameter(declaration) || declaration.parent !== node) parametersOnly = false;
        return true;
      }),
    nullableResult,
  );
  return scalarResult ? (parametersOnly && !nullableResult ? 'inputs' : 'expressions') : undefined;
}

/** Whether every return of a function gives an object literal. */
export function returnsLiterals(
  node: ts.SignatureDeclaration,
  accepts?: (value: ts.ObjectLiteralExpression) => boolean,
  nullableResult = false,
): boolean {
  const { body } = node as ts.FunctionLikeDeclaration;
  const literal = (value?: ts.Expression): boolean => {
    const expression = value && strip(value);
    if (nullableResult && expression) {
      if (expression.kind === ts.SyntaxKind.NullKeyword) return true;
      if (ts.isConditionalExpression(expression)) return literal(expression.whenTrue) && literal(expression.whenFalse);
    }
    return !!expression && ts.isObjectLiteralExpression(expression) && (!accepts || accepts(expression));
  };
  const other = (part: ts.Node): boolean =>
    ts.isReturnStatement(part) ? !literal(part.expression) : !ts.isFunctionLike(part) && !!ts.forEachChild(part, other);
  return !!body && (ts.isBlock(body) ? !other(body) : literal(body));
}

/** Whether every return gives an object literal with literals for the objects in it, so that no other code has them. */
export function returnsNewObjects(node: ts.FunctionLikeDeclaration, type: ts.Type, checker: ts.TypeChecker): boolean {
  const plain = (of: ts.Type): boolean => (of.isUnion() ? of.types.every(plain) : !!(of.flags & primitive));
  const isNew = (given: ts.Expression, wanted: ts.Type): boolean => {
    const value = unwrap(given);
    if (plain(wanted) || plain(checker.getTypeAtLocation(value))) return true;
    return (
      ts.isObjectLiteralExpression(value) &&
      value.properties.every((p) => {
        if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) || ts.isComputedPropertyName(p.name))
          return false;
        const field = checker.getPropertyOfType(checker.getNonNullableType(wanted), p.name.text);
        return !!field && isNew(ts.isPropertyAssignment(p) ? p.initializer : p.name, checker.getTypeOfSymbol(field));
      })
    );
  };
  const returns = (part: ts.Node): boolean =>
    ts.isReturnStatement(part)
      ? !!part.expression && isNew(part.expression, type)
      : ts.isFunctionLike(part) || ts.forEachChild(part, (child) => !returns(child)) !== true;
  const { body } = node;
  return !!body && (ts.isBlock(body) ? returns(body) : isNew(body, type));
}

/**
 * Whether a function gives an object that `recordResult` reads: one of a named type, or one that it does not always make
 * with a literal. An isolated function needs mixed mode for it, because the object is an element of an array.
 */
export function givesNamedObject(node: ts.SignatureDeclaration, checker: ts.TypeChecker): boolean {
  let type = resultType(node, checker);
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  if (type && ts.isUnionTypeNode(type) && nilOf(checker.getTypeFromTypeNode(type)).null) {
    const object = presentType(type, checker);
    if (object && ts.isTypeLiteralNode(object)) return true;
    type = object;
  }
  if (type && ts.isTypeLiteralNode(type)) return !returnsLiterals(node);
  if (!type || !ts.isTypeReferenceNode(type)) return false;
  const symbol = checker.getTypeFromTypeNode(type).getSymbol();
  return (
    !!symbol &&
    !!(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral)) &&
    !symbol.declarations!.some((d) => platformFile(d.getSourceFile()))
  );
}

type ObjectResult = NonNullable<Fn['object']>;

/** Whether a field is an array or an object with one. A member of a tagged union has none. */
const hasArray = (field: Shape[number]) => inputsOf('', [field]).some(({ sort }) => isArray(sort));

/** The paths to the arrays in an object whose types let a caller change them. */
const changeable = (checker: ts.TypeChecker, type: ts.Type, shape: Shape, path = ''): string[] =>
  shape.filter(hasArray).flatMap(({ name, sort, array }) => {
    const own = checker.getNonNullableType(checker.getTypeOfSymbol(type.getProperty(name)!));
    if (!array) return changeable(checker, own, sort as Shape, `${path}.${name}`);
    return own.symbol.name === 'ReadonlyArray' ? [] : [`${path}.${name}`];
  });

/** The keys tested in postconditions on a union of fresh object literals. No field values are assumed. */
function literalKeys(node: ts.SignatureDeclaration, type: ts.Type, checker: ts.TypeChecker): ObjectResult | undefined {
  if (
    !ts.isFunctionDeclaration(node) ||
    !node.body ||
    !type.isUnion() ||
    !type.types.every((t) => t.flags & ts.TypeFlags.Object)
  )
    return;
  const keys = new Set<string>();
  function visit(part: ts.Node) {
    if (
      ts.isBinaryExpression(part) &&
      part.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      ts.isIdentifier(part.right) &&
      isResult(part.right, checker) &&
      ts.isStringLiteral(part.left) &&
      !(part.left.text in Object.prototype)
    )
      keys.add(part.left.text);
    ts.forEachChild(part, visit);
  }
  visit(node.body);
  if (!keys.size) return;
  const literal = (value: ts.Expression): boolean => {
    const expr = strip(value);
    return ts.isConditionalExpression(expr)
      ? literal(expr.whenTrue) && literal(expr.whenFalse)
      : ts.isObjectLiteralExpression(expr) &&
          expr.properties.every(
            (field) =>
              (ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) &&
              ts.isIdentifier(field.name) &&
              field.name.text !== '__proto__',
          );
  };
  if (!returnsOnly(node.body, literal)) return;
  return { keys: [...keys], sort: [...keys].map((_, i) => ({ name: '@has' + i, sort: 'boolean' })) };
}

/**
 * The type of a result that is one object, for a type that admits null, is an array with a fixed length or has an array
 * that the contract of the function reads. Other results are elements of an array, which keep their identity. See
 * `recordResult`. `claimed` asks what the type would be with a contract that reads an array.
 */
export function objectResult(
  node: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
  claimed = givesArrays(node, checker),
): ObjectResult | undefined {
  const type = node.type ?? commentReturnType(node);
  if (!type) {
    const pair = inferredPair(node, checker, policy);
    return pair && { sort: pair };
  }
  if (type.kind === ts.SyntaxKind.AnyKeyword) {
    let found = false;
    const empty = returnsLiterals(node, (literal) => {
      found = true;
      return !literal.properties.length;
    });
    if (found && empty) return { sort: [] };
  }
  const whole = checker.getTypeFromTypeNode(type);
  if (whole.flags & ts.TypeFlags.TypeParameter && ts.isFunctionDeclaration(node) && node.body) {
    const constraint = node.typeParameters?.find((t) => checker.getTypeAtLocation(t.name) === whole)?.constraint;
    let made = false;
    const fresh = returnsOnly(node.body, (value) => {
      made = true;
      return (
        ts.isAsExpression(value) &&
        checker.getTypeFromTypeNode(value.type) === whole &&
        ts.isObjectLiteralExpression(value.expression)
      );
    });
    // A cast cannot establish extra fields or stronger types of a particular instantiation.
    if (constraint && fresh && made) {
      const fields = jsdocFields(aliased(constraint, checker) ?? constraint, policy.defaultSort);
      if (fields) return { sort: fields };
    }
  }
  const keys = literalKeys(node, whole, checker);
  if (keys) return keys;
  const nil = nilOf(whole);
  const missing = nil.null || nil.undefined;
  const own = missing ? presentType(type, checker) : type;
  const freshResult =
    nil.null && own ? freshScalars(node, checker.getNonNullableType(whole), checker, true) : undefined;
  const reads = { ...reading(), ...withUnions(checker, policy), freshResult };
  const either = objectUnion(type, checker, policy, reads);
  if (either) return either;
  // A union has several present members, so presentType cannot select one.
  // Keep the identity of a possibly absent array element in recordResult.
  const tagged =
    missing && !own && (nil.null || !givesElement(node, checker))
      ? taggedShape(type, checker, policy, true)
      : undefined;
  const single =
    tagged ??
    pairShape(own, checker, policy, true) ??
    (nil.null ? presentRecordShape(own, checker, policy, reads) : undefined);
  if (single)
    return {
      sort: single,
      ...(checker.isTupleType(checker.getNonNullableType(whole)) &&
        single.some((f) => f.array) && { made: changeable(checker, checker.getNonNullableType(whole), single) }),
      ...(missing && { nil: nullable('boolean', nil) as Nullable }),
    };
  if (missing || !claimed || !arrayKeys(whole, checker).size || schemaElement(type, checker, policy)) return;
  const sort = recordShape(type, checker, policy, { ...reads, arrays: true });
  if (!sort || !inputsOf('', sort).some((input) => isArray(input.sort)) || givesElement(node, checker)) return;
  return { sort, made: changeable(checker, whole, sort) };
}

/**
 * The result type that TypeScript infers for arrays with a fixed length, as in `return [x, 0] as const`. Every return
 * needs the same length and the same sort at each index. The literal values in such a type are no claim of the function.
 */
function inferredPair(node: ts.SignatureDeclaration, checker: ts.TypeChecker, policy: Policy): Shape | undefined {
  const signature = checker.getSignatureFromDeclaration(node);
  const result = signature && checker.getReturnTypeOfSignature(signature);
  if (!result) return;
  const rows = (result.isUnion() ? result.types : [result]).map((type) => {
    if (!checker.isTupleType(type)) return [];
    const { target } = type as ts.TupleTypeReference;
    return target.fixedLength &&
      target.minLength === target.fixedLength &&
      !(target.combinedFlags & ts.ElementFlags.Variable)
      ? checker.getTypeArguments(type as ts.TypeReference)
      : [];
  });
  const [first] = rows;
  if (!first?.length || rows.some(({ length }) => length !== first.length)) return;
  const sortOf = (type: ts.Type) =>
    scalarSort(checker.getBaseTypeOfLiteralType(type), node, undefined, checker, policy, true);
  const sorts = first.map(sortOf);
  if (rows.some((row) => row.some((type, i) => sortOf(type) !== sorts[i]))) return;
  return sorts.map((sort, i) => ({ name: String(i), sort }));
}

/** Why a JSDoc function cannot return a new object. */
export const literalProblem = (node: ts.SignatureDeclaration, checker: ts.TypeChecker, policy: Policy) =>
  objectResult(node, checker, { ...policy, mixed: true }, true)
    ? 'This object result is unsupported unless the contract reads an array in it, such as result.rows.length'
    : literalResult;

/** The scalars of such a result, by the paths to them. */
export const resultFields = (object: ObjectResult): NonNullable<Fn['fields']> =>
  objectLeaves('', object)
    .filter(({ name, sort }) => name && !isArray(sort))
    .map(({ name, sort }) => ({ name: name.slice(1), sort }));

/** The way to the fields of an object that has a name of its own. */
export function objectNamed(
  lowering: Lowering,
  name: string,
  { sort, nil, kinds, made, keys }: ObjectResult,
  scope: Scope,
): RecordPath {
  for (const field of objectLeaves(name, { sort, ...(nil && { nil }), ...(kinds && { kinds }) })) {
    scope.set(field.name, field.sort);
    const array = arrayName(field.name);
    if (made?.includes(array.slice(name.length))) lowering.newArrays.add(field.name);
    if (field.when?.tag === presenceOf(array)) lowering.admit(array, field.when.sort as Nullable, scope);
  }
  if (keys) return { name, sort: [], literalKeys: keys };
  return { name, sort, ...(nil && { nil }) };
}

function singleRecord(lowering: Lowering, call: ts.CallExpression) {
  const result = lowering.signatureOf(call.expression)?.fn.recordResult;
  return !!result && !result.array && !result.optional && !lowering.chains(call);
}

/** A name for the object that a call gives in `f(x) ?? y` or `f(x) && y`, which run the call first. */
function leftCall(lowering: Lowering, given: ts.Expression, scope: Scope): Stmt[] {
  const choice = choiceOf(given);
  const left = choice?.op && strip(choice.test);
  return left ? nameLeft(lowering, left, scope) : [];
}
function nameLeft(lowering: Lowering, left: ts.Expression, scope: Scope): Stmt[] {
  if (lowering.parts.has(left) || !ts.isCallExpression(left) || lowering.chains(left)) return [];
  const name = hidden(lowering, 'part');
  const called = created(lowering, left, name, scope);
  if (!called) return [];
  lowering.parts.set(left, { name, records: called.path });
  return called.made;
}

/** The values of an object, or of null or undefined: whether there is one, if it can be missing, and its fields. */
function objectValues(
  lowering: Lowering,
  given: ts.Expression,
  object: ObjectResult,
  scope: Scope,
): { made: Stmt[]; values: Expr[] } {
  const node = strip(given);
  const loc = location(node);
  const made = leftCall(lowering, node, scope);
  const unread: Expr[] = [];
  const named = lowering.parts.has(node);
  const called =
    ts.isCallExpression(node) && !named ? created(lowering, node, hidden(lowering, 'part'), scope) : undefined;
  if (called) made.push(...called.made);
  const { nil } = object;
  const values = nil
    ? nullableArgument(
        lowering,
        node,
        { name: '', sort: object.sort, nil },
        scope,
        executable,
        unread,
        loc,
        called?.path,
      )
    : recordArgument(lowering, node, object.sort, scope, executable, undefined, unread, called?.path);
  if (!nil && called?.path.nil) fail(node, canBe(node.getText(), called.path.nil));
  return { made: [...made, ...unread.map((expr): Stmt => ({ kind: 'const', name: '#checked', expr, loc }))], values };
}

/**
 * `const p: P | null = test ? { x } : null`. Undefined for a type without null and undefined, and for a value without an
 * object literal and null, which the other rules for locals lower.
 */
export function objectLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, policy } = lowering;
  const type = d.type ?? commentType(d);
  const makes = (given: ts.Expression): boolean => {
    const node = strip(given);
    const choice = choiceOf(node);
    if (choice) return makes(choice.yes) || makes(choice.no);
    return ts.isObjectLiteralExpression(node) || node.kind === ts.SyntaxKind.NullKeyword;
  };
  if (!ts.isIdentifier(d.name)) return;
  const choice = choiceOf(d.initializer!);
  // A name or undefined. Use the existing fields of the parameter when
  // TypeScript infers the type of the constant.
  const arm =
    choice &&
    !choice.op &&
    ts.isIdentifier(choice.test) &&
    (isUndefined(lowering, choice.no, scope)
      ? choice.yes
      : isUndefined(lowering, choice.yes, scope)
        ? choice.no
        : undefined);
  if (!(type && makes(d.initializer!)) && !arm) return;
  const inferred = arm && ts.isIdentifier(arm) && lowering.recordParams.get(checker.getSymbolAtLocation(arm)!);
  const source =
    inferred && !inferred.array && !inferred.index && typeof inferred.sort !== 'string' && !inferred.sort.some(hasArray)
      ? inferred.sort
      : undefined;
  if (!type && !source) return;
  const actual = type ? checker.getTypeFromTypeNode(type) : checker.getTypeAtLocation(d);
  const own = nilOf(actual);
  if (!(own.null || own.undefined) || (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
  const sort = type ? recordShape(presentType(type, checker), checker, policy) : source;
  if (!sort) return;
  const object: ObjectResult = { sort, nil: nullable('boolean', own) as Nullable };
  const { made, values } = objectValues(lowering, d.initializer!, object, scope);
  checkFields(checker, d.initializer!, actual);
  const loc = location(d);
  const name = lowering.introduce(d.name, scope);
  lowering.recordParams.set(checker.getSymbolAtLocation(d.name)!, objectNamed(lowering, name, object, scope));
  return [
    ...made,
    ...objectLeaves(name, object).map((field, i): Stmt => ({ kind: 'const', name: field.name, expr: values[i]!, loc })),
  ];
}

// A comment cast on Array.map is justified only by a checked, dense numeric tuple of the same length.
export function tupleMapCast(node: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  const body = node.body;
  if (!body || !ts.isBlock(body) || !body.statements.length) return;
  const statement = body.statements.at(-1)!;
  const cast = ts.isReturnStatement(statement) && statement.expression;
  if (!cast || !ts.isParenthesizedExpression(cast) || !ts.getJSDocTypeTag(cast)) return;
  const call = cast.expression;
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    call.typeArguments ||
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.questionDotToken ||
    call.expression.name.text !== 'map' ||
    !builtIn(checker.getResolvedSignature(call)?.declaration)
  )
    return;
  const receiver = call.expression.expression;
  if (!ts.isIdentifier(receiver)) return;
  const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
  if (!declaration || !ts.isParameter(declaration) || declaration.parent !== node) return;
  const tuple = (type: ts.TypeNode | undefined) =>
    type && ts.isTupleTypeNode(type) && type.elements.every((t) => t.kind === ts.SyntaxKind.NumberKeyword)
      ? type.elements.length
      : undefined;
  const width = tuple(commentReturnType(node));
  if (!width || tuple(commentType(declaration)) !== width || tuple(ts.getJSDocType(cast)) !== width) return;
  const arrow = call.arguments[0];
  if (
    call.arguments.length !== 1 ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers ||
    arrow.parameters.length !== 1 ||
    ts.isBlock(arrow.body)
  )
    return;
  const [param] = arrow.parameters;
  if (!param || param.dotDotDotToken || param.initializer || !ts.isIdentifier(param.name) || commentType(param)) return;
  const symbol = checker.getSymbolAtLocation(param.name);
  if (symbol) return { cast, receiver, symbol, body: arrow.body };
}

/** Return an object, or null or undefined. */
export function returnedObject(lowering: Lowering, value: ts.Expression, scope: Scope, object: ObjectResult): Stmt[] {
  const { checker } = lowering;
  const mappedTuple = tupleMapCast(lowering.declaration, checker);
  if (mappedTuple?.cast === value) {
    const source = recordPath(lowering, mappedTuple.receiver, scope, executable);
    if (!source || !isPair(source.sort) || source.nil || source.array || source.sort.length !== object.sort.length)
      return fail(value, 'Expected a numeric tuple parameter of the result length');
    const loc = location(value);
    const fields = source.sort.map((cell, i) => {
      const desired = object.sort[i]!.sort;
      if ((cell.sort !== 'float64' && cell.sort !== 'number') || (desired !== 'float64' && desired !== 'number'))
        return fail(value, 'Expected a numeric tuple');
      const callbackLocals = new Map([
        [mappedTuple.symbol, { sort: cell.sort, expr: read(source.name + '.' + cell.name, undefined, loc) } as const],
      ]);
      return convert(
        lowering.expression(mappedTuple.body, scope, {
          ...executable,
          inCallback: true,
          quantified: true,
          callbackLocals,
        }),
        desired,
        mappedTuple.body,
      );
    });
    return [{ kind: 'return', expr: { kind: 'literal', value: true, loc }, fields, loc }];
  }
  let given = value;
  while (ts.isParenthesizedExpression(given) || (ts.isAsExpression(given) && ts.isConstTypeReference(given.type)))
    given = given.expression;
  const lower = (value: ts.Expression, inner: Scope) => returnedObject(lowering, value, inner, object);
  const before = leftCall(lowering, given, scope);
  const arms = returnedArms(lowering, given, scope, lower);
  if (arms) return [...before, ...arms];
  const loc = location(given);
  const type = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(lowering.declaration)!);
  if (
    type.flags & ts.TypeFlags.TypeParameter &&
    ts.isAsExpression(given) &&
    ts.isObjectLiteralExpression(given.expression)
  )
    given = given.expression;
  if (object.keys) {
    if (!ts.isObjectLiteralExpression(given)) return fail(given, 'Expected a fresh object literal');
    const { made } = objectValues(lowering, given, { sort: [] }, scope);
    const names = new Set(dataFields(given).map(([name]) => name));
    const fields = object.keys.map((key): Expr => ({ kind: 'literal', value: names.has(key), loc }));
    return [...made, { kind: 'return', loc, expr: { kind: 'literal', value: true, loc }, fields }];
  }
  const arrays: Early[] = [];
  const named = namedArrays(lowering, given, object, scope, type, arrays);
  const { made, values } = objectValues(lowering, given, object, scope);
  checkFields(checker, given, type);
  const fields = objectLeaves('', object).map(({ name, sort }, i): Expr => {
    const value = values[i]!;
    if (!isArray(sort)) return value;
    const array = asArray(value);
    if (object.made?.includes(arrayName(name)) && !isNewArray(lowering, array))
      fail(given, sharedField(arrayName(name).slice(1), strip(given)));
    return array;
  });
  const expr: Expr = object.nil ? fields.shift()! : { kind: 'literal', value: true, loc };
  const after: Stmt[] = [...made, { kind: 'return', loc, expr, fields }];
  checkEarly(arrays, given, [...statements(after)].flatMap(expressions));
  return [...before, ...named, ...after];
}

/** The array that an argument names, or a choice of two. */
const asArray = (e: Expr): Expr =>
  e.kind === 'var'
    ? { ...e, kind: 'array' }
    : e.kind === 'conditional'
      ? { ...e, yes: asArray(e.yes), else: asArray(e.else) }
      : e;

const sharedField = (name: string, whole?: ts.Expression) => {
  const object = whole && (ts.isIdentifier(whole) ? whole.text : 'p');
  const copy =
    !whole || ts.isObjectLiteralExpression(whole)
      ? `Return a copy, as in ${name.split('.').at(-1)}: xs.slice()`
      : `Return a new object that holds a copy, such as ${object}.${name}.slice()`;
  return `A caller can change the array in ${name}, but this function may not have made it. ${copy}, or declare the field as a readonly array`;
};

/** Names for the arrays that a returned literal holds, such as `rows.slice(0, size)` or `[]`. */
function namedArrays(
  lowering: Lowering,
  given: ts.Expression,
  { sort: shape, made: own }: ObjectResult,
  scope: Scope,
  type: ts.Type,
  early: Early[],
  path = '',
): Stmt[] {
  const { checker } = lowering;
  const literal = strip(given);
  if (!ts.isObjectLiteralExpression(literal)) return [];
  return dataFields(literal).flatMap(([key, value]) => {
    const field = shape.find(({ name }) => name === key);
    if (!field || !hasArray(field) || lowering.parts.has(value)) return [];
    const at = `${path}.${key}`;
    const wanted = checker.getNonNullableType(checker.getTypeOfSymbol(type.getProperty(key)!));
    if (!field.array)
      return namedArrays(lowering, value, { sort: field.sort as Shape, made: own }, scope, wanted, early, at);
    const node = strip(value);
    const isNew = own?.includes(at);
    const name = hidden(lowering, 'part');
    const made: Stmt[] = [];
    const naming = chained(lowering, scope, made);
    const { sort, nil } = field;
    const of: Elements =
      typeof sort === 'string'
        ? { scalar: arrayOf(sort as Exclude<typeof sort, 'unknown' | 'object'>) }
        : { shape: sort };
    let records: RecordPath | undefined;
    if (nil) {
      if (node.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, node, scope)) return [];
      if (isNew) fail(value, `Declare ${key} as a readonly array, because it can be missing`);
      made.push(...missingArray(lowering, value, name, of, nil, scope, true));
      lowering.admit(name, nil, scope);
      if (typeof sort !== 'string') records = { name, sort, array: true };
    } else if ('scalar' in of) {
      const array = arrayValue(lowering, value, scope, executable, of.scalar, true, naming);
      if (!array) return [];
      // A copy that only the checker makes is no new array. See `arrayValue`.
      if (isNew && array.expr.kind === 'iterate' && !ts.isCallExpression(node)) fail(value, sharedField(key));
      scope.set(name, array.sort);
      made.push({ kind: 'const', name, expr: array.expr, loc: location(value) });
    } else {
      const element = checker.getIndexTypeOfType(wanted, ts.IndexKind.Number);
      const source = created(lowering, value, name, scope, { sort: of.shape, ...(element && { type: element }) });
      made.push(...(source?.made ?? []));
      records = source?.path ?? recordPath(lowering, value, scope, executable);
      if (!records?.array) return [];
      if (!source) {
        const from = records;
        records = { ...from, name };
        for (const part of fieldArrays(name, from.sort as Shape)) {
          scope.set(part.name, part.sort);
          const array: Expr = { kind: 'array', name: from.name + part.name.slice(name.length), loc: location(value) };
          made.push({ kind: 'const', name: part.name, expr: array, loc: location(value) });
        }
      }
    }
    noteArrays(lowering, made);
    lowering.parts.set(value, { name: records ? firstField(records).name : name, ...(records && { records }) });
    early.push({
      node: value,
      name: records?.name ?? name,
      values: [...statements(made)].flatMap(expressions),
    });
    return made;
  });
}

/** `return` without a value, or the end of the function, for a result that can be undefined. */
export const noObject = ({ sort, nil }: ObjectResult, loc: Stmt['loc']): Stmt => ({
  kind: 'return',
  loc,
  expr: convert({ sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } }, nil!, undefined!),
  fields: leaves('', sort).map((field) => padding(field.sort, loc)),
});

/** What the elements of an array are: scalars, or objects with these fields. */
type Elements = { scalar: ArraySort } | { shape: Shape };

const arraysOf = (name: string, of: Elements) =>
  'shape' in of ? fieldArrays(name, of.shape) : [{ name, sort: of.scalar }];

/** The elements of an array that an expression names, makes by a call, or chooses. */
function elementsOf(lowering: Lowering, given: ts.Expression, scope: Scope): Elements | undefined {
  const node = plainName(given);
  const [yes, no] = ts.isConditionalExpression(node)
    ? [node.whenTrue, node.whenFalse]
    : ts.isBinaryExpression(node)
      ? [node.left, node.right]
      : [];
  if (yes && no) return elementsOf(lowering, yes, scope) ?? elementsOf(lowering, no, scope);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression, name } = node.expression;
    if (['filter', 'slice', 'toSorted'].includes(name.text)) return elementsOf(lowering, expression, scope);
  }
  const made = ts.isCallExpression(node) ? lowering.signatureOf(node.expression)?.fn : undefined;
  if (made?.recordResult?.array) return { shape: made.recordResult.sort };
  if (made?.arrayResult && !isGeneric(sortParts(elementSort(made.arrayResult)).base))
    return { scalar: made.arrayResult };
  const part = ts.isCallExpression(node) ? scope.get(lowering.parts.get(node)?.name ?? '') : undefined;
  if (isArray(part)) return { scalar: part };
  const symbol = ts.isIdentifier(node) && lowering.checker.getSymbolAtLocation(node);
  const path = symbol ? lowering.recordParams.get(symbol) : lowering.fieldArray(node);
  if (path?.array && typeof path.sort !== 'string') return { shape: path.sort };
  if (!symbol && !path) return;
  const sort = scope.get(lowering.nameOf(node));
  return isArray(sort) ? { scalar: sort } : undefined;
}

/**
 * Statements that give a name to an array that can be null or undefined: its elements, and whether there is one. The
 * elements of an array that is missing say nothing.
 */
function missingArray(
  lowering: Lowering,
  given: ts.Expression,
  name: string,
  of: Elements,
  nil: Nullable,
  scope: Scope,
  returning = false,
  inferred?: { path: RecordPath; made: Stmt[] },
): Stmt[] {
  const { checker } = lowering;
  const node = strip(given);
  const loc = location(node);
  const parts = arraysOf(name, of);
  for (const part of parts) scope.set(part.name, part.sort);
  const hold = (own: string, expr: Expr): Stmt => ({ kind: 'const', name: own, expr, loc });
  const whether = (value: Typed, at: ts.Node) => hold(presenceOf(name), convert(value, nil, at));
  const none = node.kind === ts.SyntaxKind.NullKeyword;
  if (none || isUndefined(lowering, node, scope)) return [...noElements(parts, loc), whether(nothing(none, loc), node)];
  // `xs?.map(f)` is `xs ? xs.map(f) : undefined`.
  const skipped = lowering.skipping(node);
  const choice = skipped ? { yes: node, no: undefined, op: undefined, test: undefined } : choiceOf(node);
  if (choice && (!choice.op || lowering.missing(choice.test))) {
    const test: Expr = { kind: 'var', name: hidden(lowering, 'test'), loc };
    const asked = skipped ? lowering.isThere(skipped.name, loc) : lowering.condition(choice.test!, scope, executable);
    const first = hold(test.name, asked);
    scope.set(test.name, 'boolean');
    const [yes, no] = [choice.yes, choice.no].map((value) => {
      const own = hidden(lowering, 'part');
      const inner = new Map(scope);
      const start: Stmt = {
        kind: 'let',
        name: presenceOf(own),
        expr: convert(nothing(sortParts(nil).null, loc), nil, node),
        loc,
      };
      const lower = () =>
        missingArray(
          lowering,
          value!,
          own,
          of,
          nil,
          inner,
          returning && !(choice.op === '&&' && value === choice.no),
          inferred,
        );
      const missed = (): Stmt[] => [
        ...noElements(arraysOf(own, of), loc),
        { kind: 'const', name: presenceOf(own), expr: convert(nothing(false, loc), nil, node), loc },
      ];
      const made = !value
        ? missed()
        : lowering.proved(value, () => (skipped ? lowering.chain(skipped.name, skipped.link, lower) : lower()));
      // The value is read after the arm.
      return {
        own,
        start,
        made: made.map((s) => (s.kind === 'const' && s.name === start.name ? { ...s, kind: 'assign' } : s)),
      };
    }) as [Arm, Arm];
    const pick = (a: Expr, b: Expr): Expr => ({ kind: 'conditional', test, yes: a, else: b, loc });
    const [a, b] = [arraysOf(yes.own, of), arraysOf(no.own, of)];
    const array = (own: string): Expr => ({ kind: 'array', name: own, loc });
    const there = (own: string): Expr => ({ kind: 'var', name: presenceOf(own), loc });
    return [
      first,
      yes.start,
      no.start,
      { kind: 'if', test, yes: yes.made, else: no.made, loc },
      ...parts.map((part, i) => hold(part.name, pick(array(a[i]!.name), array(b[i]!.name)))),
      hold(presenceOf(name), pick(there(yes.own), there(no.own))),
    ];
  }
  const made: Stmt[] = [];
  let from = lowering.missing(node);
  const nilOfCall = ts.isCallExpression(node) ? lowering.signatureOf(node.expression)?.fn.missing : undefined;
  if (nilOfCall) {
    from = hidden(lowering, 'made');
    const { expr } = lowering.expression(node, scope, executable, { bind: from, array: true });
    made.push(hold(from, expr));
    for (const part of arraysOf(from, of)) scope.set(part.name, part.sort);
    lowering.admit(from, nilOfCall, scope);
  }
  const before: Stmt[] = [];
  const copied = (): Expr[] => {
    if (from) return arraysOf(from, of).map((part) => ({ kind: 'array', name: part.name, loc }));
    if ('scalar' in of) {
      const array = arrayValue(
        lowering,
        node,
        scope,
        executable,
        of.scalar,
        returning,
        chained(lowering, scope, before),
      );
      return array
        ? [array.expr]
        : fail(node, 'Expected an array binding, a dense literal, map, filter, slice or an array-returning call');
    }
    if (ts.isArrayLiteralExpression(node) && !node.elements.length)
      return parts.map(({ sort }) => ({ kind: 'elements', values: [], sort, loc }));
    const own = inferred ?? created(lowering, node, hidden(lowering, 'part'), scope);
    before.push(...(own?.made ?? []));
    const path = own?.path ?? recordPath(lowering, node, scope, executable);
    if (!path?.array)
      return fail(node, 'Expected an array of objects by name, filter or slice on one, a call that returns one, or []');
    checkFields(checker, node, checker.getContextualType(node) ?? checker.getTypeAtLocation(node), true);
    return arraysFor(lowering, node, path, of.shape, () => fail(node, 'Expected two arrays of the same objects'));
  };
  const values = from ? lowering.where(from, copied) : copied();
  if (from && nilOfCall === undefined) {
    const own = elementsOf(lowering, node, scope);
    if (!own || JSON.stringify(own) !== JSON.stringify(of))
      fail(node, 'Expected two arrays with elements of the same type');
  }
  if (returning) {
    noteArrays(lowering, [...made, ...before]);
    if (!values.every((expr) => isNewArray(lowering, expr))) refuseSharedArray(lowering, node);
  }
  const there: Typed = from
    ? lowering.presence(from, loc)
    : { sort: 'boolean', expr: { kind: 'literal', value: true, loc } };
  const { expr } = narrowTo(there, nil, `${node.getText()} can be null or undefined`);
  return [...made, ...before, ...parts.map((part, i) => hold(part.name, values[i]!)), hold(presenceOf(name), expr)];
}

type Arm = { own: string; start: Stmt; made: Stmt[] };

const nothing = (none: boolean, loc: Stmt['loc']): Typed => ({
  sort: none ? 'null' : 'undefined',
  expr: { kind: 'literal', value: none ? null : undefined, loc },
});
const noElements = (parts: { name: string; sort: ArraySort }[], loc: Stmt['loc']): Stmt[] =>
  parts.map(({ name, sort }) => ({ kind: 'const', name, expr: { kind: 'elements', values: [], sort, loc }, loc }));

const resultElements = ({ arrayResult, recordResult }: Fn): Elements =>
  recordResult ? { shape: recordResult.sort } : { scalar: arrayResult! };

/** The return of an array under this name, and of whether there is one. */
const returnedArray = (fn: Fn, name: string, loc: Stmt['loc']): Stmt => {
  const arrays = arraysOf(name, resultElements(fn)).map((part): Expr => ({ kind: 'array', name: part.name, loc }));
  const there: Expr = { kind: 'var', name: presenceOf(name), loc };
  return fn.arrayResult
    ? { kind: 'return', expr: arrays[0]!, fields: [there], loc }
    : {
        kind: 'return',
        expr: { kind: 'length', name: (arrays[0] as { name: string }).name, loc },
        fields: [...arrays, there],
        loc,
      };
};

/** Return an array, or null or undefined. */
export function returnedMissing(lowering: Lowering, given: ts.Expression, scope: Scope): Stmt[] {
  const { fn } = lowering;
  const name = hidden(lowering, 'returned');
  return [
    ...missingArray(lowering, given, name, resultElements(fn), fn.missing!, scope, true),
    returnedArray(fn, name, location(given)),
  ];
}

/** `return` without a value, or the end of the function, for an array result that can be undefined. */
export function noArray(fn: Fn, loc: Stmt['loc']): Stmt {
  const none = arraysOf('', resultElements(fn)).map(({ sort }): Expr => ({ kind: 'elements', values: [], sort, loc }));
  const missing = convert(nothing(false, loc), fn.missing!, undefined!);
  return fn.arrayResult
    ? { kind: 'return', expr: none[0]!, fields: [missing], loc }
    : { kind: 'return', expr: { kind: 'literal', value: 0, loc }, fields: [...none, missing], loc };
}

/** The scalars that an array has, by its type. */
function scalarElements({ checker, policy }: Lowering, d: ts.Node, type: ts.Type): Elements | undefined {
  const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (!element || isObject(checker.getNonNullableType(element), checker)) return;
  const sort = scalarSort(checker.getBaseTypeOfLiteralType(element), d, undefined, checker, policy, true);
  return sort === 'unknown' || sort === 'object' ? undefined : { scalar: arrayOf(sort) };
}

// Infer the fields of an optional map from its callback, just as for a plain
// map. Keep the statements with the inferred shape so they run only once,
// in the arm where the source exists, including checks of other arrays.
function optionalRecords(lowering: Lowering, given: ts.Expression, scope: Scope) {
  const node = strip(given);
  const skip = skippedArray(lowering, node);
  if (!skip) return;
  let path: RecordPath | undefined;
  const made = lowering.proved(node, () =>
    lowering.chain(skip.name, skip.link, () => {
      const own = created(lowering, node, hidden(lowering, 'part'), new Map(scope));
      path = own?.path;
      return own?.made ?? [];
    }),
  );
  return path?.array && typeof path.sort !== 'string' ? { path, made, shape: path.sort } : undefined;
}

/** A local for an array that can be null or undefined. Undefined for any other value. */
export function missingLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, policy } = lowering;
  if (!lowering.nullable || !ts.isIdentifier(d.name)) return;
  // `recordLocal` proves that a parse result has data.
  if (d.initializer && lowering.fieldPath(d.initializer)?.when) return;
  const note = d.type ?? commentType(d);
  const type = note ? checker.getTypeFromTypeNode(note) : checker.getTypeAtLocation(d.initializer!);
  // A declaration without an initializer still starts as undefined, even with a definite assignment assertion.
  const nil = d.initializer ? nilOf(type) : { ...nilOf(type), undefined: true };
  if (!(nil.null || nil.undefined) || !checker.isArrayType(checker.getNonNullableType(type))) return;
  // A nullable row is an element with an optional length. Keep its index and
  // presence tag in recordLocal instead of introducing a scalar array.
  if (d.initializer && ts.isElementAccessExpression(d.initializer) && ts.isIdentifier(d.initializer.expression)) {
    const symbol = checker.getSymbolAtLocation(d.initializer.expression);
    const parent = symbol && lowering.recordParams.get(symbol);
    if (parent?.array && typeof parent.sort !== 'string' && maybeOf(parent.sort)) return;
  }
  const present = presentType(note, checker);
  const shape = elementsShape(present, checker, policy);
  const scalar = shape ? undefined : arraySort(present, checker, policy, 'parameter');
  const known = shape
    ? { shape }
    : scalar
      ? { scalar }
      : (elementsOf(lowering, d.initializer!, scope) ?? scalarElements(lowering, d, checker.getNonNullableType(type)));
  const inferred = !known && !note ? optionalRecords(lowering, d.initializer!, scope) : undefined;
  const of = known ?? (inferred && { shape: inferred.shape });
  if (!of) {
    const init = plainName(d.initializer!);
    if (
      ts.isConditionalExpression(init) &&
      [init.whenTrue, init.whenFalse].some((arm) => isParse(plainName(arm), checker))
    )
      return fail(init, 'Store each parse result in a const inside its own branch before using the nullable array');
  }
  if (!of) return fail(d, 'Declare the type of this local, as in const xs: readonly number[] | null = …');
  const variable = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let && 'scalar' in of;
  if (!variable && (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    fail(d, 'Array locals must be const');
  const kind = variable ? 'let' : 'const';
  const name = '#local' + d.pos;
  const sort = nullable('boolean', nil) as Nullable;
  const made: Stmt[] = d.initializer
    ? missingArray(lowering, d.initializer, name, of, sort, scope, false, inferred)
    : [
        ...noElements(arraysOf(name, of), location(d)),
        {
          kind: 'const',
          name: presenceOf(name),
          expr: convert(nothing(false, location(d)), sort, d),
          loc: location(d),
        },
      ];
  const own = lowering.introduce(d.name, scope, true);
  const loc = location(d);
  const [from, to] = [arraysOf(name, of), arraysOf(own, of)];
  to.forEach((part, i) => {
    scope.set(part.name, part.sort);
    made.push({ kind, name: part.name, expr: { kind: 'array', name: from[i]!.name, loc }, loc });
  });
  made.push({ kind, name: presenceOf(own), expr: { kind: 'var', name: presenceOf(name), loc }, loc });
  if (variable) lowering.reboundArrays.add(own);
  lowering.admit(own, sort, scope);
  if ('shape' in of)
    lowering.recordParams.set(checker.getSymbolAtLocation(d.name)!, {
      name: own,
      sort: of.shape,
      array: true,
    });
  return made;
}

/** The inferred type of a returned element or list, from an array parameter or an object literal. */
function inferredResult(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): RecordResult | undefined {
  const { null: no, undefined: optional } = nilOf(result);
  const value = checker.getNonNullableType(result);
  const array = checker.isArrayType(value);
  const element = array ? checker.getTypeArguments(value as ts.TypeReference)[0] : value;
  if (no || (array && optional)) return;
  for (const param of node.parameters) {
    const type = parameterType(param, checker);
    const own = arrayType(type, checker)?.element;
    const sort = own && checker.getTypeFromTypeNode(own) === element && elementsShape(type, checker, policy);
    if (sort) return { sort, ...(array ? { array } : optional && { optional }) };
  }
  // Infer only a fresh object literal with plain scalar data properties. The
  // usual returned-record lowering checks the expressions of the callback.
  if (
    !array ||
    !element ||
    element.aliasSymbol ||
    !element.getSymbol()?.declarations?.some(ts.isObjectLiteralExpression)
  )
    return;
  const sort: Shape = [];
  for (const field of element.getProperties()) {
    const prop = field.valueDeclaration;
    if (
      !prop ||
      !(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) ||
      !ts.isIdentifier(prop.name) ||
      prop.name.text === '__proto__' ||
      field.flags & ts.SymbolFlags.Optional
    )
      return;
    const type = checker.getTypeOfSymbol(field);
    if (
      type !== checker.getStringType() &&
      type !== checker.getNumberType() &&
      type !== checker.getBooleanType() &&
      type !== checker.getBigIntType()
    )
      return;
    sort.push({ name: prop.name.text, sort: scalarSort(type, prop, undefined, checker, policy) });
  }
  if (sort.length) return { sort, array: true };
}

/** The way to the fields of a result that has this name. One element is the only one of an array. */
export function resultPath(
  name: string,
  { sort, array }: RecordResult,
  node: ts.Node,
  scope: Scope,
  claimable = () => false,
): RecordPath {
  for (const field of fieldArrays(name, sort)) scope.set(field.name, field.sort);
  if (array) return { name, sort, array };
  return { name: name + '[]', sort, index: { kind: 'literal', value: 0, loc: location(node) }, claimable };
}

/** Give the elements of an array at some of its positions a name. */
function picked(
  { name, sort }: RecordPath,
  to: string,
  node: ts.Node,
  scope: Scope,
  lowering: Lowering,
  choose: (all: string) => Expr,
  /** The shape of the elements that it picks, if those that can be null or undefined are not among them. */
  as = sort as Shape,
): Stmt[] {
  const loc = location(node);
  // The calls of a chain start at one place.
  const [all, at] = ['#all' + node.end, '#at' + node.end];
  const [element, position] = [lowering.freshCallbackBinding(), lowering.freshCallbackBinding()];
  const made: Stmt[] = [];
  const add = (own: string, elements: ArraySort, expr: Expr) => {
    scope.set(own, elements);
    made.push({ kind: 'const', name: own, expr, loc });
  };
  const body: Expr = { kind: 'var', name: position, loc };
  const first = firstField({ name, sort }).name;
  add(all, 'number[]', { kind: 'iterate', method: 'map', name: first, element, position, body, sort: 'number[]', loc });
  add(at, 'number[]', choose(all));
  for (const field of fieldArrays(to, as))
    add(field.name, field.sort, { kind: 'pick', name: name + field.name.slice(to.length), at, loc });
  return made;
}

// A nested object held in a local could change through another reference.
// No other statement can change a constant declared just before its return.
function returnedImmediately(value: ts.ObjectLiteralExpression) {
  const d = value.parent;
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    d.parent.declarations.length !== 1 ||
    !ts.isVariableStatement(d.parent.parent)
  )
    return false;
  const statement = d.parent.parent;
  const block = statement.parent;
  if (!ts.isBlock(block) || block.statements.at(-2) !== statement) return false;
  const last = block.statements.at(-1)!;
  return (
    ts.isReturnStatement(last) &&
    !!last.expression &&
    ts.isIdentifier(last.expression) &&
    last.expression.text === d.name.text
  );
}

/**
 * The value of `xs.filter(...)` or `xs.slice(...)`, or of a call that returns an element or an array of elements, under
 * a name. The methods run on the positions of the elements. The fields of the new array are those of the elements at
 * the positions that it keeps. `checked` says that each object is known to fit the declared type.
 */
function created(
  lowering: Lowering,
  node: ts.Expression,
  name: string,
  scope: Scope,
  declared?: Declared,
): { path: RecordPath; made: Stmt[]; checked?: true } | undefined {
  const call = strip(node);
  if (isChoice(lowering, call)) {
    const value = chosen(lowering, call, name, scope);
    return value?.source.records && { path: value.source.records, made: value.made };
  }
  // A read of a field still has to prove that there is an element.
  if (ts.isNonNullExpression(call)) return created(lowering, call.expression, name, scope, declared);
  const made: Stmt[] = [];
  const naming = chained(lowering, scope, made);
  if (ts.isObjectLiteralExpression(call)) {
    if (
      lowering.methods &&
      !(
        ts.isVariableDeclaration(call.parent) &&
        ts.isIdentifier(call.parent.name) &&
        ts.isVariableDeclarationList(call.parent.parent) &&
        call.parent.parent.flags & ts.NodeFlags.Const
      )
    )
      return;
    const style = unsupportedStyle(call, lowering.checker);
    if (style) fail(call, style);
    const { array: _, ...path } = listed(lowering, [call], call, name, scope, naming, made, declared);
    if (
      lowering.methods &&
      (typeof path.sort === 'string' ||
        path.sort.some(hasArray) ||
        (path.sort.some((f) => typeof f.sort !== 'string') && !returnedImmediately(call)))
    )
      fail(call, 'A local object in a method needs scalar fields');
    return { path: { ...path, name: name + '[]', index: { kind: 'literal', value: 0, loc: location(call) } }, made };
  }
  if (
    ts.isArrayLiteralExpression(call) &&
    (declared ?? (holdsObjects(lowering, call) || (!lowering.methods && listsRows(call))))
  )
    return { path: listed(lowering, call.elements, call, name, scope, naming, made, declared), made, checked: true };
  if (
    ts.isArrayLiteralExpression(call) &&
    ts.isVariableDeclaration(call.parent) &&
    call.elements.some((e) => ts.isArrayLiteralExpression(strip(e)))
  )
    fail(call, 'An array of arrays needs new rows of one length without spreads, as in [[a, b], [c, d]]');
  const parse = parsed(lowering, call, name, scope);
  if (parse) return parse;
  if (!ts.isCallExpression(call)) return;
  const target = lowering.signatureOf(call.expression);
  const { recordResult: result = lowering.methods?.linkedRecords?.(call), object: one, trusted } = target?.fn ?? {};
  if (result || one) {
    const { expr } = lowering.expression(call, scope, executable, { bind: name });
    made.push({ kind: 'const', name, expr, loc: location(call) });
    const { checker } = lowering;
    const claimable = () =>
      !trusted && !lowering.methods && !!objectResult(target!.declaration, checker, target!.policy, true);
    return {
      path: result ? resultPath(name, result, call, scope, claimable) : objectNamed(lowering, name, one!, scope),
      made,
    };
  }
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  const { expression, name: method } = call.expression;
  if (method.text === 'map' && holdsObjects(lowering, call)) {
    const mapCall = call as Parameters<typeof mapped>[1];
    const path = mapped(lowering, mapCall, name, scope, naming, made, declared);
    return path && { path, made, checked: true };
  }
  if (!['filter', 'slice', 'toSorted', 'sort'].includes(method.text)) return;
  let object = strip(expression);
  // Sorting the fresh spread copy changes no named array.
  if (method.text === 'sort') {
    if (
      !ts.isArrayLiteralExpression(object) ||
      object.elements.length !== 1 ||
      !ts.isSpreadElement(object.elements[0]!)
    )
      return;
    object = strip(object.elements[0].expression);
  }
  // An array without a name gets one.
  const source = created(lowering, object, hidden(lowering, 'part'), scope);
  const records = source?.path ?? (isPlainName(lowering, object) && recordPath(lowering, object, scope, executable));
  // `chained` gives a name to an array of scalars that a parse gives.
  if (!records || !records.array || typeof records.sort === 'string') return;
  if (lowering.chains(call)) fail(call, 'Optional chaining is unsupported');
  const own = records.sort as Shape;
  const sort = (method.text === 'filter' && dropsMissing(lowering, call) && maybeOf(own)?.sort) || own;
  const choose = (all: string) =>
    method.text === 'slice'
      ? sliced(lowering, call, all, scope, executable)
      : method.text === 'toSorted' || method.text === 'sort'
        ? sortedPositions(lowering, call as Parameters<typeof sortedPositions>[1], records, scope)
        : iterate(lowering, call, scope, executable, all, 'number[]', 'filter', undefined, records).expr;
  const chosenOnes = picked(records, name, call, scope, lowering, choose, sort);
  // Method projections use ES2022 library types, so toSorted can have no inferred result.
  // It only reorders references. Check the source elements against the declared result directly.
  const checked = method.text === 'toSorted' && lowering.methods && declared?.type;
  if (checked) checkFields(lowering.checker, object, checked, 'each');
  return {
    path: { name, sort, array: true },
    made: [...(source?.made ?? []), ...chosenOnes],
    ...(checked && { checked: true }),
  };
}

/** Whether an expression is a variable or an array in a field, as in `order.items`. */
const isPlainName = (lowering: Lowering, node: ts.Expression) =>
  ts.isIdentifier(node) ||
  !!lowering.fieldArray(node) ||
  // `this.items` in a method. The entries of a map, as in `[...map]`, are new objects at each place.
  (ts.isPropertyAccessExpression(node) && lowering.isName(node));

/**
 * A name of its own for a value without a name. A place in the source is not enough: a conditional and its last arm end
 * at one place, and a conditional and its test start at one place.
 */
const hidden = (lowering: Lowering, kind: string) => `#${kind}${lowering.freshCallbackBinding()}`;

/** `test ? xs.filter(...) : xs`, with a name for each array. Each arm runs only where the test leads to it. */
function chosen(
  lowering: Lowering,
  node: Choice,
  name: string,
  scope: Scope,
  target?: ArraySort,
): { source: Source; made: Stmt[] } | undefined {
  const { checker } = lowering;
  const values = (ts.isBinaryExpression(node) ? [node.left, node.right] : [node.whenTrue, node.whenFalse]).map(strip);
  if (!values.every((value) => isList(checker.getNonNullableType(checker.getTypeAtLocation(value)), checker))) return;
  const loc = location(node);
  // `xs?.map(f) ?? ys` is `xs ? xs.map(f) : ys`.
  const skipped = ts.isBinaryExpression(node) ? skippedArray(lowering, values[0]!) : undefined;
  const test: Expr = { kind: 'var', name: hidden(lowering, 'test'), loc };
  const made: Stmt[] = [
    {
      kind: 'const',
      name: test.name,
      expr: skipped
        ? lowering.isThere(skipped.name, loc)
        : lowering.condition(ts.isBinaryExpression(node) ? node.left : node.condition, scope, executable),
      loc,
    },
  ];
  scope.set(test.name, 'boolean');
  const isEmpty = (value: ts.Expression) => ts.isArrayLiteralExpression(value) && !value.elements.length;
  const arm = (value: ts.Expression, before: Stmt[], like?: Source): Source | undefined => {
    if (like?.records && isEmpty(value)) {
      const path = { ...like.records, name: hidden(lowering, 'part') };
      for (const { name: field, sort } of fieldArrays(path.name, path.sort as Shape)) {
        scope.set(field, sort);
        before.push({ kind: 'const', name: field, expr: { kind: 'elements', values: [], sort, loc }, loc });
      }
      return { name: firstField(path).name, records: path };
    }
    const records = isPlainName(lowering, value) ? recordPath(lowering, value, scope, executable) : undefined;
    if (records?.array) {
      if (lowering.mutable.has(records.name)) fail(value, 'A mutable local array cannot get another name');
      return { name: firstField(records).name, records };
    }
    return chained(lowering, scope, before)(value, target ?? (like && (scope.get(like.name) as ArraySort)));
  };
  const before: [Stmt[], Stmt[]] = [[], []];
  // An empty literal has the type of the other array.
  const first = isEmpty(values[0]!) ? 1 : 0;
  const proved = (at: 0 | 1, like?: Source) => {
    let source: Source | undefined;
    before[at] = lowering.proved(values[at]!, () => {
      const lower = () => arm(values[at]!, before[at], like);
      source = skipped && !at ? lowering.chain(skipped.name, skipped.link, lower) : lower();
      return before[at];
    });
    return source;
  };
  const known = proved(first);
  const other = known && proved(first ? 0 : 1, known);
  if (!other) return;
  const [yes, no] = first ? [other, known] : [known, other];
  made.push({ kind: 'if', test, yes: before[0], else: before[1], loc });
  const add = (own: string, sort: ArraySort, a: string, b: string) => {
    if (scope.get(a) !== sort || scope.get(b) !== sort)
      fail(node, 'Expected two arrays with elements of the same type');
    scope.set(own, sort);
    const [left, right] = [a, b].map((array): Expr => ({ kind: 'array', name: array, loc }));
    made.push({ kind: 'const', name: own, expr: { kind: 'conditional', test, yes: left!, else: right!, loc }, loc });
  };
  if (!yes.records || !no.records) {
    add(name, scope.get(yes.name) as ArraySort, yes.name, no.name);
    return { source: { name }, made };
  }
  const { sort } = yes.records;
  if (JSON.stringify(sort) !== JSON.stringify(no.records.sort)) fail(node, 'Expected two arrays of the same objects');
  const [a, b] = [yes.records, no.records].map((path) => fieldArrays(path.name, sort as Shape));
  fieldArrays(name, sort as Shape).forEach((field, i) => add(field.name, field.sort, a![i]!.name, b![i]!.name));
  const records: RecordPath = { name, sort, array: true };
  return { source: { name: firstField(records).name, records }, made };
}

/** Names for the arrays of a chain, such as `xs.filter(...)` in `xs.filter(...).slice(1)`. They go in `before`. */
export function chained(lowering: Lowering, scope: Scope, before: Stmt[]): Naming {
  const naming: Naming = (node, target) => {
    const name = hidden(lowering, 'part');
    if (
      ts.isObjectLiteralExpression(node) &&
      node.properties.length === 1 &&
      ts.isCallExpression(node.parent) &&
      isArrayFrom(node.parent, lowering.checker) &&
      node.parent.arguments[0] === node &&
      node.parent.arguments.length === 2
    ) {
      const prop = node.properties[0]!;
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'length') {
        const loc = location(node);
        const length = lowering.expected(prop.initializer, scope, executable, 'number');
        const value = convert(nothing(false, loc), 'unknown', node);
        scope.set(name, 'unknown[]');
        before.push({ kind: 'const', name, loc, expr: { kind: 'filled', length, value, sort: 'unknown[]', loc } });
        return { name };
      }
    }
    const records = created(lowering, node, name, scope);
    if (records?.path.array) {
      const { path } = records;
      // An array that a parse gives can be missing.
      if (lowering.optionalArrays.has(path.name)) fail(node, unnamedParse);
      before.push(...records.made);
      // A parse can give an array of scalars.
      return { name: firstField(path).name, ...(typeof path.sort !== 'string' && { records: path }) };
    }
    const value = strip(node);
    if (isChoice(lowering, value)) {
      const part = chosen(lowering, value, name, scope, target);
      before.push(...(part?.made ?? []));
      return part?.source;
    }
    const array = arrayValue(lowering, node, scope, executable, target, false, naming);
    if (!array) return;
    scope.set(name, array.sort);
    if (makesNewArray(lowering, array.expr)) lowering.newArrays.add(name);
    before.push({ kind: 'const', name, expr: array.expr, loc: location(node) });
    return { name };
  };
  return naming;
}

/** `kept.push(x)` for an array of objects. */
export function recordPush(lowering: Lowering, call: ts.CallExpression, scope: Scope) {
  const callee = call.expression;
  const value = call.arguments.length === 1 && strip(call.arguments[0]!);
  if (
    value &&
    ts.isCallExpression(value) &&
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'push' &&
    ts.isIdentifier(callee.expression) &&
    (lowering.signatureOf(value.expression)?.fn.object || singleRecord(lowering, value)) &&
    !lowering.parts.has(value)
  ) {
    const receiver = recordPath(lowering, callee.expression, scope, executable);
    if (receiver?.array && lowering.mutable.has(receiver.name)) {
      const bound = created(lowering, value, hidden(lowering, 'pushed'), scope);
      if (bound && !bound.path.nil) {
        lowering.parts.set(value, { name: bound.path.name, records: bound.path });
        const writes = pushObjects(lowering, call, scope, (before) => chained(lowering, scope, before));
        if (writes) return [...bound.made, ...writes];
      }
    }
  }
  return pushObjects(lowering, call, scope, (before) => chained(lowering, scope, before));
}

/**
 * Whether an expression makes an array, by a call of filter, slice, map or a function or by `[...s]`, or chooses one as
 * `a ?? b`.
 */
export function makesArray(lowering: Lowering, given: ts.Expression): boolean {
  const node = strip(given);
  if (iteratedText(lowering, node)) return true;
  if (ts.isBinaryExpression(node) && isChoice(lowering, node))
    return isList(lowering.checker.getTypeAtLocation(node), lowering.checker);
  if (ts.isArrayLiteralExpression(node) && node.elements.length === 1 && ts.isSpreadElement(node.elements[0]!)) {
    // The copy of a parameter needs no name of its own.
    const { of } = visitedPart(node.elements[0].expression);
    return ts.isIdentifier(of) && lowering.collections.has(lowering.irName(of));
  }
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  const made = lowering.signatureOf(node.expression)?.fn;
  if (made) return !!made.arrayResult || !!made.recordResult?.array;
  const { checker } = lowering;
  if (keysAlias(lowering, node) || isObjectKeys(node, checker) || isArrayFrom(node, checker)) return true;
  const { expression } = node;
  if (!ts.isPropertyAccessExpression(expression) || expression.questionDotToken) return false;
  return (
    ['filter', 'slice', 'map', 'flatMap', 'sort', 'toSorted'].includes(expression.name.text) &&
    isList(checker.getTypeAtLocation(expression.expression), checker)
  );
}

/**
 * Consts for the arrays without a name that an expression reads, as in `xs.filter(...)[0]`. They run before the
 * statement that `lower` makes, so an array that the expression may not reach gets none, and `canRunFirst` has to allow
 * it. A method gets none, because a call before another part can change a field that the part reads. Without `lower`,
 * only the whole expression gets a const.
 */
export function unnamed(lowering: Lowering, given: ts.Expression, scope: Scope, lower?: () => Stmt[]): Stmt[] {
  const before: Stmt[] = [];
  const early: Early[] = [];
  const keep = (node: ts.Expression, part: Source, made: Stmt[]) => {
    before.push(...made);
    lowering.parts.set(node, part);
    early.push({ node, name: part.records?.name ?? part.name, values: [...statements(made)].flatMap(expressions) });
  };
  const nameArray = (node: ts.Expression): boolean => {
    const made: Stmt[] = [];
    const part = chained(lowering, scope, made)(node);
    if (!part) return false;
    keep(node, part, made);
    return true;
  };
  const visit = (node: ts.Node): void => {
    // An assignment used as a value has already run.
    if (ts.isFunctionLike(node) || lowering.updates.has(node as ts.Expression)) return;
    if (isParse(node, lowering.checker)) {
      const name = hidden(lowering, 'parsed');
      const { path, made } = parsed(lowering, node, name, scope)!;
      // A read in a larger expression has no proof that there is an array.
      if (node !== given && lowering.optionalArrays.has(name)) fail(node, unnamedParse);
      const array = path.array && firstField(path);
      keep(node as ts.Expression, { name: array ? array.name : name, records: path }, made);
      return;
    }
    if (ts.isOptionalChain(node)) return visit(node.expression);
    // An object argument or the receiver of a field read must be evaluated once before the caller reads any
    // of its fields. checkEarly verifies that no earlier obligation moves.
    if (
      ts.isCallExpression(node) &&
      ((ts.isCallExpression(node.parent) &&
        node.parent.arguments.includes(node) &&
        lowering.signatureOf(node.parent.expression)) ||
        (ts.isPropertyAccessExpression(node.parent) &&
          node.parent.expression === node &&
          singleRecord(lowering, node))) &&
      !lowering.parts.has(node)
    ) {
      const callee = lowering.signatureOf(node.expression)?.fn;
      if (callee?.object || (callee?.recordResult && !callee.recordResult.array)) {
        const name = hidden(lowering, 'part');
        const { path, made } = created(lowering, node, name, scope)!;
        keep(node, { name, records: path }, made);
        return;
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const call = plainName(node.expression);
      const object = ts.isCallExpression(call) && lowering.signatureOf(call.expression)?.fn.object;
      if (object && !object.nil && object.sort.some((field) => field.array && field.name === node.name.text)) {
        // Keep the whole result of make(x).items so the array and its presence come from the same call.
        const name = hidden(lowering, 'part');
        const { path, made } = created(lowering, call, name, scope)!;
        keep(call, { name, records: path }, made);
        return;
      }
    }
    if (ts.isConditionalExpression(node)) return visit(node.condition);
    if (ts.isBinaryExpression(node) && /^(?:&&|\|\||\?\?)$/.test(node.operatorToken.getText())) return visit(node.left);
    if (ts.isPropertyAccessExpression(node) && countedEntries(node, lowering.checker)) return;
    const reversed = reversedText(lowering, node);
    if (reversed) return visit(reversed);
    const read = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !counted(node);
    const literalIndex =
      ts.isElementAccessExpression(node) &&
      ts.isArrayLiteralExpression(node.expression) &&
      node.expression.elements.length > 0 &&
      node.expression.elements.every((e) => ts.isNumericLiteral(e) || ts.isStringLiteral(e));
    if (read && (literalIndex || makesArray(lowering, node.expression)) && nameArray(node.expression))
      return ts.isElementAccessExpression(node) ? visit(node.argumentExpression) : undefined;
    ts.forEachChild(node, visit);
  };
  nameMatches(lowering, given, scope, keep);
  const whole = makesArray(lowering, given);
  if (!lower) {
    if (whole) nameArray(given);
    return before;
  }
  if (!whole && !lowering.methods) {
    // In a returned literal made entirely of calls, bind the calls in source order.
    // A mixed literal could have earlier checks that must run before a later call.
    const literal = strip(given);
    const fields = ts.isReturnStatement(given.parent) && ts.isObjectLiteralExpression(literal) && literal.properties;
    if (
      fields &&
      fields.every(
        (p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) &&
          ts.isIdentifier(p.name) &&
          ts.isCallExpression(p.initializer) &&
          singleRecord(lowering, p.initializer),
      )
    ) {
      for (const field of fields) before.push(...nameLeft(lowering, field.initializer, scope));
    } else visit(given);
  }
  const after = lower();
  // A logical assignment reads its local before the write path starts. Keep
  // temporaries on that path, and compare their order only with the right operand.
  const store = given.parent;
  const [guard] = after;
  if (
    before.length &&
    after.length === 1 &&
    guard?.kind === 'if' &&
    ts.isBinaryExpression(store) &&
    store.right === given &&
    ts.isIdentifier(store.left) &&
    ts.isExpressionStatement(store.parent) &&
    ['&&=', '||=', '??='].includes(store.operatorToken.getText())
  ) {
    const branch = store.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ? guard.else : guard.yes;
    checkEarly(early, given, [...statements(branch)].flatMap(expressions), true);
    branch.unshift(...before);
    return after;
  }
  checkEarly(early, given, [...statements(after)].flatMap(expressions));
  return [...before, ...after];
}

/**
 * Give a name to each array of a global match that a statement always makes, such as `s.match(/a/g)` in
 * `s.match(/a/g)?.length ?? 0`. The forms around it ask whether there is such an array. A condition only asks whether
 * there is a match. In a method, another part could change what an array after it reads.
 */
function nameMatches(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  keep: (node: ts.Expression, part: Source, made: Stmt[]) => void,
) {
  const { checker } = lowering;
  const usesArray = (node: ts.Expression): boolean => {
    const { parent } = node;
    if (node === given || ts.isCallExpression(parent) || isAccess(parent)) return true;
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return usesArray(parent);
    if (!ts.isBinaryExpression(parent) || !/^(?:\|\||\?\?)$/.test(parent.operatorToken.getText())) return false;
    return isList(checker.getNonNullableType(checker.getTypeAtLocation(parent.right)), checker);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || lowering.updates.has(node as ts.Expression)) return;
    if (ts.isConditionalExpression(node)) return visit(node.condition);
    if (ts.isBinaryExpression(node) && /^(?:&&|\|\||\?\?)$/.test(node.operatorToken.getText())) return visit(node.left);
    if (ts.isOptionalChain(node)) return visit(node.expression);
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !usesArray(node)) return;
    // A part of the expression that is lowered on its own has its name already.
    if (scope.has(lowering.parts.get(node)?.name ?? '') || (lowering.methods && !startsWith(given, node))) return;
    const name = hidden(lowering, 'global');
    const made = globalMatch(lowering, node, name, scope);
    if (!made) return;
    keep(node, { name }, made);
    for (
      let at: ts.Node = node;
      ts.isNonNullExpression(at.parent) || ts.isParenthesizedExpression(at.parent);
      at = at.parent
    )
      lowering.parts.set(at.parent, { name });
  };
  visit(given);
}

/** An array that gets a name before the statement that reads it, with the expressions that give it. */
interface Early {
  node: ts.Expression;
  name: string;
  values: Expr[];
}

/** Whether nothing but parentheses comes before a part of an expression. */
const startsWith = (whole: ts.Node, part: ts.Node) =>
  /^\(*$/.test(whole.getSourceFile().text.slice(whole.getStart(), part.getStart()));

/** Refuse an array with a name that JavaScript makes after something else. `result` is what the statement becomes. */
function checkEarly(early: Early[], given: ts.Expression, result: Expr[], withinRight = false) {
  const whole = given.parent;
  for (const { node, ...part } of early) {
    // An array inside another one, as in `(s.match(/a/g) ?? []).slice(1)`, runs before the statements of that one. What
    // starts with it has nothing to its left.
    let outer: Early | undefined;
    for (let at = node.parent; at && at !== whole && !outer; at = at.parent)
      outer = early.find((other) => other.node === at);
    const within = outer?.node ?? (!withinRight && ts.isBinaryExpression(whole) ? undefined : given);
    if (within && startsWith(within, node)) continue;
    if (!canRunFirst(node, outer?.node ?? (withinRight ? given : whole), { ...part, result: outer?.values ?? result }))
      fail(
        node,
        `JavaScript evaluates what is to the left of ${node.getText()} first. Give this array a name, as in const kept = xs.filter(...)`,
      );
  }
}

// Scalar fields can be locals when no other name can observe the object.
// A direct final return snapshots their last values.
function privateLiteral(lowering: Lowering, d: ts.VariableDeclaration, symbol: ts.Symbol) {
  if (
    lowering.methods ||
    d.type ||
    commentType(d) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !ts.isIdentifier(d.name) ||
    !ts.isObjectLiteralExpression(d.initializer!) ||
    !d.initializer!.properties.every(
      (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__',
    )
  )
    return false;
  let changed = false;
  for (const id of namesOf(d.getSourceFile()).get(d.name.text) ?? []) {
    if (id === d.name || valueSymbol(id, lowering.checker) !== symbol) continue;
    const use = id.parent;
    if (
      ts.isReturnStatement(use) &&
      use.parent === lowering.declaration.body &&
      ts.isBlock(use.parent) &&
      use.parent.statements.at(-1) === use
    )
      continue;
    if (
      !ts.isPropertyAccessExpression(use) ||
      use.expression !== id ||
      use.questionDotToken ||
      ts.findAncestor(id, ts.isFunctionLike) !== lowering.declaration
    )
      return false;
    if (
      ts.isBinaryExpression(use.parent) &&
      use.parent.left === use &&
      use.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      changed = true;
  }
  return changed;
}

export function localFieldStore(lowering: Lowering, assignment: ts.BinaryExpression, scope: Scope): Stmt[] | undefined {
  const left = assignment.left;
  if (
    assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(left) ||
    !ts.isIdentifier(left.expression)
  )
    return;
  const object = lowering.recordParams.get(lowering.checker.getSymbolAtLocation(left.expression)!);
  if (!object?.localFields || typeof object.sort === 'string') return;
  const field = object.sort.find((f) => f.name === left.name.text);
  if (!field || typeof field.sort !== 'string') return;
  return [
    {
      kind: 'assign',
      name: object.name + '.' + field.name,
      expr: lowering.expected(assignment.right, scope, executable, field.sort),
      loc: location(assignment),
    },
  ];
}

/** A const for a new array of records or for the result of a call. */
export function createdLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const pattern = ts.isObjectBindingPattern(d.name);
  const { checker } = lowering;
  const init = strip(d.initializer!);
  const call = plainName(init);
  // Messages about an object that has no other name use the name of the local.
  const named =
    ts.isIdentifier(d.name) && ts.isCallExpression(call) && !!lowering.signatureOf(call.expression)?.fn.object;
  const symbol = ts.isIdentifier(d.name) ? checker.getSymbolAtLocation(d.name) : undefined;
  const changes = !!symbol && lowering.mutated.has(symbol) && ts.isArrayLiteralExpression(init);
  const name = named ? lowering.introduce(d.name as ts.Identifier, scope) : `#made${d.pos}`;
  const fill = fillLoop(init, checker);
  const declaredFill = fill && declaredObjects(lowering, d);
  if (fill && declaredFill && symbol && ts.isIdentifier(d.name)) {
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
        const target = node.parent;
        if (
          !ts.isElementAccessExpression(target) ||
          target.expression !== node ||
          !ts.isBinaryExpression(target.parent) ||
          target.parent.left !== target ||
          target.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isIdentifier(target.argumentExpression)
        )
          fail(node, 'Write only indexed elements until the array is filled');
      }
      ts.forEachChild(node, visit);
    };
    visit(fill.loop);
    const loc = location(init);
    const capacity = lowering.freshCallbackBinding();
    const value = lowering.expected(fill.capacity, scope, executable, 'number');
    const size: Expr = { kind: 'var', name: capacity, loc };
    const bound = (op: string, n: number): Expr => ({
      kind: 'binary',
      op,
      left: size,
      right: { kind: 'literal', value: n, loc },
      loc,
    });
    const before: Stmt[] = [
      { kind: 'const', name: capacity, expr: value, loc },
      {
        kind: 'assert',
        expr: { kind: 'binary', op: '&&', left: bound('>=', 0), right: bound('<=', 4294967295), loc },
        refinement: 'uint32',
        loc,
      },
    ];
    const empty = listed(
      lowering,
      [],
      init,
      name + 'first',
      scope,
      chained(lowering, scope, before),
      before,
      declaredFill,
    );
    const { path, made } = growing(lowering, empty, 0, name, d, scope);
    bindPath(lowering, d.name, path, scope);
    lowering.filling.set(fill.loop, { name: firstField(path).name, capacity });
    return [...before, ...made];
  }
  // The type of any other value can have fields that are unsupported here.
  const maps =
    ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map';
  const declared = maps || ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init);
  // A later object has another number where this one has an integer. See `moveLocal`.
  const privateFields = symbol && privateLiteral(lowering, d, symbol);
  const widened = (privateFields || lowering.numbers.floats.has(d)) && ts.isObjectLiteralExpression(init);
  const value = created(
    lowering,
    init,
    changes ? name + 'first' : name,
    scope,
    widened
      ? { sort: anyNumbers(objectFields(lowering, init, scope, executable)) }
      : declared
        ? declaredObjects(lowering, d)
        : undefined,
  );
  const fixed = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (!fixed && symbol && !value?.path.array) {
    const path = value?.path ?? optionalPath(lowering, init, scope, executable);
    // An entry of a Map gets no name. See `bindPath`.
    const moves = path?.index && isElement(path) && !path.optional && !lowering.isMap(path);
    if (moves && (value ?? !staysIn(lowering, symbol)))
      return movingLocal(lowering, d as typeof d & { name: ts.Identifier }, symbol, path, value?.made ?? [], scope);
    // An object, or null or undefined, that is no element of an array gets an array of its own.
    const own = path?.index ? undefined : declaredObjects(lowering, d);
    const binding = ts.isIdentifier(init) && checker.getSymbolAtLocation(init)?.valueDeclaration;
    const parameter =
      !lowering.methods &&
      path &&
      !path.array &&
      !path.nil &&
      typeof path.sort !== 'string' &&
      binding &&
      ts.isParameter(binding) &&
      binding.parent === lowering.declaration;
    if (parameter || (own && maybeOf(own.sort))) {
      if (parameter) checkFields(checker, init, checker.getTypeAtLocation(d.name));
      const before = value?.made ?? [];
      const first = listed(
        lowering,
        [init],
        init,
        name + 'first',
        scope,
        chained(lowering, scope, before),
        before,
        own,
      );
      const at = elementPath(first, { kind: 'literal', value: 0, loc: location(d) });
      return movingLocal(lowering, d as typeof d & { name: ts.Identifier }, symbol, at, before, scope);
    }
  }
  if (!value) return;
  if (value.path.array) checkArrayBinding(d);
  else if (!fixed) fail(d, 'Names for the fields of an object must be const');
  if (changes) {
    const { elements } = init as ts.ArrayLiteralExpression;
    for (const e of elements)
      if (ts.isSpreadElement(e)) fail(e, 'A local array that changes must start as an array literal without spreads');
    const { path, made } = growing(lowering, value.path, elements.length, name, d, scope);
    bindPath(lowering, d.name, path, scope);
    return [...value.made, ...made];
  }
  if (
    privateFields &&
    value.path.index &&
    typeof value.path.sort !== 'string' &&
    value.path.sort.every(
      (f) =>
        typeof f.sort === 'string' &&
        ['string', 'number', 'float64', 'boolean'].includes(f.sort) &&
        !f.refinement &&
        !f.when,
    )
  ) {
    const local = name + 'local';
    const loc = location(d);
    for (const field of value.path.sort) {
      const key = local + '.' + field.name;
      scope.set(key, field.sort as 'string' | 'number' | 'float64' | 'boolean');
      value.made.push({
        kind: 'let',
        name: key,
        expr: read(value.path.name + '.' + field.name, value.path.index, loc),
        loc,
      });
    }
    bindPath(lowering, d.name, { name: local, sort: value.path.sort, localFields: true }, scope);
    return value.made;
  }
  if (named) lowering.recordParams.set(symbol!, value.path);
  else bindPath(lowering, d.name, value.path, scope);
  const loc = location(d);
  if (!value.path.index && !value.path.array)
    return [
      ...value.made,
      ...reached(lowering, value.path, loc, !pattern).map((expr): Stmt => ({
        kind: 'const',
        name: '#checked',
        expr,
        loc,
      })),
    ];
  if (!pattern) return value.made;
  return [
    ...value.made,
    { kind: 'const', name: '#checked', expr: existing(value.path, location(d)), loc: location(d) },
  ];
}

/** The lets with an object in an array of their own, with that array. See `moveTo`. */
const moving = new WeakMap<ts.Symbol, { path: RecordPath; declared: Declared }>();

/** `let best: P | undefined;`, also with `= undefined`. Undefined for any other local. */
export function undefinedLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const fixed = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (fixed || !ts.isIdentifier(d.name) || (d.initializer && !isUndefined(lowering, d.initializer, scope))) return;
  const type = d.type ?? commentType(d);
  if (!type) return;
  const actual = lowering.checker.getTypeFromTypeNode(type);
  if (lowering.checker.isArrayType(lowering.checker.getNonNullableType(actual))) {
    if (
      !d.initializer &&
      arraySort(presentType(type, lowering.checker), lowering.checker, lowering.policy, 'parameter')
    )
      return missingLocal(lowering, d, scope);
    return;
  }
  if (!declaredObjects(lowering, d)) return;
  const symbol = lowering.checker.getSymbolAtLocation(d.name)!;
  return movingLocal(lowering, d as typeof d & { name: ts.Identifier }, symbol, undefined, [], scope);
}

/** `let best = xs[0]` where a later object is new or from another array, or undefined. */
function movingLocal(
  lowering: Lowering,
  d: ts.VariableDeclaration & { name: ts.Identifier },
  symbol: ts.Symbol,
  first: RecordPath | undefined,
  before: Stmt[],
  scope: Scope,
): Stmt[] {
  const loc = location(d);
  const name = `#${d.pos}${d.name.text}`;
  const declared = declaredObjects(lowering, d) ?? { sort: elementsLike(first!) };
  const { sort } = declared;
  const path: RecordPath = { name, sort, array: true };
  const made = fieldArrays(name, sort).map((field): Stmt => {
    scope.set(field.name, field.sort);
    return { kind: 'let', name: field.name, expr: { kind: 'fresh', values: [], sort: field.sort, loc }, loc };
  });
  // A const for the object keeps it when the let gets another one. See `recordLocal`.
  lowering.mutable.add(name);
  moving.set(symbol, { path, declared });
  bindPath(lowering, d.name, elementPath(path, { kind: 'literal', value: 0, loc }), scope);
  return [
    ...before,
    ...made,
    ...moveTo(lowering, path, first, d.initializer ?? d.name, scope),
    ...checkRanges(name, declared, loc),
  ];
}

/** `best = ys[i]` for a let that `movingLocal` declares. Undefined for any other assignment. */
export function moveLocal(lowering: Lowering, node: ts.BinaryExpression, scope: Scope): Stmt[] | undefined {
  const { left, right } = node;
  if (lowering.filling.size && ts.isElementAccessExpression(left) && ts.isIdentifier(left.expression)) {
    const path = recordPath(lowering, left.expression, scope, executable);
    if (path?.array && [...lowering.filling.values()].some((fill) => fill.name === firstField(path).name)) {
      const loc = location(node);
      const index = lowering.expected(left.argumentExpression, scope, executable, 'number');
      const d = lowering.checker.getSymbolAtLocation(left.expression)!.valueDeclaration as ts.VariableDeclaration;
      const made: Stmt[] = [];
      const row = listed(
        lowering,
        [right],
        node,
        hidden(lowering, 'row'),
        scope,
        chained(lowering, scope, made),
        made,
        declaredObjects(lowering, d),
        path.name,
      );
      const source = fieldArrays(row.name, row.sort as Shape);
      const stores = fieldArrays(path.name, path.sort as Shape).map(({ name }, i): Stmt => ({
        kind: 'assign',
        name,
        expr: {
          kind: 'store',
          name,
          index,
          value: read(source[i]!.name, { kind: 'literal', value: 0, loc }, loc),
          append: true,
          loc,
        },
        loc,
      }));
      return [...made, ...stores];
    }
  }
  const symbol = ts.isIdentifier(left) ? lowering.checker.getSymbolAtLocation(left) : undefined;
  const name = symbol && lowering.nameOf(left);
  if (name && lowering.reboundArrays.has(name)) {
    if (
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      ts.findAncestor(node, (n) => ts.isIterationStatement(n, false))
    )
      fail(node, 'Only direct assignments outside loops can replace an optional array');
    const nil = lowering.optionalArrays.get(name) as Nullable;
    const temp = hidden(lowering, 'array');
    const loc = location(node);
    // Evaluate both parts before replacing either, even for x = x?.slice(1).
    return [
      ...missingArray(lowering, right, temp, { scalar: scope.get(name) as ArraySort }, nil, scope),
      { kind: 'assign', name, expr: { kind: 'array', name: temp, loc }, loc },
      { kind: 'assign', name: presenceOf(name), expr: { kind: 'var', name: presenceOf(temp), loc }, loc },
    ];
  }
  const to = symbol && moving.get(symbol);
  if (!to) return;
  if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) fail(node, 'Only = can give an object a new name');
  const move = (given: ts.Expression, inner: Scope, there = false): Stmt[] => {
    const value = strip(given);
    const arms = returnedArms(lowering, value, inner, move);
    if (arms) return arms;
    if (isUndefined(lowering, value, inner)) return moveTo(lowering, to.path, undefined, node, inner);
    // Lower the function again, with a local that holds any number.
    if (!to.declared.type && needsAnyNumber(lowering, value, to.declared.sort, inner)) {
      const d = symbol!.valueDeclaration as ts.VariableDeclaration;
      if (lowering.float64 && !lowering.numbers.floats.has(d)) {
        lowering.numbers.widened.add(d);
        return [];
      }
    }
    const own = hidden(lowering, 'part');
    const made = created(lowering, value, own, inner, to.declared);
    const path = made?.path ?? optionalPath(lowering, value, inner, executable);
    if (path?.optional)
      fail(value, 'Only a scalar field can be read with ?., as in item?.price. Test the object first');
    if (path?.index && isElement(path)) return [...(made?.made ?? []), ...moveTo(lowering, to.path, path, node, inner)];
    // An object parameter, or an object inside another one.
    const { nil } = path ?? {};
    if (nil && !there && !sortParts(nil).null) {
      const test = hasObject(lowering, value, inner, executable);
      const none = moveTo(lowering, to.path, undefined, node, inner);
      return [{ kind: 'if', loc: location(value), test, yes: move(value, inner, true), else: none }];
    }
    const before: Stmt[] = [];
    listed(lowering, [value], value, own, inner, chained(lowering, inner, before), before, to.declared);
    const from = elementPath({ ...to.path, name: own }, { kind: 'literal', value: 0, loc: location(value) });
    return [...before, ...moveTo(lowering, to.path, from, node, inner)];
  };
  return [...move(right, scope), ...checkRanges(to.path.name, to.declared, location(node))];
}

/** Whether each object that a let gets is, in the source, one of the same array, whose elements do not change. */
function staysIn(lowering: Lowering, local: ts.Symbol): boolean {
  const { checker } = lowering;
  const seen = new Set<ts.Symbol>();
  const arrays = new Set<ts.Symbol | undefined>();
  const array = (given: ts.Expression) => {
    const node = strip(given);
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    arrays.add(symbol && !lowering.mutated.has(symbol) ? symbol : undefined);
  };
  const name = (symbol: ts.Symbol | undefined) => {
    if (symbol && seen.has(symbol)) return;
    if (symbol) seen.add(symbol);
    const own = symbol?.valueDeclaration;
    const d = own && ts.isBindingElement(own) ? ts.walkUpBindingElementsAndPatterns(own) : own;
    if (!symbol || !d || !ts.isVariableDeclaration(d)) return arrays.add(undefined);
    const loop = d.parent.parent;
    if (ts.isForOfStatement(loop)) {
      const entries = d === own ? undefined : strip(loop.expression);
      // `xs.entries()`, which `forOf` checks.
      if (entries && ts.isCallExpression(entries) && ts.isPropertyAccessExpression(entries.expression))
        return array(entries.expression.expression);
      return array(loop.expression);
    }
    if (d !== own || !d.initializer) return arrays.add(undefined);
    object(d.initializer);
    lowering.assigned(symbol).forEach(object);
  };
  const object = (given: ts.Expression): void => {
    let node = strip(given);
    while (ts.isNonNullExpression(node)) node = strip(node.expression);
    const read = ts.isCallExpression(node) ? node.expression : node;
    if (ts.isIdentifier(node)) {
      if (!checker.isUndefinedSymbol(checker.getSymbolAtLocation(node)!)) name(checker.getSymbolAtLocation(node));
    } else if (isVoidZero(node)) return;
    else if (ts.isElementAccessExpression(node)) array(node.expression);
    else if (ts.isPropertyAccessExpression(read) && ['find', 'findLast', 'at'].includes(read.name.text))
      array(read.expression);
    else arrays.add(undefined);
  };
  name(local);
  return arrays.size < 2 && !arrays.has(undefined);
}

/** `return undefined`, for a function that can give no element, or `return []`. */
export const noElement = ({ sort }: RecordResult, loc: Stmt['loc']): Stmt => ({
  kind: 'return',
  loc,
  expr: { kind: 'literal', value: 0, loc },
  fields: fieldArrays('', sort).map((field) => ({ kind: 'elements', values: [], sort: field.sort, loc })),
});

/** `return a ? b : c`, or `return b ?? c` or `return b && c` for an object, as an `if` with a return in each arm. */
export function returnedArms(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  lower: (value: ts.Expression, scope: Scope) => Stmt[],
): Stmt[] | undefined {
  const binary = strip(given);
  // An array is truthy even when empty, so || and ?? choose the same arm.
  const choice =
    ts.isBinaryExpression(binary) &&
    binary.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    isChoice(lowering, binary)
      ? { test: binary.left, yes: binary.left, no: binary.right, op: '??' as const }
      : choiceOf(given);
  // The array that is missing is no array that a caller could change. `missingArray` lowers it.
  if (!choice || (choice.op === '&&' && lowering.missing(choice.test))) return;
  const { op } = choice;
  const skipped = op === '??' ? skippedArray(lowering, choice.test) : undefined;
  const arm = (value: ts.Expression) => {
    const inner = new Map(scope);
    const made = () => unnamed(lowering, value, inner, () => lower(value, inner));
    return lowering.proved(value, () =>
      skipped && value === choice.yes ? lowering.chain(skipped.name, skipped.link, made) : made(),
    );
  };
  // Evaluate each call in a chain only after the previous one has returned no object.
  if (op === '??' && choiceOf(choice.test)?.op === '??') {
    const calls: ts.Expression[] = [];
    const collect = (given: ts.Expression): void => {
      const pair = choiceOf(given);
      if (pair?.op === '??') {
        collect(pair.test);
        collect(pair.no);
      } else calls.push(strip(given));
    };
    collect(choice.test);
    if (calls.every((call) => ts.isCallExpression(call) && !!lowering.signatureOf(call.expression)?.fn.object)) {
      const attempt = (i: number): Stmt[] => {
        const call = calls[i];
        if (!call) return arm(choice.no);
        const made = nameLeft(lowering, call, scope);
        const test = hasAny(lowering, call, scope, executable);
        if (!test) return fail(call, 'Give this object a name before using ??');
        return [...made, { kind: 'if', loc: location(call), test, yes: arm(call), else: attempt(i + 1) }];
      };
      return attempt(0);
    }
  }
  const test = skipped
    ? lowering.isThere(skipped.name, location(choice.test))
    : op === '??' && !lowering.missing(choice.test)
      ? hasAny(lowering, choice.test, scope, executable)
      : lowering.condition(choice.test, scope, executable);
  return test && [{ kind: 'if', loc: location(strip(given)), test, yes: arm(choice.yes), else: arm(choice.no) }];
}

/** Return a new object, a parameter or the result of a parse as the only element of an array. */
function returnedParse(lowering: Lowering, node: ts.Expression, scope: Scope, { sort }: RecordResult): Stmt[] {
  const { checker, declaration } = lowering;
  const loc = location(node);
  const unread: Expr[] = [];
  const values = recordArgument(lowering, node, sort, scope, executable, undefined, unread);
  const wanted = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
  checkFields(checker, node, checker.getNonNullableType(wanted));
  const id: Expr = { kind: 'apply', name: newObject, sort: 'bigint', args: [], fresh: true, loc };
  const fields = fieldArrays('', sort).map((field, i): Expr => {
    return { kind: 'elements', values: [values[i] ?? id], sort: field.sort, loc };
  });
  return [
    ...unread.map((expr): Stmt => ({ kind: 'const', name: '#checked', expr, loc })),
    { kind: 'return', loc, expr: { kind: 'literal', value: 1, loc }, fields },
  ];
}

/**
 * Return the result of a function whose result type is written in place, as in `{ readonly x: number }`. Every return of
 * that function makes a new object, so no other name leads to it, and a result type without readonly is safe.
 */
function returnedFields(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  { sort }: RecordResult,
): Stmt[] | undefined {
  const { checker, declaration, records } = lowering;
  // Or a constant that holds such a result.
  const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
  const d = symbol && records.has(symbol) ? symbol.valueDeclaration : undefined;
  const call = d && ts.isVariableDeclaration(d) && d.initializer ? strip(d.initializer) : node;
  if (
    !d &&
    ts.isNewExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.arguments?.length === 2 &&
    call.arguments[1]!.kind === ts.SyntaxKind.FalseKeyword &&
    !ts.isSpreadElement(call.arguments[0]!)
  ) {
    const cls = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
    const key = cls && ts.isClassDeclaration(cls) && cls.parent === call.getSourceFile() && freshWrapper(cls);
    const [field] = sort;
    if (
      !key ||
      sort.length !== 1 ||
      !field ||
      field.name !== key ||
      field.optional ||
      field.refinement ||
      (field.sort !== 'float64' && field.sort !== 'number')
    )
      return;
    const loc = location(node);
    const input = lowering.expected(call.arguments[0]!, scope, executable, field.sort);
    const fields = fieldArrays('', sort).map((column): Expr => {
      const value: Expr =
        column.name === identities('')
          ? { kind: 'apply', name: newObject, sort: 'bigint', args: [], fresh: true, loc }
          : input;
      return { kind: 'elements', values: [value], sort: column.sort, loc };
    });
    return [{ kind: 'return', loc, expr: { kind: 'literal', value: 1, loc }, fields }];
  }
  if (!ts.isCallExpression(call)) return;
  const { fn } = lowering.signatureOf(call.expression) ?? {};
  if (!fn?.fields || fn.object || fn.missing || fn.trusted || fn.promise || fn.fields.some((f) => f.payload)) return;
  const loc = location(node);
  const wanted = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
  checkFields(checker, node, checker.getNonNullableType(wanted));
  const name = d ? lowering.irName(node as ts.Identifier) : hidden(lowering, 'fields');
  const made: Stmt[] = d
    ? []
    : [{ kind: 'const', name, expr: lowering.expression(node, scope, executable, { bind: name }).expr, loc }];
  const fields = fieldArrays('', sort).map((field): Expr => {
    const own = fn.fields!.find((f) => '[].' + f.name === field.name);
    if (!own && field.name !== identities(''))
      fail(node, `The returned object needs a field ${field.name.slice(3)}. Declare it in both result types`);
    const value: Expr = own
      ? convert(
          { sort: own.sort, expr: { kind: 'var', name: resultField(name, own.name), loc } },
          elementSort(field.sort),
          node,
        )
      : { kind: 'apply', name: newObject, sort: 'bigint', args: [], fresh: true, loc };
    return { kind: 'elements', values: [value], sort: field.sort, loc };
  });
  return [...made, { kind: 'return', loc, expr: { kind: 'literal', value: 1, loc }, fields }];
}

function fixedTag(node: ts.SignatureDeclaration, name: string): boolean | undefined {
  let fixed: boolean | undefined;
  const always = returnsLiterals(node, (literal) => {
    let found = false;
    for (const field of literal.properties) {
      if (!(ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) || !ts.isIdentifier(field.name))
        return false;
      if (field.name.text !== name) continue;
      if (found || !ts.isPropertyAssignment(field)) return false;
      const kind = field.initializer.kind;
      if (kind !== ts.SyntaxKind.FalseKeyword && kind !== ts.SyntaxKind.TrueKeyword) return false;
      const value = kind === ts.SyntaxKind.TrueKeyword;
      if (fixed !== undefined && fixed !== value) return false;
      fixed = value;
      found = true;
    }
    return found;
  });
  return always ? fixed : undefined;
}

// A generic helper may always return the same variant. Keep the call, including its checks and identity,
// but do not ask it for fields that are absent in every object it constructs.
function fixedVariant(lowering: Lowering, node: ts.Expression, path: RecordPath, sort: Shape): Expr[] | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
  const tag = sort.find((f) => f.tag && f.sort === 'boolean');
  if (!tag) return;
  const target = lowering.signatureOf(node.expression);
  if (
    !target ||
    target.trusted ||
    target.fn.trusted ||
    !target.fn.recordResult ||
    target.fn.recordResult.optional ||
    target.fn.recordResult.array ||
    target.fn.promise ||
    !ts.isFunctionDeclaration(target.declaration) ||
    !target.declaration.typeParameters?.length
  )
    return;
  const fixed = fixedTag(target.declaration, tag.name);
  if (fixed === undefined) return;
  const live = sort.filter((f) => f.when?.tag !== tag.name || f.when.values !== String(!fixed));
  if (live.length === sort.length) return;
  const given = fieldsOf(lowering, node, path, live, 'The returned objects');
  const names = fieldArrays('', live);
  const loc = location(node);
  return fieldArrays('', sort).map(({ name, sort }): Expr => {
    const index = names.findIndex((f) => f.name === name);
    if (index >= 0 && name !== '[].' + tag.name) return given[index]!;
    const value: Expr = index < 0 ? padding(elementSort(sort), loc) : { kind: 'literal', value: fixed!, loc };
    return { kind: 'elements', sort, values: [value], loc };
  });
}
/** A frozen literal in the same module keeps its scalar fields across calls. */
function frozenResult(lowering: Lowering, node: ts.Expression) {
  const { checker, constants } = lowering;
  const d = ts.isIdentifier(node) && namedConstant(node, checker, constants);
  if (!d || !d.initializer || d.getSourceFile() !== node.getSourceFile()) return;
  const value = frozenValue(d.initializer);
  if (!value?.frozen || !ts.isObjectLiteralExpression(value.node)) return;
  if (
    value.node.properties.every(
      (field) =>
        ts.isPropertyAssignment(field) && ts.isIdentifier(field.name) && closed(field.initializer, checker, constants),
    )
  )
    return value.node;
}

/** Return an element of an array of records, or an array of them. */
export function returnedRecords(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  result: RecordResult,
  /** The code around it has tested that there is an object. */
  there = false,
): Stmt[] {
  const { checker } = lowering;
  const node = strip(given);
  const loc = location(node);
  const lower = (value: ts.Expression, inner: Scope) => returnedRecords(lowering, value, inner, result);
  const before = leftCall(lowering, node, scope);
  const arms = returnedArms(lowering, node, scope, lower);
  if (arms) return [...before, ...arms];
  if (ts.isAsExpression(node)) {
    // An assertion that repeats the inferred type cannot justify a read.
    // Check the operand itself, including bounds and field refinements.
    const input = checker.getTypeAtLocation(node.expression);
    if (input === checker.getTypeFromTypeNode(node.type))
      return returnedRecords(lowering, node.expression, scope, result, there);
    fail(node, 'Return the array or its element without as. An assertion cannot change its type');
  }
  if (result.array && ts.isArrayLiteralExpression(node) && !node.elements.length) return [noElement(result, loc)];
  if (result.optional && isUndefined(lowering, node, scope)) return [noElement(result, loc)];
  if (result.made) {
    const own = ts.isObjectLiteralExpression(node) ? undefined : recordPath(lowering, node, scope, executable);
    if (ts.isObjectLiteralExpression(node) || (own && !own.index && !own.array))
      return returnedParse(lowering, node, scope, result);
  }
  const fresh = !result.array && returnedFields(lowering, node, scope, result);
  if (fresh) return fresh;
  const name = `#returned${node.pos}`;
  const type = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(lowering.declaration)!);
  const element = result.array ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : type;
  const declared = { sort: result.sort, ...(element && { type: element }) };
  const frozen = !result.array && frozenResult(lowering, node);
  const value = lowering.parts.has(node)
    ? undefined
    : frozen
      ? created(lowering, frozen, name, new Map(), declared)
      : created(lowering, node, name, scope, declared);
  const made = value?.made ?? [];
  let path = value?.path ?? recordPath(lowering, node, scope, executable);
  // `return p` for an object that can be undefined gives it, or no element.
  const missable = !value && result.optional && !path?.index && path?.nil ? sortParts(path.nil) : undefined;
  if (missable?.undefined && !missable.null && !there) {
    const test = hasObject(lowering, node, scope, executable);
    const yes = returnedRecords(lowering, node, scope, result, true);
    return [...made, { kind: 'if', loc, test, yes, else: [noElement(result, loc)] }];
  }
  // A parameter, or an object inside another one, becomes an element of an array of its own.
  if (!result.array && path && !path.array && !path.index && !(value && path.nil)) {
    if (value) lowering.parts.set(node, { name, records: path });
    const { array: _, ...own } = listed(
      lowering,
      [node],
      node,
      name,
      scope,
      chained(lowering, scope, made),
      made,
      declared,
    );
    path = elementPath(own, { kind: 'literal', value: 0, loc });
  }
  if (!path || !!path.array !== !!result.array || !(path.array || (path.index && isElement(path))))
    return fail(
      node,
      result.array
        ? 'Expected an array of objects by name, a literal, map, filter, slice or toSorted, or a call that returns one'
        : 'Expected an element of an array of objects, or a new object such as { x: p.x }',
    );
  const { array, index, nil } = path;
  if (nil) fail(node, canBe(node.getText(), nil));
  if (array) {
    noteArrays(lowering, made);
    // The value of a call has only one name, and other arrays have one for each field.
    if (![path.name, firstField(path).name].some((own) => lowering.newArrays.has(own)))
      refuseSharedArray(lowering, node);
  } else {
    const at: Expr = { kind: 'var', name: '#index' + node.pos, loc };
    const element = { ...path, index: at };
    made.push({ kind: 'const', name: at.name, expr: index!, loc });
    if (!result.optional) made.push({ kind: 'const', name: '#checked', expr: existing(element, loc), loc });
    const zero: Expr = { kind: 'literal', value: 0, loc };
    const next: Expr = { kind: 'binary', op: '+', left: at, right: { kind: 'literal', value: 1, loc }, loc };
    const bound = (yes: Expr): Expr => ({ kind: 'conditional', test: inside(element, loc), yes, else: zero, loc });
    // No element, or the one at the index.
    const source = { ...path, name: path.name.slice(0, -2) };
    const only = name + 'only';
    made.push(
      ...picked(source, only, node, scope, lowering, (all) => ({
        kind: 'slice',
        name: all,
        from: bound(at),
        to: bound(next),
        loc,
      })),
    );
    path = { ...source, name: only };
  }
  if (!value?.checked) checkFields(checker, node, type, array);
  const kept = !result.array && !result.optional && value ? fixedVariant(lowering, node, path, result.sort) : undefined;
  const fields = kept ?? fieldsOf(lowering, node, path, result.sort, 'The returned objects');
  return [...made, { kind: 'return', loc, expr: { kind: 'length', name: firstField(path).name, loc }, fields }];
}

/** Whether a name in a postcondition is the one that stands for the result. */
function isResult(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const value = checker.getSymbolAtLocation(node)?.valueDeclaration;
  return (
    !!value &&
    ts.isParameter(value) &&
    ts.isArrowFunction(value.parent) &&
    ts.isCallExpression(value.parent.parent) &&
    marker(checker, value.parent.parent) === 'ensures'
  );
}

/** Strict identity of two array parameters, or of the result and a parameter in a postcondition. */
export function returnsArray(
  lowering: Lowering,
  node: ts.BinaryExpression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const { checker, declaration, fn } = lowering;
  const [left, right] = [strip(node.left), strip(node.right)];
  if (node.operatorToken.getText().length < 3 || !ts.isIdentifier(left) || !ts.isIdentifier(right)) return;
  const sides = [left, right];
  if (!sides.every((side) => !lowering.isSet(side) && isArray(scope.get(lowering.nameOf(side))))) return;
  const inputs = sides.filter((side) => !isResult(side, checker));
  if (
    inputs.length !== 2 &&
    (!mode.inContract || inputs.length !== 1 || !fn.arrayResult || fn.missing || fn.trusted || fn.promise)
  )
    return;
  for (const input of inputs) {
    const parameter = checker.getSymbolAtLocation(input)?.valueDeclaration;
    if (
      !parameter ||
      !ts.isParameter(parameter) ||
      parameter.parent !== declaration ||
      parameter.initializer ||
      parameter.dotDotDotToken ||
      changedParameter(parameter) ||
      lowering.missing(input)
    )
      return;
  }
  const loc = location(node);
  const [a, b] = [left, right].map((side): Expr => ({ kind: 'array', name: lowering.irName(side), loc }));
  return { sort: 'boolean', expr: { kind: 'binary', op: '===', left: a!, right: b!, loc } };
}

/**
 * When every nonmissing return is the same unchanged, required parameter,
 * result === p is exactly the presence test for the result. Compare symbols
 * because an inner block can declare another p. This never infers identity
 * from the values of the fields.
 */
function returnsParameter(
  lowering: Lowering,
  result: ts.Expression,
  input: ts.Expression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const { checker, declaration, fn, recordParams } = lowering;
  if (
    !mode.inContract ||
    fn.trusted ||
    fn.promise ||
    lowering.methods ||
    !(fn.object || (fn.recordResult && !fn.recordResult.array)) ||
    !ts.isIdentifier(result) ||
    !ts.isIdentifier(input)
  )
    return;
  if (!recordParams.has(checker.getSymbolAtLocation(result)!) || !isResult(result, checker)) return;
  const symbol = checker.getSymbolAtLocation(input);
  const parameter = symbol?.valueDeclaration;
  const path = symbol && recordParams.get(symbol);
  if (
    !parameter ||
    !ts.isParameter(parameter) ||
    parameter.parent !== declaration ||
    symbol.declarations?.length !== 1 ||
    !path ||
    path.array ||
    path.nil ||
    parameter.initializer ||
    parameter.questionToken ||
    changedParameter(parameter)
  )
    return;
  const direct = (expr: ts.Expression): boolean => {
    const part = strip(expr);
    if (ts.isConditionalExpression(part)) return direct(part.whenTrue) && direct(part.whenFalse);
    return (
      part.kind === ts.SyntaxKind.NullKeyword ||
      isUndefined(lowering, part, scope) ||
      (ts.isIdentifier(part) && checker.getSymbolAtLocation(part) === symbol)
    );
  };
  const other = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isTryStatement(node) && node.finallyBlock) return true;
    if (ts.isReturnStatement(node)) return !!node.expression && !direct(node.expression);
    return !!ts.forEachChild(node, other);
  };
  const body = declaration.body;
  if (!body || (ts.isBlock(body) ? other(body) : !direct(body))) return;
  return { sort: 'boolean', expr: hasObject(lowering, result, scope, mode) };
}

/**
 * Whether two expressions that name elements, such as `xs[i]` or `xs.find(...)`, give the same object or are both
 * undefined. Undefined for any other expressions. The fields follow from the identity, so the formula says it too.
 */
export function sameElement(
  lowering: Lowering,
  left: ts.Expression,
  right: ts.Expression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const direct =
    returnsParameter(lowering, strip(left), strip(right), scope, mode) ??
    returnsParameter(lowering, strip(right), strip(left), scope, mode);
  if (direct) return direct;
  // A scalar such as `p.name.length` is no element, and no path either.
  if ([left, right].some((side) => allKinds(lowering.checker.getTypeAtLocation(side)))) return;
  const [a, b] = [left, right].map((side) => optionalPath(lowering, side, scope, mode));
  if (!a?.index || !b?.index || !isElement(a) || !isElement(b)) return;
  const loose = ts.isBinaryExpression(left.parent) && left.parent.operatorToken.getText().length === 2;
  return samePaths(lowering, a, b, left, loose);
}

/** As `sameElement`, for the paths of two elements. `node` is one of the two expressions. */
export function samePaths(lowering: Lowering, a: RecordPath, b: RecordPath, node: ts.Expression, loose = false): Typed {
  const left = node;
  if (lowering.isMap(a) || lowering.isMap(b))
    fail(node.parent, 'Each read of an entry of a Map gives a new array. Compare the keys or the values');
  const type = lowering.checker.getNonNullableType(lowering.checker.getTypeAtLocation(node));
  if (scalarIn(type, lowering.checker) === 'number') fail(node, notItself);
  const loc = location(left.parent);
  const join = (op: '&&' | '===' | 'is', x: Expr, y: Expr): Expr => ({ kind: 'binary', op, left: x, right: y, loc });
  return withIndex(lowering, a, (i) =>
    withIndex(lowering, b, (j) => {
      const xPath = { ...a, index: i };
      const yPath = { ...b, index: j };
      const here = there(lowering, xPath, loc);
      const other = there(lowering, yPath, loc);
      const id = ({ name }: RecordPath, index: Expr) => read(identities(name.slice(0, -2)), index, loc);
      const others = leaves(b.name, b.sort as Shape);
      const fields = leaves(a.name, a.sort as Shape).flatMap(({ name, sort }) => {
        const other = others.find((f) => f.name === b.name + name.slice(a.name.length));
        if (!other) return [];
        const [own, given] = [sort, other.sort].map((x) => sortParts(x).base);
        const numbers = own && given && numeric(own) && numeric(given);
        if (own !== given && !numbers) return [];
        // The types can give the same number the names int and number.
        const as = (value: Typed) =>
          numbers && sort !== other.sort
            ? convert(value, nullable('float64', sortParts(value.sort)), left)
            : value.expr;
        const [x, y] = [read(name, i, loc), read(other.name, j, loc)];
        return [join('is', as({ sort, expr: x }), as({ sort: other.sort, expr: y }))];
      });
      const same = fields.reduce((x, y) => join('&&', x, y), join('===', id(a, i), id(b, j)));
      // If the left object is missing, both must be missing. For strict
      // equality, a null element differs from an out-of-bounds read too.
      const isNull = (path: RecordPath): Expr =>
        path.nil && sortParts(path.nil).null
          ? join('===', whether(lowering, path, node).expr, { kind: 'literal', value: null, loc })
          : { kind: 'literal', value: false, loc };
      const absent: Expr = { kind: 'unary', op: '!', operand: other, loc };
      const neither =
        loose || !(a.nil || b.nil) ? absent : join('&&', absent, join('===', isNull(xPath), isNull(yPath)));
      return {
        sort: 'boolean',
        expr: { kind: 'conditional', test: here, yes: join('&&', other, same), else: neither, loc },
      };
    }),
  );
}
