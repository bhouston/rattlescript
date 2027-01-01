// Top-level functions that assign to a field of an object parameter, as in `a.value = 1n`. The caller sees such a
// write, and two parameters can be the same object. So the function, each function that calls it and each function
// that they pass an object to are lowered as a method is: an object parameter is a reference, and `heap.ts` holds the
// fields in the engine. A call runs the body of the callee in the state of the caller, through a copy of the callee
// that is `expanded`. Every other function keeps its record parameters, which are values that nothing changes.
// The same applies to a function that writes to a typed array, creates one or returns one.
import ts from 'typescript';
import type { Scope } from './loop-inference.js';
import type { Expr, Fn, HeapField, Param, Scalar, Shape, Sort, Stmt } from '@verifyscript/ir';
import {
  arrayOf,
  arrayInputs,
  declaredName,
  elementSort,
  isArray,
  isCollection,
  isGeneric,
  isNullable,
  nullable,
  isPair,
  sortParts,
  numericRefinement,
} from '@verifyscript/ir';
import {
  convert,
  declaredFunction,
  generated,
  nothing,
  once,
  isUndefined,
  marker,
  type Lowering,
  type Mode,
  type ObjectForms,
  type Signature,
} from './lowering.js';
import {
  annotatedCollection,
  arraySort,
  arrayType,
  literalValues,
  parameterSort,
  readonlyCollection,
  scalarSort,
  scalarIn,
  type Policy,
} from './declared-sorts.js';
import { unionMembers } from './field-types.js';
import { checked, taggedShape } from './tagged-unions.js';
import { iterate, literalArgument } from './lower-arrays.js';
import {
  arrayChange,
  arrayFields,
  declareArray,
  denseElement,
  matrixRow,
  moveElements,
  readArray,
  shortenArray,
  writeArray,
} from './object-array-writes.js';
import { resetStore, resetLoop, recordTest } from './record-resets.js';
import { literal } from './store-identity.js';
import { plainInstances } from './class-fields.js';
import {
  converted,
  element,
  newView,
  nullableView,
  viewLength,
  viewNamed,
  viewOf,
  viewResult,
  type ViewName,
} from './lower-views.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile, platformGlobal } from './library.js';
import { parameterType } from './signature-types.js';
import { isObjectKeys } from './lower-records.js';
import { pairShape, reading, recordShape, refuseKey } from './records.js';
import { binary, compoundOperator, numeric, type ObjectType, type Typed } from './scalar.js';
import { arrowBinding, declarations, functionBinding, inertArrowBinding, resolveSymbol } from './module-scope.js';
import {
  afterWait,
  fulfilled,
  isAsync,
  promiseType,
  refuseUnawaited,
  resultAnnotation,
  waitsToStore,
} from './lower-await.js';
import { builtIn } from './extensions.js';
import { schemaPart } from './schemas.js';
import { trustedBody } from './contract-expression.js';
import { isScalar } from './local-functions.js';
import { checkEntryValue, isEntryCall, scalarSnapshot } from './entry-value.js';
import { handedOver, readKeys } from './read-keys.js';
import { isLemma, proofOnly, commentReturnType, commentType } from './syntax.js';
import { fail, location, Unsupported } from './unsupported.js';

type Callable = (ts.FunctionDeclaration | ts.ArrowFunction) & { body: ts.Block };
type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/** Whether the key is no literal, as in `r[i]`. */
const isCalculated = (node: Access): node is ts.ElementAccessExpression =>
  ts.isElementAccessExpression(node) &&
  !ts.isStringLiteral(node.argumentExpression) &&
  !ts.isNumericLiteral(node.argumentExpression);

const sameElements =
  'An index that is not a literal needs an array with a fixed length whose elements all have one scalar type';

const isAt = (index: Expr, place: number | string): Expr => ({
  kind: 'binary',
  op: '===',
  left: index,
  right: { kind: 'literal', value: place, loc: index.loc },
  loc: index.loc,
});
const within = (index: Expr, length: number): Expr =>
  Array.from({ length }, (_, i) => isAt(index, i)).reduce((left, right) => ({
    kind: 'binary',
    op: '||',
    left,
    right,
    loc: index.loc,
  }));

function keyOf(node: Access): string {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isStringLiteral(node.argumentExpression) || ts.isNumericLiteral(node.argumentExpression))
    return node.argumentExpression.text;
  return fail(node, 'Use a literal field name for an object that can change, as in a.x or a["x"]');
}

/** What is known of a reference: the fields that its type declares. */
type Reference = ObjectType & {
  shape: Shape;
  records?: Shape;
  matrix?: true;
  dense?: Sort;
  dictionary?: Sort;
  view?: ViewName;
  views?: ReturnType<typeof viewResult>;
};

const dictionaryItem = '#dictionary element';
const writtenKey = '#dictionary written';

/** A plain string dictionary has no fixed fields. Do not infer a value type from an
 * arbitrary index signature or assume that an uninitialized key exists. */
function dictionary(param: ts.ParameterDeclaration, checker: ts.TypeChecker): Sort | undefined {
  const annotation = parameterType(param, checker);
  const alias =
    annotation &&
    ts.isTypeReferenceNode(annotation) &&
    !annotation.typeArguments &&
    checker.getSymbolAtLocation(annotation.typeName)?.declarations?.[0];
  const type = alias && ts.isTypeAliasDeclaration(alias) && !alias.typeParameters ? alias.type : annotation;
  if (
    !type ||
    !ts.isTypeReferenceNode(type) ||
    type.typeName.getText() !== 'Record' ||
    type.typeArguments?.length !== 2 ||
    type.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword
  )
    return;
  const declarations = checker.getSymbolAtLocation(type.typeName)?.declarations;
  if (!declarations?.length || !declarations.every((d) => platformFile(d.getSourceFile()))) return;
  const actual = checker.getTypeAtLocation(param);
  if (!actual.getStringIndexType() || actual.getProperties().length) return;
  switch (type.typeArguments[1]!.kind) {
    case ts.SyntaxKind.AnyKeyword:
    case ts.SyntaxKind.UnknownKeyword:
      return 'unknown';
    case ts.SyntaxKind.NumberKeyword:
      return 'float64';
    case ts.SyntaxKind.StringKeyword:
      return 'string';
    case ts.SyntaxKind.BooleanKeyword:
      return 'boolean';
    case ts.SyntaxKind.BigIntKeyword:
      return 'bigint';
    default:
      return;
  }
}

function dictionaryRead(lowering: Lowering, access: Access, scope: Scope, mode: Mode, object: Expr, sort: Sort): Typed {
  if (!ts.isElementAccessExpression(access)) return fail(access, 'Use a string key to read a dictionary');
  const loc = location(access);
  const name = lowering.freshCallbackBinding();
  const index: Expr = { kind: 'var', name, loc };
  const value = lowering.expected(access.argumentExpression, scope, mode, 'string');
  const field = (key: string): Expr => ({ kind: 'field', object, field: key, index, loc, entry: mode.entry });
  const check = { expr: field(writtenKey), message: 'A dictionary key must be written before it can be read' };
  return { sort, expr: { kind: 'binding', name, value, loc, check, body: field(dictionaryItem) } };
}

function dictionaryWrite(
  lowering: Lowering,
  scope: Scope,
  object: Expr,
  sort: Sort,
  key: ts.Expression,
  right: ts.Expression,
): Stmt[] {
  const loc = location(key);
  const name = lowering.freshCallbackBinding();
  const index: Expr = { kind: 'var', name, loc };
  const expr: Expr = {
    kind: 'binary',
    op: '!==',
    left: index,
    right: { kind: 'literal', value: '__proto__', loc },
    loc,
  };
  return [
    { kind: 'const', name, expr: lowering.expected(key, scope, {}, 'string'), loc },
    { kind: 'assert', expr, refinement: 'dictionary key other than __proto__', loc },
    { kind: 'write', object, field: dictionaryItem, index, value: lowering.expected(right, scope, {}, sort), loc },
    { kind: 'write', object, field: writtenKey, index, value: { kind: 'literal', value: true, loc }, loc },
  ];
}

function callable(node: ts.Node): Callable | undefined {
  if (ts.isFunctionDeclaration(node) && node.name && node.body && ts.isSourceFile(node.parent) && !trustedBody(node))
    return node as Callable;
  if (!inertArrowBinding(node) || !arrowBinding(node) || !ts.isBlock(node.initializer.body)) return;
  const statement = node.parent.parent;
  if (ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent) && !trustedBody(statement))
    return node.initializer as Callable;
}

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node;

/** The target of an assignment, `++` or `--`. */
export function written(node: ts.Node): ts.Expression | undefined {
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
      ? unwrap(node.left)
      : undefined;
  }
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    return compoundOperator(node.operator) ? unwrap(node.operand) : undefined;
}

// Both the value and the cell must use exactly the same unconstrained T.
// Keep this heap local to a direct write rather than instantiating it for an
// arbitrary caller which might also know the concrete element type.
function genericArrayWriter(fn: Callable, checker: ts.TypeChecker): boolean {
  const generic = fn.typeParameters?.length === 1 && fn.typeParameters[0];
  const [array, value] = fn.parameters;
  if (!generic || generic.constraint || isAsync(fn) || fn.parameters.length !== 2 || !array || !value) return false;
  const type = checker.getTypeAtLocation(generic);
  const signature = checker.getSignatureFromDeclaration(fn);
  if (
    !signature ||
    !(checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Void) ||
    !checker.isArrayType(checker.getTypeAtLocation(array)) ||
    checker.getIndexTypeOfType(checker.getTypeAtLocation(array), ts.IndexKind.Number) !== type ||
    checker.getTypeAtLocation(value) !== type
  )
    return false;
  const body = fn.body.statements.filter(
    (s) =>
      !(
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        marker(checker, s.expression) &&
        generated(s.expression)
      ),
  );
  const statement = body[0];
  if (body.length !== 1 || !statement || !ts.isExpressionStatement(statement)) return false;
  const store = statement.expression;
  return (
    ts.isBinaryExpression(store) &&
    store.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isElementAccessExpression(store.left) &&
    ts.isIdentifier(store.left.expression) &&
    checker.getSymbolAtLocation(store.left.expression)?.valueDeclaration === array &&
    ts.isIdentifier(store.right) &&
    checker.getSymbolAtLocation(store.right)?.valueDeclaration === value
  );
}

/** A void writer can use the storage described by a direct record constraint.
 * No result or other parameter can depend on the caller's narrower type. */
function writerConstraint(fn: Callable, checker: ts.TypeChecker) {
  const generic = fn.typeParameters?.length === 1 && fn.typeParameters[0];
  if (!generic || !generic.constraint || isAsync(fn) || !ts.isBlock(fn.body)) return;
  const body = fn.body.statements.filter(
    (s) =>
      !(
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        marker(checker, s.expression) &&
        generated(s.expression)
      ),
  );
  if (body.length !== 1) return;
  const statement = body[0]!;
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isBinaryExpression(statement.expression) ||
    statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(statement.expression.left)
  )
    return;
  const { left, right } = statement.expression;
  if (!ts.isIdentifier(left.expression) || !ts.isIdentifier(right)) return;
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature || !(checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Void)) return;
  const [receiver, source] = fn.parameters;
  if (
    fn.parameters.length !== 2 ||
    !receiver ||
    !source ||
    !ts.isIdentifier(receiver.name) ||
    !ts.isIdentifier(source.name) ||
    checker.getSymbolAtLocation(left.expression)?.valueDeclaration !== receiver ||
    checker.getSymbolAtLocation(right)?.valueDeclaration !== source ||
    checker.getTypeAtLocation(receiver) !== checker.getTypeAtLocation(generic) ||
    !(
      checker.getTypeAtLocation(source).flags &
      (ts.TypeFlags.String | ts.TypeFlags.Boolean | ts.TypeFlags.Number | ts.TypeFlags.BigInt)
    )
  )
    return;
  const type = checker.getTypeFromTypeNode(generic.constraint);
  if (!isObject(type, checker)) return;
  return { receiver, type, annotation: generic.constraint };
}

/** Whether an expression is a parameter of the function, a const for one, or an object in a field of one. */
function fromParameter(node: ts.Expression, fn: Callable, checker: ts.TypeChecker, depth = 0): boolean {
  const at = unwrap(node);
  if (
    ts.isPropertyAccessExpression(at) ||
    (ts.isElementAccessExpression(at) && ts.isStringLiteral(at.argumentExpression))
  )
    return fromParameter(at.expression, fn, checker, depth);
  if (!ts.isIdentifier(at) || depth > 20) return false;
  const declaration = checker.getSymbolAtLocation(at)?.valueDeclaration;
  if (!declaration) return false;
  if (ts.isParameter(declaration))
    return (
      declaration.parent === fn &&
      (isObject(checker.getTypeAtLocation(declaration), checker) ||
        recordUnion(checker.getTypeAtLocation(declaration), checker) ||
        (fn.typeParameters && writerConstraint(fn, checker)?.receiver === declaration) ||
        (isAsync(fn) && checker.isArrayType(checker.getTypeAtLocation(declaration))))
    );
  return (
    ts.isVariableDeclaration(declaration) &&
    !!declaration.initializer &&
    fromParameter(declaration.initializer, fn, checker, depth + 1)
  );
}

function some(node: ts.Node, test: (node: ts.Node) => boolean): boolean {
  return test(node) || !!ts.forEachChild(node, (child) => some(child, test));
}

/** The function of the project that a call names. */
function calleeOf(node: ts.Node, checker: ts.TypeChecker): Callable | undefined {
  if (!ts.isCallExpression(node)) return;
  const target = node.expression;
  if (!ts.isIdentifier(target)) {
    if (!ts.isPropertyAccessExpression(target) || target.questionDotToken || !ts.isIdentifier(target.expression))
      return;
    if (!checker.getSymbolAtLocation(target.expression)?.declarations?.some(ts.isNamespaceImport)) return;
  }
  const found = resolveSymbol(target, checker)?.declarations?.map(callable).filter(Boolean);
  return found?.length === 1 ? found[0] : undefined;
}

// A direct comparison needs heap identities even when the function never writes.
function comparesRecords(node: ts.Node, fn: Callable, checker: ts.TypeChecker) {
  if (
    !ts.isBinaryExpression(node) ||
    (node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
      node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken)
  )
    return false;
  // Object keys in a Map already have an identity in the collection model.
  if (
    fn.parameters.some((p) => {
      const annotation = parameterType(p, checker);
      return (
        annotation &&
        ts.isTypeReferenceNode(annotation) &&
        ['Map', 'WeakMap', 'ReadonlyMap'].includes(annotation.typeName.getText())
      );
    })
  )
    return false;
  return [node.left, node.right].every((value) => {
    if (!ts.isIdentifier(value)) return false;
    const parameter = checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter) || parameter.parent !== fn) return false;
    const type = checker.getTypeAtLocation(parameter);
    if (dictionary(parameter, checker) === 'unknown') return true;
    // Keep method-bearing types and opaque callbacks on their existing path.
    // Only a plain data record contributes shared fields to the heap here.
    return (
      !checker.isTupleType(type) &&
      isObject(type, checker) &&
      !scalarIn(type, checker) &&
      type.getProperties().every((field) => {
        const member = field.valueDeclaration;
        return !!member && ts.isPropertySignature(member) && !checker.getTypeOfSymbol(field).getCallSignatures().length;
      })
    );
  });
}

/** Whether a value of the type is an object that a function could change through a field, or a tuple with such elements. */
function isObject(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (checker.isTupleType(type)) return true;
  return (
    !!(type.flags & ts.TypeFlags.Object) &&
    !checker.isArrayLikeType(type) &&
    !type.getCallSignatures().length &&
    !type.getConstructSignatures().length &&
    type.getProperties().length > 0 &&
    // A Date, a Map or another object of a library has a state that its fields do not show.
    !type.getProperties().some((p) => p.declarations?.some((d) => d.getSourceFile().isDeclarationFile))
  );
}

function recordUnion(type: ts.Type, checker: ts.TypeChecker): type is ts.UnionType {
  return type.isUnion() && type.types.every((t) => isObject(t, checker) && !checker.isTupleType(t));
}

/** A direct field uses the heap so a write can also affect a view reached by another path. */
function viewRecord(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const type = checker.getTypeAtLocation(param);
  if (
    !(type.flags & ts.TypeFlags.Object) ||
    checker.isArrayLikeType(type) ||
    type.symbol?.declarations?.some((d) => d.getSourceFile().isDeclarationFile)
  )
    return false;
  return type
    .getProperties()
    .some(
      (field) =>
        field.declarations?.some(ts.isPropertySignature) &&
        !!viewOf(checker.getNonNullableType(checker.getTypeOfSymbol(field))) &&
        readKeys(param.name, checker).has(field.name),
    );
}

/** A full-buffer random fill from the Node module, in a statement that discards the returned view. */
export function randomFill(call: ts.Node, checker: ts.TypeChecker): call is ts.CallExpression {
  if (
    !ts.isCallExpression(call) ||
    ts.isOptionalChain(call) ||
    !ts.isExpressionStatement(call.parent) ||
    call.arguments.length !== 1
  )
    return false;
  const access = call.expression;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.name.text !== 'randomFillSync' ||
    !ts.isIdentifier(access.expression)
  )
    return false;
  const binding = checker.getSymbolAtLocation(access.expression)?.declarations?.[0];
  if (!binding || !(ts.isImportClause(binding) || ts.isNamespaceImport(binding))) return false;
  const source = ts.findAncestor(binding, ts.isImportDeclaration)?.moduleSpecifier;
  const declared = checker.getSymbolAtLocation(access.name)?.declarations;
  return (
    !!source &&
    ts.isStringLiteral(source) &&
    source.text === 'node:crypto' &&
    !!declared?.length &&
    declared.every((d) => platformFile(d.getSourceFile()))
  );
}

/** The name of a method that the expression calls on a typed array, and the kind of that array. */
function viewCall(node: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: owner, name } = node.expression;
  const view = viewOf(checker.getTypeAtLocation(owner));
  return (
    view && {
      node,
      owner,
      view,
      method: name.text,
      optional: node.questionDotToken ?? node.expression.questionDotToken,
    }
  );
}

/** Only the one-argument overload allocates a zero-initialized Buffer without converting a fill value. */
function zeroBuffer(node: ts.Expression, checker: ts.TypeChecker): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    !ts.isOptionalChain(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'alloc' &&
    platformGlobal(node.expression.expression, checker) &&
    node.expression.expression.text === 'Buffer' &&
    node.arguments.length === 1 &&
    !!(checker.getTypeAtLocation(node.arguments[0]!).flags & ts.TypeFlags.NumberLike)
  );
}

/** The kind of a typed array that `new`, `Buffer.alloc` or `slice` makes in this expression. */
function newViewOf(node: ts.Expression, checker: ts.TypeChecker): ViewName | undefined {
  if (zeroBuffer(node, checker)) return 'Uint8Array';
  const call = viewCall(node, checker);
  if (call) return call.method === 'slice' || call.method === 'subarray' ? call.view : undefined;
  return ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    builtIn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration)
    ? viewOf(checker.getTypeAtLocation(node))
    : undefined;
}

/** Only a built-in allocation and slices of it rule out Node's Buffer. Follow immutable aliases. */
function freshView(node: ts.Expression, checker: ts.TypeChecker, depth = 0): boolean {
  if (depth > 20) return false;
  const value = unwrap(node);
  if (ts.isNewExpression(value)) return !!newViewOf(value, checker);
  const call = viewCall(value, checker);
  if (call) return call.method === 'slice' && freshView(call.owner, checker, depth + 1);
  const declaration = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  return (
    !!declaration &&
    ts.isVariableDeclaration(declaration) &&
    !!(declaration.parent.flags & ts.NodeFlags.Const) &&
    !!declaration.initializer &&
    freshView(declaration.initializer, checker, depth + 1)
  );
}

/** Leave arrays of records to the record checker, which diagnoses a field of one of their elements. */
function scalarArray(node: ts.Expression, checker: ts.TypeChecker) {
  const type = checker.getTypeAtLocation(node);
  if (!checker.isArrayType(type)) return false;
  const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  return !!element && !(element.flags & ts.TypeFlags.Object);
}

function numericMatrix(annotation: ts.TypeNode | undefined, checker: ts.TypeChecker) {
  const outer = arrayType(annotation, checker);
  return !!outer && arrayType(outer.element, checker)?.element.kind === ts.SyntaxKind.NumberKeyword;
}

// The two arrays may coincide only when both are empty. In that case
// the loop never runs, so the record columns remain valid in either case.
function projectedRecords(fn: Callable, param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const statements = fn.body.statements.filter(
    (s) =>
      !(
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        marker(checker, s.expression) &&
        generated(s.expression)
      ),
  );
  const [loop] = statements;
  if (
    statements.length !== 1 ||
    !loop ||
    !ts.isForOfStatement(loop) ||
    loop.awaitModifier ||
    !ts.isIdentifier(loop.expression) ||
    checker.getSymbolAtLocation(loop.expression)?.valueDeclaration !== param ||
    !ts.isVariableDeclarationList(loop.initializer)
  )
    return;
  const binding = loop.initializer.declarations[0];
  const body = ts.isBlock(loop.statement) ? loop.statement.statements : [loop.statement];
  const statement = body[0];
  if (
    !binding ||
    !ts.isIdentifier(binding.name) ||
    !statement ||
    body.length !== 1 ||
    !ts.isExpressionStatement(statement)
  )
    return;
  const call = statement.expression;
  if (
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression) ||
    arrayChange(call) !== 'push' ||
    call.arguments.length !== 1
  )
    return;
  const receiver = call.expression.expression;
  const value = call.arguments[0]!;
  if (
    !ts.isIdentifier(receiver) ||
    !ts.isPropertyAccessExpression(value) ||
    !ts.isIdentifier(value.expression) ||
    checker.getSymbolAtLocation(value.expression)?.valueDeclaration !== binding
  )
    return;
  const output = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
  if (
    !output ||
    !ts.isParameter(output) ||
    output === param ||
    output.parent !== fn ||
    fn.parameters.length !== 2 ||
    !scalarArray(receiver, checker)
  )
    return;
  const input = arrayType(parameterType(param, checker), checker);
  if (
    input &&
    checker.isArrayType(checker.getTypeAtLocation(param)) &&
    isObject(checker.getTypeFromTypeNode(input.element), checker)
  )
    return input.element;
}

// Direct indexed stores on dictionaries and dense arrays use the same heap as arrays
// reached through object fields. Include callers so aliases stay visible.
function indexedStore(fn: Callable, node: ts.Node, checker: ts.TypeChecker, projected = false) {
  if (!ts.isExpressionStatement(node.parent)) return false;
  const target = written(node);
  if (target && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (ts.isPropertyAccessExpression(target) && target.name.text === 'length')
      return storesInto(fn, node, target.expression, checker, projected, false);
    if (ts.isElementAccessExpression(target)) {
      const row = unwrap(target.expression);
      if (ts.isElementAccessExpression(row) && ts.isIdentifier(row.expression)) {
        const matrix = checker.getSymbolAtLocation(row.expression)?.valueDeclaration;
        if (
          matrix &&
          ts.isParameter(matrix) &&
          matrix.parent === fn &&
          numericMatrix(parameterType(matrix, checker), checker)
        )
          return true;
      }
    }
    const targets = ts.isArrayLiteralExpression(target) ? target.elements.map(unwrap) : [target];
    return targets.some(
      (at) => ts.isElementAccessExpression(at) && storesInto(fn, node, at.expression, checker, projected, true),
    );
  }
  return (
    arrayChange(node) &&
    storesInto(
      fn,
      node,
      ((node as ts.CallExpression).expression as ts.PropertyAccessExpression).expression,
      checker,
      projected,
      false,
    )
  );
}

// Every binary64 value fits a float64 element. Other numeric annotations can restrict the range.
function restrictedElement(node: ts.TypeNode, checker: ts.TypeChecker) {
  const numeric = numericAnnotationName(node, checker);
  return !!numeric && numeric !== 'float64';
}

/** Whether the receiver of a store is a parameter with a dictionary, or a dense array without `readonly`. */
function storesInto(
  fn: Callable,
  node: ts.Node,
  receiver: ts.Expression,
  checker: ts.TypeChecker,
  projected: boolean,
  assigned: boolean,
) {
  if (!ts.isIdentifier(receiver)) return false;
  const param = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
  if (
    !param ||
    !ts.isParameter(param) ||
    param.parent !== fn ||
    param.dotDotDotToken ||
    !parameterType(param, checker) ||
    isLemma(fn) ||
    proofOnly(fn)
  )
    return false;
  // An isolated callback is checked as part of its caller, with readonly parameters.
  if (projected && ts.findAncestor(node, ts.isFunctionLike) !== fn) return false;
  if (assigned && dictionary(param, checker)) return true;
  const type = checker.getTypeAtLocation(param);
  const annotation = arrayType(parameterType(param, checker), checker);
  if (!annotation || annotation.readonly || restrictedElement(annotation.element, checker)) return false;
  const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (element && element.flags & ts.TypeFlags.TypeParameter) return genericArrayWriter(fn, checker);
  return (
    checker.isArrayType(type) &&
    !!element &&
    (isObject(element, checker) ||
      !!(element.flags & (ts.TypeFlags.Number | ts.TypeFlags.String | ts.TypeFlags.BigInt | ts.TypeFlags.Boolean)))
  );
}
const changers = new WeakMap<ts.TypeChecker, Map<string, Set<ts.Node>>>();

/**
 * The top-level functions of the files that assign to a field of an object parameter, and those that call one. A
 * function with `@trusted` is none, because nothing reads its body.
 */
export function objectChangers(
  files: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  projected = false,
): Set<ts.Node> {
  const key = (projected ? 'projected:' : '') + files.map((file) => file.fileName).join('\n');
  const known = changers.get(checker) ?? new Map<string, Set<ts.Node>>();
  changers.set(checker, known);
  const before = known.get(key);
  if (before) return before;
  const all = files.flatMap((file) =>
    file.isDeclarationFile ? [] : [...declarations(file)].map(callable).filter((fn) => !!fn),
  );
  const found = new Set<ts.Node>(
    all.filter((fn) => {
      const signature = checker.getSignatureFromDeclaration(fn);
      if (signature) {
        const result = checker.getReturnTypeOfSignature(signature);
        if (viewOf(result) || nullableView(result, checker) || viewResult(result, checker)) return true;
      }
      if (fn.parameters.some((p) => viewRecord(p, checker))) return true;
      return some(fn.body, (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          arrayChange(node) &&
          scalarArray(node.expression.expression, checker) &&
          fromParameter(node.expression.expression, fn, checker)
        )
          return true;
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.getText() === 'Object.assign' &&
          node.arguments[0] &&
          fromParameter(node.arguments[0], fn, checker)
        )
          return true;
        if (resetStore(node, checker)?.parameter.parent === fn) return true;
        if (comparesRecords(node, fn, checker)) return true;
        if (randomFill(node, checker) || indexedStore(fn, node, checker, projected)) return true;
        if (
          ts.isVariableDeclaration(node) &&
          ts.isVariableDeclarationList(node.parent) &&
          node.parent.flags & ts.NodeFlags.Let &&
          node.initializer &&
          viewOf(checker.getTypeAtLocation(node.initializer))
        )
          return true;
        const target = written(node);
        // A typed array can share its elements with every other one, and a new one has an identity.
        if (ts.isExpression(node) && newViewOf(node, checker)) return true;
        if (ts.isExpression(node) && /^(?:fill|set|setUint32)$/.test(viewCall(node, checker)?.method ?? ''))
          return true;
        if (target && ts.isElementAccessExpression(target) && viewOf(checker.getTypeAtLocation(target.expression)))
          return true;
        if (target && (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)))
          return some(
            target,
            (part) =>
              (ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part)) &&
              (fromParameter(part.expression, fn, checker) || !!viewOf(checker.getTypeAtLocation(part.expression))),
          );
        return (
          !!target &&
          (ts.isPropertyAccessExpression(target) ||
            (ts.isElementAccessExpression(target) &&
              (ts.isStringLiteral(target.argumentExpression) ||
                checker.isTupleType(checker.getTypeAtLocation(target.expression)) ||
                scalarArray(target.expression, checker)))) &&
          fromParameter(target.expression, fn, checker)
        );
      });
    }),
  );
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const fn of all)
      if (!found.has(fn) && some(fn.body, (node) => found.has(calleeOf(node, checker)!))) found.add(fn);
  }
  known.set(key, found);
  return found;
}

/** A structural subtype can omit the declaration of an optional field, hiding a getter or
 * a value of a different type. Check the original shape, even through a const alias. */
function checkFields(at: ts.Node, given: Shape, wanted: Shape) {
  for (const field of wanted) {
    const found = given.find(({ name }) => name === field.name);
    if (!found) fail(at, 'Declare the field ' + field.name + ' in the type of this object, even when it is optional');
    if (typeof field.sort !== 'string' && typeof found.sort !== 'string') checkFields(at, found.sort, field.sort);
  }
}

function hasArrays(shape: Shape): boolean {
  return shape.some((field) => field.array || (typeof field.sort !== 'string' && hasArrays(field.sort)));
}

const scalars = new Set<Sort>(['number', 'float64', 'bigint', 'boolean', 'string']);
const fieldTypes = 'number, int, float64, bigint, boolean, string or an object with such fields';
const copyName = (name: string) => name + ' (body)';

function readView(lowering: Lowering, access: Access, scope: Scope, mode: Mode, object: Expr, view: ViewName): Typed {
  const loc = location(access);
  if (ts.isPropertyAccessExpression(access)) {
    const key = access.name.text;
    if (
      view === 'DataView' ? key !== 'byteLength' : key !== 'length' && !(key === 'byteLength' && view === 'Uint8Array')
    )
      fail(
        access,
        view === 'DataView' ? 'Read byteLength of the DataView' : `Read the length or an element of the ${view}`,
      );
    return { sort: 'number', expr: { kind: 'field', object, field: 'length', entry: mode.entry, loc } };
  }
  if (view === 'DataView') fail(access, 'Read byteLength of the DataView');
  const { key, declared } = element(() => {}, view);
  if (
    ts.isBinaryExpression(access.parent) &&
    access.parent.left === access &&
    access.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    return once(lowering, { sort: 'object', expr: object }, (owner) =>
      once(lowering, lowering.expression(access.argumentExpression, scope, mode), (value) => {
        const index = convert(value, 'number', access.argumentExpression);
        const op = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
        const length: Expr = { kind: 'field', object: owner.expr, field: 'length', entry: mode.entry, loc };
        const inside = op('&&', op('<=', { kind: 'literal', value: 0, loc }, index), op('<', index, length));
        const test =
          value.sort === 'number'
            ? inside
            : op('&&', { kind: 'math', method: 'isSafeInteger', args: [value.expr], loc }, inside);
        const read: Typed = {
          sort: declared.sort as Sort,
          expr: { kind: 'field', object: owner.expr, field: key, index, entry: mode.entry, loc },
        };
        const sort = nullable(read.sort, { null: false, undefined: true });
        return {
          sort,
          expr: {
            kind: 'conditional',
            test,
            yes: convert(read, sort, access),
            else: convert(nothing(undefined, loc), sort, access),
            loc,
          },
        };
      }),
    );
  }
  const index = lowering.expected(access.argumentExpression, scope, mode, 'number');
  return { sort: declared.sort as Sort, expr: { kind: 'field', object, field: key, index, entry: mode.entry, loc } };
}

/** The functions of a module group that use objects which can change. */
export class ObjectWrites {
  private readonly changing: Set<ts.Node>;
  /** The functions that a function of `changing` or of this set passes an object to, or that are in `changing`. */
  private readonly called = new Set<ts.Node>();
  /** Read-only callees whose array arguments are references into the caller's heap. */
  private readonly arrayReaders = new Set<ts.Node>();
  /** Those of `called` that change an object and can lead back to themselves. */
  private readonly recursive = new Set<ts.Node>();
  /** The fields in use. */
  private readonly heap: HeapField[] = [];
  /** A scalar that is optional on only some aliases must stay out of the heap. */
  private readonly mixedPresence = new Set<string>();
  /** The type of each field name that a parameter of these functions declares. */
  private readonly declared = new Map<
    string,
    { type: Pick<Shape[number], 'refinement' | 'optional'> & { sort: Sort }; parameter: string }
  >();
  /** The copies that the calls run, to add to the signatures once every function has one. */
  readonly bodies: Signature[] = [];
  private readonly copyErrors = new Map<string, string>();
  private temporaries = 0;

  constructor(
    files: readonly ts.SourceFile[],
    private readonly checker: ts.TypeChecker,
    private readonly names: Map<ts.Declaration, string>,
    projected: boolean,
    isLeftOut: (name: string) => boolean,
  ) {
    this.changing = objectChangers(files, checker, projected);
    // An unchecked writer must not require a heap copy of an otherwise independent reader.
    const open = [...this.changing].filter((fn) => {
      const name = names.get(functionBinding(fn as Callable));
      return name === undefined || !isLeftOut(name);
    });
    for (let fn = open.pop(); fn; fn = open.pop())
      some((fn as Callable).body, (node) => {
        const callee = calleeOf(node, checker);
        if (!callee || this.called.has(callee) || !names.has(functionBinding(callee))) return false;
        const takesObject = callee.parameters.some((p) => {
          const type = checker.getTypeAtLocation(p);
          return isObject(type, checker) || !!viewOf(type);
        });
        if (!this.changing.has(callee) && !takesObject) {
          // Calls on ordinary local arrays already have a checked non-heap
          // signature. Do not impose its element sort on an unrelated heap.
          if (
            !ts.isCallExpression(node) ||
            !node.arguments.some((arg) => {
              const declaration = ts.isIdentifier(arg) && checker.getSymbolAtLocation(arg)?.valueDeclaration;
              return (
                declaration &&
                ts.isParameter(declaration) &&
                declaration.parent === fn &&
                checker.isArrayType(checker.getTypeAtLocation(declaration))
              );
            })
          )
            return false;
          if (!callee.parameters.some((p) => checker.isArrayType(checker.getTypeAtLocation(p)))) return false;
          this.arrayReaders.add(callee);
        }
        this.called.add(callee);
        open.push(callee);
        return false;
      });
    for (const fn of this.changing) if (!isAsync(fn as Callable) && this.reaches(fn, fn)) this.recursive.add(fn);
  }

  hasViewRecord(node: ts.Node, param: ts.ParameterDeclaration) {
    return this.changing.has(node) && viewRecord(param, this.checker);
  }

  /** Whether the calls in a function can lead to another one. */
  private reaches(from: ts.Node, to: ts.Node, seen = new Set<ts.Node>()): boolean {
    return some((from as Callable).body, (node) => {
      const callee = calleeOf(node, this.checker);
      if (!callee || !this.called.has(callee) || seen.has(callee)) return false;
      seen.add(callee);
      return callee === to || this.reaches(callee, to, seen);
    });
  }

  /**
   * The signature of a function that changes an object, or undefined for any other function. A function that
   * these functions pass an object to gets a copy in `bodies`.
   */
  signature(at: ts.Node, name: string, policy: Policy): Signature | undefined {
    const node = callable(ts.isArrowFunction(at) ? at.parent : at);
    if (!node || node !== at) return;
    if (this.called.has(node)) {
      try {
        const body = this.declare(node, copyName(name), policy, true);
        // Running the body would never end, so each call relies on the contract, which the function itself proves.
        if (this.recursive.has(node)) Object.assign(body.fn, { recursive: true, relies: [name] });
        this.bodies.push(body);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        this.copyErrors.set(name, error.message);
      }
    }
    return this.changing.has(node) ? this.declare(node, name, policy, false) : undefined;
  }

  private declare(node: Callable, name: string, policy: Policy, expanded: boolean): Signature {
    const { checker } = this;
    const writer = writerConstraint(node, checker);
    const genericWrite = !expanded && genericArrayWriter(node, checker);
    if (node.typeParameters && !writer && !genericWrite)
      fail(
        node,
        'A function that takes an object which can change cannot have type parameters. Declare a separate function for each concrete type',
      );
    if (proofOnly(node) || isLemma(node)) fail(node, 'A specification or lemma cannot change an object');
    const known = new Map<string, ObjectType>();
    const async = isAsync(node);
    const promises: NonNullable<Fn['functions']> = {};
    const params: Param[] = [];
    const records: NonNullable<Fn['records']> = [];
    const arrayParams = new Map<string, ts.ParameterDeclaration>();
    let sharedArrays =
      this.arrayReaders.has(node) ||
      async ||
      some(
        node.body,
        (part) =>
          indexedStore(node, part, checker) ||
          (ts.isCallExpression(part) && this.changing.has(calleeOf(part, checker)!)),
      );
    for (const param of node.parameters) {
      if (!ts.isIdentifier(param.name) || param.questionToken || param.dotDotDotToken)
        fail(
          param,
          'A function that takes an object which can change needs named parameters without a question mark or rest syntax',
        );
      if (param.initializer && !literal(param.initializer))
        fail(
          param.initializer,
          'Use a scalar literal as the default in a function that takes an object which can change',
        );
      const id = param.name.text;
      const promise = promiseType(param, checker, policy);
      if (promise) {
        if (expanded) fail(param, 'Await a promise before passing its value to a function that changes an object');
        promises[id] = promise;
        continue;
      }
      const constrained = writer?.receiver === param ? writer : undefined;
      const type = constrained?.type ?? checker.getTypeAtLocation(param);
      // An unknown input carries only a tag and scalar views. It contributes no
      // field facts to the heap, even when it aliases an object being updated.
      if (
        type.flags & ts.TypeFlags.Unknown ||
        (type.flags & ts.TypeFlags.Any && node.parameters.some((p) => dictionary(p, checker) === 'unknown'))
      ) {
        params.push({ name: id, sort: 'unknown' });
        continue;
      }
      const projection = !expanded && !async && projectedRecords(node, param, checker);
      if (projection) {
        const sort = recordShape(projection, checker, policy, reading());
        if (
          !sort?.length ||
          sort.some(
            (field) =>
              typeof field.sort !== 'string' ||
              field.array ||
              field.optional ||
              field.indexed ||
              field.nil ||
              field.when ||
              field.cases,
          )
        )
          fail(param, 'Use a list of records with required scalar fields');
        records.push({ name: id, sort, array: true });
        params.push(...arrayInputs(id, { sort }));
        continue;
      }
      if (numericMatrix(parameterType(param, checker), checker)) {
        if (async || expanded) fail(param, 'Use a numeric matrix in a synchronous function without call expansion');
        declareArray(param, this.heap, 'float64');
        this.declareField(matrixRow, { sort: 'object', keys: 'number' });
        known.set(id, { shape: [], path: id, matrix: true } as Reference);
        params.push({ name: id, sort: 'object', arrayKind: 'ordinary' });
        sharedArrays = true;
        continue;
      }
      const array = arrayType(parameterType(param, checker), checker);
      const cell = array && checker.isArrayType(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      if (array && !array.readonly && cell && isObject(cell, checker)) {
        if (
          async ||
          expanded ||
          node.parameters.some(
            (other) =>
              other !== param &&
              !(
                checker.getTypeAtLocation(other).flags &
                (ts.TypeFlags.Number | ts.TypeFlags.String | ts.TypeFlags.BigInt | ts.TypeFlags.Boolean)
              ),
          )
        )
          fail(
            param,
            'Change a record array with only scalar parameters in a synchronous function without call expansion',
          );
        const records = this.shape(param, cell, array.element, policy);
        for (const field of records) {
          if (
            field.name === '__proto__' ||
            Object.keys(field).some((k) => k !== 'name' && k !== 'sort') ||
            typeof field.sort !== 'string' ||
            !['float64', 'bigint', 'boolean', 'string'].includes(field.sort)
          )
            fail(param, 'Use records with required scalar fields without refinements');
          this.field(records, field.name, param);
        }
        declareArray(param, this.heap, 'object');
        known.set(id, { shape: [], path: id, dense: 'object', records } as Reference);
        params.push({ name: id, sort: 'object', arrayKind: 'ordinary' });
        continue;
      }
      const item = dictionary(param, checker);
      if (item) {
        if (async) fail(param, 'A dictionary write requires a synchronous function');
        const previous = this.heap.find((f) => f.name === dictionaryItem);
        if (previous && previous.sort !== item) fail(param, 'Use the same value type for dictionaries that may alias');
        if (!previous)
          this.heap.push(
            { name: dictionaryItem, sort: item, keys: 'string' },
            { name: writtenKey, sort: 'boolean', keys: 'string' },
          );
        known.set(id, { shape: [], path: id, dictionary: item } as Reference);
        params.push({ name: id, sort: 'object' });
        continue;
      }
      if (type.symbol?.name === 'ArrayBuffer' && builtIn(type.symbol.declarations?.[0])) {
        if (async) fail(param, 'Pass the buffer length instead of sharing a buffer across an await');
        const shape: Shape = [{ name: 'byteLength', ...viewLength }];
        this.oneType(param, shape);
        this.declareField('byteLength', viewLength);
        known.set(id, { shape, path: id } as Reference);
        params.push({ name: id, sort: 'object' });
        continue;
      }
      const view = viewOf(type);
      if (view) {
        if (async) fail(param, `Other code can change ${id} during an await. Pass the values that the function needs`);
        this.declareView(view);
        known.set(id, { shape: [], path: id, view } as Reference);
        params.push({ name: id, sort: 'object', arrayKind: 'view' });
        continue;
      }
      const declared = constrained?.annotation ?? param.type ?? commentType(param);
      const members =
        type.isUnion() && type.types.some((t) => t.flags & ts.TypeFlags.Undefined) && declared
          ? unionMembers(declared)
          : [];
      const present =
        members.length === 2 && members.includes('undefined')
          ? members.find((part) => typeof part !== 'string')
          : undefined;
      const record = present ? checker.getTypeFromTypeNode(present) : type;
      if (recordUnion(record, checker) && declared && !present) {
        if (expanded || async || node.parameters.length !== 1 || schemaPart(declared, checker, policy))
          fail(param, 'Change a union in a synchronous function with one parameter and no call expansion');
        for (const member of record.types) this.refuseClass(param, member);
        // A write to a tag could invalidate every other field. Keep only
        // required scalar fields with the same unrestricted type in each arm.
        const fields = taggedShape(declared, checker, { ...policy, changes: true });
        const shape = fields?.filter(
          (field) =>
            typeof field.sort === 'string' &&
            scalars.has(field.sort) &&
            Object.keys(field).every((key) => key === 'name' || key === 'sort'),
        );
        if (!shape?.length) fail(param, 'Change a required scalar field shared by every member of the union');
        this.oneType(param, shape);
        known.set(id, { shape, path: id } as Reference);
        params.push({ name: id, sort: 'object' });
        continue;
      }
      if (isObject(record, checker)) {
        const annotation = present ?? declared;
        if (schemaPart(annotation, checker, policy))
          fail(
            param,
            'A parameter with the type of a schema has rules that a write could break. Return the new value and validate it with the schema',
          );
        const shape = this.shape(param, record, annotation, policy);
        const nil = present ? 'undefined' : undefined;
        known.set(id, { shape, path: id, nil } as Reference);
        if (async) this.checkShared(param, shape);
        sharedArrays ||= hasArrays(shape);
        params.push({ name: id, sort: 'object', nullable: nil });
        continue;
      }
      let sort: Param['sort'];
      const annotation = parameterType(param, checker);
      // Scalars and their Map or Set are apart from every object that the function changes. Other code can change them
      // during an await.
      const collection = !async && readonlyCollection(annotation, checker);
      try {
        sort =
          (collection && annotatedCollection(annotation, checker, policy)?.sort) ||
          parameterSort(param, checker, policy, true);
      } catch {
        sort = 'unknown';
      }
      const allowed = (part: Sort) => scalars.has(part) || (genericWrite && isGeneric(part));
      if (isCollection(sort) ? !collection : !allowed(isArray(sort) ? elementSort(sort) : sortParts(sort).base!))
        fail(
          param,
          `In a function that takes an object which can change, a parameter is a number, bigint, boolean or string, an array of those, a ReadonlyMap or ReadonlySet of those, or an object. Pass the values of ${id} that the function needs`,
        );
      if (isArray(sort)) arrayParams.set(id, param);
      params.push({ name: id, sort });
    }
    if (
      [...known.values()].some((x) => (x as Reference).dictionary) &&
      (arrayParams.size || [...known.values()].some((x) => !(x as Reference).dictionary))
    )
      fail(node, 'A mutable dictionary could alias another object. Pass only dictionaries and scalar arguments');
    // An ordinary parameter can alias an array in a mutable object, even a
    // readonly parameter. Model both with the same heap in that case.
    if (sharedArrays)
      for (const input of params) {
        if (!isArray(input.sort)) continue;
        const param = arrayParams.get(input.name);
        if (!param) continue; // A column of the unchanged record array.
        const element = arrayType(parameterType(param, checker), checker)?.element;
        const dense = elementSort(input.sort);
        if (!element || !checker.isArrayType(checker.getTypeAtLocation(param)))
          fail(param, 'Give the array a required scalar element type');
        declareArray(
          param,
          this.heap,
          dense,
          restrictedElement(element, checker) || !!literalValues(checker.getTypeFromTypeNode(element)),
        );
        known.set(input.name, { shape: [], path: input.name, dense } as Reference);
        input.sort = 'object';
        input.arrayKind = 'ordinary';
      }
    this.shareLength();
    // Another name for the same array could change its elements or its length. No function can write a field `length`.
    const shapes = [...known.values()].map((x) => (x as Reference).shape);
    if (shapes.some(isPair) && (async || arrayParams.size || shapes.some(hasArrays)))
      fail(
        node,
        async
          ? 'Other code can change the length of an array during an await. Pass the elements of the tuple'
          : 'A tuple can be the same array as another parameter or a field. Pass its elements, or change them in a function without other arrays',
      );
    const signature = checker.getSignatureFromDeclaration(node);
    if (!signature) return fail(node, 'Missing function signature');
    const declared = checker.getReturnTypeOfSignature(signature);
    const result = async ? (fulfilled(declared, checker) ?? fail(node, 'Write the result as Promise<T>')) : declared;
    const returnsVoid = (result.flags & ts.TypeFlags.Void) !== 0;
    const annotation = async ? resultAnnotation(node, checker) : (node.type ?? commentReturnType(node));
    let sort: Sort = 'boolean';
    const matrix = [...known.values()].some((value) => (value as Reference).matrix);
    // An empty outer array can also be supplied as a row or a vector.
    // A length-preserving indexed write cannot turn it into an array of scalars.
    if (matrix && some(node.body, (part) => !!arrayChange(part) || this.changing.has(calleeOf(part, checker)!)))
      fail(
        node,
        'With a numeric matrix, change individual elements without resizing an array or calling another writer',
      );
    const matrixResult = !async && sharedArrays && numericMatrix(annotation, checker);
    const members = annotation && unionMembers(annotation);
    const nonNull = members?.length === 2 && members.includes('null') && members.find((m) => typeof m !== 'string');
    const arrayAnnotation = nonNull || annotation;
    const maybeView = nullableView(result, checker);
    const view = viewOf(result) ?? maybeView;
    const views = viewResult(result, checker);
    const array =
      !matrixResult &&
      !view &&
      !views &&
      !async &&
      arraySort(sharedArrays ? arrayAnnotation : annotation, checker, policy, 'parameter');
    // Keep results made from local literals in the value model. Any return
    // that could expose an input still needs a shared heap reference.
    const sharedResult =
      array &&
      sharedArrays &&
      some(node.body, (part) => {
        if (!ts.isReturnStatement(part) || !part.expression || ts.findAncestor(part, ts.isFunctionLike) !== node)
          return false;
        const value = unwrap(part.expression);
        if (ts.isArrayLiteralExpression(value)) return false;
        const binding = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
        return !(
          binding &&
          ts.isVariableDeclaration(binding) &&
          binding.parent.flags & ts.NodeFlags.Const &&
          binding.initializer &&
          ts.isArrayLiteralExpression(unwrap(binding.initializer)) &&
          ts.findAncestor(binding, ts.isFunctionLike) === node
        );
      });
    const output = sharedResult && array;
    const newArray = !sharedResult && array;
    if (newArray && expanded)
      fail(node, 'It changes an object and returns an array, so another function cannot call it');
    const arrayResult = newArray || undefined;
    let reference: Reference | undefined;
    if (arrayResult) sort = 'number';
    else if (views) {
      if (async || expanded || this.recursive.has(node))
        fail(
          node,
          'Return a list or choice of typed arrays only from a synchronous function without checked callers or recursion',
        );
      for (const kind of views.kinds) this.declareView(kind);
      this.shareLength();
      reference = { shape: [], views };
      sort = 'object';
    } else if (matrixResult) {
      if (expanded) fail(node, 'Return a matrix from a function without call expansion');
      this.declareField(matrixRow, { sort: 'object', keys: 'number' });
      reference = { shape: [], matrix: true };
      sort = 'object';
    } else if (view) {
      if (async)
        fail(node, 'Other code can change a typed array during an await. Return the values that the caller needs');
      if (this.recursive.has(node))
        fail(
          node,
          'A function that calls itself cannot return a typed array. Write to an array that the caller passes',
        );
      this.declareView(view);
      this.shareLength();
      if (maybeView && expanded)
        fail(node, 'A function that returns a typed array or null cannot be called from another checked function');
      reference = { shape: [], view, ...(maybeView && { nil: 'null' as const }) };
      sort = 'object';
    } else if (output) {
      const dense = elementSort(output);
      if (nonNull && expanded) fail(node, 'Return a nullable array from a function without call expansion');
      const element = arrayType(arrayAnnotation, checker)!.element;
      if (
        ![...known.values()].some((input) => (input as Reference).dense === dense) ||
        numericAnnotationName(element, checker) ||
        literalValues(checker.getTypeFromTypeNode(element))
      )
        fail(node, 'Return an array parameter with the same unrefined element type');
      reference = { shape: [], dense, ...(nonNull && { nil: 'null' as const }) };
      sort = 'object';
    } else if (
      !async &&
      !this.recursive.has(node) &&
      this.changing.has(node) &&
      annotation &&
      isObject(result, checker) &&
      !checker.isTupleType(result)
    ) {
      reference = { shape: this.shape(annotation, result, annotation, policy) };
      sort = 'object';
    } else if (!returnsVoid) {
      try {
        sort = scalarSort(result, node, annotation, checker, policy, false);
      } catch {
        sort = 'unknown';
      }
      if (!scalars.has(sortParts(sort).base!))
        fail(
          annotation ?? node,
          'A function that takes an object which can change returns a number, bigint, boolean, string or nothing, or an array of those if it is synchronous and takes no array that can change',
        );
    }
    const fn: Fn = {
      heap: this.heap,
      ...(maybeView && { nullable: true }),
      ...(records.length && { records }),
      ...(async && { promise: true }),
      ...(Object.keys(promises).length && { functions: promises }),
      ...(expanded && { expanded }),
      ...(returnsVoid && { void: true }),
      ...(output && nonNull && { nullable: true as const }),
      ...(arrayResult && { arrayResult }),
      ...(arrayResult && !arrayType(annotation, checker)?.readonly && { newArray: true as const }),
      lemma: false,
      spec: false,
      loc: location(node),
      name,
      params,
      sort,
      requires: [],
      ensures: [],
      body: [],
    };
    // A clause that the code calls itself has types of its own, which nothing compares with these.
    for (const statement of node.body.statements) {
      const call = ts.isExpressionStatement(statement) ? statement.expression : undefined;
      if (call && ts.isCallExpression(call) && marker(checker, call) && !generated(call))
        fail(call, 'Write the contract of a function that changes an object as JSDoc tags');
    }
    return {
      declaration: node,
      policy,
      returnsVoid,
      preconditions: 0,
      objects: new Map(),
      methods: { ...this.forms(known), result: reference },
      fn,
    };
  }

  private declareField(name: string, declared: Omit<HeapField, 'name'>) {
    if (!this.heap.some((field) => field.name === name)) this.heap.push({ name, ...declared });
  }

  /** The fields of a typed array of this kind. */
  private readonly declareView = (view: ViewName) =>
    element((name, declared) => this.declareField(name, declared), view);

  /** An array and a typed array have one field for the length, which can be greater for a typed array. */
  private shareLength() {
    const [first, ...others] = this.heap.filter(({ name }) => name === 'length');
    if (!this.heap.some(({ name }) => name === '#view start')) return;
    first!.refinement = viewLength.refinement;
    for (const other of others) this.heap.splice(this.heap.indexOf(other), 1);
  }

  // A fresh heap at an await satisfies the declared types. TypeScript cannot protect refinements
  // from another writer, so never rely on them in a shared object, including nested objects.
  private checkShared(at: ts.Node, shape: Shape) {
    for (const { name, sort, refinement } of shape) {
      if (typeof sort !== 'string') this.checkShared(at, sort);
      else if (refinement || sortParts(sort).base === 'number' || sortParts(sort).base === 'float32')
        fail(at, `Other code can store any number in ${name} during an await. Use a number field without a refinement`);
    }
  }

  /** The fields of an object parameter. */
  private shape(at: ts.Node, type: ts.Type, annotation: ts.TypeNode | undefined, policy: Policy): Shape {
    this.refuseClass(at, type);
    const pair = pairShape(annotation, this.checker, { ...policy, changes: true });
    if (pair) {
      this.oneType(at, pair);
      return pair;
    }
    // Expand only named keys, using the same heap field as a fixed
    // property of another parameter. A dynamic key could change any field.
    const dictionaries = type
      .getProperties()
      .filter((p) => this.checker.getTypeOfSymbol(p).getStringIndexType()?.flags === ts.TypeFlags.String);
    const keys = ts.isParameter(at) && dictionaries.length ? readKeys(at.name, this.checker) : undefined;
    const nestedDictionary = keys && dictionaries.some((p) => keys.get(p.name)?.size);
    const shape = recordShape(
      annotation,
      this.checker,
      { ...policy, changes: true },
      {
        ...(nestedDictionary ? { ...reading(() => keys), all: true } : reading()),
        arrays: true,
        heapView: viewOf,
        unions: (node) => {
          const field = this.checker.getTypeFromTypeNode(node);
          if (field.isUnion() && field.types.every((t) => t.flags & ts.TypeFlags.Object))
            fail(
              node,
              'A field of an object that can change cannot hold a tagged union. Pass the tag and the scalar fields the function needs separately',
            );
          return undefined;
        },
      },
    );
    if (!shape) return fail(at, `Expected an object type with fields that are ${fieldTypes}`);
    for (const field of shape) {
      const kind = field.sort === 'object' && viewNamed(field.refinement);
      if (kind) this.declareView(kind);
    }
    this.oneType(at, shape);
    arrayFields(at, this.heap, shape);
    return shape;
  }

  private scalarStores?: boolean;

  /** Replacing even an ancestor can change the fields seen through a second path. */
  private onlyScalarStores(): boolean {
    return (this.scalarStores ??= [...this.changing, ...this.called].every((node) => {
      const fn = node as Callable;
      if (isAsync(fn)) return false;
      return !some(fn.body, (part) => {
        const target = written(part);
        if (!target || ts.isIdentifier(target)) return false;
        if (!ts.isPropertyAccessExpression(target)) return true;
        const scalar =
          ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike;
        return !(this.checker.getTypeAtLocation(target).flags & scalar);
      });
    }));
  }

  /**
   * Refuses a field name with two types, also for a field that no function reads. TypeScript lets an object with an
   * `int` field be passed or stored where the field is a `number`, and a write there would break the first type.
   */
  private oneType(at: ts.Node, shape: Shape) {
    for (const { name, sort, ...rest } of shape) {
      const nested = typeof sort === 'string' ? undefined : sort;
      const type = {
        sort: nested ? 'object' : (sort as Sort),
        ...rest,
        ...(nested && { children: nested.map((child) => child.name).toSorted() }),
      };
      const text = (of: typeof type) =>
        (of.sort === 'object'
          ? 'an object'
          : (of.refinement ?? { number: 'int', float64: 'number' }[of.sort as string] ?? of.sort)) +
        (of.array ? '[]' : '') +
        (Object.keys(of).some((key) => key !== 'sort' && key !== 'refinement' && key !== 'children' && key !== 'array')
          ? ' in an optional field or a union'
          : '');
      const first = this.declared.get(name);
      if (!first) {
        let parameter = '';
        if (ts.isParameter(at)) {
          const fn = at.parent;
          const label = ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn.name;
          parameter = ` (parameter ${at.name.getText()}${label ? ' of ' + label.getText() : ''})`;
        }
        this.declared.set(name, { type, parameter });
      } else if (
        JSON.stringify(first.type) !== JSON.stringify(type) &&
        !(
          nested &&
          this.onlyScalarStores() &&
          JSON.stringify({ ...first.type, children: type.children }) === JSON.stringify(type)
        )
      ) {
        const declared = first.type;
        // A missing field has no heap representation compatible with a required
        // one. Defer the refusal until the first access, in either declaration order.
        const optional = type.optional ? type : declared;
        const required = type.optional ? declared : type;
        if (
          optional.optional &&
          !required.optional &&
          scalars.has(required.sort) &&
          optional.sort === required.sort + '|undefined' &&
          optional.refinement === required.refinement &&
          [required, optional].every((field) =>
            Object.keys(field).every((key) => ['sort', 'optional', 'refinement'].includes(key)),
          ) &&
          !this.heap.some((field) => field.name === name)
        ) {
          this.mixedPresence.add(name);
          continue;
        }
        if (type.sort === 'object' && declared.sort === 'object')
          fail(
            at,
            `The field ${name} can be replaced through another alias. Declare the same fields in both nested objects`,
          );
        fail(
          at,
          `The field ${name} is ${text(type)} here and ${text(declared)} in another object that can change${first.parameter}. Two such objects can be the same one, so give the fields one type or different names`,
        );
      }
      if (nested) this.oneType(at, nested);
    }
  }

  /** A write would have to keep the invariants of the class, which only its methods are checked for. */
  private refuseClass(at: ts.Node, type: ts.Type) {
    if (
      type.symbol &&
      type.symbol.flags & ts.SymbolFlags.Class &&
      !plainInstances(
        type.symbol.valueDeclaration,
        this.checker,
        ts.isParameter(at) &&
          ts.isFunctionDeclaration(at.parent) &&
          !!at.parent.body?.statements.some(
            (s) =>
              ts.isExpressionStatement(s) &&
              ts.isCallExpression(s.expression) &&
              generated(s.expression) &&
              marker(this.checker, s.expression) === 'ensures',
          ),
      )
    )
      fail(
        at,
        `${type.symbol.name} is a class, and only its methods can change an instance. Move the code that changes it to a method of the class`,
      );
  }

  /** The type of a field, which the functions then use. */
  private field(
    shape: Shape,
    key: string,
    node: ts.Node,
    write = false,
  ): { sort: Sort; refinement?: string; shape?: Shape; dense?: Sort; view?: ViewName; optional?: true } {
    if (this.mixedPresence.has(key))
      fail(
        node,
        `The field ${key} is optional in only some objects that can change. Give it the same type in all of them`,
      );
    const found = shape.find(({ name }) => name === key);
    if (!found) {
      refuseKey(node, shape, key);
      return fail(node, `${key} is not a data field with a type that a checked function can read`);
    }
    // An array has a length that a write changes together with its elements.
    if (key === 'length') fail(node, 'A field named length is unsupported in an object that can change');
    const view = found.sort === 'object' && viewNamed(found.refinement);
    if (view) {
      this.declareField(key, { sort: 'object', nullable: !!found.optional });
      return { sort: 'object', shape: [], view, optional: found.optional };
    }
    const store = write && found.indexed && found.sort === 'string|undefined';
    if (found.nil || (found.indexed && !store) || found.tag || found.when || found.cases)
      fail(
        node,
        `The field ${key} can be missing or belongs to a union, which is unsupported in an object that can change. Declare it as a required field`,
      );
    if (found.array) {
      if (typeof found.sort !== 'string')
        fail(node, 'Leave the array of records untouched in a function that changes an object');
      if (!this.heap.some(({ name }) => name === key)) this.heap.push({ name: key, sort: 'object' });
      return { sort: 'object', shape: [], dense: found.sort };
    }
    const nested = typeof found.sort === 'string' ? undefined : found.sort;
    const sort = nested ? 'object' : (found.sort as Sort);
    if (isNullable(sort) && found.refinement)
      fail(node, `A refinement on a nullable field is unsupported. Give ${key} a scalar type without a refinement`);
    if (!nested && !scalars.has(sortParts(sort).base!))
      fail(node, `The field ${key} is unsupported in an object that can change. Its type must be ${fieldTypes}`);
    const refinement = nested ? undefined : found.refinement;
    if (!this.heap.some(({ name }) => name === key))
      this.heap.push({ name: key, sort, ...(refinement && { refinement }) });
    return { sort, ...(refinement && { refinement }), ...(nested && { shape: nested }) };
  }

  private forms(known: Map<string, ObjectType>): ObjectForms {
    const { checker } = this;
    const shapeOf = (value: Typed) => (value.object as Reference | undefined)?.shape;

    const entryOf = (node: ts.Expression) =>
      isEntryCall(node, checker) ? (node as ts.CallExpression).arguments[0] : undefined;

    const refers = (lowering: Lowering, given: ts.Expression, scope: Scope): boolean => {
      const node = unwrap(given);
      if (ts.isIdentifier(node)) return scope.get(lowering.irName(node)) === 'object';
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        return refers(lowering, node.expression, scope);
      const entry = entryOf(node);
      return !!entry && refers(lowering, entry, scope);
    };

    // The null heap reference represents an absent parameter or a null result.
    const optionalReference = (lowering: Lowering, node: ts.Expression, scope: Scope, nil?: 'null' | 'undefined') => {
      const id = unwrap(node);
      if (!ts.isIdentifier(id)) return;
      const name = lowering.irName(id);
      const object = known.get(name);
      if (scope.get(name) !== 'object' || !object?.nil || (nil && object.nil !== nil)) return;
      const loc = location(node);
      const value: Expr = { kind: 'var', name, loc };
      const compare = (op: '===' | '!=='): Expr => ({
        kind: 'binary',
        op,
        left: value,
        right: { kind: 'null', loc },
        loc,
      });
      return { value, compare, object, loc };
    };

    /** Whether an expression is an object that can change, and not a value that is read from one. */
    const isReference = (lowering: Lowering, node: ts.Expression, scope: Scope) =>
      refers(lowering, node, scope) &&
      (isObject(checker.getTypeAtLocation(node), checker) ||
        !!viewOf(checker.getTypeAtLocation(node)) ||
        checker.isArrayType(checker.getTypeAtLocation(node)));

    const object = (lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode) => {
      const value = lowering.expression(node, scope, mode);
      const shape = shapeOf(value);
      if (value.sort !== 'object' || !shape)
        return fail(node, 'Expected an object parameter, a const for one or an object in a field of one');
      return { value, shape };
    };

    /** A computed read of a fixed tuple or record. Prove the key belongs to the shape before selecting a field. */
    const elementAt = (
      lowering: Lowering,
      node: Access,
      owner: Expr,
      shape: Shape,
      index: Expr,
      entry: boolean | undefined,
    ): Typed => {
      const loc = location(node);
      const [object, at] = [lowering.freshCallbackBinding(), lowering.freshCallbackBinding()];
      const names = shape.map((field) => field.name);
      const tuple = isPair(shape);
      const matches = (i: number) => isAt({ kind: 'var', name: at, loc }, tuple ? i : names[i]!);
      const fields = shape.map(({ name }) => this.field(shape, name, node));
      if (!fields.length) fail(node, 'Expected at least one field for a computed read');
      const { sort } = fields[0]!;
      if (fields.some((field) => !!field.shape || field.sort !== sort)) fail(node, sameElements);
      const body = shape
        .map(({ name }): Expr => ({
          kind: 'field',
          loc,
          object: { kind: 'var', name: object, loc },
          field: name,
          ...(entry && { entry: true }),
        }))
        .reduceRight((rest, yes, i) => ({
          kind: 'conditional',
          test: matches(i),
          yes,
          else: rest,
          loc,
        }));
      const check = {
        expr: shape
          .map((_, i) => matches(i))
          .reduce((left, right): Expr => ({ kind: 'binary', op: '||', left, right, loc })),
        message: tuple ? 'Array index out of bounds' : 'The key must name a field of the object',
      };
      const inner: Expr = { kind: 'binding', name: at, value: index, check, body, loc };
      return { sort, expr: { kind: 'binding', name: object, value: owner, body: inner, loc } };
    };

    const read = (lowering: Lowering, node: Access, scope: Scope, mode: Mode, testing = false): Typed => {
      if (node.questionDotToken) fail(node, 'Optional access is unsupported for an object that can change');
      const bound = mode.quantified || mode.inCallback;
      if (bound && !viewOf(checker.getTypeAtLocation(node.expression)))
        fail(
          node,
          'A field of an object that can change is unsupported in a quantifier or a callback. Read it into a const first',
        );
      const { value, shape } = object(lowering, node.expression, scope, mode);
      const item = (value.object as Reference).dictionary;
      if (item) return dictionaryRead(lowering, node, scope, mode, value.expr, item);
      const { dense, view } = value.object as Reference;
      if ((value.object as Reference).views) {
        if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'length')
          return fail(node, 'Read only the length of a list or choice of typed arrays');
        return { sort: 'number', expr: { kind: 'field', object: value.expr, field: 'length', loc: location(node) } };
      }
      if ((value.object as Reference).matrix) {
        const row = readArray(lowering, node, scope, mode, value.expr, 'object', matrixRow);
        if (row.sort === 'object') row.object = { shape: [], dense: 'float64' } as Reference;
        return row;
      }
      if (dense) {
        const row = readArray(lowering, node, scope, mode, value.expr, dense);
        const records = (value.object as Reference).records;
        if (records && row.sort === 'object') row.object = { shape: records } as Reference;
        return row;
      }
      if (isPair(shape) && isCalculated(node)) {
        const index = lowering.expected(node.argumentExpression, scope, mode, 'number');
        return elementAt(lowering, node, value.expr, shape, index, mode.entry);
      }
      if (view) return readView(lowering, node, scope, mode, value.expr, view);
      if (isCalculated(node)) {
        const key = lowering.expected(node.argumentExpression, scope, mode, 'string');
        return elementAt(lowering, node, value.expr, shape, key, mode.entry);
      }
      const key = keyOf(node);
      if (isPair(shape) && key === 'length')
        return { sort: 'number', expr: { kind: 'literal', value: shape.length, loc: location(node) } };
      const field = this.field(shape, key, node);
      if (field.shape && !field.dense && !field.view) this.refuseClass(node, checker.getTypeAtLocation(node));
      const loc = location(node);
      const expr: Expr = { kind: 'field', loc, object: value.expr, field: key, ...(mode.entry && { entry: true }) };
      if (field.view && field.optional && !testing) {
        return once(lowering, { sort: 'object', expr }, ({ expr }) => ({
          sort: 'object',
          object: { shape: [], view: field.view } as Reference,
          expr: checked(
            lowering.freshCallbackBinding(),
            expr,
            { kind: 'binary', op: '!==', left: expr, right: { kind: 'null', loc }, loc },
            key + ' can be undefined',
            loc,
          ),
        }));
      }
      return {
        sort: field.sort,
        expr,
        ...(field.shape && {
          object: {
            shape: field.shape,
            dense: field.dense,
            view: field.view,
            ...(field.optional && { nil: 'undefined' }),
            path: value.object?.path + '.' + key,
          } as Reference,
        }),
      };
    };

    /** `every` and `some` of typed arrays and dense array contracts, quantified over the visible cells. */
    const arrayTest = (lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed | undefined => {
      const callee = node.expression;
      if (!ts.isPropertyAccessExpression(callee) || !/^(?:every|some)$/.test(callee.name.text)) return;
      const kind = viewOf(checker.getTypeAtLocation(callee.expression));
      if (!kind && !(mode.inContract && checker.isArrayType(checker.getTypeAtLocation(callee.expression)))) return;
      if (!refers(lowering, callee.expression, scope)) return;
      if (node.questionDotToken || callee.questionDotToken) fail(node, 'Optional chaining is unsupported');
      const loc = location(node);
      const { expr: owner, object: reference } = object(lowering, callee.expression, scope, mode).value;
      const view = kind && element(() => {}, kind);
      const scalar = view?.declared.sort ?? (reference as Reference).dense;
      if (!scalar) return;
      const key = view?.key ?? denseElement;
      const records = (reference as Reference).records;
      if (records)
        return {
          sort: 'boolean',
          expr: recordTest(
            lowering,
            node,
            scope,
            mode,
            owner,
            records,
            callee.name.text === 'every' ? 'forall' : 'exists',
          ),
        };
      const sort = arrayOf(scalar as Scalar);
      const { expr } = iterate(lowering, node, scope, mode, '#view', sort, callee.name.text);
      if (expr.kind !== 'iterate') return fail(node, 'Expected a callback');
      const name = expr.position ?? lowering.freshCallbackBinding();
      const field = (field: string, index?: Expr): Expr => ({
        kind: 'field',
        object: owner,
        field,
        ...(index && { index }),
        entry: mode.entry,
        loc,
      });
      const value = field(key, { kind: 'var', name, loc });
      const body: Expr = { kind: 'binding', name: expr.element, value, body: expr.body, loc };
      const op = callee.name.text === 'every' ? 'forall' : 'exists';
      const lower: Expr = { kind: 'literal', value: 0, loc };
      return { sort: 'boolean', expr: { kind: 'quantifier', op, name, lower, upper: field('length'), body, loc } };
    };

    const call = (
      lowering: Lowering,
      node: ts.CallExpression,
      scope: Scope,
      mode: Mode,
      statement = false,
    ): Typed | undefined => {
      const passed = node.arguments.filter((arg) => isReference(lowering, arg, scope));
      // Types with different required fields can describe the same object. Object.is
      // expresses identity even when TypeScript rejects a direct comparison as TS2367.
      if (
        passed.length === 2 &&
        node.arguments.length === 2 &&
        !node.questionDotToken &&
        ts.isPropertyAccessExpression(node.expression) &&
        !node.expression.questionDotToken &&
        node.expression.getText() === 'Object.is' &&
        !mode.quantified &&
        !mode.inCallback
      ) {
        if (!builtIn(checker.getSymbolAtLocation(node.expression.expression)?.valueDeclaration))
          fail(node, 'Expected the global Object object');
        const left = object(lowering, passed[0]!, scope, mode).value.expr;
        const right = object(lowering, passed[1]!, scope, mode).value.expr;
        return { sort: 'boolean', expr: { kind: 'binary', op: '===', left, right, loc: location(node) } };
      }
      const callee = calleeOf(node, checker);
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.getText() === 'Object.assign' &&
        passed.length
      )
        fail(node, 'Write each field of the object separately, as in a.x = v');
      if (!this.changing.has(callee!) && !passed.length) {
        // The callee could keep an object or return it, and a write would then change what the caller knows of it.
        const refersTo = (at: ts.Node): boolean => ts.isExpression(at) && isReference(lowering, at, scope);
        for (const arg of node.arguments) {
          const held = handedOver(arg);
          const found = held ? held.find(refersTo) : some(arg, refersTo) ? arg : undefined;
          if (found)
            fail(
              found,
              `${found.getText()} is an object that this function or its callers can change, so it can be passed only as an argument of its own`,
            );
        }
        return;
      }
      const source = callee && declaredFunction(resolveSymbol(node.expression, checker), this.names);
      const cannotPass = (arg: ts.Expression) =>
        `${arg.getText()} is an object that this function or its callers can change, and ${node.expression.getText()} is not a checked function of this project that could take it. Pass the values of its fields`;
      if (!callee || !source) return fail(passed[0] ?? node, cannotPass(passed[0] ?? node.expression));
      if (lowering.proofContext(mode) || mode.loopTest || mode.quantified || mode.inCallback)
        fail(
          node,
          `${declaredName(source)} takes an object that can change, so it cannot be called in a contract, an assertion, a loop test or a callback. Read the fields there`,
        );
      const target = lowering.signatures.get(copyName(source));
      if (!target)
        return fail(
          node,
          `Unverified callee ${declaredName(source)}. ${this.copyErrors.get(source) ?? 'Check the function on its own, or pass the values of its fields'}`,
        );
      if (isAsync(callee)) {
        if (!isAsync(lowering.declaration) || lowering.started.has(node))
          fail(node, 'Await each call that can change an object in a separate statement of an async function');
        refuseUnawaited(lowering, node);
      }
      if (target.returnsVoid && !statement && !isAsync(callee)) fail(node, 'Void functions cannot be used as values');
      if (node.arguments.length > target.fn.params.length || node.questionDotToken) fail(node, 'Wrong argument count');
      const args = target.fn.params.map(({ sort }, i): Expr => {
        const arg = node.arguments[i];
        const fallback = callee.parameters[i]!.initializer;
        if (fallback && (!arg || isUndefined(lowering, arg, scope)))
          return lowering.expected(fallback, new Map(), mode, sort as Sort);
        if (!arg) return fail(node, 'Wrong argument count');
        if (sort === 'object') {
          if (!passed.includes(arg))
            fail(
              arg,
              `${declaredName(source)} can change this object, or another function changes an object that it reads. Pass an object parameter, a const for one or an object in a field of one`,
            );
          const supplied = object(lowering, arg, scope, mode);
          const wanted = target.methods?.known.get(target.fn.params[i]!.name) as Reference | undefined;
          if (
            !wanted ||
            wanted.matrix !== (supplied.value.object as Reference).matrix ||
            wanted.dictionary !== (supplied.value.object as Reference).dictionary ||
            wanted.dense !== (supplied.value.object as Reference).dense ||
            wanted.view !== (supplied.value.object as Reference).view
          )
            fail(arg, 'Expected an object parameter with declared fields');
          checkFields(arg, supplied.shape, wanted.shape);
          return supplied.value.expr;
        }
        if (passed.includes(arg)) fail(arg, cannotPass(arg));
        if (isArray(sort) || isCollection(sort)) {
          if (isArray(sort) && !target.fn.params[i]!.set) {
            const literal = literalArgument(lowering, arg, scope, mode, sort);
            if (literal) return literal;
          }
          if (!ts.isIdentifier(arg) || scope.get(lowering.irName(arg)) !== sort)
            fail(arg, `Expected the name of a ${sort}${isArray(sort) ? ' array' : ''}`);
          if (lowering.mutable.has(lowering.irName(arg)))
            fail(arg, 'A mutable local array cannot be passed to a function that takes an object which can change');
          return { loc: location(arg), kind: 'var', name: lowering.irName(arg) };
        }
        return lowering.expected(arg, scope, mode, sort as Sort);
      });
      return {
        sort: target.fn.sort,
        object: target.methods?.result,
        expr: { kind: 'call', loc: location(node), name: target.fn.name, args },
      };
    };

    /** `[r[0], r[1]] = [r[1], r[0]]`: all values on the right, and then one store after the other. */
    const stores = (
      lowering: Lowering,
      update: ts.BinaryExpression,
      { elements: targets }: ts.ArrayLiteralExpression,
      scope: Scope,
      returning: boolean,
    ): Stmt[] | undefined => {
      const right = unwrap(update.right);
      const isField = (node: ts.Expression) => {
        const at = unwrap(node);
        return (
          (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) &&
          refers(lowering, at.expression, scope)
        );
      };
      if (returning || !ts.isArrayLiteralExpression(right) || right.elements.length !== targets.length) return;
      if (!targets.length || !targets.every(isField)) return;
      if (right.elements.some((node) => ts.isSpreadElement(node) || ts.isOmittedExpression(node))) return;
      const values = right.elements.map((node): Stmt => {
        const name = '#part' + this.temporaries++;
        const value = lowering.expression(node, scope, {});
        lowering.updates.set(node, { ...value, expr: { kind: 'var', name, loc: location(node) } });
        return { kind: 'const', name, expr: value.expr, loc: location(node) };
      });
      const writes = targets.flatMap((node, i) =>
        store(lowering, update, scope, false, { target: unwrap(node), value: right.elements[i]! })!,
      );
      for (const node of right.elements) lowering.updates.delete(node);
      return [...values, ...writes];
    };

    /** The new value of `target` in an update such as `target += 1` or `target++`. */
    const combined = (
      lowering: Lowering,
      update: ts.Expression,
      scope: Scope,
      target: ts.Expression,
      sort: Sort,
      operand?: Typed,
    ): Typed => {
      const loc = location(update);
      // Exactly the lowering of `a.x = a.x op e`, so every obligation of the long form applies.
      const assignment = ts.isBinaryExpression(update) ? update : undefined;
      const step = assignment ? undefined : (update as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression);
      const op = compoundOperator(assignment ? assignment.operatorToken.kind : step!.operator);
      if (!op) return fail(update, 'Unsupported assignment to a field');
      const { float64, mixed } = lowering;
      const one: Typed =
        sortParts(sort).base === 'bigint'
          ? { sort: 'bigint', expr: { loc, kind: 'literal', value: 1n } }
          : {
              sort: float64 && !mixed ? 'float64' : 'number',
              expr: { loc, kind: 'literal', value: 1, floating: float64 && !mixed },
            };
      const right = assignment ? assignment.right : target;
      const value = binary(
        update,
        loc,
        op,
        target,
        operand ?? lowering.expression(target, scope, {}),
        right,
        assignment ? lowering.expression(right, scope, {}) : one,
        float64,
        mixed,
        fail,
      );
      // `+` joins a string, but `++` makes a number of it.
      if (step && !numeric(value.sort) && value.sort !== 'bigint') fail(step, 'Expected a number');
      return value;
    };

    /** Bind each value of a statement where JavaScript evaluates it. */
    const steps = (loc: Expr['loc']) => {
      const before: Stmt[] = [];
      const save = (expr: Expr): Expr => {
        const name = '#element' + this.temporaries++;
        before.push({ kind: 'const', name, expr, loc });
        return { kind: 'var', name, loc };
      };
      return { before, save };
    };

    /** An assignment to an element of a typed array. The index, the old value and the new one are read in this order. */
    const storeElement = (
      lowering: Lowering,
      update: ts.Expression,
      from: ts.Expression,
      target: ts.ElementAccessExpression,
      scope: Scope,
      owner: Expr,
      view: ViewName,
    ): Stmt[] => {
      const loc = location(update);
      const { before, save } = steps(loc);
      const { key, declared } = this.declareView(view);
      const object = save(owner);
      const index = save(lowering.expected(target.argumentExpression, scope, {}, 'number'));
      let value: Typed;
      if (ts.isBinaryExpression(update) && update.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        value = lowering.expression(from, scope, {});
      else {
        const old = save({ kind: 'field', object, field: key, index, loc });
        value = combined(lowering, update, scope, target, declared.sort, { sort: declared.sort, expr: old });
      }
      const given = { ...value, expr: save(value.expr) };
      return [...before, { kind: 'write', object, field: key, index, value: converted(view, given, update), loc }];
    };

    /** The part of a typed array from `start` to `end`, which count from the end if they are negative. */
    const span = (
      lowering: Lowering,
      scope: Scope,
      [start, end]: readonly (ts.Expression | undefined)[],
      length: Expr,
      save: (expr: Expr) => Expr,
      check?: (inside: Expr) => void,
    ) => {
      const { loc } = length;
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
      const choose = (test: Expr, yes: Expr, other: Expr): Expr => ({
        kind: 'conditional',
        test,
        yes,
        else: other,
        loc,
      });
      const place = (node: ts.Expression) => {
        const at = save(lowering.expected(node, scope, {}, 'number'));
        check?.(binary('&&', binary('<=', zero, at), binary('<=', at, length)));
        const back = binary('+', length, at);
        const before = choose(binary('<', back, zero), zero, back);
        return save(choose(binary('<', at, zero), before, choose(binary('<', at, length), at, length)));
      };
      const from = start ? place(start) : zero;
      const to = end ? place(end) : length;
      const count = start || end ? save(choose(binary('<', from, to), binary('-', to, from), zero)) : length;
      return { from, count };
    };
    const lengthOf = (object: Expr): Expr => ({ kind: 'field', object, field: 'length', loc: object.loc });
    const listed = (node: ts.Expression) => {
      const list = unwrap(node);
      if (!ts.isArrayLiteralExpression(list)) return;
      return list.elements.some((x) => ts.isSpreadElement(x) || ts.isOmittedExpression(x)) ? undefined : list.elements;
    };

    /** Write the elements of an array literal or of a typed array of the same kind from a position on. */
    const copy = (
      lowering: Lowering,
      scope: Scope,
      source: ts.Expression,
      view: ViewName,
      save: (expr: Expr) => Expr,
    ): { count: Expr; write: (object: Expr, at: Expr) => Stmt[] } | undefined => {
      const loc = location(source);
      const { key } = this.declareView(view);
      const items = listed(source)?.map((item) => {
        const value = lowering.expression(item, scope, {});
        return { ...value, expr: save(value.expr) };
      });
      if (items) {
        const place = (at: Expr, i: number): Expr => ({
          kind: 'binary',
          op: '+',
          left: at,
          right: { kind: 'literal', value: i, loc },
          loc,
        });
        return {
          count: { kind: 'literal', value: items.length, loc },
          write: (object, at) =>
            items.map((item, i) => ({
              kind: 'write',
              object,
              field: key,
              index: place(at, i),
              value: converted(view, item, source),
              loc,
            })),
        };
      }
      const part = viewCall(unwrap(source), checker);
      const whole =
        part?.method === 'subarray' && !part.optional && part.node.arguments.length <= 2 ? part.owner : source;
      if (viewOf(checker.getTypeAtLocation(whole)) !== view || !refers(lowering, whole, scope)) return;
      const from = save(object(lowering, whole, scope, {}).value.expr);
      const positions = whole === source ? [] : part!.node.arguments;
      const { from: index, count } = span(lowering, scope, positions, save(lengthOf(from)), save);
      return {
        count,
        write: (object, at) => [
          { kind: 'write', object, field: key, index: at, count, from: { object: from, index }, loc },
        ],
      };
    };

    /** Whether the function only reads the result of a slice, and writes to nothing that can share its memory. */
    const onlyRead = (lowering: Lowering, slice: ts.CallExpression) => {
      const { parent } = slice;
      // Only a checked caller could observe a later write through a directly returned slice.
      if (ts.isReturnStatement(parent) && !lowering.fn.expanded) return true;
      if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name)) return false;
      const symbol = checker.getSymbolAtLocation(parent.name);
      const shares = (node: ts.Expression) => !!viewOf(checker.getTypeAtLocation(node)) && !freshView(node, checker);
      return !some(lowering.declaration.body!, (node) => {
        if (ts.isIdentifier(node) && node !== parent.name && checker.getSymbolAtLocation(node) === symbol) {
          const use = node.parent;
          if (ts.isPropertyAccessExpression(use)) return !/^(?:length|every|some)$/.test(use.name.text);
          return !ts.isElementAccessExpression(use) || use.expression !== node;
        }
        // A Buffer slice can observe the bytes overwritten through the original view.
        if (randomFill(node, checker)) return true;
        const target = written(node);
        if (target && ts.isElementAccessExpression(target) && shares(target.expression)) return true;
        const call = ts.isExpression(node) ? viewCall(node, checker) : undefined;
        // Even a newly constructed DataView can write into the slice's backing storage.
        if (call?.view === 'DataView' && call.method === 'setUint32') return true;
        if (call && /^(?:fill|set)$/.test(call.method) && shares(call.owner)) return true;
        const callee = calleeOf(node, checker);
        return !!callee && this.changing.has(callee);
      });
    };

    /** A new typed array under a name. */
    const create = (lowering: Lowering, name: string, node: ts.Expression, view: ViewName, scope: Scope): Stmt[] => {
      const loc = location(node);
      const { before, save } = steps(loc);
      const made: Expr = { kind: 'var', name, loc };
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const make = (size: Expr, shared?: { object: Expr; index: Expr }) =>
        newView(name, view, size, loc, (field, declared) => this.declareField(field, declared), shared);
      if (view === 'DataView') {
        const args = ts.isNewExpression(node) && node.arguments;
        const expected = 'Use new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) with one Uint8Array';
        if (!args || args.length !== 3) fail(node, expected);
        const fields = ['buffer', 'byteOffset', 'byteLength'];
        const owners = args.map((arg, i) => {
          if (
            !ts.isPropertyAccessExpression(arg) ||
            arg.questionDotToken ||
            arg.name.text !== fields[i] ||
            !ts.isIdentifier(arg.expression)
          )
            return fail(arg, expected);
          return arg.expression;
        });
        const bytes = owners[0]!;
        if (
          !owners.every((id) => checker.getSymbolAtLocation(id) === checker.getSymbolAtLocation(bytes)) ||
          !refers(lowering, bytes, scope)
        )
          fail(node, expected);
        const source = object(lowering, bytes, scope, {}).value;
        if ((source.object as Reference).view !== 'Uint8Array') fail(bytes, expected);
        this.declareView(view);
        return [
          { kind: 'const', name, expr: { kind: 'new', loc }, loc },
          { kind: 'write', object: made, field: 'length', value: lengthOf(source.expr), loc },
        ];
      }
      if (zeroBuffer(node, checker)) return make(lowering.expected(node.arguments[0]!, scope, {}, 'number'));
      const call = viewCall(node, checker);
      if (call) {
        if (call.optional || call.node.arguments.length > 2) fail(node, 'Expected slice(start, end)');
        if (
          call.method === 'slice' &&
          view === 'Uint8Array' &&
          !freshView(call.owner, checker) &&
          !onlyRead(lowering, call.node)
        )
          fail(
            node,
            'This Uint8Array could be a Buffer. Buffer.slice shares memory instead of copying it. Copy with new Uint8Array(bytes.subarray(start, end))',
          );
        const { key } = this.declareView(view);
        const object_ = save(object(lowering, call.owner, scope, {}).value.expr);
        const { from: index, count } = span(lowering, scope, call.node.arguments, save(lengthOf(object_)), save);
        const from = { object: object_, index };
        if (call.method === 'subarray') return [...before, ...make(count, from)];
        return [...before, ...make(count), { kind: 'write', object: made, field: key, index: zero, count, from, loc }];
      }
      const [given, ...more] = (node as ts.NewExpression).arguments ?? [];
      if (!given) return make(zero);
      if (!more.length && checker.getTypeAtLocation(given).flags & ts.TypeFlags.NumberLike)
        return make(lowering.expected(given, scope, {}, 'number'));
      const buffer = checker.getTypeAtLocation(given).symbol;
      if (
        !more.length &&
        view === 'Uint8Array' &&
        buffer?.name === 'ArrayBuffer' &&
        builtIn(buffer.declarations?.[0])
      ) {
        const source = save(object(lowering, given, scope, {}).value.expr);
        const size: Expr = { kind: 'field', object: source, field: 'byteLength', loc };
        return [...before, ...make(size, { object: source, index: zero })];
      }
      const source = more.length ? undefined : copy(lowering, scope, given, view, save);
      if (!source) return fail(node, `Expected new ${view} with a length, an array literal or another ${view}`);
      return [...before, ...make(source.count), ...source.write(made, zero)];
    };

    /** `bytes.fill(value)` or `bytes.set(source)` as a statement. */
    const change = (lowering: Lowering, node: ts.Expression, scope: Scope): Stmt[] | undefined => {
      if (randomFill(node, checker)) {
        const given = node.arguments[0]!;
        const view = viewOf(checker.getTypeAtLocation(given));
        if (!ts.isIdentifier(given) || !view || !/^U?Int/i.test(view) || !refers(lowering, given, scope))
          fail(given, 'Pass an integer typed array directly to randomFillSync');
        const loc = location(node);
        const target = object(lowering, given, scope, {}).value.expr;
        const name = 'node:crypto.randomFillSync';
        return [
          {
            kind: 'write',
            object: target,
            field: this.declareView(view).key,
            index: { kind: 'literal', value: 0, loc },
            count: lengthOf(target),
            loc,
          },
          {
            kind: 'external',
            loc,
            receiver: 'node:crypto',
            args: [],
            spec: {
              name,
              sort: 'void',
              fields: new Set(),
              float64: false,
              params: [],
              requires: [],
              ensures: [],
              throws: true,
              declaration: {
                name,
                ...loc,
                declaration: 'randomFillSync overwrites the view with arbitrary bytes or throws',
              },
            },
          },
        ];
      }
      const call = viewCall(node, checker);
      if (call?.view === 'DataView' && call.method === 'setUint32') {
        const [offset, value, little] = call.node.arguments;
        if (call.optional || !offset || !value || call.node.arguments.length > 3)
          fail(node, 'Expected setUint32(offset, value, littleEndian?)');
        const loc = location(node);
        const { before, save } = steps(loc);
        const target = save(object(lowering, call.owner, scope, {}).value.expr);
        const index = save(lowering.expected(offset, scope, {}, 'number'));
        save(lowering.expected(value, scope, {}, 'float64'));
        if (little) save(lowering.expected(little, scope, {}, 'boolean'));
        // Other views can share the same bytes. A write to the DataView cells invalidates their contents.
        return [
          ...before,
          {
            kind: 'write',
            object: target,
            field: this.declareView('DataView').key,
            index,
            count: { kind: 'literal', value: 4, loc },
            loc,
          },
        ];
      }
      if (!call || !/^(?:fill|set)$/.test(call.method)) return;
      const { view, optional } = call;
      const [first, ...others] = call.node.arguments;
      const loc = location(node);
      const { before, save } = steps(loc);
      const { key } = this.declareView(view);
      const target = save(object(lowering, call.owner, scope, {}).value.expr);
      if (optional || !first || others.length > (call.method === 'fill' ? 2 : 1))
        return fail(node, 'Expected fill(value, start, end) or set(source, offset)');
      if (call.method === 'fill') {
        const given = lowering.expression(first, scope, {});
        const value = save(converted(view, { ...given, expr: save(given.expr) }, first));
        const check = (expr: Expr) => {
          before.push({
            kind: 'assert',
            expr,
            refinement: 'fill positions must be between 0 and length because Buffer.fill can throw outside that range',
            loc,
          });
        };
        const buffer = view === 'Uint8Array' && !freshView(call.owner, checker);
        const { from, count } = span(lowering, scope, others, save(lengthOf(target)), save, buffer ? check : undefined);
        return [...before, { kind: 'write', object: target, field: key, index: from, count, value, loc }];
      }
      const source = copy(lowering, scope, first, view, save);
      if (!source) return fail(first, `Expected an array literal or another ${view}`);
      const at: Expr = others[0]
        ? save(lowering.expected(others[0], scope, {}, 'number'))
        : { kind: 'literal', value: 0, loc };
      const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
      const room = binary('<=', at, binary('-', lengthOf(target), source.count));
      const fits = binary('&&', binary('>=', at, { kind: 'literal', value: 0, loc }), room);
      before.push({ kind: 'assert', expr: fits, refinement: 'offset where the source fits', loc });
      return [...before, ...source.write(target, at)];
    };

    /** Allocate a record and evaluate each initializer once, in source order. */
    const freshRecord = (
      lowering: Lowering,
      literal: ts.ObjectLiteralExpression,
      shape: Shape,
      scope: Scope,
    ): Stmt[] => {
      const loc = location(literal);
      const name = '#record' + this.temporaries++;
      const owner: Expr = { kind: 'var', name, loc };
      const statements: Stmt[] = [{ kind: 'const', name, expr: { kind: 'new', loc }, loc }];
      const missing = new Set(shape.map((field) => field.name));
      for (const item of literal.properties) {
        if (
          !(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) ||
          !ts.isIdentifier(item.name) ||
          !missing.delete(item.name.text) ||
          item.name.text === '__proto__'
        )
          return fail(item, 'Write each field of the returned record once with its declared name');
        const key = item.name.text;
        const field = this.field(shape, key, item);
        if (field.optional || (field.shape && !field.view))
          return fail(item, 'Return required scalar and typed array fields');
        const source = ts.isPropertyAssignment(item) ? item.initializer : item.name;
        const saved = '#member' + this.temporaries++;
        const loc = location(item);
        const made = newViewOf(source, checker);
        if (field.view && made === field.view) {
          statements.push(...create(lowering, saved, source, made, scope));
        } else {
          const value = lowering.expression(source, scope, {});
          if (field.view && value.object?.view !== field.view) fail(item, 'Expected a ' + field.view);
          statements.push({ kind: 'const', name: saved, expr: convert(value, field.sort, source), loc });
        }
        if (field.refinement) {
          const expr = numericRefinement(field.refinement, saved, loc, false, field.sort);
          if (!expr) fail(item, 'Unsupported refinement on a returned field');
          statements.push({ kind: 'assert', expr, refinement: field.refinement, loc });
        }
        statements.push({ kind: 'write', object: owner, field: key, value: { kind: 'var', name: saved, loc }, loc });
      }
      if (missing.size) fail(literal, 'Return every declared field of the record');
      return [...statements, { kind: 'return', expr: owner, loc }];
    };

    /** An assignment to a field, also `a.x += 1` and `a.x++` as statements. */
    const store = (
      lowering: Lowering,
      update: ts.Expression,
      scope: Scope,
      returning: boolean | { name: string; sort: Sort } = false,
      part?: { target: ts.Expression; value: ts.Expression },
    ): Stmt[] | undefined => {
      const target = part?.target ?? written(update);
      if (!target) return;
      if (ts.isArrayLiteralExpression(target)) {
        const all = stores(lowering, update as ts.BinaryExpression, target, scope, !!returning);
        if (all) return all;
      }
      if (
        (ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target)) &&
        some(target, (n) => ts.isExpression(n) && refers(lowering, n, scope))
      )
        fail(target, 'Write each field of the object separately, as in a.x = v');
      if (ts.isIdentifier(target) && scope.get(lowering.irName(target)) === 'object') {
        const name = lowering.irName(target);
        const view = (known.get(name) as Reference | undefined)?.view;
        const declared = checker.getSymbolAtLocation(target)?.valueDeclaration;
        if (
          view &&
          !part &&
          !returning &&
          ts.isBinaryExpression(update) &&
          update.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          declared &&
          ts.isVariableDeclaration(declared) &&
          ts.isVariableDeclarationList(declared.parent) &&
          declared.parent.flags & ts.NodeFlags.Let
        ) {
          const { value } = object(lowering, update.right, scope, {});
          if ((value.object as Reference).view !== view) fail(update.right, `Assign another ${view} to ${name}`);
          return [{ kind: 'assign', name, expr: value.expr, loc: location(update) }];
        }
        fail(target, `${target.text} names an object that can change, so it cannot be assigned. Declare a const`);
      }
      if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
      if (!refers(lowering, target.expression, scope)) return;
      const loc = location(part?.value ?? update);
      const from = part?.value ?? (update as ts.BinaryExpression).right;
      const { value: owner, shape } = object(lowering, target.expression, scope, {});
      const item = (owner.object as Reference).dictionary;
      if (item) {
        if (
          !ts.isElementAccessExpression(target) ||
          !ts.isBinaryExpression(update) ||
          update.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          returning ||
          target.questionDotToken
        )
          return fail(target, 'Use a separate dictionary write, as in obj[key] = value');
        return dictionaryWrite(lowering, scope, owner.expr, item, target.argumentExpression, from);
      }
      const { dense, view } = owner.object as Reference;
      if (view) {
        if (!ts.isElementAccessExpression(target) || returning || target.questionDotToken)
          return fail(target, 'Write one element in a statement, as in bytes[i] = value');
        return storeElement(lowering, update, from, target, scope, owner.expr, view);
      }
      if (dense) {
        if (
          ts.isPropertyAccessExpression(target) &&
          target.name.text === 'length' &&
          !returning &&
          !part &&
          ts.isBinaryExpression(update) &&
          update.operatorToken.kind === ts.SyntaxKind.EqualsToken
        )
          return shortenArray(lowering, scope, owner.expr, from);
        if (
          !ts.isElementAccessExpression(target) ||
          !ts.isBinaryExpression(update) ||
          update.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          returning ||
          target.questionDotToken
        )
          fail(target, 'Write one element in a statement, as in xs[i] = value');
        const index = target.argumentExpression;
        const append =
          ts.isIdentifier(target.expression) &&
          ts.isPropertyAccessExpression(index) &&
          index.name.text === 'length' &&
          ts.isIdentifier(index.expression) &&
          checker.getSymbolAtLocation(target.expression) === checker.getSymbolAtLocation(index.expression);
        if (append && [...known.values()].some((value) => (value as Reference).matrix))
          fail(target, 'With a numeric matrix, write only within the current array length');
        return writeArray(
          lowering,
          scope,
          owner.expr,
          dense,
          [from],
          index,
          append,
          (owner.object as Reference).records,
        );
      }
      const place = isPair(shape) && isCalculated(target) ? target.argumentExpression : undefined;
      const key = place ? '0' : keyOf(target);
      const simpleStore =
        ts.isBinaryExpression(update) && update.operatorToken.kind === ts.SyntaxKind.EqualsToken && !returning;
      const field = this.field(shape, key, target, simpleStore);
      if (place && (field.shape || !shape.every((f) => this.field(shape, f.name, target).sort === field.sort)))
        fail(target, sameElements);
      if (field.view) fail(target, 'Write to an element instead of replacing a typed array field');
      if (field.dense) fail(target, 'Assign one array element or use push instead of replacing the whole array');
      const id = this.temporaries++;
      const name = (kind: string): Expr => ({ kind: 'var', name: kind + id, loc });
      const before: Stmt[] = [{ kind: 'const', name: '#owner' + id, expr: owner.expr, loc }];
      if (place) {
        before.push(
          { kind: 'const', name: '#at' + id, expr: lowering.expected(place, scope, {}, 'number'), loc },
          { kind: 'assert', expr: within(name('#at'), shape.length), refinement: 'array index in bounds', loc },
        );
        lowering.updates.set(place, { sort: 'number', expr: name('#at') });
      }
      let operand: Typed | undefined;
      if (waitsToStore(update)) {
        if (field.shape || (isNullable(field.sort) && update.operatorToken.kind !== ts.SyntaxKind.EqualsToken))
          return fail(update, 'Await a scalar value before assigning the field');
        // A nested path can point to a new object after suspension. Keep its original
        // owner, and for += etc. read the old value before the call on the right starts.
        if (update.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
          before.push({
            kind: 'const',
            name: '#operand' + id,
            expr: { kind: 'field', object: name('#owner'), field: key, loc },
            loc,
          });
          operand = { sort: field.sort, expr: name('#operand') };
        }
        const value = lowering.expression(from, scope, {});
        before.push({ kind: 'const', name: '#awaited' + id, expr: value.expr, loc }, ...afterWait(lowering, loc));
        lowering.updates.set(from, { sort: value.sort, expr: name('#awaited') });
      }
      const nullish =
        ts.isBinaryExpression(update) && update.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken;
      let stored: Typed;
      if (nullish) {
        if (field.shape || place) fail(target, 'Use ??= on a named scalar field');
        stored = { sort: field.sort, expr: lowering.expected(from, scope, {}, field.sort) };
      } else if (ts.isBinaryExpression(update) && update.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (field.shape) {
          const supplied = object(lowering, from, scope, {});
          checkFields(from, supplied.shape, field.shape);
          stored = supplied.value;
        } else {
          // Save each owner before descending into the right side. The inner store binds its
          // result for the outer store, even if the right side changes a path to an owner.
          const right = unwrap(from);
          if (
            !part &&
            ts.isBinaryExpression(right) &&
            right.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(right.left) &&
            refers(lowering, right.left.expression, scope)
          ) {
            if (waitsToStore(right)) return fail(right, 'Give the awaited value a name first, then assign the fields');
            const result = { name: '#assigned' + id, sort: field.sort };
            const inner = store(lowering, right, scope, result);
            if (!inner) return fail(right, 'Write each field in a separate statement');
            before.push(...inner);
            stored = { sort: field.sort, expr: name('#assigned') };
          } else stored = { sort: field.sort, expr: lowering.expected(from, scope, {}, field.sort) };
        }
      } else {
        if (field.shape) fail(update, 'Expected a number, bigint or string');
        const value = combined(lowering, update, scope, target, field.sort, operand);
        stored = { sort: field.sort, expr: convert(value, field.sort, update) };
      }
      if (waitsToStore(update)) lowering.updates.delete(from);
      if (place) lowering.updates.delete(place);
      // A fixed parameter cannot be rebound or shadowed. A path through a field or
      // a local created in the loop can lead to a different object on the next iteration.
      const binding =
        ts.isIdentifier(target.expression) && checker.getSymbolAtLocation(target.expression)?.valueDeclaration;
      const direct =
        !field.shape &&
        binding &&
        ts.isParameter(binding) &&
        binding.parent === lowering.declaration &&
        owner.expr.kind === 'var' &&
        !owner.expr.guard &&
        owner.expr.name;
      const write = (key: string, refinement: string | undefined, test?: Expr): Stmt[] => {
        const domain = refinement ? numericRefinement(refinement, '#stored' + id, loc, false, field.sort) : undefined;
        const other: Expr = { kind: 'field', object: name('#owner'), field: key, loc };
        const expr =
          domain && test
            ? { kind: 'binary', op: '||', left: { kind: 'unary', op: '!', operand: test, loc }, right: domain, loc }
            : domain;
        return [
          ...(expr ? [{ kind: 'assert', expr, refinement: refinement!, loc } as Stmt] : []),
          {
            kind: 'write',
            object: name('#owner'),
            field: key,
            value: test ? { kind: 'conditional', test, yes: name('#stored'), else: other, loc } : name('#stored'),
            loc,
            ...(direct && { objectParameter: direct }),
          },
        ];
      };
      const writes: Stmt[] = [
        { kind: 'const', name: '#stored' + id, expr: stored.expr, loc },
        ...(place
          ? shape.flatMap(({ name: own, refinement }, i) => write(own, refinement, isAt(name('#at'), i)))
          : write(key, field.refinement)),
      ];
      // Assignment expressions yield the stored scalar. A call on the right
      // can replace the path to its owner, so reading the field again is wrong.
      if (returning) {
        const sort = returning === true ? lowering.fn.sort : returning.sort;
        const expr = convert({ sort: field.sort, expr: name('#stored') }, sort, update);
        if (returning === true) writes.push({ kind: 'return', expr, loc });
        else writes.push({ kind: 'const', name: returning.name, expr, loc });
      }
      if (nullish) {
        // Only the owner and field read run unconditionally. Keep calls and range checks inside the branch.
        const test: Expr = {
          kind: 'binary',
          op: '==',
          loc,
          left: { kind: 'field', object: name('#owner'), field: key, loc },
          right: { kind: 'literal', value: null, loc },
        };
        return [...before, { kind: 'if', test, yes: writes, else: [], loc }];
      }
      return [...before, ...writes];
    };

    return {
      known,
      step: store,
      nullable: true,
      refers,
      expression: (lowering, node, scope, mode) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          node.name.text === 'length' &&
          ts.isCallExpression(node.expression) &&
          isObjectKeys(node.expression, checker) &&
          ts.isPropertyAccessExpression(node.expression.expression) &&
          node.expression.expression.name.text === 'keys' &&
          !lowering.proofContext(mode) &&
          !mode.inCallback &&
          !mode.loopTest
        ) {
          const [arg] = node.expression.arguments;
          if (
            arg &&
            ts.isIdentifier(arg) &&
            node.expression.arguments.length === 1 &&
            (known.get(lowering.irName(arg)) as Reference | undefined)?.dictionary
          ) {
            const loc = location(node);
            const value = lowering.expression(arg, scope, mode);
            return { sort: 'number', expr: { kind: 'count', array: { kind: 'keys', checks: [value.expr], loc }, loc } };
          }
        }
        if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
          const found = optionalReference(lowering, node.operand, scope);
          if (found) return { sort: 'boolean', expr: found.compare('===') };
        }
        if (ts.isBinaryExpression(node)) {
          const op = node.operatorToken.getText();
          if (op === '===' || op === '!==') {
            const compared =
              node.right.kind === ts.SyntaxKind.NullKeyword
                ? node.left
                : node.left.kind === ts.SyntaxKind.NullKeyword
                  ? node.right
                  : undefined;
            const nullable = compared && optionalReference(lowering, compared, scope, 'null');
            if (nullable) return { sort: 'boolean', expr: nullable.compare(op) };
            const parameter = isUndefined(lowering, node.right, scope)
              ? node.left
              : isUndefined(lowering, node.left, scope)
                ? node.right
                : undefined;
            if (
              parameter &&
              ts.isPropertyAccessExpression(parameter) &&
              refers(lowering, parameter.expression, scope) &&
              viewOf(checker.getNonNullableType(checker.getTypeAtLocation(parameter)))
            ) {
              const value = read(lowering, parameter, scope, mode, true);
              if (value.object?.nil === 'undefined') {
                const loc = location(node);
                return {
                  sort: 'boolean',
                  expr: { kind: 'binary', op, left: value.expr, right: { kind: 'null', loc }, loc },
                };
              }
            }
            const found = parameter && optionalReference(lowering, parameter, scope);
            if (found?.object.nil === 'undefined') return { sort: 'boolean', expr: found.compare(op) };
          }
        }
        if (ts.isIdentifier(node)) {
          const found = optionalReference(lowering, node, scope);
          // A nullable array result retains its reference for comparisons with input arrays.
          // A typed view or an optional parameter requires a presence proof before use.
          if (found && (found.object.nil === 'undefined' || (found.object as Reference).view)) {
            const { value, compare, loc } = found;
            const expr = checked(
              lowering.freshCallbackBinding(),
              value,
              compare('!=='),
              node.text + ' can be ' + found.object.nil,
              loc,
            );
            return { sort: 'object', object: found.object, expr };
          }
        }
        const entry = entryOf(node);
        if (entry) {
          if (!mode.post) fail(node, 'old() is available only in @ensures');
          return checkEntryValue(node, lowering.expression(entry, scope, { ...mode, entry: true }));
        }
        if (ts.isCallExpression(node) && marker(checker, node) === 'snapshot') {
          // It stands before the body, so the fields still have their values at entry.
          const value = lowering.expression(node.arguments[0]!, scope, mode);
          if (!isScalar(value.sort)) fail(node.arguments[0]!, scalarSnapshot);
          return value;
        }
        if (ts.isCallExpression(node))
          return arrayTest(lowering, node, scope, mode) ?? call(lowering, node, scope, mode);
        const made = newViewOf(node, checker);
        if (made) fail(node, `Give the new ${made} a name first, as in const bytes = ${node.getText()}`);
        const target = written(node);
        if (target && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)))
          if (refers(lowering, target.expression, scope))
            fail(node, 'Write to a field of an object that can change in a statement of its own');
        if (ts.isDeleteExpression(node) && refers(lowering, node.expression, scope))
          fail(node, 'delete is unsupported. Assign a value to the field');
        if (
          (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          refers(lowering, node.expression, scope)
        ) {
          // The length of a string field is a scalar operation, not a nested heap read.
          if (
            ts.isPropertyAccessExpression(node) &&
            node.name.text === 'length' &&
            checker.getNonNullableType(checker.getTypeAtLocation(node.expression)).flags & ts.TypeFlags.StringLike
          )
            return;
          return read(lowering, node, scope, mode);
        }
      },
      statement: (lowering, node, scope) => {
        const reset = resetStore(node, checker);
        if (reset && reset.parameter.parent === lowering.declaration) {
          const ref = known.get(lowering.irName(reset.array)) as Reference | undefined;
          if (ref?.records)
            return resetLoop(lowering, scope, reset, object(lowering, reset.array, scope, {}).value.expr, ref.records);
        }
        const [first, ...others] = ts.isVariableStatement(node) ? node.declarationList.declarations : [];
        const changes = ts.isExpressionStatement(node) && change(lowering, unwrap(node.expression), scope);
        if (changes) return changes;
        if (
          first?.initializer &&
          ts.isObjectBindingPattern(first.name) &&
          ts.isIdentifier(first.initializer) &&
          ts.isVariableStatement(node) &&
          node.declarationList.flags & ts.NodeFlags.Const &&
          !others.length &&
          refers(lowering, first.initializer, scope)
        ) {
          const { value, shape } = object(lowering, first.initializer, scope, {});
          if (shape.some((field) => field.sort === 'object' && viewNamed(field.refinement))) {
            return first.name.elements.map((part) => {
              const key = part.propertyName ?? part.name;
              if (part.initializer || part.dotDotDotToken || !ts.isIdentifier(part.name) || !ts.isIdentifier(key))
                return fail(part, 'Use named fields without defaults in a typed array record pattern');
              const field = this.field(shape, key.text, part);
              if (field.optional || (field.shape && !field.view))
                return fail(part, 'Destructure only scalar and required typed array fields');
              const name = lowering.introduce(part.name, scope, true);
              scope.set(name, field.sort);
              if (field.view) known.set(name, { shape: [], view: field.view } as Reference);
              const loc = location(part);
              return { kind: 'const', name, expr: { kind: 'field', object: value.expr, field: key.text, loc }, loc };
            });
          }
        }
        const made = first?.initializer && unwrap(first.initializer);
        const kind = made && newViewOf(made, checker);
        if (kind && ts.isIdentifier(first!.name)) {
          if (others.length || !((node as ts.VariableStatement).declarationList.flags & ts.NodeFlags.Const))
            fail(first!, `Declare the new ${kind} with a const of its own`);
          const created = '#new' + this.temporaries++;
          const before = create(lowering, created, made, kind, scope);
          const name = lowering.introduce(first!.name, scope, true);
          scope.set(name, 'object');
          known.set(name, { shape: [], path: name, view: kind } as Reference);
          const loc = location(node);
          return [...before, { kind: 'const', name, expr: { kind: 'var', name: created, loc }, loc }];
        }
        if (ts.isVariableStatement(node) && !(node.declarationList.flags & ts.NodeFlags.Const))
          for (const { initializer } of node.declarationList.declarations)
            if (initializer && isReference(lowering, initializer, scope)) {
              if (
                node.declarationList.flags & ts.NodeFlags.Let &&
                ts.isIdentifier(initializer) &&
                (known.get(lowering.irName(initializer)) as Reference | undefined)?.view
              )
                continue;
              fail(initializer, 'A name for an object that can change must be const');
            }
        if (ts.isReturnStatement(node) && node.expression && !lowering.returnsVoid && !isAsync(lowering.declaration)) {
          const assignment = unwrap(node.expression);
          if (lowering.fn.sort === 'object') {
            const output = lowering.methods?.result as Reference;
            if (output.nil === 'null' && assignment.kind === ts.SyntaxKind.NullKeyword) {
              const loc = location(node);
              return [{ kind: 'return', expr: { kind: 'null', loc }, loc }];
            }
            if (output.views) {
              const { array, kinds, plain } = output.views;
              const result = (source: ts.Expression): Stmt[] => {
                const loc = location(source);
                if (ts.isConditionalExpression(source))
                  return [
                    {
                      kind: 'if',
                      loc,
                      test: lowering.condition(source.condition, scope, {}),
                      yes: result(unwrap(source.whenTrue)),
                      else: result(unwrap(source.whenFalse)),
                    },
                  ];
                const name = '#result' + this.temporaries++;
                const value: Expr = { kind: 'var', name, loc };
                if (array || (plain && ts.isArrayLiteralExpression(source))) {
                  if (!ts.isArrayLiteralExpression(source)) return fail(source, 'Return a list of named typed arrays');
                  const entries = source.elements.flatMap((item): Stmt[] => {
                    if (plain) {
                      if (!ts.isNumericLiteral(item))
                        return fail(item, 'Return a dense literal of numbers beside a typed array');
                      return [];
                    }
                    if (!ts.isIdentifier(item))
                      return fail(item, 'Name each typed array before returning it in an array');
                    const entry = object(lowering, item, scope, {}).value;
                    if (!entry.object?.view || !kinds.includes(entry.object.view))
                      fail(item, 'Expected a typed array of the declared kind');
                    return [
                      { kind: 'const', name: '#item' + this.temporaries++, expr: entry.expr, loc: location(item) },
                    ];
                  });
                  return [
                    { kind: 'const', name, expr: { kind: 'new', loc }, loc },
                    ...entries,
                    {
                      kind: 'write',
                      object: value,
                      field: 'length',
                      value: { kind: 'literal', value: source.elements.length, loc },
                      loc,
                    },
                    { kind: 'return', expr: value, loc },
                  ];
                }
                const kind = newViewOf(source, checker);
                if (!kind || !kinds.includes(kind)) return fail(source, 'Return a new typed array of a declared kind');
                return [...create(lowering, name, source, kind, scope), { kind: 'return', expr: value, loc }];
              };
              return result(assignment);
            }
            if (output.dense && lowering.fn.nullable && assignment.kind === ts.SyntaxKind.NullKeyword) {
              const loc = location(node);
              return [{ kind: 'return', expr: { kind: 'null', loc }, loc }];
            }
            if (output.matrix) {
              if (ts.isArrayLiteralExpression(assignment) && assignment.elements.length) {
                const loc = location(node);
                const name = '#rows' + this.temporaries++;
                const rows: Expr = { kind: 'var', name, loc };
                const writes: Stmt[] = [
                  { kind: 'const', name, expr: { kind: 'new', loc }, loc },
                  {
                    kind: 'write',
                    object: rows,
                    field: 'length',
                    value: { kind: 'literal', value: assignment.elements.length, loc },
                    loc,
                  },
                ];
                for (const [i, element] of assignment.elements.entries()) {
                  if (!ts.isIdentifier(element)) fail(element, 'Return an array of numeric vector names');
                  const { value } = object(lowering, element, scope, {});
                  if ((value.object as Reference).dense !== 'float64')
                    fail(element, 'Return an array of numeric vector names');
                  writes.push({
                    kind: 'write',
                    object: rows,
                    field: matrixRow,
                    value: value.expr,
                    ...(i && { index: { kind: 'literal' as const, value: i, loc } }),
                    loc,
                  });
                }
                return [...writes, { kind: 'return', expr: rows, loc }];
              }
              const { value } = object(lowering, assignment, scope, {});
              if (!(value.object as Reference).matrix) fail(assignment, 'Return a numeric matrix parameter');
              return [{ kind: 'return', expr: value.expr, loc: location(node) }];
            }
            if (!output.dense && !output.view) {
              if (
                ts.isObjectLiteralExpression(assignment) &&
                (output.shape.some((f) => f.sort === 'object' && viewNamed(f.refinement)) ||
                  [...known.values()].some((o) => o.view))
              )
                return freshRecord(lowering, assignment, output.shape, scope);
              const input = ts.isIdentifier(assignment) && checker.getSymbolAtLocation(assignment)?.valueDeclaration;
              if (!input || !ts.isParameter(input) || input.parent !== lowering.declaration)
                return fail(assignment, 'Return an object parameter directly');
              const { value, shape } = object(lowering, assignment, scope, {});
              checkFields(assignment, shape, output.shape);
              return [{ kind: 'return', expr: value.expr, loc: location(node) }];
            }
            if (output.dense && ts.isArrayLiteralExpression(assignment) && !assignment.elements.length) {
              const loc = location(assignment);
              const name = '#empty' + this.temporaries++;
              const object: Expr = { kind: 'var', name, loc };
              return [
                { kind: 'const', name, expr: { kind: 'new', loc }, loc },
                { kind: 'write', object, field: 'length', value: { kind: 'literal', value: 0, loc }, loc },
                { kind: 'return', expr: object, loc },
              ];
            }
            const kind = newViewOf(assignment, checker);
            const wanted = output.view;
            if (kind && kind === wanted) {
              const name = '#new' + this.temporaries++;
              const loc = location(node);
              const made = create(lowering, name, assignment, kind, scope);
              return [...made, { kind: 'return', expr: { kind: 'var', name, loc }, loc }];
            }
            const { value } = object(lowering, assignment, scope, {});
            const { dense, view } = value.object as Reference;
            if (view !== wanted) fail(assignment, `Return a ${wanted ?? 'array parameter'}`);
            if (!dense && !view) fail(assignment, 'Return a dense array parameter');
            return [{ kind: 'return', expr: value.expr, loc: location(node) }];
          }
          if (
            ts.isBinaryExpression(assignment) &&
            (assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
              compoundOperator(assignment.operatorToken.kind))
          )
            return store(lowering, assignment, scope, true);
        }
        if (!ts.isExpressionStatement(node)) return;
        const effect = unwrap(node.expression);
        if (
          ts.isCallExpression(effect) &&
          ts.isPropertyAccessExpression(effect.expression) &&
          arrayChange(effect) &&
          refers(lowering, effect.expression.expression, scope) &&
          checker.isArrayType(checker.getTypeAtLocation(effect.expression.expression))
        ) {
          const { value } = object(lowering, effect.expression.expression, scope, {});
          const dense = (value.object as Reference).dense;
          const optional = effect.questionDotToken ?? effect.expression.questionDotToken;
          if (dense && !optional && arrayChange(effect) !== 'push')
            return moveElements(lowering, scope, value.expr, dense, effect, (value.object as Reference).records);
          if (!dense || optional) fail(effect, 'Use a direct method call on a dense array parameter');
          return writeArray(
            lowering,
            scope,
            value.expr,
            dense,
            effect.arguments,
            undefined,
            false,
            (value.object as Reference).records,
          );
        }
        if (
          ts.isBinaryExpression(effect) &&
          ts.isAwaitExpression(unwrap(effect.right)) &&
          !ts.isIdentifier(effect.left)
        ) {
          if (
            !waitsToStore(effect) ||
            (effect.operatorToken.kind !== ts.SyntaxKind.EqualsToken && !compoundOperator(effect.operatorToken.kind)) ||
            !refers(lowering, effect.left, scope)
          )
            return fail(effect, 'Give the awaited value a name first, then assign the field in a separate statement');
        }
        const stored = store(lowering, effect, scope);
        if (stored) return stored;
        const called = ts.isCallExpression(effect) && !entryOf(effect) && call(lowering, effect, scope, {}, true);
        if (called)
          return [{ kind: 'const', name: '#call' + this.temporaries++, expr: called.expr, loc: location(node) }];
      },
    };
  }
}
