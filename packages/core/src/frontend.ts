import { returnedRows, rowBody, rowReads } from './row-results.js';
import { bucketBody, bucketShape, bucketReads } from './bucket-results.js';
import { elementStatement, browserReturn } from './lower-browser-results.js';
import { checkJsxResult, jsxFactory, returnedJsx } from './lower-jsx.js';
import { isAssignment, withAssignments, withUpdates } from './lower-updates.js';
import {
  checkArrayReads,
  lengthInput,
  methodTest,
  namesInput,
  returnsInput,
  written as writtenUse,
} from './array-reads.js';
import type {
  Wider,
  CallbackContract,
  Diagnostic,
  Expr,
  Fn,
  Location,
  Nullable,
  Param,
  Shape,
  Sort,
  Stmt,
  TrustedDeclaration,
} from '@verifyscript/ir';
import {
  numericRefinement,
  predicate,
  suggestIntegers,
  arrayInputs,
  arraysOf,
  holdsArray,
  inputsOf,
  objectLeaves,
  whenThere,
  arrayOf,
  children,
  declaredName,
  elementSort,
  expressions,
  isArray,
  isCollection,
  isGeneric,
  isMixed,
  isNullable,
  presenceOf,
  arrayIn,
  nullable,
  sortParts,
  statements,
} from '@verifyscript/ir';
import { boundNames, knownNumericType, lostSignature, lostType, numericAnnotationName } from './jsdoc-numeric.js';
import {
  packageElements,
  arrayUnion,
  objectUnion,
  classFieldTypes,
  packageRecord,
  pairShape,
  patternInputs,
  objectLiteralDefault,
  parameterKey,
  patternShape,
  reading,
  readableField,
  readsFieldArray,
  inferredFields,
  jsdocFields,
  filledRecord,
  recordFields,
  namedResult,
  presentType,
  recordShape,
  extraFields,
  presentRecordShape,
  recordValues,
  rowShape,
  valueShape,
} from './records.js';
import { callbackContracts } from './callback-contract.js';
import { genericStep } from './callback-context.js';
import {
  calledParameter,
  functionFields,
  functionText,
  functionType,
  parameterCall,
  refuseFunction,
} from './function-parameters.js';
import { genericField, resultField, projectedIdentity, indexedProjection } from './generic-fields.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { commonJs, commonJsUnsupported, replacedExports, standardCalls } from './isolated.js';
import { getterCaller, classCaller, instanceCaller, scalarClassCaller } from './ts-classes.js';
import { classInvariants, contractClass, inert, uncheckedPart } from './methods.js';
import { classStandIns, standInForClass, localFieldMixin } from './class-types.js';
import {
  changes,
  foreignWrites,
  freshTag,
  memberKey,
  mentionsPrototype,
  namedWrites,
  replacesDeclarations,
  unwrap,
  type ModuleWrites,
} from './module-writes.js';
import {
  assignments,
  builtinUse,
  baseOf,
  classesIn,
  derivedClasses,
  freshWrapper,
  mayDerive,
  unseenBase,
  mayReplace,
  memberPlace,
  comparable,
  type Overrider,
  overrides,
  readable,
  typedLength,
  usedClasses,
  webAttribute,
  webDeclaration,
} from './patches.js';
import {
  either,
  opaque,
  parameterName as typeParameterName,
  scalar,
  numeric,
  untested,
  type Typed,
  wordOperators,
} from './scalar.js';
import type { Scope } from './loop-inference.js';
import {
  assertion,
  contract,
  convert,
  declaredFunction,
  executable,
  generated,
  isDestructured,
  isUndefined,
  Lowering,
  type Counted,
  type Numbers,
  marker,
  narrowTo,
  nothing,
  neverMissing,
  once,
  postcondition,
  parameterName,
  plainName,
  type Environment,
  type Mode,
  type Signature,
  type Use,
} from './lowering.js';
import {
  methodCall,
  objectRead,
  external,
  cancelTimer,
  defineProperty,
  globalRead,
  pagePresence,
  documentTest,
  elementTest,
  hostResult,
  measuredField,
  selectorMatch,
  stopsTimer,
  fieldPath,
  fieldValue,
  libraryInputs,
  sameBuffer,
  platformBuffer,
  packageParameter,
  packageResult,
  objectPath,
  presence,
  whole,
} from './lower-objects.js';
import { nodeClass, nodeImport, nodeObject } from './lower-node-classes.js';
import { socketImport } from './lower-socket.js';
import { pathMember, pathValue } from './lower-path.js';
import { constructorStore, counterCache, moduleConstructor, moduleReset } from './module-cache.js';
import { forgetPage } from './page-state.js';
import { utf8 } from './lower-utf8.js';
import { matchRead, matchReads, matchValue, patternArgument, someValue } from './lower-matches.js';
import { callbackReplacement, replacementLoops, stepReturn } from './lower-replacements.js';
import { foundPart, matchTest, optionalRead, stringChain, text } from './lower-strings.js';
import { dictionaryPresence, lengthsRead, readKeys, givesArrays, unreadParameter } from './read-keys.js';
import { mathConstant } from './numeric-limits.js';
import { changed } from './field-types.js';
import { isGlobal, namesOf } from './scopes.js';
import {
  returnedCollection,
  returnedSetIdentity,
  inferredCollection,
  collectionRead,
  firstSetValue,
  collectionUpdate,
  membershipMap,
  mapStoreParameter,
  mapEntry,
  mapRead,
  type Lookup,
} from './lower-collections.js';
import {
  arrayFieldTest,
  bindRecord,
  changedRecord,
  checkDefaults,
  hasElement,
  memberTest,
  entryCount,
  descriptorQuery,
  freezeParameter,
  objectAnd,
  missingBinding,
  ofRecord,
  mapUses,
  claimAbout,
  recordValue,
  there as recordPresent,
  relativePosition,
  refuseUnclaimed,
} from './lower-records.js';
import {
  arrayValue,
  checkRows,
  count,
  join,
  evaluates,
  listText,
  listTextCalls,
  readsListText,
  textReplacedHere,
  isNewArray,
  iterate,
  tablePredicate,
  noteArrays,
  push,
  recordCall,
  reduce,
  refuseSharedArray,
  setUses,
  withoutName,
} from './lower-arrays.js';
import { strip } from './inner-functions.js';
import {
  callsInner,
  innerDeclaration,
  isScalar,
  localFunction,
  refuseChanges,
  unreadComments,
} from './local-functions.js';
import { assign, startedTogether, variables } from './lower-locals.js';
import {
  chained,
  makesArray,
  noArray,
  noElement,
  noObject,
  objectNamed,
  givesNamedObject,
  literalProblem,
  objectResult,
  recordPush,
  recordResult,
  resultFields,
  returnsLiterals,
  returnsNewObjects,
  resultPath,
  returnedArms,
  returnedMissing,
  returnedObject,
  tupleMapCast,
  returnedRecords,
  returnsArray,
  sameElement,
  unnamed,
} from './record-results.js';
import { doLoop, forLoop, forEachLoop, forOf, measure, whileLoop } from './lower-loops.js';
import { functionCall, isSnapshot, rangedParameters, taggedCall, unlikeEntry } from './lower-calls.js';
import { tableRead, wholeTable } from './lower-tables.js';
import { codeText, conversion, indexedRounding, mathCall, moduleVariable, numberConstant } from './lower-math.js';
import { switchStatement } from './lower-switch.js';
import { dateArgument, dateUse, dateUpdate, dateValue, isResult, madeDate, refuseShared } from './lower-dates.js';
import { nullableView, viewInput, viewLengthInput, viewOf, viewResult } from './lower-views.js';
import {
  dynamicConstruction,
  constructedValue,
  asksTypeof,
  known,
  markerClass,
  messageOf,
  typeTest,
  unknownRead,
} from './lower-unknown.js';
import { elementSearch } from './record-search.js';
import { search, searchLiteral } from './value-search.js';
import { ranges } from './record-storage.js';
import { refuseFeatures } from './refused-features.js';
import {
  checked,
  claimsNever,
  elementsShape,
  wherePresent,
  onlyBranch,
  recordDeclaration,
  taggedShape,
  withUnions,
  takesNever,
  throwingHelper,
} from './tagged-unions.js';
import { fail, findJsx, literalResult, location, replacesNames, Unsupported } from './unsupported.js';
import {
  addsToPrototype,
  assignedFunctionUnsupported,
  assignsFunction,
  oldClassUnsupported,
  unsupportedStyle,
} from './unsupported-styles.js';
import { tableOf } from './constant-tables.js';
import {
  arrowBinding,
  checkModule,
  describesAsset,
  closed,
  builtinMember,
  arithmeticCall,
  constantEpoch,
  constantPower,
  exponentOfTwo,
  constant,
  declarations,
  functionBinding,
  functionNames,
  helperObject,
  mutableHelpers,
  functionStrings,
  functionStringStore,
  implementation,
  importUse,
  inexactPower,
  inertArrowBinding,
  isModuleValue,
  writeOnlyMap,
  loadsNothing,
  moduleValue,
  otherUse,
  constantText,
  namedConstant,
  symbolConstant,
  symbolField,
  mathBinding,
  resolveSymbol,
  typeImport,
  unstableArrow,
  valueSymbol,
  type CheckedFunction,
  type Constants,
  moduleSpecifier,
} from './module-scope.js';
import { checkOverloads } from './overloads.js';
import { ObjectWrites, randomFill } from './object-writes.js';
import { pageSignature, usesPage } from './page-globals.js';
import { isEntryDeclaration, nativeCall, scalarSnapshot } from './entry-value.js';
import {
  arraySort,
  arrayKinds,
  arrayType,
  checkClaims,
  hasDate,
  hasError,
  isDate,
  isRegExp,
  isAny,
  knownSort,
  nilOf,
  scalarIn,
  scalarUnion,
  scalarAnnotation,
  numericDefaults,
  parameterSort,
  plainAlias,
  scalarSort,
  changedCollection,
  collectionParameter,
  identitySort,
  identityMaps,
  mapShape,
  rangedSet,
  setSort,
  type Policy,
} from './declared-sorts.js';
import { constantType, parameterType, resultType, returnType } from './signature-types.js';
import { isLemma, isNative, proofOnly, refinement, commentReturnType, commentType } from './syntax.js';
import { builtIn, javascriptFile, relativePath } from './extensions.js';
import { libraryTypes, packOf, platformFile, platformGlobal, type Libraries } from './library.js';
import { processBinding, processValue, emptyTick } from './lower-process.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { packageGuard, importProblem } from './library-imports.js';
import type { LibraryImport, LibraryImports, LibraryUse } from './library-imports.js';
import { predicateClaims } from './type-predicates.js';
import { inTypeQuery, literalDeclaration, topLevel, type Untrusted } from './untrusted.js';
import type { browserArguments, BuiltinWrite } from './wrong-stores.js';
import { checkVars, isModule, moduleRecord, moduleScalar, numberVariable, stringDefault } from './var-scope.js';
import { providerCall, providerSetter } from './module-provider.js';
import {
  isParse,
  namesType,
  parsesWith,
  schemaFacts,
  nullableSchema,
  refuseOtherSchema,
  refuseSchemaPattern,
  schemaPart,
  schemaTypeName,
  unnamedParse,
} from './schemas.js';
import { parsed, readCondition } from './schema-parses.js';
import {
  afterBlocks,
  afterStatement,
  asyncIterableType,
  awaited,
  checkAsync,
  checkNarrow,
  checkPostcondition,
  fulfilled,
  returnedPromise,
  promiseValue,
  givesPromise,
  isAsync,
  isGenerator,
  yieldedRecord,
  promiseAll,
  opaqueAsyncInput,
  opaqueAsyncStatement,
  promiseType,
  resultAnnotation,
} from './lower-await.js';
import { basename, relative, resolve } from 'node:path';
import { classChain, shapeStore } from './class-fields.js';
import ts from 'typescript';
import {
  hasContractTag,
  isClause,
  invariantFirst,
  nothingGetsTo,
  readParts,
  trustedBodies,
  trustedBody,
  unreadCode,
  unreached,
} from './contract-expression.js';

/** Whether code has a clause of a contract. */
export const contracted = (node: ts.Node, checker: ts.TypeChecker): boolean =>
  (ts.isCallExpression(node) && !!marker(checker, node)) ||
  !!ts.forEachChild(node, (child) => contracted(child, checker));

// A numeric type of this package states a range, so a function with one in its signature has a contract too.
const namesRange = (node: ts.Node, checker: ts.TypeChecker): boolean =>
  (ts.isTypeNode(node) && !!numericAnnotationName(node, checker)) ||
  !!ts.forEachChild(node, (child) => namesRange(child, checker));
/** Whether a statement or function has a contract of its own. */
export const statesContract = (node: ts.Node, checker: ts.TypeChecker) =>
  contracted(node, checker) ||
  hasContractTag(topLevel(node)) ||
  ((ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) &&
    [
      constantType(node, checker)?.type,
      resultType(node, checker),
      ...node.parameters.map((p) => parameterType(p, checker)),
    ].some((type) => type && namesRange(type, checker)));

/** What a top-level statement is, for one that no check covers. */
function unsupportedStatement(node: ts.Node, native: boolean) {
  if (ts.isClassDeclaration(node)) {
    if (native) return 'Unsupported top-level class in a .vts file. Declare classes in a .ts or .js file';
    const part = hasContractTag(node) && uncheckedPart(node);
    if (part)
      return `Unsupported top-level class. Its contracts are not checked, because it ${part}. Remove that, or move the contracts to functions`;
    throw new Unsupported(
      node,
      'Unsupported top-level class. Add JSDoc contracts to its methods to check them',
      'unannotated-class',
    );
  }
  if (addsToPrototype(node)) return oldClassUnsupported;
  if (commonJs(node)) return commonJsUnsupported;
  if (assignsFunction(node)) return assignedFunctionUnsupported;
  const kind = (): string => {
    if (ts.isFunctionDeclaration(node)) {
      if (node.asteriskToken) return 'a generator function. Checked functions return one value';
      if (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword))
        return 'an async function in a .vts file. Declare it in a .ts or .js file';
      return node.name
        ? 'a function without a body. ' +
            (native
              ? 'Overloads are unsupported in a .vts file, so write one signature'
              : 'Expected its implementation')
        : 'a function without a name. Expected a named function';
    }
    if (ts.isModuleDeclaration(node)) return 'a namespace. Declare its functions at the top level of a file';
    if (ts.isEnumDeclaration(node)) return 'an enum. Declare a constant for each value';
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
      return 'a type that is neither a record nor an alias of an array, bigint, number, boolean or string';
    if (ts.isExportAssignment(node)) return 'the export of an expression. Export a named function or constant';
    if (ts.isExpressionStatement(node) && ts.isAwaitExpression(node.expression))
      return 'await at the top level. It runs when the module loads and is not checked. Move it to another file';
    return `${ts.SyntaxKind[node.kind]}. It runs when the module loads and is not checked. Move it to another file`;
  };
  return `Unsupported top-level statement: ${kind()}`;
}

/** Whether evaluating a value creates a function or class that could be checked if it were declared as one. */
export function createsFunction(value: ts.Expression | undefined): boolean {
  if (!value) return false;
  if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value))
    return createsFunction(value.expression);
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isClassExpression(value);
}

function increasingCallback(type: ts.TypeNode | undefined, checker: ts.TypeChecker, generic: boolean) {
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
  const binding = checker.getSymbolAtLocation(type.typeName)?.declarations?.[0];
  if (!binding || !ts.isImportSpecifier(binding)) return false;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  return (
    (clause.phaseModifier === ts.SyntaxKind.TypeKeyword || binding.isTypeOnly) &&
    ts.isStringLiteral(source) &&
    source.text === '@verifyscript/core' &&
    (binding.propertyName ?? binding.name).text === (generic ? 'GrowingStep' : 'IncreasingBigInt')
  );
}

// A void entry point has a single internal completion value. It is
// never visible to the source program or emitted into JavaScript.
function complete(loc: Location): Stmt {
  return { kind: 'return', loc, expr: { kind: 'literal', loc, value: true } };
}

/** A value of type unknown, which the engine has to prove to be one of a type such as `number|string`. */
function oneOf(lowering: Lowering, value: Expr, type: string, message: string): Typed {
  const { loc } = value;
  const body: Expr = { kind: 'var', name: lowering.freshCallbackBinding(), loc };
  const check = { expr: predicate(type, body, 'unknown')!, message };
  return { sort: 'unknown', expr: { kind: 'binding', name: body.name, value, check, body, loc } };
}

/** The value of a name, a field or an element where TypeScript has excluded null or undefined. */
function narrowed(lowering: Lowering, node: ts.Expression, value: Typed, mode: Mode, message?: string): Typed {
  if (!isNullable(value.sort) && value.sort !== 'unknown') return value;
  // An invariant also holds before the test and the assignments that TypeScript has taken into account in its type.
  if (lowering.proofContext(mode) && isTested(node)) return value;
  if (value.sort === 'unknown') return known(lowering, node, value);
  const { base, ...nil } = sortParts(value.sort);
  const { checker } = lowering;
  const symbol = nil.undefined && ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
  const hidden = !!symbol && hidesUndefined(symbol, checker) && takesUndefined(lowering, node);
  const found = checker.getTypeAtLocation(node);
  // Only null or undefined is left, which has to be proved like any other claim.
  if (!hidden && base && !isGeneric(base) && !sortParts(knownSort(found) ?? base).base)
    return {
      sort: value.sort,
      expr: convert(
        known(lowering, node, { sort: 'unknown', expr: convert(value, 'unknown', node) }),
        value.sort,
        node,
      ),
    };
  const type = nilOf(found);
  const admits = { null: nil.null && type.null, undefined: nil.undefined && (type.undefined || hidden) };
  return base ? narrowTo(value, nullable(base, admits), message) : value;
}

// Keep the ordinary bounds obligation unless this use (or a use of the inferred const)
// explicitly handles absence. TypeScript normally types xs[i] as the element type.
// A return that takes undefined counts only with `returns`.
function testsMissingIndex(lowering: Lowering, node: ts.Expression, scope: Scope, returns = true): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return testsMissingIndex(lowering, parent, scope, returns);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.getText();
    // Between booleans, || is a test and no fallback.
    if (op === '||' && lowering.checker.getTypeAtLocation(node).flags & ts.TypeFlags.BooleanLike) return false;
    // The right operand is itself the value, as xs[j] in `xs[i] || xs[j] || 0`.
    if (op === '??' || op === '||') return parent.left === node || testsMissingIndex(lowering, parent, scope, returns);
    return /^[!=]==?$/.test(op) && isUndefined(lowering, parent.left === node ? parent.right : parent.left, scope);
  }
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isConditionalExpression(parent))
    return parent.condition !== node && testsMissingIndex(lowering, parent, scope, returns);
  if (ts.isTypeOfExpression(parent)) return true;
  if (
    parent === lowering.declaration ||
    (ts.isReturnStatement(parent) && ts.findAncestor(parent, ts.isFunctionLike) === lowering.declaration)
  )
    return returns && !lowering.methods && !lowering.fn.arrayResult && !!sortParts(lowering.fn.sort).undefined;
  if (
    !ts.isVariableDeclaration(parent) ||
    !ts.isIdentifier(parent.name) ||
    !ts.isVariableDeclarationList(parent.parent) ||
    !(parent.parent.flags & ts.NodeFlags.Const)
  )
    return false;
  const type = parent.type ?? commentType(parent);
  if (type && !nilOf(lowering.checker.getTypeFromTypeNode(type)).undefined) return false;
  const symbol = lowering.checker.getSymbolAtLocation(parent.name);
  const uses = (namesOf(node.getSourceFile()).get(parent.name.text) ?? []).filter(
    (use) => use.pos > parent.end && symbol && lowering.checker.getSymbolAtLocation(use) === symbol,
  );
  // Returning the const says nothing about its other uses, as in `f(x); return x`, which still need the element.
  return (
    uses.some((use) => testsMissingIndex(lowering, use, scope, false)) ||
    (uses.length > 0 && uses.every((use) => testsMissingIndex(lowering, use, scope, returns)))
  );
}

function optionalIndex(
  lowering: Lowering,
  node: ts.ElementAccessExpression | ts.CallExpression,
  name: string,
  element: Sort,
  scope: Scope,
  mode: Mode,
): Typed {
  const loc = location(node);
  const { base, ...nil } = sortParts(element);
  const sort = nullable(base, { ...nil, undefined: true });
  const argument = ts.isCallExpression(node)
    ? relativePosition(lowering, node, name, scope, mode)
    : lowering.expression(node.argumentExpression, scope, mode);
  return once(lowering, argument, (value) => {
    const index = convert(value, 'number', ts.isCallExpression(node) ? node : node.argumentExpression);
    const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
    const lower = binary('<=', { kind: 'literal', value: 0, loc }, index);
    const upper = binary('<', index, { kind: 'length', name, loc });
    const inside = binary('&&', lower, upper);
    const whole: Expr = { kind: 'math', method: 'isSafeInteger', args: [value.expr], loc };
    const test = value.sort === 'number' ? inside : binary('&&', whole, inside);
    const read: Typed = { sort: element, expr: { kind: 'index', name, index, loc } };
    return {
      sort,
      expr: {
        kind: 'conditional',
        test,
        yes: convert(read, sort, node),
        else: convert(nothing(undefined, loc), sort, node),
        loc,
      },
    };
  });
}

/** A read that gives undefined if there is nothing to read, although its type may not say so. */
const maybeMissing = (...read: Parameters<typeof optionalRead>) =>
  tablePredicate(...read) ?? tableRead(...read) ?? optionalRead(...read) ?? mapEntry(...read);

/** Whether a name can be undefined where TypeScript says it is not, because of its type or its first value. */
function hidesUndefined(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  const d = symbol.valueDeclaration;
  const types = [checker.getTypeOfSymbol(symbol)];
  if (d && ts.isVariableDeclaration(d) && d.initializer) types.push(checker.getTypeAtLocation(d.initializer));
  return types.some((type) => !nilOf(type).undefined);
}

/**
 * Whether the code around an expression has a meaning for undefined. TypeScript leaves it out of the type of `T[key]`,
 * and so of a local with this value, but code can still test for it.
 */
function takesUndefined(lowering: Lowering, node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return takesUndefined(lowering, parent);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.getText();
    if (op === '=') return nilOf(lowering.checker.getTypeAtLocation(parent.left)).undefined;
    if (!/^([!=]==?|\?\?|&&|\|\|)$/.test(op)) return false;
    // The left operand of && can be the result.
    return (parent.left === node && op !== '&&') || /^[!=]/.test(op) || takesUndefined(lowering, parent);
  }
  if (ts.isConditionalExpression(parent)) return parent.condition === node || takesUndefined(lowering, parent);
  if (ts.isReturnStatement(parent) || parent === lowering.declaration) return sortParts(lowering.fn.sort).undefined;
  if (ts.isCallExpression(parent)) return takesMissing(lowering, parent, parent.arguments.indexOf(node));
  if (ts.isVariableDeclaration(parent)) {
    const type = parent.type ?? commentType(parent);
    if (type) return nilOf(lowering.checker.getTypeFromTypeNode(type)).undefined;
    if (!ts.isIdentifier(parent.name)) return false;
    // Without a test, the place to report is the one that reads the value.
    const symbol = lowering.checker.getSymbolAtLocation(parent.name);
    const uses = (namesOf(node.getSourceFile()).get(parent.name.text) ?? []).filter(
      (use) => use.pos > parent.end && lowering.checker.getSymbolAtLocation(use) === symbol,
    );
    return !uses.length || uses.some((use) => takesUndefined(lowering, use));
  }
  return (
    ts.isTypeOfExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
    ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
      parent.expression === node)
  );
}

/** Whether a call has a meaning for undefined as its argument at a position: `Boolean(x)`, `clearTimeout(x)` or a checked function. */
function takesMissing(lowering: Lowering, { expression: callee }: ts.CallExpression, at: number) {
  const target = lowering.signatureOf(callee);
  // The declaration of a package does not show whether the parameter has a default.
  if (!target || target.trusted?.package)
    return (
      stopsTimer(callee, lowering.checker) ||
      (ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'Object' &&
        callee.name.text === 'is' &&
        builtIn(lowering.checker.getSymbolAtLocation(callee.expression)?.valueDeclaration)) ||
      (ts.isIdentifier(callee) &&
        callee.text === 'Boolean' &&
        builtIn(lowering.checker.getSymbolAtLocation(callee)?.valueDeclaration))
    );
  const name = target.declaration.parameters[at]?.name.getText();
  const sort = target.fn.params.find((p) => p.name === name)?.sort;
  return sort === 'unknown' || (isNullable(sort) && sortParts(sort).undefined);
}

/** Whether the code around an expression in a clause tests for a missing value, so that the result has a value. */
function isTested(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isTested(parent);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.getText();
    if (/^[!=]==?$/.test(op)) return true;
    if (/^(\?\?|\|\|)$/.test(op) && parent.left === node) return true;
    // It can be the result.
    return /^(\?\?|&&|\|\|)$/.test(op) && isTested(parent);
  }
  return (
    (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isConditionalExpression(parent) && parent.condition === node)
  );
}

/** `left ?? right` for a left operand that can be null or undefined. */
function coalesce(node: ts.BinaryExpression, left: Typed, right: Typed): Typed {
  const { base, ...nil } = sortParts(left.sort);
  const other = sortParts(right.sort).base;
  const sort =
    base && other && base !== other && isGeneric(base) && (isGeneric(other) || other === 'string')
      ? 'unknown'
      : base
        ? either(base, right.sort, node, fail)
        : right.sort;
  const from = convert(left, nullable(sortParts(sort).base, nil), node.left);
  const expr: Expr = {
    kind: 'binary',
    op: '??',
    left: from,
    right: convert(right, sort, node.right),
    loc: location(node),
  };
  return { sort, expr };
}

/** A test of an array parameter that can be null or undefined, or a read of it behind `?.`. */
function optionalArray(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, use: Use): Typed | undefined {
  if (ts.isParenthesizedExpression(node)) return optionalArray(lowering, node.expression, scope, mode, use);
  const loc = location(node);
  const own = use.condition ? lowering.missing(node) : undefined;
  if (own) return { sort: 'boolean', expr: lowering.isThere(own, loc) };
  if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
    const nil = (side: ts.Expression) => side.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, side, scope);
    const array = nil(node.right) ? node.left : nil(node.left) ? node.right : undefined;
    const name = array && lowering.missing(array);
    if (!name || lowering.updates.has(array)) return;
    lowering.updates.set(array, lowering.presence(name, loc));
    // The comparison reads nothing from the array.
    const test = lowering.where(name, () => lowering.expression(node, scope, mode, use));
    lowering.updates.delete(array);
    return test;
  }
  const nullish = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;
  const whole = nullish ? plainName(node.left) : node;
  const skipped = lowering.skipping(whole);
  if (!skipped) return;
  const { name, link } = skipped;
  const rest = lowering.chain(name, link, () => lowering.expression(whole, scope, mode));
  const test = lowering.isThere(name, loc);
  const choice = (sort: Sort, other: Typed, at: ts.Expression): Typed => ({
    sort,
    expr: { kind: 'conditional', test, yes: convert(rest, sort, whole), else: convert(other, sort, at), loc },
  });
  const other = nullish && lowering.expression(node.right, scope, mode);
  // The value of the chain is plain where the array is there.
  if (other && !isMixed(rest.sort)) return choice(either(rest.sort, other.sort, node, fail), other, node.right);
  const { base, ...nil } = sortParts(rest.sort);
  const none: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  const value = choice(nullable(base, { ...nil, undefined: true }), none, whole);
  return other ? coalesce(node, value, other) : value;
}

// The host supplies the module URL. The object itself is writable, so every use in this
// module must just read the URL. A projection cannot establish that restriction.
function moduleUrl(node: ts.Expression, lowering: Lowering): Typed | undefined {
  const meta = (n: ts.Node) => ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword;
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'url' || !meta(node.expression)) return;
  const file = node.getSourceFile();
  if (
    lowering.projected ||
    isNative(file) ||
    !builtIn(lowering.checker.getSymbolAtLocation(node.name)?.valueDeclaration)
  )
    return;
  const unsafe = (n: ts.Node): boolean => {
    if (meta(n)) {
      const access = n.parent;
      if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'url' || changed(access)) return true;
      let use: ts.Node = access;
      while (
        ts.isParenthesizedExpression(use.parent) ||
        ts.isAsExpression(use.parent) ||
        ts.isNonNullExpression(use.parent)
      )
        use = use.parent;
      return ts.isForOfStatement(use.parent) || ts.isForInStatement(use.parent);
    }
    return !!ts.forEachChild(n, unsafe);
  };
  if (unsafe(file)) fail(node, 'Cannot read import.meta.url because the module can change import.meta');
  return {
    sort: 'string',
    expr: { kind: 'apply', name: '#import.meta.url', sort: 'string', args: [], fresh: true, loc: location(node) },
  };
}

// A strict comparison can establish that a value is an object without
// identifying Object.prototype with any particular object in the proof.
function memberComparison(lowering: Lowering, node: ts.BinaryExpression, scope: Scope, mode: Mode): Typed | undefined {
  if (node.operatorToken.getText().length !== 3) return;
  const { checker, constants } = lowering;
  const loc = location(node);
  for (const side of [node.left, node.right]) {
    if (!ts.isIdentifier(side)) continue;
    const d = namedConstant(side, checker, constants);
    if (!d?.initializer) continue;
    const kind = builtinMember(d.initializer, checker);
    const other = side === node.left ? node.right : node.left;
    if (kind === 'tag' && isUndefined(lowering, other, scope))
      return { sort: 'boolean', expr: { kind: 'apply', name: '#tagUndefined', sort: 'boolean', args: [], loc } };
    if (kind === 'prototype' && ts.isIdentifier(other) && scope.get(lowering.nameOf(other)) === 'unknown') {
      const value = lowering.expression(other, scope, mode);
      if (value.sort !== 'unknown' || value.expr.kind !== 'var') return;
      return {
        sort: 'boolean',
        expr: {
          kind: 'binary',
          op: '&&',
          left: predicate('NonCallableObject', value.expr, 'unknown')!,
          right: { kind: 'apply', name: '#isObjectPrototype', sort: 'boolean', args: [value.expr], loc },
          loc,
        },
      };
    }
  }
}

// The same answer for each call, because an engine has a built-in or not.
function nativeProbe(node: ts.Expression): Typed | undefined {
  if (!ts.isCallExpression(node) || node.expression.getText() !== nativeCall) return;
  const name = '#native.' + (node.arguments[0] as ts.StringLiteral).text;
  return { sort: 'boolean', expr: { kind: 'apply', name, sort: 'boolean', args: [], loc: location(node) } };
}

// Each formatter can throw for an invalid locale. On normal return, no locale-specific text is assumed.
function intlFormat(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name, questionDotToken } = node.expression;
  if (name.text !== 'format' || questionDotToken || !ts.isNewExpression(receiver)) return;
  const ctor = receiver.expression;
  const { checker } = lowering;
  if (
    !ts.isPropertyAccessExpression(ctor) ||
    !['NumberFormat', 'DateTimeFormat'].includes(ctor.name.text) ||
    !platformGlobal(ctor.expression, checker) ||
    ctor.expression.text !== 'Intl' ||
    scope.has('Intl') ||
    !builtIn(checker.getSymbolAtLocation(ctor.name)?.valueDeclaration) ||
    !builtIn(checker.getSymbolAtLocation(name)?.valueDeclaration)
  )
    return;
  const method = 'Intl.' + ctor.name.text + '.format';
  if (lowering.proofContext(mode) || mode.quantified)
    return fail(node, method + ' is supported only in executable code');
  if (
    receiver.arguments?.length !== 1 ||
    node.arguments.length !== 1 ||
    receiver.arguments.some(ts.isSpreadElement) ||
    node.arguments.some(ts.isSpreadElement)
  )
    return fail(node, 'Expected new Intl.' + ctor.name.text + '(locale).format(value)');
  const locale = lowering.expected(receiver.arguments[0]!, scope, mode, 'string');
  const sort = lowering.float64 || lowering.mixed ? 'float64' : 'number';
  const value = lowering.expected(node.arguments[0]!, scope, mode, sort);
  const loc = location(node);
  return {
    sort: 'string',
    expr: {
      kind: 'external',
      receiver: 'Intl',
      loc,
      args: [locale, value],
      spec: {
        name: method,
        params: [
          { name: 'locale', sort: 'string' },
          { name: 'value', sort },
        ],
        fields: new Set(),
        float64: sort === 'float64',
        sort: 'string',
        requires: [],
        ensures: [],
        throws: true,
        declaration: {
          name: method,
          ...loc,
          declaration: 'Formatting a number with a locale returns a string if it returns normally.',
        },
      },
    },
  };
}

// The host can omit Intl or individual constructors. Evaluate only a guarded
// presence test, so the right side cannot throw when Intl is absent.
function intlProbe(lowering: Lowering, node: ts.Expression, scope: Scope): Typed | undefined {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken ||
    scope.has('Intl')
  )
    return;
  const { left, right } = node;
  if (
    !ts.isBinaryExpression(left) ||
    left.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    !ts.isTypeOfExpression(left.left) ||
    !ts.isStringLiteralLike(left.right) ||
    left.right.text !== 'undefined' ||
    !ts.isPrefixUnaryExpression(right) ||
    right.operator !== ts.SyntaxKind.ExclamationToken ||
    !ts.isPrefixUnaryExpression(right.operand) ||
    right.operand.operator !== ts.SyntaxKind.ExclamationToken
  )
    return;
  const member = right.operand.operand;
  if (
    !ts.isPropertyAccessExpression(member) ||
    member.questionDotToken ||
    ![left.left.expression, member.expression].every((id) => platformGlobal(id, lowering.checker) && id.text === 'Intl')
  )
    return;
  if (
    ![
      'Collator',
      'DateTimeFormat',
      'DisplayNames',
      'ListFormat',
      'Locale',
      'NumberFormat',
      'PluralRules',
      'RelativeTimeFormat',
      'Segmenter',
      'DurationFormat',
    ].includes(member.name.text)
  )
    return;
  return {
    sort: 'boolean',
    expr: {
      kind: 'apply',
      name: '#Intl.' + member.name.text,
      sort: 'boolean',
      args: [],
      fresh: true,
      loc: location(node),
    },
  };
}

// Only boolean operators can connect the build flag to the test. Lower the operators
// themselves as usual, so the right operand is evaluated on the same paths as in JavaScript.
function buildGuard(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isIfStatement(parent)) return parent.expression === node;
  if (
    ts.isParenthesizedExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken))
  )
    return buildGuard(parent);
  return false;
}

function expression(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, use: Use): Typed {
  const { checker, constants, functions, mixed, float64, ghosts, records, methods } = lowering;
  const updated = lowering.updates.get(node);
  // The variable can also hold null or undefined, and an assignment has the type of the value alone.
  if (updated) return isAssignment(node) ? narrowed(lowering, node, updated, mode) : updated;
  if (use.position) return recordCall(lowering, node as ts.CallExpression, scope, mode)!;
  if (
    lowering.projected &&
    ts.isIdentifier(node) &&
    node.text === '__DEV__' &&
    platformGlobal(node, checker) &&
    !scope.has(node.text)
  ) {
    if (!buildGuard(node))
      fail(node, 'Use the build flag in an if condition, such as if (__DEV__) or if (__DEV__ && requested)');
    return {
      sort: 'boolean',
      expr: { kind: 'apply', name: '#build.__DEV__', sort: 'boolean', args: [], fresh: true, loc: location(node) },
    };
  }
  const processRead = processValue(lowering, node, mode);
  if (processRead) return processRead;
  const promiseObject = returnedPromise(lowering, node, scope, mode);
  if (promiseObject) return promiseObject;
  const pathResult = pathValue(lowering, node, scope, mode);
  if (pathResult) return pathResult;
  const ofModule = moduleVariable(lowering, node, scope, mode);
  if (ofModule) return ofModule;
  if (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    valueSymbol(node.expression, checker)?.valueDeclaration === lowering.declaration &&
    functionStrings(lowering.declaration, checker)?.has(node.name.text)
  ) {
    const name = `#function-field ${node.expression.text}.${node.name.text}`;
    return { sort: 'string', expr: { kind: 'apply', name, sort: 'string', args: [], loc: location(node) } };
  }
  if (ts.isCallExpression(node) && providerCall(lowering.declaration, checker) === node) {
    if (lowering.proofContext(mode) || lowering.fn.spec || lowering.fn.lemma || (!float64 && !mixed))
      fail(node, 'A replaceable module function needs executable float64 code');
    const name = node.expression.getText();
    const loc = location(node);
    return {
      sort: 'float64',
      expr: {
        kind: 'external',
        receiver: '',
        args: [],
        loc,
        spec: {
          name,
          params: [],
          fields: new Set(),
          float64: true,
          sort: 'float64',
          requires: [],
          ensures: [],
          throws: true,
          declaration: {
            name,
            ...loc,
            declaration: 'Every replacement callback returns a number if it returns normally.',
          },
        },
      },
    };
  }
  const methodThere = methodTest(node, checker);
  if (methodThere !== undefined)
    return { sort: 'boolean', expr: { kind: 'literal', value: methodThere, loc: location(node) } };
  const asked = optionalArray(lowering, node, scope, mode, use);
  if (asked) return asked;
  const own =
    intlFormat(lowering, node, scope, mode) ??
    intlProbe(lowering, node, scope) ??
    moduleUrl(node, lowering) ??
    nativeProbe(node) ??
    methods?.expression(lowering, node, scope, mode, use) ??
    awaited(lowering, node, scope, mode, use) ??
    localFunction(lowering, node, scope, mode, use) ??
    (lowering.nullable ? stringChain(lowering, node, scope, mode) : undefined);
  // A call or an alias can invalidate TypeScript's narrowing of a mutable field.
  if (own)
    return isMixed(own.sort) &&
      (own.expr.kind === 'field' || ts.isPropertyAccessExpression(node) || ts.isNonNullExpression(node))
      ? narrowed(lowering, node, own, mode)
      : own;
  const matched =
    callbackReplacement(lowering, node, scope, mode) ??
    matchRead(lowering, node, scope, mode, use.condition) ??
    patternArgument(lowering, node, scope, mode) ??
    matchValue(lowering, node, scope, mode) ??
    newError(lowering, node, scope, mode);
  if (matched) return matched;
  const loc = location(node);
  const math = mathBinding(node, checker, constants);
  if (math && float64 && Object.hasOwn(Math, math.method)) {
    const value = Math[math.method as keyof Math];
    if (typeof value === 'number') return { sort: 'float64', expr: { kind: 'literal', loc, floating: true, value } };
  }
  const named = namedConstant(node, checker, constants);
  if (named) {
    if (symbolConstant(named, checker)) {
      if (named.getSourceFile() !== node.getSourceFile()) fail(node, 'Use a symbol constant in its own module');
      return {
        sort: 'unknown',
        expr: {
          kind: 'symbol',
          binding: named.name.getText(),
          id: named.getSourceFile().fileName + ':' + named.pos,
          loc,
        },
      };
    }
    wholeTable(lowering, node);
    const fixed = constantEpoch(named.initializer!, checker) ?? arithmeticCall(named.initializer!, checker);
    if (fixed !== undefined)
      return {
        sort: float64 && !mixed ? 'float64' : 'number',
        expr: { kind: 'literal', value: fixed, floating: float64 && !mixed, loc },
      };
    const value = constantText(named.initializer!, checker, constants);
    if (value !== undefined) return { sort: 'string', expr: { kind: 'literal', value, loc } };
    return lowering.expression(named.initializer!, new Map(), mode);
  }
  const power = constantPower(node, checker, constants);
  if (power !== undefined)
    return {
      sort: float64 && !mixed ? 'float64' : 'number',
      expr: { kind: 'literal', value: power, floating: float64 && !mixed, loc },
    };
  const exponentOf2 = float64 && exponentOfTwo(node, checker, constants);
  if (exponentOf2) {
    const left: Expr = { kind: 'literal', value: 2, floating: true, loc };
    const right = lowering.expected(exponentOf2, scope, mode, 'float64');
    return { sort: 'float64', expr: { kind: 'binary', op: '**', left, right, loc } };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken) {
    if (ts.isBigIntLiteral(node.left) && BigInt(node.left.text.slice(0, -1)) === 2n) {
      const right = lowering.expected(node.right, scope, mode, 'bigint');
      return {
        sort: 'bigint',
        expr: { kind: 'binary', op: '<<', left: { kind: 'literal', value: 1n, loc }, right, loc },
      };
    }
    const base = float64 && lowering.expression(node.left, scope, mode);
    if (base && ts.isNumericLiteral(node.left)) {
      const value = Number(node.left.text);
      if (Number.isFinite(value) && value > 1 && value !== 2) {
        const left = convert(base, 'float64', node.left);
        const right = lowering.expected(node.right, scope, mode, 'float64');
        return { sort: 'float64', expr: { kind: 'binary', op: '**', left, right, loc } };
      }
    }
    const exponent = float64 && lowering.expression(node.right, scope, mode).expr;
    if (
      !base ||
      !exponent ||
      !numeric(base.sort) ||
      exponent.kind !== 'literal' ||
      (exponent.value !== 2 && exponent.value !== 3)
    )
      return fail(node, inexactPower(node, checker, constants)!);
    const left = convert(base, 'float64', node.left);
    const right: Expr = { kind: 'literal', value: exponent.value, floating: true, loc: exponent.loc };
    return { sort: 'float64', expr: { kind: 'binary', op: '**', left, right, loc } };
  }
  const match = matchTest(lowering, node, scope, mode, use.condition);
  if (match) return match;
  let inner: ts.Expression = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (
    ts.isNonNullExpression(inner) ||
    (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    const call = ts.isNonNullExpression(inner) ? inner.expression : inner.left;
    const intent: Lookup = ts.isNonNullExpression(inner)
      ? { kind: 'assert' }
      : { kind: 'coalesce', fallback: inner.right };
    const entry = mapEntry(lowering, call, scope, mode, intent);
    if (entry) return entry;
    const read = collectionRead(lowering, call, scope, mode, intent);
    if (read) return read;
    const field = fieldPath(lowering, call);
    const test = field && presence(lowering, call);
    if (field && test) {
      const value = fieldValue(lowering, loc, field);
      if (ts.isNonNullExpression(inner)) return value;
      const other = lowering.expected(inner.right, scope, mode, value.sort);
      return { sort: value.sort, expr: { kind: 'conditional', test, yes: value.expr, else: other, loc } };
    }
    const value = maybeMissing(lowering, call, scope, mode);
    if (value && isNullable(value.sort))
      return ts.isNonNullExpression(inner)
        ? narrowTo(
            value,
            sortParts(value.sort).base ?? value.sort,
            `${call.getText()} can be ${sortParts(value.sort).null ? 'null or undefined' : 'undefined'}`,
          )
        : coalesce(inner, value, lowering.expression(inner.right, scope, mode));
  }
  const joined = join(lowering, node, scope, mode);
  if (joined) return joined;
  const asksMember =
    entryCount(lowering, node, scope, mode) ??
    descriptorQuery(lowering, node, scope, mode) ??
    memberTest(lowering, node, scope, mode);
  if (asksMember) return asksMember;
  const entry = maybeMissing(lowering, node, scope, mode);
  if (entry) {
    const missing = `${node.getText()} can be undefined`;
    // A method has no undefined values, so the value must be present there.
    if (!lowering.nullable) return narrowTo(entry, sortParts(entry.sort).base ?? entry.sort, missing);
    return takesUndefined(lowering, node) ? entry : narrowed(lowering, node, entry, mode, missing);
  }
  if (lowering.nullable) {
    if (node.kind === ts.SyntaxKind.NullKeyword) return nothing(null, loc);
    if (isUndefined(lowering, node, scope)) return nothing(undefined, loc);
    if (ts.isNonNullExpression(node)) {
      const value = lowering.expression(node.expression, scope, mode);
      if (value.sort === 'unknown') {
        const kinds = scalarUnion(checker.getTypeAtLocation(node), undefined, true) ?? fail(node, untested('!'));
        return oneOf(lowering, value.expr, kinds, `${node.expression.getText()} can be null or undefined`);
      }
      return narrowTo(value, sortParts(value.sort).base ?? fail(node, 'Expected a value before !'));
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    const type = checker.getTypeAtLocation(node.left);
    const missing = type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getNonNullableType(type) !== type;
    const excluded = 'Nullish coalescing needs a left operand whose type excludes null and undefined';
    if (missing && !lowering.nullable) fail(node, excluded);
    const value = lowering.expression(node.left, scope, mode);
    if (isMixed(value.sort)) return coalesce(node, value, lowering.expression(node.right, scope, mode));
    // Under strict null checks a left operand of a non-nullable primitive
    // type is the value. The right operand never runs. A field that a package
    // function takes is never undefined, although its type can say so.
    if (missing && (value.expr.kind !== 'var' || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)))
      fail(node, excluded);
    // The declared type of a field can admit null where the checker has narrowed it away.
    if (value.sort === 'object') fail(node, 'Nullish coalescing of objects is unsupported');
    return value;
  }
  const always = (value: boolean): Typed => ({ sort: 'boolean', expr: { kind: 'literal', value, loc } });
  const document = documentTest(lowering, node, !!use.condition);
  if (document) return document;
  if (use.condition && neverMissing(lowering, node, scope, true)) return always(true);
  // An object is true, and only null is not.
  const there = use.condition && objectPath(lowering, node) && presence(lowering, node);
  if (there) return { sort: 'boolean', expr: there };
  const exists = use.condition && hasElement(lowering, node, scope, mode, true);
  if (exists) return exists;
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    neverMissing(lowering, node.left, scope, true)
  )
    return lowering.expression(node.right, scope, mode);
  if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
    const nested = genericField(lowering, node, scope, mode);
    if (nested) return nested;
    const differs = node.operatorToken.getText()[0] === '!';
    const same =
      memberComparison(lowering, node, scope, mode) ??
      sameBuffer(lowering, node) ??
      returnsArray(lowering, node, scope, mode) ??
      sameElement(lowering, node.left, node.right, scope, mode);
    if (same) return differs ? { sort: 'boolean', expr: { kind: 'unary', op: '!', operand: same.expr, loc } } : same;
    const missing = (side: ts.Expression) =>
      side.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, side, scope);
    if (
      (missing(node.right) && neverMissing(lowering, node.left, scope)) ||
      (missing(node.left) && neverMissing(lowering, node.right, scope))
    )
      return always(differs);
    const [side, other] = missing(node.right) ? [node.left, node.right] : [node.right, node.left];
    if (node.operatorToken.getText().length === 3 && isUndefined(lowering, other, scope)) {
      const page = pagePresence(lowering, side, differs, mode);
      if (page) return page;
    }
    const element =
      missing(other) && (foundPart(lowering, side, scope, mode) ?? hasElement(lowering, side, scope, mode));
    if (element) {
      // The element is undefined, which equals null only with `==`.
      if (other.kind === ts.SyntaxKind.NullKeyword && node.operatorToken.getText().length === 3) return always(differs);
      return differs ? element : { sort: 'boolean', expr: { kind: 'unary', op: '!', operand: element.expr, loc } };
    }
    const nil = (side: ts.Expression) => side.kind === ts.SyntaxKind.NullKeyword;
    const present =
      (nil(other) && packageResult(lowering, side, scope, mode)?.call) ||
      (nil(node.right) ? presence(lowering, node.left) : nil(node.left) ? presence(lowering, node.right) : undefined);
    if (present)
      return {
        sort: 'boolean',
        expr: differs ? present : { kind: 'unary', op: '!', operand: present, loc },
      };
  }
  const tested = lowering.nullable
    ? (elementTest(lowering, node, mode) ??
      objectAnd(lowering, node, scope, mode) ??
      arrayFieldTest(lowering, node, scope, mode) ??
      typeTest(lowering, node, scope, mode) ??
      dateValue(lowering, node, scope, mode))
    : asksTypeof(node)
      ? typeTest(lowering, node, scope, mode)
      : undefined;
  if (tested) return tested;
  const only =
    ts.isConditionalExpression(node) && !mode.inContract && !lowering.proofContext(mode) && onlyBranch(node, checker);
  if (only) {
    const test = lowering.condition(node.condition, scope, mode);
    const value = lowering.expression(only.value, scope, mode);
    const holds: Expr = only.holds ? test : { kind: 'unary', op: '!', operand: test, loc };
    const name = lowering.freshCallbackBinding();
    return { ...value, expr: checked(name, value.expr, holds, 'Type invariant failed: never', loc) };
  }
  const platformObject = nodeObject(lowering, node, scope, mode);
  if (platformObject) return platformObject;
  const simple = scalar(
    node,
    loc,
    float64,
    mixed,
    (child) => lowering.expression(child, scope, mode),
    (child) => lowering.condition(child, scope, mode),
    fail,
    !mode.inContract && !mode.quantified && !mode.inCallback,
    lowering.fn.requires,
  );
  // The result of || has one type where only a false value can have another, as in `(s && n) || 0` for a string s.
  if (simple?.sort === 'unknown' && ts.isBinaryExpression(node) && node.operatorToken.getText() === '||')
    return narrowed(lowering, node, simple, mode);
  if (simple) return simple;
  const codes = codeText(lowering, node, scope, mode);
  if (codes) return codes;
  const encoded = utf8(lowering, node, scope, mode);
  if (encoded) return encoded;
  const string = text(
    lowering,
    node,
    scope,
    mode,
    (part) => functionText(lowering, part, mode) ?? listText(lowering, part, scope, mode),
  );
  if (string) return string;
  const converted = conversion(lowering, node, scope, mode);
  if (converted) return converted;
  const constant = mathConstant(node);
  if (constant !== undefined) {
    if (!builtIn(checker.getSymbolAtLocation((node as ts.PropertyAccessExpression).expression)?.valueDeclaration))
      fail(node, 'Expected the global Math object');
    if (!float64) fail(node, `${node.getText()} requires float64 mode`);
    return { sort: 'float64', expr: { loc, kind: 'literal', floating: true, value: constant } };
  }
  const ofParameter = genericField(lowering, node, scope, mode);
  if (ofParameter) return narrowed(lowering, node, ofParameter, mode);
  // Read one scalar from a trusted result in place. Keep the call on its original path,
  // including the right of ??, so neither throws nor preconditions are hoisted.
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isCallExpression(node.expression)) {
    const call = node.expression;
    const target = lowering.signatureOf(call.expression);
    const fields = target?.fn.fields;
    if (
      target?.fn.trusted &&
      !target.fn.promise &&
      !target.declaration.getSourceFile().isDeclarationFile &&
      fields &&
      !fields.some((field) => field.payload)
    ) {
      const field = fields.find((f) => f.name === node.name.text);
      if (field) {
        const name = lowering.freshCallbackBinding();
        const value = lowering.expression(call, scope, mode, { bind: name });
        const body: Expr = { kind: 'var', loc, name: name + '.' + field.name };
        return narrowed(
          lowering,
          node,
          { sort: field.sort, expr: { kind: 'binding', loc, name, value: value.expr, body } },
          mode,
        );
      }
    }
  }
  const ofPage =
    hostResult(lowering, node, scope, mode) ?? selectorMatch(lowering, node) ?? measuredField(lowering, node, mode);
  if (ofPage) return ofPage;
  const ofResult = resultField(lowering, node, scope, mode);
  if (ofResult) return ofResult;
  const kept = count(lowering, node, scope, mode);
  if (kept) return kept;
  const first = firstSetValue(lowering, node, scope);
  if (first) return first;
  const ofMap = mapRead(lowering, node, scope, mode);
  if (ofMap) return ofMap;
  const field = recordValue(lowering, node, scope, mode);
  if (field) {
    if (field.whole) return field;
    if (!field.indexed) return narrowed(lowering, node, field, mode);
    return takesUndefined(lowering, node)
      ? field
      : narrowed(lowering, node, field, mode, `${node.getText()} can be undefined`);
  }
  if (ts.isIdentifier(node)) {
    if (objectPath(lowering, node)) whole(lowering, node);
    const named = fieldPath(lowering, node);
    if (named) return fieldValue(lowering, loc, named);
    const binding = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const callbackLocal = binding && mode.callbackLocals?.get(binding);
    if (callbackLocal) return narrowed(lowering, node, callbackLocal, mode);
    if (binding && mode.callbackDeclared?.has(binding)) fail(node, 'Callback local used before its declaration');
    if (binding && ghosts.has(binding) && !lowering.proofContext(mode))
      fail(node, 'Ghost values cannot affect executable code');
    if (float64 && (node.text === 'NaN' || node.text === 'Infinity') && builtIn(binding?.valueDeclaration))
      return {
        sort: 'float64',
        expr: { kind: 'literal', loc, floating: true, value: node.text === 'NaN' ? NaN : Infinity },
      };
    const name = lowering.unionArray(node) ? lowering.nameOf(node) : lowering.irName(node);
    const sort = scope.get(name);
    if (!sort) missingBinding(lowering, node);
    if (!sort) refuseFunction(lowering, node);
    if (!sort) return fail(node, `Unknown or unsupported variable '${node.text}'`);
    if (isArray(sort)) fail(node, lowering.isSet(node) ? setUses : 'Arrays support only .length and indexed reads');
    if (lowering.dates.has(name)) {
      if (!isResult(lowering, node) && !dateArgument(lowering, node)) fail(node, dateUse(node.text));
      return madeDate({ kind: 'date', of: 'own', operand: { kind: 'var', name, loc }, loc });
    }
    if (isCollection(sort))
      fail(node, 'Use a Map or Set only through size, has, get and its update methods. It cannot be aliased');
    return narrowed(lowering, node, { sort, expr: { loc, kind: 'var', name }, object: methods?.known.get(name) }, mode);
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isCallExpression(node.expression) &&
    ts.isNumericLiteral(node.argumentExpression)
  ) {
    const name = calledParameter(lowering, node.expression);
    const index = Number(node.argumentExpression.text);
    if (name && lowering.fn.functions?.[name]?.second && (index === 0 || index === 1))
      return parameterCall(lowering, node.expression, scope, mode, false, index)!;
  }
  const part = unknownRead(lowering, node, scope, mode);
  if (part) return part;
  const accessed =
    (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) && !lowering.skips(node)
      ? objectPath(lowering, node.expression)
      : undefined;
  if (accessed) return objectRead(lowering, node as ts.AccessExpression, accessed, scope, mode);
  const nested =
    ts.isPropertyAccessExpression(node) && !lowering.isName(node.expression) && globalRead(lowering, node, mode);
  if (nested) return nested;
  if (
    (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) &&
    !lowering.skips(node) &&
    lowering.isName(node.expression)
  ) {
    const name = lowering.irName(node.expression);
    const spelling = node.expression.getText();
    if (isCollection(scope.get(name))) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'size')
        return { sort: 'number', expr: { kind: 'size', loc, name } };
      fail(node, 'A Map or Set supports only size, has, get, set, add, delete and clear');
    }
    const fields = records.get(checker.getSymbolAtLocation(node.expression)!);
    if (fields && ts.isPropertyAccessExpression(node)) {
      const field = fields.find((f) => f.name === node.name.text);
      if (!field) return fail(node, 'Unknown record field. The function that returns the record does not declare it');
      return narrowed(
        lowering,
        node,
        {
          sort: field.sort,
          expr: { kind: 'var', name: name + '.' + field.name, loc, ...(field.payload && { guard: [name + '.ok'] }) },
        },
        mode,
      );
    }
    if (spelling === 'Number' && ts.isPropertyAccessExpression(node)) {
      const constant = numberConstant(lowering, node);
      if (constant) return constant;
    }
    const sort = scope.get(name);
    if (spelling === 'Number' && !sort && ts.isPropertyAccessExpression(node))
      fail(node, `Number.${node.name.text} is unsupported in this mode. Try --float64`);
    if (!sort && ts.isIdentifier(node.expression)) missingBinding(lowering, node.expression);
    refuseOpaque(node, sort);
    const global = !sort && globalRead(lowering, node, mode);
    if (global) return global;
    const owner = !sort && resolveSymbol(node.expression, checker)?.valueDeclaration;
    if (owner && ts.isClassDeclaration(owner))
      fail(node, `${node.getText()} is a static member of a class, whose value is unknown here`);
    if (!isArray(sort)) fail(node, 'Expected a readonly array parameter');
    if (ts.isPropertyAccessExpression(node)) {
      const size = lowering.isSet(node.expression) ? 'size' : 'length';
      if (node.name.text !== size) fail(node, size === 'size' ? setUses : 'Unsupported array property');
      return { sort: 'number', expr: { loc, kind: 'length', name } };
    }
    // Other code can declare an index for a Set, which has no such property.
    if (lowering.isSet(node.expression)) fail(node, setUses);
    if (lowering.nullable && testsMissingIndex(lowering, node, scope))
      return optionalIndex(lowering, node, name, elementSort(sort), scope, mode);
    const index = lowering.expected(node.argumentExpression, scope, mode, 'number');
    return narrowed(lowering, node, { sort: elementSort(sort), expr: { loc, kind: 'index', name, index } }, mode);
  }
  // `m.f(x)` for a namespace import is a call of `f`, whatever the two names are.
  const member = ts.isCallExpression(node) && functions.has(node.expression as ts.PropertyAccessExpression);
  const visited =
    ts.isCallExpression(node) &&
    !member &&
    (elementSearch(lowering, node, scope, mode) ?? recordCall(lowering, node, scope, mode));
  if (visited) return visited;
  if (isParse(node, checker)) fail(node, unnamedParse);
  const ofArray =
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    !!lowering.fieldArray(node.expression.expression);
  if (ts.isCallExpression(node) && !ofArray && ofRecord(lowering, node.expression)) {
    if (ts.isPropertyAccessExpression(node.expression)) {
      const receiver = node.expression.expression;
      refuseUnclaimed(lowering, receiver, scope, mode);
      const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver)).getSymbol();
      if (
        ts.isElementAccessExpression(plainName(receiver)) &&
        type &&
        /^(Readonly)?(Set|Map)$/.test(type.name) &&
        builtIn(type.declarations?.[0])
      )
        fail(node, 'Only size can be read on a collection in an array. Pass the Map or Set as a separate parameter');
    }
    fail(
      node,
      `${node.expression.getText()} is a function of an object parameter, whose behavior is unknown. Call a checked function with the fields that it needs`,
    );
  }
  // [x].flat() contains x itself on the scalar arm, or the elements
  // of x on the array arm. Neither arm reads the other representation.
  if (
    !member &&
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === 'includes' &&
    node.arguments.length === 1 &&
    ts.isIdentifier(node.arguments[0]!)
  ) {
    const flat = node.expression.expression;
    if (
      ts.isCallExpression(flat) &&
      !flat.questionDotToken &&
      !flat.arguments.length &&
      ts.isPropertyAccessExpression(flat.expression) &&
      !flat.expression.questionDotToken &&
      flat.expression.name.text === 'flat' &&
      ts.isArrayLiteralExpression(flat.expression.expression) &&
      flat.expression.expression.elements.length === 1
    ) {
      const item = flat.expression.expression.elements[0]!;
      if (ts.isIdentifier(item)) {
        const own = lowering.nameOf(item);
        const name = arrayIn(own);
        if (
          scope.get(name) === 'string[]' &&
          lowering.optionalArrays.has(name) &&
          scope.get(own) === 'unknown' &&
          scope.get(lowering.irName(node.arguments[0]!)) === 'string'
        ) {
          const site = location(node);
          const arg = lowering.expression(node.arguments[0]!, scope, mode);
          const test = lowering.isThere(name, site);
          const yes = lowering.where(name, () => search(lowering, node, scope, mode, name, 'string[]', 'includes'));
          return {
            sort: 'boolean',
            expr: {
              kind: 'conditional',
              test,
              yes: yes.expr,
              else: {
                kind: 'binary',
                op: '===',
                left: { kind: 'var', name: own, loc: site },
                right: arg.expr,
                loc: site,
              },
              loc: site,
            },
          };
        }
      }
    }
  }
  if (
    !member &&
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !lowering.skips(node.expression) &&
    (lowering.isName(node.expression.expression) || objectPath(lowering, node.expression.expression))
  ) {
    const receiver = node.expression.expression;
    const bound = objectPath(lowering, receiver) ?? lowering.irName(receiver);
    const method = node.expression.name.text;
    const receiverSort = scope.get(bound);
    refuseOpaque(node, receiverSort);
    if (isCollection(receiverSort)) return collectionRead(lowering, node, scope, mode)!;
    if (isArray(receiverSort) && lowering.isSet(receiver)) {
      if (method !== 'has') fail(node, setUses);
      return search(lowering, node, scope, mode, bound, receiverSort, 'includes');
    }
    if (isArray(receiverSort)) {
      if (method === 'map' || method === 'flatMap' || method === 'filter' || method === 'slice')
        fail(node, 'Bind a ' + method + ' result directly to a const or return it');
      if (
        method === 'reduce' ||
        (method === 'reduceRight' && viewOf(checker.getTypeAtLocation(receiver)) === 'Uint8Array')
      )
        return reduce(lowering, node, scope, mode, bound, receiverSort);
      if (
        method === 'at' &&
        lowering.nullable &&
        builtIn(lowering.checker.getResolvedSignature(node)?.declaration) &&
        lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(receiver))
      )
        return narrowed(
          lowering,
          node,
          optionalIndex(lowering, node, bound, elementSort(receiverSort), scope, mode),
          mode,
        );
      if (method === 'includes' || method === 'indexOf' || method === 'lastIndexOf')
        return search(lowering, node, scope, mode, bound, receiverSort, method);
      const { expr } = iterate(lowering, node, scope, mode, bound, receiverSort, method);
      const found = sortParts(elementSort(receiverSort));
      if (method === 'find' || method === 'findLast')
        return narrowed(lowering, node, { sort: nullable(found.base, { ...found, undefined: true }), expr }, mode);
      return { sort: method.endsWith('Index') ? 'number' : 'boolean', expr };
    }
    return (
      mathCall(lowering, node, receiver, method, scope, mode) ??
      methodCall(lowering, node, receiver, bound, method, scope, mode)
    );
  }
  if (ts.isCallExpression(node) && ts.isElementAccessExpression(node.expression)) {
    const rounded = indexedRounding(lowering, node, scope, mode);
    if (rounded) return rounded;
  }
  if (ts.isCallExpression(node) && (member || ts.isIdentifier(node.expression)) && !node.questionDotToken)
    return functionCall(lowering, node, scope, mode, use);
  if (ts.isTaggedTemplateExpression(node)) return taggedCall(lowering, node, scope, mode, use);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !ts.isOptionalChain(node)) {
    const made = strip(node.expression.expression);
    const method = node.expression.name.text;
    if (ts.isArrayLiteralExpression(made) && (method === 'includes' || method === 'indexOf'))
      return searchLiteral(lowering, node, made.elements, method, scope, mode);
  }
  if (ts.isOptionalChain(node))
    fail(node, 'Optional chaining is unsupported. Compare the value with null or undefined first');
  let read = ts.isCallExpression(node) ? node.expression : node;
  while (ts.isPropertyAccessExpression(read) || ts.isElementAccessExpression(read)) {
    const element = read !== node && ts.isElementAccessExpression(read);
    read = read.expression;
    if (element && lowering.isName(read) && scope.get(lowering.irName(read)) === 'unknown[]')
      fail(node, untested('A property or method'));
    const cast = strip(read);
    if (
      ts.isAssertionExpression(cast) &&
      checker.getTypeAtLocation(cast).getStringIndexType() &&
      checker.getTypeAtLocation(cast.expression).flags &
        (ts.TypeFlags.Unknown | ts.TypeFlags.Any | ts.TypeFlags.NonPrimitive)
    )
      fail(
        read,
        'Reading a field of an unknown object cast to a dictionary is unsupported. The assertion does not prove what the field contains',
      );
    if (isParse(strip(read), checker)) fail(read, unnamedParse);
    const chosen =
      ts.isConditionalExpression(strip(read)) && lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(read));
    if (chosen || makesArray(lowering, read)) withoutName(read, mode);
  }
  return fail(node, unsupportedStyle(node, checker) ?? `Unsupported expression: ${ts.SyntaxKind[node.kind]}`);
}

function refuseOpaque(node: ts.Expression, sort: Param['sort'] | undefined) {
  if (sort === 'unknown') fail(node, untested('A property or method'));
  if (sort && !isArray(sort) && !isCollection(sort) && isGeneric(sortParts(sort).base))
    fail(
      node,
      `Cannot read a property of a value of the type parameter ${typeParameterName(sort)}. Declare the parameter with an object type that has the fields it reads`,
    );
}

function branch(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] {
  const inner = new Map(scope);
  return ts.isBlock(node)
    ? node.statements.flatMap((s) => lowering.statement(s, inner))
    : lowering.statement(node, inner);
}

/** Whether an array, `Map` or `Set` parameter can be null. */
const canBeNull = ({ params }: Fn, { name }: ts.ParameterDeclaration) =>
  params.some((p) => p.name === presenceOf(name.getText()) && sortParts(p.sort as Sort).null);

function returned(lowering: Lowering, value: ts.Expression, scope: Scope, loc: Location): Stmt[] {
  const { fn } = lowering;
  if (lowering.browserResult) return browserReturn(lowering, value, scope);
  if (lowering.scalarOrArray) {
    const arms = returnedArms(lowering, value, scope, (arm, inner) => returned(lowering, arm, inner, loc));
    if (arms) return arms;
    const before: Stmt[] = [];
    const array = arrayValue(
      lowering,
      value,
      scope,
      executable,
      lowering.scalarOrArray.sort,
      true,
      chained(lowering, scope, before),
    );
    const scalar = lowering.scalarOrArray.kinds === 'string|Array' ? 'string' : lowering.policy.defaultSort;
    const operand = array ? array.expr : lowering.expected(value, scope, executable, scalar);
    return [...before, { kind: 'return', loc, expr: { kind: 'convert', target: 'unknown', operand, loc } }];
  }
  if (fn.collectionResult) {
    const arms = returnedArms(lowering, value, scope, (arm, inner) => returned(lowering, arm, inner, loc));
    return arms ?? returnedCollection(lowering, value, scope);
  }
  if (fn.missing) {
    const arms = returnedArms(lowering, value, scope, (arm, inner) => returned(lowering, arm, inner, loc));
    return arms ?? returnedMissing(lowering, value, scope);
  }
  if (fn.object) return returnedObject(lowering, value, scope, fn.object);
  if (fn.recordResult) return returnedRecords(lowering, value, scope, fn.recordResult);
  if (fn.rows) return returnedRows(lowering, value, scope, fn.rows);
  if (fn.arrayResult) {
    const arms = returnedArms(lowering, value, scope, (arm, inner) => returned(lowering, arm, inner, loc));
    if (arms) return arms;
    const before: Stmt[] = [];
    const array = arrayValue(
      lowering,
      value,
      scope,
      executable,
      fn.arrayResult,
      true,
      chained(lowering, scope, before),
    );
    if (!array)
      fail(value, 'Expected an array binding, a dense literal, map, filter, slice or an array-returning call');
    noteArrays(lowering, before);
    const { expr } = array;
    const input = fn.sharesInput && expr.kind === 'array' && namesInput(value, lowering.declaration, lowering.checker);
    if (!input && !isNewArray(lowering, expr)) refuseSharedArray(lowering, value);
    return [...before, { loc, kind: 'return', expr: array.expr }];
  }
  if (fn.fields) {
    const fields = recordValues(
      value,
      fn.fields,
      (e, sort) => lowering.expected(e, scope, executable, sort),
      fail,
      !!fn.generator || !!commentReturnType(lowering.declaration),
    );
    return [{ loc, kind: 'return', expr: { kind: 'literal', loc, value: true }, fields }];
  }
  if (
    fn.sort === 'unknown' &&
    ts.isCallExpression(value) &&
    !ts.isOptionalChain(value) &&
    !value.arguments.length &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === 'values' &&
    ts.isIdentifier(value.expression.expression) &&
    lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(value.expression.expression)) &&
    builtIn(lowering.checker.getResolvedSignature(value)?.declaration) &&
    isArray(scope.get(lowering.irName(value.expression.expression)))
  ) {
    // A values iterator can keep the input alive. Its contents are opaque,
    // and no claim about consuming the iterator follows from construction.
    return [
      {
        kind: 'return',
        loc,
        expr: { kind: 'apply', name: '#iteratorObject', args: [], sort: 'unknown', fresh: true, loc },
      },
    ];
  }
  const indexed = arrayLikeResult(lowering, value, scope, loc);
  if (indexed) return [{ kind: 'return', loc, expr: indexed }];
  if (fn.fresh) refuseShared(lowering, value, scope);
  return [{ loc, kind: 'return', expr: lowering.expected(value, scope, executable, fn.sort) }];
}

/**
 * Lower `yield e;` and `return;` in a generator. Undefined for any other statement. The consumer can go on with
 * the next value, stop the generator, which runs each `finally` around it, or throw there.
 */
function yields(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined {
  const loc = location(node);
  if (ts.isReturnStatement(node)) {
    if (node.expression) fail(node, 'A checked generator can only give values with yield. Write return;');
    return [complete(loc)];
  }
  const given = ts.isExpressionStatement(node) ? unwrap(node.expression) : undefined;
  if (!given || !ts.isYieldExpression(given)) return;
  if (given.asteriskToken || !given.expression)
    return fail(node, 'Yield one value, as in yield x;. For the values of another generator, write a for await loop');
  const choose = (name: string, yes: Stmt): Stmt => ({
    kind: 'if',
    test: { kind: 'apply', name: `#${name}${node.pos}`, sort: 'boolean', args: [], fresh: true, loc },
    yes: [yes],
    else: [],
    loc,
  });
  const [item] = returned(lowering, given.expression, scope, loc);
  if (item?.kind !== 'return') fail(given, 'Yield a scalar or a fresh record');
  return [
    { ...item, kind: 'yield' },
    choose('throw', { kind: 'throw', values: [], loc }),
    choose('stop', complete(loc)),
  ];
}

/** `return e` in a function that returns nothing. Only a promise can be `e`, and the function waits for it like `await e;`. */
function returnedNothing(lowering: Lowering, value: ts.Expression, scope: Scope, loc: Location): Stmt[] {
  const { checker, declaration } = lowering;
  const waited = ts.isAwaitExpression(unwrap(value)) || fulfilled(checker.getTypeAtLocation(value), checker);
  if (!isAsync(declaration) || !waited) fail(value, 'Return value does not match the function return type');
  return [awaitedStatement(lowering, value, scope, loc), complete(loc)];
}

/** Lower an `await` or a returned promise whose value nothing reads. */
function awaitedStatement(lowering: Lowering, value: ts.Expression, scope: Scope, loc: Location): Stmt {
  const { expr } = lowering.expression(value, scope, executable, { statement: true });
  return { loc, kind: 'const', name: `#await:${loc.line}:${loc.column}`, expr };
}

/** Whether a return without a value is one of the results that the type of the function admits. */
const omits = ({ fn, nullable: allowed }: Lowering) =>
  fn.missing
    ? sortParts(fn.missing).undefined
    : fn.recordResult
      ? fn.recordResult.optional
      : fn.object
        ? fn.object.nil === 'unknown' || (!!fn.object.nil && sortParts(fn.object.nil).undefined)
        : allowed && !fn.fields && !fn.arrayResult && (fn.sort === 'unknown' || sortParts(fn.sort).undefined);

function returnsNothing({ fn }: Lowering, loc: Location): Stmt {
  if (fn.missing) return noArray(fn, loc);
  if (fn.recordResult) return noElement(fn.recordResult, loc);
  if (fn.object) return noObject(fn.object, loc);
  return { kind: 'return', loc, expr: convert(nothing(undefined, loc), fn.sort, undefined!) };
}

const errors = ['Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError'];

function standardError(node: ts.Expression, checker: ts.TypeChecker) {
  return (
    ts.isIdentifier(node) && errors.includes(node.text) && builtIn(checker.getSymbolAtLocation(node)?.valueDeclaration)
  );
}

// Only a direct super(message) call and simple string parameters. Defaults, decorators
// and additional statements can run application code on the throw path.
function forwardsMessage(cls: ts.ClassDeclaration, call: ts.NewExpression, checker: ts.TypeChecker) {
  const [ctor, ...others] = cls.members;
  if (
    !ctor ||
    others.length ||
    !ts.isConstructorDeclaration(ctor) ||
    !ctor.body ||
    ctor.parameters.length !== call.arguments?.length ||
    call.arguments.some(ts.isSpreadElement)
  )
    return false;
  const [line, ...more] = ctor.body.statements;
  if (
    !line ||
    more.length ||
    !ts.isExpressionStatement(line) ||
    !ts.isCallExpression(line.expression) ||
    line.expression.expression.kind !== ts.SyntaxKind.SuperKeyword ||
    line.expression.arguments.length !== 1
  )
    return false;
  const message = line.expression.arguments[0]!;
  return (
    ts.isIdentifier(message) &&
    ctor.parameters.some((p) => checker.getSymbolAtLocation(message)?.valueDeclaration === p) &&
    ctor.parameters.every(
      (p) =>
        ts.isIdentifier(p.name) &&
        p.name.text !== '__proto__' &&
        !p.initializer &&
        !p.dotDotDotToken &&
        !p.questionToken &&
        p.type?.kind === ts.SyntaxKind.StringKeyword &&
        !ts.getDecorators(p)?.length,
    )
  );
}

// A literal name initializes an own data property without invoking user code.
function errorName(member: ts.ClassElement) {
  return (
    ts.isPropertyDeclaration(member) &&
    ts.isIdentifier(member.name) &&
    member.name.text === 'name' &&
    !!member.initializer &&
    ts.isStringLiteral(member.initializer) &&
    !member.modifiers?.some((m) => m.kind !== ts.SyntaxKind.OverrideKeyword && m.kind !== ts.SyntaxKind.ReadonlyKeyword)
  );
}

// Plain static methods do not change the inherited constructor or run on the throw path.
function inheritedError(node: ts.Identifier, checker: ts.TypeChecker) {
  const call = node.parent;
  if (!ts.isNewExpression(call) || call.expression !== node || !ts.isThrowStatement(call.parent)) return;
  const cls = resolveSymbol(node, checker)?.valueDeclaration;
  if (
    !cls ||
    !ts.isClassDeclaration(cls) ||
    !cls.name ||
    !ts.isSourceFile(cls.parent) ||
    cls.parent.isDeclarationFile ||
    (!forwardsMessage(cls, call, checker) &&
      cls.members.some(
        (m) =>
          !errorName(m) &&
          (!ts.isMethodDeclaration(m) ||
            !ts.isIdentifier(m.name) ||
            !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) ||
            ts.getDecorators(m)?.length),
      )) ||
    ts.getDecorators(cls)?.length ||
    cls.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
  )
    return;
  const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  if (!base || !standardError(base, checker)) return;
  if (foreignWrites(cls.parent).bindings.has(cls.name.text)) return;
  return cls;
}

/** A module factory supplies an opaque error constructor or a warning function. No proof reads its result. */
function notification(node: ts.Identifier, checker: ts.TypeChecker) {
  const call = node.parent;
  if (!(ts.isNewExpression(call) || ts.isCallExpression(call)) || call.expression !== node || call.typeArguments)
    return;
  const d = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    !d.initializer ||
    !ts.isCallExpression(d.initializer)
  )
    return;
  const factory = checker.getResolvedSignature(d.initializer)?.declaration;
  if (!factory || !ts.isFunctionDeclaration(factory) || factory.body || !factory.type) return;
  const type = factory.type;
  if (
    ts.isNewExpression(call) &&
    ts.isThrowStatement(call.parent) &&
    !call.arguments?.length &&
    ts.isConstructorTypeNode(type) &&
    !type.parameters.length &&
    ts.isTypeReferenceNode(type.type) &&
    type.type.typeName.getText() === 'Error' &&
    checker.getSymbolAtLocation(type.type.typeName)?.declarations?.every(builtIn)
  )
    return 'error';
  if (
    ts.isCallExpression(call) &&
    !ts.isOptionalChain(call) &&
    ts.isExpressionStatement(call.parent) &&
    call.arguments.length === 1 &&
    !ts.isSpreadElement(call.arguments[0]!) &&
    ts.isFunctionTypeNode(type) &&
    type.parameters.length === 1 &&
    type.parameters[0]?.type?.kind === ts.SyntaxKind.StringKeyword &&
    type.type.kind === ts.SyntaxKind.VoidKeyword
  )
    return 'warning';
}

function thrown(lowering: Lowering, node: ts.ThrowStatement, scope: Scope): Stmt {
  const { checker, fn } = lowering;
  if (fn.lemma) fail(node, 'A lemma cannot throw. It has to prove its guarantee on every path');
  const error = node.expression;
  const thrownAgain = ts.isIdentifier(error) && checker.getSymbolAtLocation(error)?.valueDeclaration;
  if ((thrownAgain && ts.isCatchClause(thrownAgain.parent)) || errorLocal(lowering, error))
    return { loc: location(node), kind: 'throw', values: [] };
  // A standard error without `new` gives the same object. `inheritedError` accepts only a class with `new`.
  const created = ts.isNewExpression(error) || ts.isCallExpression(error) ? error : undefined;
  if (
    created &&
    ts.isIdentifier(created.expression) &&
    notification(created.expression, checker) === 'error' &&
    lowering.signatures.get(fn.name)?.notification
  )
    return { kind: 'throw', values: [], loc: location(node) };
  const [message, ...others] = created?.arguments ?? [];
  if (created && ts.isIdentifier(created.expression) && inheritedError(created.expression, checker)?.members.length)
    return {
      loc: location(node),
      kind: 'throw',
      values: (created.arguments ?? []).map((arg) => lowering.expected(arg, scope, executable, 'string')),
    };
  if (
    !created ||
    !ts.isIdentifier(created.expression) ||
    !(standardError(created.expression, checker) || inheritedError(created.expression, checker)) ||
    others.length ||
    (message && ts.isSpreadElement(message))
  )
    return fail(error, 'Throw a new standard error with at most a message, as in throw new RangeError(message)');
  return { loc: location(node), kind: 'throw', values: message ? messageParts(lowering, message, scope) : [] };
}

/** The values that the message of an error evaluates. */
function messageParts(lowering: Lowering, message: ts.Expression, scope: Scope): Expr[] {
  const { checker } = lowering;
  // Every primitive converts to text without an error, so the parts of a message need no conversion.
  const parts = (part: ts.Expression): Expr[] => {
    if (ts.isParenthesizedExpression(part)) return parts(part.expression);
    if (ts.isTemplateExpression(part)) return part.templateSpans.flatMap((span) => parts(span.expression));
    if (
      ts.isBinaryExpression(part) &&
      part.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      checker.getTypeAtLocation(part).flags & ts.TypeFlags.StringLike
    )
      return [...parts(part.left), ...parts(part.right)];
    // A message can name a value that TypeScript has ruled out, as in the last branch over a union.
    const { sort, expr } = expression(lowering, part, scope, executable, {});
    if (isGeneric(sortParts(sort).base)) fail(part, opaque('Conversion to string', sort));
    if (sort !== 'unknown') return [expr];
    return [{ kind: 'coerce', to: 'string', operand: expr, loc: expr.loc }];
  };
  return parts(message);
}

/** The local of the function that an expression names, if it holds a new standard error. */
function errorLocal({ checker, declaration }: Lowering, node: ts.Expression) {
  const d = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
  const inside = (part: ts.Node) => ts.findAncestor(part.parent, ts.isFunctionLike) === declaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !inside(d) || !inside(node)) return;
  if (!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.BlockScoped)) return;
  const made = unwrap(d.initializer);
  if (!(ts.isNewExpression(made) || ts.isCallExpression(made)) || !standardError(made.expression, checker)) return;
  const [message, ...others] = made.arguments ?? [];
  return others.length || (message && ts.isSpreadElement(message)) ? undefined : { name: d.name, message };
}

/** `new RangeError(message)` as a value: an object of the class, of which only the message is known. */
function newError(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { fn } = lowering;
  if (!ts.isNewExpression(node) || !standardError(node.expression, lowering.checker)) return;
  if (mode.inContract || mode.inCallback || mode.quantified || mode.inAssertion || fn.spec || fn.lemma) return;
  const given = node.arguments ?? [];
  if (given.length > 1 || given.some(ts.isSpreadElement)) return fail(node, 'Create an error with at most a message');
  const loc = location(node);
  const result: Expr = { kind: 'var', name: 'result', loc };
  const args = given.map((message) => lowering.expected(message, scope, mode, 'string'));
  const message = messageOf(result, loc, lowering.freshCallbackBinding());
  const ensures: Expr[] = [
    predicate('Error', result, 'unknown')!,
    { kind: 'test', test: 'instanceof', of: node.expression.getText(), operand: result, loc },
    ...args.map((): Expr => {
      return { kind: 'binary', op: '===', left: message, right: { kind: 'var', name: 'text', loc }, loc };
    }),
  ];
  return { sort: 'unknown', expr: someValue('Error', 'unknown', loc, { args, ensures }) };
}

/** The write of a field, as in `e.code = 7`, that is a statement of its own. */
function fieldWrite(node: ts.Node) {
  const write = ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) ? node.expression : undefined;
  return write?.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(write.left) &&
    write.left.name.text !== '__proto__'
    ? { object: write.left.expression, value: write.right }
    : undefined;
}

/**
 * `const e = new Error(message);` and `e.code = 7;`, if the function only throws the error. Nothing reads the object,
 * and a `catch` knows nothing about it, so only the values that it gets are evaluated.
 */
function errorStatement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined {
  const { checker, declaration } = lowering;
  const loc = location(node);
  const evaluated = (values: Expr[]): Stmt[] =>
    values.map((expr, i) => ({ loc, kind: 'const', name: `#error:${node.pos}:${i}`, expr, calls: true }));
  const write = fieldWrite(node);
  if (write)
    return errorLocal(lowering, write.object)
      ? evaluated([expression(lowering, write.value, scope, executable, {}).expr])
      : undefined;
  const [d, ...others] = ts.isVariableStatement(node) ? node.declarationList.declarations : [];
  const error = d && !others.length && ts.isIdentifier(d.name) && errorLocal(lowering, d.name);
  if (!error) return;
  const used = mention(
    declaration,
    error.name,
    checker,
    (id) =>
      id !== error.name &&
      !(
        errorLocal(lowering, id) &&
        (ts.isThrowStatement(id.parent) || fieldWrite(id.parent.parent?.parent)?.object === id)
      ),
  );
  if (used)
    fail(
      used,
      `The only uses of an error in a local are throw ${used.text} and a write of a field, as in ${used.text}.code = 1`,
    );
  const { message } = error;
  return evaluated(message ? messageParts(lowering, message, scope) : [{ kind: 'literal', value: true, loc }]);
}

/** A private controller starts with a live signal. Only direct reads keep it private. */
function privateController(lowering: Lowering, list: ts.VariableDeclarationList): boolean {
  const { checker, declaration, libs } = lowering;
  const [d, ...others] = list.declarations;
  const init = d?.initializer;
  if (
    !d ||
    !ts.isIdentifier(d.name) ||
    others.length ||
    !(list.flags & ts.NodeFlags.Const) ||
    !init ||
    !ts.isNewExpression(init) ||
    init.arguments?.length ||
    !platformGlobal(init.expression, checker) ||
    init.expression.text !== 'AbortController' ||
    !libs.has('AbortSignal') ||
    packOf(libs.get('AbortSignal')!.file) !== 'dom'
  )
    return false;
  const used = mention(declaration, d.name, checker, (id) => {
    if (id === d.name) return false;
    const signal = id.parent;
    const read = signal.parent;
    if (
      !ts.isPropertyAccessExpression(signal) ||
      signal.expression !== id ||
      signal.name.text !== 'signal' ||
      !ts.isPropertyAccessExpression(read) ||
      read.expression !== signal ||
      read.name.text !== 'aborted'
    )
      return true;
    lowering.updates.set(read, { sort: 'boolean', expr: { kind: 'literal', value: false, loc: location(read) } });
    return false;
  });
  if (used) fail(used, 'A new AbortController supports only direct reads of its signal.aborted');
  return true;
}

/** Whether a function uses the time value of a Date. */
const readsDate = (fn: Fn) => evaluates(fn, (e) => e.kind === 'date');

/** A parameter can bind an empty built-in Map without evaluating entries. */
function emptyMap(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const init = param.initializer;
  return (
    !!init &&
    ts.isNewExpression(init) &&
    !init.arguments?.length &&
    ts.isIdentifier(init.expression) &&
    init.expression.text === 'Map' &&
    builtIn(checker.getSymbolAtLocation(init.expression)?.valueDeclaration)
  );
}

/** The bound value has the full numeric sort of the constraint. A cast adds no refinement. */
function literalCast(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const init = param.initializer;
  return (
    !param.type &&
    !!init &&
    ts.isAsExpression(init) &&
    ts.isNumericLiteral(init.expression) &&
    checker.getTypeFromTypeNode(init.type).getConstraint()?.flags === ts.TypeFlags.Number
  );
}

const anyDefault = (p: ts.ParameterDeclaration) =>
  p.type?.kind === ts.SyntaxKind.AnyKeyword && !!p.initializer && ts.isNumericLiteral(p.initializer);

/** Refuse a clause that asks whether a parameter is undefined, although its default has replaced undefined. */
function refuseReplaced(lowering: Lowering, node: ts.Node, scope: Scope): void {
  const { checker, declaration } = lowering;
  if (ts.isBinaryExpression(node) && /^[!=]==$/.test(node.operatorToken.getText())) {
    const [left, right] = [unwrap(node.left), unwrap(node.right)];
    const asked = (side: ts.Expression, other: ts.Expression) =>
      isUndefined(lowering, other, scope)
        ? side
        : ts.isTypeOfExpression(side) && ts.isStringLiteralLike(other) && other.text === 'undefined'
          ? unwrap(side.expression)
          : undefined;
    let name = asked(left, right) ?? asked(right, left);
    if (name && ts.isCallExpression(name) && name.expression.getText() === 'old') name = unwrap(name.arguments[0]!);
    const d = name && ts.isIdentifier(name) && valueSymbol(name, checker)?.valueDeclaration;
    if (
      d &&
      (ts.isParameter(d) || ts.isBindingElement(d)) &&
      d.initializer &&
      !(ts.isParameter(d) && anyDefault(d)) &&
      ts.findAncestor(d.parent, ts.isFunctionLike) === declaration
    )
      fail(
        node,
        `${name!.getText()} is never undefined here, because its default ${d.initializer.getText()} replaces undefined before the contract reads it`,
      );
  }
  ts.forEachChild(node, (child) => refuseReplaced(lowering, child, scope));
}

/** The first use of a binding that passes the test. */
function mention(
  node: ts.Node,
  name: ts.Node,
  checker: ts.TypeChecker,
  test: (id: ts.Identifier) => boolean = () => true,
): ts.Identifier | undefined {
  if (ts.isIdentifier(node) && valueSymbol(node, checker) === checker.getSymbolAtLocation(name) && test(node))
    return node;
  return ts.forEachChild(node, (child) => mention(child, name, checker, test));
}

// Both arms throw. A fresh standard error with a literal message adds no observable evaluation.
function conditionalRethrow(block: ts.Block, caught: ts.Identifier, checker: ts.TypeChecker): Stmt[] | undefined {
  const [statement, ...rest] = block.statements;
  if (rest.length || !statement || !ts.isThrowStatement(statement) || !ts.isConditionalExpression(statement.expression))
    return;
  const { condition, whenTrue, whenFalse } = statement.expression;
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
    !standardError(condition.right, checker)
  )
    return;
  const same = (value: ts.Expression) =>
    ts.isIdentifier(value) && checker.getSymbolAtLocation(value) === checker.getSymbolAtLocation(caught);
  if (!same(condition.left)) return;
  const made = same(whenFalse) ? whenTrue : same(whenTrue) ? whenFalse : undefined;
  if (!made || !ts.isNewExpression(made) || !standardError(made.expression, checker)) return;
  const args = made.arguments ?? [];
  if (args.length > 1 || (args[0] && !ts.isStringLiteralLike(args[0]))) return;
  return [{ kind: 'throw', values: [], loc: location(statement) }];
}

function attempt(lowering: Lowering, node: ts.TryStatement, scope: Scope): Stmt {
  const { checker, fn, methods } = lowering;
  if (fn.lemma) fail(node, 'try is unsupported in a lemma');
  const { tryBlock, catchClause, finallyBlock } = node;
  const caught = catchClause?.variableDeclaration?.name;
  const rethrow =
    caught && ts.isIdentifier(caught) ? conditionalRethrow(catchClause.block, caught, checker) : undefined;
  if (caught && !rethrow) {
    if (!ts.isIdentifier(caught)) fail(caught, 'The caught value is unknown, so it has no fields to read');
    const used = mention(catchClause.block, caught, checker, (id) => !ts.isThrowStatement(id.parent));
    if (used) fail(used, `The caught value is unknown. The only use of it is throw ${caught.text}`);
  }
  const last = finallyBlock && branch(lowering, finallyBlock, scope);
  // The result is the Date itself, so it would change with it.
  if (last && fn.sort === 'unknown')
    for (const s of statements(last))
      if (s.kind === 'assign' && lowering.dates.has(s.name))
        fail(finallyBlock, 'A finally block cannot change a Date in a function that can return it');
  // The return value is the collection itself. The snapshot must still describe it on exit.
  if (last && fn.collectionResult)
    for (const s of statements(last))
      if (s.kind === 'assign' && s.expr.kind === 'update')
        fail(finallyBlock, 'A finally block cannot change a Map or Set in a function that returns one');
  // The result is the array itself, so it would change with it.
  if (last && (fn.arrayResult ?? fn.recordResult?.array ?? holdsArray(fn)))
    for (const s of statements(last))
      if (
        methods ||
        (s.kind === 'assign' && (lowering.mutable.has(s.name) || ['push', 'store', 'truncate'].includes(s.expr.kind)))
      )
        fail(finallyBlock, 'A finally block cannot write to an array in a function that returns one');
  return {
    loc: location(node),
    kind: 'try',
    body: branch(lowering, tryBlock, scope),
    ...(catchClause && {
      catch: [
        ...afterBlocks(lowering, catchClause, [tryBlock]),
        ...(rethrow ?? branch(lowering, catchClause.block, scope)),
      ],
    }),
    ...(last && {
      finally: [...afterBlocks(lowering, finallyBlock, [tryBlock, ...(catchClause ? [catchClause] : [])]), ...last],
    }),
  };
}

const statement = (lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] => [
  ...matchReads(lowering, node, scope),
  ...replacementLoops(lowering, node, scope),
  ...withUpdates(lowering, node, scope, () =>
    withAssignments(lowering, node, scope, () => plainStatement(lowering, node, scope)),
  ),
  ...afterStatement(lowering, node),
];

/** A standalone call to a local helper whose only action is throwing its string argument as an error. */
function throwingStatement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt | undefined {
  if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) return;
  const call = node.expression;
  if (!ts.isIdentifier(call.expression) || call.questionDotToken || call.arguments.length !== 1) return;
  const { checker } = lowering;
  const helper = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  if (
    !helper ||
    !ts.isFunctionDeclaration(helper) ||
    helper.parent !== node.getSourceFile() ||
    helper.asteriskToken ||
    helper.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    helper.type?.kind !== ts.SyntaxKind.NeverKeyword ||
    helper.parameters.length !== 1 ||
    helper.body?.statements.length !== 1 ||
    contracted(helper, checker) ||
    foreignWrites(node.getSourceFile()).bindings.has(call.expression.text)
  )
    return;
  const param = helper.parameters[0]!;
  const stmt = helper.body.statements[0]!;
  if (
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    param.type?.kind !== ts.SyntaxKind.StringKeyword ||
    !ts.isThrowStatement(stmt) ||
    !ts.isNewExpression(stmt.expression)
  )
    return;
  const error = stmt.expression;
  if (
    !standardError(error.expression, checker) ||
    error.arguments?.length !== 1 ||
    !ts.isIdentifier(error.arguments[0]!) ||
    checker.getSymbolAtLocation(error.arguments[0]!)?.valueDeclaration !== param
  )
    return;
  if (lowering.fn.lemma) fail(node, 'A lemma cannot throw. It has to prove its guarantee on every path');
  const value = lowering.expression(call.arguments[0]!, scope, executable);
  if (value.sort !== 'string') return;
  return { kind: 'throw', values: [value.expr], loc: location(node) };
}

/** A setter can run arbitrary code. Only a standalone function whose result
 * and clauses observe primitive arguments alone may discard its effects. */
function isolatedSetter(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    fn.asteriskToken ||
    fn.parameters.length !== 2 ||
    fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.questionToken || p.dotDotDotToken)
  )
    return;
  const [write, returned, more] = fn.body.statements.filter((s) => !isClause(s));
  if (
    !write ||
    !returned ||
    more ||
    !ts.isExpressionStatement(write) ||
    !ts.isReturnStatement(returned) ||
    !returned.expression ||
    !ts.isBinaryExpression(write.expression)
  )
    return;
  const { left, right, operatorToken } = write.expression;
  if (
    operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(left) ||
    !ts.isIdentifier(left.expression) ||
    !ts.isIdentifier(right)
  )
    return;
  const receiver = checker.getSymbolAtLocation(left.expression)?.valueDeclaration;
  const value = checker.getSymbolAtLocation(right)?.valueDeclaration;
  if (
    !receiver ||
    !value ||
    receiver === value ||
    !ts.isParameter(receiver) ||
    !ts.isParameter(value) ||
    receiver.parent !== fn ||
    value.parent !== fn ||
    value.type?.kind !== ts.SyntaxKind.NumberKeyword
  )
    return;
  if (
    !checker
      .getSymbolAtLocation(left.name)
      ?.declarations?.some((d) => ts.isSetAccessorDeclaration(d) && ts.isInterfaceDeclaration(d.parent))
  )
    return;
  // Neither the result nor a clause may call anything or read shared state.
  const scalar = (expr: ts.Expression, result?: ts.ParameterDeclaration): boolean => {
    if (ts.isIdentifier(expr)) {
      const parameter = checker.getSymbolAtLocation(expr)?.valueDeclaration;
      return parameter === value || (!!result && parameter === result);
    }
    if (ts.isParenthesizedExpression(expr)) return scalar(expr.expression, result);
    if (ts.isBinaryExpression(expr))
      return (
        expr.operatorToken.kind < ts.SyntaxKind.FirstAssignment &&
        scalar(expr.left, result) &&
        scalar(expr.right, result)
      );
    return (
      ts.isNumericLiteral(expr) || expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword
    );
  };
  if (!scalar(returned.expression)) return;
  for (const clause of fn.body.statements.filter(isClause)) {
    if (!ts.isExpressionStatement(clause) || !ts.isCallExpression(clause.expression)) return;
    const [arg] = clause.expression.arguments;
    if (!arg) return;
    if (ts.isArrowFunction(arg)) {
      if (ts.isBlock(arg.body) || !scalar(arg.body, arg.parameters[0])) return;
    } else if (!scalar(arg)) return;
  }
  return { receiver, write };
}

function plainStatement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] {
  const { checker, returnsVoid, methods, unreachable } = lowering;
  const loc = location(node);
  const end = unreachable.get(node.parent);
  if (end && end.pos < node.pos) return [];
  const thrownCall = throwingStatement(lowering, node, scope);
  if (thrownCall) return [thrownCall];
  if (ts.isEmptyStatement(node) || node === lowering.setterWrite) return [];
  if (claimsNever(node, checker)) {
    if (ts.isBlock(node.parent) || ts.isCaseOrDefaultClause(node.parent)) unreachable.set(node.parent, node);
    return [{ kind: 'assert', expr: { kind: 'literal', value: false, loc }, refinement: 'never', loc }];
  }
  const own = methods?.statement(lowering, node, scope) ?? opaqueAsyncStatement(lowering, node, scope, executable);
  if (own) return own;
  if (ts.isWhileStatement(node)) return whileLoop(lowering, node, scope);
  if (ts.isDoStatement(node)) return doLoop(lowering, node, scope);
  if (ts.isForStatement(node)) return forLoop(lowering, node, scope);
  if (ts.isForOfStatement(node)) return forOf(lowering, node, scope);
  if (ts.isLabeledStatement(node))
    fail(node, 'Labels are unsupported. Move the inner loop to a function of its own, and return from it');
  if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
    const jump = ts.isBreakStatement(node) ? 'break' : 'continue';
    if (!lowering.loops && !(jump === 'break' && lowering.switches)) fail(node, `Unsupported ${jump} outside a loop`);
    return [{ loc, kind: jump }];
  }
  if (ts.isForInStatement(node))
    fail(
      node,
      'for...in is unsupported, because it also visits inherited fields. Name the fields, or use for...of over Object.keys or a readonly array',
    );
  const given = lowering.fn.generator && yields(lowering, node, scope);
  if (given) return given;
  if (ts.isReturnStatement(node)) {
    const step = stepReturn(lowering, node, scope);
    if (step) return step;
    if (returnsVoid && !node.expression) return [complete(loc)];
    if (!node.expression && omits(lowering)) return [returnsNothing(lowering, loc)];
    if (returnsVoid && node.expression) return returnedNothing(lowering, node.expression, scope, loc);
    if (!node.expression) fail(node, 'Return value does not match the function return type');
    const value = node.expression;
    if (lowering.jsxFactory) {
      const result = returnedJsx(lowering, value, scope, lowering.jsxFactory);
      if (result) return result;
    }
    return unnamed(lowering, value, scope, () => returned(lowering, value, scope, loc));
  }
  if (ts.isThrowStatement(node)) return [thrown(lowering, node, scope)];
  if (lowering.browserResult === 'HTMLElement') {
    const created = elementStatement(lowering, node, scope);
    if (created) return created;
  }
  const error = errorStatement(lowering, node, scope);
  if (error) return error;
  if (ts.isFunctionDeclaration(node) && innerDeclaration(lowering, node, scope)) return [];
  if (ts.isTryStatement(node)) return [attempt(lowering, node, scope)];
  if (ts.isSwitchStatement(node) && !methods) return switchStatement(lowering, node, scope);
  // A plain block runs once. Its own scope keeps shadowing locals apart.
  if (ts.isBlock(node))
    return [
      { loc, kind: 'if', test: { loc, kind: 'literal', value: true }, yes: branch(lowering, node, scope), else: [] },
    ];
  if (ts.isIfStatement(node)) {
    return unnamed(lowering, node.expression, scope, () => [
      {
        loc,
        kind: 'if',
        test: lowering.condition(node.expression, scope, executable),
        yes: branch(lowering, node.thenStatement, scope),
        else: node.elseStatement ? branch(lowering, node.elseStatement, scope) : [],
      },
    ]);
  }
  if (ts.isVariableStatement(node)) {
    const ghost = proofOnly(node);
    if (ghost && (!ts.isBlock(node.parent) || node.declarationList.declarations.length !== 1))
      fail(node, 'Expected a single ghost const inside a block');
    if (!ghost && privateController(lowering, node.declarationList)) return [];
    return variables(lowering, node.declarationList, scope, ghost);
  }
  const update = ts.isExpressionStatement(node) ? node.expression : undefined;
  const frozen = update && freezeParameter(lowering, update, scope);
  if (frozen) return frozen;
  // `matchReads` has lowered `it.next();`, and `replacementLoops` a call whose text nothing reads.
  if (update && (lowering.matches.has(unwrap(update)) || (ts.isCallExpression(update) && lowering.updates.has(update))))
    return [];
  // The value of `await e;` is dropped, like that of a call.
  const all = update && promiseAll(lowering, update);
  if (all) return startedTogether(lowering, all, scope);
  // The code after it knows nothing of the input, only that it was accepted.
  const checkedInput = update && parsed(lowering, unwrap(update), '#parsed' + update.pos, scope);
  if (checkedInput) return checkedInput.made;
  if (update && ts.isAwaitExpression(update)) return [awaitedStatement(lowering, update, scope, loc)];
  let assigned: Stmt[] | undefined;
  const pattern = update && unwrap(update);
  const store =
    pattern && ts.isBinaryExpression(pattern) && ts.isObjectLiteralExpression(pattern.left) ? pattern : update;
  const lower = () => (assigned = store && assign(lowering, store, node, scope)) ?? [];
  const changes = update && ts.isBinaryExpression(update) ? unnamed(lowering, update.right, scope, lower) : lower();
  if (assigned) return changes;
  if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
    const call = node.expression;
    const iteration = forEachLoop(lowering, node, call, scope);
    if (iteration) return iteration;
    // A `@lemma` comment is a call of the marker with the call of the lemma.
    const comment = !call.questionDotToken && generated(call) && marker(checker, call) === 'lemma';
    const use = comment ? call.arguments.at(0) : call;
    const proved =
      use && ts.isCallExpression(use) && !use.questionDotToken && lowering.signatureOf(use.expression)?.fn.lemma;
    if (comment && (!proved || call.arguments.length !== 1))
      fail(
        call,
        lowering.policy.method
          ? 'A method cannot call a function that uses a lemma'
          : 'Expected the call of one lemma after @lemma, as in @lemma name(a, b)',
      );
    if (proved && ts.isCallExpression(use)) {
      // Such a call would run, and the proof takes it for erased.
      if (!comment && !lowering.fn.lemma && !isNative(node.getSourceFile()))
        fail(call, 'Use a lemma in a comment before a statement, as in /** @lemma name(a, b) */, so that no call runs');
      const { expr } = lowering.expression(use, scope, contract, { lemma: true });
      return [{ kind: 'lemma', expr, loc }];
    }
    const access = call.expression;
    if (
      ts.isIdentifier(access) &&
      notification(access, checker) === 'warning' &&
      lowering.signatures.get(lowering.fn.name)?.notification
    ) {
      const arg = lowering.expected(call.arguments[0]!, scope, executable, 'string');
      // Evaluate the argument first, then allow either outcome of the call.
      return [
        { kind: 'const', name: lowering.freshCallbackBinding(), expr: arg, loc },
        {
          kind: 'if',
          test: { kind: 'apply', name: '#warning', sort: 'boolean', args: [], fresh: true, loc },
          yes: [{ kind: 'throw', values: [], loc }],
          else: [],
          loc,
        },
      ];
    }
    if (
      ts.isPropertyAccessExpression(access) &&
      ts.isIdentifier(access.expression) &&
      access.expression.text === 'console'
    ) {
      const method = access.name.text;
      // The separate method checker reads the original file without the projection's globals.
      const implicit =
        lowering.policy.method && !checker.getSymbolAtLocation(access.expression) && isGlobal(access.expression);
      if (
        (!implicit && !platformGlobal(access.expression, checker)) ||
        ts.isOptionalChain(call) ||
        !['log', 'info', 'warn', 'error', 'debug'].includes(method) ||
        lowering.fn.lemma ||
        lowering.fn.spec
      )
        fail(call, 'Use a direct call of the global console.log, info, warn, error or debug in executable code');
      // Formatting an object can invoke user code. Evaluate every scalar argument,
      // even though no contract can observe the text that the host writes.
      const values = call.arguments.map((arg) => {
        const value = lowering.expression(arg, scope, executable);
        if (!['string', 'number', 'float64', 'float32', 'boolean', 'bigint', 'null', 'undefined'].includes(value.sort))
          fail(arg, 'Pass a primitive value to console.' + method + '. Printing an object can run user code');
        return value;
      });
      const name = 'console.' + method;
      return [
        {
          kind: 'external',
          receiver: 'console',
          loc,
          args: values.map((v) => v.expr),
          spec: {
            name,
            params: values.map(({ sort }, i) => ({ name: 'arg' + i, sort })),
            fields: new Set(),
            float64: lowering.float64,
            sort: 'void',
            requires: [],
            ensures: [],
            throws: true,
            declaration: { ...loc, name, declaration: name + ' writes output without changing program values' },
          },
        },
      ];
    }
    if (emptyTick(lowering, call)) return [];
    const defined = defineProperty(lowering, call, scope);
    if (defined) return defined;
    if (
      ts.isPropertyAccessExpression(access) &&
      ts.isIdentifier(access.expression) &&
      access.expression.text === 'JSON' &&
      access.name.text === 'parse' &&
      platformGlobal(access.expression, checker) &&
      checker.getSymbolAtLocation(access.name)?.declarations?.every(builtIn) &&
      !ts.isOptionalChain(call) &&
      !call.typeArguments &&
      call.arguments.length === 1 &&
      !ts.isSpreadElement(call.arguments[0]!)
    ) {
      const arg = lowering.expected(call.arguments[0]!, scope, executable, 'string');
      const name = 'JSON.parse';
      return [
        {
          kind: 'external',
          receiver: 'JSON',
          loc,
          args: [arg],
          spec: {
            name,
            params: [{ name: 'text', sort: 'string' }],
            fields: new Set(),
            float64: lowering.float64,
            sort: 'void',
            requires: [],
            ensures: [],
            throws: true,
            declaration: {
              ...loc,
              name,
              declaration: 'Parsing text without a reviver can throw and does not change program values.',
            },
          },
        },
      ];
    }
    const cancelled = cancelTimer(lowering, call, scope);
    if (cancelled) return cancelled;
    if (
      ts.isPropertyAccessExpression(call.expression) &&
      ts.isIdentifier(call.expression.expression) &&
      writeOnlyMap(call.expression.expression, checker)
    ) {
      if (call.expression.name.text === 'add') {
        // WeakSet.add can throw on a primitive. A required Map parameter
        // always has object identity and evaluating its name has no effects.
        const key = call.arguments[0]!;
        const arg = checker.getSymbolAtLocation(key)?.valueDeclaration;
        if (
          !arg ||
          !ts.isParameter(arg) ||
          arg.parent !== lowering.declaration ||
          lowering.missing(key) ||
          !lowering.mapOf(key)
        )
          fail(key, 'A private WeakSet can remember only a required Map parameter');
        return [];
      }
      // The arguments still run, including any bounds checks or preconditions.
      return call.arguments.map((arg, i) => ({
        loc: location(arg),
        kind: 'const',
        name: `#cache:${node.pos}:${i}`,
        expr: lowering.expression(arg, scope, executable).expr,
        calls: true,
      }));
    }
    const updated = collectionUpdate(lowering, call, scope);
    if (updated) return updated;
    const dated = dateUpdate(lowering, call, scope);
    if (dated) return dated;
    if (ts.isPropertyAccessExpression(call.expression)) {
      if (lowering.isSet(call.expression.expression)) fail(call, setUses);
      if (lowering.mapOf(call.expression.expression)) fail(call, mapUses);
    }
    const pushed = recordPush(lowering, call, scope) ?? push(lowering, call, scope);
    if (pushed) return pushed;
    const method = external(lowering, call, scope, executable);
    if (method) return [method];
    // This names the problem with a call of `date.setHours(0)`.
    if (lowering.nullable) dateValue(lowering, call, scope, executable);
    if (!call.questionDotToken && marker(checker, call) === 'assert' && call.arguments.length === 1) {
      const arg = call.arguments[0]!;
      // An `@assert` comment has the form `(condition) ? true : false`.
      const condition =
        ts.isConditionalExpression(arg) &&
        ts.isParenthesizedExpression(arg.condition) &&
        arg.whenTrue.kind === ts.SyntaxKind.TrueKeyword &&
        arg.whenFalse.kind === ts.SyntaxKind.FalseKeyword &&
        call.expression.getText().startsWith('__verifyscript_js_') &&
        arg.condition.expression;
      const expr = lowering.expected(condition || arg, scope, assertion, 'boolean');
      return [{ loc: condition ? location(condition) : loc, kind: 'assert', expr }];
    }
    const known =
      !!lowering.signatureOf(call.expression) || !!calledParameter(lowering, call) || callsInner(lowering, call);
    if (!call.questionDotToken && known) {
      const name = `#call:${loc.line}:${loc.column}`;
      const { expr } = lowering.expression(call, scope, executable, { statement: true, bind: name, array: true });
      return [{ loc, kind: 'const', name, expr }];
    }
  }
  if (update && ts.isDeleteExpression(update) && ofRecord(lowering, update.expression))
    changedRecord(update.expression, checker);
  // This names the problem with a call of `state.set(1)`.
  if (update && ts.isCallExpression(update) && ofRecord(lowering, update.expression))
    lowering.expression(update, scope, executable);
  const called = update && ts.isCallExpression(update) && marker(checker, update);
  const late = called && ['requires', 'ensures', 'decreases'].includes(called);
  return fail(
    node,
    unsupportedStyle(node, checker) ??
      `Unsupported statement: ${ts.SyntaxKind[node.kind]}` +
        (late ? '. Put requires, ensures and decreases first.' : called === 'invariant' ? '. ' + invariantFirst : ''),
  );
}

/** The parameters whose type is a plain `number` that can hold any number. */
const plainNumbers = ({ fn, declaration }: Signature, checker: ts.TypeChecker) =>
  new Set(
    declaration.parameters.flatMap((parameter) => {
      if (!ts.isIdentifier(parameter.name)) return [];
      const name = parameter.name.text;
      const input = fn.params.find((p) => p.name === name);
      const annotation = parameterType(parameter, checker);
      return input?.sort === 'float64' && !numericAnnotationName(annotation, checker) ? name : [];
    }),
  );
const bodyExpressions = (body: Stmt[]) => [...statements(body)].flatMap((s) => expressions(s));

/** The locals, parameters and arrays that code needs as an integer, for an index, a 32-bit operator or another conversion. */
function neededIntegers(body: Stmt[]): Map<string, Location> {
  const uses = new Map<string, Location>();
  const value = (e: Expr, loc: Location): void => {
    if ((e.kind === 'var' || e.kind === 'index') && !uses.has(e.name)) uses.set(e.name, loc);
    else if (e.kind === 'conditional') [e.yes, e.else].forEach((arm) => value(arm, loc));
    else if (e.kind === 'binding') value(e.body, loc);
    else if (e.kind === 'math' && /^(?:floor|ceil|trunc|round)$/.test(e.method)) return;
    else if (/^(?:binary|unary|convert|math)$/.test(e.kind)) children(e).forEach((child) => value(child, loc));
  };
  const visit = (e: Expr): void => {
    if (e.kind === 'convert' && e.target === 'number') value(e.operand, e.loc);
    if ((e.kind === 'binary' && wordOperators.includes(e.op)) || (e.kind === 'unary' && e.op === '~')) value(e, e.loc);
    if (e.kind === 'math' && e.method === 'imul') value(e, e.loc);
    children(e).forEach(visit);
  };
  for (const s of statements(body)) {
    if (s.kind === 'while') value(s.decreases, s.decreases.loc);
    expressions(s).forEach(visit);
  }
  return uses;
}

/** The names in a dividend. A local there that starts at an integer stays one, which gives an exact remainder. */
function dividends(body: Stmt[]): Map<string, Location> {
  const uses = new Map<string, Location>();
  const names = (e: Expr, loc: Location): void => {
    if (e.kind === 'var') uses.set(e.name, loc);
    children(e).forEach((child) => names(child, loc));
  };
  const visit = (e: Expr): void => {
    // A remainder of floats widens an integer divisor. For x % 1, any number is exact.
    const divisor = e.kind === 'binary' && e.op === '%' && e.right.kind === 'convert' ? e.right.operand : undefined;
    if (e.kind === 'binary' && divisor?.kind === 'literal' && divisor.value !== 1) names(e.left, e.loc);
    children(e).forEach(visit);
  };
  for (const s of statements(body)) expressions(s).forEach(visit);
  return uses;
}

/**
 * Lower a function. A number is a float64, also in a local that starts at an integer. The checker keeps such a local as
 * an integer only if each value that it gets has an integer type, or if code needs an integer of it. This only lowers
 * the function again, once for each group of locals that turn out to be of the other kind.
 *
 * Returns the same function where only the locals that code needs as an integer are one, for a proof that finds that
 * an integer can leave the safe range. It is undefined if that changes nothing.
 */
function inferNumbers(signature: Signature, environment: Environment): () => Wider | undefined {
  const start = copyBody(signature.fn);
  const numbers = noNumbers();
  lowerNumbers(signature, environment, numbers);
  return () => {
    // Where a number is an integer by default, the range is part of its type.
    if (signature.policy.defaultSort !== 'float64') return undefined;
    const fn = copyBody(start);
    try {
      lowerNumbers({ ...signature, fn }, environment, withoutIntegers(numbers));
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      return undefined;
    }
    // The functions inside it are lowered with it, one for each call.
    const [own, other] = [signature.fn.locals ?? [], fn.locals ?? []];
    if (own.length !== other.length || own.some(({ name }, i) => name !== other[i]!.name)) return undefined;
    if (sameBodies([fn, ...other], [signature.fn, ...own])) return undefined;
    return [[signature.fn, fn], ...own.map((local, i): [Fn, Fn] => [local, other[i]!])];
  };
}

export const noNumbers = (): Numbers => ({
  floats: new Set(),
  whole: new Map(),
  names: new Map(),
  widened: new Set(),
  folds: false,
});

/** The same locals, where only those that code needs as an integer are one. */
export function withoutIntegers({ floats, whole, names }: Numbers): Numbers {
  const integers = [...names.keys()].filter((d) => !whole.has(d));
  return { ...noNumbers(), floats: new Set([...floats, ...integers]), whole: new Map(whole), folds: true };
}

export function sameBodies(some: Fn[], others: Fn[]): boolean {
  // The playground has no `isDeepStrictEqual`.
  const text = (functions: Fn[]) =>
    JSON.stringify(
      functions.map(({ body }) => body),
      (_, v) => (typeof v === 'bigint' ? `${v}n` : v),
    );
  return text(some) === text(others);
}

const copyBody = ({ params, requires, ensures, body, ...rest }: Fn): Fn => ({
  ...rest,
  params: params.map((p) => ({ ...p })),
  requires: [...requires],
  ensures: [...ensures],
  body: [...body],
});

function lowerNumbers(signature: Signature, environment: Environment, numbers: Numbers) {
  const { fn, preconditions } = signature;
  const start = copyBody(fn);
  while (lowerOnce(signature, environment, numbers)) {
    for (const key of Object.keys(fn)) delete fn[key as keyof Fn];
    Object.assign(fn, copyBody(start));
    signature.preconditions = preconditions;
  }
}

/** Lower a body. Returns true if locals turned out to be of the other kind, so that it has to be lowered again. */
export function lowerOnce(signature: Signature, environment: Environment, numbers: Numbers): boolean {
  const { floats, whole, names, widened } = numbers;
  const keep = (d: Counted, loc: Location, loop?: boolean) => {
    whole.set(d, { loc, ...(loop && { loop }) });
    floats.delete(d);
  };
  const typeOf = (d: Counted) => (ts.isVariableDeclaration(d) ? (d.type ?? commentType(d)) : undefined);
  names.clear();
  widened.clear();
  try {
    lowerBody(signature, environment, numbers);
    const more = [...widened].filter((d) => !whole.has(d));
    const { fn } = signature;
    const body = [fn, ...(fn.locals ?? [])].flatMap((part) => part.body);
    const uses = more.length ? undefined : new Map([...dividends(body), ...neededIntegers(body)]);
    const typed = more.length ? undefined : dividends(body);
    const found = [...names.keys()].filter(
      (d) => !whole.has(d) && (floats.has(d) ? uses : typeOf(d) ? typed : undefined)?.has(names.get(d)!),
    );
    if (!more.length && !found.length) {
      const { requires, ensures, body } = signature.fn;
      const exprs = [...requires, ...ensures.map(({ expr }) => expr), ...bodyExpressions(body)];
      suggestIntegers(exprs, plainNumbers(signature, environment.checker));
      return false;
    }
    for (const d of more) floats.add(d);
    for (const d of found) keep(d, uses!.get(names.get(d)!)!);
  } catch (e) {
    if (!(e instanceof Unsupported)) throw e;
    const more = [...widened].filter((d) => !whole.has(d) && !floats.has(d));
    if (more.length) {
      for (const d of more) floats.add(d);
      return true;
    }
    // Only an integer has a remainder, and only one can count the passes of a loop.
    const tested = ts.isWhileStatement(e.node) || ts.isDoStatement(e.node);
    const loop = tested || ts.isForStatement(e.node);
    const at = tested ? e.node.expression : ts.isForStatement(e.node) ? e.node.condition : e.node;
    const found = [...names.keys()].filter(
      (d) =>
        !whole.has(d) &&
        (floats.has(d) || typeOf(d)) &&
        at &&
        mention(at, ts.findAncestor(d, ts.isVariableDeclaration)!.name, environment.checker),
    );
    if (!found.length) throw e;
    for (const d of found) keep(d, location(at!), loop);
  }
  return true;
}

/** Check arguments before lowering calls and refuse unreachable assertions, invariants and lemmas. */
function checkCalls(lowering: Lowering, root: ts.Node) {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const { checker } = lowering;
      for (const arg of node.arguments ?? []) {
        const type = checker.getTypeAtLocation(arg);
        const buffer = (type.isUnionOrIntersection() ? type.types : [type]).some((part) => {
          const symbol = part.getSymbol();
          return (
            symbol?.name === 'Buffer' &&
            symbol.declarations?.some(
              (d) => platformFile(d.getSourceFile()) || packOf(d.getSourceFile().fileName) === 'node',
            )
          );
        });
        const expected = buffer && checker.getContextualType(arg);
        if (expected && viewOf(expected) === 'Uint8Array')
          fail(
            arg,
            'Cannot pass a Buffer to a Uint8Array parameter. Buffer.slice shares memory instead of copying it, and Buffer.fill can throw for out-of-range positions. Pass a plain Uint8Array',
          );
      }
    }
    if (ts.isCallExpression(node) && unreached(node)) {
      const name = marker(lowering.checker, node);
      const states = name === 'assert' || name === 'invariant' || name === 'lemma';
      if (states || lowering.signatureOf(node.expression)?.fn.lemma)
        fail(node, nothingGetsTo(states ? (generated(node) ? '@' : '') + name : 'lemma'));
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/** A checked scalar helper called on earlier parameters. Never expand another default while checking this call. */
function defaultCall(node: ts.Expression, checker: ts.TypeChecker, previous: readonly ts.ParameterDeclaration[]) {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.typeArguments)
    return false;
  const fn = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
  if (
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    !fn.body ||
    !ts.isSourceFile(fn.parent) ||
    !contracted(fn, checker) ||
    fn.typeParameters ||
    fn.parameters.some((p) => p.initializer ?? p.dotDotDotToken) ||
    node.arguments.length !== fn.parameters.length
  )
    return false;
  return node.arguments.every((arg) => {
    if (!ts.isIdentifier(arg)) return false;
    const d = checker.getSymbolAtLocation(arg)?.valueDeclaration;
    return (
      !!d &&
      ts.isParameter(d) &&
      previous.includes(d) &&
      !d.initializer &&
      !!(
        checker.getTypeAtLocation(arg).flags &
        (ts.TypeFlags.Unknown |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.StringLike |
          ts.TypeFlags.BooleanLike |
          ts.TypeFlags.BigIntLike)
      )
    );
  });
}

function lowerBody(signature: Signature, environment: Environment, numbers: Numbers) {
  if (!signature.fn.trusted) {
    checkArrayReads(signature.declaration, environment.checker, environment.functions, signature.fn);
    checkVars(signature.declaration, environment.checker);
  }
  const lowering = new Lowering(signature, environment, expression, statement, lowerBody);
  if (!signature.fn.trusted) checkCalls(lowering, signature.declaration);
  lowering.numbers = numbers;
  const { checker, declaration, fn, objects, returnsVoid, fieldsRead, methods } = lowering;
  const params: Scope = new Map(fn.params.map((p) => [p.name, p.sort]));
  for (const id of objects.keys()) if (params.has(id + ' !== null')) lowering.guards.set(id, [id + ' !== null']);
  for (const parameter of declaration.parameters)
    for (const id of isDestructured(parameter) ? boundNames(parameter.name) : [parameterName(parameter, true)]) {
      if (
        methods &&
        parameter.dotDotDotToken &&
        !ts.isMethodDeclaration(declaration) &&
        !ts.isConstructorDeclaration(declaration)
      )
        fail(parameter, 'Only a method can take a rest parameter in code that accesses the heap');
      lowering.introduce(id, params);
    }
  if (signature.changedMap) lowering.collections.add(signature.changedMap);
  signature.captured?.(lowering, params);
  lowering.refine(fn.params);
  // The rules of a schema are requirements like those of a numeric type.
  if (!fn.trusted)
    for (const parameter of declaration.parameters)
      if (!isDestructured(parameter)) {
        const type = parameterType(parameter, checker);
        const { text } = parameterName(parameter, true);
        const nil = (fn.records?.find(({ name }) => name === text)?.nil ??
          fn.params.find(({ name }) => name === presenceOf(text))?.sort) as Nullable | undefined;
        const rules = schemaFacts(type, text, checker, lowering.policy, readCondition(lowering), undefined, nil);
        signature.preconditions += rules.length;
        fn.requires.push(...rules);
      }
  for (const parameter of declaration.parameters) {
    // The types of its fields are requirements of `refine`.
    if (isDestructured(parameter)) continue;
    const name = parameterName(parameter, true).text;
    const input = fn.params.find((p) => p.name === name);
    // The ES pack gives each field a range. A one-byte view has the same count in both fields.
    const library = objects.get(name);
    if (library && packOf(library.file) === 'es' && library.fields.get('BYTES_PER_ELEMENT')?.range?.max === 1) {
      const loc = location(parameter);
      fn.requires.push({
        kind: 'binary',
        op: '===',
        loc,
        left: { kind: 'var', name: name + '.length', loc },
        right: { kind: 'var', name: name + '.byteLength', loc },
      });
    }
    // The unknown sort still contains undefined after a numeric default has replaced it.
    if (!methods && input?.sort === 'unknown' && anyDefault(parameter)) {
      const loc = location(parameter);
      fn.requires.push({
        kind: 'binary',
        op: '!==',
        left: { kind: 'var', name, loc },
        right: { kind: 'literal', value: undefined, loc },
        loc,
      });
      signature.preconditions++;
    }
    const required = lowering.obligation(parameterType(parameter, checker), name, parameter, input?.sort);
    if (required) {
      fn.requires.push(required.expr);
      if (input) input.refinement = required.refinement;
    }
  }
  const resultName = '#return';
  const written = resultAnnotation(declaration, checker);
  // The type of a constant can stand in another file.
  const inConstant = resultType(declaration, checker) === constantType(declaration, checker)?.result;
  const at = inConstant ? declaration : written!;
  const guarantee = lowering.obligation(
    fn.missing ? presentType(written, checker) : written,
    resultName,
    at,
    fn.arrayResult ?? fn.sort,
  );
  if (!fn.trusted && !fn.spec) fn.ensures.push(...predicateClaims(lowering, resultName, written));
  const there = fn.missing && whenThere(presenceOf(resultName), fn.missing);
  if (guarantee) fn.ensures.push({ result: resultName, ...guarantee, expr: wherePresent(there, guarantee.expr) });
  if (signature.trusted?.package && ts.isFunctionDeclaration(declaration)) {
    const guard = packageGuard(declaration, checker);
    if (guard)
      for (const [field, kind] of guard.fields) {
        const loc = location(declaration);
        const yes: Expr = {
          kind: 'test',
          test: 'typeof',
          of: kind,
          operand: { kind: 'var', name: guard.name + '.' + field, loc },
          loc,
        };
        const expr: Expr = {
          kind: 'conditional',
          test: { kind: 'var', name: resultName, loc },
          yes,
          else: { kind: 'literal', value: true, loc },
          loc,
        };
        fn.ensures.push({ result: resultName, expr, refinement: declaration.type!.getText() });
      }
  }
  if (fn.object)
    lowering.refine(objectLeaves(resultName, fn.object), (expr, refinement) =>
      fn.ensures.push({ result: resultName, expr, refinement }),
    );
  for (const { name, sort, refinement: type } of (!fn.object && fn.fields) || []) {
    const expr = type && numericRefinement(type, resultName + '.' + name, location(at), false, sort);
    if (expr) fn.ensures.push({ result: resultName, expr, refinement: type });
  }
  if (fn.recordResult)
    for (const { expr, refinement } of ranges(resultName, fn.recordResult.sort, location(declaration)))
      fn.ensures.push({ result: resultName, expr: wherePresent(there, expr), refinement });
  const { array, optional: missable } = fn.recordResult ?? {};
  const single = fn.recordResult && !array ? (missable ? 'optional' : 'always') : undefined;
  // Nothing proves the rules for a trusted function, and a specification has no guarantee.
  if (!fn.trusted && !fn.spec)
    for (const expr of schemaFacts(
      resultAnnotation(declaration, checker),
      resultName,
      checker,
      lowering.policy,
      readCondition(lowering),
      single,
    ))
      fn.ensures.push({ result: resultName, expr, message: 'The result does not meet a rule of its schema' });
  const implementation = declaration.body!;
  if (fn.spec) {
    if (!ts.isBlock(implementation)) fail(implementation, 'Expected a specification block');
    const body = implementation.statements;
    if (
      declaration.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
      objects.size ||
      body.length !== 1 ||
      !ts.isReturnStatement(body[0]) ||
      !body[0].expression
    )
      return fail(declaration, 'A specification must contain one return expression and use scalar or array parameters');
    fn.body.push(...lowering.statement(body[0], params));
    return;
  }
  const defaults: [number, Stmt[]][] = [];
  // A default runs only when the argument is omitted. Evaluate it once at
  // entry so its checks hold even when no verified caller omits it.
  // In a method, it can name the parameters before it.
  const before = ({ name }: ts.ParameterDeclaration): Scope =>
    new Map(
      fn.params
        .slice(
          0,
          fn.params.findIndex((p) => p.name === name.getText()),
        )
        .map((p) => [p.name, p.sort]),
    );
  // The parameters whose default has such a clause at the end of the requirements.
  const floating: number[] = [];
  /** The last parameter that a clause names, or all of them if a name is not plain. */
  const lastNamed = (node: ts.Node): number => {
    if (ts.isShorthandPropertyAssignment(node)) return Infinity;
    const declared = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
    const own = declared ? declaration.parameters.indexOf(ts.findAncestor(declared, ts.isParameter)!) : -1;
    return Math.max(own, ...node.getChildren().map(lastNamed));
  };
  for (const [i, parameter] of declaration.parameters.entries())
    if (isDestructured(parameter)) {
      const shape = fn.records!.find((r) => r.name === parameterKey(parameter))!.sort as Shape;
      fn.body.push(...checkDefaults(lowering, parameter, shape));
    } else if (
      !methods &&
      parameter.initializer &&
      (unreadParameter(parameter, checker) ||
        (ts.isArrayLiteralExpression(parameter.initializer) &&
          !parameter.initializer.elements.length &&
          isArray(params.get(parameter.name.getText()))))
    ) {
      // Reading a function declaration or creating an empty array has no expression to check.
      continue;
    } else if (!methods && objectLiteralDefault(parameter, checker, lowering.constants)) {
      const shape = fn.records!.find((r) => r.name === parameterKey(parameter))!.sort as Shape;
      fn.body.push(...checkDefaults(lowering, parameter, shape));
    } else if (
      parameter.initializer &&
      !methods &&
      defaultCall(parameter.initializer, checker, declaration.parameters.slice(0, i))
    ) {
      const sort = params.get(parameter.name.getText());
      if (!sort || isArray(sort) || isCollection(sort) || sort === 'object')
        fail(parameter, 'A call in a default must return a scalar');
      const name = '#default:' + i;
      const value = lowering.expected(parameter.initializer, params, executable, sort);
      const checks = lowering.write(
        { kind: 'const', name, loc: location(parameter.initializer), expr: value },
        parameterType(parameter, checker),
        name,
        parameter.initializer,
        sort,
      );
      // An expression-bodied arrow has no contract prologue. Even there the helper can throw only on omission.
      for (const check of checks) check.early = {};
      defaults.push([i, checks]);
      fn.body.push(...checks);
    } else if (parameter.initializer && stringDefault(parameter.initializer, checker)) continue;
    else if (
      !methods &&
      emptyMap(parameter, checker) &&
      fn.records?.some((r) => r.name === parameter.name.getText() && r.map)
    )
      continue;
    else if (!methods && literalCast(parameter, checker)) {
      const sort = params.get(parameter.name.getText());
      if (sort !== 'number' && sort !== 'float64')
        fail(parameter, 'A numeric cast in a default needs a number parameter');
      lowering.expected((parameter.initializer as ts.AsExpression).expression, new Map(), contract, sort);
    }
    // A default of a function that reads the parameters before it. A caller that leaves the argument out gives no value
    // that a requirement could restrict. So the checks of the default are a clause of their own, which comes before
    // each requirement that names its parameter or a later one. Here the requirements are only the types.
    else if (parameter.initializer && !methods && !closed(parameter.initializer, checker, lowering.constants, true)) {
      const name = '#default:' + i;
      const loc = location(parameter.initializer);
      const sort = fn.params.find((p) => p.name === parameter.name.getText())!.sort as Sort;
      const check = lowering.obligation(parameterType(parameter, checker), name, parameter.initializer, sort);
      fn.requires.push({
        kind: 'binding',
        loc,
        name,
        value: lowering.expected(parameter.initializer, params, executable, sort),
        body: { kind: 'literal', value: true, loc },
        ...(check && { check }),
      });
      floating.push(i);
    }
    // The parameter of a method stands for any array, also for `[]`, and for any object, also for a new one. An array,
    // `Map` or `Set` parameter that can be null stands for null too.
    else if (
      parameter.initializer &&
      !(parameter.initializer.kind === ts.SyntaxKind.NullKeyword && canBeNull(fn, parameter)) &&
      !(methods && (ts.isArrayLiteralExpression(parameter.initializer) || ts.isNewExpression(parameter.initializer)))
    ) {
      const sort = fn.params.find((p) => p.name === parameter.name.getText())!.sort as Sort;
      const checks = lowering.write(
        {
          loc: location(parameter.initializer),
          kind: 'const',
          name: '#default:' + i,
          expr: lowering.expected(parameter.initializer, methods ? before(parameter) : new Map(), contract, sort),
        },
        parameterType(parameter, checker),
        '#default:' + i,
        parameter.initializer,
        sort,
      );
      defaults.push([i, checks]);
      fn.body.push(...checks);
    }
  if (methods?.initializers) fn.body.push(...methods.initializers(lowering));
  /** What each body needs at its end, also one that is only an expression. */
  const finish = () => {
    methods?.finished?.(lowering);
    // Leave out the strings and booleans that nothing mentions. Every string input brings its length
    // limit into each query, which no linear certificate covers.
    fn.params = fn.params.filter(
      ({ name, sort }) =>
        (sort !== 'string' && sort !== 'boolean') || fieldsRead.has(name) || !objects.has(name.split('.')[0]!),
    );
    forgetPage(lowering, signature);
    // The report of what a proof trusts also lists the objects in fields.
    for (const [path, library] of objects) signature.objects.set(path, library);
  };
  const locals = new Map(params);
  if (!ts.isBlock(implementation)) {
    const value = implementation;
    fn.body.push(
      ...(returnsVoid
        ? returnedNothing(lowering, value, locals, location(value))
        : unnamed(lowering, value, locals, () => returned(lowering, value, locals, location(value)))),
    );
    lowering.checkReads();
    checkNarrow(lowering);
    if (!lowering.outer && !fn.trusted) unreadComments(lowering);
    finish();
    return;
  }
  let inPrologue = true;
  // Resolve by declaration, so a callback parameter or a field with the same
  // spelling never gains the meaning of an entry binding. Only snapshots
  // used by preconditions have to be evaluated by an expanded call.
  const needed = new Set<ts.VariableDeclaration>();
  const collect = (expr: ts.Node, found = needed): void => {
    const decl = ts.isIdentifier(expr) && checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (decl && isSnapshot(decl, checker) && !found.has(decl)) {
      found.add(decl);
      collect(decl.initializer!, found);
    }
    ts.forEachChild(expr, (child) => collect(child, found));
  };
  if (methods)
    for (const s of implementation.statements) {
      if (
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        marker(checker, s.expression) === 'requires'
      )
        collect(s.expression);
    }
  const entries: { name: string; value: Expr }[] = [];
  const entryClause = (expr: Expr) =>
    entries.reduceRight<Expr>((body, binding) => ({ kind: 'binding', ...binding, loc: binding.value.loc, body }), expr);
  // A call of a function does not run its body, so each postcondition brings the snapshots that it reads.
  const snapshots: { from: ts.VariableDeclaration; name: string; value: Expr }[] = [];
  const withSnapshots = (clause: ts.Node, expr: Expr) => {
    if (!snapshots.length) return expr;
    const found = new Set<ts.VariableDeclaration>();
    collect(clause, found);
    return snapshots
      .filter(({ from }) => found.has(from))
      .reduceRight<Expr>((body, { name, value }) => ({ kind: 'binding', name, value, body, loc: expr.loc }), expr);
  };
  // Each @requires with the number of requirements before it.
  const clauses: [number, ts.Expression][] = [];
  for (const read of signature.constructorStore?.reads ?? [])
    lowering.updates.set(read, {
      sort: identitySort,
      expr: { kind: 'var', name: fn.params[0]!.name, loc: location(read) },
    });
  const cache = !fn.trusted && !methods ? counterCache(declaration, checker) : undefined;
  const reset = !fn.trusted && !methods && !lowering.projected ? moduleReset(declaration, checker) : undefined;
  for (const [read, literal] of reset?.reads ?? [])
    lowering.updates.set(read, lowering.expression(literal, locals, executable));
  for (const node of implementation.statements) {
    if (reset?.writes.has(node)) continue;
    if (cache && node === cache.test) {
      const value = moduleVariable(lowering, cache.step, locals, executable);
      if (!value || value.sort !== fn.sort) fail(cache.step, 'A module counter needs a float64 result');
      lowering.updates.set(cache.ret.expression!, value);
      continue;
    }
    if (inPrologue && methods && ts.isVariableStatement(node)) {
      const { initializer } = node.declarationList.declarations[0]!;
      if (initializer && ts.isCallExpression(initializer) && marker(checker, initializer) === 'snapshot') {
        if (fn.expanded && (methods.instead || fn.recursive))
          fail(
            node,
            `A snapshot is unsupported in the contract of a ${fn.recursive ? 'recursive function that changes an object' : 'method that a subclass overrides'}. Use old(...)`,
          );
        const entry = needed.has(node.declarationList.declarations[0]!);
        if (fn.expanded && !entry) continue;
        for (const stmt of variables(lowering, node.declarationList, params, true)) {
          if (entry) {
            if (stmt.kind !== 'const' || params.get(stmt.name) === 'object')
              fail(node, 'Only a scalar snapshot can be used in a precondition');
            entries.push({ name: stmt.name, value: stmt.expr });
            // Check definedness here, before assuming any later requirement.
            clauses.push([fn.requires.length, initializer]);
            fn.requires.push(entryClause({ kind: 'literal', value: true, loc: stmt.loc }));
          }
          if (!fn.expanded) fn.body.push(stmt);
          if (stmt.kind === 'const') locals.set('#' + stmt.name, 'boolean');
        }
        continue;
      }
    }
    const taken = inPrologue && !methods && ts.isVariableStatement(node) && node.declarationList.declarations[0];
    if (taken && isSnapshot(taken, checker)) {
      snapshots.push({ from: taken, ...entrySnapshot(lowering, taken, params) });
      continue;
    }
    if (inPrologue && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      const kind = marker(checker, call);
      if (kind === 'requires' || kind === 'ensures' || kind === 'decreases') {
        // A JSDoc or .vts clause.
        const clause = generated(call);
        if (methods && !clause) fail(call, 'Write the contract of a method as JSDoc tags');
        // A call of the method runs its body, so nothing relies on its guarantees.
        if (fn.expanded && !fn.relies && !fn.trusted && kind !== 'requires') continue;
        if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one contract argument');
        if (kind === 'requires') clauses.push([fn.requires.length, call.arguments[0]!]);
        const arg = call.arguments[0]!;
        refuseReplaced(lowering, arg, params);
        if (kind === 'requires') {
          signature.preconditions++;
          const named = floating.length ? lastNamed(arg) : -1;
          while (floating.length && floating[0]! <= named) floating.shift();
          fn.requires.splice(
            fn.requires.length - floating.length,
            0,
            entryClause(lowering.expected(arg, params, contract, 'boolean')),
          );
        } else if (kind === 'decreases') {
          if (fn.decreases) fail(call, 'Only one decreases measure per function is supported');
          fn.decreases = measure(lowering, arg, params, !!lowering.policy.method);
        } else {
          if (
            !ts.isArrowFunction(arg) ||
            (arg.parameters.length !== 1 && !(returnsVoid && !arg.parameters.length)) ||
            arg.modifiers?.length ||
            arg.typeParameters ||
            ts.isBlock(arg.body)
          ) {
            fail(arg, 'Expected a synchronous one-parameter arrow with an expression body');
          }
          checkPostcondition(lowering, arg.body);
          const param = arg.parameters.at(0);
          if (!param) {
            const result = lowering.freshCallbackBinding();
            fn.ensures.push({
              result,
              ...(signature.changedMap && { exit: [signature.changedMap] }),
              expr: lowering.expected(arg.body, params, contract, 'boolean'),
            });
            continue;
          }
          // A generated clause declares its result out of sight, so it must not hide a parameter.
          if (clause && params.has('#' + parameterName(param).text)) {
            const name = parameterName(param).text;
            const hidden = declaration.parameters.flatMap((p) => boundNames(p.name)).find((id) => id.text === name);
            fail(
              hidden ?? param,
              `Rename the parameter ${name} or use ensures with a different name for the return value`,
            );
          }
          const inner = new Map(params);
          const result = lowering.introduce(parameterName(param), inner);
          if (fn.object)
            lowering.recordParams.set(
              checker.getSymbolAtLocation(param.name)!,
              objectNamed(lowering, result, fn.object, inner),
            );
          else if (fn.missing) lowering.admit(result, fn.missing, inner);
          else if (fn.fields) bindRecord(lowering, parameterName(param), fn.fields);
          if (fn.collectionResult === 'Set') {
            lowering.setResults.add(checker.getSymbolAtLocation(param.name)!);
            returnedSetIdentity(lowering, arg.body, param.name);
          }
          if (fn.recordResult)
            lowering.recordParams.set(checker.getSymbolAtLocation(param.name)!, {
              ...resultPath(result, fn.recordResult, param, inner),
              ...(fn.collectionResult && { map: true }),
            });
          // There are no writes between returning this entry and evaluating the guarantee.
          for (const read of cache?.reads ?? [])
            lowering.updates.set(read, { sort: fn.sort, expr: { kind: 'var', name: result, loc: location(read) } });
          if (fn.rows) rowReads(lowering, arg.body, param, result, inner, fn.rows);
          if (fn.buckets) bucketReads(checker, arg.body, param);
          if (signature.jsxFactory || signature.browserResult === 'HTMLElement')
            checkJsxResult(arg.body, param, checker, signature.browserResult);
          const resultType = checker.getTypeAtLocation(param);
          if (returnsVoid && !fn.lemma && !methods && mention(arg.body, param.name, checker))
            fail(call, 'Void functions have no result for ensures');
          // An unannotated callback can infer unknown. Its value here always
          // has the return sort of the function being verified.
          // The sort of a method comes from its @returns type.
          if (
            !methods &&
            !signature.jsxFactory &&
            !signature.browserResult &&
            !returnsVoid &&
            !fn.fields &&
            !fn.arrayResult &&
            !fn.recordResult &&
            !(
              signature.scalarOrArray &&
              scalarUnion(resultType, undefined, false, true) === signature.scalarOrArray.kinds
            ) &&
            !(
              fn.sort === 'unknown' &&
              resultType === returnType(lowering.declaration, checker) &&
              resultType.isUnion() &&
              resultType.types.some((t) => t.flags & ts.TypeFlags.UniqueESSymbol)
            ) &&
            !(resultType.flags & ts.TypeFlags.Unknown)
          ) {
            const [given, own] = [
              (fn.sort === 'unknown' ||
                sortParts(fn.sort).base === identitySort ||
                isGeneric(sortParts(fn.sort).base)) &&
              resultType === returnType(lowering.declaration, checker)
                ? fn.sort
                : scalarSort(resultType, param, undefined, checker, lowering.policy, true),
              fn.sort,
            ].map((sort) => sortParts(sort));
            const kind = (sort: Sort | undefined) => (sort && numeric(sort) ? 'number' : sort);
            if (
              kind(given!.base) !== kind(own!.base) ||
              given!.null !== own!.null ||
              given!.undefined !== own!.undefined
            )
              fail(param, 'Result type does not match function return type');
          }
          if (methods?.result) methods.known.set(result, methods.result);
          fn.ensures.push({
            result,
            ...(signature.changedMap && { exit: [signature.changedMap] }),
            expr: withSnapshots(
              arg.body,
              lowering.expected(
                arg.body,
                fn.object || (fn.fields && !fn.missing) || fn.recordResult || returnsVoid
                  ? inner
                  : inner.set(result, fn.arrayResult ?? fn.sort),
                methods ? postcondition : contract,
                'boolean',
              ),
            ),
          });
        }
        continue;
      }
    }
    inPrologue = false;
    // The rest of the body is trusted, or only checks the types in the tags of a package.
    if (fn.trusted || methods?.instead) break;
    if (fn.fields && ts.isVariableStatement(node)) {
      const filled = signature.filled;
      if (filled?.first === node) {
        const loc = location(filled.last);
        const fields = fn.fields.map(({ name, sort }) =>
          lowering.expected(filled.values.get(name)!, locals, executable, sort),
        );
        fn.body.push({ kind: 'return', expr: { kind: 'literal', value: true, loc }, fields, loc });
        break;
      }
    }
    if (node === signature.constructorStore?.store) continue;
    if (signature.dynamicConstruction && node === signature.dynamicConstruction) {
      fn.body.push(...constructedValue(lowering, signature.dynamicConstruction));
      break;
    }
    if (fn.rows) {
      fn.body.push(
        ...rowBody(lowering, locals, implementation.statements.slice(implementation.statements.indexOf(node)), fn.rows),
      );
      break;
    }
    if (fn.buckets) {
      fn.body.push(
        ...bucketBody(lowering, locals, implementation.statements.slice(implementation.statements.indexOf(node))),
      );
      break;
    }
    fn.body.push(...lowering.statement(node, locals));
  }
  lowering.checkReads();
  // A caller that leaves an argument out gives no value that a requirement could restrict. So the checks of a default
  // assume only the requirements before the first one that names its parameter or a later one.
  // ponytail: a name counts wherever it is written, also as a key or a local of the clause. Resolve symbols if a
  // correct clause is refused for that.
  const names = declaration.parameters.map((p) => p.name.getText());
  const latest = (node: ts.Node): number => {
    const member = ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
    let last = ts.isIdentifier(node) && !member ? names.lastIndexOf(node.text) : -1;
    ts.forEachChild(node, (child) => void (last = Math.max(last, latest(child))));
    return last;
  };
  for (const [i, checks] of defaults) {
    const [first = fn.requires.length] = clauses.find(([, clause]) => latest(clause) >= i) ?? [];
    for (const check of checks) check.early = { after: fn.requires[first - 1] };
  }
  checkNarrow(lowering);
  if (methods?.instead) fn.body.push(...methods.instead(lowering));
  // The engine checks direct induction for lemmas and executable functions alike.
  if (fn.lemma && !fn.ensures.length) fail(declaration, 'Lemmas require a guarantee');
  if (!lowering.outer && !fn.trusted) unreadComments(lowering);
  if (returnsVoid || fn.generator) fn.body.push(complete(fn.loc));
  // The end of a function returns undefined.
  if (omits(lowering) && !fn.trusted) fn.body.push(returnsNothing(lowering, fn.loc));
  finish();
}

/** The value of `@snapshot name = e` in the contract of a function whose calls do not run its body. */
function entrySnapshot(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): { name: string; value: Expr } {
  const { checker, declaration } = lowering;
  const name = d.name as ts.Identifier;
  const value = (d.initializer as ts.CallExpression).arguments[0]!;
  // The names of the contract and those of the body are apart, but a body without a local of the name would get this one.
  const misplaced = (node: ts.Node): ts.Node | undefined => {
    if (ts.isIdentifier(node) && node !== name && valueSymbol(node, checker)?.valueDeclaration === d) return node;
    const clause = ts.isCallExpression(node) && generated(node) ? marker(checker, node) : undefined;
    return clause === 'ensures' || clause === 'snapshot' ? undefined : ts.forEachChild(node, misplaced);
  };
  const other = misplaced(declaration.body!);
  if (other)
    fail(
      other,
      `${name.text} names a snapshot here, which only @ensures and later snapshots of a function can read. Rename the snapshot if this means something else`,
    );
  const shared = givesPromise(declaration) ? undefined : unlikeEntry(lowering, value, scope);
  if (shared)
    fail(
      shared,
      'A snapshot of a function that changes no object can read only its scalar parameters and earlier snapshots',
    );
  const { sort, expr } = lowering.expression(value, scope, contract);
  if (!isScalar(sort)) fail(value, scalarSnapshot);
  const own = lowering.introduce(name, scope, true);
  scope.set(own, sort);
  return { name: own, value: expr };
}

/** Reject a function with `@trusted` whose declaration does not say what a call needs. */
function checkTrusted(node: CheckedFunction, checker: ts.TypeChecker, library: LibraryImports | undefined) {
  const file = node.getSourceFile().fileName;
  if (library && !library.approves(file))
    fail(node, `the contracts of ${relative(process.cwd(), file)} are not approved`);
  for (const parameter of ts.getEffectiveTypeParameterDeclarations(node))
    if (parameter.constraint && !isDate(checker.getTypeAtLocation(parameter)))
      fail(parameter, 'only unconstrained type parameters and constraints such as D extends Date are supported');
  const signature = checker.getSignatureFromDeclaration(node);
  if (signature && checker.getTypePredicateOfSignature(signature))
    fail(node, 'type predicates are unsupported. Return a boolean instead');
  for (const p of node.parameters) {
    if (arrayType(parameterType(p, checker), checker)?.readonly === false)
      fail(p, `it can change the array ${p.name.getText()}. Only readonly array parameters are supported`);
    const changed = changedCollection(p, checker);
    if (changed) fail(p, `it can change the ${changed} ${p.name.getText()}. Declare it as Readonly${changed}`);
  }
  refuseChanges(node, checker);
  const written = (at: ts.Node): ts.Node | undefined =>
    ts.isCallExpression(at) && marker(checker, at) ? at : ts.forEachChild(at, written);
  const [clause] = unreadCode(node).flatMap((code) => written(code) ?? []);
  if (clause) fail(clause, 'its body is not read, so this clause has no effect. Write the contract as JSDoc tags');
}

function trustedDeclaration(node: CheckedFunction, name: string): TrustedDeclaration {
  const statement = topLevel(node);
  const text = statement.getSourceFile().text.slice(statement.pos, node.body!.getStart()).trim();
  return { ...location(statement), name: declaredName(name), declaration: text };
}

// ArrayLike has two independent questions. The receiver must be present, but
// a missing element can be returned as undefined or replaced by a default.
function arrayLikeResult(lowering: Lowering, value: ts.Expression, scope: Scope, loc: Location): Expr | undefined {
  const { checker, fn } = lowering;
  const fallback =
    ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ? value
      : undefined;
  const index = fallback?.left ?? value;
  if (
    !ts.isElementAccessExpression(index) ||
    ts.isOptionalChain(index) ||
    !ts.isNumericLiteral(index.argumentExpression)
  )
    return;
  const receiver = ts.isNonNullExpression(index.expression) ? index.expression.expression : index.expression;
  if (!ts.isIdentifier(receiver)) return;
  const symbol = checker.getSymbolAtLocation(receiver);
  const source = symbol?.valueDeclaration;
  const path = symbol && lowering.recordParams.get(symbol);
  if (!source || !ts.isParameter(source) || source.parent !== lowering.declaration || !source.type || !path) return;
  const parts = ts.isUnionTypeNode(source.type) ? source.type.types : [source.type];
  const types = parts.filter(
    (t) => !(checker.getTypeFromTypeNode(t).flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
  );
  const [type] = types;
  if (
    types.length !== 1 ||
    !type ||
    !ts.isTypeReferenceNode(type) ||
    !arrayLikeShape(type, checker, lowering.policy) ||
    type.typeArguments?.[0]?.kind !== ts.SyntaxKind.NumberKeyword
  )
    return;
  if (!fallback && !sortParts(fn.sort).undefined)
    fail(
      index,
      'ArrayLike can have a missing index even when length is positive. Return number | undefined or supply a fallback with ??',
    );
  const sort = lowering.policy.defaultSort;
  const read: Typed = {
    sort,
    expr: { kind: 'apply', name: '#arrayLikeValue', sort, fresh: true, loc, args: [] },
  };
  const test: Expr = { kind: 'apply', name: '#arrayLikePresent', sort: 'boolean', fresh: true, loc, args: [] };
  const result: Expr = {
    kind: 'conditional',
    loc,
    test,
    yes: convert(read, fn.sort, index),
    else: fallback
      ? lowering.expected(fallback.right, scope, executable, fn.sort)
      : convert(nothing(undefined, loc), fn.sort, index),
  };
  return path.nil
    ? checked(
        lowering.freshCallbackBinding(),
        result,
        recordPresent(lowering, path, loc),
        'The ArrayLike parameter can be missing',
        loc,
      )
    : result;
}

// ArrayLike promises a numeric length, not array bounds, integer length or a value at any index.
// Keep only its named data field. Strings satisfy ArrayLike<string> too.
function arrayLikeShape(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Shape | undefined {
  if (!type || !ts.isTypeReferenceNode(type) || type.typeArguments?.length !== 1) return;
  const symbol = checker.getTypeFromTypeNode(type).getSymbol();
  if (symbol?.name !== 'ArrayLike' || !symbol.declarations?.length || !symbol.declarations.every(builtIn)) return;
  return [{ name: 'length', sort: policy.defaultSort }];
}

const onlyScalars = 'Only a bigint, number, boolean, string, array, Map, Set or plain object parameter can be optional';
/** Whether a type is one object with data fields that the program declares. */
const ownObject = (type: ts.Type, checker: ts.TypeChecker) =>
  !!(type.flags & ts.TypeFlags.Object) &&
  !checker.isArrayLikeType(type) &&
  checker.getPropertiesOfType(type).length > 0 &&
  checker
    .getPropertiesOfType(type)
    .every((field) => field.declarations?.every((d) => ts.isPropertySignature(d) && !builtIn(d)));
/** Whether a caller can change a field of an object, by its type. */
const hasWritableField = (type: ts.Type, checker: ts.TypeChecker) =>
  checker
    .getPropertiesOfType(type)
    .some((field) => !field.declarations?.some((d) => ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly));
/** Infer only a plain scalar array. Tuples, refinements and type parameters need their declarations. */
function inferredArray(result: ts.Type, checker: ts.TypeChecker, policy: Policy) {
  if (result.aliasSymbol || !checker.isArrayType(result) || checker.isTupleType(result)) return;
  const element = checker.getIndexTypeOfType(result, ts.IndexKind.Number);
  if (!element || element.aliasSymbol) return;
  if (element === checker.getNumberType()) return arrayOf(policy.defaultSort);
  if (element === checker.getStringType()) return arrayOf('string');
  if (element === checker.getBooleanType()) return arrayOf('boolean');
  if (element === checker.getBigIntType()) return arrayOf('bigint');
}

/** Whether a function has a loop without a `decreases` clause, so that an integer has to count its steps. */
function infersLoops(fn: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  const visit = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    // Ordered collection parameters need integer positions for iteration.
    if (ts.isForOfStatement(node) && ts.isIdentifier(node.expression)) {
      const source = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
      if (source && ts.isParameter(source) && collectionParameter(parameterType(source, checker), checker)) return true;
    }
    if (ts.isIterationStatement(node, false) && !ts.isForOfStatement(node)) {
      const lines = ts.isBlock(node.statement) ? node.statement.statements : [];
      const measured = lines.some(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          marker(checker, s.expression) === 'decreases',
      );
      if (!measured) return true;
    }
    return !!ts.forEachChild(node, visit);
  };
  const { body } = fn as ts.FunctionLikeDeclaration;
  return !!body && visit(body);
}

const float64Policy: Policy = { mixed: false, floating: true, defaultSort: 'float64' };

/** Scalar fields whose keys are module-local constant symbols. No string access can name one. */
function symbolInputs(
  param: ts.ParameterDeclaration,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  constants: Constants,
  numeric: Sort,
): Shape | undefined {
  if (!type || !ts.isTypeLiteralNode(type) || !type.members.length || !ts.isIdentifier(param.name)) return;
  const shape: Shape = [];
  for (const m of type.members) {
    if (!ts.isPropertySignature(m) || !ts.isComputedPropertyName(m.name) || m.questionToken || !m.type) return;
    const name = symbolField(m.name.expression, checker, constants);
    if (!name || shape.some((f) => f.name === name)) return;
    const sort =
      m.type.kind === ts.SyntaxKind.NumberKeyword
        ? numeric
        : m.type.kind === ts.SyntaxKind.StringKeyword
          ? 'string'
          : m.type.kind === ts.SyntaxKind.BooleanKeyword
            ? 'boolean'
            : m.type.kind === ts.SyntaxKind.BigIntKeyword
              ? 'bigint'
              : undefined;
    if (!sort) return;
    shape.push({ name, sort });
  }
  const symbol = checker.getSymbolAtLocation(param.name);
  for (const id of namesOf(param.getSourceFile()).get(param.name.text) ?? []) {
    if (id === param.name || valueSymbol(id, checker) !== symbol) continue;
    const access = id.parent;
    if (
      ts.isElementAccessExpression(access) &&
      access.expression === id &&
      !access.questionDotToken &&
      !writtenUse(access)
    ) {
      const name = symbolField(access.argumentExpression, checker, constants);
      if (shape.some((f) => f.name === name)) continue;
    }
    fail(id, 'Read a symbol field directly with its declared symbol constant');
  }
  return shape;
}

/** These inputs can be tested without assuming any library fields or methods.
 * Keep the whole value opaque, including any scalar alternatives. */
function opaquePlatformInput(type: ts.Type): boolean {
  if (
    type.isUnion() &&
    type.types.some(platformBuffer) &&
    type.types.some((t) => !!viewOf(t)) &&
    type.types.every((t) => platformBuffer(t) || !!viewOf(t))
  )
    return true;
  const parts = type.isUnion() ? type.types : [type];
  let platform = false;
  for (const part of parts) {
    if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.StringLike)) continue;
    const symbol = part.getSymbol();
    if (
      !symbol?.declarations?.some((d) => {
        if (!builtIn(d) || !ts.isInterfaceDeclaration(d)) return false;
        if (symbol.name === 'Error') return true;
        const parent = d.parent;
        return (
          ts.isModuleBlock(parent) && ts.isModuleDeclaration(parent.parent) && parent.parent.name.getText() === 'Intl'
        );
      })
    )
      return false;
    platform = true;
  }
  return platform;
}

// Collect signatures first so that calls can refer to later declarations.
// A declaration that is neither in a contract pack nor in the standard library or @types/node.
function foreign(declarations: readonly ts.Declaration[] | undefined, libs: Libraries, checker: ts.TypeChecker) {
  // An empty declaration can accompany a platform interface (for example in React's global types).
  // Require the platform declaration too, so a local namesake cannot stand in for it.
  const platform = declarations?.filter((d) => platformFile(d.getSourceFile()));
  // React repeats `HTMLElement extends Element`. A module can also define a different Element.
  const repeatedBase = (base: ts.ExpressionWithTypeArguments) => {
    const symbol = !base.typeArguments && checker.getSymbolAtLocation(base.expression);
    return (
      !!symbol &&
      platform?.some(
        (d) =>
          ts.isInterfaceDeclaration(d) &&
          d.heritageClauses?.some((clause) =>
            clause.types.some((t) => !t.typeArguments && checker.getSymbolAtLocation(t.expression) === symbol),
          ),
      )
    );
  };
  return declarations?.some((node) => {
    const source = node.getSourceFile();
    if (
      platform?.length &&
      source.isDeclarationFile &&
      ts.isInterfaceDeclaration(node) &&
      !node.members.length &&
      (!node.heritageClauses || node.heritageClauses.every((clause) => clause.types.every(repeatedBase))) &&
      !node.typeParameters
    )
      return false;
    return !platformFile(source) && ![...libs.values()].some((lib) => lib.file === source.fileName);
  });
}

export function lower(
  source: ts.SourceFile | ts.SourceFile[],
  checker: ts.TypeChecker,
  libs: Libraries = new Map(),
  {
    float64 = false,
    forceMixed = false,
    allNames = functionNames(Array.isArray(source) ? source : [source]),
    projected = false,
    library,
    untrusted = new Map(),
    statementsOnly = false,
    loaded = [],
    elsewhere = new Set(),
    trustedElsewhere = [],
    mayBe = () => true,
    contractsOnly = false,
    options = {},
    closedRegexImports = false,
    closedCollectionImports = false,
    argumentsOfBrowser = () => [],
    replacesText = () => false,
    closedHelperImports = false,
    assumeStableGlobals = false,
  }: {
    float64?: boolean;
    // 'arrays' is the float64 mode of a projection. Array indices and lengths are integers,
    // so a top-level function with a readonly array or a library object needs mixed mode. Projected
    // methods, whose names contain $, keep float64 mode.
    // With 'results', a function that returns an object with an array needs it too, and one with a loop to count.
    forceMixed?: boolean | 'arrays' | 'results';
    allNames?: ReturnType<typeof functionNames>;
    // The sources are projections of isolated mode.
    projected?: boolean;
    library?: LibraryImports;
    // Statements that no proof may rely on.
    untrusted?: Untrusted;
    // Only list what is wrong outside the functions, because the sources have other errors.
    statementsOnly?: boolean;
    // Files outside the check that run when it does, because an import that only names types loads them.
    loaded?: readonly ts.SourceFile[];
    // The other files of the program, which no import of these leads to: those of other groups and those without a contract.
    elsewhere?: ReadonlySet<ts.SourceFile>;
    // The bodies with `@trusted` in those of them that this run checks.
    trustedElsewhere?: readonly ts.Node[];
    // Whether an expression in any file can have an object of a class as its value.
    mayBe?: (object: ts.Expression, cls: ts.ClassDeclaration) => boolean;
    // Lower only the functions with a contract and what they use. Any other code counts as code that no check reads.
    contractsOnly?: boolean;
    options?: ts.CompilerOptions;
    closedRegexImports?: boolean;
    closedCollectionImports?: boolean;
    // Where the code gives a browser object the type of an object that a function changes.
    argumentsOfBrowser?: typeof browserArguments;
    // Whether the original of a projection writes to a method that the text of an array calls.
    replacesText?: (file: string) => boolean;
    closedHelperImports?: boolean;
    assumeStableGlobals?: boolean;
  } = {},
): {
  functions: Fn[];
  diagnostics: Diagnostic[];
  signatures: Map<string, Signature>;
  /** The same functions with fewer integers. See `inferNumbers`. */
  wider: Map<Fn, () => Wider | undefined>;
  unsupported: Set<string>;
  /** Library types that the rejected code uses. */
  unmodeled: Set<string>;
  /** The first problem that makes every module of the group unusable. */
  fatal?: Diagnostic;
  /** Components without a contract. */
  skipped: number;
  /** Files with classes whose methods other code may replace. */
  patchedClasses: string[];
  /** Why a file that no import connects can replace a method, by its `memberPlace`. */
  replacedMembers: ReadonlyMap<string, string>;
  /** The classes in other files that override a member, by its `memberPlace`. The check of the classes uses them. */
  overriders: ReadonlyMap<string, readonly Overrider[]>;
  /** The writes to a member of an object that can be a built-in one. */
  builtinWrites: BuiltinWrite[];
  /** The members of built-ins that other code may replace for class methods, with whether it can replace an accessor. */
  replacedNames: ReadonlyMap<string, boolean>;
  /** With `contractsOnly`, how many functions were left out. */
  withoutContract: number;
  /** Declarations to look for in project files outside the proof groups. */
  preconditionTargets?: ReadonlySet<ts.Node>;
  /** Where code that was left out names a function or method with a precondition. */
  uncheckedCalls: (Location & { name: string })[];
} {
  const signatures = new Map<string, Signature>();
  const diagnostics: Diagnostic[] = [];
  // The functions with types that are not known.
  const unknownTypes = new Map<string, Diagnostic>();
  // A failure inside one function only removes that function. Its callers
  // then fail as unverified callees. Anything else makes the module unusable.
  const unsupported = new Set<string>();
  const unmodeled = new Set<string>();
  // The names of the functions with `@trusted`.
  const assumed = new Set<string>();
  let fatal: Diagnostic | undefined;
  let owner: string | undefined;
  const callbacks = new Map<ts.ParameterDeclaration, CallbackContract>();
  const callbackUsers = new Set<ts.Node>();
  /** Whether a statement or function is left out, unless a function with a contract uses it. */
  const optional = (node: ts.Node) =>
    contractsOnly && !callbackUsers.has(node) && !isNative(node.getSourceFile()) && !statesContract(node, checker);
  // Imported functions, collected from the sources and then read like their functions.
  const externals = new Map<ts.Node, LibraryImport>();
  function attempt(action: () => void, item?: ts.Node) {
    owner = undefined;
    try {
      action();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      for (const type of libraryTypes(e.node, checker)) unmodeled.add(type);
      // The author of the project can act on the import, not on the library.
      const external = item && externals.get(item);
      const found: Diagnostic = external
        ? { ...location(external.use.node), message: importProblem(external.use, e.message, e.node) }
        : {
            ...location(e.node),
            ...(e.reason === 'unannotated-class' && { unannotatedClass: true }),
            message: owner && assumed.has(owner) ? `Cannot trust ${declaredName(owner)}: ${e.message}` : e.message,
          };
      // Code such as `eval` stops the check of its function and then that of the file.
      const previous = diagnostics.find(
        (d) =>
          d.file === found.file && d.line === found.line && d.column === found.column && d.message === found.message,
      );
      if (!previous) diagnostics.push(found);
      if (owner === undefined) fatal ??= found;
      else if (owner) {
        unsupported.add(owner);
        // Several functions can fail at the same shared type or helper. Keep its
        // diagnostic once and give each affected contract a location of its own.
        if (item && !external && topLevel(e.node) !== topLevel(item)) {
          const value = inertArrowBinding(item) ? item.initializer : item;
          if (statesContract(value, checker)) {
            const affected = ((previous ?? found).affected ??= []);
            affected.push({ ...location(item), name: declaredName(owner) });
          }
        }
      }
    }
  }

  const aliases: ts.TypeAliasDeclaration[] = [];
  let classes = false;
  const components: ts.Node[] = [];
  const sources = Array.isArray(source) ? source : [source];
  for (const file of sources) {
    if (!isNative(file) && !projected) attempt(() => callbackContracts(file, checker, callbacks, callbackUsers));
    // Its exports can differ from its declarations, and TypeScript finds only some of the files that it loads.
    const { commonJsModuleIndicator } = file as { commonJsModuleIndicator?: ts.Node };
    const form =
      (/\.c[jt]s$/.test(file.fileName) ? commonJs(file) : undefined) ??
      commonJsModuleIndicator ??
      (contractsOnly ? replacedExports(file, checker) : undefined) ??
      file.statements.find((s) => ts.isImportEqualsDeclaration(s) || (ts.isExportAssignment(s) && s.isExportEquals));
    if (form) attempt(() => fail(form, commonJsUnsupported));
  }
  // Constants first, so a default can name one declared later in the file.
  // Any other value is an error only where a function uses it. In a .vts file every declaration has to be supported.
  const constants: Constants = new Set();
  const initialized = new Set<ts.Node>();
  const files = new Set(sources);
  const running = [...sources, ...loaded, ...elsewhere];
  // An unchecked caller can pass any or a value hidden by an alias. Inspect calls before relying on a setter.
  const safeSetter = (fn: ts.FunctionDeclaration, sort: 'string' | 'boolean') =>
    !otherUse(
      fn,
      checker,
      running,
      (use) => {
        const call = use.parent;
        if (!ts.isCallExpression(call) || call.expression !== use || call.arguments.length !== 1) return false;
        const arg = call.arguments[0]!;
        return sort === 'string'
          ? ts.isStringLiteralLike(arg)
          : arg.kind === ts.SyntaxKind.TrueKeyword || arg.kind === ts.SyntaxKind.FalseKeyword;
      },
      true,
    );
  let skipped = 0;
  // Files with code that this check does not read.
  const unread = new Set<ts.SourceFile>();
  for (const file of sources)
    for (const node of file.statements)
      if (ts.isVariableStatement(node)) {
        const unknown = new Set<ts.Node>();
        constant(
          node,
          checker,
          constants,
          (d, reason) => {
            unknown.add(d);
            attempt(() => {
              if (isNative(file)) fail(d, reason);
              owner = '';
              if (contracted(d, checker))
                fail(d, 'Contracts are unsupported here. Declare a function, or a const with an arrow function');
              if (d.initializer) unread.add(file);
              if (createsFunction(d.initializer)) skipped++;
            });
          },
          initialized,
          files,
          running,
          closedRegexImports,
          closedCollectionImports,
        );
        // With a wrong type, an operator could throw when the module loads.
        const distrust = untrusted.get(node);
        const unsafe =
          distrust &&
          node.declarationList.declarations.find((d) => !unknown.has(d) && !literalDeclaration(d) && !tableOf(d));
        if (unsafe) {
          const problem = distrust(unsafe.name.getText(), unsafe.name);
          diagnostics.push(problem);
          fatal ??= problem;
        }
      }
  // A package function has a name of its own, whatever the project calls its functions.
  const names = new Map(allNames);
  // A const that takes a function from a module namespace calls the same checked declaration.
  // A property of an arbitrary object can be a getter or change before the initializer runs.
  const aliasesOfFunctions = new Set<ts.Declaration>();
  for (const file of sources)
    for (const statement of file.statements) {
      if (
        !ts.isVariableStatement(statement) ||
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        untrusted.has(statement)
      )
        continue;
      for (const d of statement.declarationList.declarations) {
        const value = d.initializer;
        if (
          !ts.isIdentifier(d.name) ||
          d.type ||
          !value ||
          !ts.isPropertyAccessExpression(value) ||
          !ts.isIdentifier(value.expression) ||
          !checker.getSymbolAtLocation(value.expression)?.declarations?.some(ts.isNamespaceImport)
        )
          continue;
        const target = resolveSymbol(value, checker)?.valueDeclaration;
        if (!target || !ts.isFunctionDeclaration(target) || !target.body || !files.has(target.getSourceFile()))
          continue;
        const name = allNames.get(target);
        if (name) {
          names.set(d, name);
          aliasesOfFunctions.add(d);
        }
      }
    }
  // The files behind type imports. They are not checked, but their types are read.
  const types = library?.types ?? [];
  const noTypeError = (d: ts.Declaration) => {
    const problem = sources.includes(d.getSourceFile()) ? undefined : library?.typeProblem(d);
    if (problem) fail(d, problem);
  };
  // A top-level `let` with an arrow function is a function only while no code gives it another value.
  const stableArrow = (use: ts.Identifier, d: ts.Declaration | undefined) => {
    const unstable = d && !projected && names.has(d) && !inTypeQuery(use) && unstableArrow(d, checker);
    if (unstable) {
      const fn = ts.findAncestor(use, ts.isFunctionLike);
      if (fn && providerCall(fn, checker)?.expression === use) return;
      fail(use, unstable);
    }
  };
  const helpers = new Map<ts.Declaration, ReturnType<typeof helperObject>>();
  const table = (d: ts.Declaration) => {
    if (!helpers.has(d))
      helpers.set(
        d,
        sources.includes(d.getSourceFile()) && !untrusted.has(topLevel(d))
          ? helperObject(d, checker, closedHelperImports ? running : undefined)
          : undefined,
      );
    return helpers.get(d);
  };
  const helper = (access: ts.PropertyAccessExpression) => {
    if (
      !ts.isIdentifier(access.expression) ||
      access.questionDotToken ||
      !ts.isCallExpression(access.parent) ||
      access.parent.expression !== access ||
      access.parent.questionDotToken
    )
      return;
    const d = resolveSymbol(access.expression, checker)?.valueDeclaration;
    const target = d && table(d)?.get(access.name.text);
    return target && names.get(target);
  };
  // Every name of a module that a function uses must lead to a checked declaration or to one of a package. The types
  // that it uses can name others.
  function checkNames(node: ts.Node, seen = new Set<ts.Node>()): void {
    if (ts.isPropertyAccessExpression(node)) {
      const name = helper(node);
      if (name) {
        names.set(node, name);
        return;
      }
    }
    // Nothing can depend on the type of a field that no function can read.
    if (ts.isPropertySignature(node) && !readableField(node, checker)) return;
    ts.forEachChild(node, (child) => checkNames(child, seen));
    if (!ts.isIdentifier(node)) return;
    // A proof that uses the result of `Schema.parse` trusts the library.
    const parse = parsesWith(node, checker);
    if (library && parse && !library.approves(parse.from))
      fail(node.parent, `Cannot use ${node.text}.${parse.method}: the contracts of ${parse.from} are not approved`);
    // The function of the package that makes a decoder. `readParse` reads its call.
    if (parse?.callee) return;
    if (markerClass(node, checker)) return;
    const typeOf = (d: ts.Declaration | undefined) => {
      if (!d || seen.has(d)) return;
      const cls = ts.isClassDeclaration(d);
      if (!cls && !ts.isTypeAliasDeclaration(d) && !ts.isInterfaceDeclaration(d)) return;
      if (d.getSourceFile().isDeclarationFile) return;
      // The type has the members of each declaration of an interface.
      const all = ts.isInterfaceDeclaration(d) ? checker.getSymbolAtLocation(d.name)!.declarations! : [d];
      all.forEach((one) => seen.add(one));
      (cls ? classChain(d, checker) : all).forEach(noTypeError);
      // The methods of a class do not matter to a function that reads its fields.
      for (const part of cls ? classFieldTypes(d, checker) : all) checkNames(part, seen);
    };
    if (ts.isNewExpression(node.parent) && node.parent.expression === node) {
      const cls = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (cls && ts.isClassDeclaration(cls) && cls.parent === node.getSourceFile()) {
        const key = freshWrapper(cls);
        if (
          key &&
          [...sources, ...loaded, ...elsewhere].every((file) => {
            const writes = foreignWrites(file);
            return !writes.changesPrototype && !writes.accessors.has(key) && !writes.redefined.has(key);
          })
        )
          return;
      }
    }
    const error = inheritedError(node, checker);
    if (error && files.has(error.getSourceFile())) {
      // Changing the class's prototype can replace the constructor that super calls.
      for (const file of [...sources, ...loaded, ...elsewhere]) {
        if (foreignWrites(file).changesPrototype) fail(node, 'The constructor of this error may have changed');
      }
      return;
    }
    const use = importUse(node, [...sources, ...types], checker);
    if (inTypeQuery(node))
      for (const d of (use ? use.symbol : resolveSymbol(node, checker))?.declarations ?? [])
        // The declaration of a name in a pattern does not have its value.
        if (!ts.isSourceFile(d) && !d.getSourceFile().isDeclarationFile) noTypeError(topLevel(d) as ts.Declaration);
    // A computed name of an interface member is erased along with the interface.
    if (
      ts.isComputedPropertyName(node.parent) &&
      ts.isPropertySignature(node.parent.parent) &&
      ts.isInterfaceDeclaration(node.parent.parent.parent)
    )
      return;
    const type = ts.isPartOfTypeNode(use?.node ?? node);
    if (!use) {
      const symbol = resolveSymbol(node, checker);
      if (type) return symbol?.declarations?.forEach(typeOf);
      const d = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)?.valueDeclaration
        : symbol?.valueDeclaration;
      stableArrow(node, d);
      if (!projected && d && ts.isVariableDeclaration(d) && notification(node, checker)) {
        // A callback can run arbitrary code. Check a standalone function of primitive inputs only.
        const entry = owner ? signatures.get(owner) : undefined;
        if (
          entry &&
          !entry.methods &&
          !entry.fn.lemma &&
          !entry.fn.spec &&
          !entry.fn.promise &&
          entry.declaration === ts.findAncestor(node, ts.isFunctionLike) &&
          entry.declaration.parameters.every(
            (p) =>
              ts.isIdentifier(p.name) &&
              !!(
                checker.getTypeAtLocation(p).flags &
                (ts.TypeFlags.Number | ts.TypeFlags.String | ts.TypeFlags.Boolean | ts.TypeFlags.BigInt)
              ),
          )
        ) {
          entry.notification = true;
          return;
        }
      }
      const setter = owner ? signatures.get(owner)?.constructorStore : undefined;
      if (setter && (node === setter.left || setter.reads.includes(node))) return;
      if (ts.isNewExpression(node.parent) && node.parent.expression === node) {
        const initial = moduleConstructor(d, checker);
        if (initial)
          fail(
            node,
            `${node.text} can hold another constructor, even a proxy that returns an array of a different length. Use new ${initial} directly`,
          );
      }
      // `typeof limit` as a type only reads the type.
      if (
        d &&
        !writeOnlyMap(node, checker) &&
        sources.includes(d.getSourceFile()) &&
        isModuleValue(d) &&
        !aliasesOfFunctions.has(d) &&
        !constants.has(d) &&
        numberVariable(d, checker) !== undefined &&
        !stringDefault(node, checker) &&
        (projected || !moduleScalar(d, checker, safeSetter)) &&
        (projected || !moduleRecord(d, checker))
      )
        if (
          !ts.findAncestor(node, ts.isTypeNode) &&
          !parse &&
          !namesType(node) &&
          counterCache(ts.findAncestor(node, ts.isFunctionDeclaration) ?? node, checker)?.d !== d &&
          (projected || moduleReset(ts.findAncestor(node, ts.isFunctionDeclaration) ?? node, checker)?.d !== d) &&
          (projected || !usesPage(node, checker))
        )
          fail(node, moduleValue(node.text, d, false, checker, constants, running, closedRegexImports));
      return;
    }
    if (use.module?.text === '@verifyscript/core')
      fail(node, 'Import the names of @verifyscript/core directly, not through another file');
    // A constant can share the name of a type.
    let declaration = type
      ? use.symbol?.declarations?.find((d) => d !== use.symbol!.valueDeclaration || ts.isClassDeclaration(d))
      : use.symbol?.valueDeclaration;
    if (use.module && library) {
      if (use.name === '*' && use.node === node)
        fail(node, 'A namespace import can only be used to name its exports, as in m.f()');
      if (
        !type &&
        processBinding(node, checker) &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.expression === node &&
        ['platform', 'cwd', 'nextTick'].includes(node.parent.name.text)
      ) {
        if (!library.approves(use.module.text)) fail(node, 'The contracts of node:process are not approved');
        return;
      }
      const builtinClass = !type && nodeImport(node, checker);
      if (
        builtinClass &&
        (builtinClass !== 'http' ||
          (ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'globalAgent'))
      ) {
        if (!library.approves(use.module.text)) fail(node, 'The contracts of ' + use.module.text + ' are not approved');
        return;
      }
      if (!type && use.module.text === 'node:net' && socketImport(node, checker)) {
        if (!library.approves(use.module.text)) fail(node, 'The contracts of node:net are not approved');
        return;
      }
      if (
        !type &&
        use.module.text === 'node:path' &&
        (pathMember(node, checker) ||
          (ts.isPropertyAccessExpression(node.parent) &&
            node.parent.expression === node &&
            pathMember(node.parent, checker)))
      ) {
        if (!library.approves(use.module.text)) fail(node, 'The contracts of node:path are not approved');
        return;
      }
      if (
        !type &&
        use.module.text === 'node:crypto' &&
        ts.isPropertyAccessExpression(node.parent) &&
        randomFill(node.parent.parent, checker)
      ) {
        if (!library.approves(use.module.text)) fail(node, 'The contracts of node:crypto are not approved');
        return;
      }
      const from = use as LibraryUse;
      try {
        if (type) declaration = schemaTypeName(use.symbol, checker) ?? library.declaration(from, true);
        else {
          const found = library.contract(from);
          const { trusted } = found;
          declaration = found.declaration;
          if (!externals.has(declaration)) {
            while ([...externals.values()].some((e) => e.trusted.name === trusted.name)) trusted.name += "'";
            externals.set(declaration, found);
            names.set(declaration, trusted.name);
            files.add(declaration.getSourceFile());
          }
          // A pack can declare the contract beside the function that the name means.
          const named = use.symbol?.valueDeclaration;
          if (named) names.set(named, names.get(declaration)!);
        }
      } catch (e) {
        fail(use.node, (e as Error).message);
      }
    }
    if (type) {
      if (
        !declaration ||
        !(
          ts.isClassDeclaration(declaration) ||
          ts.isInterfaceDeclaration(declaration) ||
          ts.isTypeAliasDeclaration(declaration)
        )
      )
        fail(node, typeImport);
      return typeOf(declaration);
    }
    const name = declaration && names.get(declaration);
    stableArrow(node, declaration);
    if (!name)
      // `typeof limit` as a type only reads the type.
      return declaration &&
        (constants.has(declaration) ||
          inTypeQuery(node) ||
          parse ||
          (!projected &&
            use.node === node &&
            sources.includes(declaration.getSourceFile()) &&
            moduleScalar(declaration, checker, safeSetter)))
        ? undefined
        : fail(
            use.node,
            moduleValue(use.node.getText(), declaration, true, checker, constants, running, closedRegexImports),
          );
    if (use.node !== node) names.set(use.node as ts.PropertyAccessExpression, name);
  }
  // With `contractsOnly`, the functions with a contract and all that they name, directly or not. The others are code that
  // this check does not read, like one that it cannot, so no proof can depend on them.
  const wanted = new Set<string>();
  const isLeftOut = (name: string) => contractsOnly && !wanted.has(name);
  if (contractsOnly) {
    const bodies = new Map<string, ts.Node[]>();
    const parts = (node: ts.Node) =>
      ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) ? readParts(node) : [node];
    for (const item of sources.flatMap((file) => [...declarations(file)])) {
      const node = ts.isVariableDeclaration(item) ? item.initializer! : item;
      const name = names.get(item as ts.Declaration);
      if (name) bodies.set(name, [...(bodies.get(name) ?? []), ...parts(node)]);
      if (name && !optional(node)) wanted.add(name);
    }
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (ts.isPropertyAccessExpression(node)) {
        const name = helper(node);
        if (name) wanted.add(name);
      }
      if (!ts.isIdentifier(node)) return;
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      for (const d of target?.declarations ?? []) if (names.has(d)) wanted.add(names.get(d)!);
    };
    for (const name of wanted) bodies.get(name)?.forEach(visit);
  }
  const objectInputs = new Map<ts.Node, Map<number, ts.Type>>();
  const writes = new ObjectWrites(sources, checker, names, projected, isLeftOut);
  const used = (file: ts.SourceFile) =>
    sources.includes(file)
      ? declarations(file)
      : [...externals.values()].map((e) => e.declaration).filter((d) => d.getSourceFile() === file);
  for (const file of files)
    for (const item of used(file)) {
      const external = externals.get(item);
      if (statementsOnly && (ts.isVariableDeclaration(item) || ts.isFunctionDeclaration(item))) continue;
      attempt(() => {
        if (isEntryDeclaration(item)) return;
        const node = ts.isVariableDeclaration(item) ? item.initializer : item;
        if (inertArrowBinding(item) || (ts.isFunctionDeclaration(node) && node.name))
          owner = names.get(functionBinding(node as CheckedFunction));
        if (!external && owner && isLeftOut(owner)) {
          unsupported.add(owner);
          return;
        }
        const component =
          ts.isFunctionDeclaration(node) ||
          ts.isArrowFunction(node) ||
          (ts.isClassDeclaration(node) && !contractClass(node));
        const trusts = !external && !!trustedBody(node);
        const jsx = component && !trusts && findJsx(node);
        let factory: string | undefined;
        if (jsx) {
          if (contracted(node, checker) || (ts.isClassDeclaration(node) && hasContractTag(node)))
            factory = jsxFactory(node, jsx, checker, options);
          else {
            components.push(node);
            return;
          }
        }
        const distrust = untrusted.get(topLevel(node));
        // An import from a package has no effect but the names it brings.
        const typesOnly = !!library && loadsNothing(node, library.verbatim);
        const relative = ts.isImportDeclaration(node) && relativePath(moduleSpecifier(node)?.text ?? '');
        if (
          distrust &&
          (owner !== undefined ||
            relative ||
            ts.isExportDeclaration(node) ||
            // A name there runs no code, and what uses it leads to its declaration.
            (ts.isExportAssignment(node) && !(contractsOnly && ts.isIdentifier(node.expression))))
        ) {
          const name = ts.isVariableDeclaration(item) ? item.name : ts.isFunctionDeclaration(node) && node.name;
          const problem = distrust(name ? name.getText() : 'this statement', name || node);
          if (owner !== undefined && distrust.last) unknownTypes.set(owner, problem);
          else {
            // Each overload is a declaration of the same function.
            if (owner === undefined || !unsupported.has(owner)) diagnostics.push(problem);
            if (owner === undefined) fatal ??= problem;
            else unsupported.add(owner);
            return;
          }
        }
        if (ts.isExportAssignment(node) && !node.isExportEquals && !isNative(file) && table(node)) return;
        if (functionStringStore(node, checker)) return;
        // `export default f` only names a declaration or an import of this file. A global could be a getter.
        if (
          ts.isExportAssignment(node) &&
          !node.isExportEquals &&
          !isNative(file) &&
          ts.isIdentifier(node.expression) &&
          checker.getSymbolAtLocation(node.expression)?.declarations?.some((d) => d.getSourceFile() === file)
        )
          return;
        if (
          !projected &&
          ts.isFunctionDeclaration(node) &&
          providerSetter(node, checker) &&
          !statesContract(node, checker)
        ) {
          unsupported.add(owner!);
          unread.add(file);
          skipped++;
          return;
        }
        // A local mixin is checked as part of the class projection. It has no scalar call signature.
        if (!external && owner && ts.isArrowFunction(node) && localFieldMixin(node) && !statesContract(node, checker)) {
          unsupported.add(owner);
          unread.add(file);
          skipped++;
          return;
        }
        const unstable = !projected && unstableArrow(item, checker);
        if (unstable) {
          if (statesContract(node, checker)) fail((item as ts.VariableDeclaration).name, unstable);
          // Without a contract it is a variable like any other, so only the code that reads it has a problem.
          unsupported.add(owner!);
          unread.add(file);
          skipped++;
          return;
        }
        if (inertArrowBinding(item) && !arrowBinding(item)) {
          const given = constantType(item.initializer, checker);
          if (!given) fail(item, 'Unsupported top-level arrow declaration');
          const { problem, type } = given;
          if (problem)
            fail(
              type,
              `The checker cannot read the types of ${item.name.text} from the type of the constant, because ${problem}. Write the types on the function instead, ${item.type ? 'as in const f = (x: number): number => x' : 'with @param and @returns'}`,
            );
        }
        if (ts.isTypeAliasDeclaration(node) && refinement(file, node.name.text)) {
          aliases.push(node);
          return;
        }
        if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && !isNative(file))) {
          // Without a module it only lists exports of this file.
          const specifier = moduleSpecifier(node);
          if (!specifier) return;
          const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
          // Only the types of the file matter, and TypeScript has found those.
          if (typesOnly && specifier.text !== '@verifyscript/core' && !(target && isNative(target))) return;
          const bare = ts.isImportDeclaration(node) && !node.importClause;
          const unnamed = 'An import without a name is unsupported, because it only runs the code of the module';
          if (
            bare &&
            !isNative(file) &&
            describesAsset(file, specifier.text, checker.getSymbolAtLocation(specifier)?.declarations)
          )
            return;
          if (bare && (!target || isNative(file))) fail(node, unnamed);
          // TypeScript has reported it.
          if (statementsOnly && !target) return;
          checkModule(node, sources, checker, library);
          // The code of the module is part of this check, so it cannot replace a built-in object unseen.
          owner = '';
          if (bare && (!target || target.isDeclarationFile || !sources.includes(target))) fail(node, unnamed);
          return;
        }
        // The isolated method checker verifies these classes in a separate pass.
        if (contractClass(node) && !isNative(file)) {
          classes = true;
          unread.add(file);
          return;
        }
        if (inert(node)) owner = '';
        if (isNative(file)) {
          if (recordDeclaration(node, checker) || plainAlias(node, checker)) return checkNames(node);
        } else if (!external) {
          // A type is read where a function uses it, and a declaration without a value runs no code.
          if (
            ts.isInterfaceDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            ts.isEmptyStatement(node) ||
            (ts.canHaveModifiers(node) && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword))
          )
            return;
          if (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node)) {
            unread.add(file);
            owner = '';
            // Keep the file in unread so its effects still invalidate assumptions in checked code.
            if (
              (initialized.has(node) ||
                ts.isEnumDeclaration(node) ||
                ts.isIfStatement(node) ||
                ts.isIterationStatement(node, false)) &&
              !contracted(node, checker)
            )
              return;
            if (ts.isExportAssignment(node) && createsFunction(node.expression)) skipped++;
            // There is nothing to add a contract to.
            if (
              ts.isClassDeclaration(node) &&
              !hasContractTag(node) &&
              !node.members.some((m) => ts.isMethodDeclaration(m) || ts.isAccessor(m))
            ) {
              if (!contractsOnly) skipped++;
              return;
            }
            if (optional(node)) return;
          }
        }
        // The signature of the implementation is the one that is checked.
        if (!isNative(file) && implementation(node)) return;
        if (ts.isFunctionDeclaration(node) && !node.name && optional(node)) {
          unread.add(file);
          skipped++;
          return;
        }
        if (
          (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node)) ||
          (ts.isFunctionDeclaration(node) && !node.name) ||
          !node.body ||
          (node.asteriskToken && ((!isAsync(node) && !node.type) || isNative(file) || !!external)) ||
          (!external &&
            node.modifiers?.some(
              (m) =>
                m.kind !== ts.SyntaxKind.ExportKeyword &&
                m.kind !== ts.SyntaxKind.DefaultKeyword &&
                !(m.kind === ts.SyntaxKind.AsyncKeyword && !isNative(file)),
            ))
        ) {
          if (ts.isExportAssignment(node) && !isNative(file)) {
            const reason = mutableHelpers(node, checker);
            if (reason) fail(node, reason);
          }
          return fail(node, unsupportedStatement(node, isNative(file)));
        }
        if (!external) checkOverloads(node, checker);
        if (
          !external &&
          !isNative(file) &&
          (ts.isFunctionDeclaration(node)
            ? classCaller(node) || instanceCaller(node) || scalarClassCaller(node, checker)
            : getterCaller(topLevel(node)))
        ) {
          classes = true;
          unread.add(file);
          return;
        }
        const name = names.get(functionBinding(node))!;
        if (signatures.has(name)) fail(node, 'Duplicate function');
        owner = name;
        if (trusts) {
          assumed.add(name);
          checkTrusted(node, checker, library);
        }
        const settled =
          isAsync(node) && !isGenerator(node) && !trusts && !external && node.type && resultAnnotation(node, checker);
        const record = settled && (ts.isTypeLiteralNode(settled) ? settled : namedResult(settled, checker));
        const freshRecord =
          !!record &&
          !!fulfilled(returnType(node, checker), checker) &&
          record.members.length > 0 &&
          record.members.every(
            (p) =>
              ts.isPropertySignature(p) &&
              !p.questionToken &&
              p.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) &&
              p.type &&
              [
                ts.SyntaxKind.StringKeyword,
                ts.SyntaxKind.BooleanKeyword,
                ts.SyntaxKind.NumberKeyword,
                ts.SyntaxKind.BigIntKeyword,
              ].includes(p.type.kind),
          ) &&
          returnsLiterals(node, (o) =>
            o.properties.every(
              (p) =>
                (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
                ts.isIdentifier(p.name) &&
                p.name.text !== 'then' &&
                p.name.text !== '__proto__',
            ),
          );
        if (isGenerator(node) || isAsync(node) || givesPromise(node))
          checkAsync(node, checker, trusts || !!external, undefined, false, freshRecord);
        const trusted = external?.trusted ?? (trusts ? trustedDeclaration(node, name) : undefined);
        const objects: Libraries = new Map();
        const records: NonNullable<Fn['records']> = [];
        const params: Param[] = [];
        let changedMap: string | undefined;
        const functions: NonNullable<Fn['functions']> = {};
        let callback: string | undefined;
        const callbackContract = callbacks.get(node.parameters[0]);
        const callbackContext = ts.isFunctionDeclaration(node) ? genericStep(node, checker) : undefined;
        const throwing = !external && !trusted && !proofOnly(node) && throwingHelper(node, checker);
        const uncallable =
          !external &&
          !proofOnly(node) &&
          ((throwing && !contracted(node, checker)) || node.parameters.some((p) => takesNever(p, checker)));
        if (uncallable && contracted(node, checker))
          fail(
            node,
            'A function with a parameter of type never cannot have a contract, because no value has that type',
          );
        if (
          node.typeParameters &&
          !callbackContext &&
          node.parameters.some((p) => increasingCallback(p.type, checker, true))
        )
          fail(node, 'Expected a generic step with one opaque context');
        const numericRows = (type: ts.TypeNode | undefined) => {
          const outer = arrayType(type, checker);
          return outer?.readonly && arrayType(outer.element, checker)?.element.kind === ts.SyntaxKind.NumberKeyword;
        };
        const array = (written: ts.TypeNode | undefined, plain?: 'parameter') => {
          const type = presentType(written, checker);
          return (
            // A fresh array result may be mutable too. Keep the shape test
            // for arrays of objects specific to parameters.
            !!arraySort(type, checker, float64Policy, 'parameter') ||
            !!arrayKinds(written, checker) ||
            (!!plain && !!elementsShape(type, checker, float64Policy)) ||
            (!!written && !!arrayUnion(written, checker.getTypeFromTypeNode(written), checker, float64Policy))
          );
        };
        const approves = library?.approves ?? (() => true);
        // A pack describes its own type and the standard library's, not one of
        // the same name that the project declares, even in a `.d.ts` file.
        const libraryOf = (type: ts.TypeNode | undefined) => {
          if (!type) return;
          const actual = checker.getTypeFromTypeNode(type);
          if (actual.isUnion() && platformBuffer(actual)) return libs.get('ArrayBuffer');
          const symbol = actual.getSymbol();
          if (
            symbol?.name === 'ZonedDateTime' &&
            symbol.declarations?.some(
              (d) =>
                builtIn(d) &&
                ts.isInterfaceDeclaration(d) &&
                ts.isModuleBlock(d.parent) &&
                ts.isModuleDeclaration(d.parent.parent) &&
                d.parent.parent.name.getText() === 'Temporal',
            ) &&
            !foreign(symbol.declarations, libs, checker)
          )
            return libs.get('TemporalZonedDateTime');
          const view = viewOf(actual);
          if (view) return libs.get(view);
          // NodeListOf<T> refines the item type. Its length is still the NodeList input.
          if (
            ts.isTypeReferenceNode(type) &&
            ts.isIdentifier(type.typeName) &&
            type.typeName.text === 'NodeListOf' &&
            checker.getSymbolAtLocation(type.typeName)?.declarations?.every((d) => builtIn(d)) &&
            libs.has('NodeList') &&
            packOf(libs.get('NodeList')!.file) === 'dom'
          )
            return libs.get('NodeList');
          return ts.isTypeReferenceNode(type) &&
            ts.isIdentifier(type.typeName) &&
            !type.typeArguments &&
            !foreign(checker.getSymbolAtLocation(type.typeName)?.declarations, libs, checker)
            ? libs.get(type.typeName.text)
            : undefined;
        };
        const identity =
          !external && !trusted && !proofOnly(node) && !isAsync(node) && !uncallable
            ? identityMaps(node, checker)
            : undefined;
        const general = numericDefaults(
          node,
          checker,
          float64,
          // A library cannot know the mode of this run, and no check reads trusted code, so a plain number is any number.
          trusted
            ? true
            : forceMixed === 'arrays' || forceMixed === 'results'
              ? !!identity?.maps.size ||
                (!declaredName(name).includes('$') &&
                  (node.parameters.some((p) => {
                    const type = parameterType(p, checker);
                    const present = presentType(type, checker);
                    return (
                      // String lengths and positions are integer indices too.
                      (forceMixed === 'results' && type?.kind === ts.SyntaxKind.StringKeyword) ||
                      lengthInput(p, checker) ||
                      array(type, 'parameter') ||
                      numericRows(type) ||
                      !!rowShape(present, checker, float64Policy) ||
                      // The fields and calls of a pack can have integers.
                      !!libraryOf(type) ||
                      viewLengthInput(p, checker) ||
                      !!viewInput(p, checker) ||
                      readsFieldArray(p, type, checker) ||
                      ((present !== type || checker.isOptionalParameter(p)) && collectionParameter(present, checker))
                    );
                  }) ||
                    array(resultType(node, checker)) ||
                    !!pairShape(presentType(resultType(node, checker), checker), checker, float64Policy, true) ||
                    (forceMixed === 'results' &&
                      (givesArrays(node, checker) || givesNamedObject(node, checker) || infersLoops(node, checker)))))
              : forceMixed,
        );
        const ranged = general.floating ? rangedParameters(node, checker) : [];
        const numericPolicy: Policy = ranged.length ? { ...general, mixed: true, defaultSort: 'number' } : general;
        let opaqueAsync: ReturnType<typeof opaqueAsyncInput>;
        const rowInputs: string[] = [];
        const taken = new Set<string>();
        const firstOrder = (at: ts.Node, what: string) => {
          if (
            proofOnly(node) ||
            callbackContext ||
            callbackContract ||
            node.parameters.some((p) => increasingCallback(p.type, checker, !!callbackContext))
          )
            fail(at, `${what} are supported only on parameters of first-order executable functions`);
        };
        const constantDefault = (value: ts.Expression): boolean =>
          ts.isObjectLiteralExpression(value)
            ? value.properties.every((p) => ts.isPropertyAssignment(p) && constantDefault(p.initializer))
            : closed(value, checker, constants, true);
        const fixed = (param: ts.ParameterDeclaration, what: string) => {
          if (param.initializer) fail(param, what + ' cannot have a default. Compare it with undefined in the body');
          if (isAsync(node))
            fail(param, what + ' is unsupported in an async function, which can wait while other code changes it');
          const symbol = checker.getSymbolAtLocation(param.name);
          assignments(node, (name) => {
            if (checker.getSymbolAtLocation(name) === symbol && name !== param.name)
              fail(name, what + ' cannot be assigned. Store the new value in a local');
          });
        };
        const setter =
          !projected && !external && !trusted && !isAsync(node) && !proofOnly(node) && constructorStore(node, checker);
        const lookup = !external && !trusted && !isAsync(node) && !proofOnly(node) && indexedProjection(node, checker);
        const interfaceStore =
          !external && !trusted && !isAsync(node) && !proofOnly(node) && isolatedSetter(node, checker);
        // Its parameters have no meaning, and its body never runs.
        for (const param of uncallable ? [] : node.parameters) {
          if (isDestructured(param)) {
            firstOrder(param, ts.isArrayBindingPattern(param.name) ? 'Tuple patterns' : 'Object patterns');
            const { name, initializer } = param;
            const type = parameterType(param, checker);
            refuseSchemaPattern(type, name, checker);
            let shape: Shape;
            if (ts.isArrayBindingPattern(name)) {
              const tuple = pairShape(type, checker, numericPolicy);
              if (
                !tuple ||
                initializer ||
                param.dotDotDotToken ||
                param.questionToken ||
                name.elements.length > tuple.length
              )
                fail(param, 'An array pattern needs a required fixed-length tuple parameter without a default');
              for (const part of name.elements)
                if (
                  !ts.isOmittedExpression(part) &&
                  (part.initializer || part.dotDotDotToken || !ts.isIdentifier(part.name))
                )
                  fail(part, 'Use plain names without defaults or rest for a tuple parameter');
              shape = tuple;
            } else {
              const bound = patternShape(name, type, checker, numericPolicy);
              shape = (trusted ? packageRecord(param, type, checker, numericPolicy) : undefined) ?? bound;
              const elements = (pattern: ts.ObjectBindingPattern): ts.Expression[] =>
                pattern.elements.flatMap((e) =>
                  ts.isObjectBindingPattern(e.name) ? elements(e.name) : (e.initializer ?? []),
                );
              for (const value of [...elements(name), ...(initializer ? [initializer] : [])])
                if (
                  !(
                    ts.isBindingElement(value.parent) &&
                    ts.isArrayLiteralExpression(value) &&
                    value.elements.every(ts.isStringLiteralLike)
                  ) &&
                  !constantDefault(value)
                )
                  fail(value, 'Defaults of a destructured parameter must be constant');
            }
            const key = parameterKey(param);
            records.push({ name: key, sort: shape });
            for (const text of [key, ...boundNames(name).map((id) => id.text)]) {
              if (taken.has(text)) fail(param, 'Duplicate parameter');
              taken.add(text);
            }
            params.push(...patternInputs(name, shape, key));
            continue;
          }
          const id = parameterName(param, true).text;
          if (param.dotDotDotToken) {
            firstOrder(param, 'Rest parameters');
            // Rest collects the supplied iterators into a dense list. It does
            // not advance them. Keep each iterator opaque.
            const listType = checker.getTypeAtLocation(param);
            const item =
              checker.isArrayType(listType) && checker.getIndexTypeOfType(listType, ts.IndexKind.Number)?.getSymbol();
            if (!external && !trusted && item && item.name === 'Iterator' && builtIn(item.declarations?.[0])) {
              params.push({ name: id, sort: 'unknown[]' });
              continue;
            }
            const rows =
              !external &&
              ts.isFunctionDeclaration(node) &&
              ts.isSourceFile(node.parent) &&
              !isAsync(node) &&
              !proofOnly(node) &&
              (rowShape(parameterType(param, checker), checker, numericPolicy, true) ??
                elementsShape(parameterType(param, checker), checker, numericPolicy));
            if (!rows || !rows.every((f) => typeof f.sort === 'string' && !f.nil && !f.array && !f.when)) {
              const sort = external ? 'unknown' : parameterSort(param, checker, general, true);
              if (!isArray(sort)) fail(param, 'A rest parameter must be an array of scalars, as in ...xs: number[]');
            }
          }
          const objectDefault = objectLiteralDefault(param, checker, constants);
          if (param.initializer) {
            firstOrder(param, 'Defaults');
            const earlier = node.parameters.slice(0, node.parameters.indexOf(param));
            const empty =
              ts.isArrayLiteralExpression(param.initializer) &&
              !param.initializer.elements.length &&
              checker.isArrayType(checker.getTypeAtLocation(param)) &&
              !!arraySort(parameterType(param, checker), checker, general, 'parameter');
            if (
              !empty &&
              (external || !unreadParameter(param, checker)) &&
              (objectDefault
                ? !constantDefault(objectDefault)
                : !stringDefault(param.initializer, checker) &&
                  !emptyMap(param, checker) &&
                  !literalCast(param, checker) &&
                  !closed(param.initializer, checker, constants, true, earlier) &&
                  !defaultCall(param.initializer, checker, earlier))
            )
              fail(
                param.initializer,
                'Parameter defaults must be closed constant expressions or use supported Math and Number calls. They can read the parameters before them',
              );
          }
          if (taken.has(id)) fail(param, 'Duplicate parameter');
          taken.add(id);
          const type = parameterType(param, checker);
          if (
            param.questionToken &&
            (callbackContext || callbacks.has(param) || increasingCallback(param.type, checker, !!callbackContext))
          )
            fail(param, onlyScalars);
          if (setter) {
            params.push({ name: id, sort: identitySort });
            continue;
          }
          const mapValue = identity?.maps.get(param);
          if (mapValue) {
            firstOrder(param, 'Object maps');
            const sort: Shape = [
              { name: 'key', sort: identitySort },
              { name: 'value', sort: mapValue === 'number' ? numericPolicy.defaultSort : mapValue },
            ];
            records.push({ name: id, sort, array: true, map: true });
            params.push(...arrayInputs(id, { sort }));
            continue;
          }
          if (identity?.identities.has(checker.getTypeAtLocation(param))) {
            firstOrder(param, 'Object identities');
            if (param.initializer || checker.isOptionalParameter(param))
              fail(param, 'An object identity needs a required parameter');
            params.push({ name: id, sort: identitySort });
            continue;
          }
          if (callbackContext && param === node.parameters[2]) continue;
          if (callbacks.has(param) || increasingCallback(param.type, checker, !!callbackContext)) {
            if (
              trusted ||
              ts.isArrowFunction(node) ||
              node.modifiers?.length ||
              proofOnly(node) ||
              param !== node.parameters[0]
            )
              fail(
                param,
                (callbackContext ? 'GrowingStep' : 'IncreasingBigInt') +
                  ' must be the first parameter of a private executable function',
              );
            callback = id;
            continue;
          }
          if (!external && !trusted && isAsync(node)) {
            const uses = opaqueAsyncInput(param, checker);
            if (uses) {
              firstOrder(param, 'Async inputs');
              opaqueAsync = uses;
              continue;
            }
          }
          if (
            !external &&
            !trusted &&
            param.type &&
            ts.isConstructorTypeNode(param.type) &&
            dynamicConstruction(node, checker)
          ) {
            params.push({ name: id, sort: 'unknown' });
            continue;
          }
          if (!external && unreadParameter(param, checker)) {
            firstOrder(param, 'Function parameters');
            continue;
          }
          if (interfaceStore && interfaceStore.receiver === param) {
            firstOrder(param, 'Setter receivers');
            continue;
          }
          if (lookup && lookup.key === param) {
            firstOrder(param, 'Generic lookup keys');
            params.push({ name: id, sort: 'unknown', refinement: 'number|string|symbol' });
            continue;
          }
          if (!external && !trusted && dictionaryPresence(param, checker)) {
            firstOrder(param, 'Dictionary unions');
            params.push({ name: id, sort: 'unknown' });
            continue;
          }
          if (!trusted && !external && !param.questionToken && !param.initializer) {
            const data = functionFields(param, type, checker);
            const shape = data && recordShape(data, checker, numericPolicy, reading());
            if (shape?.length && shape.every((field) => typeof field.sort === 'string' && isScalar(field.sort))) {
              firstOrder(param, 'Function properties');
              fixed(param, 'A function with inspected properties');
              records.push({ name: id, sort: shape });
              params.push(...inputsOf(id, shape));
              continue;
            }
            const value = checker.getTypeAtLocation(param);
            const symbol = value.getSymbol();
            if (
              (symbol?.name === 'Function' && symbol.declarations?.every(builtIn)) ||
              (value.flags & ts.TypeFlags.Object && value.getCallSignatures().length && !value.getProperties().length)
            ) {
              const keys = readKeys(param.name, checker);
              const fields: Shape = [];
              if (keys.has('name')) fields.push({ name: 'name', sort: 'string' });
              if (keys.has('length')) fields.push({ name: 'length', sort: 'float64' });
              if (fields.length) {
                firstOrder(param, 'Function properties');
                fixed(param, 'A function with inspected properties');
                records.push({ name: id, sort: fields });
                params.push(...inputsOf(id, fields));
                continue;
              }
            }
          }
          const called = trusted
            ? undefined
            : (promiseType(param, checker, general) ??
              asyncIterableType(param, checker, general) ??
              functionType(param, checker, general));
          if (called) {
            firstOrder(param, 'Function parameters');
            if (called.nullable) {
              fixed(param, 'A nullable callback');
              if (called.second) fail(param, 'A nullable callback cannot return a pair');
              params.push({ name: id, sort: 'unknown' });
            }
            functions[id] = called;
            continue;
          }
          if (
            !trusted &&
            !external &&
            numericPolicy.mixed &&
            numericPolicy.defaultSort === 'float64' &&
            numericRows(type) &&
            checkRows(param, checker)
          ) {
            firstOrder(param, 'Nested numeric arrays');
            if (isAsync(node)) fail(param, 'A matrix needs a synchronous function');
            rowInputs.push(id);
            params.push({ name: id, sort: 'number[]' });
            continue;
          }
          if (!external && !trusted && !uncallable && writes.hasViewRecord(node, param)) continue;
          const keyed =
            !trusted &&
            !external &&
            !isAsync(node) &&
            !proofOnly(node) &&
            !param.initializer &&
            !checker.isOptionalParameter(param) &&
            symbolInputs(param, type, checker, constants, numericPolicy.defaultSort);
          if (keyed) {
            firstOrder(param, 'Symbol fields');
            records.push({ name: id, sort: keyed });
            params.push(...inputsOf(id, keyed));
            continue;
          }
          const given = checker.getTypeAtLocation(param);
          if (
            !external &&
            !trusted &&
            !param.initializer &&
            !param.dotDotDotToken &&
            nodeClass(checker.getNonNullableType(given), 'Agent')
          ) {
            params.push({ name: id, sort: nullable(identitySort, nilOf(given)) });
            continue;
          }
          if (
            !external &&
            !trusted &&
            !param.initializer &&
            !param.dotDotDotToken &&
            (opaquePlatformInput(given) || (!isAsync(node) && promiseValue(given, checker)))
          ) {
            params.push({ name: id, sort: 'unknown' });
            continue;
          }
          if (!external && !trusted && numericPolicy.mixed && viewLengthInput(param, checker)) {
            firstOrder(param, 'Typed array unions');
            fixed(param, 'A typed array union');
            const nil = nilOf(given);
            if (nil.null || nil.undefined) {
              const sort = nullable('boolean', nil) as Nullable;
              params.push(
                { name: presenceOf(id), sort, object: true },
                { name: id, sort: 'number[]', typed: true, when: whenThere(presenceOf(id), sort) },
              );
            } else params.push({ name: id, sort: 'number[]', typed: true });
            continue;
          }
          if (!trusted && !external && type && ts.isUnionTypeNode(type) && !param.initializer && !param.questionToken) {
            const alternatives = type.types.filter(
              (t) => !(checker.getTypeFromTypeNode(t).flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
            );
            if (alternatives.length > 1 && alternatives.every((t) => arrayLikeShape(t, checker, numericPolicy))) {
              firstOrder(param, 'ArrayLike unions');
              const shape = arrayLikeShape(alternatives[0], checker, numericPolicy)!;
              const nil = nilOf(given);
              const record = {
                sort: shape,
                ...((nil.null || nil.undefined) && { nil: nullable('boolean', nil) as Nullable }),
              };
              records.push({ name: id, ...record });
              params.push(...objectLeaves(id, record));
              continue;
            }
          }
          const union = scalarUnion(given, undefined, true);
          if (!projected && !external && !trusted && union?.split('|').includes('object')) {
            const inputs = objectInputs.get(node) ?? new Map<number, ts.Type>();
            inputs.set(node.parameters.indexOf(param), given);
            objectInputs.set(node, inputs);
          }
          if ((external || trusted) && union?.split('|').includes('Function'))
            fail(param, 'it takes a function, and nothing shows what a call of that function changes');
          if (external && union?.split('|').some((kind) => kind === 'object' || kind === 'RegExp'))
            fail(param, 'it takes an object, and its declaration does not show that it leaves the object unchanged');
          const dated = hasDate(given);
          if (dated && external)
            fail(param, 'it takes a Date, and its declaration does not show that it leaves the Date unchanged');
          const length = !external && !trusted && !isAsync(node) && numericPolicy.mixed && lengthInput(param, checker);
          if (length) {
            if (length === 'string|Array') {
              firstOrder(param, 'Parameters that can be a string or an array');
              fixed(param, 'A parameter that can be a string or an array');
              params.push({ name: id, sort: 'unknown', refinement: length });
              continue;
            }
            const sort: Shape = [];
            records.push({ name: id, sort, array: true });
            params.push(...arrayInputs(id, { sort }));
            continue;
          }
          const viewArray =
            !external && !trusted && !isAsync(node) && (numericPolicy.mixed || !numericPolicy.floating)
              ? viewInput(param, checker, numericPolicy.mixed)
              : undefined;
          if (viewArray) {
            const plain = numericPolicy.defaultSort === 'float64' ? 'float64[]' : 'number[]';
            params.push({ name: id, sort: viewArray.refinement ? 'number[]' : plain, ...viewArray, typed: true });
            continue;
          }
          // A browser object can also be null.
          const orNull = !(given.flags & ts.TypeFlags.Any) && nilOf(given).null && !nilOf(given).undefined;
          const present =
            orNull && !external && !trusted && !param.initializer ? libraryOf(presentType(type, checker)) : undefined;
          const element = present && packOf(present.file) === 'dom' ? present : undefined;
          const library = dated ? undefined : (element ?? libraryOf(type));
          if (float64 && !numericPolicy.mixed && library)
            fail(param, 'Library object parameters are unsupported in float64 mode');
          if (library && isAsync(node))
            fail(param, `Other code can change ${id} while an async function waits. Pass the values that it needs`);
          if (library?.intrinsics) fail(param, 'Static intrinsic objects cannot be parameters');
          const described =
            external || trusted || library ? undefined : packageParameter(param, node, checker, approves);
          if (described) {
            firstOrder(param, 'Objects of a class of a package');
            if (isAsync(node))
              fail(param, `Other code can change ${id} while an async function waits. Pass the values that it needs`);
            if (float64 && !numericPolicy.mixed)
              fail(param, 'Library object parameters are unsupported in float64 mode');
            objects.set(id, described);
            continue;
          }
          const keys = () => readKeys(param.name, checker);
          const part = library || dated || trusted ? undefined : schemaPart(type, checker, numericPolicy);
          // RequestInit is a dictionary, so a missing method reads as undefined.
          const requestOptions: Shape | undefined =
            !external &&
            !trusted &&
            !isAsync(node) &&
            !numericPolicy.changes &&
            type &&
            ts.isTypeReferenceNode(type) &&
            ts.isIdentifier(type.typeName) &&
            type.typeName.text === 'RequestInit' &&
            checker.getSymbolAtLocation(type.typeName)?.declarations?.every((d) => builtIn(d)) &&
            libs.has('Request') &&
            packOf(libs.get('Request')!.file) === 'dom'
              ? [{ name: 'method', sort: nullable('string', { null: false, undefined: true }), optional: true }]
              : undefined;
          const ofSchema = typeof part?.sort === 'string' ? undefined : part?.sort;
          const shape =
            library || dated || isRegExp(given) || part?.array
              ? undefined
              : trusted
                ? packageRecord(param, type, checker, numericPolicy)
                : (requestOptions ??
                  ofSchema ??
                  arrayLikeShape(type, checker, numericPolicy) ??
                  pairShape(type, checker, numericPolicy) ??
                  taggedShape(type, checker, numericPolicy, false, { ...reading(), opaqueArrays: true }, true) ??
                  recordShape(type, checker, numericPolicy, {
                    ...reading(keys),
                    arrays: true,
                    ...withUnions(checker, numericPolicy),
                  }));
          // The checker does not know the type of a library object.
          const omitted =
            !param.initializer &&
            (checker.isOptionalParameter(param) || (!(given.flags & ts.TypeFlags.Any) && nilOf(given).undefined));
          const nil = given.flags & ts.TypeFlags.Any ? { null: false, undefined: false } : nilOf(given);
          nil.undefined = omitted;
          const missing = (nil.null || nil.undefined) && !library && !dated && !trusted;
          const array = missing ? presentType(type, checker) : type;
          const list = missing ? schemaPart(array, checker, numericPolicy) : part;
          const checked = !external && !trusted && !callback && !proofOnly(node);
          const store =
            checked &&
            !isAsync(node) &&
            !isGenerator(node) &&
            !library &&
            !shape &&
            !missing &&
            mapStoreParameter(param, checker, general);
          if (store) {
            changedMap = id;
            params.push({ name: id, sort: store });
            continue;
          }
          const rangedInput = checked && !library && !shape ? rangedSet(array, checker, general) : undefined;
          const map =
            library || shape
              ? undefined
              : ((checked && array ? membershipMap(param, array, checker) : undefined) ??
                mapShape(
                  array,
                  checker,
                  numericPolicy,
                  checked,
                  trusted ? undefined : (value) => valueShape(value, checker, numericPolicy),
                ));
          const each = !library && !shape && !trusted && arrayType(array, checker)?.element;
          const sizes: Shape | undefined =
            each && (mapShape(each, checker, numericPolicy) || setSort(each, checker, numericPolicy))
              ? [{ name: 'size', sort: 'number', refinement: 'NonNegativeInteger' }]
              : checked
                ? rowShape(array, checker, numericPolicy, false, !missing)
                : undefined;
          const elements =
            library || shape
              ? undefined
              : (map ??
                sizes ??
                (trusted
                  ? packageElements(param, type, checker, numericPolicy)
                  : list?.array
                    ? typeof list.sort === 'string'
                      ? undefined
                      : list.sort
                    : elementsShape(array, checker, numericPolicy, () => lengthsRead(node, checker))));
          const maybe =
            missing && !union
              ? (nullableSchema(array, checker, numericPolicy) ??
                arrayLikeShape(array, checker, numericPolicy) ??
                pairShape(array, checker, numericPolicy) ??
                presentRecordShape(array, checker, numericPolicy, {
                  ...reading(keys),
                  arrays: true,
                  ...withUnions(checker, numericPolicy),
                }) ??
                taggedShape(type, checker, numericPolicy, true))
              : undefined;
          if (emptyMap(param, checker) && (!map || !checked || missing))
            fail(param, 'An empty Map default needs a required ReadonlyMap type');
          if (objectDefault && (!shape || trusted))
            fail(
              objectDefault,
              'Only a parameter that is one object with known fields can have an object as its default',
            );
          if (omitted && trusted && shape)
            fail(param, 'it takes an object that can be undefined, which only a checked function can take');
          if (omitted && !maybe && (shape || (elements && trusted) || library)) fail(param, onlyScalars);
          const optionalSort =
            missing && !shape && !elements && !maybe
              ? list?.array
                ? arraysOf(id, list.sort)[0]!.sort
                : (rangedInput?.sort ??
                  setSort(array, checker, general) ??
                  arraySort(array, checker, general, 'parameter'))
              : undefined;
          const sort = nullable('boolean', nil) as Nullable;
          const behind = missing && (elements || optionalSort) ? { when: whenThere(presenceOf(id), sort) } : {};
          if (missing && (elements || optionalSort)) {
            firstOrder(param, 'Arrays, Maps and Sets that can be null or undefined');
            params.push({ name: presenceOf(id), sort, object: true });
          }
          if (maybe) {
            firstOrder(param, 'Objects that can be null or undefined');
            records.push({ name: id, sort: maybe, nil: sort });
            params.push(...objectLeaves(id, { sort: maybe, nil: sort }));
          } else if (shape) {
            const addGuard = (declaration: ts.FunctionDeclaration) => {
              const guard = packageGuard(declaration, checker);
              if (!guard || guard.given !== given) return;
              for (const key of guard.fields.keys()) {
                if (shape.some((f) => f.name === key)) continue;
                const issue = shapeStore(given, key, checker);
                if (issue) fail(param, issue);
                shape.push({ name: key, sort: 'unknown', optional: true });
              }
            };
            if (external) addGuard(external.declaration);
            if (checked) {
              const symbol = checker.getSymbolAtLocation(param.name);
              for (const use of namesOf(node.getSourceFile()).get(id) ?? []) {
                const call = use.parent;
                if (
                  !ts.isCallExpression(call) ||
                  call.arguments.length !== 1 ||
                  call.arguments[0] !== use ||
                  checker.getSymbolAtLocation(use) !== symbol
                )
                  continue;
                const decl = checker.getResolvedSignature(call)?.declaration;
                if (decl && ts.isFunctionDeclaration(decl) && decl.getSourceFile().isDeclarationFile) addGuard(decl);
              }
            }
            if (checked && !isAsync(node)) extraFields(param, shape, checker);
            records.push({ name: id, sort: shape });
            params.push(...inputsOf(id, shape));
          } else if (elements) {
            if (float64 && !numericPolicy.mixed) fail(param, 'Array parameters are unsupported in float64 mode');
            records.push({
              name: id,
              sort: elements,
              array: true,
              ...(map && { map: true as const }),
              ...(missing && { nil: sort }),
            });
            for (const field of arrayInputs(id, { sort: elements })) params.push({ ...behind, ...field });
          } else if (list?.array) {
            for (const field of arraysOf(id, list.sort)) params.push({ ...behind, ...field });
          } else if (library) {
            objects.set(id, library);
            if (element) params.push({ name: id + ' !== null', sort: 'boolean' });
            params.push(...libraryInputs(id, library, numericPolicy.mixed, param));
          } else {
            const held =
              external || trusted
                ? undefined
                : objectUnion(
                    type,
                    checker,
                    numericPolicy,
                    {
                      omitted,
                      ...reading(keys),
                      ...withUnions(checker, numericPolicy),
                      besideFunction: !omitted && !param.initializer,
                    },
                    true,
                  );
            if (held) {
              const what = 'A parameter that can be a scalar or an object';
              firstOrder(param, 'Parameters that can be a scalar or an object');
              fixed(param, what);
              records.push({ name: id, ...held });
              params.push(...objectLeaves(id, held));
              continue;
            }
            // A tuple beside a scalar is opaque. In particular, a string cannot pass Array.isArray.
            if (!external && !trusted && given.isUnion()) {
              const tuples = given.types.filter((t) => checker.isTupleType(t));
              const kinds = tuples.length && scalarUnion(given, undefined, false, false, tuples);
              if (kinds) {
                firstOrder(param, 'A tuple beside a scalar');
                fixed(param, 'A tuple beside a scalar');
                params.push({ name: id, sort: 'unknown', refinement: kinds });
                continue;
              }
            }
            const either = external || trusted ? undefined : arrayUnion(type, given, checker, numericPolicy);
            if (either) {
              firstOrder(param, 'Parameters that can be a scalar or an array');
              fixed(param, 'A parameter that can be a scalar or an array');
              if (float64 && !numericPolicy.mixed) fail(param, 'Array parameters are unsupported in float64 mode');
              params.push(
                { name: id, sort: 'unknown', refinement: either.kinds },
                { name: arrayIn(id), sort: either.sort, when: whenThere(id, 'unknown') },
              );
              continue;
            }
            if (type && given.flags & ts.TypeFlags.Object) refuseOtherSchema(type, checker);
            const annotated = rangedInput?.sort ?? optionalSort ?? parameterSort(param, checker, general, true);
            if (omitted && !optionalSort && (isArray(annotated) || isCollection(annotated))) fail(param, onlyScalars);
            // The domain of NormalizedFloat is stated in binary64.
            const integer =
              ranged.includes(param) &&
              (annotated === 'float64' || annotated === 'float32') &&
              numericAnnotationName(type, checker) !== 'NormalizedFloat';
            const own = integer ? 'number' : annotated;
            // The requirement of a union without undefined makes each call pass a value.
            const passed = !!union && !!type && !omitted && !nilOf(checker.getTypeFromTypeNode(type)).undefined;
            if (own === 'unknown' && (param.initializer || external) && !passed && (external || !anyDefault(param))) {
              const what = union ? 'A union of scalar types with undefined' : 'A parameter of type unknown or any';
              fail(
                param,
                external
                  ? what + ' is unsupported in a function of a package'
                  : what + ' cannot have a default. Write x ?? value or compare it with undefined in the body',
              );
            }
            // A call would have to replace each undefined that the type parameter stands for.
            if (param.initializer && !isArray(own) && !isCollection(own) && isGeneric(sortParts(own).base))
              fail(param, 'A parameter whose type is a type parameter cannot have a default');
            if (float64 && !numericPolicy.mixed && isArray(own))
              fail(param, 'Array parameters are unsupported in float64 mode');
            const set = rangedInput?.sort ?? setSort(array, checker, general);
            params.push({
              ...behind,
              name: id,
              sort: own,
              ...(rangedInput && { refinement: rangedInput.refinement }),
              ...(set && { set: true as const }),
            });
          }
        }
        if (callbackContext && !callback) fail(node, 'Expected a GrowingStep callback');
        const signature = checker.getSignatureFromDeclaration(node);
        if (!signature) return fail(node, 'Missing function signature');
        const declared = returnType(node, checker);
        const result = isGenerator(node)
          ? checker.getTypeFromTypeNode(resultAnnotation(node, checker)!)
          : (givesPromise(node) && checker.getAwaitedType(declared)) || declared;
        // Only the heap has an identity for a typed array.
        const view =
          (viewOf(result) || nullableView(result, checker) || viewResult(result, checker)) &&
          !trusted &&
          !uncallable &&
          writes.signature(node, name, numericPolicy);
        if (view) {
          signatures.set(name, view);
          for (const part of readParts(node)) checkNames(part);
          return;
        }
        const returnsVoid = uncallable || throwing || (result.flags & ts.TypeFlags.Void) !== 0;
        const lemma = isLemma(node);
        if (trusted && proofOnly(node) && !lemma) fail(node, 'A specification cannot have @trusted');
        if (lemma && trusted) fail(node, 'A lemma cannot have @trusted. Only its proof makes it true');
        if (
          lemma &&
          (node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
            objects.size ||
            (isNative(file) ? node.type?.kind !== ts.SyntaxKind.VoidKeyword : !returnsVoid))
        )
          fail(node, 'Expected a lemma with scalar or array parameters and a void return type');
        if (returnsVoid && proofOnly(node) && !lemma) fail(node, 'Specifications require a scalar result');
        const plain = !(
          factory ||
          uncallable ||
          trusted ||
          callback ||
          proofOnly(node) ||
          (float64 && !numericPolicy.mixed)
        );
        // Nothing reads a field of a Date or a function.
        const identityResult =
          identity?.identities.has(checker.getNonNullableType(result)) ||
          (plain && !external && nodeClass(checker.getNonNullableType(result), 'AsyncLocalStorage'));
        const written = resultAnnotation(node, checker);
        const unionResult =
          plain && !external && !givesPromise(node) ? arrayUnion(written, result, checker, numericPolicy) : undefined;
        const scalarOrArray =
          unionResult?.kinds === 'string|Array' || unionResult?.kinds === 'number|Array' ? unionResult : undefined;
        const projection = plain && !external && !givesPromise(node) && projectedIdentity(node, written, checker);
        const sentinel =
          plain &&
          result.isUnion() &&
          result.types.some((t) => t.flags & ts.TypeFlags.UniqueESSymbol) &&
          result.types.every(
            (t) => t.flags & (ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.String | ts.TypeFlags.Undefined),
          );
        const resultSymbol = checker.getNonNullableType(result).getSymbol();
        const descriptor =
          !trusted &&
          !external &&
          resultSymbol?.name === 'PropertyDescriptor' &&
          resultSymbol.declarations?.every(builtIn);
        const iteratorResult =
          plain &&
          !external &&
          !trusted &&
          !givesPromise(node) &&
          result.getSymbol()?.name === 'IteratorObject' &&
          builtIn(result.getSymbol()?.declarations?.[0]);
        const whole =
          descriptor ||
          iteratorResult ||
          sentinel ||
          !!projection ||
          identityResult ||
          !!scalarOrArray ||
          !!scalarUnion(result, undefined, true);
        const resultLibrary =
          plain &&
          !external &&
          !givesPromise(node) &&
          !isGenerator(node) &&
          ['Response', 'HTMLElement'].includes(checker.getNonNullableType(result).getSymbol()?.name ?? '') &&
          libraryOf(presentType(written, checker) ?? written);
        const browserResult =
          resultLibrary &&
          packOf(resultLibrary.file) === 'dom' &&
          (resultLibrary === libs.get('Response') && !nilOf(result).null && !nilOf(result).undefined
            ? 'Response'
            : resultLibrary === libs.get('HTMLElement') && !nilOf(result).undefined
              ? 'HTMLElement'
              : undefined);
        const object = plain && !whole && !browserResult ? objectResult(node, checker, numericPolicy) : undefined;
        // With 'results', a claim about the array changes the mode.
        const refused = float64 && !numericPolicy.mixed && !uncallable && !trusted;
        const holds = () => objectResult(node, checker, { ...numericPolicy, mixed: true }, true)?.made;
        if (refused && !whole && (givesArrays(node, checker) || (forceMixed !== 'results' && holds())))
          fail(node, 'Array results are unsupported in float64 mode');
        // Only inline type syntax declares record fields.
        const inline = commentReturnType(node) ? node.type : resultType(node, checker);
        if (
          plain &&
          !object &&
          inline &&
          ts.isTypeLiteralNode(inline) &&
          objectResult(node, checker, numericPolicy, true)
        )
          fail(
            inline,
            `A result type written in place can have an array only if the contract reads one. Add a claim, such as @ensures ${claimAbout('result', result, checker)}`,
          );
        const nil = nilOf(written ? checker.getTypeFromTypeNode(written) : result);
        // The type of an array beside null or undefined.
        const present = plain && !object && (nil.null || nil.undefined) ? presentType(written, checker) : undefined;
        const own = present && checker.getTypeFromTypeNode(present);
        // TypeScript also calls `any` an array.
        const list = own && !whole && !isAny(own) && checker.isArrayLikeType(own) ? present : undefined;
        const collectionType = plain && !object && !givesPromise(node) ? (present ?? written) : undefined;
        const rows =
          plain && ts.isFunctionDeclaration(node) && node.body && !givesPromise(node)
            ? written
              ? ts.isArrayTypeNode(written) && ts.isArrayTypeNode(written.elementType)
                ? arraySort(written.elementType, checker, numericPolicy, 'parameter')
                : undefined
              : !external && checker.isArrayType(result) && !result.aliasSymbol
                ? inferredArray(checker.getTypeArguments(result as ts.TypeReference)[0]!, checker, numericPolicy)
                : undefined
            : undefined;
        const buckets =
          !present && ts.isFunctionDeclaration(node) && node.body ? bucketShape(collectionType, checker) : undefined;
        const inferred =
          plain && !written && !external && !givesPromise(node)
            ? inferredCollection(result, checker, numericPolicy)
            : undefined;
        const mapResult = buckets ?? inferred?.map ?? mapShape(collectionType, checker, numericPolicy);
        const setResult = inferred?.set ?? setSort(collectionType, checker, numericPolicy);
        const collectionResult = mapResult ? 'Map' : setResult ? 'Set' : undefined;
        const missing = present && (list ?? collectionResult) && (nullable('boolean', nil) as Nullable);
        const readonlyResult = (type?: ts.TypeNode) =>
          type &&
          ts.isTypeLiteralNode(type) &&
          type.members.every(
            (m) => ts.isPropertySignature(m) && m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword),
          );
        // A caller can change the object of a trusted function if its fields are not readonly.
        const opaque =
          trusts &&
          !factory &&
          !uncallable &&
          !callback &&
          !proofOnly(node) &&
          !(float64 && !numericPolicy.mixed) &&
          !givesPromise(node) &&
          ownObject(result, checker) &&
          (!inline || hasWritableField(result, checker));
        if (opaque && !returnsNewObjects(node, result, checker))
          fail(
            inline ?? ts.getJSDocReturnTag(node) ?? node,
            'Other code can have this object too and change its fields. Return a new object in place, as in return { x: p.x }, also for an object in a field',
          );
        // Fields without an identity are enough for an object that no other name leads to. See `recordResult`.
        const newFields = returnsLiterals(node);
        const identified =
          plain &&
          inline &&
          ts.isTypeLiteralNode(inline) &&
          !(
            newFields &&
            readonlyResult(inline) &&
            result
              .getProperties()
              .every(
                (field) => !(checker.getNonNullableType(checker.getTypeOfSymbol(field)).flags & ts.TypeFlags.Object),
              )
          );
        const freshFields =
          isGenerator(node) && written
            ? jsdocFields(yieldedRecord(written, checker), numericPolicy.defaultSort)
            : !written &&
                !external &&
                !trusted &&
                !callback &&
                !proofOnly(node) &&
                !givesPromise(node) &&
                !(node.flags & ts.NodeFlags.JavaScriptFile) &&
                newFields
              ? inferredFields(result, checker, numericPolicy.defaultSort)
              : node.flags & ts.NodeFlags.JavaScriptFile &&
                  !trusted &&
                  !callback &&
                  !proofOnly(node) &&
                  (newFields || !plain) &&
                  (projected || readonlyResult(commentReturnType(node)))
                ? jsdocFields(commentReturnType(node), numericPolicy.defaultSort)
                : undefined;
        const filled =
          plain && !external && !object && !missing && !identityResult
            ? filledRecord(node, checker, numericPolicy.defaultSort)
            : undefined;
        const fields =
          browserResult === 'Response'
            ? [{ name: 'status', sort: numericPolicy.defaultSort }]
            : descriptor || identityResult || factory || uncallable || browserResult
              ? undefined
              : object
                ? resultFields(object)
                : missing
                  ? [{ name: presenceOf(''), sort: missing }]
                  : (filled?.fields ??
                    freshFields ??
                    recordFields(
                      identified || opaque ? undefined : inline && written,
                      checker,
                      numericPolicy.defaultSort,
                      fail,
                      trusts || freshRecord,
                    ));
        if (fields && proofOnly(node)) fail(node, 'Record results require an executable function');
        // Only the check of the body can show that a result of type `T[]` is a new array.
        const arrayResult =
          factory || uncallable
            ? undefined
            : rows
              ? 'number[]'
              : plain && !written && !external && !givesPromise(node)
                ? (setResult ?? inferredArray(result, checker, numericPolicy))
                : (setResult ?? arraySort(list ?? written, checker, numericPolicy, trusted ? undefined : 'parameter'));
        if (arrayResult && (proofOnly(node) || callback))
          fail(node, 'Array results require an executable first-order function');
        if (arrayResult && float64 && !numericPolicy.mixed) fail(node, 'Array results are unsupported in float64 mode');
        const first = !browserResult && (plain || opaque) && !(whole || (fields && !missing) || arrayResult);
        const elements = mapResult ?? (first && list ? elementsShape(list, checker, numericPolicy) : undefined);
        const recordsResult = elements
          ? { sort: elements, array: true as const }
          : first && !list
            ? recordResult(node, result, checker, numericPolicy)
            : undefined;
        if (list && !arrayResult && !recordsResult) fail(list, 'The elements of an array result need a supported type');
        // TypeScript accepts any object here, but only inline type syntax declares record fields.
        const returnTag =
          !identityResult &&
          !freshFields &&
          !filled &&
          !inline &&
          !arrayResult &&
          !recordsResult &&
          !object &&
          ts.getJSDocReturnTag(node);
        if (returnTag && result.getProperties().length && result.symbol?.flags & ts.SymbolFlags.TypeLiteral)
          fail(returnTag, trusted ? literalResult : literalProblem(node, checker, numericPolicy));
        const sort = identityResult
          ? nullable(identitySort, nil)
          : factory || browserResult === 'HTMLElement'
            ? nullable('boolean', { null: true, undefined: false })
            : arrayResult || recordsResult
              ? 'number'
              : returnsVoid || fields
                ? (object?.nil ?? 'boolean')
                : descriptor ||
                    iteratorResult ||
                    sentinel ||
                    scalarOrArray ||
                    lookup ||
                    (!trusted &&
                      !external &&
                      !isAsync(node) &&
                      !givesPromise(node) &&
                      written &&
                      promiseValue(result, checker))
                  ? 'unknown'
                  : projection
                    ? scalarSort(checker.getTypeFromTypeNode(projection), node, projection, checker, numericPolicy)
                    : scalarSort(result, node, written, checker, numericPolicy, !external && !proofOnly(node));
        if (trusted && hasError(result))
          fail(node, 'A trusted function cannot return an Error, because nothing shows that it is one');
        const fresh = !external && freshTag(node);
        if (fresh && !hasDate(result)) fail(fresh, '@fresh is supported only for a function that returns a Date');
        const changing = !interfaceStore && !trusted && !uncallable && writes.signature(node, name, numericPolicy);
        if (changing && identity?.maps.size)
          fail(node, 'Object map parameters require a function that does not change its arguments');
        const construction =
          plain &&
          !external &&
          !givesPromise(node) &&
          !isGenerator(node) &&
          sort === 'unknown' &&
          (!!(result.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) ||
            (!fresh &&
              isDate(result) &&
              node.parameters[0]?.type &&
              (ts.isConstructorTypeNode(node.parameters[0].type) ||
                isDate(checker.getTypeAtLocation(node.parameters[0]))))) &&
          dynamicConstruction(
            node,
            checker,
            result.flags & ts.TypeFlags.Unknown ? 'unknown' : result.flags & ts.TypeFlags.Any ? 'any' : 'date',
          );
        signatures.set(name, {
          declaration: node,
          ...(changedMap && { changedMap }),
          ...(functionStrings(node, checker) && { readsFunctionFields: true }),
          ...(construction && { dynamicConstruction: construction }),
          ...(setter && { constructorStore: setter }),
          policy: numericPolicy,
          ...(filled && { filled }),
          returnsVoid,
          ...(uncallable && { uncallable }),
          ...(lookup && { indexedRead: lookup.read }),
          ...(interfaceStore && { setterWrite: interfaceStore.write }),
          ...(opaqueAsync && { opaqueAsync }),
          ...(factory && { jsxFactory: factory }),
          ...(browserResult && { browserResult }),
          ...(scalarOrArray && { scalarOrArray }),
          ...(trusted && { trusted }),
          preconditions: 0,
          objects,
          fn: {
            ...(fields && { fields }),
            ...(object && { object }),
            ...(missing && { missing }),
            ...(records.length && { records }),
            ...(Object.keys(functions).length && { functions }),
            ...(rows && { rows }),
            ...(rowInputs.length && { rowInputs }),
            ...(arrayResult && { arrayResult }),
            ...(buckets && { buckets: true }),
            ...(collectionResult && { collectionResult }),
            ...(!collectionResult &&
              (arrayResult || recordsResult?.array) &&
              checker.getNonNullableType(result).getSymbol()?.name !== 'ReadonlyArray' &&
              (arrayResult && !missing && !trusted && !givesPromise(node) && returnsInput(node, checker)
                ? { sharesInput: true }
                : { newArray: true })),
            ...(scalarOrArray &&
              !trusted &&
              !givesPromise(node) &&
              returnsInput(node, checker) && { sharesInput: true }),
            ...(recordsResult && { recordResult: recordsResult }),
            ...(callback && { callback }),
            ...(callbackContract && { callbackContract }),
            ...(callbackContext && { callbackContext }),
            ...(ranged.length && { inline: true }),
            lemma,
            ...(returnsVoid && !lemma && { void: true }),
            ...(throwing && !uncallable && { noReturn: true }),
            ...(trusted && { trusted: true }),
            ...((isAsync(node) || givesPromise(node)) && { promise: true as const }),
            ...(isGenerator(node) && { generator: true as const }),
            ...(fresh && { fresh: true as const }),
            spec: proofOnly(node) && !lemma,
            loc: location(node),
            name,
            params,
            sort,
            requires: [],
            ensures: [],
            body: [],
          },
        });
        if (changing) signatures.set(name, changing);
        const page =
          !changing && !external && !trusted && !uncallable && !projected
            ? pageSignature(signatures.get(name)!, checker, [...sources, ...loaded, ...elsewhere])
            : undefined;
        if (page) signatures.set(name, page);
        if (!external && !uncallable) for (const part of readParts(node)) checkNames(part);
      }, item);
    }
  // The predicate of each refinement, found where the refinement is declared.
  const predicates = new Map<ts.Declaration, string>();
  for (const alias of aliases)
    attempt(() => {
      const file = alias.getSourceFile();
      const name = alias.name.text;
      const word = refinement(file, name);
      const symbol = checker
        .getSymbolsInScope(alias, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
        .find((s) => s.name === word);
      const found = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const id = declaredFunction(found, names);
      const pred = id ? signatures.get(id)?.fn : undefined;
      if (
        !pred?.spec ||
        pred.params.length !== 1 ||
        pred.sort !== 'boolean' ||
        (pred.params[0].sort !== alias.type.getText() &&
          !(alias.type.getText() === 'number' && pred.params[0].sort === 'float64'))
      )
        fail(alias, 'Expected a unary boolean specification on ' + alias.type.getText());
      predicates.set(alias, pred.name);
      const checkUse = (node: ts.Node) => {
        const used = ts.isTypeReferenceNode(node) ? node.typeName : ts.isImportTypeNode(node) && node.qualifier;
        if (used && resolveSymbol(used, checker)?.declarations?.includes(alias)) {
          let whole = node;
          while (ts.isUnionTypeNode(whole.parent) || ts.isParenthesizedTypeNode(whole.parent)) whole = whole.parent;
          const { parent } = whole;
          const direct = ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent);
          if (
            !direct ||
            !ts.isIdentifier(used) ||
            !ts.isTypeReferenceNode(node) ||
            scalarAnnotation(whole as ts.TypeNode) !== node
          )
            fail(node, 'Use a refinement directly on a parameter, return or local');
        }
        ts.forEachChild(node, checkUse);
      };
      // Another file can import the refinement and give it a second name.
      sources.filter(isNative).forEach(checkUse);
    });
  for (const body of writes.bodies) signatures.set(body.fn.name, body);
  const lowered = new Set<Signature>();
  const underWay = new Set<Signature>();
  const environment: Environment = {
    signatures,
    checker,
    libs,
    constants,
    functions: names,
    predicates,
    projected,
    lower(entry) {
      if (underWay.has(entry)) return 'Recursion through a function with a library object parameter is unsupported';
      const outer = owner;
      if (!lowered.has(entry) && !unsupported.has(entry.fn.name) && !entry.uncallable) lowerEntry(entry);
      owner = outer;
      return unsupported.has(entry.fn.name)
        ? `Cannot check the call, because ${declaredName(entry.fn.name)} is unsupported`
        : undefined;
    },
  };
  const wider = new Map<Fn, () => Wider | undefined>();
  const lowerEntry = (entry: Signature) => {
    lowered.add(entry);
    underWay.add(entry);
    attempt(() => {
      owner = entry.fn.name;
      // In TypeScript code the type annotations decide, not the JSDoc types.
      const { declaration } = entry;
      const script = javascriptFile.test(declaration.getSourceFile().fileName);
      const hidden = script && entry.fn.trusted && lostSignature(declaration);
      if (hidden) fail(declaration, hidden);
      const lost = script && !entry.fn.trusted && lostType(declaration);
      if (lost) fail(lost.node, lost.message);
      for (const part of readParts(declaration)) refuseFeatures(part, checker, !!entry.nativeQueuePush);
      if (!projected && !entry.fn.trusted)
        checkClaims(
          declaration,
          checker,
          !entry.fn.spec,
          entry.filled?.cast ?? (entry.fn.object ? tupleMapCast(declaration, checker)?.cast : undefined),
        );
      wider.set(entry.fn, inferNumbers(entry, environment));
    }, entry.declaration);
    underWay.delete(entry);
  };
  for (const entry of signatures.values()) {
    // An import that the function uses was already rejected, or a call needed the function before.
    if (unsupported.has(entry.fn.name) || lowered.has(entry)) continue;
    // No checked code calls it, so it is code that this check does not read, like a component.
    if (entry.uncallable) {
      unread.add(entry.declaration.getSourceFile());
      skipped++;
      continue;
    }
    lowerEntry(entry);
  }
  for (const [name, problem] of unknownTypes) {
    if (!unsupported.has(name)) diagnostics.push(problem);
    unsupported.add(name);
  }
  // A lowered function changes nothing outside itself. Any other code can replace a built-in object or method.
  for (const [declaration, name] of names)
    if (unsupported.has(name) && sources.includes(declaration.getSourceFile())) unread.add(declaration.getSourceFile());
  for (const node of components) unread.add(node.getSourceFile());
  const checkedClasses = sources.flatMap((file) => file.statements.filter(contractClass));
  // An object that one of these names has a type that their imports lead to.
  const near = new Set([...sources, ...loaded]);
  const all = new Set([...near, ...elsewhere]);
  // Checked calls prove the parameter refinement. At a call outside those bodies TypeScript alone can miss a scalar.
  if (objectInputs.size) {
    const checkedNames = new Map<ts.Node, string>();
    for (const { declaration, fn, uncallable } of signatures.values())
      if (!uncallable && !unsupported.has(fn.name)) checkedNames.set(declaration, fn.name);
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) || checkedNames.has(node)) return;
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node)) return;
      const declaration = checker.getResolvedSignature(node)?.declaration;
      const target = declaration && checkedNames.get(declaration);
      if (!declaration || !target) return;
      for (const [i, type] of objectInputs.get(declaration) ?? []) {
        const arg = node.arguments.at(i);
        if (!arg || !scalarOutside(arg, type, checker)) continue;
        attempt(() => {
          owner = target;
          fail(
            arg,
            `Unchecked code can pass a scalar to ${declaredName(target)} through ${arg.getText()}. Pass an object literal or use a type that excludes scalars`,
          );
        }, declaration);
      }
    };
    for (const file of all) ts.forEachChild(file, visit);
  }
  // Each class that a check depends on, with the checked class and the place that needs it.
  const needed = (projected ? [] : checkedClasses).flatMap((user) => {
    const { found, members } = usedClasses(user, checker, near);
    return [
      { cls: user, user, use: undefined, members },
      ...[...found].map(([cls, use]) => ({ cls, user, use, members: [] })),
    ];
  });
  const replaced = new Set<string>();
  let unknown: Unsupported | undefined;
  // Code of another module that runs text. The text sees only the names of a script.
  let text: Unsupported | undefined;
  const assigned = new Map<string, ts.Node>();
  const written = new Map<ts.SourceFile, Unsupported | ModuleWrites>();
  // Even a fully lowered script can replace a built-in just by declaring a global function.
  const scripts = sources.filter((file) => !isModule(file, checker));
  const script = scripts.length > 0;
  // The bodies that a report lists as trusted. A function that was rejected is code like any other.
  const trustedCode = new Set<ts.Node>([
    ...trustedElsewhere,
    ...(statementsOnly
      ? sources.flatMap(trustedBodies)
      : [...signatures.values()].flatMap(({ fn, declaration }) =>
          assumed.has(fn.name) && !unsupported.has(fn.name) ? declaration.body! : [],
        )),
  ]);
  // The names of the functions are only looked at if a file was rejected, so any of them can have such code.
  for (const file of projected
    ? []
    : new Set([...(statementsOnly ? sources : unread), ...scripts, ...loaded, ...elsewhere]))
    try {
      if (elsewhere.has(file)) readable(file);
      assignments(file, (id) => {
        const declaration = ts.isFunctionDeclaration(id.parent)
          ? file.statements.filter(ts.isFunctionDeclaration).find((d) => d.name?.text === id.text)
          : resolveSymbol(id, checker)?.valueDeclaration;
        const name = declaration && names.get(declaration);
        if (name) assigned.set(name, id);
      });
      const found = replacesDeclarations(file, script, trustedCode);
      if (found && elsewhere.has(file)) text ??= new Unsupported(found, replacesNames(found));
      else if (found) attempt(() => fail(found, replacesNames(found)));
      const writes = elsewhere.has(file) ? namedWrites(file) : foreignWrites(file);
      // A name that an import gives is never a global, also not in a file that may run as a script.
      const global =
        !isModule(file, checker) && writes.shadowing.find(({ node }) => !ts.findAncestor(node, ts.isImportDeclaration));
      if (global) throw global;
      for (const [body, problem] of writes.refused) if (!trustedCode.has(body)) unknown ??= problem;
      written.set(file, writes);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      unknown ??= e;
      written.set(file, e);
    }
  /** The function or class of the project that a name always has as its value. */
  const codeOf = (object: ts.Expression) => {
    const of = unwrap(object);
    const declared = resolveSymbol(of, checker)?.valueDeclaration;
    if (!declared || of.kind === ts.SyntaxKind.ThisKeyword) return;
    const file = declared.getSourceFile();
    const writes = written.get(file);
    const name = ts.getNameOfDeclaration(declared)?.getText();
    if (file.isDeclarationFile || writes instanceof Unsupported || (name && writes?.bindings.has(name))) return;
    const constant = ts.isVariableDeclaration(declared) && ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const;
    const code = constant && declared.initializer ? unwrap(declared.initializer) : declared;
    // A decorator can give the name another class.
    if (ts.canHaveDecorators(code) && ts.getDecorators(code)?.length) return;
    // Not a getter, which can give any value, nor a method, which code can replace.
    return ts.isFunctionDeclaration(code) || ts.isFunctionExpression(code) || ts.isClassLike(code) ? code : undefined;
  };
  // What code gives another prototype, also under a key that is not known or with `Object.assign`.
  const prototypes = [...written.values()]
    .flatMap((writes) =>
      'foreign' in writes
        ? [
            ...(writes.foreign.get('prototype') ?? []),
            // An array gets most of these values.
            ...writes.computed.filter((object) => ('text' in object && object.text === 'prototype') || codeOf(object)),
            ...writes.classes.flatMap(({ name, key }) =>
              (key === undefined || key === 'prototype') && ts.isIdentifier(name) ? name : [],
            ),
          ]
        : [],
    )
    .map(codeOf);
  // The built-in objects with a method of the prototype of a string, or none if code of the project names one of them
  // other than to call it or as an argument, or can find the prototype of a text.
  const stringOwners = new Map<string, ts.Type[] | undefined>();
  const ownersOf = (key: string, file: ts.SourceFile) => {
    if (stringOwners.has(key)) return stringOwners.get(key);
    const owners = checker
      .getSymbolsInScope(file, ts.SymbolFlags.Interface)
      .filter((one) => one.members?.has(ts.escapeLeadingUnderscores(key)) && one.declarations?.every(builtIn));
    const called = ({ parent }: ts.Identifier) =>
      ts.isTypeNode(parent) || ts.isCallExpression(parent) || ts.isNewExpression(parent);
    const exposed = [...all].some((file) => {
      if (file.isDeclarationFile) return false;
      const ids = namesOf(file);
      return (
        ['getPrototypeOf', '__proto__', 'constructor'].some((name) => ids.has(name)) ||
        owners.some(({ name }) => ids.get(name)?.some((id) => !called(id)))
      );
    });
    const types = owners.map((one) => checker.getDeclaredTypeOfSymbol(one));
    const generic = types.some((type) => (type as ts.InterfaceType).typeParameters?.length);
    const isText = owners.some(({ name }) => name === 'String');
    const found = isText && !generic && !exposed ? types : undefined;
    stringOwners.set(key, found);
    return found;
  };
  // Whether a write to a member can replace that of a built-in. It cannot replace it on
  // the prototype of a function or a class of the project, unless code gives that one another prototype, nor on a
  // constant with an object literal. For any other object, neither its type nor `new` is a proof: TypeScript accepts a
  // Set for a class with only some of its members, and a constructor can return one.
  let exposedString: boolean | undefined;
  let exposedRegex: boolean | undefined;
  const mayBeBuiltin = (given: ts.Expression, key: string) => {
    // Each regular expression has a lastIndex of its own, and no prototype has one.
    if (key === 'lastIndex') return false;
    const object = unwrap(given);
    const code = ts.isPropertyAccessExpression(object) && object.name.text === 'prototype' && codeOf(object.expression);
    if (code)
      return (ts.isClassLike(code) && !!code.heritageClauses) || prototypes.some((other) => !other || other === code);
    const declared = ts.isIdentifier(object) && resolveSymbol(object, checker)?.valueDeclaration;
    // A parameter of an unrelated module could be a built-in object at runtime.
    // Never waive a named replacement, a local write or a write in a dependency.
    if (assumeStableGlobals && elsewhere.has(given.getSourceFile()) && declared && ts.isParameter(declared))
      return false;
    // The DOM exposes style.filter as text. Keep counting aliases, casts, user-defined
    // style members and programs that can pass a built-in prototype to the writer.
    if (
      key === 'filter' &&
      ts.isPropertyAccessExpression(given) &&
      given.name.text === 'style' &&
      ts.isIdentifier(given.expression) &&
      ts.isPropertyAccessExpression(given.parent) &&
      ts.isBinaryExpression(given.parent.parent) &&
      given.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      given.parent.parent.left === given.parent
    ) {
      const owner = resolveSymbol(given.expression, checker)?.valueDeclaration;
      const style = checker.getSymbolAtLocation(given.name);
      const filter = checker.getSymbolAtLocation(given.parent.name);
      if (
        owner &&
        ts.isParameter(owner) &&
        owner.type &&
        style?.declarations?.every(webDeclaration) &&
        filter?.declarations?.every(webDeclaration) &&
        checker.getTypeAtLocation(given).getSymbol()?.name === 'CSSStyleDeclaration' &&
        checker.getTypeAtLocation(given.parent.parent.right).flags & ts.TypeFlags.StringLike &&
        ![...all].some(mentionsPrototype)
      )
        return false;
    }
    // A typed receiver can be supplied by call or apply. Keep the write if the project
    // can pass the prototype under a different type or the declared type admits strings.
    if (key === 'match' && given.kind === ts.SyntaxKind.ThisKeyword) {
      const fn = ts.findAncestor(given, ts.isFunctionLike);
      const self = fn && ts.isFunctionDeclaration(fn) && fn.parameters[0];
      if (self && self.name.getText() === 'this' && self.type) {
        const receiver = checker.getTypeFromTypeNode(self.type);
        const boxedString = checker.getApparentType(checker.getStringType());
        if (
          receiver.flags & ts.TypeFlags.Object &&
          receiver.getProperty(key) &&
          !checker.isTypeAssignableTo(boxedString, receiver)
        ) {
          exposedString ??= [...all].some(mentionsPrototype);
          // A call can supply the prototype under a computed name or via an alias.
          // Only exclude an unreferenced declaration, even if the receiver is typed.
          const name = fn.name;
          if (
            !exposedString &&
            name &&
            !(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Default) &&
            ![...all].some((file) =>
              namesOf(file)
                .get(name.text)
                ?.some(
                  (id) =>
                    id !== name &&
                    (!ts.isPropertyAccessExpression(id.parent) || id.parent.name !== id
                      ? !ts.isMethodSignature(id.parent)
                      : resolveSymbol(id, checker)?.valueDeclaration === fn),
                ),
            )
          )
            return false;
        }
      }
    }
    // RegExp.prototype is not callable. An assignment to an unchanged callable parameter
    // cannot patch its test method unless code passes the prototype under a wrong type.
    if (
      key === 'test' &&
      ts.isIdentifier(given) &&
      declared &&
      ts.isParameter(declared) &&
      declared.type &&
      !declared.initializer &&
      checker.getTypeFromTypeNode(declared.type).getCallSignatures().length
    ) {
      const writes = written.get(given.getSourceFile());
      exposedRegex ??= [...all].some((file) => {
        const ids = namesOf(file);
        return (
          ids.has('getPrototypeOf') ||
          ids.has('__proto__') ||
          ids
            .get('RegExp')
            ?.some((id) => !ts.isTypeNode(id.parent) && !(ts.isNewExpression(id.parent) && id.parent.expression === id))
        );
      });
      if (!exposedRegex && writes && !(writes instanceof Unsupported) && !writes.bindings.has(given.text)) return false;
    }
    // Nor on an object whose type does not admit a text, for a method that only texts have.
    const owners = ownersOf(key, given.getSourceFile());
    const types = [given, object].map((node) => {
      const type = checker.getTypeAtLocation(node);
      return type.flags & ts.TypeFlags.TypeParameter ? (type.getConstraint() ?? checker.getUnknownType()) : type;
    });
    if (owners && !owners.some((owner) => types.some((type) => checker.isTypeAssignableTo(owner, type)))) return false;
    return !(
      declared &&
      ts.isVariableDeclaration(declared) &&
      ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const &&
      declared.initializer &&
      ts.isObjectLiteralExpression(unwrap(declared.initializer))
    );
  };
  // Ordinary assignment cannot replace an accessor of a prototype, such as the length of a typed array or the
  // lineWidth of a canvas context. A deletion or a reflective definition can, even via an alias.
  const onlyAssigns = (name: string) =>
    [...written.values()].every(
      (writes) =>
        !(writes instanceof Unsupported) &&
        (writes.foreign.get(name) ?? []).every(
          ({ parent }) =>
            (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
            ts.isBinaryExpression(parent.parent) &&
            parent.parent.left === parent &&
            parent.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            parent.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment,
        ),
    );
  // A write to a field still counts if a contract takes the field as fixed or states a fact about what a read gives.
  const settable = (name: string) => {
    const all = [...libs.values()];
    const found = all.flatMap((lib) => lib.accessors.get(name) ?? []);
    const fields = all.flatMap((lib) => lib.fields.get(name) ?? []);
    return (
      found.length > 0 &&
      found.every(
        ({ get, set }) =>
          set && (!get || (!get.ensures.length && ['float64', 'string', 'boolean'].includes(get.sort as string))),
      ) &&
      // A proof forgets such a field where code can change it.
      fields.every((field) => field.state) &&
      !all.some((lib) => lib.objects.has(name))
    );
  };
  const isKept = (d: ts.Declaration) => {
    const name = ts.getNameOfDeclaration(d)?.getText() ?? '';
    return (typedLength(d) || (webAttribute(d) && settable(name))) && onlyAssigns(name);
  };
  const foreignNames = new Set(
    [...written.values()].flatMap((writes) =>
      writes instanceof Unsupported
        ? []
        : [...writes.foreign].filter(([key, to]) => to.some((object) => mayBeBuiltin(object, key))).map(([key]) => key),
    ),
  );
  for (const name of foreignNames) replaced.add(name);
  // The names that count for class methods.
  const inMethods = new Set(foreignNames);
  // A method can run with another object as `this`. Other code can copy the members of a new object to a built-in one.
  for (const [file, writes] of written)
    if ('own' in writes && !elsewhere.has(file))
      for (const [name, isNew] of writes.own) {
        replaced.add(name);
        if (!isNew) inMethods.add(name);
      }
  const builtinWrites = [...written.values()].flatMap((writes) =>
    writes instanceof Unsupported
      ? []
      : (['foreign', 'redefined'] as const).flatMap((kind) =>
          [...writes[kind]].flatMap(([key, to]) =>
            to.filter((object) => mayBeBuiltin(object, key)).map((object) => ({ key, object, kind })),
          ),
        ),
  );
  // The check of a class reads its own file, so look for the writes of the others here.
  const patchedClasses: string[] = [];
  const replacedMembers = new Map<string, string>();
  const overriders = new Map<string, Overrider[]>();
  const subclasses = needed.length ? [...all].flatMap(derivedClasses) : [];
  const standIns = needed.length ? [...all].flatMap((file) => classStandIns(file, checker)) : [];
  // Whether `Object.assign` can copy a member. A constant with an object literal has only the names in it, and those
  // that the code adds.
  const mayGive = (source: ts.Expression, key: string) => {
    const constantOf = (node: ts.Expression): ts.VariableDeclaration | undefined => {
      const declared = resolveSymbol(unwrap(node), checker)?.valueDeclaration;
      const constant = declared && ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const;
      if (!constant || !ts.isVariableDeclaration(declared)) return;
      // Another name of the same object, as in `const other = methods`.
      return (declared.initializer && constantOf(declared.initializer)) ?? declared;
    };
    const constant = constantOf(source);
    const object = unwrap(constant?.initializer ?? source);
    return (
      !ts.isObjectLiteralExpression(object) ||
      object.properties.some((p) => !p.name || (memberKey(p.name) ?? key) === key) ||
      [...written.values()].some(
        (writes) =>
          'added' in writes &&
          [...(writes.added.get(key) ?? []), ...(writes.foreign.get(key) ?? [])].some(
            (to) => constantOf(to) === constant,
          ),
      )
    );
  };
  // Whether what a file writes can replace a member of a class, or of one derived from it. That takes an object which can
  // be one of the class.
  const replaces = (
    file: ts.SourceFile,
    writes: ModuleWrites,
    cls: ts.ClassDeclaration,
    key: string,
    kind: 'foreign' | 'redefined' | 'accessors',
  ) =>
    writes[kind].get(key)?.some((object) => mayBe(object, cls)) ||
    writes.classes.some((change) => {
      if (!changes(change, key, kind)) return false;
      if (change.source && elsewhere.has(file) && !mayGive(change.source, key)) return false;
      const named = resolveSymbol(change.name, checker)?.valueDeclaration;
      if (!named) return change.name.text === cls.name?.text;
      return named === cls || (ts.isClassLike(named) && mayDerive(named, cls, checker));
    });
  if ([...written.values()].some((writes) => 'globals' in writes && writes.globals.size))
    for (const { fn, declaration } of signatures.values()) {
      if (!ts.isFunctionDeclaration(declaration) || isModule(declaration.getSourceFile(), checker)) continue;
      for (const writes of written.values()) {
        const at = 'globals' in writes && writes.globals.get(declaration.name!.text);
        if (at) assigned.set(fn.name, at);
      }
    }
  for (const { cls, user, use, members } of needed)
    attempt(() => {
      owner = '';
      const own = user.getSourceFile();
      const reject = (node: ts.Node, message: string, at = use) => {
        patchedClasses.push(own.fileName);
        fail(at ?? node, message);
      };
      for (const member of members) {
        const overriding = subclasses.filter(
          (c) =>
            c.getSourceFile() !== member.cls.getSourceFile() &&
            overrides(c, member) &&
            mayDerive(c, member.cls, checker),
        );
        // The check of the classes compares the two contracts, or refuses the code that uses the member.
        const compared = (c: ts.ClassLikeDeclaration) =>
          !member.data && sources.includes(c.getSourceFile()) && comparable(c, member);
        // Every class that uses the member reads this list, so it cannot leave out the classes in the file of `user`.
        if (overriding.length)
          overriders.set(
            memberPlace(member.cls.getSourceFile().fileName, member.cls, member.key),
            overriding.map((c) => {
              const { fileName } = c.getSourceFile();
              const name = c.name?.text ?? 'a class expression';
              const problem = `${member.cls.name?.text ?? 'class'}.${member.key} is overridden in ${name}, at ${basename(fileName)}:${location(c).line}${unseenBase(c, checker)}`;
              // Another class at the top level can have the name of a class inside a function.
              const top = ts.isClassDeclaration(c) && ts.isSourceFile(c.parent);
              const base = baseOf(c);
              const choices = base && classesIn(base.expression, checker);
              const direct = choices?.length === 1 && choices[0] === member.cls;
              return { file: resolve(fileName), name: top ? name : '', direct, ...(!compared(c) && { problem }) };
            }),
          );
      }
      for (const [file, writes] of written) {
        if (file === own || file === cls.getSourceFile() || writes instanceof Unsupported) continue;
        const by = `may be replaced by code in ${basename(file.fileName)}`;
        const changed = cls.members.filter(
          (m) =>
            m.name &&
            !ts.isPropertyDeclaration(m) &&
            replaces(file, writes, cls, m.name.getText(), ts.isAccessor(m) ? 'redefined' : 'foreign'),
        );
        // Without an invariant, the change matters only to the methods that use the member.
        const dictionaryWrites = (m: ts.ClassElement) => {
          if (
            !ts.isMethodDeclaration(m) ||
            !ts.isIdentifier(m.name) ||
            ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static
          )
            return false;
          const key = m.name.text;
          const objects = writes.foreign.get(key);
          return (
            objects?.length &&
            !writes.classes.some((change) => changes(change, key, 'foreign')) &&
            objects.every((object) => checker.getTypeAtLocation(object).getStringIndexType())
          );
        };
        if (changed.length && (elsewhere.has(file) || changed.every(dictionaryWrites)) && !classInvariants(cls).length)
          for (const { name } of changed)
            replacedMembers.set(memberPlace(cls.getSourceFile().fileName, cls, name!.getText()), by);
        else if (changed[0]) reject(changed[0], `The method ${changed[0].name!.getText()} ${by}`);
        const field = members.find(
          (m) => m.data && file !== m.cls.getSourceFile() && replaces(file, writes, m.cls, m.key, 'accessors'),
        );
        if (field)
          reject(
            cls,
            `The field ${field.key} may be redefined as an accessor by code in ${basename(file.fileName)}`,
            field.at,
          );
      }
      const standIn = standInForClass(standIns, members, checker, elsewhere);
      if (standIn) reject(cls, standIn.message, standIn.node);
      // Its own check reports what is wrong with its file.
      if (!use && unknown && unknown !== written.get(own))
        reject(cls, `A built-in object that the methods use ${mayReplace(unknown)}`);
    });
  for (const { fn, declaration } of projected ? signatures.values() : [])
    if (!unsupported.has(fn.name) && replacesText(declaration.getSourceFile().fileName) && readsListText(fn))
      attempt(() => {
        owner = fn.name;
        fail(declaration, textReplacedHere);
      });
  for (const { fn, declaration, uncallable } of signatures.values()) {
    if (
      fn.object?.keys &&
      !unsupported.has(fn.name) &&
      (fn.object.keys.some((key) => replaced.has(key)) ||
        [...written.values()].some((w) => w instanceof Unsupported || w.changesPrototype || w.computed.length))
    ) {
      attempt(() => {
        owner = fn.name;
        fail(declaration, 'The result can inherit a property through a changed prototype');
      });
    }
    if ((!replaced.size && !unknown && !assigned.size) || uncallable || unsupported.has(fn.name)) continue;
    if (externals.has(declaration)) continue;
    attempt(() => {
      owner = fn.name;
      const assignment = assigned.get(fn.name);
      if (assignment) {
        const name = ts.isFunctionDeclaration(declaration) ? declaration.name! : assignment;
        fail(
          assignment,
          `This gives the function ${name.getText()} another value. Remove or rename it to check the function`,
        );
      }
      if (text && !isModule(declaration.getSourceFile(), checker))
        fail(declaration, `${declaredName(fn.name)} ${mayReplace(text)}`);
      const parts = readParts(declaration);
      if ((unknown || replaced.has('Object') || replaced.has('create')) && counterCache(declaration, checker))
        fail(declaration, 'Other code may replace Object.create before the cache is initialized');
      if (unknown || replaced.has('Symbol')) {
        const check = (node: ts.Node): void => {
          const d = ts.isIdentifier(node) && namedConstant(node, checker, constants);
          if (d && symbolConstant(d, checker)) fail(node, 'Other code may replace Symbol');
          ts.forEachChild(node, check);
        };
        parts.forEach(check);
      }
      const find = (names?: ReadonlySet<string>) => {
        for (const part of parts) {
          const found = builtinUse(part, checker, constants, names, isKept);
          if (found) return found;
        }
        return;
      };
      const use = unknown && find();
      if (use) fail(use, `${use.getText().split('\n')[0]} ${mayReplace(unknown!)}`);
      try {
        for (const part of parts) standardCalls(part, replaced, names, 'by code that is not checked');
      } catch (e) {
        fail(declaration, (e as Error).message);
      }
      // The source does not name the method that + and < call.
      if ((unknown || replaced.has('valueOf')) && readsDate(fn))
        fail(
          declaration,
          `valueOf of a Date ${unknown ? mayReplace(unknown) : 'may be replaced: code that is not checked writes to this name'}`,
        );
      if ((unknown || listTextCalls.some((name) => replaced.has(name))) && readsListText(fn))
        fail(
          declaration,
          `The text of an array ${unknown ? mayReplace(unknown) : 'may be replaced: code that is not checked writes to join or toString'}`,
        );
      const member = find(foreignNames);
      if (member) fail(member, `${member.getText()} may be replaced: code that is not checked writes to this name`);
    });
  }
  // TypeScript accepts a canvas context for `{ lineWidth: number }`. A function that writes to such an object is right for
  // any other one, so the problem is where the code passes the context.
  const changers = new Map<ts.Node, string>();
  if (!projected)
    for (const { fn, declaration, methods, uncallable } of signatures.values())
      if (methods && !uncallable && !fn.trusted && !unsupported.has(fn.name))
        changers.set(declaration, declaredName(fn.name));
  for (const { node, key, changer, kind } of changers.size ? argumentsOfBrowser([...all], checker, changers) : [])
    attempt(() => {
      const within = ts.findAncestor(node, (at) => names.has(at as ts.Declaration));
      owner = within ? names.get(within as ts.Declaration)! : '';
      const set = `which can ignore or change the value. Set ${key} of the browser object here`;
      const reason = {
        browser: `${node.getText()} is an object of the browser, ${set}`,
        inside: `this code can give it an object of the browser, ${set}`,
        unknown: `${node.getText()} can be an object of the browser, because TypeScript does not know its type. Store it in a const with a type first`,
      }[kind];
      fail(node, `${changer} changes ${key} of its parameter, and ${reason}`);
    });
  const rest = contractsOnly ? leftOut() : { withoutContract: 0, uncheckedCalls: [] };
  // What no function with a contract needs: how many functions, and the places that name one with a precondition.
  function leftOut() {
    const out = new Set<string>();
    for (const [d, name] of names) if (sources.includes(d.getSourceFile()) && isLeftOut(name)) out.add(name);
    const methods = sources
      .flatMap((file) => file.statements.filter((s) => ts.isClassDeclaration(s) && !contractClass(s)))
      .flatMap((cls) =>
        (cls as ts.ClassDeclaration).members.filter(
          (m) => (ts.isMethodDeclaration(m) || ts.isAccessor(m)) && !hasContractTag(m),
        ),
      );
    const withoutContract = out.size + skipped + methods.length;
    const strict = new Set<string>();
    // TypeScript checks any other requirement of a parameter type, such as 'on' | 'off'.
    const limits = ({ refinement: type }: Param) => !!type && !!knownNumericType(type.replace('[]', ''));
    for (const { fn, preconditions } of signatures.values())
      if ((preconditions || fn.params.some(limits)) && !fn.trusted && !unsupported.has(fn.name)) strict.add(fn.name);
    const preconditionTargets = new Set<ts.Node>(
      checkedClasses.flatMap((cls) =>
        cls.members.filter((m) => ts.getJSDocTags(m).some(({ tagName }) => tagName.text === 'requires')),
      ),
    );
    for (const [declaration, name] of names) if (strict.has(name)) preconditionTargets.add(declaration);
    const uncheckedCalls = uncheckedUses(sources, checker, preconditionTargets, (node) => {
      const name = names.get(node as ts.Declaration);
      return contractClass(node) || (!!name && !isLeftOut(name));
    });
    return { withoutContract, uncheckedCalls, preconditionTargets };
  }
  // A function inside a function with statements is listed after the functions of the module, whose calls run it.
  for (const entry of signatures.values())
    if (!entry.uncallable && !unsupported.has(entry.fn.name))
      for (const local of entry.fn.locals ?? []) signatures.set(local.name, { ...entry, fn: local, preconditions: 0 });
  // A file that others import types from has done its part.
  const [first] = sources;
  const empty = !signatures.size && !diagnostics.length && !classes && !statementsOnly && !contractsOnly;
  if (first && !types.includes(first) && empty)
    diagnostics.push({ ...location(first), message: 'No functions to verify' });
  return {
    signatures,
    functions: fatal
      ? []
      : [...signatures.values()].flatMap(({ fn, uncallable }) => (uncallable || unsupported.has(fn.name) ? [] : [fn])),
    diagnostics,
    wider,
    unsupported,
    unmodeled,
    fatal,
    skipped: contractsOnly ? 0 : components.length + skipped,
    patchedClasses,
    replacedMembers,
    overriders,
    builtinWrites,
    replacedNames: new Map([
      ...[...inMethods].map((name) => [name, false] as const),
      ...builtinWrites.flatMap(({ key, kind }) => (kind === 'redefined' ? [[key, true] as const] : [])),
    ]),
    ...rest,
  };
}

/** A scalar accepted by the structural type of an argument, but excluded by an object parameter or its union. */
function scalarOutside(
  arg: ts.Expression,
  target: ts.Type,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  const value = unwrap(arg);
  if (seen.has(value)) return false;
  seen.add(value);
  if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value) || ts.isNewExpression(value))
    return false;
  const d = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (
    d &&
    ts.isVariableDeclaration(d) &&
    ts.isIdentifier(d.name) &&
    d.initializer &&
    ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const
  )
    return scalarOutside(d.initializer, target, checker, seen);
  const given = checker.getNonNullableType(checker.getTypeAtLocation(value));
  const held = checker.getBaseConstraintOfType(given) ?? given;
  const { StringLike, NumberLike, BigIntLike, BooleanLike, ESSymbolLike } = ts.TypeFlags;
  const scalarFlags = StringLike | NumberLike | BigIntLike | BooleanLike | ESSymbolLike;
  return (
    !!scalarIn(held, checker, target) ||
    (held.isUnion() ? held.types : [held]).some(
      (part) => !!(part.flags & scalarFlags) && !checker.isTypeAssignableTo(part, target),
    )
  );
}

/** Find references to declarations with preconditions, excluding code already checked. */
export function uncheckedUses(
  sources: ts.SourceFile[],
  checker: ts.TypeChecker,
  targets: ReadonlySet<ts.Node>,
  skip: (node: ts.Node) => boolean = () => false,
) {
  const uncheckedCalls: (Location & { name: string })[] = [];
  const visit = (node: ts.Node): void => {
    if (skip(node)) return;
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    const made =
      ts.isNewExpression(node) || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
    if (made && targets.has(checker.getResolvedSignature(node)?.declaration as ts.Node))
      uncheckedCalls.push({ ...location(node), name: node.expression.getText() });
    if (!ts.isIdentifier(node)) return;
    const d = resolveSymbol(node, checker)?.valueDeclaration;
    if (d && targets.has(d)) uncheckedCalls.push({ ...location(node), name: node.text });
  };
  if (targets.size) sources.forEach((file) => ts.forEachChild(file, visit));
  return uncheckedCalls;
}
