import { combined, parallelStores, unroll } from './object-fields.js';
import { validMatrixIndex } from './verified-es.js';
// Describes a method and its callees to lowerBody of frontend.ts, and lowers the forms that use objects:
// `this`, fields, references and method calls. The design is in docs/design/object-ir.md. A method with
// anything unsupported here is reported and not checked.
import { resolve } from 'node:path';
import ts from 'typescript';
import { returnType } from './accessors.js';
import { written as isWritten } from './array-reads.js';
import { checkEntryValue } from './entry-value.js';
import { builtIn } from './extensions.js';
import { isScalar } from './local-functions.js';
import { switchStatement } from './lower-switch.js';
import { componentSwitch } from './component-switch.js';
import {
  isDate,
  arraySort,
  arrayType,
  readonlyCollection,
  setSort,
  mapShape,
  declared as declaredSort,
  numericDefaults,
  parameterSort,
  primitive,
  scalarAnnotation,
  type Policy,
  scalarIn,
} from './declared-sorts.js';
import { type Libraries, packOf, platformGlobal } from './library.js';
import { libraryInputs } from './lower-objects.js';
import { hasContractTag, trustedBody } from './contract-expression.js';
import { FieldUsage, type MethodFields } from './field-access.js';
import { unionMembers } from './field-types.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { lowerOnce, noNumbers, sameBodies, withoutIntegers } from './frontend.js';
import type { ArraySort, Nullable, Expr, Fn, HeapField, Location, Param, Shape, Sort, Stmt } from '@verifyscript/ir';
import {
  arrayOf,
  children,
  elementSort,
  nullable as nullableSort,
  presenceOf,
  declaredName,
  fieldsRead,
  isArray,
  isCollection,
  isHidden,
  isNullable,
  sortParts,
  whenThere,
  arrayIn,
  fieldArrays,
  leaves,
  numericRefinement,
  numericSort,
  recordFields,
} from '@verifyscript/ir';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { standardCalls } from './isolated.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { invariantMethod } from './jsdoc.js';
import { jsdocNumericName, numericAnnotationName, numericClaim, rejectLostType } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import {
  afterWait,
  checkAsync,
  isAsync,
  promiseType,
  refuseUnawaited,
  runsAtOnce,
  unwrap,
  waitsToStore,
} from './lower-await.js';
import { refuseFeatures } from './refused-features.js';
import {
  lengthField,
  declarations,
  sequenceClause,
  newArray,
  sequenceEffect,
  shorter,
  sequenceFact,
  sequencePaths,
} from './lower-sequences.js';
import { joined, listTextCalls, readsListText, textReplacedHere } from './lower-arrays.js';
import { builtInText } from './lower-strings.js';
import { type PageFields, pageField, refuseStaleReads } from './page-state.js';
import {
  entryValue as mapGet,
  firstMapKey,
  isMapSlot,
  mapEntry,
  mapHas,
  mapRead,
  mapType,
  mapUpdate,
  sizeOf as mapSize,
  newMap,
  type MapUse,
} from './lower-maps.js';
import {
  converted,
  element,
  newView,
  viewFact,
  viewLength,
  viewNamed,
  viewPaths,
  type ViewName,
  type Views,
} from './lower-views.js';
import {
  convert,
  narrowTo,
  marker,
  generated,
  hasCall,
  nothing,
  postcondition,
  type CheckedSignature,
  type Lowering,
  type Mode,
  type Numbers,
  type ObjectForms,
  type Use,
} from './lowering.js';
import type { MethodSources } from './method-source.js';
import { hasBase, inheritedInvariants, withoutConstructor } from './subclasses.js';
import {
  heldByBrowser,
  browserField,
  fieldType as classFieldType,
  overloadDefault,
  classInvariants,
  type ClassRef,
  globalName,
  hasMethodCall,
  isContainer,
  numberElement,
  type Overridable,
  isStaticMember,
  Methods,
  namedType,
  anyIndex,
  supportedClass,
  scalarDefault,
  stable,
} from './methods.js';
import { setsField, structural } from './class-fields.js';
import { constant, importsOne, type Constants } from './module-scope.js';
import { memberKey, moduleWrites, privateEntries, wrapper } from './module-writes.js';
import { builtinUse, privateCounter, staticChange, staticStrings, staticValue } from './patches.js';
import { arrayArgument, instantiation } from './lower-calls.js';
import { recordResult, objectResult, resultFields } from './record-results.js';
import {
  arrayUnion,
  reading,
  recordShape,
  jsdocFields,
  maybeOf,
  members,
  presentType,
  patternInputs,
  patternShape,
  parameterKey,
} from './records.js';
import { isGlobal, isVoidZero } from './scopes.js';
import { notNumber, nullableDomain, unreadable, unreadableResult, type NullableDomain } from './null-guard.js';
import { isNotification, notification, notificationTag } from './notifications.js';
import { checked as withCheck, elementsShape, present as hasTag } from './tagged-unions.js';
import { Scratch, fluentField } from './scratch.js';
import {
  binary,
  canBeFalseScalar,
  canBeNaN,
  compoundOperator,
  notItself,
  numeric,
  truth,
  type ObjectType,
  type Typed,
} from './scalar.js';
import { booleanOrLiterals, numberOrString, checkStringField, listedValues, stringDefault } from './string-tokens.js';
import { fail, location, Unsupported } from './unsupported.js';
import { localDeclaration } from './var-scope.js';
import { commentReturnType, commentType } from './syntax.js';

const scalarObjects = [0, '', false, 0n, Symbol()].map(Object);
/** As `scalarIn`, by the names of the required members, since the JavaScript form of the file has no types here. */
function scalarShape(type: ts.TypeLiteralNode): ClassRef['scalar'] {
  const keys = type.members.filter((m) => !m.questionToken).map((m) => m.name && memberKey(m.name));
  const [number, ...others] = scalarObjects.map((value) => keys.every((key) => key === undefined || key in value));
  return number ? 'number' : others.some(Boolean) ? 'other' : undefined;
}

type Declared = ObjectType & {
  sort: Sort;
  /** Set for a type such as uint8 or float64, but not for number. */
  numeric?: true;
  refinement?: string;
  nullable?: boolean;
  /** Set if the class has invariants. */
  class?: string;
};

const reference = ({
  type,
  union,
  unsure,
  known,
  array,
  sequence,
  elements,
  items,
  view,
  map,
  field,
}: ObjectType): ObjectType => ({
  type,
  union,
  unsure,
  known,
  array,
  sequence,
  elements,
  items,
  view,
  map,
  field,
});

/** A method with a contract. Its callees follow it in `functions`, and calls run their bodies. */
export interface LoweredMethod {
  declaration: Callable;
  /** What `Fn.relies` calls this proof. */
  key: string;
  /** The files with the proofs that the functions rely on. */
  proofs: string[];
  /** The code of the method and its callees. */
  texts: string[];
  functions: Fn[];
  /** The stable fields the root method takes from its graphics parameters. */
  graphics?: Libraries;
  /** Calls that link to a top-level trusted contract or proof after ordinary functions are lowered. */
  contractHelpers?: { name: string; params: Param['sort'][]; sort?: Sort; lemma?: true; loc: Location }[];
  /** The verified functions of the ordinary pass that the method calls, and those that their proofs need. */
  linkedFunctions?: CheckedSignature[];
  /** The method and all code that it runs: methods, constructors, getters and helper functions. */
  callees: ts.Node[];
  returnsVoid: boolean;
  /** How the method reads numbers. Integer literals are integers if a numeric type is in use. */
  policy: Policy;
  /** The same functions with fewer integers. See `inferNumbers`. */
  wider: () => Fn[] | undefined;
}

/** Locals turned out to be of the other kind, so the method has to be lowered again. */
class Again extends Error {}

const labelOf = (method: ts.Node) =>
  ts.isFunctionDeclaration(method)
    ? method.name!.text
    : `${(method.parent as ts.ClassDeclaration).name?.text}.${(method as Member).name?.getText() ?? 'constructor'}`;

/**
 * The name of a proof while the names of a run are not known: that a method keeps its contract, or that it keeps the one
 * of `base`. A module can be read twice, so a node is no key.
 */
function proofKey(method: ts.Node, base?: ts.Node) {
  const place = (node: ts.Node) => resolve(node.getSourceFile().fileName) + ':' + node.pos;
  return `${labelOf(method)} (${place(method)}${base ? ' as ' + place(base) : ''})`;
}

/** Stands for the proof that `method` keeps the contract of `base`, if it cannot be lowered. */
export function refusedOverride(method: Overridable, base: Overridable, loc: Location, reason: string): LoweredMethod {
  const refused = reason.startsWith(labelOf(method) + ' overrides')
    ? reason
    : `Cannot check ${labelOf(method)} against ${labelOf(base)}. ${reason}`;
  const key = proofKey(method, base);
  const none = { params: [], requires: [], ensures: [], body: [] };
  return {
    declaration: method,
    key,
    proofs: [],
    texts: [],
    functions: [{ name: key, loc, sort: 'number', ...none, overrides: proofKey(method), refused }],
    callees: [],
    returnsVoid: true,
    policy: { mixed: false, floating: true, defaultSort: 'float64' },
    wider: () => undefined,
  };
}

/** Lower `Class.method` or `Class.constructor`. Throws if anything in the method or its callees is unsupported. */
export function lowerMethod(
  source: ts.SourceFile,
  name: string,
  sources: MethodSources,
  methods = new Methods([source], sources),
  usage?: MethodFields,
  /** Read a plain number as a safe integer. */
  integers = false,
  /** The method of a base class whose contract the method has to keep. Nothing else is checked then. */
  base?: Overridable,
): LoweredMethod {
  // Whether the method uses a numeric type shows only while it is lowered.
  const found = { numeric: false, loop: false };
  const numbers = noNumbers();
  const attempt = (mixed: boolean, known = numbers) => {
    for (;;)
      try {
        known.names.clear();
        return lowerWith(source, name, mixed, sources, methods, found, integers, known, base);
      } catch (e) {
        if (!(e instanceof Again)) throw e;
      } finally {
        methods.checking = undefined;
      }
  };
  let lowered: ReturnType<typeof lowerWith> | undefined;
  try {
    lowered = attempt(false);
  } catch (e) {
    // A counter that starts at 0 is an integer only if numeric types are in use.
    if (!found.numeric && !found.loop) throw e;
    found.numeric = true;
  }
  if (!lowered || found.numeric) lowered = attempt(true);
  const { accesses, ...method } = lowered;
  if (usage) accesses.save(usage, method.functions[0]!.name);
  return {
    ...method,
    policy: { mixed: found.numeric, floating: !integers, defaultSort: integers ? 'number' : 'float64' },
    wider: () => {
      if (integers || !found.numeric) return undefined;
      try {
        const { functions } = attempt(true, withoutIntegers(numbers));
        return sameBodies(functions, method.functions) ? undefined : functions;
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        return undefined;
      }
    },
  };
}

/** A field that a body reads or writes, by the path from a parameter. The path is unknown for some locals. */
/** For an element of a view, the key is the field that holds the view. */
type Access = {
  root?: string;
  key: string;
  kind: 'read' | 'write';
  element?: true;
  type?: ClassRef;
  /** The field with the array, for a write of an element or of the length. */
  array?: { field?: ObjectType['field'] };
};
/** The path of an object in its constructor, for the caller. */
const fresh = '#new';
/** The path of an object that a method made with `new`, with a number. Other objects can have it since. */
const local = '#made';
const isMade = (path = '') => path.startsWith(local) && !path.includes('.');
/** What an assignment writes. The id names its temporaries. */
type Place = {
  object: Expr;
  key: string;
  index?: Expr;
  declared: Declared;
  id: number;
  /** Whether the key is the length of an object that can be an array. */
  resizes?: boolean;
  view?: ViewName;
};
/**
 * A field that can hold null or undefined, or one of these literals, which has no domain. The kind is 0 for null, 1
 * for undefined and any other integer for a value. Only a number has its value in the field itself.
 */
type Nullish = { kind: Expr; domain?: NullableDomain; object?: Expr; value?: Typed; declared?: Declared };
/** What the contract of a method says that a field holds. */
type Stated = 'sequence' | 'array' | 'capacity' | 'view' | 'integer' | 'flag' | 'owner';

const viewType = (type: ts.TypeNode | undefined) => {
  const named = namedType(type);
  return named && viewNamed(globalName(named));
};

const isAccess = (node: ts.Node): node is ts.AccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

const some = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || !!ts.forEachChild(node, (child) => some(child, test));

type Member = ts.MethodDeclaration | ts.AccessorDeclaration;
/** A method or an accessor, or a constructor or a function with one return that a method calls. */
type Callable = Member | ts.ConstructorDeclaration | ts.FunctionDeclaration;

/** Whether the method is declared void, or has no result type and returns no value. */
function isVoid(method: Callable): boolean {
  const type = returnType(method);
  if (type) return type.kind === ts.SyntaxKind.VoidKeyword;
  return !some(method.body!, (node) => ts.isReturnStatement(node) && !!node.expression);
}

/** A synchronous promise constructor can schedule its resolver without accessing the method receiver. */
function timerPromise(method: Callable) {
  if (
    !ts.isMethodDeclaration(method) ||
    isAsync(method) ||
    method.parameters.length !== 1 ||
    returnType(method)?.getText() !== 'Promise<unknown>' ||
    method.body?.statements.length !== 1
  )
    return false;
  const delay = method.parameters[0]!;
  const line = method.body.statements[0]!;
  if (
    !ts.isIdentifier(delay.name) ||
    delay.initializer ||
    delay.dotDotDotToken ||
    delay.questionToken ||
    commentType(delay)?.kind !== ts.SyntaxKind.NumberKeyword ||
    !ts.isReturnStatement(line) ||
    !line.expression ||
    !ts.isNewExpression(line.expression)
  )
    return false;
  const { expression, arguments: args } = line.expression;
  if (
    !ts.isIdentifier(expression) ||
    expression.text !== 'Promise' ||
    !isGlobal(expression) ||
    args?.length !== 1 ||
    !ts.isArrowFunction(args[0]!)
  )
    return false;
  const executor = args[0]!;
  const resolve = executor.parameters[0];
  const timer = executor.body;
  if (
    executor.modifiers ||
    executor.parameters.length !== 1 ||
    !resolve ||
    !ts.isIdentifier(resolve.name) ||
    resolve.dotDotDotToken ||
    resolve.initializer ||
    resolve.name.text === delay.name.text ||
    !ts.isCallExpression(timer) ||
    timer.questionDotToken ||
    !ts.isIdentifier(timer.expression) ||
    timer.expression.text !== 'setTimeout' ||
    !isGlobal(timer.expression) ||
    timer.arguments.length !== 2
  )
    return false;
  const [callback, ms] = timer.arguments;
  return (
    !!callback &&
    ts.isIdentifier(callback) &&
    callback.text === resolve.name.text &&
    !!ms &&
    ts.isIdentifier(ms) &&
    ms.text === delay.name.text
  );
}

const scalars = new Set([
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.BigIntKeyword,
]);
const collections = new Set(['Map', 'Set', 'ReadonlyMap', 'ReadonlySet']);

/**
 * Whether the sort of a type and its numeric domain say all there is to know about it. A literal union says
 * more, and nobody reports a value outside it.
 */
function plain(node: ts.TypeNode): boolean {
  if (ts.isTypeOperatorNode(node)) return ts.isArrayTypeNode(node.type) && plain(node.type);
  if (ts.isArrayTypeNode(node)) return plain(node.elementType);
  if (scalars.has(node.kind) || jsdocNumericName(node)) return true;
  if (!ts.isTypeReferenceNode(node) || !collections.has(node.typeName.getText())) return false;
  return !!node.typeArguments?.every(plain);
}

const canBeUndefined = (type: ts.TypeNode | undefined) => !!type && unionMembers(type).includes('undefined');

/** A type without null and undefined, or undefined if several types are left. */
function present(type: ts.TypeNode): ts.TypeNode | undefined {
  const rest = unionMembers(type).filter((member) => typeof member !== 'string');
  return rest.length === 1 ? rest[0] : undefined;
}

// Expose only numeric keys to the record heap. A read or write of any omitted key fails in data().
function parameterRecord(node: ts.TypeLiteralNode) {
  const keys = new Set<string>();
  const record = new Map<string, ts.TypeNode>();
  for (const member of node.members) {
    if (
      !ts.isPropertySignature(member) ||
      !ts.isIdentifier(member.name) ||
      member.questionToken ||
      member.modifiers?.length ||
      !member.type ||
      member.name.text === '__proto__' ||
      member.name.text !== member.name.getText() ||
      keys.has(member.name.text)
    )
      return;
    keys.add(member.name.text);
    const inner = present(member.type);
    if (inner && ts.isTypeLiteralNode(inner)) continue;
    if (member.type.kind !== ts.SyntaxKind.NumberKeyword && jsdocNumericName(member.type) !== 'float64') return;
    record.set(member.name.text, member.type);
  }
  if (record.size) return { file: node.getSourceFile(), name: '<record>', record };
}

/** `a ?? b` or `a || b`. */
const isFallback = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && /^(?:\?\?|\|\|)$/.test(node.operatorToken.getText());

/** Whether a caller can leave the argument out, which gives undefined. A tag can say so with `[x]`. */
const canBeOmitted = (param: ts.ParameterDeclaration) =>
  !param.initializer &&
  (canBeUndefined(commentType(param)) || ts.getJSDocParameterTags(param).some((tag) => tag.isBracketed));

/** What a parameter can be instead of a value, if it can be only one of null and undefined. */
function missingKind(param: ts.ParameterDeclaration): 'null' | 'undefined' | undefined {
  const type = commentType(param);
  const none = !!type && unionMembers(type).includes('null');
  const omitted = canBeOmitted(param);
  return none === omitted ? undefined : none ? 'null' : 'undefined';
}

/** Whether a parameter has `null` as its default. */
const isNullByDefault = ({ initializer }: ts.ParameterDeclaration) => initializer?.kind === ts.SyntaxKind.NullKeyword;

/** Whether a parameter without a default is a scalar that can be undefined. */
function optionalScalar(param: ts.ParameterDeclaration): boolean {
  const type = commentType(param);
  const value = !!type && canBeOmitted(param) && present(type);
  return !!value && (scalars.has(value.kind) || !!jsdocNumericName(value));
}

/** A required scalar may have null as a value even when the caller cannot omit it. */
function nullableScalar(param: ts.ParameterDeclaration): boolean {
  const type = commentType(param);
  const value = type && unionMembers(type).includes('null') && present(type);
  return !!value && (scalars.has(value.kind) || !!jsdocNumericName(value));
}

/** A method that reads an array as a sequence of values. */
function arrayRead({ parent }: ts.Expression) {
  return (
    ts.isPropertyAccessExpression(parent) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent &&
    /^(?:some|every|includes|indexOf|lastIndexOf|find(?:Last)?(?:Index)?|map|flatMap|filter|slice|join|reduce)$/.test(
      parent.name.text,
    )
  );
}

/** The uses of the `const` that an expression gives its value, as in `const xs = this.xs`. */
function localUses({ parent }: ts.Expression, method: Callable, checker: ts.TypeChecker): ts.Identifier[] {
  if (!ts.isVariableDeclaration(parent) || !(parent.parent.flags & ts.NodeFlags.Const)) return [];
  const local = checker.getSymbolAtLocation(parent.name);
  const found: ts.Identifier[] = [];
  some(method.body!, (node) => {
    if (ts.isIdentifier(node) && node !== parent.name && checker.getSymbolAtLocation(node) === local) found.push(node);
    return false;
  });
  return found;
}

/** `this.key = value;`, where the value is a name. */
function keptStore(node: ts.Node) {
  const store = ts.isExpressionStatement(node) ? node.expression : undefined;
  return store &&
    ts.isBinaryExpression(store) &&
    store.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(store.left) &&
    store.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(store.right)
    ? { target: store.left, value: store.right }
    : undefined;
}

/**
 * Whether a constructor only keeps a parameter, as in `this.items = items;`. Such an array needs no value in a proof,
 * which then knows nothing about the field and cannot use it.
 */
function keptIn(constructor: Callable, { name, dotDotDotToken }: ts.ParameterDeclaration): boolean {
  const other = (node: ts.Node) =>
    ts.isIdentifier(node) &&
    node !== name &&
    node.text === name.getText() &&
    !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
    keptStore(node.parent.parent)?.value !== node;
  return ts.isIdentifier(name) && !dotDotDotToken && !some(constructor, other);
}

/**
 * The argument for a parameter that a constructor only keeps: `[]`, null or undefined. Nothing checks the elements of a
 * new array against the type of the parameter, and an array with a name could change through the new object.
 */
function keptArgument(call: ts.Node, arg: ts.Expression | undefined, param: ts.ParameterDeclaration): Expr {
  const type = ts.getJSDocType(param)!;
  const none = arg?.kind === ts.SyntaxKind.NullKeyword;
  const fits = !arg ? canBeOmitted(param) : none ? unionMembers(type).includes('null') : isEmptyArray(arg);
  if (!fits)
    fail(
      arg ?? call,
      `The constructor only keeps ${param.name.getText()}, so nothing checks or knows the elements of the array. Pass [], or null if its type ${type.getText()} has it`,
    );
  return { kind: 'literal', value: !!arg && !none, loc: location(arg ?? call) };
}

/** Keep just plain scalars. Nothing checks numeric refinements on stores through another reference. */
function storedScalars(declared: ts.TypeNode, number: 'number' | 'float64') {
  const type =
    ts.isTypeOperatorNode(declared) && declared.operator === ts.SyntaxKind.ReadonlyKeyword ? declared.type : declared;
  const item = ts.isArrayTypeNode(type)
    ? type.elementType
    : ts.isTypeReferenceNode(type) && type.typeName.getText() === 'Array'
      ? type.typeArguments?.[0]
      : undefined;
  if (item?.kind === ts.SyntaxKind.NumberKeyword) return arrayOf(number);
  if (item?.kind === ts.SyntaxKind.StringKeyword) return arrayOf('string');
  if (item?.kind === ts.SyntaxKind.BooleanKeyword) return arrayOf('boolean');
  if (item?.kind === ts.SyntaxKind.BigIntKeyword) return arrayOf('bigint');
}

/** Whether a type is `number[]` or another such array, of which only the length is on the heap. */
const isScalarArray = (type?: ts.TypeNode) => !!type && !numberElement(type) && !!storedScalars(type, 'float64');

const tupleElement = (type?: ts.TypeNode) =>
  type && ts.isArrayTypeNode(type) && ts.isTupleTypeNode(type.elementType) ? type.elementType : undefined;

/** The arrays that stand for an array of plain objects. */
const arrayInputs = ({ name, sort }: NonNullable<Fn['records']>[number]): Param[] =>
  fieldArrays(name, sort as Shape).map(({ refinement, ...field }) => ({
    ...field,
    ...(refinement && { refinement: refinement + '[]' }),
  }));

/** The places that name a field of the receiver. Another function has its own `this`. */
function ownFields(method: ts.Node): ts.PropertyAccessExpression[] {
  const found: ts.PropertyAccessExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) found.push(node);
    if (node === method || ts.isArrowFunction(node) || !(ts.isFunctionLike(node) || ts.isClassLike(node)))
      ts.forEachChild(node, visit);
  };
  visit(method);
  return found;
}

/** The numeric type such as uint8 in the declaration of a field. */
function rangeOf(field: ts.Symbol | undefined, checker: ts.TypeChecker): string | undefined {
  const node = field?.declarations?.map((d) => (d as ts.PropertySignature).type ?? commentType(d)).find(Boolean);
  const type = scalarAnnotation(node);
  return numericAnnotationName(type, checker) ?? jsdocNumericName(type);
}

/** The first field that has a numeric type in `to` and another one in `from`, also in an inner object. */
function looserField(
  from: ts.Type,
  to: ts.Type,
  checker: ts.TypeChecker,
  seen = new Set<ts.Type>(),
): { name: string; range: string } | undefined {
  if (from === to || seen.has(to)) return;
  seen.add(to);
  for (const field of checker.getPropertiesOfType(to)) {
    const given = checker.getPropertyOfType(from, field.name);
    if (!given) continue;
    const range = rangeOf(field, checker);
    if (range && rangeOf(given, checker) !== range) return { name: field.name, range };
    const inner = looserField(checker.getTypeOfSymbol(given), checker.getTypeOfSymbol(field), checker, seen);
    if (inner) return inner;
  }
}

/** The hidden field with the elements of the arrays of one sort. An array of numbers is never one of strings. */
const cellsOf = (sort: Sort) => '#array cells' + (sort === 'number' || sort === 'float64' ? '' : ' ' + sort);

function onlyReadsLength(declaration: ts.MethodDeclaration, param: ts.ParameterDeclaration) {
  return (
    !!declaration.body &&
    !some(
      declaration.body,
      (n) =>
        ts.isIdentifier(n) &&
        n.text === param.name.getText() &&
        !(
          ts.isPropertyAccessExpression(n.parent) &&
          n.parent.expression === n &&
          n.parent.name.text === 'length' &&
          !isWritten(n.parent)
        ),
    )
  );
}

const isLength = (node: ts.Node) => ts.isPropertyAccessExpression(node) && node.name.text === 'length';

/** `xs.push(x)` or `xs.pop()` as a statement. */
const isResized = (node: ts.Node) =>
  ts.isPropertyAccessExpression(node) &&
  ['push', 'pop'].includes(node.name.text) &&
  ts.isCallExpression(node.parent) &&
  node.parent.expression === node &&
  ts.isExpressionStatement(node.parent.parent);

/** The first value of a local. Undefined if two locals have the name. */
function firstValue(body: ts.Node, name: string): ts.Expression | undefined {
  const declared: ts.VariableDeclaration[] = [];
  let assigned: ts.Expression | undefined;
  some(body, (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name) declared.push(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      if (node.left.getText() === name) assigned ??= node.right;
    return false;
  });
  return declared.length === 1 ? (declared[0]!.initializer ?? assigned) : undefined;
}

/** `out ||= new C()`, `out ??= new C()` or a projected structural output default. */
const isObjectDefault = (
  node: ts.Node,
): node is ts.BinaryExpression & { left: ts.Identifier; right: ts.NewExpression | ts.ObjectLiteralExpression } =>
  ts.isBinaryExpression(node) &&
  [ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(node.operatorToken.kind) &&
  ts.isIdentifier(node.left) &&
  (ts.isNewExpression(node.right) || ts.isObjectLiteralExpression(node.right));

/** The default that a body gives a parameter before anything else reads it, also a contract. */
function bodyDefault({ body }: Callable, name: string): ts.NewExpression | ts.ObjectLiteralExpression | undefined {
  const first = body!.statements.find((node) => some(node, (at) => ts.isIdentifier(at) && at.text === name));
  const effect = first && ts.isExpressionStatement(first) && first.expression;
  return effect && isObjectDefault(effect) && effect.left.text === name ? effect.right : undefined;
}

/** The test and the annotations of a loop run, and the contract of a method does not. */
const inLoop = (node: ts.Node) => !!ts.findAncestor(node, (parent) => ts.isIterationStatement(parent, false));

/** The statement in the file that has the contracts as code. Both files have the same statements in the same places. */
function withContracts<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(sources: MethodSources, statement: T) {
  const file = statement.getSourceFile();
  const { source, checker } = sources.read(file);
  return { file, checker, copy: source.statements[file.statements.indexOf(statement)] as T };
}

/** The method in the file that has the contracts as code. */
function withContract(sources: MethodSources, method: Callable) {
  const statement = ts.isFunctionDeclaration(method) ? method : (method.parent as ts.ClassDeclaration);
  const { file, checker, copy } = withContracts(sources, statement);
  const source = copy.getSourceFile();
  const declaration = ts.isClassDeclaration(copy)
    ? (copy.members[(statement as ts.ClassDeclaration).members.indexOf(method as Member)] as Callable)
    : copy;
  // Such as a local that is declared twice.
  const { bindDiagnostics } = source as ts.SourceFile & { bindDiagnostics: readonly ts.Diagnostic[] };
  if (bindDiagnostics.some(({ start = 0 }) => declaration.pos <= start && start < declaration.end))
    fail(method, 'Expected valid declarations');
  return { declaration, checker, file };
}

interface Body {
  method: Callable;
  /** What the caller knows of array lengths and arguments, if the body depends on it. */
  sizes: string;
  initialized?: string;
  fn: Fn;
  type: ClassRef;
  copy: Callable;
  file: ts.SourceFile;
  views: Views;
  result?: Declared;
  part?: Part;
  /** The names of the parameters that a constructor only keeps. See `keptIn`. */
  kept: Set<string>;
}
type Frame = NonNullable<Fn['callFrame']>;
/** A checked frame, a call that can run an override, or a proof of an override (`runs`). */
type Part = { overrides: Overridable[]; frame?: Frame } | { runs: Overridable };

/** One heap and one set of observations for a root method and all the callees it expands. */
class MethodState {
  constructor(private readonly methods: Methods) {}
  readonly contractHelpers: NonNullable<LoweredMethod['contractHelpers']> = [];
  readonly linkedFunctions: CheckedSignature[] = [];
  readonly accessed = new Map<Fn, Access[]>();
  /** The fields of browser objects that each body and its contract use. */
  readonly pages = new Map<Fn, PageFields>();
  readonly heap: HeapField[] = [];
  /** The fields that keep an argument of which nothing is known. See `keptIn`. */
  readonly keptFields = new Map<string, ts.Node>();
  readonly omittedNumbers = new Set<ts.ParameterDeclaration>();
  readonly undefinedFields = new Set<string>();
  /** A read of the size of an object without a known class, which can be a map. */
  sized: ts.Node | undefined;
  /** Whether the method changes a map in a field or makes one. */
  changesMap = false;
  readonly lowered: Body[] = [];
  readonly graphicsInputs: Libraries = new Map();
  readonly active = new Set<ts.Node>();
  /** Every class in use that has invariants, by its name in the clauses. */
  readonly invariant = new Map<ts.ClassDeclaration, { name: string; known?: true }>();
  readonly invariants: NonNullable<Fn['invariants']> = [];
  readonly globals: NonNullable<Fn['globals']> = [];
  readonly scratch = new Scratch();
  // Only the immediate result of the fluent call carries this fact.
  readonly scratchFields = new WeakMap<Expr, string | undefined>();
  readonly expandedGetters = new Set<ts.Node>();
  /** The numeric types of array elements, which an alias can name outside the method. */
  readonly elementTypes = new Set<string>();
  /** The callees that need not be the standard methods with their names. */
  readonly own = new Set<ts.Node>();
  /** The fields that a write gives another object, so a path through one need not lead to the object at entry. */
  readonly replaced = new Set<string>();
  /** The fields without a type that a precondition says are null. */
  readonly absent = new Map<string, ts.Node>();
  /** An `async` method or function that runs. Any code can run at its `await`. */
  waiting: Callable | undefined;
  /** The classes of the objects that the checked method makes for omitted arguments. */
  readonly newDefaults: ClassRef[] = [];
  readsCell: ts.Node | undefined;
  indexedCell: ts.Node | undefined;
  fixedCell: ts.Node | undefined;
  storesCell: ts.Node | undefined;
  /** What the method does to an array whose new elements the model does not have. */
  unknownCells: string | undefined;
  resizes: ts.Node | undefined;
  scansInstances = false;
  notified: ts.Node | undefined;
  /**
   * The fields of the plain objects in arrays that the method reads as values, and the fields with these arrays. A write
   * to one of them, through any object, could change such a value.
   */
  readonly stableKeys = new Set<string>();
  readonly optionalReceivers = new Set<string>();
  optionalTuple: ts.ElementAccessExpression | undefined;
  // Direct resets update the heap and the scalar array parameter together.
  // A write through an alias, even one in a callee, cannot update the parameter.
  readonly scalarKeys = new Set<string>();
  readonly resets = new Set<Access>();
  readonly recordUpdates = new Set<Access>();

  // Imported helpers can be parsed more than once. Detect a cycle before trying to infer
  // the result of another call from its first return.
  readonly inferring = new Set<string>();
  selfCall: ts.Node | undefined;
  // Two unrelated classes may declare the same scalar field with different
  // types. Only split read-only slots with explicit, disjoint owners.
  private readonly owners = new Map<string, Map<Sort, Set<ClassRef | undefined>>>();
  nonArrayLength = false;
  field(name: string, declared: Declared | Omit<HeapField, 'name'>, node: ts.Node, owner?: ClassRef) {
    if (name === 'length' && declared !== lengthField) this.nonArrayLength = true;
    const byType = this.owners.get(name) ?? new Map<Sort, Set<ClassRef | undefined>>();
    this.owners.set(name, byType);
    const classes = byType.get(declared.sort) ?? new Set<ClassRef | undefined>();
    byType.set(declared.sort, classes.add(owner));
    if (byType.size > 1) {
      for (const [other, refs] of byType)
        if (other !== declared.sort && [...refs].some((ref) => this.methods.mayBeSame(ref, owner)))
          fail(node, 'Conflicting declared types for the field ' + name);
    }
    const slot = byType.keys().next().value === declared.sort ? name : '#' + declared.sort + '.' + name;
    const { sort, refinement, nullable, class: type } = declared;
    const keys = 'keys' in declared && declared.keys;
    const known = this.heap.find((other) => other.name === slot);
    // One method can use the length of an array and that of a typed array, which can be greater.
    if (
      known &&
      name === 'length' &&
      known.sort === sort &&
      [known.refinement, refinement].includes(viewLength.refinement)
    )
      known.refinement = viewLength.refinement;
    else if (!known)
      this.heap.push({
        name: slot,
        sort,
        ...(refinement && { refinement }),
        ...(nullable && { nullable }),
        ...(type && { class: type }),
        ...(keys && { keys }),
      });
    else if (
      known.sort !== sort ||
      known.refinement !== refinement ||
      !!known.nullable !== !!nullable ||
      known.class !== type
    )
      fail(node, 'Conflicting declared types for the field ' + name);
    return slot;
  }
}

function lowerWith(
  source: ts.SourceFile,
  name: string,
  mixed: boolean,
  sources: MethodSources,
  methods: Methods,
  found: { numeric: boolean; loop: boolean },
  integers: boolean,
  numbers: Numbers,
  base?: Overridable,
) {
  const context = new MethodState(methods);
  const field = context.field.bind(context);
  const {
    contractHelpers,
    linkedFunctions,
    accessed,
    pages,
    heap,
    keptFields,
    omittedNumbers,
    undefinedFields,
    lowered,
    graphicsInputs,
    active,
    invariant,
    invariants,
    globals,
    scratch,
    scratchFields,
    expandedGetters,
    elementTypes,
    own,
    replaced,
    absent,
    newDefaults,
    stableKeys,
    optionalReceivers,
    scalarKeys,
    resets,
    recordUpdates,
    inferring,
  } = context;
  const plainSort: 'number' | 'float64' = integers ? 'number' : 'float64';
  const number: Declared = { sort: plainSort };
  /** A type that says nothing about the value but that it is a number. */
  const isPlain = (declared?: Declared) => declared?.sort === plainSort && !declared.refinement;
  const same = (a: Part | undefined, b: Part | undefined) =>
    (a && 'overrides' in a) === (b && 'overrides' in b) &&
    !!(a && 'overrides' in a && a.frame) === !!(b && 'overrides' in b && b.frame);
  /** Whether a field is the length of an object that can be an array: any object but one of a class. */
  const sizesArray = (key: string, type?: ClassRef) =>
    key === 'length' && typeof (type && methods.kindOfName(type)) !== 'object';
  /** What the name of a numeric type says. */
  function numericType(refinement: string, node: ts.Node): Declared {
    found.numeric = true;
    // The sort says all there is to know about some of these types.
    const domain = numericRefinement(refinement, '', location(node), false);
    return { sort: numericSort(refinement)!, numeric: true, ...(domain && { refinement }) };
  }

  function scalarField({ numeric, text, bigint }: NullableDomain, node: ts.Node): Declared | undefined {
    if (bigint) return { sort: 'bigint' };
    if (text) return { sort: 'string', ...(text !== true && { refinement: text }) };
    if (numeric) return numeric === 'number' ? number : numericType(numeric, node);
  }

  /** An array of numbers that the program can change. */
  function numberArray(element: string, node: ts.Node): Declared {
    const same = element === 'number' || isPlain(numericType(element, node));
    return { sort: 'object', array: true, known: true, ...(!same && { items: element }) };
  }

  // Function is structural. In particular the name alone does not imply callability.
  const stringOrFunction = (node: ts.TypeNode) =>
    ts.isUnionTypeNode(node) &&
    node.types.length === 2 &&
    node.types.some((t) => t.kind === ts.SyntaxKind.StringKeyword) &&
    node.types.some(
      (t) =>
        ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === 'Function' && !t.typeArguments,
    );

  /** The type of a JSDoc annotation, or undefined if it is neither a scalar nor an object of a known class. */
  function declaredType(node: ts.TypeNode | undefined): Declared | undefined {
    if (!node) return;
    if (ts.isParenthesizedTypeNode(node)) return declaredType(node.type);
    // A primitive already excludes null. Keep nullable and composite types on their own paths.
    if (ts.isJSDocNonNullableType(node) && scalars.has(node.type.kind)) return declaredType(node.type);
    const refinement = jsdocNumericName(node);
    if (refinement) return numericType(refinement, node);
    if (node.kind === ts.SyntaxKind.NumberKeyword) return number;
    if (node.kind === ts.SyntaxKind.BooleanKeyword) return { sort: 'boolean' };
    if (node.kind === ts.SyntaxKind.StringKeyword) return { sort: 'string' };
    if (node.kind === ts.SyntaxKind.BigIntKeyword) return { sort: 'bigint' };
    const listed = listedValues(node);
    if (listed) return { sort: 'string', refinement: listed };
    if (stringOrFunction(node)) return { sort: 'unknown' };
    const mixed = booleanOrLiterals(node);
    if (mixed) return { sort: 'unknown', refinement: mixed };
    const element = numberElement(node);
    if (element) return numberArray(element, node);
    // The name of a class that is not found can be that of a number, or of another type with null.
    const orNull = (type?: Declared): Declared | undefined =>
      type?.sort === 'object' && !type.unsure ? { ...type, nullable: true } : undefined;
    if (ts.isJSDocNullableType(node)) return orNull(declaredType(node.type));
    if (ts.isUnionTypeNode(node)) {
      const isNull = (t: ts.TypeNode) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
      const union = node.types.flatMap((t) => namedType(t) ?? []);
      const known = (type: ClassRef) =>
        !type.element && !type.generic && !(methods.classDeclaration(type) && methods.invariants(type).length);
      if (union.length === node.types.length && union.every(known))
        return { sort: 'object', union, ...(union.some((type) => methods.mayBeNumber(type)) && { unsure: true }) };
      const rest = node.types.filter((t) => !isNull(t));
      return rest.length === 1 && node.types.length === 2 ? orNull(declaredType(rest[0])) : undefined;
    }
    const type = namedType(node);
    // The dictionary can be stored by identity. It declares no readable fields.
    if (
      type &&
      globalName(type) === 'Record' &&
      ts.isTypeReferenceNode(node) &&
      node.typeArguments?.length === 2 &&
      node.typeArguments[0]!.kind === ts.SyntaxKind.StringKeyword &&
      node.typeArguments[1]!.kind === ts.SyntaxKind.AnyKeyword
    )
      return { sort: 'object', known: true, type: { file: node.getSourceFile(), name: '<object>', record: new Map() } };
    const elements = type?.element;
    if (elements && !elements.element && !elements.generic && methods.classDeclaration(elements))
      return { sort: 'object', array: true, elements, known: true };
    const view = !type?.element && viewType(node);
    if (view) return { sort: 'object', ...(view !== 'Float64Array' && { type }), view, known: true };
    if (!type || type.element || (type.generic && type.name !== 'Object')) return;
    const cls = methods.classDeclaration(type);
    const invariantClass = cls && classOf(type, node);
    const resolved = !type.hidden && !cls && sources.read(type.file).objectType(type.name);
    const tag = cls && ts.getJSDocTags(cls).find((t) => t.tagName.text === 'scalar');
    const scalar = tag && (ts.getTextOfJSDocComment(tag.comment)?.trim() === 'number' ? 'number' : 'other');
    return {
      sort: 'object',
      type: scalar ? { ...type, scalar } : type,
      ...((cls ?? resolved) && { known: true }),
      ...(invariantClass && { class: invariantClass }),
      ...(!resolved && methods.mayBeNumber(type) && { unsure: true }),
    };
  }

  // Object keys carry identity alone. An empty record makes every field access fail.
  function objectKey(node: ts.TypeNode | undefined): Declared | undefined {
    if (node?.kind === ts.SyntaxKind.ObjectKeyword)
      return { sort: 'object', known: true, type: { file: node.getSourceFile(), name: '<object>', record: new Map() } };
    return declaredType(node);
  }

  /** The type of a field, which can also be a map. A parameter with such a type is a value of its own. */
  function fieldType(node: ts.TypeNode | undefined, owner: ClassRef, key: string): Declared | undefined {
    const base = node && present(node);
    if (base && ts.isTypeReferenceNode(base) && !base.typeArguments && !canBeUndefined(node)) {
      const form = sources.generated?.get(resolve(owner.file.fileName));
      const cls = form?.source.statements.find(
        (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === owner.name,
      );
      const member = cls?.members.find((m) => ts.isPropertyDeclaration(m) && m.name.getText() === key);
      const tagged =
        member?.name &&
        form?.tagged(member.name.getStart(), { mixed, floating: !integers, defaultSort: plainSort, method: true });
      if (
        tagged &&
        tagged.every(
          (f) =>
            !f.optional &&
            !f.cases &&
            !f.array &&
            (f.tag || !f.refinement) &&
            typeof f.sort === 'string' &&
            !isNullable(f.sort) &&
            f.sort !== 'unknown',
        )
      ) {
        for (const f of tagged) stableKeys.add(f.name);
        return {
          sort: 'object',
          known: true,
          nullable: !!nullableDomain(node)?.null,
          type: { file: owner.file, name: base.getText(), record: new Map(), tagged },
        };
      }
    }

    if (
      node &&
      ts.isTypeOperatorNode(node) &&
      node.operator === ts.SyntaxKind.ReadonlyKeyword &&
      ts.isArrayTypeNode(node.type) &&
      node.type.elementType.kind === ts.SyntaxKind.NumberKeyword
    )
      return { sort: 'object', array: true, known: true };
    if (node && nullableDomain(node)?.null && !canBeUndefined(node)) {
      const presentType = present(node);
      const record = presentType && ts.isTypeLiteralNode(presentType) && classFieldType(presentType, true);
      if (record && typeof record === 'object') {
        const scalar = scalarShape(presentType);
        return { sort: 'object', known: true, nullable: true, type: { ...record, ...(scalar && { scalar }) } };
      }
    }
    const declared = declaredType(node);
    const type = !declared && node && present(node);
    if (!type || canBeUndefined(node)) return declared;
    const map = mapType(type, plainSort, objectKey);
    if (!map || methods.kindOfName(namedType(type)!) !== map.name) return;
    return { sort: 'object', map, known: true, ...(unionMembers(node!).includes('null') && { nullable: true }) };
  }

  /** The value of a parameter without an argument. A body can give an object in its first use of the parameter. */
  function defaultOf(method: Callable, param: ts.ParameterDeclaration): ts.Expression | undefined {
    if (param.initializer || !ts.isIdentifier(param.name)) return param.initializer;
    const { text } = param.name;
    return bodyDefault(withContract(sources, method).declaration, text) && bodyDefault(method, text);
  }

  // ponytail: an array that only a callee changes counts as read, so the call is refused. Write in the method itself, or
  // follow the calls here.
  /** Whether a method can write to an array parameter or store the array in a field. */
  const needsArrayIdentity = (method: Callable, param: ts.ParameterDeclaration) =>
    some(
      method.body!,
      (node) =>
        (ts.isElementAccessExpression(node) && node.expression.getText() === param.name.getText() && isWritten(node)) ||
        (ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(node.left) &&
          node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          ts.isIdentifier(node.right) &&
          node.right.text === param.name.getText() &&
          numberElement(commentType(param)) === 'float64'),
    );

  /** What the type of a parameter says, or that of the result. A readonly array is a sequence, which is no object. */
  function annotated(method: Callable, param?: ts.ParameterDeclaration) {
    const node = param ? commentType(param) : returnType(method);
    // A setter's @type can state the input contract even when TypeScript infers any.
    // An explicit parameter type takes precedence. Never narrow an inferred getter type.
    if (!node && param && ts.isSetAccessorDeclaration(method) && method.parameters.length === 1) {
      const input = commentType(method);
      if (input && scalars.has(input.kind)) {
        const { declaration, checker } = withContract(sources, method);
        const inferred = checker.getTypeAtLocation(declaration.parameters[0]!);
        const annotation = commentType(declaration);
        if (!annotation || !checker.isTypeAssignableTo(inferred, checker.getTypeFromTypeNode(annotation)))
          fail(param, 'The setter @type conflicts with its inferred parameter type. Declare the input with @param');
        return { declared: declaredType(input), supported: true, problem: undefined };
      }
    }
    if (!node) return;
    if (param && ts.isUnionTypeNode(node) && ts.isMethodDeclaration(method) && node.types.length === 2) {
      const refinement = numberOrString(node);
      const members = node.types.map(namedType);
      const member = members.find((t) => t && !t.element && !t.generic);
      const element = members.find((t) => t?.element)?.element;
      const list = member && element && methods.classDeclaration(member) && methods.sameType(member, element);
      if (refinement || list) {
        const declared: Declared = { sort: 'unknown', ...(refinement && { refinement }) };
        return { declared, supported: true, problem: undefined };
      }
    }
    if (param && node.kind === ts.SyntaxKind.UnknownKeyword && ts.isMethodDeclaration(method)) {
      const declared: Declared = { sort: 'unknown' };
      return { declared, supported: true, problem: undefined };
    }
    // Readonly changes the type of a reference without copying the returned instance.
    if (!param && ts.isTypeReferenceNode(node) && node.typeArguments?.length === 1) {
      const wrapper = namedType(node);
      const inner = node.typeArguments[0]!;
      const instance = namedType(inner);
      if (
        wrapper &&
        globalName(wrapper) === 'Readonly' &&
        instance &&
        !instance.generic &&
        !instance.element &&
        methods.classDeclaration(instance)
      ) {
        return { declared: declaredType(inner), supported: true, problem: undefined };
      }
    }
    const atOnce = () => {
      const { declaration, checker } = withContract(sources, method);
      return runsAtOnce(declaration, checker);
    };
    const ref = param && ts.isFunctionDeclaration(method) && namedType(node);
    const shape = (ref && methods.importedRecord(ref)) || node;
    const inline =
      param &&
      (ts.isMethodDeclaration(method) || ts.isFunctionDeclaration(method)) &&
      (!isAsync(method) || atOnce()) &&
      ts.isTypeLiteralNode(shape) &&
      !defaultOf(method, param) &&
      !canBeOmitted(param) &&
      parameterRecord(shape);
    if (inline) {
      const type = inline;
      // Use the ordinary object heap so the argument can alias the receiver.
      for (const key of type.record.keys()) methods.checkRecordField(key, param);
      const declared: Declared = { sort: 'object', type };
      return { declared, supported: true, problem: undefined };
    }
    if (param && !param.initializer && defaultOf(method, param)) {
      // The body replaces null and undefined.
      const given = present(node);
      const declared = given && declaredType(given);
      return { declared, supported: declared?.sort === 'object', problem: undefined };
    }
    const nil = param && (!param.initializer || isNullByDefault(param)) && missingKind(param);
    const object = nil && objectKey(present(node));
    if (object && object.type && object.known && !object.union && !object.unsure)
      return { declared: { ...object, nil, nullable: nil === 'null' }, supported: true, problem: undefined };
    const { declaration, checker } = withContract(sources, method);
    const copy = param ? declaration.parameters[method.parameters.indexOf(param)]! : declaration;
    const annotation = param ? commentType(copy) : returnType(copy);
    if (annotation && isDate(checker.getTypeFromTypeNode(annotation))) {
      const declared: Declared = { sort: 'unknown' };
      return { declared, supported: true, problem: undefined };
    }
    const array = arrayType(annotation, checker);
    if (!array) {
      const declared = objectKey(node);
      // An empty literal has identity but gives the caller no data fields.
      const [only, next] = method.body?.statements ?? [];
      if (
        !param &&
        only &&
        !next &&
        ts.isReturnStatement(only) &&
        only.expression &&
        ts.isObjectLiteralExpression(only.expression) &&
        !only.expression.properties.length &&
        declared?.type &&
        !declared.type.generic &&
        globalName(declared.type) === 'Object'
      )
        declared.type = { file: node.getSourceFile(), name: '<object>', record: new Map() };
      const problem = some(node, ts.isImportTypeNode)
        ? 'Types of other files are unsupported here. Write the type out, or import a class with `@import`'
        : undefined;
      return { declared, supported: !!declared || plain(node), problem };
    }
    const { type, element, readonly } = array;
    // The copy imports the numeric types, and a name of the file itself is no such type.
    const numeric = numericAnnotationName(element, checker) ?? jsdocNumericName(element);
    // A numeric array that the method only reads needs no heap identity.
    const reads =
      readonly || (!!numeric && (ts.isArrayTypeNode(type) || (!!param && !needsArrayIdentity(method, param))));
    const declared = reads ? undefined : numeric ? numberArray(numeric, node) : declaredType(type);
    // The names in the copy are those of the file.
    if (declared?.elements) declared.elements.file = node.getSourceFile();
    const text = element.getText();
    if (numeric) elementTypes.add(text);
    // The copy includes contract clauses as statements. Check every use before admitting a generic array.
    const generic =
      !!param &&
      readonly &&
      ts.isMethodDeclaration(declaration) &&
      ts.isClassDeclaration(declaration.parent) &&
      !!declaration.parent.typeParameters?.length &&
      !!(checker.getTypeFromTypeNode(element).flags & ts.TypeFlags.TypeParameter) &&
      onlyReadsLength(declaration, param);
    const scalar = !!numeric || scalars.has(element.kind) || generic;
    const named = namedType(element);
    const objects =
      named && methods.hasNoForm(named)
        ? supportedClass
        : readonly || ts.isArrayTypeNode(type)
          ? 'For objects of a class C, write Array<C>'
          : 'Objects need a class that can be found';
    const field =
      element.kind === ts.SyntaxKind.NumberKeyword ? ', or as Array<number> to return a field of that type' : '';
    const problem = scalar
      ? `Declare array results as readonly ${text}[]${field}`
      : `Arrays of ${text} are unsupported here. The elements can be numbers, strings, booleans, bigints, of a numeric type such as uint8, or plain objects with an interface or object type. ${objects}`;
    return { declared, supported: !!declared || (scalar && (readonly || !!param)), problem };
  }

  /** Check that each field of a plain object is data that no known class replaces and no known code gives another type. */
  function plainFields(
    type: ts.TypeNode,
    shape: Shape,
    ...[checker, file, instances]: [ts.TypeChecker, ts.SourceFile, boolean]
  ) {
    const named = namedType(type);
    // The names in the copy are those of the file.
    const ref = named && { ...named, file };
    const cls = ref && methods.classDeclaration(ref);
    if (cls && !instances && !(structural(cls) && sources.generated?.has(resolve(cls.getSourceFile().fileName))))
      fail(type, `${ref.name} is a class, so an array of its objects needs the type Array<${ref.name}>`);
    for (const { name, sort } of shape) {
      if (methods.accessor(ref, name)) fail(type, `${name} is a getter`);
      const written = ref && methods.fieldTypeNode(ref, name);
      if (ref && instances) {
        needsValue(ref, name, type);
        const plain = !written || written.kind === ts.SyntaxKind.NumberKeyword;
        if (plain && (sort === 'number' || sort === 'float64')) methods.checkNumber(ref, name);
        else methods.checkStores(ref, name);
      }
      stableKeys.add(name);
      if (typeof sort === 'string') continue;
      const field = members(type, checker)?.list.find(({ node }) => 'name' in node && node.name?.getText() === name);
      const inner = field && ((field.node as ts.PropertySignature).type ?? commentType(field.node));
      plainFields(
        (inner && present(inner)) ?? fail(type, `The type of ${name} is unsupported here`),
        sort,
        checker,
        file,
        instances,
      );
    }
  }

  /** Whether a name in the copy is that of a class, and not of an interface or an object type. */
  const realClass = (type: ClassRef, file: ts.SourceFile) => typeof methods.kindOfName({ ...type, file }) === 'object';

  /**
   * The fields of the plain objects in an array with this type in the copy, or undefined if it has anything else. With
   * `instances`, they can also be objects of a class, if the type is written as `C[]`.
   */
  function plainElements(
    type: ts.TypeNode | undefined,
    ...[checker, policy, file, instances = false]: [ts.TypeChecker, Policy, ts.SourceFile, boolean?]
  ) {
    const element = arrayType(type, checker)?.element;
    const named = namedType(element);
    if (!element || (named && realClass(named, file) && !(instances && ts.isArrayTypeNode(element.parent)))) return;
    const shape = elementsShape(type, checker, { ...policy, instances }, undefined, false);
    if (shape && maybeOf(shape))
      fail(element, 'Elements that can be null or undefined are unsupported in a class method');
    if (shape) plainFields(element, shape, checker, file, instances);
    return shape;
  }

  /** The array that stands for `this.items`, or undefined if the field holds anything else. */
  function storedArray(
    cls: ts.ClassDeclaration,
    key: string,
    ...[checker, policy, file]: [ts.TypeChecker, Policy, ts.SourceFile]
  ): NonNullable<Fn['records']>[number] | undefined {
    const name = 'this.' + key;
    const field = cls.members.find(
      (member) => ts.isPropertyDeclaration(member) && !isStaticMember(member) && member.name.getText() === key,
    );
    const stored =
      !field &&
      cls.members
        .find(ts.isConstructorDeclaration)
        ?.body?.statements.find(
          (s) =>
            ts.isExpressionStatement(s) &&
            ts.isBinaryExpression(s.expression) &&
            s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(s.expression.left) &&
            s.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
            s.expression.left.name.text === key,
        );
    const annotation = field ? commentType(field) : stored ? commentType(stored) : undefined;
    const element = arrayType(annotation, checker)?.element;
    if (
      !field &&
      !(
        element &&
        ts.isTypeLiteralNode(element) &&
        element.members.some((member) => {
          const named = ts.isPropertySignature(member) && namedType(member.type);
          return named && realClass(named, file);
        })
      )
    )
      return;
    const shape = plainElements(annotation, checker, policy, file, !field);
    if (!shape) return;
    const narrow = leaves(name, shape).find(({ refinement }) => refinement && refinement !== 'float64');
    if (narrow) fail(annotation!, `Nothing checks that other code stores only ${narrow.refinement} in ${narrow.name}`);
    return { name, sort: shape, array: true };
  }

  /** Lower the invariants of a class. Returns its name in them, or undefined if it has none. */
  function classOf(type: ClassRef, node: ts.Node): string | undefined {
    if (!methods.invariants(type).length) return;
    const cls = methods.resolve(type);
    const broken = methods.brokenInvariant(cls) ?? methods.uncheckedSubclass(cls);
    if (broken) fail(node, broken);
    const found = invariant.get(cls);
    // Each object would lead to another one.
    if (found && !found.known) fail(node, 'An invariant that leads to an object of its own class is unsupported');
    if (found) return found.name;
    let id = type.name;
    while ([...invariant.values()].some((other) => other.name === id)) id += "'";
    const entry: { name: string; known?: true } = { name: id };
    invariant.set(cls, entry);
    invariants.push(
      ...inheritedInvariants(methods, cls, (base) => classOf(base, node), invariants, id, sequenceClause),
    );
    if (classInvariants(cls).length) {
      const { copy, checker, file } = withContracts(sources, cls);
      const declaration = copy.members.at(-1) as ts.MethodDeclaration;
      const { requires } = lowerCallable(type, declaration, true, { declaration, checker, file }).fn;
      invariants.push(...requires.map((expr) => ({ class: id, expr })));
    }
    entry.known = true;
    return id;
  }

  /** Gives `this.items` for `this.list` if the class has `get list() { return this.items; }`. */
  const storedIn = (type: ClassRef) => (path: string) => {
    const name = /^this\.(\w+)$/.exec(path)?.[1];
    const only = name && methods.accessor(type, name)?.body?.statements[0];
    const value = only && ts.isReturnStatement(only) ? only.expression : undefined;
    return value && ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword
      ? value.getText()
      : path;
  };

  /**
   * The classes with an invariant that a write to `x` can break in an object that the method does not know: one that
   * reads `this.child.x`, or one that reads `this.x` where the written object may be of the class, as a subclass.
   */
  function unknownObjects(accesses: Access[], at: Callable) {
    const writes = accesses.filter(({ root: path, kind, element }) => kind === 'write' && !element && path !== fresh);
    if (!writes.length) return [];
    return methods.withInvariants().flatMap((cls) => {
      const { copy } = withContracts(sources, cls);
      const other = { file: cls.getSourceFile(), name: cls.name!.text };
      const getters = new Set<ts.Node>();
      let shared: string | undefined;
      const breaks = (node: ts.Node): boolean => {
        const reads = (keys: ReadonlySet<string>, write: Access) =>
          keys.has(write.key) || (keys.has(anyIndex) && !!write.array);
        const path = fieldPath(node);
        // A local of a getter can hold any object.
        if (!path)
          return (
            isAccess(node) && !ofGlobal(node) && writes.some((write) => reads(methods.dataKeys(readKey(node)), write))
          );
        const { parent } = node;
        // `boundedSequence(this.items, 9)` reads the length.
        if (
          ts.isCallExpression(parent) &&
          parent.arguments[0] === node &&
          declarations.includes(parent.expression.getText())
        )
          path.push('length');
        const getter = methods.accessor(other, path[0]!);
        if (getter?.body && !getters.has(getter)) {
          getters.add(getter);
          if (some(getter.body, breaks)) return true;
        }
        let owner: ClassRef | undefined = other;
        let held: ObjectType['field'];
        return path.some((key, i) => {
          const holder = owner;
          const from = held;
          const next: ClassRef | string | undefined = holder?.element ?? (holder && methods.field(holder, key));
          owner = typeof next === 'object' ? next : undefined;
          held = { owner: holder, key };
          const keys = methods.dataKeys(key);
          // Two arrays that their fields make are not the same one, unless an object is.
          const apart = ({ array }: Access) => {
            if (!array || keys.size > 1) return false;
            shared = methods.sharedArray(array.field) ?? methods.sharedArray(from);
            if (shared) return false;
            const [{ owner: a, key: name }, { owner: b, key: held }] = [array.field!, from!];
            return name !== held || (i === 1 && !!a && methods.sameType(a, other)) || !methods.mayBeSame(a, b);
          };
          // The invariants of an object with this type are checked, but not those of one that may only be of the class.
          if (!i)
            return writes.some(
              ({ key: written, type }) =>
                keys.has(written) && !(type && methods.sameType(type, other)) && methods.mayBeSame(type, other),
            );
          // A getter can read the field of any object that it reaches.
          return writes.some(
            (write) => reads(keys, write) && (keys.size > 1 || methods.mayBeSame(write.type, holder)) && !apart(write),
          );
        });
      };
      const id = some((copy.members.at(-1) as ts.MethodDeclaration).body!, breaks) && classOf(other, at);
      return id ? [{ class: id, ...(shared && { shared }) }] : [];
    });
  }

  /** What the invariants of a class say about sequences. */
  function classSequences(type: ClassRef) {
    // Only the class itself can have such an invariant. See `inheritedInvariants`.
    const cls = methods.classDeclaration(type);
    if (!cls || !classInvariants(cls).some(({ comment }) => sequenceClause.test(String(comment)))) return;
    const { copy, checker } = withContracts(sources, cls);
    return sequencePaths((copy.members.at(-1) as ts.MethodDeclaration).body!, checker);
  }

  function needsValue(cls: ClassRef, key: string, node: ts.Node) {
    const problem = methods.unset(cls, key);
    if (problem) fail(node, problem);
  }

  /** The type of an object with type arguments or without a declared type, of which only the size or the class is known. */
  function container({ owner, key }: { owner?: ClassRef; key: string }) {
    const type = owner && (methods.field(owner, key) ?? methods.made(owner, key));
    return typeof type === 'object' ? type : undefined;
  }

  /** `stated` is what a contract says that the field holds. */
  function data(object: Typed, key: string, node: ts.Node, stated?: Stated, views?: Views): Declared {
    const { type: cls, array, view, map, field: from } = object.object ?? {};
    if (map) return fail(node, `Unsupported use of ${key} of a ${map.name}`);
    if (view && key === 'length') return viewLength;
    if (view && !cls) fail(node, `Expected the length or an element of a ${view}`);
    if (array) {
      if (key !== 'length') fail(node, 'Expected the length or an element of an array');
      return lengthField;
    }
    const union = object.object?.union;
    if (union) {
      const all = union.map((type) => data({ ...object, object: { type } }, key, node));
      return all.every(isPlain) ? number : fail(node, 'Expected a number in each class of a union');
    }
    const holder = cls ?? (from && container(from));
    if (key === 'size' && !(holder && !holder.record && methods.classDeclaration(holder))) context.sized ??= node;
    const layouts: Partial<Record<Stated, Declared>> = {
      view: { sort: 'object', view: 'Float64Array' },
      flag: { sort: 'boolean' },
      owner: {
        sort: 'object',
        field: { owner: cls, key },
      },
      integer: { sort: 'number' },
    };
    if (from) {
      methods.through(from.owner, from.key, key);
      const known = container(from);
      const length = key === 'length' && !!from.owner && methods.arrayField(from.owner, from.key);
      // The length of an array is not the getter of any class.
      if (length && !known) return lengthField;
      if (methods.accessor(known, key))
        fail(node, `Accessor ${known!.name}.${key} cannot be read from the field ${from.key}`);
      if (known) methods.checkStores(known, key);
      if (length) return lengthField;
      if (stated === 'owner')
        return {
          sort: 'object',
          field: {
            owner: known,
            key,
            ...((heldByBrowser(from) || methods.storesBrowser(from, key)) && { browser: true }),
          },
          ...(known && methods.nullable(known, key) && { nullable: true }),
        };
      return (stated && layouts[stated]) ?? number;
    }
    if (!cls) return fail(node, 'Expected an object');
    methods.checkPrivate(cls, key, node);
    if (methods.accessor(cls, key)) fail(node, `Accessor ${cls.name}.${key} cannot be written or listed as a field`);
    // An accessor has no caller whose proof could show that another object has the field.
    if (ts.isAccessor(root) && object.object!.path !== 'this' && !cls.record && !methods.dataField(cls, key))
      fail(node, 'Expected a class without a base class that declares ' + key);
    if (cls.tagged) {
      const child = cls.tagged.find((f) => f.name === key);
      if (!child) return fail(node, 'Expected a scalar field of this tagged union');
      return { sort: child.sort as Sort };
    }
    if (cls.record && !cls.record.has(key)) fail(node, 'Undeclared numeric record field ' + key);
    // No caller has to show that the object of an omitted argument has the field.
    if (newDefaults.some((type) => methods.sameType(type, cls)) && !methods.givesField(cls, key))
      fail(node, `The default new ${cls.name}() has no field ${key}`);
    const annotation = methods.fieldTypeNode(cls, key);
    if (annotation && !stringOrFunction(annotation)) checkStringField(key, annotation);
    if (annotation && ts.isTypeLiteralNode(annotation)) {
      const record = methods.field(cls, key);
      if (typeof record === 'object') return { sort: 'object', type: record };
    }
    const domain = nullableDomain(annotation);
    let said = fieldType(annotation, cls, key);
    // Optional calls need only a nullable receiver reference. Leave the field unchanged
    // so a write through another alias cannot invalidate the guard.
    if (
      !said &&
      domain?.undefined &&
      !domain.null &&
      ts.isPropertyAccessExpression(node) &&
      ts.isPropertyAccessExpression(node.parent) &&
      node.parent.questionDotToken &&
      ts.isCallExpression(node.parent.parent) &&
      ts.isExpressionStatement(node.parent.parent.parent)
    ) {
      const candidate = declaredType(present(annotation!));
      if (candidate?.type && candidate.known && !candidate.unsure && methods.classDeclaration(candidate.type)) {
        said = { ...candidate, nullable: true };
        optionalReceivers.add(key);
      }
    }
    if (domain && !said) fail(node, domain.numeric ? notNumber : unreadable(key, annotation!));
    const sequence = stated === 'sequence' && (!annotation || methods.arrayField(cls, key));
    const capacity = stated === 'capacity' && (!annotation || annotation.kind === ts.SyntaxKind.NumberKeyword);
    // Nothing checks what other code stores in the array.
    const typed = said?.items ? undefined : said;
    // An object without a class can be any object that the program stores in the field.
    const stored = (type: ClassRef) => ({ ...type, field: { owner: cls, key } });
    if (typed?.type) typed.type = stored(typed.type);
    if (typed?.union) typed.union = typed.union.map(stored);
    const written: Declared | undefined = annotation
      ? // A union of other names lists numeric constants, which is checked below.
        typed && !(typed.unsure && typed.union)
        ? typed
        : unionMembers(annotation).length > 1
          ? number
          : undefined
      : stated === 'array' || methods.arrayField(cls, key)
        ? { sort: 'object', array: true }
        : number;
    // The type can also be one that the class does not know, such as TypedArray.
    const unknown = written?.type && !methods.classDeclaration(written.type);
    if (stated === 'view' && annotation && written && written.view !== 'Float64Array' && (written.view || !unknown))
      fail(node, 'Expected Float64Array fields, but the type of ' + key + ' is ' + annotation.getText());
    const declared: Declared | undefined = sequence
      ? { sort: 'object', array: true, sequence: true }
      : capacity || (stated === 'integer' && isPlain(written))
        ? { sort: 'number' }
        : stated === 'view' ||
            (stated === 'owner' && !written) ||
            (!annotation && (stated === 'flag' || stated === 'owner'))
          ? layouts[stated]
          : written;
    if (!declared || (declared.sort === 'string') !== !!methods.stringFields(cls)?.has(key))
      return fail(
        node,
        'Unsupported type of the field ' +
          key +
          (said?.items
            ? `. Nothing checks that other code stores only ${said.items} in the array. Declare it as Array<${integers ? 'number' : 'float64'}>`
            : ''),
      );
    if (declared === number || capacity) methods.checkNumber(cls, key);
    // The class of the object is that of the stores at hand. Code in any other file can store something else.
    if (declared === layouts.owner) methods.checkStores(cls, key);
    if (declared.array) methods.checkContainer(cls, key, 'Array');
    if (declared.view) {
      const path = 'this.' + key;
      const guarded = !annotation && object.object?.path === 'this' && views?.guarded.has(path);
      if (methods.checkContainer(cls, key, declared.view, guarded)) views!.mixed.add(path);
    }
    if (declared.map) methods.checkBuiltinField(cls, key, declared.map.name);
    return declared.array ? { ...declared, field: { owner: cls, key } } : declared;
  }

  /** The value as one of the declared type. */
  function assigned(value: Typed, declared: Omit<Declared, 'class'>, node: ts.Node) {
    if (declared.sort !== 'object') return convert(value, declared.sort, node);
    const { type, array, sequence, elements, items, view } = value.object ?? {};
    const arrays = (array && !sequence && declared.array) || (view && view === declared.view);
    const [a, b] = arrays ? [elements, declared.elements] : [type, declared.type];
    const same =
      declared.type?.name === '<object>'
        ? type?.name === '<object>'
        : declared.union
          ? !!a && declared.union.some((other) => methods.sameType(a, other))
          : a && b
            ? methods.sameType(a, b) || (!arrays && methods.derives(a, b))
            : arrays && a === b && items === declared.items;
    if (value.expr.kind === 'null' ? !declared.nullable : !same) fail(node, 'Expected the declared class');
    return value.expr;
  }

  function resultOf(type: ClassRef, method: Callable, declaration: Callable, checker: ts.TypeChecker): Declared {
    const key = proofKey(method);
    if (inferring.has(key)) fail(method, 'Recursive calls need a declared result type');
    inferring.add(key);
    try {
      return inferredResult(type, method, declaration, checker);
    } finally {
      inferring.delete(key);
    }
  }

  /** The type of the first value that a method without a declared type returns. Lowering checks every value. */
  function inferredResult(type: ClassRef, method: Callable, declaration: Callable, checker: ts.TypeChecker): Declared {
    let value: ts.Expression | undefined;
    some(declaration.body!, (node) => ts.isReturnStatement(node) && !!(value = node.expression));
    if (!value) return fail(method, 'Void functions cannot be used as values');
    if (value.kind === ts.SyntaxKind.ThisKeyword) return { sort: 'object', type };
    const parameter = method.parameters.find(({ name }) => name.getText() === value!.getText());
    if (parameter) return annotated(method, parameter)?.declared ?? number;
    const known = objectOf(value, type, method);
    if (known) return known;
    const { flags, symbol } = checker.getTypeAtLocation(value);
    // Its classes are those of this file.
    const instance = symbol?.valueDeclaration && ts.isClassDeclaration(symbol.valueDeclaration);
    if (instance) return { sort: 'object', type: { file: method.getSourceFile(), name: symbol.name } };
    if (flags & ts.TypeFlags.BooleanLike) return { sort: 'boolean' };
    return flags & ts.TypeFlags.StringLike ? { sort: 'string' } : number;
  }

  /** The type of a value that this file alone does not tell, such as the result of an imported method. */
  function objectOf(value: ts.Expression, type: ClassRef, method: Callable): Declared | undefined {
    if (value.kind === ts.SyntaxKind.ThisKeyword || value.kind === ts.SyntaxKind.SuperKeyword)
      return { sort: 'object', type };
    if (ts.isParenthesizedExpression(value)) return objectOf(value.expression, type, method);
    if (ts.isBinaryExpression(value) && /^(&&|\|\|)$/.test(value.operatorToken.getText()))
      return objectOf(value.right, type, method);
    if (ts.isConditionalExpression(value)) return objectOf(value.whenTrue, type, method);
    const parameter = method.parameters.find(({ name }) => name.getText() === value.getText());
    if (parameter) return annotated(method, parameter)?.declared;
    if (ts.isIdentifier(value)) {
      const first = firstValue(method.body!, value.text);
      if (!first || active.has(first)) return;
      active.add(first);
      const got = objectOf(first, type, method);
      active.delete(first);
      return got;
    }
    const callee = ts.isCallExpression(value) ? value.expression : value;
    if (callee !== value && ts.isIdentifier(callee)) {
      const cls = { file: method.getSourceFile(), name: callee.text };
      const fn = methods.helper(cls);
      return returnType(fn) ? annotated(fn)?.declared : resultOf(cls, fn, ...original(fn));
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const owner = objectOf(callee.expression, type, method)?.type;
    if (!owner || !methods.classDeclaration(owner)) return;
    if (callee === value) {
      const getter = methods.accessor(owner, callee.name.text, true);
      if (getter && (methods.overriding(methods.resolve(owner), getter).length || localGetter(getter, owner)))
        return annotated(getter)?.declared;
      const line = getter?.body?.statements.at(-1);
      if (!getter || !line) {
        const key = callee.name.text;
        const annotation = methods.fieldTypeNode(owner, key);
        if (!annotation && !isAccess(value.parent) && !methods.arrayField(owner, key)) {
          methods.checkNumber(owner, key);
          return number;
        }
        const declared = declaredType(annotation);
        // Such a union can list numbers.
        return declared?.union ? undefined : declared;
      }
      if (active.has(getter)) fail(value, `Getter ${owner.name}.${callee.name.text} reads itself`);
      active.add(getter);
      const got = ts.isReturnStatement(line) && line.expression ? objectOf(line.expression, owner, method) : undefined;
      active.delete(getter);
      return got;
    }
    const target = methods.method(owner, callee.name.text, true, superUser(callee, method));
    return returnType(target) ? annotated(target)?.declared : resultOf(owner, target, ...original(target));
  }

  function original(method: Callable) {
    const { declaration, checker } = withContract(sources, method);
    return [declaration, checker] as const;
  }

  /** A checked getter may compute local constants before returning. Keep direct expansion for single expressions.
   * A getter without a contract runs its branches in the caller. Only allow plain field
   * reads and earlier locals here, so that no step can run another getter or change the receiver. */
  function localGetter(getter: ts.GetAccessorDeclaration, type: ClassRef): boolean {
    const lines = getter.body?.statements;
    if (!lines || lines.length < 2) return false;
    if (
      !ts.getJSDocTags(getter).some((tag) => tag.tagName.text === 'ensures') &&
      (hasContractTag(getter) || !ts.isIfStatement(lines[0]!))
    )
      return false;
    const locals = new Set<string>();
    const pure = (expr: ts.Expression): boolean => {
      if (ts.isParenthesizedExpression(expr)) return pure(expr.expression);
      if (ts.isBinaryExpression(expr))
        return (
          /^(\+|-|\*|\/|%|===|!==|<|<=|>|>=)$/.test(expr.operatorToken.getText()) && pure(expr.left) && pure(expr.right)
        );
      if (ts.isPrefixUnaryExpression(expr))
        return (
          (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.ExclamationToken) &&
          pure(expr.operand)
        );
      if (ts.isPropertyAccessExpression(expr) && expr.expression.kind === ts.SyntaxKind.ThisKeyword)
        return !expr.questionDotToken && !methods.accessor(type, expr.name.text);
      if (ts.isIdentifier(expr)) return locals.has(expr.text);
      return ts.isNumericLiteral(expr) || ts.isBigIntLiteral(expr) || ts.isStringLiteralLike(expr);
    };
    return (
      lines.every((line, i) => {
        if (i === lines.length - 1) return ts.isReturnStatement(line) && !!line.expression && pure(line.expression);
        if (ts.isIfStatement(line) && !line.elseStatement && pure(line.expression)) {
          const branch = line.thenStatement;
          const stmt = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0]! : branch;
          return ts.isReturnStatement(stmt) && !!stmt.expression && pure(stmt.expression);
        }
        if (!ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const)) return false;
        return line.declarationList.declarations.every(({ name, initializer }) => {
          if (!ts.isIdentifier(name) || !initializer || !pure(initializer)) return false;
          locals.add(name.text);
          return true;
        });
      }) && some(getter.body!, (node) => node.kind === ts.SyntaxKind.ThisKeyword)
    );
  }

  // Select only direct calls from a checked method to a synchronous leaf with its own proof input.
  // The separate body proof runs checkAccess. The summary must name the very same data fields,
  // without dispatch through a getter or a path whose intermediate object might be replaced.
  function frameLeaf(target: ts.MethodDeclaration, receiver: ClassRef): Frame | undefined {
    if (
      !clausesOf(target, 'ensures').length ||
      !target.body ||
      (target.getSourceFile() !== source &&
        (sources.generated || !sources.inputs.includes(resolve(target.getSourceFile().fileName)))) ||
      isAsync(target) ||
      isStaticMember(target) ||
      trustedBody(target) ||
      target.asteriskToken ||
      ts.getJSDocTags(target).some(notificationTag)
    )
      return;
    const cls = methods.resolve(receiver);
    if (target.parent !== cls || cls.heritageClauses?.length || cls.typeParameters || classInvariants(cls).length)
      return;
    const roots = new Map([['this', receiver]]);
    const inputs = new Set<string>();
    for (const param of target.parameters) {
      if (
        !ts.isIdentifier(param.name) ||
        param.initializer ||
        param.dotDotDotToken ||
        param.questionToken ||
        canBeOmitted(param)
      )
        return;
      const annotation = commentType(param);
      if (!annotation) return;
      if (scalars.has(annotation.kind)) inputs.add(param.name.text);
      else {
        const type = namedType(annotation);
        if (!type || type.element || type.generic || type.hidden) return;
        const owner = methods.classDeclaration(type);
        if (!owner || owner.heritageClauses || owner.typeParameters || classInvariants(owner).length) return;
        roots.set(param.name.text, type);
      }
    }
    const direct = (path: string) => {
      const [owner, key, ...extra] = path.split('.');
      const type = roots.get(owner);
      if (!type || !key || extra.length || !methods.dataField(type, key)) return false;
      const slot = methods
        .resolve(type)
        .members.find((m) => ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === key);
      if (slot && (!ts.isPropertyDeclaration(slot) || slot.questionToken)) return false;
      const annotation = methods.fieldTypeNode(type, key);
      return annotation ? scalars.has(annotation.kind) : !!slot?.initializer && ts.isNumericLiteral(slot.initializer);
    };
    const reads = new Set<string>();
    const writes = new Set<string>();
    const access = (expr: ts.PropertyAccessExpression, paths: Set<string>) => {
      if (!ts.isIdentifier(expr.name) || expr.questionDotToken) return false;
      const root = expr.expression;
      if (root.kind !== ts.SyntaxKind.ThisKeyword && !ts.isIdentifier(root)) return false;
      const path = (ts.isIdentifier(root) ? root.text : 'this') + '.' + expr.name.text;
      if (!direct(path)) return false;
      paths.add(path);
      return true;
    };
    // Only simple stores. No getter calls, callbacks, exceptional exits, loops or captured objects.
    const scalar = (expr: ts.Expression): boolean => {
      if (ts.isIdentifier(expr)) return inputs.has(expr.text);
      if (ts.isPropertyAccessExpression(expr)) return access(expr, reads);
      if (ts.isParenthesizedExpression(expr)) return scalar(expr.expression);
      if (ts.isBinaryExpression(expr))
        return /^(\+|-|\*)$/.test(expr.operatorToken.getText()) && scalar(expr.left) && scalar(expr.right);
      return (
        ts.isNumericLiteral(expr) ||
        ts.isStringLiteralLike(expr) ||
        ts.isBigIntLiteral(expr) ||
        expr.kind === ts.SyntaxKind.TrueKeyword ||
        expr.kind === ts.SyntaxKind.FalseKeyword
      );
    };
    const statements = target.body.statements;
    const last = statements.at(-1);
    const fluent = last && ts.isReturnStatement(last) && last.expression?.kind === ts.SyntaxKind.ThisKeyword;
    if (fluent) {
      if (!clausesOf(target, 'ensures').some((text) => /^result\s*===\s*this$/.test(text))) return;
    } else if (!isVoid(target)) return;
    for (const stmt of statements) {
      if (fluent && stmt === last) break;
      if (
        !ts.isExpressionStatement(stmt) ||
        !ts.isBinaryExpression(stmt.expression) ||
        stmt.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(stmt.expression.left) ||
        !access(stmt.expression.left, writes) ||
        !scalar(stmt.expression.right)
      )
        return;
    }
    // Declared permissions are checked against the implementation in its own proof. Never
    // narrow an explicit list here, even when the current body uses only a subset.
    const frame = {
      reads: permissionOf(target, 'reads') ?? [...reads],
      writes: permissionOf(target, 'writes') ?? [...writes],
    };
    if (frame.reads.every(direct) && frame.writes.every(direct)) return frame;
  }

  function lowerCallable(
    type: ClassRef,
    method: Callable,
    expanded: boolean,
    code?: ReturnType<typeof withContract>,
    caller?: Views,
    inherited: ReadonlyMap<string, number> = new Map(),
    part?: Part,
    initialized?: string,
  ): Body {
    const sizes = [...inherited].map(String).sort().join();
    const known = lowered.find(
      (body) =>
        body.method === method && body.sizes === sizes && body.initialized === initialized && same(body.part, part),
    );
    if (known) return known;
    if (
      ts.isFunctionDeclaration(root) &&
      ts.isFunctionDeclaration(method) &&
      (isAsync(method) ||
        method.typeParameters ||
        ts.getJSDocTags(method).some(ts.isJSDocTemplateTag) ||
        some(method, (n) => n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword))
    )
      fail(method, 'Expected a synchronous function without type parameters or this');
    const isMethod = !ts.isFunctionDeclaration(method) && !isStaticMember(method);
    const constructs = ts.isConstructorDeclaration(method);
    const receiverClass = code || !isMethod ? undefined : classOf(type, method);
    // The placeholder of a callback that keeps every field but one. Each caller has the same requirement.
    const placeholder = ts.isMethodDeclaration(method) && !code ? notification(method, new Set(), 'this') : undefined;
    const { declaration, checker, file } = code ?? withContract(sources, method);
    const waits = isAsync(method) && !runsAtOnce(declaration, checker);
    const trusted = !!trustedBody(method);
    if (trusted && ts.isFunctionDeclaration(method)) {
      // No call can use its contract, because the arguments of such a call are scalars.
      if (isAsync(method) || method.parameters.some((p) => p.initializer ?? p.dotDotDotToken))
        fail(method, 'Expected a synchronous @trusted function without default values or a rest parameter');
      if (!commentReturnType(method)) fail(method, 'A @trusted function needs a declared result type');
    } else if (trusted) {
      if (
        !isMethod ||
        isAsync(method) ||
        part ||
        base ||
        file !== source ||
        method.asteriskToken ||
        method.parameters.some((p) => p.initializer ?? p.questionToken ?? p.dotDotDotToken) ||
        ts.getJSDocTags(method).some(notificationTag)
      )
        fail(
          method,
          'Expected a synchronous @trusted instance method in this file without overrides or optional parameters',
        );
      if (!method.type && !commentReturnType(method)) fail(method, 'A @trusted method needs a declared result type');
      if (!ts.getJSDocTags(method).some((t) => ['requires', 'ensures'].includes(t.tagName.text)))
        fail(method, 'A @trusted method needs a contract');
    }
    const defaults = numericDefaults(declaration, checker, !integers, mixed);
    const policy = { ...defaults, ...(integers && { defaultSort: plainSort }), method: true };
    if (isAsync(method)) {
      const objects = !waits && !!plainElements(returnType(declaration), checker, policy, file);
      const isInstance = (param: ts.ParameterDeclaration) => {
        const originalParam = method.parameters[declaration.parameters.indexOf(param)]!;
        const declared = annotated(method, originalParam)?.declared;
        return !!declared?.type && !declared.union && !declared.nil && realClass(declared.type, method.getSourceFile());
      };
      checkAsync(declaration, checker, false, isInstance, objects);
      if (part)
        fail(method, 'An async method that a subclass overrides, or that overrides another one, is unsupported');
      if (waits) context.waiting ??= method;
    }
    const fixedView = method.parameters.some((param) => viewType(commentType(param)) === 'Float64Array');
    const views = viewPaths(declaration.body!, checker, fixedView, caller);
    const layout = views.views.size > 0 || fixedView;
    const permissions = [
      ...(ts.isMethodDeclaration(method) ? [] : ['reads', 'writes']),
      ...(ts.isMethodDeclaration(method) && !isAsync(method) ? [] : ['preserves']),
    ];
    // A helper function can have a measure of its own, which is checked where the function is.
    const measured =
      method === root &&
      !base &&
      !expanded &&
      isMethod &&
      ts.isMethodDeclaration(method) &&
      !isAsync(method) &&
      !trusted &&
      ts.getJSDocTags(method).some((t) => t.tagName.text === 'decreases') &&
      some(
        method.body!,
        (n) =>
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
          n.expression.name.text === method.name.getText(),
      );
    const unknown = ['invariant', 'numeric', 'assert', ...(isMethod && !measured ? ['decreases'] : []), ...permissions];
    for (const { tagName } of ts.getJSDocTags(method))
      if (unknown.includes(tagName.text)) fail(method, '@' + tagName.text + ' is unsupported here');
    // An array of plain objects that the method only reads is an array of each field, as in a function.
    // An expanded constructor may only store the fresh array literal it receives. Its cells remain unknown.
    const arrayLengths = new Set<string>();
    const opaqueArrays = new Set<string>();
    const records: NonNullable<Fn['records']> = [];
    // The copy of a TypeScript class has other declarations.
    const instances = !sources.generated?.has(resolve(file.fileName));
    for (const [i, param] of method.parameters.entries()) {
      if (ts.isObjectBindingPattern(param.name)) continue;
      const form = sources.generated?.get(resolve(file.fileName));
      const tagged = form?.tagged(form.origin(param.name.getStart()), policy);
      if (tagged) {
        for (const field of tagged) stableKeys.add(field.name);
        records.push({ name: param.name.getText(), sort: tagged });
        continue;
      }
      const given = annotated(method, param);
      if (!given || given.supported || given.declared || param.initializer || canBeOmitted(param)) continue;
      const annotation = commentType(declaration.parameters[i]!);
      // Object admits primitives too. No information about the elements is needed for the length.
      if (
        !expanded &&
        !part &&
        !waits &&
        ts.isMethodDeclaration(declaration) &&
        arrayType(annotation, checker)?.element.getText() === 'Object' &&
        onlyReadsLength(declaration, param)
      ) {
        opaqueArrays.add(param.name.getText());
        stableKeys.add('length');
        continue;
      }
      const shape = plainElements(annotation, checker, policy, file, instances);
      if (
        shape &&
        constructs &&
        expanded &&
        !part &&
        !hasContractTag(declaration) &&
        !hasBase(declaration.parent as ts.ClassDeclaration) &&
        keptIn(declaration, declaration.parameters[i]!)
      ) {
        arrayLengths.add(param.name.getText());
        continue;
      }
      if (shape) records.push({ name: param.name.getText(), sort: shape, array: true });
    }
    // So is `this.items` with such objects, if the method uses more of it than the length.
    const storedArrays = new Map<
      ts.PropertyAccessExpression,
      {
        name: string;
        record?: NonNullable<Fn['records']>[number];
      }
    >();
    const scalarArrays: Param[] = [];
    // A reset changes the field binding, not the array at entry. Keep the latter for preconditions and old(...).
    const rebound = new Map<string, string>();
    const uses = isMethod && !constructs && !expanded && !trusted && !part && !code ? ownFields(declaration) : [];
    const sequences = sequencePaths(declaration.body!, checker, storedIn(type));
    for (const key of new Set(uses.map(({ name }) => name.text))) {
      const nodes = uses.filter(({ name }) => name.text === key);
      if (sequences.arrays.has('this.' + key) || nodes.every(({ parent }) => isLength(parent) || isResized(parent)))
        continue;
      const array = storedArray(declaration.parent as ts.ClassDeclaration, key, checker, policy, file);
      if (array) {
        // Replacing a field with [] needs a fresh reference. When no element is observed,
        // keep the field in the heap so that aliases retain the old array and length.
        if (
          nodes.every(
            (node) =>
              isLength(node.parent) ||
              (ts.isBinaryExpression(node.parent) &&
                node.parent.left === node &&
                node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                isEmptyArray(node.parent.right)),
          )
        ) {
          sequences.arrays.add('this.' + key);
          continue;
        }
        stableKeys.add(key);
        records.push(array);
        for (const node of nodes) storedArrays.set(node, { name: array.name, record: array });
        continue;
      }
      // Use the existing read-only parameter model when a method reads the contents as an array.
      // Leave fixed-width indexed reads and writes to the heap model.
      if (
        !nodes.some((node) => arrayRead(node) || localUses(node, declaration, checker).some(arrayRead)) &&
        !(
          nodes.some(({ parent }) => ts.isReturnStatement(parent)) &&
          arraySort(returnType(declaration), checker, policy)
        )
      )
        continue;
      const declared = methods.fieldTypeNode(type, key);
      const sort = declared && methods.arrayField(type, key) && storedScalars(declared, plainSort);
      if (!sort) continue;
      if (waits) fail(method, 'An array in a field is unsupported in an async method');
      const name = 'this.' + key;
      scalarKeys.add(key);
      stableKeys.add('length');
      scalarArrays.push({ name, sort });
      if (
        nodes.some(
          (node) =>
            ts.isBinaryExpression(node.parent) &&
            node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            node.parent.left === node &&
            isEmptyArray(node.parent.right),
        )
      )
        rebound.set(name, '#current.' + key);
      for (const node of nodes) storedArrays.set(node, { name });
    }
    // An object of a class that extends Array can be the array too.
    if (records.length) stableKeys.add('length');
    if (records.length && waits) fail(method, 'Arrays of plain objects are unsupported in an async method');
    if (records.length && (expanded || part))
      fail(
        method,
        `Arrays of plain objects are unsupported in a method that another one ${part ? 'overrides' : 'calls'}`,
      );
    found.numeric ||= layout || records.length > 0;
    const returned = constructs ? undefined : returnType(declaration);
    const timer = !constructs && timerPromise(method);
    const returnsVoid = !constructs && (timer || isVoid(method));
    const candidate = !expanded && !part && !isAsync(method) ? presentType(returned, checker) : undefined;
    const domain = arrayType(candidate, checker) ? nullableDomain(returned) : undefined;
    // A returned field is a heap reference. Keep its null check on the same
    // object as the field instead of asking the value model to copy its cells.
    const fieldLookup = (value: ts.Expression) =>
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      value.expression.name.text === 'get' &&
      ts.isPropertyAccessExpression(value.expression.expression) &&
      value.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      !ts.isOptionalChain(value) && { call: value, receiver: value.expression.expression };
    const returnsField =
      domain &&
      some(
        method.body!,
        (node) =>
          ts.isReturnStatement(node) &&
          !!node.expression &&
          (isAccess(unwrap(node.expression)) || !!fieldLookup(unwrap(node.expression))) &&
          ts.findAncestor(node, ts.isFunctionLike) === method,
      );
    const optionalArray = domain && !returnsField ? arraySort(candidate, checker, policy, 'parameter') : undefined;
    const presence = optionalArray && (nullableSort('boolean', domain!) as Nullable);
    const arrayResult = optionalArray ?? arraySort(returned, checker, policy);
    const last = method.body!.statements.at(-1);
    const value = last && ts.isReturnStatement(last) ? last.expression : undefined;
    // An own-property test can rule out inherited values in a numeric
    // dictionary. The initializer does not determine the contents at entry.
    const guardedTable = () => {
      if (
        expanded ||
        part ||
        receiverClass ||
        !isMethod ||
        !ts.isMethodDeclaration(method) ||
        isAsync(method) ||
        method.body?.statements.length !== 1 ||
        method.parameters.length !== 1 ||
        commentType(method.parameters[0]!)?.kind !== ts.SyntaxKind.StringKeyword ||
        !value ||
        !ts.isConditionalExpression(value) ||
        !ts.isElementAccessExpression(value.whenTrue) ||
        !ts.isCallExpression(value.condition) ||
        !ts.isPropertyAccessExpression(value.condition.expression) ||
        value.condition.expression.name.text !== 'hasOwn' ||
        value.condition.arguments.length !== 2 ||
        value.condition.arguments[0]!.getText() !== value.whenTrue.expression.getText() ||
        value.condition.arguments[1]!.getText() !== value.whenTrue.argumentExpression.getText() ||
        !ts.isIdentifier(value.whenFalse) ||
        value.whenFalse.text !== 'undefined' ||
        !ts.isPropertyAccessExpression(value.whenTrue.expression) ||
        value.whenTrue.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isIdentifier(value.whenTrue.argumentExpression) ||
        value.whenTrue.argumentExpression.text !== method.parameters[0]!.name.getText()
      )
        return;
      const key = value.whenTrue.expression.name.text;
      const source = sources.generated?.get(resolve(type.file.fileName))?.source;
      const cls = source?.statements.find(
        (n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === type.name,
      );
      if (
        !source ||
        source.statements.length !== 1 ||
        !cls ||
        cls.heritageClauses ||
        ts.getDecorators(cls)?.length ||
        cls.members.length !== 2 ||
        cls.members.some(
          (m) =>
            !ts.isPropertyDeclaration(m) && (!ts.isMethodDeclaration(m) || m.name.getText() !== method.name.getText()),
        )
      )
        return;
      const field = cls.members.find((m) => m.name?.getText() === key);
      if (
        !field ||
        !ts.isPropertyDeclaration(field) ||
        isStaticMember(field) ||
        !field.initializer ||
        !ts.isObjectLiteralExpression(field.initializer) ||
        (!(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Private) && !ts.isPrivateIdentifier(field.name)) ||
        ts.getDecorators(field)?.length ||
        !field.type ||
        !ts.isTypeReferenceNode(field.type) ||
        field.type.typeName.getText() !== 'Record' ||
        field.type.typeArguments?.length !== 2 ||
        field.type.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword ||
        field.type.typeArguments[1]!.kind !== ts.SyntaxKind.NumberKeyword ||
        !field.initializer.properties.every(
          (p) =>
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            p.name.text !== '__proto__' &&
            ts.isNumericLiteral(p.initializer),
        )
      )
        return;
      const writes = moduleWrites(source);
      if (
        writes.changesPrototype ||
        writes.unnamed.length ||
        writes.properties.has(key) ||
        writes.properties.has('hasOwn') ||
        writes.bindings.has('Object') ||
        methods.accessor(type, key)
      )
        return;
      return key;
    };
    const guarded = guardedTable();
    const implied =
      layout && (!returned || returned.getText() === 'TypedArray') && value
        ? value.kind === ts.SyntaxKind.ThisKeyword
          ? ({ sort: 'object', type } as const)
          : // The method returns the second view.
            views.inputs.size > 0 && ({ sort: 'object', view: 'Float64Array' } as const)
        : undefined;
    const signature = checker.getSignatureFromDeclaration(declaration)!;
    const instance = namedType(returned);
    const chosen =
      records.length &&
      !isAsync(method) &&
      !constructs &&
      !returnsVoid &&
      !arrayResult &&
      !(instance && realClass(instance, file))
        ? recordResult(declaration, checker.getReturnTypeOfSignature(signature), checker, policy)
        : undefined;
    const madeOf =
      chosen || constructs || expanded || part || (records.length && !isAsync(method))
        ? undefined
        : plainElements(returned, checker, policy, file);
    const elements = chosen ?? (madeOf && { sort: madeOf, array: true as const });
    // The caller goes on later, when other code can have changed an object of a parameter or a field.
    if (elements && isAsync(method) && records.length)
      fail(
        method,
        'An async method that gives an array of objects cannot use other arrays of objects, because other code can change the objects in them before the caller goes on',
      );
    const standalone = !constructs && !isAsync(method) && !expanded && !part && !elements && !ts.isAccessor(method);
    let structured: Fn['object'];
    if (standalone && ts.isMethodDeclaration(method) && returned) {
      if (ts.isTypeLiteralNode(returned)) {
        // An array in the result needs integer lengths even in a method over floats.
        const parts = returned.members.flatMap((p) => (ts.isPropertySignature(p) && p.type ? [p.type] : []));
        if (parts.some((t) => arrayType(t, checker))) {
          structured = objectResult(declaration, checker, { ...policy, mixed: true }, true);
          if (structured?.made) found.numeric = true;
        } else if (parts.some(ts.isTypeLiteralNode)) {
          const sort = recordShape(returned, checker, policy, reading());
          if (sort) structured = { sort };
        }
      } else if (
        ts.isTupleTypeNode(returned) ||
        (ts.isUnionTypeNode(returned) &&
          returned.types.some(ts.isTypeLiteralNode) &&
          returned.types.some((t) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword))
      )
        structured = objectResult(declaration, checker, policy, false);
    }
    const fields = structured
      ? resultFields(structured)
      : standalone
        ? jsdocFields(returned, policy.defaultSort, ts.isMethodDeclaration(method), checker)
        : undefined;
    // A plain Record may yield inherited values (e.g. toString), even
    // with a numeric index signature. Its entries therefore stay opaque.
    const dictionary = (node: ts.Expression) => {
      if (
        expanded ||
        part ||
        !ts.isMethodDeclaration(method) ||
        isStaticMember(method) ||
        !ts.isClassDeclaration(method.parent) ||
        method.parent.heritageClauses ||
        isAsync(method) ||
        !ts.isElementAccessExpression(node) ||
        !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isIdentifier(node.argumentExpression)
      )
        return;
      const key = node.expression.name.text;
      const source = sources.generated?.get(resolve(type.file.fileName))?.source;
      if (!source) return;
      const cls = source.statements.find(
        (c): c is ts.ClassDeclaration => ts.isClassDeclaration(c) && c.name?.text === type.name,
      );
      const kind = cls && privateEntries(cls, method.name.getText(), key);
      if (!kind || methods.accessor(type, key)) return;
      return { key, kind, argument: node.argumentExpression };
    };
    const lookup = method.body?.statements.length === 1 && value && dictionary(value);
    if (
      lookup &&
      (method.parameters.length !== 1 ||
        lookup.argument.text !== method.parameters[0]!.name.getText() ||
        commentType(method.parameters[0]!)?.kind !== ts.SyntaxKind.StringKeyword)
    )
      fail(method, 'Expected a string key parameter');
    if (lookup && returned?.kind !== ts.SyntaxKind.UnknownKeyword)
      fail(
        method,
        'An arbitrary dictionary key can select an inherited property such as toString. Return unknown or check the value first',
      );
    const typed = constructs || elements || fields || optionalArray ? undefined : annotated(method);
    // A method returning an optional field with a null fallback needs only its presence tag.
    const end = declaration.body!.statements.at(-1);
    const coalesced = end && ts.isReturnStatement(end) && end.expression;
    const nullFallback =
      !expanded &&
      !part &&
      coalesced &&
      ts.isBinaryExpression(coalesced) &&
      coalesced.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      coalesced.right.kind === ts.SyntaxKind.NullKeyword &&
      ts.isPropertyAccessExpression(coalesced.left) &&
      coalesced.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      nullableDomain(returnType(method))?.null &&
      sources.generated?.get(resolve(file.fileName))?.optionalObjects.has(type.name + '.' + coalesced.left.name.text) &&
      coalesced.left;
    const missing =
      constructs || fields || elements || optionalArray || (!nullFallback && (typed?.supported || typed?.declared))
        ? undefined
        : nullableDomain(returnType(method));
    // Map aliases can store keys of a wider type. Keep the result opaque so
    // that reading the first key establishes only whether it can be absent.
    const firstKey = missing?.undefined && value && ts.isPropertyAccessExpression(value) && firstKeyReceiver(value);
    const scalarResult = missing && !firstKey ? scalarField(missing, method) : undefined;
    const result: Declared | undefined = lookup
      ? { sort: 'unknown' }
      : constructs
        ? { sort: 'object', type }
        : elements || fields || optionalArray
          ? undefined
          : missing
            ? scalarResult
              ? { sort: nullableSort(scalarResult.sort, missing) }
              : { sort: 'bigint', missing }
            : implied ||
              (returnType(method) || returnsVoid ? typed?.declared : resultOf(type, method, declaration, checker));
    const unsupported = !((result ?? optionalArray ?? elements ?? fields ?? returnsVoid) || typed?.supported);
    if (!returnsVoid && unsupported) return fail(method, typed?.problem ?? 'Expected a supported @return type');
    const typedLocal = (node: ts.Node) =>
      ts.isVariableDeclaration(node) && !!commentType(node) && !plain(commentType(node)!);
    if (some(method.body!, typedLocal)) fail(method, 'Expected plain types of locals');
    const params: Param[] = isMethod
      ? [{ name: 'this', sort: 'object', ...(receiverClass && { class: receiverClass }) }]
      : [];
    const objects = new Map<string, ObjectType>();
    const graphics: Libraries = expanded || part ? new Map() : graphicsInputs;
    const bothMissing = new Set<string>();
    const textOrSelf = new Set<string>();
    const accesses: Access[] = [];
    let missingInput = false;
    // A listener can run arbitrary code. A single statement in a leaf
    // method can discard its effects only if nothing observes object state.
    const listenerOperation = () => {
      if (
        !isMethod ||
        !ts.isMethodDeclaration(method) ||
        !returnsVoid ||
        receiverClass ||
        part ||
        expanded ||
        trusted ||
        isAsync(method) ||
        method.body?.statements.length !== 1 ||
        !ts.isClassDeclaration(method.parent) ||
        method.parent.heritageClauses
      )
        return;
      const stmt = method.body.statements[0]!;
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return;
      const call = stmt.expression;
      const member = call.expression;
      if (
        !ts.isPropertyAccessExpression(member) ||
        !ts.isPropertyAccessExpression(member.expression) ||
        member.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isPrivateIdentifier(member.expression.name) ||
        call.arguments.length !== 1 ||
        ts.isOptionalChain(call)
      )
        return;
      const key = member.expression.name.text;
      const cls = sources.generated
        ?.get(resolve(file.fileName))
        ?.source.statements.find(
          (c): c is ts.ClassDeclaration => ts.isClassDeclaration(c) && c.name?.text === type.name,
        );
      const list = cls?.members.find((m) => m.name?.getText() === key);
      if (
        !list ||
        !ts.isPropertyDeclaration(list) ||
        !list.type ||
        !ts.isArrayTypeNode(list.type) ||
        !list.initializer ||
        !isEmptyArray(list.initializer)
      )
        return;
      const listener = (n?: ts.TypeNode) =>
        !!n && ts.isFunctionTypeNode(n) && !n.parameters.length && n.type.kind === ts.SyntaxKind.VoidKeyword;
      const item = list.type.elementType;
      if (!listener(ts.isParenthesizedTypeNode(item) ? item.type : item)) return;
      const arg = call.arguments[0]!;
      const param = method.parameters[0];
      if (
        member.name.text === 'push' &&
        method.parameters.length === 1 &&
        param &&
        listener(commentType(param)) &&
        !param.questionToken &&
        !param.initializer &&
        !param.dotDotDotToken &&
        ts.isIdentifier(arg) &&
        arg.text === param.name.getText()
      )
        return 'push';
      if (
        member.name.text === 'forEach' &&
        !method.parameters.length &&
        ts.isArrowFunction(arg) &&
        !isAsync(arg) &&
        arg.parameters.length === 1 &&
        ts.isCallExpression(arg.body) &&
        ts.isIdentifier(arg.body.expression) &&
        !arg.body.arguments.length &&
        arg.body.expression.text === arg.parameters[0]!.name.getText() &&
        !arg.parameters[0]!.initializer
      )
        return 'forEach';
    };
    const listeners = listenerOperation();
    const promises: NonNullable<Fn['functions']> = {};
    const kept: Body['kept'] = new Set();
    for (const [i, param] of method.parameters.entries()) {
      const copy = declaration.parameters[i]!;
      if (ts.isObjectBindingPattern(copy.name)) {
        if (
          expanded ||
          part ||
          trusted ||
          isAsync(method) ||
          !ts.isMethodDeclaration(method) ||
          param.initializer ||
          param.dotDotDotToken ||
          param.questionToken ||
          canBeOmitted(param) ||
          nullableDomain(commentType(param)) ||
          copy.name.elements.some((e) => e.initializer ?? !ts.isIdentifier(e.name))
        )
          fail(param, 'Use a required object pattern without defaults in a standalone synchronous method');
        const shape = patternShape(copy.name, commentType(copy), checker, policy);
        if (shape.length !== copy.name.elements.length) fail(param, 'Bind only scalar fields in a method parameter');
        for (const field of shape) {
          if (field.array || typeof field.sort !== 'string' || isArray(field.sort) || isCollection(field.sort))
            fail(param, 'Bind only scalar fields in a method parameter');
          methods.checkRecordField(field.name, param);
        }
        const key = parameterKey(copy);
        // The last records are the arrays stored in fields. Keep parameter records before them.
        records.unshift({ name: key, sort: shape });
        params.push(...patternInputs(copy.name, shape, key));
        continue;
      }
      const promise = promiseType(declaration.parameters[i]!, checker, policy);
      if (promise) {
        if (expanded) fail(param, 'A method cannot pass a promise to a method or function. Await it first');
        promises[param.name.getText()] = promise;
        continue;
      }
      if (listeners === 'push') {
        params.push({ name: param.name.getText(), sort: 'unknown' });
        continue;
      }
      const note = commentType(param);
      const host = note && namedType(note);
      const library =
        host &&
        !host.hidden &&
        !host.generic &&
        !host.element &&
        /^(WebGL|GPU)/.test(host.name) &&
        !sources.generated &&
        !methods.classDeclaration(host) &&
        sources.libs().get(host.name);
      if (
        library &&
        packOf(library.file) === 'dom' &&
        !canBeOmitted(param) &&
        !param.initializer &&
        !param.dotDotDotToken
      ) {
        if (expanded || part || waits || trusted || isAsync(method) || constructs || !ts.isMethodDeclaration(method))
          fail(param, 'A graphics parameter needs a standalone synchronous method');
        found.numeric = true;
        const name = param.name.getText();
        graphics.set(name, library);
        params.push(...libraryInputs(name, library, true, param));
        continue;
      }
      if (opaqueArrays.has(param.name.getText())) {
        params.push({ name: param.name.getText(), sort: 'unknown[]' });
        continue;
      }
      if (arrayLengths.has(param.name.getText())) {
        params.push({ name: '#arrayLength.' + param.name.getText(), sort: 'number' });
        continue;
      }
      const plainObjects = records.find(({ name }) => name === param.name.getText());
      if (plainObjects) {
        params.push(
          ...(plainObjects.array ? arrayInputs(plainObjects) : leaves(plainObjects.name, plainObjects.sort as Shape)),
        );
        continue;
      }
      const given = annotated(method, param);
      // At a call of an unannotated setter or helper, assigned() checks that
      // the caller actually supplies a number. A root still needs its signature.
      const numericArgument =
        expanded &&
        !given &&
        (ts.isSetAccessorDeclaration(method) ||
          (ts.isFunctionDeclaration(root) && ts.isFunctionDeclaration(method) && !hasContractTag(method))) &&
        ts.isIdentifier(param.name) &&
        !param.initializer &&
        !param.dotDotDotToken;
      const declared = given?.declared;
      if (declared?.type?.record && (expanded || part))
        fail(param, 'Inline record parameters require a standalone method');
      // An omitted string is a field of the receiver.
      const fallback = defaultOf(method, param);
      // A missing collection has its own presence input, just as in a free function.
      // Expanded calls and override checks still pass one value per parameter.
      const annotation = commentType(declaration.parameters[i]!);
      const missingCollection =
        !fallback &&
        annotation &&
        (canBeOmitted(param) || unionMembers(annotation).includes('null')) &&
        present(annotation);
      if (
        !fallback &&
        !expanded &&
        !part &&
        !waits &&
        ts.isMethodDeclaration(declaration) &&
        annotation &&
        canBeOmitted(param)
      ) {
        const either = arrayUnion(annotation, checker.getTypeAtLocation(declaration.parameters[i]!), checker, policy);
        if (either?.kinds.endsWith('|undefined')) {
          const name = param.name.getText();
          params.push(
            { name, sort: 'unknown', refinement: either.kinds },
            { name: arrayIn(name), sort: either.sort, when: whenThere(name, 'unknown') },
          );
          stableKeys.add('length');
          missingInput = true;
          continue;
        }
      }
      if (
        isMethod &&
        ts.isMethodDeclaration(method) &&
        !expanded &&
        !part &&
        !trusted &&
        !isAsync(method) &&
        !fallback &&
        !canBeOmitted(param) &&
        note &&
        ts.isUnionTypeNode(note) &&
        note.types.length === 2 &&
        note.types.some((t) => t.kind === ts.SyntaxKind.StringKeyword) &&
        note.types.some((t) => {
          const ref = namedType(t);
          return ref && !ref.generic && !ref.element && methods.sameType(type, ref);
        }) &&
        !some(
          declaration.body!,
          (n) =>
            ts.isIdentifier(n) &&
            n.text === param.name.getText() &&
            !(ts.isBinaryExpression(n.parent) && /^(===|!==)$/.test(n.parent.operatorToken.getText())),
        )
      ) {
        const name = param.name.getText();
        if (!textOrSelf.size) params.push({ name: '#receiver', sort: 'unknown', refinement: 'object' });
        params.push({ name, sort: 'unknown' });
        textOrSelf.add(name);
        continue;
      }
      const original = commentType(param);
      const baseType = original && present(original);
      const keeps =
        constructs && !part && !fallback && annotation && !hasBase(declaration.parent as ts.ClassDeclaration);
      if (
        omittedNumbers.has(param) ||
        (keeps && arrayType(present(annotation), checker) && keptIn(declaration, declaration.parameters[i]!))
      ) {
        const name = param.name.getText();
        kept.add(name);
        params.push({ name: presenceOf(name), sort: 'boolean', object: true });
        continue;
      }
      if (missingCollection && baseType && plain(baseType)) {
        const general = { ...policy, method: false, mixed: true };
        const set = setSort(missingCollection, checker, general);
        const map = mapShape(missingCollection, checker, general);
        const collection = set ?? arraySort(missingCollection, checker, policy);
        if (collection || map) {
          if ((map || set) && !readonlyCollection(missingCollection, checker))
            fail(param, 'Use ReadonlyMap or ReadonlySet for a collection that can be missing');
          if (expanded || part || waits || constructs)
            fail(param, 'A collection that can be missing needs a synchronous method without calls to it or overrides');
          const name = param.name.getText();
          const sort = nullableSort('boolean', {
            null: unionMembers(annotation!).includes('null'),
            undefined: canBeOmitted(param),
          }) as Nullable;
          params.push({ name: presenceOf(name), sort, object: true });
          const when = whenThere(presenceOf(name), sort);
          if (map) {
            const record = { name, sort: map, array: true as const, map: true as const, nil: sort };
            records.push(record);
            params.push(...arrayInputs(record).map((field) => ({ ...field, when })));
          } else params.push({ name, sort: collection!, when, ...(set && { set: true as const }) });
          missingInput = true;
          continue;
        }
      }
      // In the heap one sentinel stands for either missing reference. A separate
      // boolean tells strict equality which absent value the caller supplied.
      if (missingCollection && canBeOmitted(param) && unionMembers(annotation!).includes('null')) {
        const object = declaredType(baseType);
        if (object?.type && object.known && !object.union && !object.unsure) {
          if (expanded || part || waits || constructs)
            fail(
              param,
              'An object that admits both null and undefined needs a synchronous method without calls to it or overrides',
            );
          const name = param.name.getText();
          objects.set(name, { ...reference(object), path: name, nil: 'undefined' });
          bothMissing.add(name);
          params.push(
            { name, sort: 'object', nullable: 'undefined', ...(object.class && { class: object.class }) },
            { name: name + '#undefined', sort: 'boolean', object: true },
          );
          continue;
        }
      }
      const nullScalar = isNullByDefault(param) && nullableScalar(param);
      const optional =
        nullScalar ||
        (!fallback && (optionalScalar(param) || nullableScalar(param) || !!nullableDomain(commentType(param))?.text));
      const nil = declared?.nil;
      const omitted = !fallback && !optional && !nil && canBeOmitted(param);
      if ((!given?.supported && !optional && !numericArgument) || omitted || (declared?.nullable && !nil))
        fail(
          param,
          omitted
            ? 'Use an optional scalar, class instance or readonly collection of scalars here, or give the parameter a default'
            : (given?.problem ?? 'Expected a parameter with a supported JSDoc type'),
        );
      const name = param.name.getText();
      if (nil && some(method.body!, (node) => isObjectDefault(node) && node.left.text === name))
        fail(
          param,
          `The default of ${name} must be its first use. Put it at the start of the body, and do not name ${name} in the contract`,
        );
      missingInput ||= optional;
      const fields = ts.isMethodDeclaration(method) ? methods.stringFields(type) : undefined;
      const numericField =
        ts.isMethodDeclaration(method) &&
        fallback &&
        ts.isPropertyAccessExpression(fallback) &&
        !fallback.questionDotToken &&
        fallback.expression.kind === ts.SyntaxKind.ThisKeyword &&
        commentType(param)?.kind === ts.SyntaxKind.NumberKeyword &&
        methods.fieldTypeNode(type, fallback.name.text)?.kind === ts.SyntaxKind.NumberKeyword &&
        !methods.accessor(type, fallback.name.text);
      const readsField = numericField || (!!fields && stringDefault(param, fields));
      // A call records what the default reads. The method itself can be called without the argument too.
      if (readsField) {
        const key = (fallback as ts.PropertyAccessExpression).name.text;
        if (numericField) methods.checkNumber(type, key);
        needsValue(type, key, param);
        if (!expanded) accesses.push({ root: 'this', key, kind: 'read' });
      }
      const created = declared?.type && !declared.union && methods.freshDefault(fallback, method);
      const fresh =
        !!created &&
        methods.sameType(created, declared.type!) &&
        !(integers && fallback && ts.isNewExpression(fallback) && fallback.arguments?.length);
      const stands = nullScalar || (nil && isNullByDefault(param));
      const empty = declared?.array && fallback && isEmptyArray(fallback);
      // The TypeScript projection checked the fresh zero literal against the
      // interface. An arbitrary object includes this case and every supplied
      // argument, including one that aliases another parameter.
      const projection = sources.generated?.get(resolve(file.fileName));
      const zero =
        fallback &&
        ts.isObjectLiteralExpression(fallback) &&
        !param.initializer &&
        !expanded &&
        !part &&
        !isAsync(method) &&
        ts.isMethodDeclaration(method) &&
        projection?.outputDefaults.has(projection.origin(param.name.getStart())) &&
        declared?.type;
      if (fallback && !stands && !scalarDefault(param) && !readsField && !fresh && !empty && !zero)
        fail(param, 'Unsupported parameter default');
      if (fresh && !expanded) newDefaults.push(created);
      if (declared?.sort === 'object') objects.set(name, { ...reference(declared), path: name, ...(nil && { nil }) });
      params.push({
        name,
        sort:
          views.integers.has(name) && isPlain(declared) && !optional
            ? 'number'
            : numericArgument
              ? plainSort
              : (!optional && declared?.sort) || parameterSort(declaration.parameters[i]!, checker, policy, optional),
        ...(declared?.class && { class: declared.class }),
        ...(nil && { nullable: nil }),
      });
    }
    for (const [index, param] of method.parameters.entries()) {
      if (!param.dotDotDotToken) continue;
      if (
        !expanded &&
        !part &&
        !waits &&
        ts.isMethodDeclaration(method) &&
        records.some((r) => r.array && r.name === param.name.getText())
      )
        continue;
      const input = params.find((p) => p.name === param.name.getText());
      const annotation = commentType(declaration.parameters[index]!);
      if (
        (!ts.isMethodDeclaration(method) && !constructs) ||
        waits ||
        part ||
        !arrayType(annotation, checker) ||
        !input ||
        !isArray(input.sort) ||
        records.some((record) => record.name === param.name.getText()) ||
        input.when ||
        input.set
      )
        fail(param, 'A method rest parameter needs a synchronous method without overrides and an array of scalars');
    }
    if (guarded) params.push({ name: '#own', sort: 'boolean' }, { name: '#ownValue', sort: plainSort });

    const stored = records.filter(({ name }) => name.startsWith('this.'));
    params.push(...stored.flatMap(arrayInputs), ...scalarArrays);
    if (lookup) params.push({ name: '#entry', sort: 'unknown' });

    // An array is a sequence of integer length, and its index is an integer.
    const hasArrays = !!arrayResult || params.some(({ sort }) => isArray(sort) || isCollection(sort));
    found.numeric ||= policy.mixed || hasArrays;

    // Each checked method has its own fields, so it needs its own copy of a callee.
    let id = expanded
      ? type.name + (isMethod ? '.' + (method.name?.getText() ?? 'constructor') : '')
      : name.replaceAll('.', '$');
    // Two files can declare classes of one name.
    while (lowered.some(({ fn }) => declaredName(fn.name) === id)) id += "'";
    // Another file can have a class of the same name.
    if (expanded) id += ' (' + name + (base ? ' as ' + proofKey(base) : '') + ' in ' + source.fileName + ')';
    const fn: Fn = {
      name: id,
      loc: location(part && 'runs' in part ? withContract(sources, part.runs).declaration : declaration),
      params,
      sort:
        arrayResult || elements
          ? 'number'
          : returnsVoid || fields
            ? (structured?.nil ?? 'boolean')
            : returned && !missing && result?.sort !== 'object' && result?.sort !== 'unknown'
              ? declaredSort(primitive(checker.getTypeFromTypeNode(returned), returned), returned, checker, policy)
              : result!.sort,
      ...(fields && { fields }),
      ...(structured && { object: structured }),
      ...(arrayResult && { arrayResult }),
      ...(presence && { missing: presence, fields: [{ name: presenceOf(''), sort: presence }] }),
      ...(Object.keys(promises).length > 0 && { functions: promises }),
      ...(records.length > stored.length && { records: records.slice(0, records.length - stored.length) }),
      ...(elements && { recordResult: elements }),
      ...(elements?.array && !arrayType(returned, checker)?.readonly && { newArray: true as const }),
      requires: [],
      ensures: [],
      body: [],
      heap,
      invariants,
      globals,
      ...(expanded && { expanded }),
      ...(trusted && { trusted }),
      ...(constructs && { constructs }),
      ...(result?.nullable && { nullable: true }),
      ...(part &&
        'overrides' in part && {
          ...(part.frame && { callFrame: part.frame }),
          relies: [proofKey(method), ...part.overrides.map((override) => proofKey(override, method))],
        }),
    };
    if (
      trusted &&
      isMethod &&
      (hasArrays ||
        fields ||
        elements ||
        fn.functions ||
        records.length ||
        fn.sort === 'object' ||
        params.slice(1).some((p) => p.sort === 'object') ||
        missing ||
        layout)
    )
      fail(method, 'A @trusted method can take only scalar arguments and return a scalar or void');
    const counter =
      fn.sort === 'float64' &&
      ts.isMethodDeclaration(method) &&
      isStaticMember(method) &&
      ts.isIdentifier(method.name) &&
      method.body &&
      [1, 3].includes(method.body.statements.length) &&
      privateCounter(methods.statics(type), method.name.text);

    const entry: Body = { method, sizes, initialized, fn, type, copy: declaration, file, views, result, part, kept };
    lowered.push(entry);
    accessed.set(fn, accesses);
    const page: PageFields = new Map();
    pages.set(fn, page);
    /** What `this` is: the receiver, or in a getter that is expanded the object that is read. */
    let self: Typed = {
      sort: 'object',
      expr: { kind: 'var', name: 'this', loc: location(declaration) },
      object: { type, path: 'this' },
    };
    const getters = new Set<ts.Node>();
    let given: ReadonlyMap<string, Typed> | undefined;
    // The accesses have no path, so a permission cannot name them.
    for (const { name, sort } of records)
      for (const field of leaves(name, sort as Shape)) accesses.push({ key: field.name, kind: 'read' });
    const { widths, bounds } = statedSizes(declaration, checker);
    for (const [path, size] of inherited) widths.set(path, size);
    /** The counters of the loops that are unrolled, and their values in this iteration. */
    const counters = new Map<ts.Symbol, number>();
    const counterValue = (node: ts.Node) =>
      ts.isIdentifier(node) ? counters.get(checker.getSymbolAtLocation(node)!) : undefined;
    let temporaries = 0;

    // A required field can be used as a number throughout a read-only computation.
    // Keep the guard as an explicit presence test even on a definite-assignment field.
    function requiredField() {
      if (
        !ts.isMethodDeclaration(method) ||
        isStaticMember(method) ||
        isAsync(method) ||
        !method.body ||
        method.body.statements.length !== 1 ||
        !ts.isReturnStatement(method.body.statements[0]!) ||
        !declaration.body ||
        !ts.isBlock(declaration.body)
      )
        return;
      const first = declaration.body.statements[0];
      if (
        !first ||
        !ts.isExpressionStatement(first) ||
        !ts.isCallExpression(first.expression) ||
        marker(checker, first.expression) !== 'requires'
      )
        return;
      const clause = first.expression.arguments[0];
      if (
        !clause ||
        !ts.isBinaryExpression(clause) ||
        clause.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        !isUndefined(clause.right) ||
        !ts.isPropertyAccessExpression(clause.left) ||
        clause.left.expression.kind !== ts.SyntaxKind.ThisKeyword
      )
        return;
      const key = clause.left.name.text;
      const annotation = methods.fieldTypeNode(type, key);
      const domain = nullableDomain(annotation);
      if (annotation?.kind !== ts.SyntaxKind.NumberKeyword && !(domain?.numeric === 'number' && !domain.null)) return;
      if (!domain && !methods.unset(type, key)) return;
      if (
        some(
          method.body,
          (n) =>
            ts.isCallExpression(n) ||
            ts.isNewExpression(n) ||
            ts.isPostfixUnaryExpression(n) ||
            ts.isDeleteExpression(n) ||
            ts.isElementAccessExpression(n) ||
            ts.isFunctionLike(n) ||
            (ts.isPrefixUnaryExpression(n) &&
              [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator)) ||
            (ts.isBinaryExpression(n) &&
              n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
            (ts.isPropertyAccessExpression(n) &&
              (n.expression.kind !== ts.SyntaxKind.ThisKeyword || n.name.text !== key)),
        )
      )
        return;
      return key;
    }

    /** A direct, unconditional call can establish a field before a postcondition reads it.
     * Overrides use only their contract and need not execute the assignment. */
    function callsStore(call: ts.CallExpression, key: string) {
      const callee = call.expression;
      if (
        !isMethod ||
        !ts.isPropertyAccessExpression(callee) ||
        callee.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        call.questionDotToken ||
        callee.questionDotToken
      )
        return false;
      if (part || code || placeholder) return false;
      const cls = methods.classDeclaration(type);
      const target = cls?.members.find(
        (member): member is ts.MethodDeclaration =>
          ts.isMethodDeclaration(member) &&
          !isStaticMember(member) &&
          ts.isIdentifier(member.name) &&
          member.name.text === callee.name.text,
      );
      if (!cls || !target || isAsync(target) || !setsField(target.body, key)) return false;
      // The ordinary lowering of the call also checks replacement, arguments and preconditions.
      return !methods.overriding(cls, target).length;
    }

    /** Note that the code or a contract reads or writes a field. Only a write can use a field without a value. */
    function access(owner: Typed, key: string, kind: Access['kind'], node: ts.Node, mode: Mode) {
      const { object } = owner;
      const ready = scratchFields.get(owner.expr) === key || (object?.path === 'this' && initialized === key);
      // A postcondition can say what the method stores.
      const stored =
        object?.path === 'this' &&
        !mode.entry &&
        (mode.inContract && !inLoop(node)
          ? mode.post && setsField(declaration.body, key, undefined, (call) => callsStore(call, key))
          : setsField(declaration.body, key, node));
      if (kind === 'read' && !stored && !(object?.path === 'this' && key === requiredKey))
        for (const cls of object?.union ?? [object?.type ?? (object?.field && container(object.field))])
          if (cls && !ready) needsValue(cls, key, node);
      if (kind === 'write' && object?.type && object.path !== fresh && !isMade(object.path)) {
        const problem = methods.narrowerField(node as ts.AccessExpression, key, object.type);
        if (problem) fail(node, problem);
      }
      if (!mode.inContract || inLoop(node)) accesses.push({ root: object?.path, key, kind, type: object?.type });
      onPage(owner, key, node);
    }

    function onPage({ expr, object }: Typed, key: string, node: ts.Node) {
      const types = object?.union ?? [object?.type];
      const fields = [object?.field, ...types.map((type) => type?.field)].filter((field) => field !== undefined);
      const array = object?.array || (object?.field?.owner && methods.arrayField(object.field.owner, object.field.key));
      if (
        heldByBrowser(object?.field) ||
        types.some((type) => type && browserField(type, key)) ||
        // No collection of the language is an object of the browser.
        (!array && !object?.view && !object?.map && types.some((type) => methods.hidesBrowser(type, key))) ||
        fields.some((field) => methods.storesBrowser(field, key))
      )
        page.set(pageField(expr, key), node);
    }

    /** The type of a field, which the method then uses. */
    function use(object: Typed, key: string, node: ts.Node, stated?: Stated) {
      const declared = data(object, key, node, stated, views);
      field(key, declared, node);
      return declared;
    }

    /** The value that a field has now, or at entry. */
    function load(
      object: Typed,
      key: string,
      declared: Declared,
      loc: Expr['loc'],
      entry?: boolean,
      index?: Expr,
    ): Typed {
      const { sort } = declared;
      const path = object.object?.path && object.object.path + '.' + key;
      const when = object.object?.type?.tagged?.find((f) => f.name === key)?.when;
      if (when) {
        const tag = field(when.tag, { sort: when.sort }, method);
        const test = hasTag(when, { kind: 'field', object: object.expr, field: tag, entry, loc });
        return {
          sort,
          expr: withCheck(
            '#hasTag' + temporaries++,
            { kind: 'field', object: object.expr, field: key, entry, loc },
            test,
            'Check the tag before reading ' + key,
            loc,
          ),
        };
      }
      return {
        sort,
        expr: { kind: 'field', loc, object: object.expr, field: key, ...(index && { index }), ...(entry && { entry }) },
        ...(sort === 'object' && { object: { ...reference(declared), path } }),
      };
    }

    /** The field that a path such as `this.min.x` in `@preserves` or `@writes` names. */
    function named(path: string, tag: string) {
      const [root, ...keys] = path.split('.') as [string, ...string[]];
      const key = keys.pop();
      const { loc } = self.expr;
      const known = root === 'this' ? self.object : objects.get(root);
      if (!key || !known) return fail(method, `Expected paths to fields in @${tag}`);
      if (known.nil) fail(method, `${root} can be ${known.nil}, so its fields are unsupported in @${tag}`);
      const param: Typed = { sort: 'object', expr: { kind: 'var', name: root, loc }, object: known };
      const object = keys.reduce((from, step) => load(from, step, use(from, step, method), loc), param);
      onPage(object, key, method);
      return { object, key, declared: use(object, key, method) };
    }

    function preserved(path: string) {
      const { object, key, declared } = named(path, 'preserves');
      if (declared.sort === 'object') fail(method, 'A reference is unsupported in @preserves');
      return { object: object.expr, field: key, path };
    }

    /** A parameter for an object that can be null or undefined, for a place that takes both. */
    function optional(lowering: Lowering, node: ts.Expression, scope: Scope): (Typed & { nil: string }) | undefined {
      if (ts.isParenthesizedExpression(node)) return optional(lowering, node.expression, scope);
      if (!ts.isIdentifier(node) || given?.has(node.text)) return;
      const name = lowering.irName(node);
      const { nil, ...object } = objects.get(name) ?? {};
      if (!nil || scope.get(name) !== 'object') return;
      return {
        sort: 'object',
        expr: { kind: 'var', name, loc: location(node) },
        object,
        nil: bothMissing.has(name) ? 'null or undefined' : nil,
      };
    }

    const isNil = (op: '===' | '!==', left: Expr): Expr => {
      const { loc } = left;
      return { kind: 'binary', op, left, right: { kind: 'null', loc }, loc };
    };

    /** The same object, where it is there. */
    const there = (lowering: Lowering, value: Typed, message: string): Typed => ({
      ...value,
      expr: withCheck(lowering.freshCallbackBinding(), value.expr, isNil('!==', value.expr), message, value.expr.loc),
    });

    /** `===`, `!==`, `==` or `!=` with a parameter for an object that can be null or undefined. */
    function compareOptional(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      if (!ts.isBinaryExpression(node)) return;
      const op = node.operatorToken.getText();
      if (!/^[!=]==?$/.test(op)) return;
      const [a, b] = [node.left, node.right].map((side) => optional(lowering, side, scope));
      const param = a ?? b;
      if (!param) return;
      const loc = location(node);
      const other = a ? node.right : node.left;
      const strict = op.length === 3;
      const none = other.kind === ts.SyntaxKind.NullKeyword ? 'null' : isUndefined(other) ? 'undefined' : undefined;
      let expr: Expr;
      const absentKind = (value: Typed & { nil: string }): Expr =>
        value.nil === 'null or undefined'
          ? { kind: 'var', name: value.object!.path + '#undefined', loc }
          : { kind: 'literal', value: value.nil === 'undefined', loc };
      if (none && strict && param.nil === 'null or undefined')
        expr = {
          kind: 'binary',
          op: '&&',
          left: isNil('===', param.expr),
          right: {
            kind: 'binary',
            op: '===',
            left: absentKind(param),
            right: { kind: 'literal', value: none === 'undefined', loc },
            loc,
          },
          loc,
        };
      else if (none)
        expr = strict && none !== param.nil ? { kind: 'literal', value: false, loc } : isNil('===', param.expr);
      else {
        const value = (a && b) ?? lowering.expression(other, scope, mode);
        if (!value.object?.known && value.object?.path !== 'this')
          return fail(node, 'Expected null, undefined or an object of a class');
        if (canBeNaN(param.object) || canBeNaN(value.object)) fail(node, notItself);
        const same: Expr = { kind: 'binary', op: '===', left: param.expr, right: value.expr, loc };
        // One object stands for null and undefined, and anything else that is missing is null.
        const kinds = a && b ? a.nil === b.nil : param.nil === 'null';
        if (strict && (param.nil === 'null or undefined' || b?.nil === 'null or undefined')) {
          const otherKind: Expr = a && b ? absentKind(b) : { kind: 'literal', value: false, loc };
          const equal: Expr = { kind: 'binary', op: '===', left: absentKind(param), right: otherKind, loc };
          expr = {
            kind: 'binary',
            op: '&&',
            left: same,
            right: { kind: 'binary', op: '||', left: isNil('!==', param.expr), right: equal, loc },
            loc,
          };
        } else
          expr =
            kinds || !strict ? same : { kind: 'binary', op: '&&', left: isNil('!==', param.expr), right: same, loc };
      }
      return { sort: 'boolean', expr: op[0] === '!' ? { kind: 'unary', op: '!', operand: expr, loc } : expr };
    }

    /** `x ?? y` or `x || y` for a parameter x for an object that can be null or undefined. */
    function fallbackObject(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      const param = isFallback(node) && optional(lowering, node.left, scope);
      if (!param) return;
      const { right } = node as ts.BinaryExpression;
      if (some(right, ts.isCallOrNewExpression))
        fail(right, 'A call is unsupported here. Test the parameter with if and call in the branch');
      const other = lowering.expression(right, scope, mode);
      const [type, second] = [param.object!.type, other.object?.type];
      if (type?.scalar && (node as ts.BinaryExpression).operatorToken.kind === ts.SyntaxKind.BarBarToken)
        fail(node, canBeFalseScalar);
      if (!type || !second || !methods.sameType(type, second)) return fail(right, 'Expected the declared class');
      const { expr } = param;
      const object = { ...param.object, path: undefined };
      return {
        sort: 'object',
        expr: { kind: 'conditional', test: isNil('!==', expr), yes: expr, else: other.expr, loc: location(node) },
        object,
      };
    }

    /** The object before the `?.` of a chain, and whether it is there. */
    function skipped(lowering: Lowering, chain: ts.Expression, scope: Scope, mode: Mode) {
      if (!ts.isOptionalChain(chain)) return;
      let link: ts.Expression = chain;
      while (ts.isCallExpression(link) || (isAccess(link) && !link.questionDotToken)) link = link.expression;
      if (!isAccess(link) || !lowering.skips(link) || hasMethodCall(link.expression)) return;
      if (!refers(lowering, link.expression, scope, mode)) return;
      const { object, expr } =
        optional(lowering, link.expression, scope) ?? lowering.expression(link.expression, scope, mode);
      if (!object?.known) return;
      return { link, test: isNil('!==', expr) };
    }

    /** `p?.x ?? y`, or `p?.x` where only its truth matters. */
    function chained(
      lowering: Lowering,
      node: ts.Expression,
      scope: Scope,
      mode: Mode,
      condition: boolean,
    ): Typed | undefined {
      const nullish = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;
      if (!nullish && !condition) return;
      const chain = nullish ? node.left : node;
      const found = skipped(lowering, chain, scope, mode);
      if (!found) return;
      const { link, test } = found;
      const loc = location(node);
      const value = lowering.chain('', link, () => lowering.expression(chain, scope, mode, { condition }));
      if (!nullish) {
        const right = truth(value, node, fail);
        return { sort: 'boolean', expr: { kind: 'binary', op: '&&', left: test, right, loc } };
      }
      if (value.sort === 'object' || isNullable(value.sort)) return fail(node, 'Expected a plain value before ??');
      const other = convert(lowering.expression(node.right, scope, mode), value.sort, node.right);
      return { sort: value.sort, expr: { kind: 'conditional', test, yes: value.expr, else: other, loc } };
    }

    /** Only the fields in the checked frame or explicit `@writes` can change at a summary call. */
    function contractEffects(): Stmt[] {
      const unsupported = (what: string) =>
        fail(
          method,
          `${what} in the contract of ${labelOf(method)}${trusted ? ' with @trusted' : ', which a subclass overrides'}`,
        );
      if (views.views.size || layout) unsupported('A Float64Array is unsupported');
      if (arrayResult || missing) unsupported('This result type is unsupported');
      const lists = (part && 'overrides' in part && part.frame) || {
        reads: permissionOf(method, 'reads'),
        writes: permissionOf(method, 'writes'),
      };
      // Without a list, the overrides can read anything.
      if (!lists.reads) accesses.push({ key: 'any field', kind: 'read' });
      for (const path of lists.reads ?? []) {
        // A read permission can name an opaque native field. No value is loaded for it.
        if (trusted && !path.startsWith('this.')) fail(method, 'Expected a receiver field in @reads');
        const [root, ...keys] = path.split('.');
        accesses.push({ root: [root, ...keys.slice(0, -1)].join('.'), key: keys.at(-1)!, kind: 'read' });
      }
      // A proved SameValue equality to an input or an entry field determines the exact
      // float64 value, including NaN and signed zero. Only use these equalities when every
      // write is on the receiver, so an alias cannot overwrite a different declared path.
      function exact(key: string): Expr | undefined {
        if (!fn.callFrame || fn.requires.length || !fn.callFrame.writes.every((path) => path.startsWith('this.')))
          return;
        for (const { expr } of fn.ensures) {
          if (expr.kind !== 'binary' || expr.op !== 'is') continue;
          const { left, right } = expr;
          if (
            left.kind !== 'field' ||
            left.field !== key ||
            left.entry ||
            left.index ||
            left.object.kind !== 'var' ||
            left.object.name !== 'this'
          )
            continue;
          if (right.kind === 'var' && fn.params.some((p) => p.name === right.name && p.sort === 'float64'))
            return right;
          if (
            right.kind === 'field' &&
            right.entry &&
            !right.index &&
            right.object.kind === 'var' &&
            right.field === key
          ) {
            const owner = right.object.name;
            if (fn.params.some((param) => param.sort === 'object' && param.name === owner)) return right;
          }
        }
      }
      const changes = (lists.writes ?? []).flatMap((path, i): Stmt[] => {
        if (trusted && !/^this\.\w+$/.test(path)) fail(method, 'Expected a direct receiver field in @writes');
        const { object, key, declared } = named(path, 'writes');
        if (declared.sort === 'object') unsupported(`${path} is no number, string or boolean, so it is unsupported`);
        const { loc } = object.expr;
        accesses.push({ root: object.object?.path, key, kind: 'write', type: object.object?.type });
        const value = declared.sort === 'float64' && exact(key);
        return [
          // An override can leave the field alone, so it needs a value before the call.
          { kind: 'const', name: '#before' + i, expr: load(object, key, declared, loc).expr, loc },
          { kind: 'write', object: object.expr, field: key, loc, ...(value && { value }) },
        ];
      });
      if (fn.sort !== 'object') return changes;
      const same = fn.ensures.flatMap(({ result: name, expr }) => {
        const is = (e: Expr, of: (name: string) => boolean) => e.kind === 'var' && of(e.name);
        const { loc } = expr;
        return expr.kind === 'binary' &&
          expr.op === '===' &&
          is(expr.left, (n) => n === name) &&
          expr.right.kind === 'var'
          ? [{ kind: 'return', expr: expr.right, loc } as const]
          : [];
      });
      if (same[0]) return [...changes, same[0]];
      fn.someObject = { class: result!.class };
      return changes;
    }

    /** Run an override with the arguments of this method. */
    function runOverride(target: Overridable): Stmt[] {
      const { loc } = fn;
      const text = `${labelOf(target)} overrides ${labelOf(method)}`;
      const reject = (reason: string) => fail(target, `${text}, but ${reason}`);
      if (isAsync(target)) reject('is async, which is unsupported there');
      if (target.parameters.some((p) => !!p.dotDotDotToken)) reject('has a rest parameter');
      const given = lowerCallable(type, target, true);
      if (views.views.size || layout || given.views.views.size) reject('a Float64Array is unsupported there');
      if (arrayResult || missing || given.fn.arrayResult || given.result?.missing)
        reject('this result type is unsupported there');
      const values = params.slice(1).map(({ name, sort }): Typed => {
        const object = objects.get(name);
        return { sort: sort as Sort, expr: { kind: 'var', name, loc }, ...(object && { object }) };
      });
      const paths = new Map([['this', 'this']]);
      const actuals = target.parameters.map((param, i) => {
        const { name, sort } = given.fn.params[i + 1]!;
        const initial = defaultOf(target, param);
        const value =
          values[i] ??
          (optionalScalar(param)
            ? { sort: 'undefined' as const, expr: { kind: 'literal' as const, value: undefined, loc } }
            : // It gets no argument, so it always has its default.
              initial && ts.isNumericLiteral(initial)
              ? integer(Number(initial.text), loc)
              : reject(`${name} is no parameter of ${labelOf(method)}`));
        if (value.object?.nil && value.object.nil !== annotated(target, param)?.declared?.nil)
          reject(`its parameter ${name} cannot be ${value.object.nil}`);
        if (value.object?.path) paths.set(name, value.object.path);
        return assigned(value, { ...annotated(target, param)?.declared, sort: sort as Sort }, param);
      });
      accesses.push(
        ...accessed.get(given.fn)!.map((access) => {
          const [root, ...rest] = access.root?.split('.') ?? [];
          const from = root && paths.get(root);
          const own = root === fresh || isMade(access.root);
          return { ...access, root: own ? access.root : from && [from, ...rest].join('.') };
        }),
      );
      const clauses = clausesOf(target, 'requires');
      const types = given.fn.requires.length - clauses.length;
      given.fn.asks = given.fn.requires.map((_, i) =>
        i < types
          ? `${text}, but the type of one of its parameters allows less`
          : `${text}, but needs more: the contract of ${labelOf(method)} does not imply @requires ${clauses[i - types]}`,
      );
      const guarantees = clausesOf(method, 'ensures');
      const refined = fn.ensures.length - guarantees.length;
      fn.ensures = fn.ensures.map((post, i) => ({
        ...post,
        expr: { ...post.expr, loc },
        message:
          i < refined
            ? `${text}, but can return a value that is not of the declared type ${post.refinement}`
            : `${text}, but does not keep its @ensures ${guarantees[i - refined]}`,
      }));
      const expr: Expr = { kind: 'call', loc, name: given.fn.name, args: [self.expr, ...actuals] };
      if (returnsVoid) return [{ kind: 'const', name: '#call', expr, loc }];
      if (isVoid(target)) reject('returns nothing');
      const value: Typed = {
        sort: given.fn.sort as Sort,
        expr,
        ...(given.result?.sort === 'object' && { object: reference(given.result) }),
      };
      return [{ kind: 'return', expr: assigned(value, { ...result, sort: fn.sort as Sort }, target), loc }];
    }

    // Expanded method preconditions see the state at the call, after any
    // writes by the caller. An override summary still uses its own old state.
    const entryMode = (mode: Mode): Mode => ({ ...mode, post: true, entry: !fn.expanded || !!fn.relies });
    /** The operand of `old(...)` or of a snapshot. */
    function entryValue(node: ts.CallExpression, mode: Mode) {
      const { expression: callee } = node;
      const old = mode.post && ts.isIdentifier(callee) && callee.text === 'old' && !checker.getSymbolAtLocation(callee);
      if ((old || (mode.inContract && marker(checker, node) === 'snapshot')) && node.arguments.length === 1)
        return node.arguments[0]!;
    }

    /** Require the actual class binding. A parameter or a local can have the same name. In a static method, `this` is it. */
    function staticOwner(callee: ts.PropertyAccessExpression) {
      const { expression } = callee;
      const own =
        expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isMethodDeclaration(declaration) &&
        isStaticMember(declaration);
      if (own && ts.isClassDeclaration(declaration.parent) && declaration.parent.name)
        return { file, name: declaration.parent.name.text };
      if (ts.isIdentifier(expression) && checker.getSymbolAtLocation(expression)?.declarations?.some(importsOne)) {
        const ref = { file, name: expression.text };
        if (methods.classDeclaration(ref)) return ref;
      }
      if (
        !ts.isIdentifier(expression) ||
        !ts.isClassDeclaration(declaration.parent) ||
        checker.getSymbolAtLocation(expression)?.valueDeclaration !== declaration.parent
      )
        return;
      return { file, name: expression.text };
    }

    /** A dictionary has no fixed set of own keys. A standalone query can
     * observe the length of a fresh array or a boolean about all its values. */
    function dictionaryQuery(node: ts.Expression): Stmt[] | undefined {
      if (
        expanded ||
        part ||
        !ts.isMethodDeclaration(method) ||
        isStaticMember(method) ||
        method.parameters.length ||
        method.body?.statements.length !== 1 ||
        !result ||
        !ts.isClassDeclaration(method.parent)
      )
        return;
      const outer = ts.isCallExpression(node) ? node.expression : node;
      if (!ts.isPropertyAccessExpression(outer) || outer.questionDotToken || !ts.isCallExpression(outer.expression))
        return;
      const call = outer.expression;
      const [dictionary, extra] = call.arguments;
      if (
        !dictionary ||
        extra ||
        !ts.isPropertyAccessExpression(dictionary) ||
        dictionary.questionDotToken ||
        dictionary.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isPropertyAccessExpression(call.expression) ||
        call.questionDotToken ||
        !ts.isIdentifier(call.expression.expression) ||
        call.expression.expression.text !== 'Object' ||
        !ofGlobal(call.expression.expression)
      )
        return;
      const every = ts.isCallExpression(node);
      if (every) {
        const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(dictionary), ts.IndexKind.String);
        if (!element || !(element.flags & ts.TypeFlags.Object) || scalarIn(element, checker)) return;
        const [callback, second] = node.arguments;
        if (
          outer.name.text !== 'every' ||
          call.expression.name.text !== 'values' ||
          !callback ||
          second ||
          !ts.isArrowFunction(callback) ||
          callback.parameters.length !== 1 ||
          !ts.isIdentifier(callback.parameters[0]!.name) ||
          callback.parameters[0]!.initializer ||
          isAsync(callback) ||
          !ts.isPrefixUnaryExpression(callback.body) ||
          callback.body.operator !== ts.SyntaxKind.ExclamationToken
        )
          return;
        const predicate = unwrap(callback.body.operand);
        if (
          !ts.isBinaryExpression(predicate) ||
          predicate.operatorToken.kind !== ts.SyntaxKind.InKeyword ||
          !ts.isStringLiteralLike(predicate.left) ||
          !ts.isIdentifier(predicate.right) ||
          predicate.right.text !== callback.parameters[0]!.name.text
        )
          return;
      } else if (outer.name.text !== 'length' || call.expression.name.text !== 'keys') return;
      // Reading dictionary entries can invoke getters. The contract may
      // observe only the scalar answer and cannot rely on preserved state.
      if (
        methods.invariants(type).length ||
        !declaration.body ||
        declaration.body.statements.some(
          (line) =>
            !ts.isReturnStatement(line) &&
            (!ts.isExpressionStatement(line) ||
              !ts.isCallExpression(line.expression) ||
              !generated(line.expression) ||
              line.expression.arguments.some((arg) =>
                some(
                  arg,
                  (item) =>
                    item.kind === ts.SyntaxKind.ThisKeyword ||
                    ts.isCallExpression(item) ||
                    (ts.isIdentifier(item) && item.text !== 'result'),
                ),
              )),
        )
      )
        return;
      const writes = moduleWrites(file);
      if (writes.properties.has(call.expression.name.text) || writes.computed.length) return;
      const key = dictionary.name.text;
      if (methods.accessor(type, key)) return;
      let annotation = methods.fieldTypeNode(type, key);
      if (!annotation) {
        const constructor = method.parent.members.find(ts.isConstructorDeclaration);
        for (const stmt of constructor?.body?.statements ?? []) {
          if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) continue;
          const { left, right, operatorToken } = stmt.expression;
          if (
            operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            !ts.isPropertyAccessExpression(left) ||
            left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
            left.name.text !== key ||
            !ts.isIdentifier(right)
          )
            continue;
          const arg = constructor!.parameters.find((p) => p.name.getText() === right.text);
          if (arg) annotation = commentType(arg);
        }
      }
      const ref = namedType(annotation);
      if (
        !annotation ||
        !ref ||
        globalName(ref) !== 'Record' ||
        !ts.isTypeReferenceNode(annotation) ||
        annotation.typeArguments?.length !== 2 ||
        annotation.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword
      )
        return;
      access(self, key, 'read', dictionary, {});
      const loc = location(node);
      const name = '#dictionary' + temporaries++;
      const object: Expr = { kind: 'var', name, loc };
      const keyName = every ? field('#every', { sort: 'boolean' }, node) : field('length', lengthField, node);
      const read: Typed = { sort: every ? 'boolean' : 'number', expr: { kind: 'field', object, field: keyName, loc } };
      return [
        { kind: 'const', name, expr: { kind: 'new', loc }, loc },
        { kind: 'write', object, field: keyName, loc },
        { kind: 'return', expr: assigned(read, result, node), loc },
      ];
    }

    /** A static dictionary can acquire more entries between calls. The fresh
     * array of distinct values has an arbitrary array length, even when the
     * field initializer is an empty literal. */
    function registryValues(node: ts.Expression, elements: ClassRef) {
      if (
        !ts.isMethodDeclaration(declaration) ||
        !ts.isClassDeclaration(declaration.parent) ||
        !!ts.getDecorators(declaration.parent)?.length ||
        !isStaticMember(declaration) ||
        !ts.isArrayLiteralExpression(node) ||
        node.elements.length !== 1
      )
        return false;
      const spread = node.elements[0]!;
      if (!ts.isSpreadElement(spread) || !ts.isNewExpression(spread.expression)) return false;
      const set = spread.expression;
      if (
        !ts.isIdentifier(set.expression) ||
        set.expression.text !== 'Set' ||
        !ofGlobal(set.expression) ||
        set.arguments?.length !== 1 ||
        set.typeArguments
      )
        return false;
      const values = set.arguments[0]!;
      if (
        !ts.isCallExpression(values) ||
        values.arguments.length !== 1 ||
        values.typeArguments ||
        values.questionDotToken ||
        !ts.isPropertyAccessExpression(values.expression) ||
        values.expression.name.text !== 'values' ||
        values.expression.questionDotToken ||
        !ts.isIdentifier(values.expression.expression) ||
        values.expression.expression.text !== 'Object' ||
        !ofGlobal(values.expression.expression)
      )
        return false;
      const registry = values.arguments[0]!;
      if (
        !ts.isPropertyAccessExpression(registry) ||
        registry.questionDotToken ||
        !ts.isIdentifier(registry.expression)
      )
        return false;
      const owner = staticOwner(registry);
      if (
        !owner ||
        checker.getSymbolAtLocation(registry.expression)?.valueDeclaration !== declaration.parent ||
        !methods.sameType(owner, elements) ||
        staticChange(methods.statics(owner), registry.name.text, false)
      )
        return false;
      const [field, ...others] = declaration.parent.members.filter(
        (m) => isStaticMember(m) && (!m.name || !ts.isIdentifier(m.name) || m.name.text === registry.name.text),
      );
      if (others.length || !field?.name || !ts.isIdentifier(field.name)) return false;
      // No earlier initializer can run the method before the registry exists.
      if (
        declaration.parent.members
          .slice(0, declaration.parent.members.indexOf(field))
          .some((m) => ts.isClassStaticBlockDeclaration(m) || (isStaticMember(m) && !ts.isMethodDeclaration(m)))
      )
        return false;
      if (
        !ts.isPropertyDeclaration(field) ||
        !field.initializer ||
        !ts.isObjectLiteralExpression(field.initializer) ||
        field.initializer.properties.length ||
        ts.getDecorators(field)?.length
      )
        return false;
      const type = field.type ?? commentType(field);
      return (
        !!type &&
        ts.isTypeReferenceNode(type) &&
        type.typeName.getText() === 'Record' &&
        type.typeArguments?.length === 2 &&
        type.typeArguments[0]!.kind === ts.SyntaxKind.StringKeyword &&
        type.typeArguments[1]!.getText() === owner.name
      );
    }

    function listAt(node: ts.Expression) {
      if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
      const owner = staticOwner(node);
      return owner && staticStrings(methods.statics(owner), node.name.text);
    }

    /** The static method that a call through the class runs, or one through `this`, which can be a subclass. */
    function ownStatic(owner: ClassRef, callee: ts.PropertyAccessExpression) {
      const key = callee.name.text;
      const inherited = callee.expression.kind === ts.SyntaxKind.ThisKeyword;
      // A subclass can inherit the caller but it never inherits a private static brand.
      if (inherited && ts.isPrivateIdentifier(callee.name))
        fail(callee, 'Call the private static method through its declaring class');
      const change = staticChange(methods.statics(owner), key, inherited);
      if (change) fail(callee, `${callee.getText()} may run another method, because ${change}`);
      return methods.staticMethod(owner, key);
    }

    function refers(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): boolean {
      if (lowering.parts.has(node) || (ts.isPropertyAccessExpression(node) && staticOwner(node))) return false;
      const inner = (child: ts.Expression) => refers(lowering, child, scope, mode);
      if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || isAccess(node))
        return inner(node.expression);
      if (ts.isIdentifier(node)) {
        const name = lowering.irName(node);
        return scope.get(name) === 'object' || !!objects.get(name)?.missing || !!global(node, mode);
      }
      if (ts.isNewExpression(node)) return !!made(node);
      if (isFallback(node)) return !!optional(lowering, node.left, scope);
      // In a static method, `this` is the class.
      if (!ts.isCallExpression(node)) return node.kind === ts.SyntaxKind.ThisKeyword && (isMethod || getters.size > 0);
      const entry = entryValue(node, mode);
      if (entry) return inner(entry);
      if (!ts.isPropertyAccessExpression(node.expression)) return false;
      const { expression: receiver } = node.expression;
      // A field cannot be read or written through `super`.
      return !!staticOwner(node.expression) || receiver.kind === ts.SyntaxKind.SuperKeyword || inner(receiver);
    }

    /** The object, name and type of a field or an array element. */
    function place(
      lowering: Lowering,
      node: ts.AccessExpression,
      scope: Scope,
      mode: Mode,
      kind: Access['kind'] = 'read',
    ): Omit<Place, 'id' | 'object'> & { object: Typed } {
      if (lowering.skips(node)) fail(node, 'Optional access is unsupported here');
      if (mode.quantified || mode.inCallback) fail(node, 'Fields are unsupported in a quantifier or a callback');
      const privateEntry = !lookup && dictionary(node);
      if (privateEntry) {
        const { key, kind: entry, argument } = privateEntry;
        if (
          kind === 'read' &&
          (mode.inContract ||
            entry !== ts.SyntaxKind.AnyKeyword ||
            accesses.some((a) => a.kind === 'write' && a.key === key) ||
            inLoop(node))
        )
          fail(node, 'A changing dictionary entry cannot be observed here');
        access(self, key, kind, node, mode);
        const declared: Declared = { sort: entry === ts.SyntaxKind.NumberKeyword ? plainSort : 'unknown' };
        const index = lowering.expected(argument, scope, mode, 'string');
        return { object: self, key: field('#entries ' + key, { ...declared, keys: 'string' }, node), index, declared };
      }
      const object = lowering.expression(node.expression, scope, mode);
      const path = object.object?.path;
      const literal =
        ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        !node.argumentExpression.text.startsWith('#') &&
        object.object?.type &&
        methods.fieldTypeNode(object.object.type, node.argumentExpression.text)
          ? node.argumentExpression.text
          : undefined;
      if (ts.isPropertyAccessExpression(node) || literal !== undefined) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : literal!;
        const type = object.object?.type;
        if (kind === 'write' && key === 'length' && type && isContainer(type))
          fail(node, 'A write to the length of an array parameter is unsupported');
        const own = type && classSequences(type);
        const states = (kind: 'arrays' | 'capacities') =>
          sequences[kind].has(path + '.' + key) || own?.[kind].has('this.' + key);
        const through = ts.isPropertyAccessExpression(
          ts.findAncestor(node.parent, (n) => !ts.isParenthesizedExpression(n))!,
        );
        const leads =
          through ||
          (ts.isCallExpression(node.parent) && isLinked(node.parent)) ||
          ts.isVariableDeclaration(node.parent) ||
          (ts.isElementAccessExpression(node.parent) && node.parent.expression === node);
        const layouts = { view: views.views, integer: views.integers, flag: views.flags, owner: views.owners };
        const { parent } = node;
        const emptied =
          kind === 'write' &&
          ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          isEmptyArray(parent.right);
        const stated =
          states('arrays') ||
          (kind === 'write' &&
            ts.isBinaryExpression(parent) &&
            ts.isIdentifier(parent.right) &&
            arrayLengths.has(parent.right.text))
            ? 'sequence'
            : states('capacities')
              ? 'capacity'
              : ((Object.keys(layouts) as (keyof typeof layouts)[]).find((kind) =>
                  layouts[kind].has(path + '.' + key),
                ) ??
                // The code then goes on to the length or an element.
                (leads && type && isScalarArray(methods.fieldTypeNode(type, key)) ? 'owner' : undefined) ??
                (widths.has(path + '.' + key) ? 'array' : undefined) ??
                (emptied &&
                type &&
                (isScalarArray(methods.fieldTypeNode(type, key)) || tupleElement(methods.fieldTypeNode(type, key)))
                  ? 'sequence'
                  : undefined) ??
                // A field that the code reads through holds an object.
                (through && !(type && !methods.fieldTypeNode(type, key) && methods.arrayField(type, key))
                  ? 'owner'
                  : undefined));
        // The capacity and the length are integers.
        if (stated && stated !== 'array') found.numeric = true;
        const declared = data(object, key, node, stated, views);
        const owner =
          kind === 'read' &&
          type &&
          !object.object?.union &&
          !stated &&
          (declared.sort === 'boolean' || isPlain(declared)) &&
          methods.fieldTypeNode(type, key)
            ? type
            : undefined;
        const slot = field(key, declared, node, owner);
        // Code that is not checked can change the map of another object that holds it, at any time, but not the field.
        if (declared.map && code && through) fail(node, `A ${declared.map.name} is unsupported in an invariant`);
        access(object, key, kind, node, mode);
        return { object, key: slot, declared };
      }
      // A reset followed by one insertion gives the receiver a private,
      // fresh table. Only that exact key has a known value at exit.
      const dict = object.object?.type;
      if (
        dict &&
        methods.dictionary(dict) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(node.argumentExpression) &&
        !expanded &&
        !part &&
        !code &&
        isMethod &&
        !isAsync(method) &&
        !trusted &&
        ts.isMethodDeclaration(method) &&
        method.body?.statements.length === 3
      ) {
        const key = node.expression.name.text;
        const annotation = methods.fieldTypeNode(self.object!.type!, key);
        const item = annotation && ts.isTypeReferenceNode(annotation) && annotation.typeArguments?.[1];
        const declared = item && namedType(item);
        const [reset, put, end] = method.body.statements;
        const parameter = checker.getSymbolAtLocation(node.argumentExpression)?.valueDeclaration;
        const assignment = (s?: ts.Statement) =>
          s &&
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          s.expression;
        const first = assignment(reset);
        const second = assignment(put);
        if (
          declared &&
          methods.classDeclaration(declared) &&
          first &&
          second &&
          end &&
          ts.isReturnStatement(end) &&
          end.expression?.kind === ts.SyntaxKind.ThisKeyword &&
          ts.isObjectLiteralExpression(first.right) &&
          !first.right.properties.length &&
          ts.isPropertyAccessExpression(first.left) &&
          first.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          first.left.name.text === key &&
          ts.isElementAccessExpression(second.left) &&
          ts.isIdentifier(second.left.argumentExpression) &&
          second.left.argumentExpression.text === node.argumentExpression.text &&
          ts.isPropertyAccessExpression(second.left.expression) &&
          second.left.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
          second.left.expression.name.text === key &&
          ts.isIdentifier(second.right) &&
          parameter &&
          ts.isParameter(parameter) &&
          parameter.parent === declaration &&
          (kind === 'write' || (mode.post && !mode.entry))
        ) {
          const arg = lowering.expected(node.argumentExpression, scope, mode, 'string');
          const loc = location(node);
          const test: Expr = {
            kind: 'binary',
            op: '!==',
            left: arg,
            right: { kind: 'literal', value: '__proto__', loc },
            loc,
          };
          const index = withCheck(
            '#ownKey' + temporaries++,
            arg,
            test,
            'Exclude __proto__ before storing a dictionary entry',
            loc,
          );
          if (kind === 'write') accesses.push({ root: 'this', key, kind, element: true, type: self.object!.type });
          return {
            object: self,
            index,
            key: field('#dictionary ' + key, { sort: 'object', keys: 'string' }, node),
            declared: { sort: 'object', type: declared },
          };
        }
      }
      if (object.object?.sequence) fail(node, 'The elements of an array of records are unsupported');
      if (object.object?.view) {
        // Each object of the class would need the elements of the others to stay the same.
        if (code) fail(node, `The elements of a ${object.object.view} are unsupported in an invariant`);
        const index = lowering.expected(node.argumentExpression, scope, mode, 'number');
        // A permission names the field that holds the view.
        const [, owner, field] = /^(.+)\.(\w+)$/.exec(path ?? '') ?? [];
        if (!mode.inContract || inLoop(node))
          accesses.push({ root: owner, key: field ?? '#view cells', kind, element: true });
        const cell = element(slot(node), object.object.view);
        onPage(object, cell.key, node);
        return { object, index, ...cell };
      }
      const index = fixed(node.argumentExpression);
      const width = object.object?.array && path ? widths.get(path) : undefined;
      const { elements: type, items, field: arrayField } = object.object ?? {};
      const binding =
        !arrayField &&
        (type ?? !items) &&
        ts.isIdentifier(node.expression) &&
        localDeclaration(node.expression, checker);
      const parameter = binding && ts.isParameter(binding);
      const annotation = arrayField?.owner && methods.fieldTypeNode(arrayField.owner, arrayField.key);
      const scalar = annotation && storedScalars(annotation, plainSort);
      // Ordinary array elements have identity by array and index, without the overlapping storage of views.
      // A plain numeric cell can use the indexed write path without a refinement check.
      const numericParameter = parameter && object.object?.array && !type && !items;
      const instanceLoop = parameter && type && kind === 'read' && inLoop(node);
      const dynamic =
        (kind === 'read' || numericParameter) &&
        !code &&
        (object.object?.array || scalar) &&
        (!inLoop(node) || instanceLoop || (kind === 'read' && annotation && !type && !items)) &&
        ((annotation && width === undefined) ||
          (index === undefined &&
            (annotation ?? parameter) &&
            ts.isIdentifier(node.argumentExpression) &&
            scope.get(lowering.irName(node.argumentExpression)) === 'number'));
      if (dynamic && parameter && !numericParameter && !instanceLoop && width === undefined)
        fail(
          node,
          'A variable index into an object array parameter needs @requires ' +
            node.expression.getText() +
            '.length === N',
        );
      if (!dynamic && (width === undefined || index === undefined || !validMatrixIndex(index, width)))
        return fail(node, 'Expected a constant index below a length that a precondition states');
      context.readsCell = node;
      if (kind === 'write') context.storesCell = node;
      const invariantClass = type && classOf(type, node);
      const declared: Declared = type
        ? { sort: 'object', type, ...(invariantClass && { class: invariantClass }) }
        : items
          ? numericType(items, node)
          : scalar
            ? { sort: elementSort(scalar) }
            : number;
      if (dynamic) {
        context.indexedCell = node;
        if (scalar) methods.checkContainer(arrayField!.owner, arrayField!.key!, 'Array');
        const { sort, expr: at } = lowering.expression(node.argumentExpression, scope, mode);
        if (sort !== 'number') fail(node.argumentExpression, 'Expected a whole number as an index, such as an int');
        field('length', lengthField, node);
        const key = field(cellsOf(declared.sort), declared, node);
        onPage(object, key, node);
        if (!mode.inContract || inLoop(node)) accesses.push({ root: path, key, kind, array: { field: arrayField } });
        return { object, key, declared, index: at };
      }
      context.fixedCell = node;
      const key = String(index);
      field(key, declared, node);
      onPage(object, key, node);
      if (!mode.inContract || inLoop(node))
        accesses.push({ root: type && path, key, kind, array: { field: object.object?.field } });
      return { object, key, declared };
    }

    /** The map that an expression reads, and the mode of the read. */
    function mapOf(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      if (ts.isNonNullExpression(node)) return mapOf(lowering, node.expression, scope, mode);
      if (node.kind === ts.SyntaxKind.SuperKeyword || hasMethodCall(node) || !refers(lowering, node, scope, mode))
        return;
      const value = lowering.expression(node, scope, mode);
      if (value.object?.map) return value;
    }

    const mapUse = (lowering: Lowering, scope: Scope, node: ts.Node): MapUse => ({
      lowering,
      scope,
      slot: slot(node),
      assigned,
    });

    function firstKeyReceiver(node: ts.PropertyAccessExpression) {
      if (node.name.text !== 'value' || ts.isOptionalChain(node)) return;
      const receiver = (value: ts.Expression, name: string) =>
        ts.isCallExpression(value) &&
        !value.arguments.length &&
        ts.isPropertyAccessExpression(value.expression) &&
        value.expression.name.text === name
          ? value.expression.expression
          : undefined;
      const iterator = receiver(node.expression, 'next');
      return iterator && receiver(iterator, 'keys');
    }

    /** `m.size`, `m.has(k)` or a comparison with `m.get(k)`. */
    function mapValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      // The literal null here is a scalar fallback, even though the receiver is a heap object.
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        node.right.kind === ts.SyntaxKind.NullKeyword
      ) {
        const call = node.left;
        if (
          ts.isCallExpression(call) &&
          ts.isPropertyAccessExpression(call.expression) &&
          call.expression.name.text === 'get' &&
          !call.questionDotToken &&
          !lowering.skips(call.expression)
        ) {
          const map = mapOf(lowering, call.expression.expression, scope, mode);
          if (map) return mapGet(mapEntry(mapUse(lowering, scope, call), call, map, mode), null);
        }
      }
      const compared = compareEntry(lowering, node, scope, mode);
      if (compared) return compared;
      const access = ts.isCallExpression(node) ? node.expression : node;
      if (!ts.isPropertyAccessExpression(access)) return;
      const map = mapOf(lowering, access.expression, scope, mode);
      if (!map) return;
      if (lowering.skips(access) || (ts.isCallExpression(node) && node.questionDotToken))
        fail(node, 'Optional access is unsupported here');
      if (access === node) found.numeric = true;
      return mapRead(mapUse(lowering, scope, node), node as ts.CallExpression | ts.PropertyAccessExpression, map, mode);
    }

    /** `m.get(k) === v` or `m.get(k) !== v`, also in `old(...)`. */
    function compareEntry(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      if (!ts.isBinaryExpression(node) || !/^[!=]==$/.test(node.operatorToken.getText())) return;
      const entryOf = (side: ts.Expression, at: Mode): ReturnType<typeof mapEntry> | undefined => {
        if (ts.isParenthesizedExpression(side)) return entryOf(side.expression, at);
        if (!ts.isCallExpression(side)) return;
        const inner = entryValue(side, at);
        if (inner) return entryOf(inner, entryMode(at));
        const { expression: callee } = side;
        if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'get') return;
        const map = mapOf(lowering, callee.expression, scope, at);
        if (!map) return;
        if (!lowering.proofContext(at)) mapRead(mapUse(lowering, scope, side), side, map, at);
        if (callee.questionDotToken || side.questionDotToken) fail(side, 'Optional access is unsupported here');
        return mapEntry(mapUse(lowering, scope, side), side, map, at);
      };
      const { left, right } = node;
      const [a, b] = [left, right].map((side) => entryOf(side, mode));
      if (!a && !b) return;
      const loc = location(node);
      const operator = node.operatorToken.getText();
      const compare = (op: string, x: Typed, y: Typed) =>
        binary(node, loc, op, left, x, right, y, !integers, policy.mixed, fail);
      if (a && b) {
        const [x, y] = [mapGet(a), mapGet(b)];
        return x && y ? compare(operator, x, y) : fail(node, 'Compare each result of get with a value');
      }
      const got = mapGet((a ?? b)!);
      const [x, y] = [left, right].map((side, i) => {
        const entry = i ? b : a;
        if (entry) return entry.value;
        const value = isUndefined(side) ? nothing(undefined, loc) : lowering.expression(side, scope, mode);
        // A missing key is equal to undefined.
        if (isNullable(value.sort) && !got)
          return fail(side, 'Expected a value that cannot be undefined. Use has to say whether the key is there');
        return value;
      }) as [Typed, Typed];
      if (got && isNullable((a ? y : x).sort)) return compare(operator, a ? got : x, a ? y : got);
      const equal = compare('===', x, y).expr;
      const expr: Expr = { kind: 'binary', op: '&&', left: (a ?? b)!.present, right: equal, loc };
      const differs = node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      return { sort: 'boolean', expr: differs ? { kind: 'unary', op: '!', operand: expr, loc } : expr };
    }

    /** Whether a map stays where it is: a method of it is called, or it is compared. */
    function keepsMap(node: ts.Expression): boolean {
      const { parent } = node;
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return keepsMap(parent);
      if (ts.isCallExpression(parent))
        return parent.arguments[0] === node && !!entryValue(parent, postcondition) && keepsMap(parent);
      return (
        ts.isPropertyAccessExpression(parent) ||
        (ts.isBinaryExpression(parent) && /^[!=]==$/.test(parent.operatorToken.getText()))
      );
    }

    /** The hidden fields of a sequence or a map. */
    const slot = (node: ts.Node) => (key: string, declared: Omit<HeapField, 'name'>) => field(key, declared, node);

    /** A push, a shift or an assignment to the length of a sequence, or undefined if the target is something else. */
    function resize(
      lowering: Lowering,
      { expression: array, name: { text: name } }: ts.PropertyAccessExpression,
      args: readonly ts.Expression[],
      scope: Scope,
    ): Stmt[] | undefined {
      const target = lowering.expression(array, scope, {});
      const { object } = target;
      const known = (name === 'push' && !args.some(ts.isSpreadElement)) || (name === 'pop' && !args.length);
      if (!object?.sequence && !(known && inField(target))) return;
      if (name !== 'length' && moduleWrites(file).properties.has(name))
        fail(array, 'The array method ' + name + ' may be replaced in this file');
      context.resizes = array;
      accesses.push({ root: object!.path, key: 'length', kind: 'write', array: { field: object!.field } });
      if (!object!.sequence) return name === 'pop' ? pop(array, target) : push(lowering, array, target, args, scope);
      context.unknownCells = 'changes an array of records. Its elements are unknown';
      return sequenceEffect(lowering, array.parent as ts.Expression, target, name, args, scope, slot(array));
    }

    /** Whether a value is the array of a field, by the declaration of the field or by what the class stores in it. */
    const inField = ({ object }: Typed) =>
      !!object?.field?.owner && !object.view && !object.map && methods.arrayField(object.field.owner, object.field.key);

    /** Remove the last element of an array in a field, if there is one. */
    function pop(node: ts.Expression, target: Typed, result?: { name: string; sort: Sort; element: Sort }): Stmt[] {
      const loc = location(node);
      const { owner, key } = target.object!.field!;
      methods.checkContainer(owner, key!, 'Array');
      const name = '#array' + temporaries++;
      const array: Expr = { kind: 'var', name, loc };
      const size: Expr = { kind: 'field', object: array, field: field('length', lengthField, node), loc };
      const number = (value: number): Expr => ({ kind: 'literal', value, loc });
      const value: Expr = {
        kind: 'conditional',
        test: { kind: 'binary', op: '>', left: size, right: number(0), loc },
        yes: { kind: 'binary', op: '-', left: size, right: number(1), loc },
        else: number(0),
        loc,
      };
      const statements: Stmt[] = [{ kind: 'const', name, expr: target.expr, loc }];
      if (result) {
        context.readsCell = context.indexedCell = node;
        const key = field(cellsOf(result.element), { sort: result.element }, node);
        onPage(target, key, node);
        accesses.push({ root: target.object!.path, key, kind: 'read', array: { field: target.object!.field } });
        const last: Typed = {
          sort: result.element,
          expr: { kind: 'field', object: array, field: key, index: value.yes, loc },
        };
        const expr: Expr = {
          kind: 'conditional',
          test: value.test,
          loc,
          yes: narrowTo(last, result.sort).expr,
          else: narrowTo(nothing(undefined, loc), result.sort).expr,
        };
        statements.push({ kind: 'const', name: result.name, expr, loc });
      }
      statements.push({ kind: 'write', object: array, field: 'length', value, loc });
      return statements;
    }

    /** Add elements to an array in a field. The model has the new length, and the new elements if they are scalars. */
    function push(
      lowering: Lowering,
      node: ts.Expression,
      target: Typed,
      args: readonly ts.Expression[],
      scope: Scope,
    ): Stmt[] {
      const loc = location(node);
      const { owner, key } = target.object!.field!;
      const { elements } = target.object!;
      methods.checkContainer(owner, key!, 'Array');
      const annotation = methods.fieldTypeNode(owner!, key!);
      const scalar = annotation && storedScalars(annotation, plainSort);
      const cls = elements && realClass(elements, file) ? elements : undefined;
      if (!scalar && args.length)
        context.unknownCells =
          'adds elements to an array that are no plain numbers, strings, booleans or bigints. The new elements are unknown';
      const keep = (expr: Expr, at: ts.Node) => ({
        kind: 'const' as const,
        name: '#pushed' + temporaries++,
        expr,
        loc: location(at),
      });
      // TypeScript has checked the type of the element, but not the range of a number. A literal is no object that the
      // method can read later.
      const evaluated = (arg: ts.Expression, range?: string): Stmt[] => {
        if (scalar) return [keep(lowering.expected(arg, scope, {}, elementSort(scalar)), arg)];
        if (cls) return [keep(assigned(lowering.expression(arg, scope, {}), { sort: 'object', type: cls }, arg), arg)];
        if (arg.kind === ts.SyntaxKind.NullKeyword || isUndefined(arg)) return [];
        if (range) {
          const sort = numericSort(range)!;
          const stored = keep(assigned(lowering.expression(arg, scope, {}), { sort }, arg), arg);
          const domain = numericRefinement(range, stored.name, stored.loc, false, sort);
          return domain ? [stored, { kind: 'assert', expr: domain, refinement: range, loc: stored.loc }] : [stored];
        }
        const type = checker.getContextualType(arg);
        if (!ts.isObjectLiteralExpression(arg)) {
          const field = type && looserField(checker.getTypeAtLocation(arg), type, checker);
          if (field) fail(arg, `Declare ${field.name} as ${field.range} in the type of this object`);
          return [keep(lowering.expression(arg, scope, {}).expr, arg)];
        }
        return arg.properties.flatMap((p) => {
          if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) || ts.isComputedPropertyName(p.name))
            return fail(p, 'Expected a field with a name and a value');
          const declared = type && checker.getPropertyOfType(type, p.name.text);
          return evaluated(ts.isPropertyAssignment(p) ? p.initializer : p.name, rangeOf(declared, checker));
        });
      };
      // JavaScript reads the field first, and the length after the arguments.
      const name = '#array' + temporaries++;
      const array: Expr = { kind: 'var', name, loc };
      const read: Expr = { kind: 'field', object: array, field: field('length', lengthField, node), loc };
      const size = '#length' + temporaries++;
      const end: Expr = { kind: 'var', name: size, loc };
      const after = (i: number): Expr => ({
        kind: 'binary',
        op: '+',
        left: end,
        right: { kind: 'literal', value: i, loc },
        loc,
      });
      const longer = after(args.length);
      const tuple = tupleElement(annotation);
      const values = args.map((arg) => {
        if (!tuple || !ts.isArrayLiteralExpression(arg)) return evaluated(arg);
        if (
          arg.elements.length !== tuple.elements.length ||
          arg.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e)) ||
          tuple.elements.some((t) => ts.isRestTypeNode(t) || ts.isOptionalTypeNode(t) || ts.isNamedTupleMember(t))
        )
          fail(arg, 'Expected a dense tuple of the declared length');
        // Evaluate each argument in order, but grow the array by only one per tuple.
        return arg.elements.flatMap((element, i) => evaluated(element, jsdocNumericName(tuple.elements[i])));
      });
      const limit: Expr = { kind: 'literal', value: 0xffffffff, loc };
      return [
        { kind: 'const', name, expr: target.expr, loc },
        ...values.flat(),
        { kind: 'const', name: size, expr: read, loc },
        {
          kind: 'assert',
          expr: { kind: 'binary', op: '<=', left: longer, right: limit, loc },
          refinement: 'uint32',
          loc,
        },
        { kind: 'write', object: array, field: 'length', value: longer, loc },
        // The engine leaves these out if nothing reads an element.
        ...values.flatMap(([value], i): Stmt[] =>
          scalar && value?.kind === 'const'
            ? [
                {
                  kind: 'write',
                  object: array,
                  field: cellsOf(elementSort(scalar)),
                  index: after(i),
                  value: { kind: 'var', name: value.name, loc },
                  loc,
                },
              ]
            : [],
        ),
      ];
    }

    /**
     * The value of `2`, or of `offset` or `offset + 2` where a precondition states the value of the parameter. With
     * `entry`, also the value that a precondition states of a field, which can be another one by now.
     */
    function fixed(node: ts.Expression, entry = false): number | undefined {
      if (ts.isNumericLiteral(node)) return Number(node.text);
      if (ts.isBinaryExpression(node)) {
        const [a, b] = [fixed(node.left, entry), fixed(node.right, entry)];
        if (a === undefined || b === undefined) return;
        const op = node.operatorToken.kind;
        if (op === ts.SyntaxKind.AsteriskToken) return a * b;
        return op === ts.SyntaxKind.PlusToken ? a + b : op === ts.SyntaxKind.MinusToken ? a - b : undefined;
      }
      const count = counterValue(node);
      if (count !== undefined) return count;
      const stated = entry ? views.integers.get(node.getText()) : undefined;
      if (stated !== undefined) return stated;
      const binding = ts.isIdentifier(node) && localDeclaration(node, checker);
      if (binding && ts.isParameter(binding)) return widths.get(node.getText());
      if (entry && binding && ts.isVariableDeclaration(binding) && binding.initializer)
        return fixed(binding.initializer, entry);
    }

    /** Only the lookup starts at the base. The field read still uses the receiver of this method. */
    function superField(node: ts.PropertyAccessExpression) {
      if (getters.size || !ts.isClassDeclaration(method.parent) || !ts.isClassElement(method) || isStaticMember(method))
        return;
      const getter = methods.baseGetter(method.parent, node.name.text);
      if (
        !getter ||
        getter.body?.statements.length !== 1 ||
        ts.getJSDocTags(getter).some((t) => t.tagName.text === 'trusted')
      )
        return;
      const line = getter.body.statements[0]!;
      const value = ts.isReturnStatement(line) && line.expression;
      if (
        value &&
        ts.isPropertyAccessExpression(value) &&
        !value.questionDotToken &&
        value.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(value.name)
      )
        return getter;
    }

    /** The value of a property that has a getter, which is a single return of an expression over fields. */
    function expandGetter<T>(
      lowering: Lowering,
      node: ts.AccessExpression,
      scope: Scope,
      mode: Mode,
      lower: (value: ts.Expression) => T,
      /** What to do with the value if a subclass overrides the getter. */
      any: (value: Typed) => T | undefined,
      above?: ts.GetAccessorDeclaration,
    ): T | undefined {
      if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
      const object = above ? self : lowering.expression(node.expression, scope, mode);
      const type = object.object?.type;
      const getter = type && (above ?? methods.accessor(type, node.name.text, true));
      const domain = type && !getter ? nullableDomain(methods.fieldTypeNode(type, node.name.text)) : undefined;
      if (domain?.numeric || domain?.boolean || domain?.text) {
        const read = nullableField(object, node.name.text, node, mode);
        if (read?.declared) {
          if (node.expression.kind === ts.SyntaxKind.ThisKeyword && node.name.text === requiredKey && read.value)
            return any(read.value);
          const sort = nullableSort(read.declared.sort, read.domain);
          return any({ sort, expr: scalarValue(read, sort) });
        }
      }
      if (!getter) return;
      // Literal returns have no effects or dependencies on mutable state.
      const literal = (member: ts.GetAccessorDeclaration) => {
        const lines = member.body?.statements;
        const line = lines?.length === 1 && lines[0];
        return (
          line &&
          ts.isReturnStatement(line) &&
          line.expression &&
          ts.isStringLiteralLike(line.expression) &&
          !ts.getJSDocTags(member).some((t) => ['requires', 'numeric'].includes(t.tagName.text))
        );
      };
      if (literal(getter)) {
        const others = methods.overriding(methods.resolve(type), getter, true);
        if (others.length && others.every(literal)) {
          for (const candidate of [getter, ...others])
            methods.checkMember(
              candidate.parent as ts.ClassDeclaration,
              candidate,
              candidate.parent as ts.ClassDeclaration,
              true,
            );
          const key = field('#getter.' + node.name.text, { sort: 'string' }, node);
          return any(load(object, key, { sort: 'string' }, location(node), mode.entry));
        }
      }
      const overrides = above ? [] : methods.overriding(methods.resolve(type), getter);
      if (overrides.length) return any(readAny(lowering, node, mode, object, getter, overrides));
      if (!above) methods.checkMember(getter.parent as ts.ClassDeclaration, getter);
      // An empty override list still links the read to the checked body via Fn.relies.
      if (!above && localGetter(getter, type)) return any(readAny(lowering, node, mode, object, getter, overrides));
      // The copy maps the position of a failed check to the source. Its contract comes before the return.
      const line = withContract(sources, getter).declaration.body?.statements.at(-1);
      const single = getter.body?.statements.length === 1;
      const value = single && line && ts.isReturnStatement(line) ? line.expression : undefined;
      // The checker of this file does not know the names of another one.
      const named = (n: ts.Node) =>
        ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n);
      // A read through null throws, so the getter must read a field on every path.
      const certain = object.expr.kind === 'var' && object.expr.name === 'this';
      const reads = (n: ts.Node): boolean =>
        (n.kind === ts.SyntaxKind.ThisKeyword && (certain || isAccess(n.parent))) ||
        (ts.isConditionalExpression(n) ||
        (ts.isBinaryExpression(n) && /^(&&|\|\||\?\?)$/.test(n.operatorToken.getText()))
          ? reads(n.getChildAt(0))
          : !!ts.forEachChild(n, reads));
      const isThis = (n: ts.Node) => n.kind === ts.SyntaxKind.ThisKeyword;
      const required = ts.getJSDocTags(getter).some(({ tagName }) => ['requires', 'numeric'].includes(tagName.text));
      if (
        getters.has(getter) ||
        required ||
        !value ||
        some(value, named) ||
        (!reads(value) && !some(value, isThis)) ||
        hasMethodCall(node.expression)
      )
        fail(
          node,
          `Getter ${object.object!.type!.name}.${node.name.text} is not a single return of an expression over fields, so it cannot be expanded`,
        );
      if (!reads(value))
        fail(
          node,
          `Getter ${object.object!.type!.name}.${node.name.text} does not read a field on every path, so it cannot show that the object is not null. Use a method instead of the getter`,
        );
      // A getter with a contract has a check of its own.
      const claim = hasContractTag(getter) ? undefined : numericClaim(returnType(getter));
      const key =
        ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword
          ? value.name.text
          : undefined;
      if (claim && (!key || jsdocNumericName(methods.fieldTypeNode(object.object!.type!, key)) !== claim))
        fail(
          node,
          `The result type ${claim} of getter ${object.object!.type!.name}.${node.name.text} is not checked, because the getter has no contract. Add one, such as @ensures true, or use number`,
        );
      getters.add(getter);
      expandedGetters.add(getter);
      lowering.hiddenCalls++;
      try {
        return on(object, new Map(), () => lower(value));
      } finally {
        getters.delete(getter);
      }
    }

    /** Call a getter through its checked contract or run its pure body when it has no contract. */
    function readAny(
      lowering: Lowering,
      node: ts.PropertyAccessExpression | ts.PrefixUnaryExpression,
      mode: Mode,
      object: Typed,
      getter: Overridable,
      overrides: Overridable[],
    ): Typed {
      const label = labelOf(getter);
      if (mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback || mode.entry)
        fail(
          node,
          overrides.length
            ? `A subclass overrides ${label}, so only executable code can read it, outside a callback`
            : `Only executable code can read the multi-statement getter ${label}, outside a callback`,
        );
      if (getter === root && !base) fail(node, `Getter ${label} reads itself`);
      const type = object.object!.type!;
      const proof = overrides.length || hasContractTag(getter) ? { overrides } : undefined;
      const before = lowered.find((body) => body.method === getter && same(body.part, proof));
      if (before && !methods.sameType(before.type, type))
        fail(node, `Reads of ${label} on objects of two classes are unsupported`);
      const { fn, result } = lowerCallable(type, getter, true, undefined, undefined, undefined, proof);
      const { path } = object.object!;
      accesses.push(
        ...accessed.get(fn)!.map((access) => {
          const [first, ...rest] = access.root?.split('.') ?? [];
          return { ...access, root: first && path ? [path, ...rest].join('.') : undefined };
        }),
      );
      lowering.hiddenCalls++;
      return {
        sort: fn.sort as Sort,
        expr: { kind: 'call', loc: location(node), name: fn.name, args: [object.expr] },
        ...(fn.sort === 'object' && { object: reference(result!) }),
      };
    }

    /** Lower an expression of another method, in which `this` is the object and `values` are its parameters. */
    function on<T>(object: Typed, values: ReadonlyMap<string, Typed>, lower: () => T): T {
      const outer = [self, given] as const;
      self = object;
      given = values;
      try {
        return lower();
      } finally {
        [self, given] = outer;
      }
    }

    /** The locals that hold a field that a precondition says is null. */
    const nullLocals = new Set<ts.Symbol>();
    const isNullLocal = (node: ts.Node) => ts.isIdentifier(node) && nullLocals.has(checker.getSymbolAtLocation(node)!);
    const isUndefined = (node: ts.Node) =>
      isVoidZero(node) ||
      (ts.isIdentifier(node) && node.text === 'undefined' && !checker.getSymbolAtLocation(node)?.declarations?.length);

    const requiredKey = requiredField();
    if (requiredKey) fn.standaloneEffect = 'requires an initialized field';

    /**
     * Whether `x === undefined` or `x !== undefined` holds. Every argument is there, and every local has a value.
     * A field of a parameter with a union type is required to hold a number.
     */
    function compareUndefined(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): boolean | undefined {
      if (ts.isParenthesizedExpression(node)) return compareUndefined(lowering, node.expression, scope, mode);
      if (!ts.isBinaryExpression(node)) return;
      const { left, operatorToken, right } = node;
      if (!isUndefined(right)) return;
      if (lowering.missing(left)) return;
      if (ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.expression)) {
        if (!objects.get(lowering.irName(left.expression))?.union) return;
        place(lowering, left, scope, mode);
      } else if (!ts.isIdentifier(left) || !scope.has(lowering.irName(left))) return;
      else if (scope.get(lowering.irName(left)) === 'unknown' || isNullable(scope.get(lowering.irName(left)))) return;
      // A type that the class does not know can include undefined.
      const { unsure, missing, nil } = objects.get(lowering.irName(left)) ?? {};
      if (unsure || missing || nil) return;
      if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
      if (operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) return true;
    }

    /** The state of `object.key` if its declaration or a precondition says that it can be null or undefined. */
    function nullableField(object: Typed, key: string, node: ts.Node, mode: Mode, kind: Access['kind'] = 'read') {
      const { type, path } = object.object ?? {};
      if (!type || type.element) return;
      const annotation = methods.fieldTypeNode(type, key);
      const stated = !annotation && views.nulls.has(path + '.' + key);
      const domain: NullableDomain | undefined =
        path === 'this' && key === requiredKey
          ? { null: false, undefined: true, numeric: 'number' }
          : stated
            ? { null: true, undefined: false }
            : nullableDomain(annotation);
      const whole = !domain?.numeric && !stated ? fieldType(annotation, type, key) : undefined;
      if (!domain || whole) return;
      if (mode.quantified || mode.inCallback) fail(node, 'Fields are unsupported in a quantifier or a callback');
      if (methods.accessor(type, key) || (stated && (methods.stringFields(type)?.has(key) || methods.field(type, key))))
        fail(node, 'Expected an ordinary untyped null field');
      if (kind === 'write' && sizesArray(key, type))
        fail(node, 'The object can be an array, so its length cannot change here. Declare the object as a class');
      if (stated) absent.set(key, node);
      const state: Declared = { sort: 'bigint' };
      field(key + '.kind', state, node);
      const declared: Declared | undefined = domain.boolean ? { sort: 'boolean' } : scalarField(domain, node);
      if (declared) field(key, declared, node);
      access(object, key, kind, node, mode);
      const read = (name: string, as: Declared) => load(object, name, as, location(node), mode.entry);
      return {
        domain,
        declared,
        object: object.expr,
        kind: read(key + '.kind', state).expr,
        value: declared && read(key, declared),
      } satisfies Nullish;
    }

    /** The state of null, undefined or a nullable field, or undefined if the node is something else. */
    function nullish(
      lowering: Lowering,
      node: ts.Expression,
      scope: Scope,
      mode: Mode,
      access?: Access['kind'],
    ): Nullish | undefined {
      if (ts.isParenthesizedExpression(node)) return nullish(lowering, node.expression, scope, mode, access);
      const literal = (value: bigint): Nullish => ({ kind: { kind: 'literal', value, loc: location(node) } });
      if (node.kind === ts.SyntaxKind.NullKeyword || isNullLocal(node)) return literal(0n);
      if (isUndefined(node)) return literal(1n);
      const name = ts.isIdentifier(node) && lowering.irName(node);
      const domain = name && objects.get(name)?.missing;
      if (domain) return { kind: { kind: 'var', name, loc: location(node) }, domain };
      const entry = ts.isCallExpression(node) && entryValue(node, mode);
      if (entry) return nullish(lowering, entry, scope, entryMode(mode));
      if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !refers(lowering, node, scope, mode)) return;
      const object = lowering.expression(node.expression, scope, mode);
      if (!access && object.object?.type && methods.accessor(object.object.type, node.name.text, true))
        return expandGetter(
          lowering,
          node,
          scope,
          mode,
          (value) => nullish(lowering, value, new Map(), mode),
          () => undefined,
        );
      return nullableField(object, node.name.text, node, mode, access);
    }

    /** Combine the heap tag and payload into a nullable scalar. */
    function scalarValue(from: Nullish, sort: Sort): Expr {
      const { kind, value } = from;
      const { loc } = kind;
      if (!value)
        return narrowTo(nothing((kind as { value?: bigint }).value === 0n ? null : undefined, loc), sort).expr;
      let expr = narrowTo(value, sort).expr;
      for (const tag of [0n, 1n]) {
        if (tag === 0n ? !from.domain!.null : !from.domain!.undefined) continue;
        expr = {
          kind: 'conditional',
          test: { kind: 'binary', op: '===', left: kind, right: { kind: 'literal', value: tag, loc }, loc },
          yes: narrowTo(nothing(tag === 0n ? null : undefined, loc), sort).expr,
          else: expr,
          loc,
        };
      }
      return expr;
    }

    /** `===`, `!==` or Object.is with a nullable field. Null and undefined equal only themselves. */
    function compareNullish(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      const same = ts.isCallExpression(node) && node.expression.getText() === 'Object.is' && !scope.has('Object');
      const operator = ts.isBinaryExpression(node) ? node.operatorToken.kind : undefined;
      const differs = operator === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      if (!same && !differs && operator !== ts.SyntaxKind.EqualsEqualsEqualsToken) return;
      const [x, y] = ts.isBinaryExpression(node) ? [node.left, node.right] : (node as ts.CallExpression).arguments;
      if (!x || !y) return;
      const [a, b] = [x, y].map((side) => nullish(lowering, side, scope, mode));
      const loc = location(node);
      const test = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
      const state = a ? !b && a : b;
      const other = a ? y : x;
      if (state && state.value && ts.isIdentifier(other)) {
        const sort = scope.get(lowering.irName(other));
        if (isNullable(sort) && sortParts(sort).base === state.value.sort) {
          if (same && integers && state.value.sort === 'number')
            fail(node, 'Unsupported library method ObjectConstructor.is');
          const value = scalarValue(state, nullableSort(state.value.sort, state.domain!));
          const variable = lowering.expression(other, scope, mode).expr;
          return { sort: 'boolean', expr: test(same ? 'is' : differs ? '!==' : '===', value, variable) };
        }
      }
      const field = a ? !b && y : x;
      if (field && isUndefined(field === x ? y : x) && isAccess(field) && refers(lowering, field, scope, mode)) {
        const { object, expr: value } = lowering.expression(field, scope, mode);
        // The type leaves undefined out. The result does not depend on the value, but the field has to have one.
        const [is, not] = ['===', '!=='].map((op) => test(op, value, { kind: 'null', loc }));
        if (object?.known) return { sort: 'boolean', expr: test(differs ? '||' : '&&', is!, not!) };
      }
      if (!a?.domain && !b?.domain && !(a && b)) return;
      const is = (side: Nullish, value: bigint) => test('===', side.kind, { kind: 'literal', value, loc });
      const not = (operand: Expr): Expr => ({ kind: 'unary', op: '!', operand, loc });
      // Of null and undefined, the field holds only what its type lists. `scalarValue` relies on that too.
      const holds = ({ domain, ...side }: Nullish) =>
        domain?.null === domain?.undefined
          ? test('&&', not(is(side, 0n)), not(is(side, 1n)))
          : not(is(side, domain!.null ? 0n : 1n));
      const comparedSort =
        a?.domain?.bigint || b?.domain?.bigint
          ? 'bigint'
          : a?.domain?.boolean || b?.domain?.boolean
            ? 'boolean'
            : a?.domain?.text || b?.domain?.text
              ? 'string'
              : plainSort;
      const payload = (value: Typed | undefined, side: ts.Expression) =>
        value
          ? convert(value, comparedSort, side)
          : fail(side, `The verifier only tracks whether ${side.getText()} is null or undefined in ${node.getText()}`);
      const equal = () => {
        // Safe integers have two zeros, and only binary64 comparisons tell them apart.
        if (same && integers && comparedSort !== 'string')
          fail(node, 'Unsupported library method ObjectConstructor.is');
        return test(
          same ? 'is' : '===',
          payload(a ? a.value : lowering.expression(x, scope, mode), x),
          payload(b ? b.value : lowering.expression(y, scope, mode), y),
        );
      };
      let expr: Expr;
      if (!a || !b) expr = test('&&', holds((a ?? b)!), equal());
      else if (!a.domain || !b.domain) expr = test('===', a.kind, b.kind);
      else {
        const both = (value: bigint) => test('&&', is(a, value), is(b, value));
        expr = test('||', test('||', both(0n), both(1n)), test('&&', test('&&', holds(a), holds(b)), equal()));
      }
      return { sort: 'boolean', expr: differs ? not(expr) : expr };
    }

    /** The kind of a value, which has to be one that the domain of the field or the result has. */
    function held({ kind, domain }: Nullish, to: NullableDomain, name: string, node: ts.Node): Expr {
      const { value } = kind as { value?: unknown };
      const none = domain ? domain.null : value === 0n;
      const unset = domain ? domain.undefined : value === 1n;
      if ((none && !to.null) || (unset && !to.undefined))
        fail(
          node,
          domain ? notNumber : `${name} is not declared to hold ${none ? 'null' : 'undefined'}: add it to the type`,
        );
      return kind;
    }

    /** Store null, undefined or a number in a nullable field. */
    function storeNullish(lowering: Lowering, to: Nullish, name: string, right: ts.Expression, scope: Scope): Stmt[] {
      const loc = location(right);
      const { domain, declared, object, kind } = to as Required<Nullish>;
      const field = (kind as Extract<Expr, { kind: 'field' }>).field;
      const mark = (at: Expr, value: Expr): Stmt => ({ kind: 'write', object: at, field, value, loc });
      const from = nullish(lowering, right, scope, {});
      if (from?.domain && (declared || from.declared)) fail(right, notNumber);
      if (from) return [mark(object, held(from, domain, name, right))];
      const lower = (part: ts.Expression) => lowering.expression(part, scope, {});
      const id = temporaries++;
      const owner: Expr = { kind: 'var', name: '#nullable' + id, loc };
      if (!declared) {
        const value = lowering.expression(right, scope, {});
        if (value.sort !== 'object') fail(right, 'Expected null or an object for the nullable field ' + name);
        // A required object parameter has a non-null heap reference. Unresolved names can include null.
        const input = value.expr.kind === 'var' && value.expr.name;
        const presentInput =
          value.object?.known &&
          !value.object.unsure &&
          input &&
          params.some((p) => p.name === input && p.sort === 'object' && !p.nullable);
        return [
          { kind: 'const', name: owner.name, expr: object, loc },
          { kind: 'const', name: '#given' + id, expr: value.expr, loc },
          presentInput
            ? mark(owner, { kind: 'literal', value: 2n, loc })
            : { kind: 'write', object: owner, field, loc },
        ];
      }
      const place = { object: owner, key: field.replace('.kind', ''), declared, id };
      if (ts.isIdentifier(right) && isNullable(scope.get(lowering.irName(right)))) {
        const value = lowering.expression(right, scope, {});
        const parts = sortParts(value.sort);
        if (parts.base !== declared.sort || (parts.null && !domain.null) || (parts.undefined && !domain.undefined))
          fail(right, 'Expected the declared nullable field type');
        let body: Stmt[] = [
          ...assign([place], () => narrowTo(value, declared.sort), right, lower),
          mark(owner, { kind: 'literal', value: 2n, loc }),
        ];
        for (const tag of [0n, 1n]) {
          if (tag === 0n ? !parts.null : !parts.undefined) continue;
          const test: Expr = {
            kind: 'binary',
            op: '===',
            left: value.expr,
            right: nothing(tag === 0n ? null : undefined, loc).expr,
            loc,
          };
          body = [{ kind: 'if', test, yes: [mark(owner, { kind: 'literal', value: tag, loc })], else: body, loc }];
        }
        return [{ kind: 'const', name: owner.name, expr: object, loc }, ...body];
      }
      return [
        { kind: 'const', name: owner.name, expr: object, loc },
        ...assign([place], () => lower(right), right, lower),
        mark(owner, { kind: 'literal', value: 2n, loc }),
      ];
    }

    /** Whether the test starts with `x !== null` for a field that a precondition says is null. */
    function absentGuard(test: ts.Expression): ts.Expression | undefined {
      if (ts.isParenthesizedExpression(test)) return absentGuard(test.expression);
      if (!ts.isBinaryExpression(test)) return;
      const { left, operatorToken, right } = test;
      if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return absentGuard(left);
      const differs = operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      const known = views.nulls.has(left.getText()) || isNullLocal(left);
      if (differs && right.kind === ts.SyntaxKind.NullKeyword && known) return test;
    }

    /** Whether the callee is a function of the file or of a module that it imports. */
    function isHelper({ expression: callee }: ts.CallExpression): boolean {
      const binding = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.declarations?.[0];
      return !!binding && !builtIn(binding) && (ts.isFunctionDeclaration(binding) || importsOne(binding));
    }

    /** Whether the callee is a name that the JavaScript form of a TypeScript file leaves unresolved. */
    function isLinked(node: ts.Node): node is ts.CallExpression & { expression: ts.Identifier } {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false;
      const [binding] = checker.getSymbolAtLocation(node.expression)?.declarations ?? [];
      const from = binding && ts.isImportSpecifier(binding) && binding.parent.parent.parent.moduleSpecifier;
      return !!from && ts.isStringLiteral(from) && from.text === 'unresolved';
    }

    /** The object of a module constant with `@scratch` or `@fixed`. */
    function global(node: ts.Identifier, mode: Mode): Typed | undefined {
      const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (
        !binding ||
        !ts.isVariableDeclaration(binding) ||
        binding.parent.parent.parent !== declaration.getSourceFile()
      )
        return;
      const found = scratch.declared(file, node.text, methods);
      if (!found) return;
      if (mode.inContract && !inLoop(node)) fail(node, 'A scratch object is unsupported in a contract');
      const loc = location(node);
      const name = '#' + found.root;
      const value: Typed = { sort: 'object', expr: { kind: 'var', name, loc }, object: { type: found.type } };
      if (!scratch.fixedFields(found.root).size) scratchFields.set(value.expr, undefined);
      if (globals.some((other) => other.name === name)) return value;
      const fields = [...scratch.fixedFields(found.root)].map(([key, text]): [string, Expr] => {
        const declared = use(value, key, node);
        if (declared.sort !== plainSort || declared.refinement) fail(node, 'Expected numbers in a @fixed object');
        return [key, { kind: 'literal', value: Number(text), floating: !integers, loc }];
      });
      globals.push({ name, fields });
      return value;
    }

    /**
     * What a call says of the lengths of arrays and of the values of parameters that an index can use, beyond what the
     * contract of the callee states. `argument` is the path or the constant value of an argument.
     */
    function passedSizes(
      target: Callable,
      receiver: string | undefined,
      argument: (index: number) => string | number | undefined,
    ) {
      const sizes = new Map<string, number>();
      if (!widths.size) return sizes;
      const uses = (name?: string) => (n: ts.Node) =>
        (ts.isElementAccessExpression(n) || ts.isCallExpression(n)) &&
        (!name || some(n, (x) => ts.isIdentifier(x) && x.text === name));
      if (!some(target.body!, uses())) return sizes;
      const inherit = (name: string, path?: string) => {
        for (const [known, size] of widths)
          if (path && (known === path || known.startsWith(path + '.')))
            sizes.set(name + known.slice(path.length), size);
      };
      inherit('this', receiver);
      for (const [i, { name }] of target.parameters.entries()) {
        const value = argument(i);
        if (typeof value === 'string') inherit(name.getText(), value);
        else if (
          value !== undefined &&
          some(target.body!, uses(name.getText())) &&
          !assigns(target.body!, name.getText())
        )
          sizes.set(name.getText(), value);
      }
      const { declaration: copy, checker: types } = withContract(sources, target);
      for (const [path, size] of statedSizes(copy, types).widths) if (sizes.get(path) === size) sizes.delete(path);
      return sizes;
    }

    /** The class of `new C(...)` or `new this.constructor(...)`. */
    function made(node: ts.NewExpression): ClassRef | undefined {
      const { expression: callee, parent } = node;
      // The checker of this file does not know the names in a default of another one.
      const given = (ts.isParameter(parent) && parent.initializer === node) || isObjectDefault(parent);
      if (given) return methods.freshDefault(node, ts.findAncestor(node, ts.isFunctionLike)!);
      // Both dynamic forms go through creator's subclass check.
      if (callee.kind === ts.SyntaxKind.ThisKeyword && ts.isMethodDeclaration(method) && isStaticMember(method))
        return type;
      if (callee.getText() === 'this.constructor') return self.object!.type;
      const binding = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.declarations?.[0];
      if (binding && (importsOne(binding) || (ts.isClassDeclaration(binding) && ts.isSourceFile(binding.parent))))
        return { file, name: callee.getText() };
    }

    /** The base class of the class with this code. */
    function baseClass(node: ts.Node): ClassRef {
      const cls = ts.isClassDeclaration(method.parent) && methods.above(method.parent);
      return cls || fail(node, 'Cannot resolve the base class of ' + type.name);
    }

    // A typed array passed by a method has the length of the view on the heap.
    // Its cells are arbitrary values of its kind, independent of other reads.
    const viewInputs = new Set<string>();
    /**
     * A call of a function that the ordinary pass has verified. The JavaScript form of a TypeScript file does not lead to
     * it. Only scalars, arrays of scalars that it reads and the values that an object has now go to the function, and only
     * a scalar comes back, so it cannot change an object of the method.
     */
    function linkedCall(
      lowering: Lowering,
      node: ts.CallExpression | ts.NewExpression | ts.BinaryExpression,
      scope: Scope,
      mode: Mode,
      isStatement: boolean,
      bind?: string,
    ): Typed | undefined {
      if (!isLinked(node)) return;
      const { expression: callee, arguments: given } = node;
      const found = sources.linked?.(file.fileName, callee.text);
      if (!found) return;
      if (typeof found === 'string') return fail(node, found);
      const { fn, returnsVoid } = found.target;
      if (fn.recordResult && !bind) fail(node, 'Bind a record list result directly to a const');
      if (returnsVoid && !isStatement) fail(node, 'Void functions cannot be used as values');
      const inputs = found.parameters.map((param) => param.name.getText());
      if (given.length > inputs.length || given.some(ts.isSpreadElement)) fail(node, 'Wrong argument count');
      const loc = location(node);
      // Elsewhere in a method, null stands for an object.
      for (const arg of given) {
        const isNull = arg.kind === ts.SyntaxKind.NullKeyword;
        if (isNull || isUndefined(arg)) lowering.updates.set(arg, nothing(isNull ? null : undefined, location(arg)));
      }
      const { types, lowered: known, sortOf } = instantiation(lowering, node, fn, inputs, -1, 0, scope, mode);
      if (Object.values(types ?? {}).some((sort) => recordFields(sort)))
        fail(node, 'An object cannot be an argument of ' + callee.text + ' here');
      const args = fn.params.map((param): Expr => {
        const sort = sortOf(param.sort) as Sort | ArraySort;
        const record = fn.records?.find(({ name }) => param.name.startsWith(name + '.'));
        const i = inputs.indexOf(record?.name ?? param.name);
        const arg = given[i];
        if (record) {
          if (!arg) return fail(node, 'Wrong argument count');
          // The function reads the fields after the code has the values of all arguments.
          const other = given.find((one) => hasCall(one, checker));
          if (other) fail(other, `Store the result in a const, and pass that to ${callee.text}`);
          const key = param.name.slice(record.name.length + 1);
          if (typeof record.sort !== 'string' && record.sort.some((f) => f.tag)) {
            const symbol = ts.isIdentifier(arg) && checker.getSymbolAtLocation(arg);
            const path = symbol && lowering.recordParams.get(symbol);
            if (
              !path ||
              !symbol.valueDeclaration ||
              !ts.isParameter(symbol.valueDeclaration) ||
              symbol.valueDeclaration.parent !== declaration ||
              path.array ||
              path.index ||
              path.nil ||
              JSON.stringify(path.sort) !== JSON.stringify(record.sort)
            )
              return fail(arg, 'Expected the same tagged object parameter');
            return { kind: 'var', name: path.name + '.' + key, loc };
          }
          const object = lowering.expression(arg, scope, mode);
          if (!object.object) return fail(arg, `Expected an object with the field ${key}`);
          const declared = data(object, key, arg, undefined, views);
          const slot = field(key, declared, arg);
          access(object, key, 'read', arg, mode);
          return convert(load(object, slot, declared, location(arg)), sort as Sort, arg);
        }
        if (isArray(sort)) {
          if (
            !param.typed &&
            !waits &&
            given.length === 1 &&
            arg &&
            ts.isPropertyAccessExpression(arg) &&
            arg.expression.kind === ts.SyntaxKind.ThisKeyword &&
            !arg.questionDotToken
          ) {
            const target = lowering.expression(arg, scope, mode);
            const from = target.object?.field;
            const annotation = from?.owner && methods.fieldTypeNode(from.owner, from.key);
            if (from?.owner && annotation && storedScalars(annotation, plainSort) === sort) {
              methods.checkContainer(from.owner, from.key, 'Array');
              context.readsCell = context.indexedCell = arg;
              const element = elementSort(sort);
              const cells = field(cellsOf(element), { sort: element }, arg);
              field('length', lengthField, arg);
              access(target, 'length', 'read', arg, mode);
              onPage(target, cells, arg);
              accesses.push({ root: target.object?.path, key: cells, kind: 'read', array: { field: from } });
              return { kind: 'heapArray', object: target.expr, cells, sort, loc: location(arg) };
            }
          }
          if (param.typed && arg && ts.isPropertyAccessExpression(arg) && uses.includes(arg) && !waits) {
            const key = arg.name.text;
            const value = lowering.expression(arg, scope, mode);
            const view = value.object?.view;
            if (
              !view ||
              value.object?.nil ||
              methods.fieldTypeNode(type, key)?.getText() !== view ||
              param.refinement !== view + '[]' ||
              value.expr.kind !== 'field' ||
              value.expr.field !== key
            )
              return fail(arg, 'Expected a field holding a ' + param.refinement?.slice(0, -2));
            const name = '#view.' + key;
            if (!viewInputs.has(key)) {
              viewInputs.add(key);
              stableKeys.add(key);
              stableKeys.add('size');
              accesses.push({ root: 'this', key, kind: 'read', element: true });
              lowering.fn.params.push({ name, sort, typed: true, refinement: param.refinement });
              const domain = numericRefinement(view, name, loc, true, elementSort(sort));
              if (domain) lowering.fn.requires.push(domain);
              const length = use(value, 'length', arg);
              lowering.fn.requires.push({
                kind: 'binary',
                op: '===',
                left: load(value, 'length', length, loc).expr,
                right: { kind: 'length', name, loc },
                loc,
              });
            }
            return { kind: 'var', name, loc: location(arg) };
          }
          // An array parameter of the method or a local array. No code here can write to it through a field.
          if (!arg || arrayArgument(lowering, arg, scope) !== sort)
            return fail(
              arg ?? node,
              `Expected the name of a ${sort} array, which is a parameter with a readonly type or a local const`,
            );
          return { kind: 'var', name: lowering.irName(arg), loc: location(arg) };
        }
        const value = arg ? (known.get(arg) ?? lowering.expression(arg, scope, mode)) : nothing(undefined, loc);
        const absent = value.sort === 'unknown' || sortParts(value.sort).undefined;
        if (absent && found.parameters[i]!.initializer)
          fail(arg ?? node, `Pass a value that is not undefined for ${param.name} of ${callee.text}`);
        return convert(value, sort, arg ?? node);
      });
      linkedFunctions.push(...found.needed);
      // The contract of a function with `@trusted` does not say what it reads.
      if (found.needed.some((each) => each.trusted)) accesses.push({ kind: 'read', key: 'any field' });
      own.add(callee);
      return {
        sort: sortOf(fn.sort),
        expr: { kind: 'call', name: fn.name, args, loc, ...(types && { types }), ...(fn.recordResult && { bind }) },
      };
    }

    /** Read an instance of the array's class, checking the same heap cell as a variable index. */
    function instanceCell(node: ts.Node, receiver: Typed, index: Expr): Typed {
      const type = receiver.object!.elements!;
      const loc = location(node);
      found.numeric = true;
      context.readsCell = context.indexedCell = node;
      const invariant = classOf(type, node);
      const declared: Declared = { sort: 'object', type, ...(invariant && { class: invariant }) };
      const key = field(cellsOf('object'), declared, node);
      onPage(receiver, key, node);
      accesses.push({ root: receiver.object!.path, key, kind: 'read', array: { field: receiver.object!.field } });
      return load(receiver, key, declared, loc, false, index);
    }

    /** Search by identity at each heap position. The auxiliary array supplies only indices. */
    function instanceSearch(
      lowering: Lowering,
      node: ts.CallExpression,
      receiver: Typed,
      scope: Scope,
    ): Typed | undefined {
      const callee = node.expression;
      if (
        !ts.isPropertyAccessExpression(callee) ||
        !receiver.object?.elements ||
        !inField(receiver) ||
        receiver.expr.kind !== 'field' ||
        receiver.expr.object.kind !== 'var' ||
        node.arguments.length !== 1
      )
        return;
      const method = callee.name.text;
      if (method !== 'indexOf' && method !== 'some') return;
      let arg = node.arguments[0]!;
      if (method === 'some') {
        if (!ts.isArrowFunction(arg) || arg.modifiers?.length || arg.parameters.length !== 1) return;
        const param = arg.parameters[0]!;
        const body = arg.body;
        if (
          !ts.isIdentifier(param.name) ||
          param.initializer ||
          param.dotDotDotToken ||
          !ts.isBinaryExpression(body) ||
          body.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
          !ts.isIdentifier(body.left) ||
          !ts.isIdentifier(body.right) ||
          checker.getSymbolAtLocation(body.left)?.valueDeclaration !== param ||
          checker.getSymbolAtLocation(body.right)?.valueDeclaration === param
        )
          return;
        arg = body.right;
      }
      if (!ts.isIdentifier(arg)) return;
      if (moduleWrites(file).properties.has(method))
        fail(node, 'The array method ' + method + ' may be replaced in this file');
      const item = lowering.expression(arg, scope, {});
      if (item.sort !== 'object' || item.expr.kind !== 'var') fail(node, 'Expected the name of a class instance');
      const loc = location(node);
      const length = load(receiver, 'length', use(receiver, 'length', node), loc).expr;
      const name = lowering.freshCallbackBinding();
      const element = lowering.freshCallbackBinding();
      const position = lowering.freshCallbackBinding();
      const index: Expr = { kind: 'var', name: position, loc };
      const left = instanceCell(node, receiver, index).expr;
      const body: Expr = { kind: 'binary', op: '===', left, right: item.expr, loc };
      const value: Expr = {
        kind: 'filled',
        length,
        value: { kind: 'literal', value: false, loc },
        sort: 'boolean[]',
        loc,
      };
      return {
        sort: method === 'some' ? 'boolean' : 'number',
        expr: {
          kind: 'binding',
          name,
          value,
          body: {
            kind: 'iterate',
            method: method === 'some' ? 'some' : 'findIndex',
            name,
            element,
            position,
            body,
            loc,
          },
          loc,
        },
      };
    }

    /** The callee is a method of an object, a class, or a top-level function. */
    // A terminal abstract call can change the receiver and return an arbitrary value.
    // Check only contracts guarded by the opposite branch, with a stable scalar test.
    function abstractBranch(node: ts.CallExpression): Typed | undefined {
      const callee = node.expression;
      const choice = node.parent;
      if (
        !ts.isPropertyAccessExpression(callee) ||
        callee.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isConditionalExpression(choice) ||
        choice.whenFalse !== node ||
        !ts.isReturnStatement(choice.parent) ||
        choice.parent.parent !== declaration.body ||
        !ts.isMethodDeclaration(method) ||
        isStaticMember(method) ||
        method.body?.statements.length !== 1 ||
        !declaration.body ||
        !ts.isBlock(declaration.body) ||
        fn.sort !== 'float64' ||
        node.arguments.some((arg) => !ts.isIdentifier(arg)) ||
        !ts.isBinaryExpression(choice.condition) ||
        choice.condition.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isIdentifier(choice.condition.left) ||
        !ts.isStringLiteral(choice.condition.right)
      )
        return;
      const test = choice.condition.left.text;
      if (
        !fn.params.some((p) => p.name === test && p.sort === 'string') ||
        !node.arguments.every((arg) => arg.getText() === test)
      )
        return;
      const cls = methods.statics(type).cls;
      if (
        cls.heritageClauses ||
        classInvariants(cls).length ||
        !cls.members.some(
          (m) =>
            ts.isMethodDeclaration(m) &&
            ts.isIdentifier(m.name) &&
            m.name.text === callee.name.text &&
            !m.body &&
            !isStaticMember(m) &&
            m.type?.kind === ts.SyntaxKind.NumberKeyword &&
            !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Abstract),
        )
      )
        return;
      const guards = declaration.body.statements.slice(0, -1);
      if (!guards.length || guards.length !== fn.ensures.length) return;
      for (const line of guards) {
        if (
          !ts.isExpressionStatement(line) ||
          !ts.isCallExpression(line.expression) ||
          marker(checker, line.expression) !== 'ensures'
        )
          return;
        const arrow = line.expression.arguments[0];
        if (
          !arrow ||
          !ts.isArrowFunction(arrow) ||
          ts.isBlock(arrow.body) ||
          arrow.parameters.some((p) => p.name.getText() === test)
        )
          return;
        const clause = unwrap(arrow.body);
        if (
          !ts.isBinaryExpression(clause) ||
          clause.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
          !ts.isPrefixUnaryExpression(clause.left) ||
          clause.left.operator !== ts.SyntaxKind.ExclamationToken ||
          unwrap(clause.left.operand).getText() !== choice.condition.getText() ||
          some(clause, (n) => n.kind === ts.SyntaxKind.ThisKeyword)
        )
          return;
      }
      fn.standaloneEffect = 'calls an abstract method';
      const name = '#' + callee.getText();
      if (!fn.params.some((p) => p.name === name)) fn.params.push({ name, sort: fn.sort });
      return { sort: fn.sort, expr: { kind: 'var', name, loc: location(node) } };
    }

    function call(
      lowering: Lowering,
      node: ts.CallExpression | ts.NewExpression | ts.BinaryExpression,
      scope: Scope,
      mode: Mode,
      isStatement = false,
      setter?: ts.SetAccessorDeclaration,
      bind?: string,
    ): Typed {
      const callee = (ts.isBinaryExpression(node) ? node.left : node.expression) as
        | ts.PropertyAccessExpression
        | ts.Identifier;
      const supplied = ts.isBinaryExpression(node) ? [node.right] : node.arguments;
      const name = callee.getText();
      if (
        (ts.isPropertyAccessExpression(callee) && lowering.skips(callee)) ||
        (ts.isCallExpression(node) && node.questionDotToken) ||
        (!ts.isBinaryExpression(node) && node.typeArguments)
      )
        fail(node, 'Unsupported call of ' + name);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'getTime' &&
        !callee.questionDotToken &&
        !node.arguments.length &&
        ts.isPropertyAccessExpression(callee.expression) &&
        callee.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        !callee.expression.questionDotToken
      ) {
        const receiver = callee.expression;
        const owner = self.object?.type;
        const annotation = owner && methods.fieldTypeNode(owner, receiver.name.text);
        const declared = namedType(annotation);
        if (owner && declared && globalName(declared) === 'Date') {
          methods.checkBuiltinField(owner, receiver.name.text, 'Date');
          const date = lowering.expression(receiver, scope, mode);
          if (date.sort !== 'object') fail(receiver, 'Expected a Date field');
          // The internal time value may be NaN. Repeated reads use the same heap cell.
          const time = { sort: 'float64' } as const;
          const slot = field('#date.time', time, node);
          return load(date, slot, time, location(node), mode.entry);
        }
      }
      if (mode.loopTest && !mode.quantified)
        fail(
          node,
          `The condition of a loop in a method cannot call ${name}. Store the result in a const at the start of the body, and leave the loop there with if (...) break`,
        );
      if (mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback)
        fail(node, 'Unsupported call of ' + name + ' outside executable code');
      // The engine evaluates the fallback of a Map read in the state of the read.
      for (let at: ts.Node = node; !ts.isStatement(at); at = at.parent)
        if (ts.isBinaryExpression(at.parent) && at.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
          fail(node, 'Method calls in the operand of ?? are unsupported here');
      const linked = linkedCall(lowering, node, scope, mode, isStatement, bind);
      if (linked) return linked;
      const terminal = ts.isCallExpression(node) && abstractBranch(node);
      if (terminal) return terminal;
      const created = ts.isNewExpression(node) ? made(node) : undefined;
      // `super(...)` runs the constructor of the base class on this object. It is lowered as for an object of that class.
      const above =
        !ts.isBinaryExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword
          ? baseClass(node)
          : undefined;
      const owner = !created && ts.isPropertyAccessExpression(callee) && staticOwner(callee);
      const receiver: Typed | undefined = created
        ? { sort: 'object', expr: { kind: 'new', loc: location(node) }, object: { type: created, path: fresh } }
        : above
          ? self
          : owner || ts.isIdentifier(callee)
            ? undefined
            : callee.expression.kind === ts.SyntaxKind.SuperKeyword
              ? getters.size
                ? fail(node, 'A call through super is unsupported in a getter')
                : self
              : lowering.expression(callee.expression, scope, mode);
      if (receiver && ts.isCallExpression(node)) {
        const search = instanceSearch(lowering, node, receiver, scope);
        if (search) return search;
      }
      const direct = above ?? (created && ts.isIdentifier(callee) ? created : undefined);
      const cls = direct
        ? methods.forwardedConstructor(direct)
        : owner || (receiver ? receiver.object?.type : { file, name });
      if (!cls)
        return fail(
          node,
          receiver && inField(receiver)
            ? `Unsupported use of ${name} on an array in a field. A method can use push(...) or pop() as a statement there`
            : 'Expected an object with a known class',
        );
      const target =
        setter ??
        (owner && ts.isPropertyAccessExpression(callee)
          ? (ownStatic(owner, callee) ?? fail(node, 'Expected a static method ' + name))
          : above
            ? methods.creator(cls, false)
            : created
              ? methods.creator(
                  cls,
                  !ts.isIdentifier(callee),
                  callee.getText() === 'this.constructor' && !supplied?.length,
                )
              : ts.isIdentifier(callee)
                ? methods.helper(cls)
                : methods.method(cls, callee.name.text, true, superUser(callee, method)));
      if (ts.isFunctionDeclaration(target) && trustedBody(target)) {
        // A trusted function promises no observable writes. Only immutable scalar arguments and
        // results cross this boundary, so no reference to the method heap can escape through it.
        const loc = location(node);
        const binding = checker.getSymbolAtLocation(callee)?.valueDeclaration;
        if (
          target.getSourceFile() !== source ||
          file !== source ||
          !binding ||
          !ts.isFunctionDeclaration(binding) ||
          !ts.isSourceFile(binding.parent) ||
          binding.name?.text !== name ||
          !ts.isCallExpression(node) ||
          isAsync(target)
        )
          return fail(node, 'A method can call only a synchronous @trusted function declared in its own file');
        const scalar = (type?: ts.TypeNode): Sort => {
          switch (type?.kind) {
            case ts.SyntaxKind.NumberKeyword:
              return plainSort;
            case ts.SyntaxKind.BigIntKeyword:
              return 'bigint';
            case ts.SyntaxKind.StringKeyword:
              return 'string';
            case ts.SyntaxKind.BooleanKeyword:
              return 'boolean';
            default:
              return fail(
                node,
                'A @trusted function called from a method must take and return only numbers, bigints, strings or booleans',
              );
          }
        };
        if (
          target.parameters.length !== node.arguments.length ||
          target.parameters.some(
            (p) => !!p.initializer || !!p.questionToken || !!p.dotDotDotToken || !ts.isIdentifier(p.name),
          )
        )
          fail(
            node,
            'A method must pass every argument of a @trusted function without defaults or optional parameters',
          );
        const params = target.parameters.map((p) => scalar(commentType(p)));
        const sort = scalar(returnType(target));
        const args = node.arguments.map((arg, i) => lowering.expected(arg, scope, mode, params[i]!));
        contractHelpers.push({ name, params, sort, loc });
        // The contract rules out writes but does not describe reads through shared references.
        accesses.push({ kind: 'read', key: 'any field' });
        own.add(callee);
        return { sort, expr: { kind: 'call', name, args, loc } };
      }
      if (target === root && !base) {
        if (
          !measured ||
          mode.inContract ||
          !ts.isPropertyAccessExpression(callee) ||
          callee.expression.kind !== ts.SyntaxKind.ThisKeyword
        )
          fail(node, 'Recursive method call');
        context.selfCall = node;
      }
      if (ts.isFunctionDeclaration(root) && active.has(target)) fail(node, 'Recursive function call');
      if (isAsync(target)) refuseUnawaited(lowering, node as ts.CallExpression);
      // Only its contract says what a method does that an object of a subclass can have another one for.
      const overrides =
        !owner &&
        ts.isMethodDeclaration(target) &&
        !(ts.isPropertyAccessExpression(callee) && superUser(callee, method))
          ? methods.overriding(methods.resolve(cls), target)
          : [];
      if (overrides.length && ts.isFunctionDeclaration(root)) fail(node, 'A subclass overrides ' + name);
      // Like a local getter, an ordinary summary needs a proof of the target even without overrides.
      // Select it before lowering the contract so old(...) refers to this call's entry heap.
      const frameRoot = (expr: ts.Expression) =>
        expr.kind === ts.SyntaxKind.ThisKeyword ||
        (ts.isIdentifier(expr) &&
          declaration.parameters.some((p) => checker.getSymbolAtLocation(expr)?.valueDeclaration === p));
      // Limit nested arguments and receivers to a single ordinary data read, with the
      // evaluated reference passed to the call. A getter could change earlier arguments.
      const frameInput = (expr: ts.Expression) => {
        if (frameRoot(expr)) return true;
        if (
          !ts.isPropertyAccessExpression(expr) ||
          expr.questionDotToken ||
          !ts.isIdentifier(expr.name) ||
          !frameRoot(expr.expression)
        )
          return false;
        const holder = ts.isIdentifier(expr.expression) ? objects.get(lowering.irName(expr.expression)) : self.object;
        return !!holder?.type && methods.dataField(holder.type, expr.name.text);
      };
      const frame =
        sources.frames &&
        !overrides.length &&
        !owner &&
        !base &&
        method === root &&
        ts.isMethodDeclaration(root) &&
        !isAsync(root) &&
        !isStaticMember(root) &&
        ts.isMethodDeclaration(target) &&
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(callee) &&
        frameInput(callee.expression) &&
        ts.isExpressionStatement(node.parent) &&
        node.parent.parent === declaration.body &&
        node.arguments.every((arg) => frameInput(arg) || ts.isLiteralExpression(arg)) &&
        frameLeaf(target, cls);
      const part = frame ? { overrides, frame } : overrides.length ? { overrides } : undefined;
      if (target === root && !base && part) fail(node, 'Recursive method dispatch is unsupported');
      const before = lowered.find((body) => body.method === target && same(body.part, part));
      // Each class can declare the fields of an inherited method in its own way.
      if (before && ts.isMethodDeclaration(target) && !methods.sameType(before.type, cls))
        fail(node, 'Calls of ' + name + ' on objects of two classes are unsupported');
      if (!owner && ts.isMethodDeclaration(target)) {
        notification(target, new Set([method]), receiver!.object!.path ?? '');
        // The application can replace it, and nothing says what the replacement keeps.
        if (!target.body!.statements.length) fail(node, 'A call of the empty method ' + name + ' needs a requirement');
      }
      const rest = target.parameters.findIndex((param) => !!param.dotDotDotToken);
      if (rest >= 0 && (ts.isBinaryExpression(node) || supplied?.slice(0, rest).some(ts.isSpreadElement)))
        fail(node, 'Pass each fixed argument before a method rest parameter separately');
      const args = target.parameters.map((param, i) => {
        if (i === rest) return { omitted: false };
        const { name } = param;
        const arg = supplied?.[i];
        const initializer = defaultOf(target, param);
        const omitted =
          !arg ||
          isVoidZero(arg) ||
          (ts.isIdentifier(arg) && arg.text === 'undefined' && !scope.has(lowering.irName(arg)));
        const nil = !initializer && annotated(target, param)?.declared?.nil;
        // `keptArgument` refuses the omission of a parameter that has to be there.
        const mayKeep = ts.isConstructorDeclaration(target) && !initializer && canBeOmitted(param);
        if (omitted && (optionalScalar(param) || nil === 'undefined' || mayKeep)) return { omitted };
        // The omitted number is undefined. It may only be stored in fields that nothing in this proof reads.
        if (
          !arg &&
          !initializer &&
          ts.isConstructorDeclaration(target) &&
          callee.getText() === 'this.constructor' &&
          !hasBase(target.parent) &&
          !hasContractTag(target) &&
          jsdocNumericName(commentType(param)) === 'float64' &&
          !methods.invariants(cls).length &&
          (!before || omittedNumbers.has(param))
        ) {
          const copy = withContract(sources, target).declaration;
          if (keptIn(copy, copy.parameters[i]!)) {
            omittedNumbers.add(param);
            return { omitted };
          }
        }
        const written =
          omitted && !initializer && ts.isMethodDeclaration(target) && overloadDefault(target, name.getText());
        if (part && omitted)
          fail(node, `A subclass overrides ${labelOf(target)} and can have another default. Write every argument`);
        if (omitted && isNullByDefault(param) && annotated(target, param)?.declared?.nil) return { omitted };
        return {
          arg:
            (omitted ? (initializer ?? written) : arg) || fail(node, 'Expected every argument of ' + callee.getText()),
          omitted,
        };
      });
      const sizes = passedSizes(target, receiver?.object?.path, (i) => {
        const { arg, omitted } = args[i]!;
        if (!arg) return;
        const refer = !omitted && !hasMethodCall(arg) && refers(lowering, arg, scope, mode);
        return refer ? lowering.expression(arg, scope, mode).object?.path : fixed(arg);
      });
      // Each call could pass another constant.
      if (sizes.size && active.has(target)) fail(node, 'Recursive method call');
      const outer = active.has(target);
      active.add(target);
      const prior = receiver && scratchFields.get(receiver.expr);
      const commonField =
        !part &&
        receiver &&
        scratchFields.has(receiver.expr) &&
        ts.isMethodDeclaration(target) &&
        !isAsync(target) &&
        !trustedBody(target) &&
        supplied?.length === 1 &&
        ts.isNumericLiteral(supplied[0]!)
          ? fluentField(target, prior)
          : undefined;
      const entry = lowerCallable(
        cls,
        target,
        true,
        undefined,
        receiver?.object?.path === 'this' && !part ? views : undefined,
        part ? undefined : sizes,
        part,
        commonField === prior ? commonField : undefined,
      );
      if (frame)
        sources.frames.onCheckedFrame?.({
          ...location(node),
          file: source.fileName,
          callee: labelOf(target),
          reads: [...frame.reads],
          writes: [...frame.writes],
          readsSource: permissionOf(target, 'reads') ? 'declared' : 'inferred',
          writesSource: permissionOf(target, 'writes') ? 'declared' : 'inferred',
        });
      if (!outer) active.delete(target);
      const body = entry.fn;
      if (rest < 0 && (supplied?.length ?? 0) > args.length) fail(node, 'Unexpected argument of ' + name);
      if (!isStatement && !created && isVoid(target)) fail(node, 'A void method has no value');
      own.add(callee);
      const formals = body.params.slice(Number(!!receiver));
      const paths = new Map([['this', receiver?.object?.path]]);
      const calls = [callee, ...(supplied ?? [])].some(hasMethodCall);
      const values = new Map<string, Typed>();
      const fixedArgs = rest < 0 ? args : args.slice(0, rest);
      const actuals = fixedArgs.map(({ arg, omitted }, i): Expr => {
        const { name, sort: kind } = formals[i]!;
        const parameter = target.parameters[i]!;
        if (name.startsWith('#arrayLength.')) {
          if (
            !arg ||
            !ts.isArrayLiteralExpression(arg) ||
            !arg.elements.every((element) => {
              if (!ts.isIdentifier(element)) return false;
              const binding = checker.getSymbolAtLocation(element)?.valueDeclaration;
              return binding && ts.isParameter(binding) && declaration.parameters.includes(binding);
            })
          )
            return fail(arg ?? node, 'Pass an array literal of named record parameters');
          return integer(arg.elements.length, location(arg)).expr;
        }
        if (omittedNumbers.has(parameter)) {
          if (arg) fail(node, 'Pass the same number of arguments to this constructor in each call');
          return { kind: 'literal', value: false, loc: location(node) };
        }
        if (entry.kept.has(parameter.name.getText())) return keptArgument(node, arg, parameter);
        if (
          isArray(kind) &&
          ts.isFunctionDeclaration(target) &&
          target.parameters.length === 1 &&
          !target.parameters[0]!.initializer &&
          arg &&
          ts.isIdentifier(arg) &&
          !omitted &&
          /^readonly (?:bigint|boolean|string)\[\]$/.test(commentType(target.parameters[i]!)?.getText() ?? '') &&
          declaration.parameters.some(
            (p) =>
              ts.isIdentifier(p.name) &&
              checker.getSymbolAtLocation(arg)?.valueDeclaration === p &&
              commentType(p)?.getText() === commentType(target.parameters[i]!)?.getText(),
          ) &&
          scope.get(lowering.irName(arg)) === kind
        ) {
          return { kind: 'var' as const, name: lowering.irName(arg), loc: location(arg) };
        }
        const sort = kind as Sort;
        const type = annotated(target, target.parameters[i]!)?.declared;
        const known = type?.nil && arg && optional(lowering, arg, scope);
        // A default can read a field of the receiver and the arguments before it.
        const value: Typed = !arg
          ? type?.nil
            ? { sort, expr: { kind: 'null', loc: location(node) } }
            : { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc: location(node) } }
          : arg.kind === ts.SyntaxKind.NullKeyword && isNullable(sort)
            ? nothing(null, location(arg))
            : known && known.nil === type.nil
              ? known
              : omitted
                ? on(receiver ?? self, values, () => lowering.expression(arg, new Map(), mode))
                : lowering.expression(arg, scope, mode);
        // It is evaluated after the calls in the arguments, and each of them runs once.
        if (arg && omitted && calls && some(arg, (n) => ts.isIdentifier(n)))
          fail(node, 'Unsupported default after another call');
        paths.set(name, value.object?.path);
        const passed = !arg && type?.nil ? value.expr : assigned(value, { ...type, sort }, arg ?? node);
        // Null would be another value there than the one that the parameter can have.
        const whole = arg && type?.nil === 'undefined' && value !== known;
        const expr = whole ? there(lowering, { ...value, expr: passed }, `${arg.getText()} can be null`).expr : passed;
        values.set(name, { sort, expr });
        return expr;
      });
      // Evaluate the tail after the fixed arguments and pass it as one fresh sequence.
      if (rest >= 0) {
        const kind = formals[rest]!.sort;
        if (!isArray(kind) || ts.isBinaryExpression(node)) return fail(node, 'Expected a rest array of scalars');
        const tail = node.arguments?.slice(rest) ?? [];
        if (!ts.isCallExpression(node) && tail.some(ts.isSpreadElement))
          return fail(node, 'Pass constructor rest arguments separately');
        if (ts.isCallExpression(node) && tail.some(ts.isSpreadElement))
          actuals.push(joined(lowering, node, scope, mode, kind, rest).expr);
        else {
          const elements = tail.map((a) => lowering.expected(a, scope, mode, elementSort(kind)));
          actuals.push({ kind: 'elements', values: elements, sort: kind, loc: location(node) });
        }
      }
      // A callee that calls itself has this list, and the engine rejects it.
      const moved = (path?: string) => {
        if (isMade(path)) return path;
        const [param, ...rest] = path?.split('.') ?? [];
        const from = param && paths.get(param);
        return from && [from, ...rest].join('.');
      };
      // A direct call on this has the same field paths as the body we are checking.
      if (body !== fn) accesses.push(...accessed.get(body)!.map((access) => ({ ...access, root: moved(access.root) })));
      // A precondition that a field holds a view is a type, which nothing proves.
      for (const view of entry.views.views) {
        const path = moved(view);
        const declared = !view.includes('.') || !!viewType(methods.fieldTypeNode(cls, view.replace('this.', '')));
        if (entry.views.mixed.has(view)) {
          if (!path || !views.guarded.has(path))
            return fail(node, 'Expected float64View(' + path + ') in the contract of the caller');
          views.mixed.add(path);
        }
        if (!declared && !(path && views.views.has(path)))
          fail(node, 'Expected float64View(' + path + ') in the contract of the caller');
      }
      const result = created ? { type: created } : entry.result;
      if (entry.result?.missing && !isStatement) fail(node, unreadableResult);
      const value: Typed = {
        sort: body.sort,
        expr: {
          kind: 'call',
          loc: location(node),
          name: target === root && !base ? proofKey(root) + ' (body)' : body.name,
          args: [...(receiver ? [receiver.expr] : []), ...actuals],
        },
        ...(body.sort === 'object' && {
          object: { ...reference(result!), ...(created && { path: local + temporaries++ }) },
        }),
      };
      if (commonField && value.object) scratchFields.set(value.expr, commonField);
      return value;
    }

    let packageRead = false;
    function expression(
      lowering: Lowering,
      node: ts.Expression,
      scope: Scope,
      mode: Mode,
      use: Use,
    ): Typed | undefined {
      if (guarded) {
        const at = location(node);
        const matches = (target?: ts.Expression, key?: ts.Expression) =>
          !!target &&
          ts.isPropertyAccessExpression(target) &&
          target.name.text === guarded &&
          target.expression.kind === ts.SyntaxKind.ThisKeyword &&
          !!key &&
          ts.isIdentifier(key) &&
          checker.getSymbolAtLocation(key)?.valueDeclaration === declaration.parameters[0];
        const own: Expr = { kind: 'var', name: '#own', loc: at };
        if (
          ts.isCallExpression(node) &&
          !ts.isOptionalChain(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'hasOwn' &&
          platformGlobal(node.expression.expression, checker) &&
          node.expression.expression.text === 'Object' &&
          node.arguments.length === 2 &&
          matches(...node.arguments)
        ) {
          access(self, guarded, 'read', node, mode);
          return { sort: 'boolean', expr: own };
        }
        if (ts.isElementAccessExpression(node) && matches(node.expression, node.argumentExpression)) {
          access(self, guarded, 'read', node, mode);
          return {
            sort: plainSort,
            expr: withCheck(
              '#ownRead' + temporaries++,
              { kind: 'var', name: '#ownValue', loc: at },
              own,
              'Check Object.hasOwn before reading a numeric entry',
              at,
            ),
          };
        }
      }
      const { condition = false } = use;
      const loc = location(node);
      if (
        ts.isElementAccessExpression(node) &&
        !node.questionDotToken &&
        ts.isPropertyAccessExpression(node.expression) &&
        !node.expression.questionDotToken &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        self.object?.type &&
        ts.isNumericLiteral(node.argumentExpression)
      ) {
        const key = node.expression.name.text;
        const declared = methods.fieldTypeNode(self.object.type, key);
        const tuple = declared && canBeUndefined(declared) && present(declared);
        if (tuple && ts.isTupleTypeNode(tuple) && tuple.elements.every((t) => t.kind === ts.SyntaxKind.NumberKeyword)) {
          const index = Number(node.argumentExpression.text);
          if (!Number.isInteger(index) || index >= tuple.elements.length) fail(node, 'Expected a valid tuple index');
          const state = nullableField(self, key, node.expression, mode);
          if (state?.domain?.undefined && !state.domain.null) {
            context.optionalTuple = node;
            const name = field('#tuple.' + key + '.' + index, number, node);
            const value = load(self, name, number, loc, mode.entry);
            const test: Expr = {
              kind: 'binary',
              op: '!==',
              left: state.kind,
              right: { kind: 'literal', value: 1n, loc },
              loc,
            };
            return {
              ...value,
              expr: withCheck(lowering.freshCallbackBinding(), value.expr, test, key + ' can be undefined', loc),
            };
          }
        }
      }
      // Unknown package code can change any reachable state, including
      // the owner. Only the returned number can be observed here.
      if (
        isMethod &&
        !receiverClass &&
        !expanded &&
        !part &&
        !trusted &&
        !integers &&
        !isAsync(method) &&
        ts.isMethodDeclaration(method) &&
        !method.parameters.length &&
        method.body?.statements.length === 1 &&
        ts.isReturnStatement(node.parent) &&
        !mode.inContract &&
        result?.sort === 'float64'
      ) {
        const call = ts.isCallExpression(node);
        const member = call ? node.expression : node;
        if (
          ts.isPropertyAccessExpression(member) &&
          ts.isPropertyAccessExpression(member.expression) &&
          member.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
          ts.isPrivateIdentifier(member.expression.name) &&
          !ts.isOptionalChain(node) &&
          (!call || (!node.arguments.length && !node.typeArguments))
        ) {
          const key = member.expression.name.text;
          const form = sources.generated?.get(resolve(file.fileName));
          const spec = form?.packageField(type.name, key, member.name.text, call);
          if (spec) {
            needsValue(type, key, node);
            packageRead = true;
            fn.standaloneEffect = 'reads a package member through a field';
            return {
              sort: 'float64',
              expr: {
                kind: 'external',
                receiver: '',
                spec: {
                  name: spec.name,
                  declaration: {
                    ...location(spec.declaration),
                    package: spec.package,
                    name: spec.name,
                    declaration: spec.declaration.getText(),
                  },
                  throws: true,
                  params: [],
                  fields: new Set(),
                  float64: true,
                  sort: 'float64',
                  requires: [],
                  ensures: [],
                },
                args: [],
                loc,
              },
            };
          }
        }
      }
      // A membership query does not need a layout for the dictionary's values.
      if (
        ts.isCallExpression(node) &&
        !ts.isOptionalChain(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'hasOwn' &&
        platformGlobal(node.expression.expression, checker) &&
        node.expression.expression.text === 'Object' &&
        node.arguments.length === 2 &&
        !lowering.proofContext(mode) &&
        !mode.loopTest &&
        !mode.inCallback
      ) {
        const [target, key] = node.arguments;
        if (
          target &&
          ts.isPropertyAccessExpression(target) &&
          target.expression.kind === ts.SyntaxKind.ThisKeyword &&
          key &&
          ts.isIdentifier(key) &&
          ts.isClassLike(method.parent)
        ) {
          const field = method.parent.members.find(
            (m) => m.name && ts.isIdentifier(m.name) && m.name.text === target.name.text,
          );
          if (
            field &&
            ts.isPropertyDeclaration(field) &&
            field.initializer &&
            ts.isObjectLiteralExpression(field.initializer)
          ) {
            const arg = lowering.expected(key, scope, mode, 'string');
            return {
              sort: 'boolean',
              expr: {
                kind: 'external',
                receiver: '',
                spec: {
                  name: 'Object.hasOwn',
                  declaration: {
                    ...loc,
                    name: 'Object.hasOwn',
                    declaration:
                      'An own-property query on an ordinary dictionary returns a boolean without changing it.',
                  },
                  throws: true,
                  params: [{ name: 'key', sort: 'string' }],
                  fields: new Set(),
                  float64: true,
                  sort: 'boolean',
                  requires: [],
                  ensures: [],
                },
                args: [arg],
                loc,
              },
            };
          }
        }
      }
      if (
        lookup &&
        ts.isElementAccessExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        node.expression.name.text === lookup.key &&
        ts.isIdentifier(node.argumentExpression) &&
        checker.getSymbolAtLocation(node.argumentExpression)?.valueDeclaration === declaration.parameters[0]
      ) {
        access(self, lookup.key, 'read', node, mode);
        return { sort: 'unknown', expr: { kind: 'var', name: '#entry', loc } };
      }
      if (
        callbackRecords.size &&
        ts.isCallExpression(node) &&
        !ts.isOptionalChain(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.arguments.length === 1 &&
        !mode.inContract &&
        !mode.inCallback
      ) {
        const binding = checker.getSymbolAtLocation(node.expression.expression)?.valueDeclaration;
        const name = node.expression.name.text;
        if (binding && callbackRecords.get(binding)?.has(name)) {
          const arg = lowering.expected(node.arguments[0]!, scope, mode, 'string');
          fn.standaloneEffect = 'calls a predicate held in a field';
          return {
            sort: 'boolean',
            expr: {
              kind: 'external',
              receiver: '',
              spec: {
                name,
                declaration: {
                  ...loc,
                  name,
                  declaration: 'A predicate supplied to the constructor may throw or return either boolean.',
                },
                throws: true,
                params: [{ name: 'input', sort: 'string' }],
                fields: new Set(),
                float64: true,
                sort: 'boolean',
                requires: [],
                ensures: [],
              },
              args: [arg],
              loc,
            },
          };
        }
      }
      if (
        ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.PlusToken &&
        (node.operand.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(node.operand)) &&
        refers(lowering, node.operand, scope, mode)
      ) {
        const object = lowering.expression(node.operand, scope, mode);
        const owner = object.object?.type;
        if (owner && methods.classDeclaration(owner)) {
          const target = methods.numericConversion(owner);
          const line = target.body?.statements.length === 1 && target.body.statements[0];
          if (
            target.parameters.length ||
            isAsync(target) ||
            !hasContractTag(target) ||
            !line ||
            !ts.isReturnStatement(line) ||
            !line.expression ||
            !ts.isPropertyAccessExpression(line.expression) ||
            line.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
            methods.accessor(owner, line.expression.name.text)
          )
            return fail(node, 'Expected a checked valueOf returning a numeric field');
          const result = readAny(lowering, node, mode, object, target, []);
          if (result.sort !== 'float64' && result.sort !== 'number') return fail(node, 'Expected numeric valueOf');
          return result;
        }
      }
      const argument = given && ts.isIdentifier(node) && given.get(node.text);
      if (argument) return argument;
      // A present dictionary is truthy. Read only its existing absence tag.
      if (
        condition &&
        !getters.size &&
        ts.isPropertyAccessExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ThisKeyword &&
        self.object?.type &&
        !node.questionDotToken
      ) {
        const annotation = methods.fieldTypeNode(self.object.type, node.name.text);
        const domain = nullableDomain(annotation);
        const dictionary = annotation && domain?.undefined && !domain.null && present(annotation);
        const ref = dictionary && namedType(dictionary);
        if (
          ref &&
          globalName(ref) === 'Record' &&
          dictionary &&
          ts.isTypeReferenceNode(dictionary) &&
          dictionary.typeArguments?.length === 2 &&
          dictionary.typeArguments[0]!.kind === ts.SyntaxKind.StringKeyword
        ) {
          const state = nullableField(self, node.name.text, node, mode);
          if (state)
            return {
              sort: 'boolean',
              expr: { kind: 'binary', op: '!==', left: state.kind, right: { kind: 'literal', value: 1n, loc }, loc },
            };
        }
      }
      const param = ts.isIdentifier(node) && optional(lowering, node, scope);
      if (param && condition) {
        if (param.object?.type?.scalar) fail(node, canBeFalseScalar);
        return { sort: 'boolean', expr: isNil('!==', param.expr) };
      }
      if (param) return there(lowering, param, `${node.getText()} can be ${param.nil}`);
      // It does nothing at run time. A use of the value has to prove that there is one.
      if (ts.isNonNullExpression(node) && refers(lowering, node.expression, scope, mode))
        return lowering.expression(node.expression, scope, mode);
      const chosen =
        compareOptional(lowering, node, scope, mode) ??
        fallbackObject(lowering, node, scope, mode) ??
        chained(lowering, node, scope, mode, condition);
      if (chosen) return chosen;
      // Only comparisons with a scalar union use the opaque identity. Field reads still need the heap.
      if (
        textOrSelf.size &&
        !given &&
        node.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isBinaryExpression(node.parent) &&
        /^(===|!==)$/.test(node.parent.operatorToken.getText())
      ) {
        const other = node.parent.left === node ? node.parent.right : node.parent.left;
        if (ts.isIdentifier(other) && textOrSelf.has(lowering.irName(other)))
          return { sort: 'unknown', expr: { kind: 'var', name: '#receiver', loc } };
      }
      if ((isMethod || getters.size) && node.kind === ts.SyntaxKind.ThisKeyword)
        return { ...self, expr: { ...self.expr, loc } };
      const shared = ts.isIdentifier(node) && !scope.has(lowering.irName(node)) && global(node, mode);
      if (shared) return shared;
      if (node.kind === ts.SyntaxKind.NullKeyword) {
        // `items[0].name === null` compares a value, as in a function, and `{ name: null }` is a new element.
        const { parent } = node;
        const isValue = ts.isBinaryExpression(parent)
          ? ![parent.left, parent.right].some((side) => refers(lowering, side, scope, mode))
          : ts.isPropertyAssignment(parent) || (ts.isParameter(parent) && nullableScalar(parent));
        if (lowering.nullable && isValue) return;
        return { sort: 'object', expr: { kind: 'null', loc } };
      }
      if (ts.isIdentifier(node) && objects.get(lowering.irName(node))?.missing) fail(node, unreadableResult);
      const count = counterValue(node);
      if (count !== undefined) return integer(count, loc);
      const imported = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.declarations?.some(importsOne);
      const owner = ts.isPropertyAccessExpression(node) && staticOwner(node);
      const inherited = !!owner && node.expression.kind === ts.SyntaxKind.ThisKeyword;
      const text = imported
        ? methods.numericImport(node)
        : owner
          ? staticValue(methods.statics(owner), node.name.text, inherited)
          : undefined;
      if (inherited && !text) fail(node, `${node.getText()} is no static field of ${owner.name} with a known value`);
      if (text) {
        // The initializer is lowered as it is, so that it has the terms of a contract that repeats it.
        const [initializer] = ts.createSourceFile(file.fileName, text, ts.ScriptTarget.ES2022, true).statements;
        return lowering.expression((initializer as ts.ExpressionStatement).expression, scope, mode);
      }
      const missing = compareUndefined(lowering, node, scope, mode);
      if (missing !== undefined) return { sort: 'boolean', expr: { kind: 'literal', value: missing, loc } };
      if (ts.isConditionalExpression(node)) {
        const test = compareUndefined(lowering, node.condition, scope, mode);
        if (test !== undefined) return lowering.expression(test ? node.whenTrue : node.whenFalse, scope, mode);
      }
      const compared = compareNullish(lowering, node, scope, mode) ?? mapValue(lowering, node, scope, mode);
      if (compared) return compared;
      const fact =
        ts.isCallExpression(node) &&
        (sequenceFact(lowering, node, scope, mode, slot(node)) ?? viewFact(lowering, node, scope, mode, slot(node)));
      if (fact) return fact;
      const entry = ts.isCallExpression(node) && entryValue(node, mode);
      if (entry) {
        const value = lowering.expression(entry, scope, entryMode(mode));
        if (ts.isCallExpression(node) && marker(checker, node) === 'snapshot') {
          if (waits && value.sort === 'object')
            fail(node, 'An async method can only snapshot a scalar. Name the field as in @snapshot n = this.child.v');
          return value;
        }
        return checkEntryValue(node, value);
      }
      if (ts.isCallExpression(node) && builtInText(node, checker)) return;
      if (ts.isCallExpression(node) || ts.isNewExpression(node))
        return (!lowering.proofContext(mode) && ts.isCallExpression(node) && isHelper(node)) ||
          refers(lowering, node, scope, mode)
          ? call(lowering, node, scope, mode, use.statement, undefined, use.bind)
          : undefined;
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
        const getter = superField(node);
        if (!getter)
          fail(node, `Reading ${node.getText()} is unsupported. Move the code to a method, which super can call`);
        return expandGetter(
          lowering,
          node,
          scope,
          mode,
          (value) => lowering.expression(value, new Map(), mode),
          (value) => value,
          getter,
        );
      }
      if (!isAccess(node) || !refers(lowering, node, scope, mode)) return;
      const value = expandGetter(
        lowering,
        node,
        scope,
        mode,
        (value) => lowering.expression(value, new Map(), mode),
        (value) => value,
      );
      if (value) return value;
      const { object, key, index, declared } = place(lowering, node, scope, mode);
      if (declared.map && !condition && !keepsMap(node))
        fail(
          node,
          `The ${declared.map.name} in ${key} can only be used where it is, as in ${node.getText()}.has(key). Any other use, such as an argument, a local or a result, is unsupported`,
        );
      return load(object, key, declared, loc, mode.entry, index);
    }

    /** An integer in the number mode of the method. */
    function integer(value: number, loc: Expr['loc']): Typed {
      const floating = !integers && !policy.mixed;
      return { sort: floating ? 'float64' : 'number', expr: { kind: 'literal', value, floating, loc } };
    }

    /** An assignment to a reference or a field, also `a.x++` as a statement. */
    function store(
      lowering: Lowering,
      node: ts.BinaryExpression | ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
      scope: Scope,
    ): Stmt[] | undefined {
      const assignment = ts.isBinaryExpression(node);
      const left: ts.Expression = assignment ? node.left : node.operand;
      let right = assignment ? node.right : left;
      const operator = assignment ? node.operatorToken.kind : node.operator;
      const op = compoundOperator(operator);
      if (
        operator === ts.SyntaxKind.QuestionQuestionEqualsToken &&
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        isMethod
      ) {
        const target = nullish(lowering, left, scope, {}, 'write');
        if (!target?.domain || !target.declared) return;
        const loc = location(node);
        access(self, left.name.text, 'read', left, {});
        const absent = (value: bigint): Expr => ({
          kind: 'binary',
          op: '===',
          left: target.kind,
          right: { kind: 'literal', value, loc },
          loc,
        });
        const test: Expr =
          target.domain.null && target.domain.undefined
            ? { kind: 'binary', op: '||', left: absent(0n), right: absent(1n), loc }
            : absent(target.domain.null ? 0n : 1n);
        return [{ kind: 'if', test, yes: storeNullish(lowering, target, left.getText(), right, scope), else: [], loc }];
      }
      if (!op && operator !== ts.SyntaxKind.EqualsToken) return;
      if (!op && ts.isArrayLiteralExpression(left)) {
        return parallelStores(
          lowering,
          scope,
          left,
          right,
          (receiver) => refers(lowering, receiver, scope, {}),
          () => temporaries++,
          (target, value) => {
            const { object, key, index, declared } = place(lowering, target, scope, {}, 'write');
            if (index || declared.sort === 'object' || sizesArray(key, object.object?.type))
              fail(target, 'Write each field separately');
            const part = { object: object.expr, key, declared, id: temporaries++ };
            const lower = (node: ts.Expression) => lowering.expression(node, scope, {});
            return assign([part], () => lower(value), value, lower);
          },
        );
      }
      // Static registry contents are opaque. Only a standalone method can
      // write the registry, so no caller can assume that it stays unchanged.
      if (
        !expanded &&
        !part &&
        ts.isMethodDeclaration(method) &&
        ts.isElementAccessExpression(left) &&
        methods.registryWrite(method)?.write.getText() === node.getText()
      )
        return [];
      if (!op && ts.isPropertyAccessExpression(left) && isEmptyArray(right)) {
        const stored = storedArrays.get(left);
        const sort = stored && scope.get(stored.name);
        if (stored && !stored.record && isArray(sort)) {
          const loc = location(right);
          const key = left.name.text;
          replaced.add(key);
          const reset: Access = { root: 'this', key, kind: 'write', type };
          accesses.push(reset);
          resets.add(reset);
          const current = rebound.get(stored.name)!;
          const empty = '#empty' + temporaries++;
          return [
            ...resetArray(self.expr, key, temporaries++, right),
            { kind: 'const', name: empty, expr: { kind: 'elements', sort, values: [], loc }, loc },
            { kind: 'assign', name: current, expr: { kind: 'array', name: empty, loc }, loc },
          ];
        }
      }
      if (!refers(lowering, left, scope, {})) return;
      if (!op && ts.isPropertyAccessExpression(left)) {
        const resized = left.name.text === 'length' && resize(lowering, left, [right], scope);
        if (resized) return resized;
        if (assignment && isMethod && ts.isMethodDeclaration(method)) {
          const receiver = left.expression;
          const object =
            receiver.kind === ts.SyntaxKind.ThisKeyword
              ? self.object
              : ts.isIdentifier(receiver) &&
                  declaration.parameters.some((p) => checker.getSymbolAtLocation(receiver)?.valueDeclaration === p)
                ? objects.get(lowering.irName(receiver))
                : undefined;
          const setter = object?.type && methods.setter(object.type, left.name.text);
          if (setter) {
            const { expr } = call(lowering, node, scope, {}, true, setter);
            return [{ kind: 'const', name: '#call' + temporaries++, expr, loc: location(node) }];
          }
        }
      }
      // `a.x = b.x = value` finds both objects, evaluates the value and writes from right to left.
      const targets = [left];
      while (!op && ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        targets.push(right.left);
        right = right.right;
      }
      const loc = location(right);
      // The assignment lowers its target twice.
      if (op && hasMethodCall(left)) fail(left, 'Unsupported call in the target of ' + ts.tokenToString(operator));
      const value = () => {
        if (!op) return lowering.expression(right, scope, {});
        const old = lowering.expression(left, scope, {});
        return combined(lowering, node, scope, left, old.sort, old);
      };
      if (ts.isIdentifier(left)) {
        const binding = checker.getSymbolAtLocation(left)?.valueDeclaration;
        if (!binding || !ts.isVariableDeclaration(binding) || binding.parent.flags & ts.NodeFlags.Const)
          return fail(left, 'Expected a let local');
        const name = lowering.irName(left);
        const { type, array, view } = forms.known.get(name)!;
        // The new array need not be the one whose width is known.
        if (array) fail(left, 'Expected a const for an array');
        if (targets.length > 1) fail(node, 'Expected only fields in a chained assignment');
        return [{ kind: 'assign', name, expr: assigned(value(), { sort: 'object', type, view }, right), loc }];
      }
      const nullable = !op && targets.length === 1 && nullish(lowering, left, scope, {}, 'write');
      if (nullable && nullable.domain) return storeNullish(lowering, nullable, left.getText(), right, scope);
      const places = targets.map((target) => {
        if (!isAccess(target) || !refers(lowering, target, scope, {})) return fail(target, 'Expected a field');
        const { object, key, index, declared } = place(lowering, target, scope, {}, 'write');
        if ((object.object?.array || object.object?.view) && key === 'length') fail(target, 'Expected a field');
        // The writes before it could change the index.
        if (index && targets.length > 1) fail(node, 'Expected only fields in a chained assignment');
        return {
          object: object.expr,
          key,
          index,
          declared,
          id: temporaries++,
          resizes: sizesArray(key, object.object?.type),
          ...(index && { view: object.object?.view }),
        };
      });
      // A field that can be null takes the parameter as it is.
      const given = !op && places.every(({ declared }) => declared.nullable) && optional(lowering, right, scope);
      return assign(places, given && given.nil === 'null' ? () => given : value, right, (part) =>
        lowering.expression(part, scope, {}),
      );
    }

    function resetArray(object: Expr, field: string, id: number, right: ts.Expression): Stmt[] {
      const loc = location(right);
      const name = '#array' + id;
      return [
        ...newArray(name, loc, slot(right)),
        { kind: 'write', object, field, value: { kind: 'var', name, loc }, loc },
      ];
    }

    let materializedRest = false;

    /** A plain object copy evaluates the source before replacing the field with a fresh reference. */
    function assignCopy(
      first: Place,
      right: ts.CallExpression,
      lower: (part: ts.Expression) => Typed,
    ): Stmt[] | undefined {
      if (!(
        first.declared.type &&
        ts.isMethodDeclaration(method) &&
        ts.isPropertyAccessExpression(right.expression) &&
        ts.isIdentifier(right.expression.expression) &&
        right.expression.expression.text === 'Object' &&
        isGlobal(right.expression.expression) &&
        right.expression.name.text === 'assign' &&
        !right.questionDotToken &&
        !right.expression.questionDotToken &&
        right.arguments.length === 3 &&
        ts.isBinaryExpression(right.parent) &&
        ts.isPropertyAccessExpression(right.parent.left) &&
        right.parent.left.expression.kind === ts.SyntaxKind.ThisKeyword
      ))
        return;
      const [target, source, changes] = right.arguments;
      if (!(
        target &&
        ts.isObjectLiteralExpression(target) &&
        target.properties.length === 0 &&
        source &&
        ts.isPropertyAccessExpression(source) &&
        source.expression.kind === ts.SyntaxKind.ThisKeyword &&
        source.name.text === first.key &&
        changes &&
        ts.isObjectLiteralExpression(changes) &&
        !source.questionDotToken
      ))
        return;
      const updates = changes.properties.filter(ts.isShorthandPropertyAssignment);
      const members = methods.copiedRecord(first.declared.type, method, right);
      if (!(
        members &&
        updates.length === changes.properties.length &&
        updates.every((p) => !p.objectAssignmentInitializer && members.has(p.name.text)) &&
        new Set(updates.map((p) => p.name.text)).size === updates.length
      ))
        return;
      const loc = location(right);
      const previous = lower(source);
      const original = '#previous' + first.id;
      const fresh: Expr = { kind: 'var', name: '#copy' + first.id, loc };
      const statements: Stmt[] = [
        { kind: 'const', name: original, expr: previous.expr, loc },
        { kind: 'const', name: fresh.name, expr: { kind: 'new', loc }, loc },
      ];
      for (const [key, kind] of members) {
        const sort = kind === 'number' ? plainSort : kind;
        const slot = field(key, { sort }, source);
        const input = updates.find((p) => p.name.text === key);
        access(previous, key, 'read', source, {});
        const value: Expr = input
          ? convert(lower(input.name), sort, input.name)
          : { kind: 'field', object: { kind: 'var', name: original, loc }, field: slot, loc };
        statements.push({ kind: 'write', object: fresh, field: slot, value, loc });
      }
      return [...statements, { kind: 'write', object: first.object, field: first.key, value: fresh, loc }];
    }

    /** Write a value to the places from right to left. */
    function assign(
      places: Place[],
      value: () => Typed,
      right: ts.Expression,
      lower: (part: ts.Expression) => Typed,
    ): Stmt[] {
      const loc = location(right);
      const name = (id: number | string, kind: string): Expr => ({ kind: 'var', name: kind + id, loc });
      const [first] = places;
      for (const { key, declared } of places) if (declared.sort === 'object') replaced.add(key);
      const none = right.kind === ts.SyntaxKind.NullKeyword && places.every(({ declared }) => declared.nullable);
      if (
        places.length === 1 &&
        first?.declared.type &&
        ts.isObjectLiteralExpression(right) &&
        !right.properties.length &&
        ts.isBinaryExpression(right.parent) &&
        right.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        right.parent.right === right &&
        ts.isPropertyAccessExpression(right.parent.left) &&
        methods.dictionary(first.declared.type)
      ) {
        return [{ kind: 'write', object: first.object, field: first.key, value: { kind: 'new', loc }, loc }];
      }
      if (places.length === 1 && first?.declared.type && ts.isCallExpression(right)) {
        const copy = assignCopy(first, right, lower);
        if (copy) return copy;
      }
      const record = first?.declared.type?.name === '<record>' && first.declared.type.record;
      if (
        first &&
        places.length === 1 &&
        !first.index &&
        record &&
        ts.isObjectLiteralExpression(right) &&
        ts.isBinaryExpression(right.parent) &&
        right.parent.right === right &&
        right.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        // Evaluate the owner once, then the initializers in source order. The
        // previous field remains visible until the literal is complete.
        const { id, object, key } = first;
        const freshObject = name(id, '#new');
        const statements: Stmt[] = [
          { kind: 'const', name: '#owner' + id, expr: object, loc },
          { kind: 'const', name: '#new' + id, expr: { kind: 'new', loc }, loc },
        ];
        const missing = new Map(record);
        for (const property of right.properties) {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name))
            return fail(property, 'Expected an explicit record field and value');
          const member = property.name.text;
          const annotation = missing.get(member);
          const declared = annotation && declaredType(annotation);
          if (!declared || declared.refinement || !['boolean', 'number', 'float64'].includes(declared.sort))
            return fail(property, 'Expected a distinct boolean or numeric record field');
          missing.delete(member);
          statements.push({
            kind: 'write',
            object: freshObject,
            field: field(member, declared, property),
            value: assigned(lower(property.initializer), declared, property.initializer),
            loc: location(property),
          });
        }
        if (missing.size) return fail(right, 'Expected all fields of the record');
        statements.push({ kind: 'write', object: name(id, '#owner'), field: key, value: freshObject, loc });
        return statements;
      }
      const created = places.length === 1 && first!.declared.view;
      if (created && ts.isNewExpression(right) && viewNamed(right.expression.getText()) === created) {
        const { object, key: field, id } = first!;
        const local = '#new' + id;
        // Any other argument can be an array or a buffer to share.
        const size = right.arguments?.length ? lower(right.arguments[0]!) : integer(0, loc);
        if ((right.arguments?.length ?? 0) > 1 || !numeric(size.sort))
          fail(right, `Expected new ${created}(length) with a number`);
        return [
          { kind: 'const', name: '#owner' + id, expr: object, loc },
          ...newView(local, created, convert(size, 'number', right), loc, slot(right)),
          { kind: 'write', object: name(id, '#owner'), field, value: name(id, '#new'), loc },
        ];
      }
      if (!none && places.some(({ declared }) => declared.array)) {
        // Keep the length of a fresh array and leave the cells unknown.
        const freshArray = (place: Place, length: Expr): Stmt[] => {
          const array = '#array' + place.id;
          const value: Expr = { kind: 'var', name: array, loc };
          slot(right)('length', lengthField);
          return [
            { kind: 'const', name: array, expr: { kind: 'new', loc }, loc },
            { kind: 'write', object: value, field: 'length', value: length, loc },
            { kind: 'write', object: place.object, field: place.key, value, loc },
          ];
        };
        // Numeric literals cannot run code. Reject spreads, holes and computed elements.
        if (
          constructs &&
          first &&
          places.length === 1 &&
          ts.isArrayLiteralExpression(right) &&
          right.elements.length &&
          right.elements.every(ts.isNumericLiteral) &&
          !first.declared.sequence &&
          first.declared.field?.owner
        ) {
          const item = numberElement(methods.fieldTypeNode(first.declared.field.owner, first.key));
          if (plainSort === 'float64' && (item === 'float64' || item === 'number'))
            return freshArray(first, integer(right.elements.length, loc).expr);
        }
        // A rest argument and a literal array of records are fresh. Keep the length and leave the cells unknown.
        if (constructs && ts.isIdentifier(right) && first && places.length === 1) {
          const param = checker.getSymbolAtLocation(right)?.valueDeclaration;
          const size = arrayLengths.has(right.text);
          if (
            param &&
            ts.isParameter(param) &&
            (size || param.dotDotDotToken) &&
            declaration.parameters.includes(param) &&
            (size || commentType(param)?.getText() === 'readonly number[]') &&
            first.declared.field?.owner &&
            methods.fieldTypeNode(first.declared.field.owner, first.key)?.getText() === commentType(param)?.getText()
          ) {
            if (materializedRest || inLoop(right)) fail(right, 'Store a fresh constructor array only once');
            materializedRest = true;
            return freshArray(
              first,
              size
                ? { kind: 'var', name: '#arrayLength.' + right.text, loc }
                : { kind: 'length', name: right.text, loc },
            );
          }
        }
        const stored = ts.isIdentifier(right) && checker.getSymbolAtLocation(right)?.valueDeclaration;
        if (
          first &&
          places.length === 1 &&
          stored &&
          ts.isParameter(stored) &&
          !integers &&
          ts.isBinaryExpression(right.parent) &&
          ts.isPropertyAccessExpression(right.parent.left) &&
          right.parent.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          declaration.parameters.includes(stored) &&
          !stored.dotDotDotToken &&
          first.declared.field?.owner &&
          !first.declared.sequence &&
          numberElement(commentType(method.parameters[declaration.parameters.indexOf(stored)]!)) === 'float64' &&
          numberElement(methods.fieldTypeNode(first.declared.field.owner, first.key)) === 'float64'
        )
          return [
            {
              kind: 'write',
              object: first.object,
              field: first.key,
              value: assigned(value(), first.declared, right),
              loc,
            },
          ];
        if (constructs && stored && ts.isParameter(stored))
          fail(
            right,
            `A constructor can keep the array ${right.getText()} only if nothing else in it or in its contract uses ${right.getText()}, and only in a class without a base class`,
          );
        if (places.length > 1 || !isEmptyArray(right)) fail(right, 'Expected [] as the new value of an array field');
        const { object, key: field, id } = first!;
        return resetArray(object, field, id, right);
      }
      const map = none ? undefined : places.find(({ declared }) => declared.map)?.declared.map;
      if (map) {
        if (places.length > 1) fail(right, `Expected a new ${map.name} for each field`);
        const { object, key: field, id } = first!;
        const local = name(id, '#new');
        context.changesMap = true;
        return [
          ...newMap(checker, right, map, '#new' + id, slot(right)),
          { kind: 'write', object, field, value: local, loc },
        ];
      }
      let stored = value();
      const { view } = first!;
      if (view) {
        // The value can call a method that changes the array or the index, and its conversion can repeat it.
        const { object, key: field, index, id } = first!;
        const saved = Object.entries({ '#owner': object, '#index': index!, '#given': stored.expr });
        return [
          ...saved.map(([kind, expr]): Stmt => ({ kind: 'const', name: kind + id, expr, loc })),
          {
            kind: 'write',
            object: name(id, '#owner'),
            field,
            index: name(id, '#index'),
            value: converted(view, { ...stored, expr: name(id, '#given') }, right),
            loc,
          },
        ];
      }
      if (places.length === 1 && !first!.declared.refinement && !first!.resizes)
        return [
          {
            kind: 'write',
            object: first!.object,
            field: first!.key,
            ...(first!.index && { index: first!.index }),
            value: assigned(stored, first!.declared, right),
            loc,
          },
        ];
      const statements = places.map(({ object, id }): Stmt => ({
        kind: 'const',
        name: '#owner' + id,
        expr: object,
        loc,
      }));
      if (places.length > 1) {
        const shared = '#value' + temporaries++;
        statements.push({ kind: 'const', name: shared, expr: stored.expr, loc });
        stored = { ...stored, expr: { kind: 'var', name: shared, loc } };
      }
      for (const { key, declared, id, resizes: array } of places.toReversed()) {
        statements.push({ kind: 'const', name: '#stored' + id, expr: assigned(stored, declared, right), loc });
        const { sort, refinement } = declared;
        const domain = refinement && numericRefinement(refinement, '#stored' + id, loc, false, sort);
        if (domain) statements.push({ kind: 'assert', expr: domain, refinement: declared.refinement!, loc });
        const object = name(id, '#owner');
        const next = name(id, '#stored');
        const old: Expr = { kind: 'field', object, field: key, loc };
        const value = array ? shorter('#shorter' + id, next, old) : next;
        statements.push({ kind: 'write', object, field: key, value, loc });
      }
      return statements;
    }

    /** The fields that a class declares with a value. Parameters are not in scope there. */
    function initializers(lowering: Lowering, cls = declaration.parent as ts.ClassDeclaration): Stmt[] {
      return cls.members.flatMap((member, i, members) => {
        if (!ts.isPropertyDeclaration(member) || isStaticMember(member)) return [];
        const { name, initializer } = member;
        if (
          !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) ||
          members.some((m, j) => j < i && m.name?.getText() === name.text)
        )
          return fail(member, 'Expected a field with a name of its own');
        if (!initializer) return [];
        const nullable = nullableField(self, name.text, member, {}, 'write');
        if (nullable) return storeNullish(lowering, nullable, 'this.' + name.text, initializer, new Map());
        const scalars = isEmptyArray(initializer) && isScalarArray(methods.fieldTypeNode(type, name.text));
        const declared = use(self, name.text, member, scalars ? 'sequence' : undefined);
        accesses.push({ root: 'this', key: name.text, kind: 'write' });
        const place = { object: self.expr, key: name.text, declared, id: temporaries++ };
        const lower = (part: ts.Expression) => lowering.expression(part, new Map(), {});
        return assign([place], () => lower(initializer), initializer, lower);
      });
    }

    /** The first assignment to `let x;` declares it. Until then it is not in scope, so nothing can read it. */
    function declare(lowering: Lowering, node: ts.BinaryExpression, scope: Scope, block: ts.Node): Stmt[] | undefined {
      const { left, operatorToken, right } = node;
      const name = ts.isIdentifier(left) && lowering.irName(left);
      if (!name || scope.has(name) || operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
      const local = checker.getSymbolAtLocation(left)?.valueDeclaration;
      // In a nested block, the assignment might not run.
      if (!local || !ts.isVariableDeclaration(local) || !isOpen(local) || local.parent.parent.parent !== block) return;
      const { sort, expr, object } = lowering.expression(right, scope, {});
      if (sort === 'object') {
        if (!object) return fail(node, 'Expected an object of a known class');
        lowering.methods!.known.set(name, { ...object, path: undefined });
      }
      scope.set(name, sort);
      return [{ kind: 'let', name, expr, loc: location(node) }];
    }

    /** A pattern reads its object once and takes its fields in source order. */
    function unpack(lowering: Lowering, pattern: ts.ObjectBindingPattern, init: ts.Expression, scope: Scope): Stmt[] {
      const object = lowering.expression(init, scope, {});
      const owner = object.object?.type;
      if (!owner || object.object?.union || object.object?.nil || !pattern.elements.length)
        return fail(init, 'Expected an object of a known class with fields to read');
      const loc = location(init);
      const name = '#pattern' + temporaries++;
      const saved: Typed = { ...object, expr: { kind: 'var', name, loc } };
      const result: Stmt[] = [{ kind: 'const', name, expr: object.expr, loc }];
      for (const item of pattern.elements) {
        const key = item.propertyName ?? item.name;
        if (!ts.isIdentifier(key) || !ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer)
          fail(item, 'Name each field separately, as in const { x, y } = point');
        const predicates =
          init.kind === ts.SyntaxKind.ThisKeyword && pattern.elements.length === 1 && predicateKeys(key.text);
        if (predicates) {
          callbackRecords.set(item, predicates);
          continue;
        }
        const declared = data(object, key.text, item, undefined, views);
        const instance = declared.type && methods.classDeclaration(declared.type);
        if ((declared.sort === 'object' && !instance && !declared.view) || declared.nullable || declared.missing)
          fail(item, 'Declare this field in a separate const');
        const slot = field(key.text, declared, item, owner);
        access(object, key.text, 'read', item, {});
        const id = lowering.introduce(item.name, scope);
        scope.set(id, declared.sort);
        const value = load(saved, slot, declared, location(item));
        if (value.object) lowering.methods!.known.set(id, value.object);
        result.push({ kind: 'const', name: id, expr: value.expr, loc });
      }
      return result;
    }

    /** Each arm initializes the same open lets, in the same order. */
    function initializeEither(lowering: Lowering, node: ts.IfStatement, scope: Scope): Stmt[] | undefined {
      if (!node.elseStatement) return;
      const arm = (s: ts.Statement) => (ts.isBlock(s) ? s.statements : [s]);
      const yes = arm(node.thenStatement);
      const no = arm(node.elseStatement);
      if (!yes.length || yes.length !== no.length) return;
      const firstStore = (s: ts.Statement) => {
        const expr = ts.isExpressionStatement(s) && s.expression;
        return expr &&
          ts.isBinaryExpression(expr) &&
          expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(expr.left)
          ? expr
          : undefined;
      };
      const pairs = new Map<string, [ts.Expression, ts.Expression]>();
      for (const [i, line] of yes.entries()) {
        const a = firstStore(line);
        const b = firstStore(no[i]!);
        if (!a || !b) return;
        const binding = checker.getSymbolAtLocation(a.left)?.valueDeclaration;
        if (
          !binding ||
          !ts.isVariableDeclaration(binding) ||
          !isOpen(binding) ||
          binding.type ||
          binding.parent.parent.parent !== node.parent ||
          checker.getSymbolAtLocation(b.left)?.valueDeclaration !== binding ||
          !ts.isIdentifier(binding.name)
        )
          return;
        const targetName = lowering.irName(binding.name);
        if (scope.has(targetName) || pairs.has(targetName) || binding.end > node.pos) return;
        pairs.set(targetName, [a.right, b.right]);
      }
      const loc = location(node);
      const statements: Stmt[] = [];
      let test = truth(lowering.expression(node.expression, scope, {}, { condition: true }), node.expression, fail);
      if (pairs.size > 1) {
        const decision = '#branch' + temporaries++;
        statements.push({ kind: 'const', name: decision, expr: test, loc });
        test = { kind: 'var', name: decision, loc };
      }
      for (const [targetName, [a, b]] of pairs) {
        const first = lowering.expression(a, scope, {});
        const other = lowering.expression(b, scope, {});
        if (first.sort !== other.sort || first.sort === 'object' || first.sort === 'unknown')
          fail(node, 'Assign scalar values of the same type in both branches');
        scope.set(targetName, first.sort);
        statements.push({
          kind: 'let',
          name: targetName,
          expr: { kind: 'conditional', test, yes: first.expr, else: other.expr, loc },
          loc,
        });
      }
      return statements;
    }

    // A for-in copy can read inherited entries or invoke user code. Keep
    // the reset, but never assume which keys were visited or values copied.
    let dictionaryCopy = false;
    function copyEntries(lowering: Lowering, loop: ts.ForInStatement, scope: Scope): Stmt[] | undefined {
      if (
        expanded ||
        part ||
        receiverClass ||
        trusted ||
        !isMethod ||
        isAsync(method) ||
        !ts.isMethodDeclaration(method) ||
        method.body?.statements.length !== 3 ||
        loop.parent !== declaration.body ||
        permissionOf(method, 'writes') ||
        permissionOf(method, 'reads') ||
        !ts.isVariableDeclarationList(loop.initializer) ||
        !(loop.initializer.flags & ts.NodeFlags.Const) ||
        loop.initializer.declarations.length !== 1 ||
        !ts.isPropertyAccessExpression(loop.expression) ||
        !ts.isIdentifier(loop.expression.expression) ||
        method.parameters.length !== 1 ||
        !ts.isBlock(loop.statement) ||
        !loop.statement.statements.length ||
        loop.statement.statements.length > 2
      )
        return;
      const binding = loop.initializer.declarations[0]!;
      const source = loop.expression;
      const last = method.body.statements.at(-1)!;
      const line = loop.statement.statements.at(-1)!;
      if (
        !ts.isIdentifier(binding.name) ||
        !ts.isExpressionStatement(line) ||
        !ts.isBinaryExpression(line.expression) ||
        line.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isReturnStatement(last) ||
        last.expression?.kind !== ts.SyntaxKind.ThisKeyword ||
        checker.getSymbolAtLocation(source.expression)?.valueDeclaration !== declaration.parameters[0]
      )
        return;
      const { left, right } = line.expression;
      const indexed = (n: ts.Expression) =>
        ts.isElementAccessExpression(n) &&
        ts.isIdentifier(n.argumentExpression) &&
        checker.getSymbolAtLocation(n.argumentExpression)?.valueDeclaration === binding &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression;
      const target = indexed(left);
      let entry = right;
      // A zero-argument clone can throw and change the receiver too. Its
      // result is opaque just like the entry under the original key.
      if (
        ts.isCallExpression(right) &&
        ts.isPropertyAccessExpression(right.expression) &&
        right.expression.name.text === 'clone' &&
        !right.arguments.length &&
        !ts.isOptionalChain(right)
      )
        entry = right.expression.expression;
      if (loop.statement.statements.length === 2) {
        const first = loop.statement.statements[0]!;
        if (
          !ts.isVariableStatement(first) ||
          !(first.declarationList.flags & ts.NodeFlags.Const) ||
          first.declarationList.declarations.length !== 1
        )
          return;
        const local = first.declarationList.declarations[0]!;
        if (
          !local.initializer ||
          !ts.isIdentifier(local.name) ||
          !ts.isIdentifier(entry) ||
          checker.getSymbolAtLocation(entry)?.valueDeclaration !== local
        )
          return;
        entry = local.initializer;
      }
      const read = indexed(entry);
      if (
        !target ||
        target.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !read ||
        read.getText() !== source.getText() ||
        target.name.text !== source.name.text
      )
        return;
      const reset = method.body.statements[0]!;
      if (
        !ts.isExpressionStatement(reset) ||
        !ts.isBinaryExpression(reset.expression) ||
        reset.expression.left.getText() !== target.getText() ||
        reset.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isObjectLiteralExpression(reset.expression.right) ||
        reset.expression.right.properties.length
      )
        return;
      for (const object of [target, source]) {
        const dict = lowering.expression(object, scope, {}).object?.type;
        if (!dict || !methods.dictionary(dict)) return;
      }
      accesses.push({ root: 'this', key: target.name.text, kind: 'write', element: true, type });
      fn.standaloneEffect = 'copies dictionary entries';
      dictionaryCopy = true;
      const loc = location(loop);
      const name = 'for...in';
      return [
        {
          kind: 'const',
          name: '#copy',
          loc,
          expr: {
            kind: 'external',
            receiver: '',
            args: [],
            loc,
            spec: {
              name,
              declaration: {
                ...loc,
                name,
                declaration:
                  'Enumerating a dictionary and copying its entries can throw or finish with arbitrary contents.',
              },
              throws: true,
              params: [],
              fields: new Set(),
              float64: true,
              sort: 'boolean',
              requires: [],
              ensures: [],
            },
          },
        },
      ];
    }

    /** Visit the class instances in a field, optionally collecting scalar results. */
    function instancePass(
      lowering: Lowering,
      node: ts.ForOfStatement | ts.ReturnStatement,
      scope: Scope,
    ): Stmt[] | undefined {
      const loop = ts.isForOfStatement(node);
      const map =
        !loop &&
        arrayResult &&
        !optionalArray &&
        node.expression &&
        ts.isCallExpression(node.expression) &&
        !ts.isOptionalChain(node.expression) &&
        ts.isPropertyAccessExpression(node.expression.expression) &&
        node.expression.expression.name.text === 'map' &&
        node.expression.arguments.length === 1
          ? node.expression
          : undefined;
      const source = loop ? node.expression : map && (map.expression as ts.PropertyAccessExpression).expression;
      if (
        !source ||
        !ts.isPropertyAccessExpression(source) ||
        source.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !namedType(methods.fieldTypeNode(type, source.name.text))?.element ||
        lowering.parts.has(source)
      )
        return;
      const receiver = lowering.expression(source, scope, {});
      if (
        !receiver.object?.elements ||
        !inField(receiver) ||
        receiver.expr.kind !== 'field' ||
        receiver.expr.object.kind !== 'var'
      )
        return;
      const arg = map?.arguments[0];
      const arrow =
        arg && ts.isArrowFunction(arg) && !arg.modifiers?.length && arg.parameters.length === 1 && !ts.isBlock(arg.body)
          ? arg
          : undefined;
      const binder = loop
        ? !node.awaitModifier &&
          ts.isVariableDeclarationList(node.initializer) &&
          (node.initializer.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
          node.initializer.declarations.length === 1 &&
          node.initializer.declarations[0]
        : arrow?.parameters[0];
      if (
        !binder ||
        !ts.isIdentifier(binder.name) ||
        binder.initializer ||
        (ts.isParameter(binder) && binder.dotDotDotToken)
      )
        return;
      if (
        arrow &&
        (!ts.isCallExpression(arrow.body) ||
          arrow.body.arguments.length ||
          !ts.isPropertyAccessExpression(arrow.body.expression) ||
          !ts.isIdentifier(arrow.body.expression.expression) ||
          checker.getSymbolAtLocation(arrow.body.expression.expression)?.valueDeclaration !== binder)
      )
        return;
      if (map && moduleWrites(file).properties.has('map'))
        fail(map, 'The array method map may be replaced in this file');
      context.scansInstances = found.loop = true;
      const loc = location(node);
      const inner = new Map(scope);
      const item = lowering.introduce(binder.name, inner);
      if (objects.has(item)) fail(binder, 'A loop variable cannot shadow another object');
      const name = '#scan' + temporaries++;
      const index: Expr = { kind: 'var', name, loc };
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const length = load(receiver, 'length', use(receiver, 'length', source), loc).expr;
      const cell = instanceCell(source, receiver, index);
      inner.set(item, 'object');
      objects.set(item, { type: receiver.object.elements, known: true });
      const body: Stmt[] = [{ kind: 'const', name: item, expr: cell.expr, loc }];
      const before: Stmt[] = [{ kind: 'let', name, expr: zero, loc }];
      const after: Stmt[] = [];
      const op = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
      const invariants = [op('>=', index, zero), op('<=', index, length)];
      lowering.loops++;
      if (loop) body.push(...lowering.statement(node.statement, inner));
      else {
        const output = '#map' + temporaries++;
        const expr = lowering.expected(arrow!.body as ts.Expression, inner, {}, elementSort(arrayResult!));
        before.push({ kind: 'let', name: output, expr: { kind: 'fresh', values: [], sort: arrayResult!, loc }, loc });
        invariants.push(op('===', index, { kind: 'length', name: output, loc }));
        body.push({ kind: 'assign', name: output, expr: { kind: 'push', name: output, values: [expr], loc }, loc });
        after.push({ kind: 'return', expr: { kind: 'array', name: output, loc }, loc });
      }
      lowering.loops--;
      objects.delete(item);
      const step: Stmt = { kind: 'assign', name, expr: op('+', index, { kind: 'literal', value: 1, loc }), loc };
      return [
        ...before,
        {
          kind: 'while',
          test: op('<', index, length),
          body: [...body, step],
          update: [step],
          invariants,
          decreases: op('-', length, index),
          inferred: {},
          loc,
        },
        ...after,
      ];
    }

    // A single guarded addition can affect only the named data field. Even when
    // two positions alias, float64 comparison and addition are total. Never
    // expose the original column as a post-state value or inline this summary.
    function recordUpdate(lowering: Lowering, node: ts.ExpressionStatement, scope: Scope): Stmt[] | undefined {
      const update = node.expression;
      if (
        !ts.isBinaryExpression(update) ||
        update.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken ||
        !ts.isPropertyAccessExpression(update.left) ||
        !ts.isIdentifier(update.left.expression)
      )
        return;
      const row = update.left.expression;
      const path = lowering.recordParams.get(checker.getSymbolAtLocation(row)!);
      if (
        !path?.index ||
        path.nil ||
        typeof path.sort === 'string' ||
        records.length !== 1 ||
        expanded ||
        part ||
        !returnsVoid ||
        waits ||
        receiverClass
      )
        return;
      const key = update.left.name.text;
      const memberField = path.sort.find((f) => f.name === key);
      if (
        memberField?.sort !== 'float64' ||
        memberField.optional ||
        memberField.when ||
        memberField.refinement ||
        key === 'length'
      )
        return;
      const parentOf = (s: ts.Statement) =>
        ts.isBlock(s.parent) && s.parent.statements.length === 1 ? s.parent.parent : s.parent;
      const guard = parentOf(node);
      if (!ts.isIfStatement(guard) || guard.elseStatement || !ts.isBinaryExpression(guard.expression)) return;
      const loop = parentOf(guard);
      if (
        !ts.isForOfStatement(loop) ||
        !declaration.body ||
        loop.parent !== declaration.body ||
        !ts.isPropertyAccessExpression(loop.expression) ||
        storedArrays.get(loop.expression)?.record?.name !== path.name.slice(0, -2)
      )
        return;
      const test = guard.expression;
      const input = (e: ts.Expression) => ts.isIdentifier(e) && scope.get(lowering.nameOf(e)) === 'float64';
      if (
        !input(update.right) ||
        !input(test.right) ||
        test.left.getText() !== update.left.getText() ||
        !['<', '<=', '>', '>='].includes(test.operatorToken.getText())
      )
        return;
      const list = loop.expression.name.text;
      // No postcondition, other statement or callee can observe the updated rows.
      const independent = (s: ts.Statement) => {
        if (s === loop) return true;
        if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression) || !generated(s.expression))
          return false;
        const clause = marker(checker, s.expression);
        return (
          (clause === 'ensures' || clause === 'requires') &&
          !some(
            s,
            (at) =>
              ts.isElementAccessExpression(at) ||
              (ts.isPropertyAccessExpression(at) && (at.name.text === key || at.name.text === list)),
          )
        );
      };
      if (!declaration.body.statements.every(independent)) return;
      const loc = location(update);
      const left = lowering.expected(update.left, scope, {}, 'float64');
      const right = lowering.expected(update.right, scope, {}, 'float64');
      const write: Access = { key, kind: 'write' };
      accesses.push(write);
      recordUpdates.add(write);
      return [
        {
          kind: 'const',
          name: lowering.freshCallbackBinding(),
          expr: { kind: 'binary', op: '+', left, right, loc },
          loc,
        },
      ];
    }

    function statement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined {
      if (ts.isForOfStatement(node) || ts.isReturnStatement(node)) {
        const pass = instancePass(lowering, node, scope);
        if (pass) return pass;
      }
      const loc = location(node);
      if (ts.isReturnStatement(node) && node.expression && !expanded && !part) {
        const value = node.expression;
        const literal = (value: string): Expr => ({ kind: 'literal', value, loc });
        if (
          arrayResult === 'string[]' &&
          ts.isArrayLiteralExpression(value) &&
          value.elements.length === 1 &&
          ts.isSpreadElement(value.elements[0]!)
        ) {
          const list = listAt(value.elements[0]!.expression);
          if (list)
            return [
              { kind: 'return', expr: { kind: 'elements', values: list.map(literal), sort: arrayResult, loc }, loc },
            ];
        }
        if (
          fn.sort === 'boolean' &&
          !fields &&
          ts.isCallExpression(value) &&
          ts.isPropertyAccessExpression(value.expression) &&
          value.expression.name.text === 'includes' &&
          value.arguments.length === 1 &&
          ts.isIdentifier(value.arguments[0]!)
        ) {
          const list = listAt(value.expression.expression);
          if (list) {
            const arg = lowering.expression(value.arguments[0]!, scope, {});
            if (arg.sort === 'string' && arg.expr.kind === 'var') {
              const expr = list
                .map((text): Expr => ({ kind: 'binary', op: '===', left: arg.expr, right: literal(text), loc }))
                .reduce((left, right): Expr => ({ kind: 'binary', op: '||', left, right, loc }));
              return [{ kind: 'return', expr, loc }];
            }
          }
        }
      }
      if (ts.isExpressionStatement(node)) {
        const updated = recordUpdate(lowering, node, scope);
        if (updated) return updated;
      }
      if (counter && node.parent === declaration.body) {
        if (!ts.isReturnStatement(node)) return [];
        fn.standaloneEffect = 'increments a private static field';
        const name = '#' + counter;
        if (!fn.params.some((p) => p.name === name)) fn.params.push({ name, sort: 'float64' });
        return [{ kind: 'return', expr: { kind: 'var', name, loc }, loc }];
      }
      if (ts.isForInStatement(node)) return copyEntries(lowering, node, scope);
      const keeping = kept.size && keptStore(node);
      if (keeping && kept.has(keeping.value.text)) {
        const { name } = keeping.target;
        if (methods.accessor(type, name.text, true) || methods.setter(type, name.text))
          fail(name, `Accessor ${type.name}.${name.text} cannot be written or listed as a field`);
        if (method.parameters.some((p) => omittedNumbers.has(p) && p.name.getText() === keeping.value.text))
          undefinedFields.add(name.text);
        keptFields.set(name.text, name);
        accesses.push({ root: 'this', key: name.text, kind: 'write', type });
        return [];
      }
      if (
        ts.isExpressionStatement(node) &&
        ts.isCallExpression(node.expression) &&
        generated(node.expression) &&
        marker(checker, node.expression) === 'lemma'
      ) {
        const call = node.expression;
        const use = call.arguments[0];
        if (
          file !== source ||
          call.questionDotToken ||
          call.arguments.length !== 1 ||
          !use ||
          !ts.isCallExpression(use) ||
          use.questionDotToken ||
          !ts.isIdentifier(use.expression)
        )
          return fail(node, 'A method requires the name of a lemma declared in its file');
        const name = use.expression.text;
        const binding = checker.getSymbolAtLocation(use.expression)?.valueDeclaration;
        // The TypeScript class projection omits ordinary top-level functions.
        const original = sources.generated?.get(resolve(file.fileName))?.source;
        const target =
          binding ?? original?.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
        if (
          !target ||
          !ts.isFunctionDeclaration(target) ||
          !ts.isSourceFile(target.parent) ||
          !target.body ||
          !ts.getJSDocTags(target).some((t) => t.tagName.text === 'lemma')
        )
          return fail(node, 'A method requires the name of a lemma declared in its file');
        const params: Param['sort'][] = [];
        const args = use.arguments.map((arg): Expr => {
          if (ts.isArrayLiteralExpression(arg)) fail(arg, 'Pass a readonly array parameter to the lemma');
          if (ts.isIdentifier(arg)) {
            const key = lowering.irName(arg);
            const sort = scope.get(key);
            if (isArray(sort)) {
              if (
                !declaration.parameters.some(
                  (p) =>
                    checker.getSymbolAtLocation(arg)?.valueDeclaration === p &&
                    /^readonly (?:bigint|string|boolean)\[\]$/.test(commentType(p)?.getText() ?? ''),
                )
              )
                fail(arg, 'Pass a readonly array parameter to the lemma');
              params.push(sort);
              return { kind: 'var', name: key, loc: location(arg) };
            }
          }
          const value = lowering.expression(arg, scope, { inContract: true });
          if (!['number', 'float64', 'bigint', 'boolean', 'string'].includes(value.sort))
            fail(arg, 'Pass a scalar or a readonly array parameter to the lemma');
          params.push(value.sort);
          return value.expr;
        });
        contractHelpers.push({ name, params, lemma: true, loc });
        return [{ kind: 'lemma', loc, expr: { kind: 'call', name, args, loc } }];
      }
      if (ts.isIterationStatement(node, false)) {
        const unrolled = ts.isForStatement(node)
          ? unroll(lowering, node, scope, { checker, counters, fixed, bounds })
          : undefined;
        if (unrolled) return unrolled;
        found.loop = true;
        return;
      }
      if (timer && ts.isReturnStatement(node)) {
        fn.standaloneEffect = 'schedules a promise resolver';
        return [{ kind: 'return', expr: { kind: 'literal', value: true, loc }, loc }];
      }
      if (constructs && ts.isReturnStatement(node) && !node.expression)
        return [{ kind: 'return', expr: self.expr, loc }];
      if (missing && ts.isReturnStatement(node)) {
        const { expression: value } = node;
        if (nullFallback && value === nullFallback.parent && !scalarResult) {
          const from = nullish(lowering, nullFallback, scope, {});
          if (!from?.domain?.undefined || from.domain.null || from.declared)
            fail(value, 'Expected an optional object field before ?? null');
          const tag = (value: bigint): Expr => ({ kind: 'literal', value, loc });
          const test: Expr = { kind: 'binary', op: '===', left: from.kind, right: tag(1n), loc };
          return [{ kind: 'return', expr: { kind: 'conditional', test, yes: tag(0n), else: tag(2n), loc }, loc }];
        }
        if (firstKey && value && ts.isPropertyAccessExpression(value)) {
          const target = firstKeyReceiver(value);
          const map = target && mapOf(lowering, target, scope, {});
          if (map) {
            if (['keys', 'next'].some((name) => moduleWrites(file).properties.has(name)))
              fail(value, 'A Map iterator method may be replaced in this file');
            found.numeric = true;
            return [{ kind: 'return', expr: firstMapKey(mapUse(lowering, scope, value), value, map), loc }];
          }
        }
        if (value && scalarResult && (missing.text === true || missing.numeric === 'number')) {
          const given = (part: ts.Expression): Expr => {
            if (ts.isParenthesizedExpression(part)) return given(part.expression);
            if (ts.isConditionalExpression(part)) {
              const { condition } = part;
              const test = truth(lowering.expression(condition, scope, {}, { condition: true }), condition, fail);
              return { kind: 'conditional', test, yes: given(part.whenTrue), else: given(part.whenFalse), loc };
            }
            const from = nullish(lowering, part, scope, {});
            if (!from) return convert(lowering.expression(part, scope, {}), result!.sort, part);
            if (from.domain && (from.domain.numeric !== missing.numeric || from.domain.text !== missing.text))
              return fail(part, 'Expected null, undefined or a field with the type of the result');
            held(from, missing, 'The result', part);
            return scalarValue(from, result!.sort);
          };
          return [{ kind: 'return', expr: given(value), loc }];
        }
        // As for an optional array field, expose only the tag. A missing key always
        // gives undefined. A present key can have a value written through another alias.
        const read = value && fieldLookup(unwrap(value));
        if (read && missing.undefined && returned && arrayType(present(returned), checker)) {
          const map = mapOf(lowering, read.receiver, scope, {});
          if (map?.object?.map?.list) {
            const use = mapUse(lowering, scope, read.call);
            const has = mapHas(use, read.call, map, {});
            const test: Expr = {
              kind: 'binary',
              op: '&&',
              left: has.expr,
              right: { kind: 'apply', name: '#mapList', sort: 'boolean', fresh: true, args: [], loc },
              loc,
            };
            return [
              {
                kind: 'return',
                expr: {
                  kind: 'conditional',
                  test,
                  yes: { kind: 'literal', value: 2n, loc },
                  else: { kind: 'literal', value: 1n, loc },
                  loc,
                },
                loc,
              },
            ];
          }
        }
        const from: Nullish | undefined = value
          ? nullish(lowering, value, scope, {})
          : { kind: { kind: 'literal', value: 1n, loc } };
        if (!from || (from.domain && from.domain.numeric !== missing.numeric))
          return fail(node, 'Expected null, undefined or a field with the type of the result');
        if (from.domain && from.domain.text !== missing.text)
          fail(node, 'Expected a field with the type of the result');
        const kind = held(from, missing, 'The result', value ?? node);
        return [{ kind: 'return', expr: scalarResult ? scalarValue(from, result!.sort) : kind, loc }];
      }
      if (ts.isReturnStatement(node) && node.expression) {
        const query = dictionaryQuery(node.expression);
        if (query) return query;
      }
      if (
        ts.isReturnStatement(node) &&
        node.expression &&
        result?.array &&
        result.elements &&
        registryValues(node.expression, result.elements)
      ) {
        const name = lowering.freshCallbackBinding();
        const object: Expr = { kind: 'var', name, loc };
        slot(node)('length', lengthField);
        return [
          { kind: 'const', name, expr: { kind: 'new', loc }, loc },
          { kind: 'write', object, field: 'length', loc },
          { kind: 'return', expr: object, loc },
        ];
      }
      if (ts.isReturnStatement(node) && node.expression && result && result.sort !== 'object' && !returnsVoid) {
        let assignment = node.expression;
        while (ts.isParenthesizedExpression(assignment)) assignment = assignment.expression;
        if (
          ts.isBinaryExpression(assignment) &&
          assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(assignment.left) &&
          assignment.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          isMethod &&
          !methods.setter(type, assignment.left.name.text)
        ) {
          // Finding `this` has no effects. Save the right operand before the write so that
          // returning it cannot read a changed field or repeat a call.
          const { right } = assignment;
          if (ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken) return;
          const operand = lowering.expression(right, scope, {});
          if (operand.sort === 'object' || operand.sort === 'unknown') fail(right, 'Return a scalar field assignment');
          const returnedName = '#returned' + temporaries++;
          const saved: Typed = { sort: operand.sort, expr: { kind: 'var', name: returnedName, loc } };
          lowering.updates.set(right, saved);
          const write = store(lowering, assignment, scope);
          lowering.updates.delete(right);
          if (!write) return;
          return [
            { kind: 'const', name: returnedName, expr: operand.expr, loc },
            ...write,
            { kind: 'return', expr: assigned(saved, result, node), loc },
          ];
        }
      }
      if (
        ts.isReturnStatement(node) &&
        node.expression &&
        ts.isObjectLiteralExpression(node.expression) &&
        !node.expression.properties.length &&
        result?.type?.name === '<object>'
      )
        return [{ kind: 'return', expr: { kind: 'new', loc }, loc }];
      if (ts.isReturnStatement(node) && node.expression && result?.sort === 'object')
        return [{ kind: 'return', expr: assigned(lowering.expression(node.expression, scope, {}), result, node), loc }];
      const [local, other] = ts.isVariableStatement(node) ? node.declarationList.declarations : [];
      if (
        local?.initializer &&
        !other &&
        !local.type &&
        !commentType(local) &&
        ts.isObjectBindingPattern(local.name) &&
        (local.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
        refers(lowering, local.initializer, scope, {})
      )
        return unpack(lowering, local.name, local.initializer, scope);
      if (local?.initializer && !other && views.nulls.has(local.initializer.getText())) {
        const state = nullish(lowering, local.initializer, scope, {});
        if (!state || !(local.parent.flags & ts.NodeFlags.Const)) fail(node, notNumber);
        nullLocals.add(checker.getSymbolAtLocation(local.name)!);
        const zero: Expr = { kind: 'literal', value: 0n, loc };
        return [{ kind: 'assert', expr: { kind: 'binary', op: '===', left: state.kind, right: zero, loc }, loc }];
      }
      if (ts.isIfStatement(node)) {
        const initialized = initializeEither(lowering, node, scope);
        if (initialized) return initialized;
        // The default of a parameter that is there.
        const test = compareUndefined(lowering, node.expression, scope, {});
        // A precondition rules out this branch, so its statements need no meaning. No path may reach it.
        if (layout && !node.elseStatement && views.flags.has(node.expression.getText())) {
          const flag = lowering.expected(node.expression, scope, {}, 'boolean');
          const never: Stmt = { kind: 'assert', expr: { kind: 'literal', value: false, loc }, loc };
          return [{ kind: 'if', test: flag, yes: [never], else: [], loc }];
        }
        const guard = absentGuard(node.expression);
        if (guard) {
          const hoisted = (n: ts.Node) => ts.isVariableDeclarationList(n) && !(n.flags & ts.NodeFlags.BlockScoped);
          if (some(node.thenStatement, hoisted)) fail(node, 'A var behind a null guard is unsupported');
          const never: Stmt = { kind: 'assert', expr: { kind: 'literal', value: false, loc }, loc };
          const others = node.elseStatement ? lowering.statement(node.elseStatement, scope) : [];
          return [
            { kind: 'if', test: lowering.expected(guard, scope, {}, 'boolean'), yes: [never], else: others, loc },
          ];
        }
        const taken = test ? node.thenStatement : node.elseStatement;
        if (test === undefined) return;
        return taken ? lowering.statement(taken, scope) : [];
      }
      if (
        ts.isSwitchStatement(node) &&
        ts.isMethodDeclaration(method) &&
        ts.isPropertyAccessExpression(node.expression)
      ) {
        const selector = node.expression;
        const source = selector.expression;
        // A throwing component default is an obligation on the caller. Keep its dedicated check.
        const throwing = node.caseBlock.clauses.some(
          (clause) => ts.isDefaultClause(clause) && clause.statements.some(ts.isThrowStatement),
        );
        if (source.kind === ts.SyntaxKind.ThisKeyword && !throwing) return switchStatement(lowering, node, scope);
        const tagged = ts.isIdentifier(source) && lowering.recordParams.get(checker.getSymbolAtLocation(source)!);
        if (
          tagged &&
          typeof tagged.sort !== 'string' &&
          tagged.sort.some((field) => field.tag && field.name === selector.name.text)
        )
          return switchStatement(lowering, node, scope);
      }
      if (ts.isSwitchStatement(node) && ts.isMethodDeclaration(method) && ts.isIdentifier(node.expression)) {
        const selector = node.expression;
        const parameter = method.parameters.find((p) => p.name.getText() === selector.text);
        const type = parameter && commentType(parameter);
        if (type && ts.isUnionTypeNode(type) && type.types.every(ts.isLiteralTypeNode))
          return switchStatement(lowering, node, scope);
      }
      if (ts.isSwitchStatement(node) && ts.isMethodDeclaration(method) && componentSwitch(method)) {
        const selector = lowering.expression(node.expression, scope, {});
        return node.caseBlock.clauses.reduceRight<Stmt[]>((rest, clause) => {
          // The default throws, so no call may reach it.
          if (ts.isDefaultClause(clause))
            return [{ kind: 'assert', expr: { kind: 'literal', value: false, loc: location(clause) }, loc }];
          const label = lowering.expression(clause.expression, scope, {});
          const { expr: test } = binary(
            node,
            loc,
            '===',
            node.expression,
            selector,
            clause.expression,
            label,
            !integers,
            policy.mixed,
            fail,
          );
          const body = clause.statements.filter((s) => !ts.isBreakStatement(s));
          return [{ kind: 'if', test, yes: body.flatMap((s) => lowering.statement(s, scope)), else: rest, loc }];
        }, []);
      }
      if (ts.isVariableStatement(node) && node.declarationList.declarations.every(isOpen)) {
        for (const { name } of node.declarationList.declarations)
          lowering.introduce(name as ts.Identifier, scope, true);
        return [];
      }
      if (!ts.isExpressionStatement(node)) return;
      const effect = node.expression;
      if (ts.isCallExpression(effect) && effect.expression.kind === ts.SyntaxKind.SuperKeyword) {
        if (!constructs) fail(node, 'Expected super(...) in a constructor');
        const base = methods.resolve(methods.forwardedConstructor(baseClass(node)));
        // The fields of a class get their values when the constructor of its base class has returned.
        const made: Stmt[] = withoutConstructor(base, method.parent as ts.ClassDeclaration, effect)
          ? initializers(lowering, withContracts(sources, base).copy)
          : [{ kind: 'const', name: '#call' + temporaries++, expr: call(lowering, effect, scope, {}, true).expr, loc }];
        return [...made, ...initializers(lowering)];
      }
      if (ts.isPrefixUnaryExpression(effect) || ts.isPostfixUnaryExpression(effect))
        return store(lowering, effect, scope);
      // The value that the parameter has from the start. See `defaultOf`.
      if (isObjectDefault(effect) && objects.has(effect.left.text)) {
        const param = checker.getSymbolAtLocation(effect.left)?.valueDeclaration;
        if (param && ts.isParameter(param) && bodyDefault(declaration, effect.left.text) === effect.right) return [];
      }
      if (waitsToStore(effect)) {
        const { left, operatorToken, right } = effect;
        const object = unwrap((left as ts.PropertyAccessExpression).expression);
        if (
          (operatorToken.kind !== ts.SyntaxKind.EqualsToken && !compoundOperator(operatorToken.kind)) ||
          !(ts.isIdentifier(object) || object.kind === ts.SyntaxKind.ThisKeyword) ||
          !refers(lowering, left, scope, {})
        )
          fail(
            node,
            `Other code can run during this await. Give the value a name first, as in const value = ${right.getText()}`,
          );
        // A compound assignment reads the field before even starting the call on the right.
        // Other code can overwrite that field during suspension, but cannot change the saved operand.
        const before: Stmt[] = [];
        if (operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
          const old = lowering.expression(left, scope, {});
          const name = '#operand' + temporaries++;
          before.push({ kind: 'const', name, expr: old.expr, loc });
          lowering.updates.set(left, { ...old, expr: { kind: 'var', name, loc } });
        }
        const { sort, expr } = lowering.expression(right, scope, {});
        const name = '#awaited' + temporaries++;
        lowering.updates.set(right, { sort, expr: { kind: 'var', name, loc } });
        const stored = store(lowering, effect, scope)!;
        lowering.updates.delete(right);
        lowering.updates.delete(left);
        return [...before, { kind: 'const', name, expr, loc }, ...afterWait(lowering, loc), ...stored];
      }
      if (ts.isBinaryExpression(effect))
        return declare(lowering, effect, scope, node.parent) ?? store(lowering, effect, scope);
      if (!ts.isCallExpression(effect)) return;
      if (listeners && node === declaration.body!.statements.at(-1)) {
        fn.standaloneEffect = 'uses a private listener list';
        const name = 'Array.' + listeners;
        return [
          {
            kind: 'const',
            name: '#listeners',
            loc,
            expr: {
              kind: 'external',
              receiver: '',
              spec: {
                name,
                declaration: {
                  ...loc,
                  name,
                  declaration:
                    'A listener operation can throw or return normally. No mutable state is observed after the call.',
                },
                throws: true,
                params: [],
                fields: new Set(),
                float64: true,
                sort: 'boolean',
                requires: [],
                ensures: [],
              },
              args: [],
              loc,
            },
          },
        ];
      }
      if (
        !marker(checker, effect) &&
        (isHelper(effect) || (ts.isPropertyAccessExpression(effect.expression) && staticOwner(effect.expression)))
      ) {
        const { expr } = call(lowering, effect, scope, {}, true);
        return [{ kind: 'const', name: '#call' + temporaries++, expr, loc }];
      }
      if (!refers(lowering, effect, scope, {})) return;
      const callee = effect.expression as ts.PropertyAccessExpression;
      const optional = effect.questionDotToken ?? callee.questionDotToken;
      if (
        !optional &&
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'fill' &&
        ts.isPropertyAccessExpression(callee.expression) &&
        callee.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        !callee.expression.questionDotToken &&
        viewType(methods.fieldTypeNode(type, callee.expression.name.text))
      ) {
        const receiver = lowering.expression(callee.expression, scope, {});
        const view = receiver.object?.view;
        if (view) {
          const [value, ...more] = effect.arguments;
          if (!value || more.length || ts.isSpreadElement(value))
            fail(effect, 'Use fill(value) on a typed array field');
          const cell = element(slot(effect), view);
          onPage(receiver, cell.key, effect);
          accesses.push({ root: 'this', key: callee.expression.name.text, kind: 'write', element: true });
          const owner = '#owner' + temporaries++;
          const given = '#given' + temporaries++;
          const stored = lowering.expression(value, scope, {});
          const target: Expr = { kind: 'var', name: owner, loc };
          return [
            { kind: 'const', name: owner, expr: receiver.expr, loc },
            { kind: 'const', name: given, expr: stored.expr, loc },
            {
              kind: 'write',
              object: target,
              field: cell.key,
              index: { kind: 'literal', value: 0, loc },
              count: { kind: 'field', object: target, field: 'length', loc },
              value: converted(view, { ...stored, expr: { kind: 'var', name: given, loc } }, value),
              loc,
            },
          ];
        }
      }
      const resized =
        !optional &&
        callee.expression.kind !== ts.SyntaxKind.SuperKeyword &&
        !hasMethodCall(callee.expression) &&
        resize(lowering, callee, effect.arguments, scope);
      if (resized) return resized;
      if (placeholder && isNotification((node.parent as ts.Block).statements, node, placeholder.name)) {
        // The application can replace it, and the contract says what the replacement keeps.
        context.notified = node;
        own.add(effect.expression);
        const key = placeholder.field;
        if (!key) return [];
        const { sort, refinement } = use(self, key, node);
        if (sort !== plainSort || refinement) fail(node, 'Expected a notification that writes a number');
        accesses.push({ root: 'this', key, kind: 'write' });
        return [{ kind: 'write', object: self.expr, field: key, loc }];
      }
      const chain = !effect.questionDotToken && callee.questionDotToken && skipped(lowering, effect, scope, {});
      if (chain)
        return [
          {
            kind: 'if',
            test: chain.test,
            yes: lowering.chain('', chain.link, () => statement(lowering, node, scope)!),
            else: [],
            loc,
          },
        ];
      const map = (!optional || !lowering.skips(callee)) && mapOf(lowering, callee.expression, scope, {});
      if (
        map &&
        !optional &&
        callee.name.text === 'forEach' &&
        map.object?.map?.name === 'Map' &&
        map.object.map.value?.type
      )
        return resetValues(lowering, effect, map, scope);
      if (map) return changeMap(lowering, effect, map, scope);
      const { expr } = call(lowering, effect, scope, {}, true);
      return [{ kind: 'const', name: '#call' + temporaries++, expr, loc }];
    }

    /** A callback that only assigns a numeric literal cannot change the set of entries.
     * Model one arbitrary value for each iteration. The loop forgets the field on all aliases. */
    function resetValues(lowering: Lowering, node: ts.CallExpression, map: Typed, scope: Scope): Stmt[] {
      const value = map.object!.map!.value;
      const type = value?.type;
      const [callback] = node.arguments;
      if (
        !type ||
        !methods.classDeclaration(type) ||
        classOf(type, node) ||
        node.arguments.length !== 1 ||
        !callback ||
        !ts.isArrowFunction(callback) ||
        isAsync(callback) ||
        callback.parameters.length !== 1
      )
        return fail(node, 'Expected a Map of class instances and a synchronous callback with one parameter');
      const [parameter] = callback.parameters;
      const body = callback.body;
      const write = ts.isBlock(body)
        ? body.statements.length === 1 &&
          ts.isExpressionStatement(body.statements[0]!) &&
          body.statements[0]!.expression
        : body;
      if (
        !parameter ||
        parameter.initializer ||
        parameter.dotDotDotToken ||
        !ts.isIdentifier(parameter.name) ||
        !write ||
        !ts.isBinaryExpression(write) ||
        write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(write.left) ||
        !ts.isIdentifier(write.left.expression) ||
        write.left.expression.text !== parameter.name.text ||
        !ts.isNumericLiteral(write.right)
      )
        return fail(callback, 'Expected a callback such as item => { item.size = 0; }');
      const key = write.left.name.text;
      if (methods.setter(type, key) || methods.accessor(type, key, true)) return fail(write, 'Expected a plain field');
      const loc = location(node);
      const name = '#remaining' + temporaries++;
      const index: Expr = { kind: 'var', name, loc };
      const zero = integer(0, loc).expr;
      const count: Expr = { kind: 'field', field: mapSize(slot(node)), object: map.expr, loc };
      const each = field('#map iteration ' + name, { sort: 'object', keys: 'number' }, node);
      const expr: Expr = { kind: 'field', object: map.expr, field: each, index, loc };
      const item: Typed = { sort: 'object', object: { type }, expr };
      access(item, key, 'write', write.left, {});
      const declared = use(item, key, write.left);
      if (!isPlain(declared)) return fail(write.left, 'Expected a plain numeric field');
      const assignedValue = assigned(lowering.expression(write.right, scope, {}), declared, write.right);
      const binary = (op: string, right: Expr): Expr => ({ kind: 'binary', op, left: index, right, loc });
      found.numeric = true;
      return [
        { kind: 'let', name, expr: count, loc },
        {
          kind: 'while',
          test: binary('>', zero),
          invariants: [binary('>=', zero)],
          decreases: index,
          inferred: {},
          body: [
            { kind: 'write', object: expr, field: key, value: assignedValue, loc },
            { kind: 'assign', name, expr: binary('-', integer(1, loc).expr), loc },
          ],
          update: [],
          loc,
        },
      ];
    }

    function changeMap(lowering: Lowering, node: ts.CallExpression, map: Typed, scope: Scope, result?: string): Stmt[] {
      const [, root, key] = /^(.+)\.(#?\w+)$/.exec(map.object!.path ?? '') ?? [];
      accesses.push({ root, key: key ?? '#map entries', kind: 'write', element: true });
      context.changesMap = true;
      return mapUpdate(mapUse(lowering, scope, node), node, map, temporaries++, result);
    }

    /** A field update as a value. Save the old element or membership before the write. */
    function update(lowering: Lowering, node: ts.CallExpression, scope: Scope) {
      const callee = node.expression as ts.PropertyAccessExpression;
      if (node.questionDotToken || callee.questionDotToken) return;
      if (callee.name.text === 'pop') {
        const array = callee.expression;
        if (
          node.arguments.length ||
          code ||
          inLoop(node) ||
          hasMethodCall(array) ||
          !refers(lowering, array, scope, {})
        )
          return;
        const target = lowering.expression(array, scope, {});
        if (!inField(target) || target.object?.sequence) return;
        const { owner, key } = target.object!.field!;
        const annotation = methods.fieldTypeNode(owner!, key!);
        const scalar = annotation && storedScalars(annotation, plainSort);
        if (!scalar) return;
        if (moduleWrites(file).properties.has('pop')) fail(array, 'The array method pop may be replaced in this file');
        context.resizes = array;
        accesses.push({
          root: target.object!.path,
          key: 'length',
          kind: 'write',
          array: { field: target.object!.field },
        });
        const name = '#popped' + temporaries++;
        const element = elementSort(scalar);
        const sort = nullableSort(element, { null: false, undefined: true });
        const value: Typed = { sort, expr: { kind: 'var', name, loc: location(node) } };
        return { value, statements: pop(array, target, { name, sort, element }) };
      }
      const map = mapOf(lowering, callee.expression, scope, {});
      if (!map) return;
      const name = '#deleted' + temporaries++;
      const value: Typed = { sort: 'boolean', expr: { kind: 'var', name, loc: location(node) } };
      return { value, statements: changeMap(lowering, node, map, scope, name) };
    }

    /** The result has the values that the fields have at the return, so nothing may change them after they are read. */
    function returnedFields(
      lowering: Lowering,
      node: ts.Expression,
      keys: string[],
      scope: Scope,
    ): Typed[] | undefined {
      if (!refers(lowering, node, scope, {}) || hasMethodCall(node)) return;
      const object = lowering.expression(node, scope, {});
      if (!object.object?.type || object.object.nil) return;
      let place: ts.Node = node;
      while (
        ts.isArrayLiteralExpression(place.parent) ||
        ts.isParenthesizedExpression(place.parent) ||
        ts.isConditionalExpression(place.parent)
      )
        place = place.parent;
      const { parent } = place;
      if (
        !(ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === place)) ||
        hasMethodCall(place) ||
        ts.findAncestor(place, ts.isTryStatement)
      )
        fail(node, 'Put this object in a new array directly in a return, without a call beside it and outside try');
      if (waits || isAsync(method)) {
        const claims = declaration.body!.statements.filter((s) => /^\w*ensures\(/.test(s.getText()));
        const claimed = claims.some((claim) =>
          some(
            claim,
            (at) => ts.isIdentifier(at) && at.text === 'result' && !ts.isParameter(at.parent) && !isLength(at.parent),
          ),
        );
        if (claimed)
          fail(
            node,
            'Other code can change this object before the caller of an async method goes on, so the contract can only use the length of the result',
          );
      }
      return keys.map((key) => {
        const declared = use(object, key, node);
        access(object, key, 'read', node, {});
        return load(object, key, declared, location(node));
      });
    }

    const callbackRecords = new Map<ts.Node, Set<string>>();
    // A private table of predicates supplied as typed constructor arguments.
    // Keep only the callable keys, without assuming that the calls are pure.
    function predicateKeys(key: string) {
      if (
        !isMethod ||
        receiverClass ||
        expanded ||
        part ||
        trusted ||
        isAsync(method) ||
        !ts.isMethodDeclaration(method) ||
        result?.sort !== 'boolean' ||
        method.body?.statements.length !== 2 ||
        !ts.isReturnStatement(method.body.statements[1]!) ||
        method.parameters.some((p) => commentType(p)?.kind !== ts.SyntaxKind.StringKeyword)
      )
        return;
      const source = sources.generated?.get(resolve(file.fileName))?.source;
      const cls = source?.statements.find(
        (n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === type.name,
      );
      const field = cls?.members.find((m) => m.name?.getText() === key);
      if (
        !cls ||
        cls.heritageClauses ||
        !field ||
        !ts.isPropertyDeclaration(field) ||
        !field.type ||
        !ts.isMappedTypeNode(field.type) ||
        field.type.readonlyToken?.kind !== ts.SyntaxKind.ReadonlyKeyword ||
        field.type.nameType ||
        field.type.questionToken ||
        !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Private) ||
        !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Readonly) ||
        field.initializer ||
        ts.getDecorators(field)?.length ||
        ts.getDecorators(cls)?.length ||
        methods.accessor(type, key)
      )
        return;
      const predicate = (n?: ts.TypeNode) =>
        !!n &&
        ts.isFunctionTypeNode(n) &&
        n.type.kind === ts.SyntaxKind.BooleanKeyword &&
        n.parameters.length === 1 &&
        n.parameters[0]!.type?.kind === ts.SyntaxKind.StringKeyword;
      const constraint = field.type.typeParameter.constraint;
      if (!predicate(field.type.type) || !constraint || !ts.isUnionTypeNode(constraint)) return;
      const keys = new Set<string>();
      for (const part of constraint.types) {
        if (!ts.isLiteralTypeNode(part) || !ts.isStringLiteral(part.literal) || part.literal.text === '__proto__')
          return;
        keys.add(part.literal.text);
      }
      const writes = moduleWrites(cls.getSourceFile());
      const stores = writes.stores.get(key);
      const init = stores?.[0];
      if (
        !init ||
        init === 'unseen' ||
        stores!.length !== 1 ||
        !ts.isObjectLiteralExpression(init) ||
        writes.unnamed.length ||
        writes.changesPrototype
      )
        return;
      const ctor = ts.findAncestor(init, ts.isConstructorDeclaration);
      if (
        !ctor ||
        ctor.parent !== cls ||
        ctor.body?.statements.length !== 1 ||
        init.properties.length !== keys.size ||
        !ts.isBinaryExpression(init.parent) ||
        init.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(init.parent.left) ||
        init.parent.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        init.parent.left.name.text !== key ||
        [...keys].some((k) => writes.properties.has(k))
      )
        return;
      for (const member of init.properties) {
        if (!member.name || !ts.isIdentifier(member.name) || !keys.has(member.name.text)) return;
        const value = ts.isShorthandPropertyAssignment(member)
          ? member.name
          : ts.isPropertyAssignment(member)
            ? member.initializer
            : undefined;
        if (
          !value ||
          !ts.isIdentifier(value) ||
          !ctor.parameters.some((p) => p.name.getText() === value.text && predicate(p.type))
        )
          return;
      }
      return keys;
    }

    const forms: ObjectForms = {
      linkedRecords(call) {
        if (!isLinked(call)) return;
        const linked = sources.linked?.(file.fileName, call.expression.text);
        if (linked && typeof linked !== 'string') return linked.target.fn.recordResult;
      },
      known: objects,
      ...(missing && !scalarResult
        ? { result: { missing } }
        : result?.sort === 'object' && { result: reference(result) }),
      nullable: true,
      untyped: !missingInput && !scalarResult && !records.length,
      refers,
      expression,
      statement,
      step: store,
      update,
      returnedFields,
      declare,
      // Those of a class with a base class run after `super(...)`.
      ...(constructs && {
        initializers: (lowering: Lowering) =>
          hasBase(declaration.parent as ts.ClassDeclaration) ? [] : initializers(lowering),
      }),
      ...((part ?? trusted) && {
        instead: () => (part && 'runs' in part ? runOverride(part.runs) : contractEffects()),
      }),
    };
    if (part && ts.getJSDocTags(method).some(notificationTag))
      fail(method, `The contract of ${labelOf(method)}, which a subclass overrides, cannot name a notification`);
    const constants = moduleConstants(declaration.getSourceFile(), checker);
    if (!trusted) refuseFeatures(declaration, checker);
    const locals = { ...noNumbers(), floats: numbers.floats, whole: numbers.whole, folds: numbers.folds };
    const linked = new Set<string>();
    for (const [node, stored] of storedArrays) {
      const { text: key } = node.name;
      const array = load(self, key, use(self, key, node, 'sequence'), self.expr.loc);
      needsValue(type, key, node);
      accesses.push({ root: 'this', key, kind: 'read', type });
      if (linked.has(key)) continue;
      linked.add(key);
      // At entry, both are the length of the array. A getter or an invariant reads that of the field.
      const { loc } = array.expr;
      fn.requires.push({
        kind: 'binary',
        op: '===',
        left: load(array, 'length', use(array, 'length', node), loc).expr,
        right: { kind: 'length', name: stored.record ? arrayInputs(stored.record)[0]!.name : stored.name, loc },
        loc,
      });
    }
    const captured = ({ parts }: Lowering, params: Scope) => {
      for (const [name, current] of rebound) params.set(current, params.get(name)!);
      for (const [node, stored] of storedArrays) {
        const current = rebound.get(stored.name);
        const entry =
          current &&
          ts.findAncestor(
            node,
            (parent) =>
              ts.isCallExpression(parent) &&
              (marker(checker, parent) === 'requires' || !!entryValue(parent, { post: true, inContract: true })),
          );
        parts.set(node, {
          name: current && !entry ? current : stored.name,
          ...(stored.record && { records: { name: stored.name, sort: stored.record.sort, array: true } }),
        });
      }
    };
    const again = lowerOnce(
      { declaration, policy, returnsVoid, preconditions: 0, methods: forms, fn, objects: graphics, captured },
      {
        signatures: new Map(),
        checker,
        libs: sources.libs(),
        constants,
        functions: new Map(),
        predicates: new Map(),
        projected: false,
      },
      locals,
    );
    if (again) throw new Again();
    if (packageRead && (accesses.length || heap.length || globals.length))
      fail(method, 'A method or getter from a package can change object state');
    if (dictionaryCopy) {
      const observes = (e: Expr): boolean =>
        e.kind === 'field' || e.kind === 'call' || e.kind === 'external' || children(e).some(observes);
      if (globals.length || fn.ensures.some(({ expr }) => observes(expr)))
        fail(method, 'A dictionary copy can visit inherited entries and change object state');
    }
    if (fn.standaloneEffect && (expanded || part || trusted))
      fail(method, `A method that ${fn.standaloneEffect} must be checked on its own`);
    if (listeners && (accesses.length || heap.length || globals.length))
      fail(method, 'A listener can change object state');
    if (callbackRecords.size && (!fn.standaloneEffect || accesses.length || heap.length || globals.length))
      fail(method, 'A predicate supplied to a constructor can change object state');

    const ranged = (e: Expr): boolean => ('name' in e && kept.has(String(e.name))) || children(e).some(ranged);
    if (kept.size && fn.requires.some(ranged))
      fail(
        method,
        'This constructor keeps an array whose element type has a range, which is supported only if the type also has null',
      );
    // Start with a rebindable reference, including on paths that skip the reset.
    for (const [name, current] of rebound)
      fn.body.unshift({ kind: 'let', name: current, expr: { kind: 'array', name, loc: fn.loc }, loc: fn.loc });
    for (const [local, id] of locals.names) numbers.names.set(local, id);
    const slots = ts.getJSDocTags(method).filter(({ tagName }) => tagName.text === 'preserves');
    if (
      trusted &&
      slots.some(({ comment }) =>
        permittedPaths(String(comment)).some((path) => permissionOf(method, 'writes')?.includes(path)),
      )
    )
      fail(method, 'A @trusted method cannot both write and preserve the same field');
    if (slots.length) fn.preserves = slots.flatMap(({ comment }) => permittedPaths(String(comment)).map(preserved));
    if (constructs) fn.body.push({ kind: 'return', expr: self.expr, loc: location(declaration) });
    // The end of a method returns undefined.
    if (missing?.undefined)
      fn.body.push({
        kind: 'return',
        expr: scalarResult
          ? narrowTo(nothing(undefined, fn.loc), result!.sort).expr
          : { kind: 'literal', value: 1n, loc: fn.loc },
        loc: fn.loc,
      });
    if (
      !expanded &&
      !constructs &&
      !methods.invariants(type).length &&
      !ts.getJSDocTags(method).some((tag) => ['requires', 'ensures'].includes(tag.tagName.text))
    )
      fail(method, 'Expected a method postcondition');
    // The two files must agree on the numeric types.
    for (const param of method.parameters) {
      const refinement = annotated(method, param)?.declared?.refinement;
      if (refinement && params.find(({ name }) => name === param.name.getText())?.refinement !== refinement)
        fail(param, 'Expected the declared numeric type');
    }
    if (result?.refinement && !fn.ensures.some(({ refinement }) => refinement === result.refinement))
      fail(method, 'Expected the declared numeric type');
    return entry;
  }

  const [className, part, instance] = name.split('.') as [string, string, string?];
  if (instance !== undefined && (part !== 'prototype' || !/^[$\w]+$/.test(instance)))
    throw new Error('Expected a plain instance method name');
  const methodName = instance ?? part;
  const type = { file: source, name: className };
  function rootDeclaration() {
    if (!methodName) return methods.helper(type);
    const cls = source.statements.find(
      (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === className,
    );
    if (!cls) throw new Error('No class ' + className);
    stable(cls);

    const [, kind, key] = /^([gs]et)\$(\w+)$/.exec(methodName) ?? [];
    const accessor = cls.members.find(
      (m): m is ts.AccessorDeclaration =>
        (kind === 'get' ? ts.isGetAccessorDeclaration(m) : ts.isSetAccessorDeclaration(m)) && m.name?.getText() === key,
    );
    if (accessor?.modifiers?.some((m) => m.kind !== ts.SyntaxKind.StaticKeyword))
      fail(accessor, 'Unsupported accessor modifier');
    if (accessor && isStaticMember(accessor)) {
      if (some(accessor, (n) => n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword))
        fail(accessor, 'A static accessor using this or super is unsupported');
      if (
        cls.members.some(
          (m) =>
            m !== accessor &&
            m.name &&
            (ts.isComputedPropertyName(m.name) ||
              (memberKey(m.name) === key && (!ts.isAccessor(m) || m.kind === accessor.kind || !isStaticMember(m)))),
        )
      )
        fail(accessor, 'Duplicate or potentially shadowed static accessor');
    }
    if (accessor) methods.checkMember(cls, accessor, cls, true);
    const member =
      accessor ??
      (methodName === 'constructor'
        ? methods.creator(type, false)
        : instance
          ? methods.method(type, methodName)
          : (methods.staticMethod(type, methodName) ?? methods.method(type, methodName)));
    if (ts.isConstructorDeclaration(member)) rejectLostType(member);
    return member;
  }
  const member = rootDeclaration();
  methods.checking = ts.isClassElement(member) ? member : undefined;
  const root = base ?? member;
  const checked = lowerCallable(
    type,
    root,
    false,
    undefined,
    undefined,
    undefined,
    base && { runs: member as Overridable },
  ).fn;
  if (context.indexedCell && context.fixedCell)
    fail(context.indexedCell, 'Use only variable indices or only fixed indices to read array fields in one method');
  if (replaced.size && context.readsCell)
    fail(context.readsCell, 'Array elements in a method that stores a reference are unsupported');
  // A number that is stored in the field would leave it null.
  for (const [key, node] of absent)
    if (heap.some(({ name: other }) => other === key))
      fail(node, 'The field ' + key + ' is null here but a number elsewhere');
  for (const [key, node] of keptFields)
    if (heap.some(({ name: other }) => other.replace(/^#\w+\./, '').split('.')[0] === key))
      fail(
        node,
        undefinedFields.has(key)
          ? `The field ${key} can be undefined because its constructor argument was omitted`
          : `The array in the field ${key} is unknown after the constructor, and the check uses it`,
      );
  // Other code can store another object there during an `await`.
  if (context.waiting) for (const { name: key, sort } of heap) if (sort === 'object') replaced.add(key);
  for (const { method, fn, part } of lowered)
    if (!part || 'runs' in part) checkAccess(method, accessed.get(fn)!, replaced, part?.runs);
  refuseStaleReads(pages);
  // The replacement can throw after it has changed the field.
  if (
    lowered.some(({ fn }) => fn.trusted && fn.expanded) &&
    lowered.some(({ copy, fn }) => !fn.trusted && some(copy.body!, ts.isTryStatement))
  )
    fail(root, 'A call to a @trusted method that may throw is unsupported with try');
  if (context.notified && lowered.some(({ copy }) => some(copy.body!, ts.isTryStatement)))
    fail(context.notified, 'A notification that the application can replace is unsupported with try');
  const written = new Set(lowered.flatMap(({ file }) => [...moduleWrites(file).properties]));
  const elsewhere = sources.replacedNames?.(root.getSourceFile().fileName);
  // An assignment cannot replace an accessor such as the size of a set.
  const isKept = (d: ts.Declaration) =>
    !builtIn(d) || ((ts.isPropertySignature(d) || ts.isAccessor(d)) && !elsewhere!.get(d.name.getText()));
  for (const { copy, part, fn, file } of lowered) {
    // Only the contract of such a method was lowered.
    const read =
      part || fn.trusted
        ? copy.body!.statements.filter((node) => /^\w*(?:requires|ensures)\(/.test(node.getText()))
        : [copy];
    for (const node of read) {
      standardCalls(node, written, own);
      if (elsewhere) standardCalls(node, elsewhere, own, 'by code that is not checked');
      const used = elsewhere && builtinUse(node, sources.read(file).checker, new Set(), elsewhere, isKept);
      if (used) fail(used, `${used.getText()} may be replaced: code that is not checked writes to this name`);
    }
    if (listTextCalls.some((name) => written.has(name)) && readsListText(fn)) fail(copy, textReplacedHere);
    if (elsewhere && listTextCalls.some((name) => elsewhere.has(name)) && readsListText(fn))
      fail(copy, 'The text of an array may be replaced: code that is not checked writes to join or toString');
  }
  const used = accessed.get(checked)!;
  // The two lowerings are independent. A summary is usable only if it covers the accesses
  // recorded here by the ordinary body checker, including writes that restore the old value.
  if (sources.frames && !base && ts.isMethodDeclaration(root) && !checked.trusted) {
    const observed: Frame = { reads: [], writes: [] };
    if (
      used.every(
        ({ root: path, element: cell, array }) =>
          path && !path.includes('.') && !path.startsWith('#') && !cell && !array,
      )
    ) {
      for (const { root: path, key, kind } of used)
        observed[kind === 'read' ? 'reads' : 'writes'].push(path + '.' + key);
      checked.fieldEffects = observed;
    }
  }
  // An object that is not one of a class can be an array.
  const setsLength = used.some(({ key, kind, type }) => kind === 'write' && sizesArray(key, type));
  const others = unknownObjects(used, root);
  if (others.length) checked.others = others;
  const bodies = lowered.filter(({ copy }) => copy.name?.getText() !== invariantMethod);
  const usesObjects = bodies.some(
    ({ fn, copy, part }) =>
      !!part ||
      globals.length ||
      fn.sort === 'object' ||
      fn.params.some(({ name, sort }) => sort === 'object' && name !== 'this') ||
      copy.parameters.some(
        (p) => !!p.initializer && some(p.initializer, (n) => n.kind === ts.SyntaxKind.ThisKeyword),
      ) ||
      some(copy.body!, ({ kind }) =>
        [ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.SuperKeyword, ts.SyntaxKind.NullKeyword].includes(kind),
      ),
  );
  if (!usesObjects) {
    // The method is an ordinary function.
    delete checked.heap;
    delete checked.invariants;
    delete checked.others;
    delete checked.globals;
    delete checked.preserves;
    checked.params = checked.params.filter(({ sort }) => sort !== 'object');
  } else if (
    (context.storesCell || context.resizes || setsLength) &&
    bodies.some(({ fn }) => fn.params.some(({ sort }) => isArray(sort)))
  )
    // A readonly array can be the array of a field.
    fail(
      context.storesCell ?? context.resizes ?? root,
      'A write to an array is unsupported in a method with a readonly array',
    );
  if (context.sized && context.changesMap)
    fail(
      context.sized,
      `${context.sized.getText()} can be the size of a map in a field. Declare the type of the object as a class or a map`,
    );
  // The parameter is a value here, and it can be the map of a field.
  if (context.changesMap && bodies.some(({ fn }) => fn.params.some(({ sort }) => isCollection(sort))))
    fail(
      root,
      'A map in a field is unsupported in a method with a Map or a Set as a parameter, because both can be the same object. Use the field in a method without this parameter',
    );
  if (context.readsCell && context.unknownCells)
    fail(context.readsCell, 'An element of an array is read here, but the method ' + context.unknownCells);
  if (context.scansInstances && (context.resizes || setsLength))
    fail(context.resizes ?? root, 'Changing array lengths during a scan of class instances is unsupported');
  // Whether an element with a fixed index is there was checked with the length at entry.
  if (context.fixedCell && (context.resizes || setsLength))
    fail(
      context.fixedCell,
      'An element at a constant index is read or written here, and the method changes the length of an array. State a limit of the length in @requires, such as >= 2 instead of === 2',
    );
  const change = used.find(({ root: path, kind }) => kind === 'write' && path !== fresh && !isMade(path));
  if (context.optionalTuple && (change || context.notified))
    fail(context.optionalTuple, 'An optional tuple field needs a method without writes');
  // No object that exists before the call is the one that a constructor makes.
  const made = ts.isConstructorDeclaration(root) ? ['this', fresh] : [fresh];
  if (
    optionalReceivers.size &&
    (context.notified ||
      used.some(({ key, kind }) => kind === 'write' && (key === 'any field' || optionalReceivers.has(key))))
  )
    fail(root, 'A method that calls an optional receiver must leave the receiver field unchanged');
  const shared = used.find((access) => {
    const { root: path, key, kind, element } = access;
    if (kind !== 'write' || made.includes(path ?? '')) return false;
    const field = element ? 'size' : key;
    if (recordUpdates.has(access)) return heap.some((f) => f.name === key) || !!others.length;
    return stableKeys.has(field) || (scalarKeys.has(field) && !resets.has(access));
  });
  if (shared)
    fail(
      root,
      `${labelOf(root)} changes ${shared.root ?? 'an object'}.${shared.key} and reads an array of objects with ${shared.element ? 'size' : shared.key}. The changed object can be in the array, or be the array, so this is unsupported`,
    );
  if (context.notified && stableKeys.size)
    fail(context.notified, 'A notification that the application can replace is unsupported with an array of objects');
  const getter = ts.isGetAccessorDeclaration(root);
  if (change && !base && (getter || ts.isMethodDeclaration(root)) && !permissionOf(root, 'writes'))
    checked.unlisted = `${labelOf(root)} changes ${change.root ?? 'an object'}.${change.key}, and a subclass overrides it. ${getter ? 'A getter that a subclass overrides cannot change a field' : 'List what it changes in @writes'}`;
  if (base) checked.overrides = proofKey(member);
  if (context.waiting) {
    if (
      absent.size ||
      lowered.some(({ views }) => views.views.size) ||
      // Array lengths are heap fields, but a fixed index can rely on a precondition invalidated by a wait.
      context.nonArrayLength ||
      heap.some((f) => !isMapSlot(f.name) && (f.keys || isHidden(f.name) || /^\d+$/.test(f.name)))
    )
      fail(
        context.waiting,
        'An async method can use fields with numbers, bigints, booleans, strings, maps, sets or objects of classes. Reading an array element, a field with the name length on a non-array, and a field without a type that a precondition says is null, are unsupported there',
      );
  }
  if (found.loop || context.waiting) {
    // At the end the engine knows the parameters and the objects that were read from fields as they were at
    // entry, but not every object that an iteration reached. So a loop cannot break an invariant of those. During an
    // `await`, any field with an object can get another one.
    const stored = new Set(used.flatMap(({ key, kind }) => (kind === 'write' ? key : [])));
    // `n.kind` says whether `n` is null. A name with a `#` is a private field, or a hidden field of an array, which
    // changes only together with its length.
    const visible = (key: string) => [key.replace('.kind', ''), ...(key.startsWith('#') ? ['length'] : [])];
    const relevant = new Set(invariants.flatMap(({ expr }) => fieldsRead(expr).flatMap(visible)));
    if (context.waiting) for (const key of replaced) stored.add(key);
    const fixed = (path?: string) =>
      !path?.startsWith(local) && path?.split('.').every((key, i) => !i || !stored.has(key));
    if (used.some(({ root: path, key, kind }) => kind === 'write' && relevant.has(key) && !fixed(path)))
      fail(
        root,
        'A write that can break the invariant of another object is unsupported in a method with a loop or an await',
      );
  }
  const accesses = new FieldUsage();
  for (const { root: path, key, kind } of used)
    // Nobody else has the object yet. A path from it can lead to another one.
    if (path === fresh) continue;
    else if (path && !path.startsWith('#')) accesses.add(path, key, kind);
    else accesses.unsupported();
  const functions = bodies.map(({ fn }) => fn);
  if (context.selfCall) {
    if (
      !checked.decreases ||
      bodies.length !== 1 ||
      !isScalar(checked.sort) ||
      checked.fields ||
      checked.arrayResult ||
      checked.recordResult ||
      checked.records ||
      checked.functions ||
      checked.params.slice(1).some((p) => !isScalar(p.sort))
    )
      fail(context.selfCall, 'A recursive method needs a measure, scalar arguments and a scalar result');
    // Connect the induction hypothesis to this proof. The engine forgets writes
    // in the copied body and checks the rank before using its postconditions.
    functions.push({
      ...checked,
      name: proofKey(root) + ' (body)',
      expanded: true,
      recursive: true,
      relies: [proofKey(root)],
    });
  }
  const texts = lowered.map(({ method }) => {
    let text = method.getFullText();
    // The name of a class in the type of a parameter or result means that class, also if a library has the name.
    for (const node of [...method.parameters.map((param) => commentType(param)), commentReturnType(method)])
      if (node)
        some(node, (at) => {
          const known = ts.isTypeNode(at) && !jsdocNumericName(at) && namedType(at);
          if (known && !known.element && !known.generic && methods.classDeclaration(known)) {
            const start = at.getStart() - method.getFullStart();
            text = text.slice(0, start) + 'C'.padEnd(at.getWidth()) + text.slice(start + at.getWidth());
          }
          return false;
        });
    return ts.isFunctionDeclaration(method) ? text : `class C {${text}}`;
  });
  return {
    declaration: member,
    key: proofKey(member, base),
    proofs: lowered.flatMap(({ method, part }) =>
      part && 'overrides' in part
        ? [method, ...part.overrides].map((node) => resolve(node.getSourceFile().fileName))
        : [],
    ),
    texts: [...texts, ...[...elementTypes].map((type) => `/** @type {${type}} */`)],
    functions,
    ...(graphicsInputs.size && { graphics: graphicsInputs }),
    contractHelpers,
    linkedFunctions,
    callees: [...bodies.map(({ method }) => method), ...(context.selfCall ? [root] : []), ...expandedGetters],
    returnsVoid: ts.isConstructorDeclaration(root) || isVoid(root),
    accesses,
  };
}

/** The paths in a tag such as `@writes this.x, other.y`, or in `@writes none`. */
export const permittedPaths = (comment: string) =>
  comment.trim() === 'none' ? [] : comment.split(',').map((path) => path.trim());

/** The paths in `@reads` or `@writes`, or undefined without the tag. */
function permissionOf(method: Callable, kind: 'reads' | 'writes') {
  const tag = ts.getJSDocTags(method).find(({ tagName }) => tagName.text === kind);
  return tag && permittedPaths(String(tag.comment));
}

/** The text of each clause of a method. */
const clausesOf = (method: Callable, kind: 'requires' | 'ensures') =>
  ts.getJSDocTags(method).flatMap(({ tagName, comment }) => (tagName.text === kind ? String(comment).trim() : []));

/**
 * Check `@reads` and `@writes` against the paths that a body and its callees use. The accesses can be those of an
 * `override`, for which a method without `@writes` allows no write.
 */
function checkAccess(method: Callable, accesses: Access[], replaced: ReadonlySet<string>, override?: Overridable) {
  for (const kind of ['read', 'write'] as const) {
    const allowed = permissionOf(method, `${kind}s`) ?? (override && kind === 'write' ? [] : undefined);
    if (!allowed) continue;
    for (const { root, key, kind: used, element } of accesses) {
      // Nobody else has the object of a constructor yet, and no caller had one that the method made.
      if (used !== kind || root === fresh || isMade(root)) continue;
      const [first, ...steps] = root?.split('.') ?? [];
      if (!first || first.startsWith('#') || [...steps, ...(element ? [key] : [])].some((step) => replaced.has(step)))
        fail(method, `Cannot name the object in a ${kind} of ${key}`);
      if (override && !allowed.includes(root + '.' + key))
        fail(
          override,
          `${labelOf(override)} overrides ${labelOf(method)}, but ${kind}s ${root}.${key}${ts.isGetAccessorDeclaration(override) ? '. A getter that overrides another one cannot change a field' : `, which is not in the @${kind}s of ${labelOf(method)}`}`,
        );
      if (!allowed.includes(root + '.' + key))
        fail(method, `Undeclared ${kind} of ${root}.${key} in ${method.name!.getText()}`);
    }
  }
}

/** The key that an access reads. */
function readKey(node: ts.AccessExpression) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const index = node.argumentExpression;
  return ts.isNumericLiteral(index) || ts.isStringLiteralLike(index) ? index.text : anyIndex;
}

/** Whether an access reads a global object, as `Math.max` does. */
function ofGlobal(node: ts.Node): boolean {
  if (isAccess(node) || wrapper(node)) return ofGlobal(node.expression);
  return ts.isIdentifier(node) && isGlobal(node);
}

/** The fields from `this` to the value of an expression, as `child` and `x` for `this.child.x`. */
function fieldPath(node: ts.Node): string[] | undefined {
  if (wrapper(node)) return fieldPath(node.expression);
  if (node.kind === ts.SyntaxKind.ThisKeyword) return [];
  const path = isAccess(node) && fieldPath(node.expression);
  return path ? [...path, readKey(node)] : undefined;
}

/** The class that contains the call `super.m()` in the method, or undefined for any other call. */
const superUser = (callee: ts.PropertyAccessExpression, method: Callable) =>
  callee.expression.kind === ts.SyntaxKind.SuperKeyword ? (method.parent as ts.ClassDeclaration) : undefined;

const isEmptyArray = (node: ts.Expression) => ts.isArrayLiteralExpression(node) && !node.elements.length;

/** The constants of a copy of the file, as in a function. Any other name stays unknown. */
function moduleConstants(source: ts.SourceFile, checker: ts.TypeChecker) {
  const constants: Constants = new Set();
  for (const node of source.statements) if (ts.isVariableStatement(node)) constant(node, checker, constants, () => {});
  return constants;
}

/** Whether a declaration is `let x;`. */
const isOpen = (node: ts.VariableDeclaration) =>
  !node.initializer && !!(node.parent.flags & ts.NodeFlags.Let) && !commentType(node);

/** Whether the statements assign to the name. */
const assigns = (body: ts.Node, name: string) =>
  some(
    body,
    (node) =>
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        node.left.getText() === name) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operand.getText() === name),
  );

/**
 * `widths` has the lengths that the preconditions state, by the path of the array, as in `this.elements.length === 16`,
 * and the values that they state of parameters, as in `offset === 0`. `bounds` has the upper bounds of fields by their
 * text, as in `this.count <= 2`.
 */
function statedSizes({ body }: Callable, checker: ts.TypeChecker) {
  const widths = new Map<string, number>();
  const bounds = new Map<string, number>();
  for (const node of body!.statements) {
    const call = ts.isExpressionStatement(node) ? node.expression : undefined;
    if (!call || !ts.isCallExpression(call) || marker(checker, call) !== 'requires') break;
    const clause = call.arguments[0];
    if (!clause || !ts.isBinaryExpression(clause) || !ts.isNumericLiteral(clause.right)) continue;
    const { left, operatorToken, right } = clause;
    const value = Number(right.text);
    if (operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken) bounds.set(left.getText(), value);
    if (operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) continue;
    if (ts.isIdentifier(left) && /^\d+$/.test(right.text) && !assigns(body!, left.text)) widths.set(left.text, value);
    if (ts.isPropertyAccessExpression(left) && left.name.text === 'length')
      // The path of an element has its index as a name.
      widths.set(left.expression.getText().replaceAll(/\[\s*(\d+)\s*\]/g, '.$1'), value);
  }
  return { widths, bounds };
}
