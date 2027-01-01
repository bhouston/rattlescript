import { builtIn } from './extensions.js';
import ts from 'typescript';
import { providerCall } from './module-provider.js';
import type {
  ArraySort,
  ExternalMethod,
  TrustedDeclaration,
  Expr,
  Kind,
  Location,
  Fn,
  Nullable,
  Param,
  Groups,
  Place,
  Presence,
  Scalar,
  Shape,
  Sort,
  Stmt,
  When,
} from '@verifyscript/ir';
import {
  arrayName,
  collectionParts,
  declaredName,
  elementSort,
  isArray,
  isCollection,
  isGeneric,
  isNullable,
  presenceOf,
  arrayIn,
  sortParts,
  numericRefinement,
  whenObject,
  whenThere,
} from '@verifyscript/ir';
import {
  allOfOneKind,
  arrayKinds,
  arrayType,
  declared,
  generic,
  allKinds,
  canBeFalse,
  isAny,
  literalValues,
  nilOf,
  hasDate,
  isDate,
  hasError,
  scalarUnion,
  primitive,
  refuseCastResult,
  refuseFalsy,
  reliedOn,
  scalarAnnotation,
  type Policy,
} from './declared-sorts.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile, type Libraries } from './library.js';
import type { Scope } from './loop-inference.js';
import { implementation, resolveSymbol, valueSymbol, type CheckedFunction, type Constants } from './module-scope.js';
import { canBe, checked, onlyIf, present, wherePresent } from './tagged-unions.js';
import { isAccess, unwrap } from './module-writes.js';
import { type filledRecord, bindings, parameterKey, presentType } from './records.js';
import { booleanOrLiterals, numberOrString, listedValues } from './string-tokens.js';
import { convert as convertScalar, truth, type ObjectType, type Typed } from './scalar.js';
import { parameterType } from './signature-types.js';
import { refinement } from './syntax.js';
import { fail, location } from './unsupported.js';
import { isAsync, resultAnnotation } from './lower-await.js';
import { thisUnsupported } from './unsupported-styles.js';
import { isVoidZero } from './scopes.js';

/**
 * What surrounds an expression, which decides what the expression may contain. A nested expression
 * gets a new value, so it cannot change what the expressions after it may contain.
 */
export interface Mode {
  /** In a contract, a loop annotation, a loop test, a ghost or the arguments of a lemma. Nothing with an effect may run. */
  readonly inContract?: boolean;
  /** In `assert(...)`. Unlike a contract, it can call a verified function. */
  readonly inAssertion?: boolean;
  /** In the test of a loop. It changes nothing, but it runs. So it can call functions, and nothing proof-only is allowed. */
  readonly loopTest?: boolean;
  /** Evaluated for every index of a range or an array. */
  readonly quantified?: boolean;
  /** In an inline array callback. Only pure expressions are admitted. */
  readonly inCallback?: boolean;
  /** The values of the callback locals declared so far. */
  readonly callbackLocals?: ReadonlyMap<ts.Symbol, Typed>;
  /** Every callback local, including those that are not declared yet. */
  readonly callbackDeclared?: ReadonlySet<ts.Symbol>;
  /** In a postcondition, where `old` has a meaning. */
  readonly post?: boolean;
  /** Fields have their values at entry, as in `old(...)`. */
  readonly entry?: boolean;
}

export const executable: Mode = {};
export const contract: Mode = { inContract: true };
export const postcondition: Mode = { inContract: true, post: true };
export const assertion: Mode = { inAssertion: true };
export const loopTest: Mode = { inContract: true, loopTest: true };

/** What the statement or expression directly around an expression does with its value. */
export interface Use {
  /** A standalone statement, which may call a lemma. */
  lemma?: boolean;
  /** A standalone statement, which drops the result. */
  statement?: boolean;
  /** The const that a record result is bound to. */
  bind?: string;
  /** An array result is bound to a const or returned. */
  array?: boolean;
  /** Only whether the value is true matters. */
  condition?: boolean;
  /** The position of the object that `find` gives, or -1. */
  position?: boolean;
}

/**
 * Whether an expression names an array, a Map, a Set or a record that is always there. It equals neither null nor
 * undefined, and it is true as a condition. With `condition`, a record needs a type that no false value has.
 */
export function neverMissing(lowering: Lowering, node: ts.Expression, scope: Scope, condition = false): boolean {
  if (ts.isParenthesizedExpression(node)) return neverMissing(lowering, node.expression, scope, condition);
  if (!ts.isIdentifier(node)) return false;
  const { checker, recordParams } = lowering;
  const nil = nilOf(checker.getTypeAtLocation(node));
  if (nil.null || nil.undefined || lowering.missing(node)) return false;
  const sort = scope.get(lowering.nameOf(node));
  if (isArray(sort) || isCollection(sort)) return true;
  const symbol = checker.getSymbolAtLocation(node)!;
  const path = recordParams.get(symbol);
  if (!path || path.array) return !!path;
  // The checker can have narrowed the type here. An element can be outside its array.
  const type = checker.getTypeOfSymbol(symbol);
  const missing = nilOf(type);
  if (path.nil || path.optional || path.when || path.index || missing.null || missing.undefined) return false;
  return typeof path.sort !== 'string' && !(condition && canBeFalse(type, checker));
}

/** Evaluate a value that `body` uses several times once. */
export function once(lowering: Lowering, value: Typed, body: (value: Typed) => Typed): Typed {
  const { kind, loc } = value.expr;
  // A name or a literal has nothing to evaluate, and gives the same formula as `some`.
  if (kind === 'literal' || (kind === 'var' && !value.expr.guard)) return body(value);
  const name = lowering.freshCallbackBinding();
  const result = body({ sort: value.sort, expr: { kind: 'var', loc, name } });
  return { ...result, expr: { kind: 'binding', loc, name, value: value.expr, body: result.expr } };
}

/** Whether an expression is `void 0` or the global undefined, which has no declaration. */
export const isUndefined = (lowering: Lowering, node: ts.Expression, scope: Scope): boolean =>
  ts.isParenthesizedExpression(node)
    ? isUndefined(lowering, node.expression, scope)
    : isVoidZero(node) ||
      (ts.isIdentifier(node) &&
        node.text === 'undefined' &&
        !lowering.checker.getSymbolAtLocation(node)?.declarations?.length &&
        !scope.has('#undefined'));

/** Whether a call stands for a clause in a comment or a .vts file, which runs no code. */
export const generated = (call: ts.CallExpression) => call.expression.getText().startsWith('__verifyscript_');

/** The types of the platform whose fields are plain data. Reading them runs no code. */
const plain = new Set(['Array', 'ReadonlyArray', 'String', 'Math', 'NumberConstructor']);

/** Whether reading a property can run a getter. A declaration file does not say, as for the `size` of a `Set`. */
function isGetter(name: ts.Node, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol || symbol.flags & ts.SymbolFlags.Accessor) return true;
  return !!symbol.declarations?.some(
    ({ parent }) =>
      parent.getSourceFile().isDeclarationFile &&
      !(ts.isInterfaceDeclaration(parent) && plain.has(parent.name.text) && platformFile(parent.getSourceFile())),
  );
}

/**
 * The kinds of an expression. The type of `xs[i] ?? ''` leaves out the string if that of `xs[i]` leaves out undefined.
 */
function kindsOf(node: ts.Expression, checker: ts.TypeChecker): Kind[] | undefined {
  const value = unwrap(node);
  const all = allKinds(checker.getTypeAtLocation(node));
  if (!ts.isBinaryExpression(value) || value.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return all;
  const other = kindsOf(value.right, checker);
  return all && other && [...new Set([...all, ...other])];
}

/** Whether a call runs in a node, outside the statements in it. Each step of `for...of` calls an iterator. */
export function hasCall(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) return !(ts.isCallExpression(node) && generated(node));
  if (ts.isForOfStatement(node) || ts.isObjectBindingPattern(node) || ts.isTaggedTemplateExpression(node)) return true;
  // A Proxy can run code or throw.
  if (node.kind === ts.SyntaxKind.InstanceOfKeyword) return true;
  if (ts.isPropertyAccessExpression(node) && isGetter(node.name, checker)) return true;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    if (isGetter(node.argumentExpression, checker)) return true;
  return !!ts.forEachChild(node, (child) => !ts.isStatement(child) && hasCall(child, checker));
}

export type DestructuredParameter = ts.ParameterDeclaration & { name: ts.BindingPattern };

/** Whether a parameter of a function is an object or tuple pattern. */
export const isDestructured = (param: ts.ParameterDeclaration): param is DestructuredParameter =>
  !ts.isIdentifier(param.name) &&
  ts.isFunctionLike(param.parent) &&
  (!ts.isClassElement(param.parent) || (ts.isMethodDeclaration(param.parent) && ts.isObjectBindingPattern(param.name)));

/** The name of a parameter. One of a function can have a default, be optional or be a rest parameter. */
export function parameterName(param: ts.ParameterDeclaration, defaults = false) {
  if (!ts.isIdentifier(param.name))
    fail(param, 'Only top-level functions can destructure object and tuple parameters. Name the parameter');
  if (param.name.text === 'this') fail(param, thisUnsupported);
  if (((param.dotDotDotToken || param.questionToken || param.initializer) && !defaults) || param.modifiers?.length) {
    return fail(param, 'Only simple required parameters are supported');
  }
  return param.name;
}

/** The forms that only a method has, because they use objects. The others are lowered as in a function. */
export interface ObjectForms {
  /** A verified module function that returns a fresh array of records. */
  linkedRecords?(call: ts.CallExpression): Fn['recordResult'];
  /** The parameters and locals that are references, by IR name. */
  known: Map<string, ObjectType>;
  result?: ObjectType;
  /** Whether a parameter can be undefined. */
  nullable: boolean;
  /** A parameter without a type counts as a number, as in a method that takes and returns no missing scalar. */
  untyped?: boolean;
  /** Whether an expression is `this`, a reference, or read from or called on one. It lowers nothing. */
  refers(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): boolean;
  /** Both return undefined for the forms that a function has too. */
  expression(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, use: Use): Typed | undefined;
  statement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined;
  /** The write of a numeric field update used as an index. */
  step?(lowering: Lowering, node: ts.PostfixUnaryExpression, scope: Scope): Stmt[] | undefined;
  /** For a call that changes a map and gives a value: the value, and the statements that run before it is read. */
  update?(lowering: Lowering, node: ts.CallExpression, scope: Scope): { value: Typed; statements: Stmt[] } | undefined;
  /** The fields that an object has where the method returns it, or undefined for anything else. */
  returnedFields?(lowering: Lowering, node: ts.Expression, keys: string[], scope: Scope): Typed[] | undefined;
  /** The first assignment to `let x;`, which the block declares. */
  declare?(lowering: Lowering, node: ts.BinaryExpression, scope: Scope, block: ts.Node): Stmt[] | undefined;
  /** The field initializers that run before the body of a constructor. */
  initializers?(lowering: Lowering): Stmt[];
  /** A check of the lowered body. */
  finished?(lowering: Lowering): void;
  /** What runs in place of the body, if only the contract of the method matters. */
  instead?(lowering: Lowering): Stmt[];
}

// Signatures are keyed by the name that functionNames gives each function.
/** What a function can change: only the drawing state of a canvas, or every field of the page. See `forgetPage`. */
export type PageChange = 'state' | 'page';

export interface Signature {
  /** Read this Map at exit for the postcondition. */
  changedMap?: string;
  /** A warning or error factory supplies an opaque call. */
  notification?: boolean;
  opaqueAsync?: Map<ts.Statement, ts.Expression | undefined>;
  /** The result can depend on data on the function itself, outside the arguments. */
  readsFunctionFields?: boolean;
  filled?: ReturnType<typeof filledRecord>;
  dynamicConstruction?: ts.ReturnStatement;
  constructorStore?: { store: ts.ExpressionStatement; left: ts.Identifier; reads: ts.Identifier[] };
  /** The global queue to which a strict function only appends its native arguments object. */
  nativeQueuePush?: string;
  /** Present only when the result is an opaque JSX element or null. */
  jsxFactory?: string;
  /** A browser result only reveals its status or whether it is null. */
  browserResult?: 'Response' | 'HTMLElement';
  /** A string or number beside a single array type. */
  scalarOrArray?: { sort: ArraySort; kinds: string };
  policy: Policy;
  returnsVoid: boolean;
  /** Set for a function with a parameter of type `never`. No value has the type, so nothing can call it, and it is not checked. */
  uncallable?: true;
  /** A lookup that can run a getter with unknown effects. Its result can be checked only in isolation. */
  indexedRead?: ts.ElementAccessExpression;
  /** An interface setter whose effects cannot be exposed to a caller. */
  setterWrite?: ts.ExpressionStatement;
  // Set for a function of a package, whose declaration has a contract and no code, and for one with `@trusted`.
  trusted?: TrustedDeclaration;
  preconditions: number;
  declaration: CheckedFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration;
  /** Set for a method that is lowered from its class. */
  methods?: ObjectForms;
  fn: Fn;
  // Library parameters retain their original names here, even though the
  // solver sees only the individual scalar fields.
  objects: Libraries;
  /** What a call changes of the page and of the drawing state of a canvas. Known once the function is lowered. */
  changes?: PageChange;
  /** For a function inside another one: gives what it reads of the function around it a name among its parameters. */
  captured?: (lowering: Lowering, params: Scope) => void;
}

/** What the report needs. A method lowered from its class has no function declaration. */
export type CheckedSignature = Omit<Signature, 'declaration'>;

export function convert(value: Typed, sort: Sort, node: ts.Node): Expr {
  return convertScalar(value, sort, node, fail);
}

export const nothing = (value: null | undefined, loc: Location): Typed => ({
  sort: value === null ? 'null' : 'undefined',
  expr: { kind: 'literal', loc, value },
});

/** The value with a sort that admits less. The engine has to prove that the value is one of the sort. */
export function narrowTo(value: Typed, sort: Sort, message?: string): Typed {
  if (sort === value.sort) return value;
  const { loc } = value.expr;
  return {
    sort,
    expr: { kind: 'convert', target: sort as Nullable, operand: value.expr, loc, ...(message && { message }) },
  };
}

export function declaredFunction(symbol: ts.Symbol | undefined, functions: Map<ts.Declaration, string>) {
  const found = symbol?.declarations?.flatMap((d) => (implementation(d) ? [] : (functions.get(d) ?? [])));
  // Scripts share one scope, so a name can have a function in each. Which one runs depends on their order.
  return found?.length === 1 ? found[0] : undefined;
}

/** A record parameter or a part of one. In an array of records, `index` says which element it belongs to. */
export interface RecordPath {
  /** A private object literal whose scalar fields are mutable locals. */
  localFields?: true;
  /** A fresh literal result for which only membership tests are available. */
  literalKeys?: string[];
  name: string;
  sort: Sort | Shape;
  index?: Expr;
  /** The position in the element, for an element that is an array itself. See `cellOf`. */
  cell?: Expr;
  /** For a nested list, the required field of the enclosing record. */
  cellField?: string;
  /** The array itself. */
  array?: true;
  /** The entries of a local Map, or one of them. */
  map?: true;
  /** For a field that only some members of a tagged union have, or of an object that can be missing. */
  when?: When;
  /** The object can be null or undefined. See `Param.object`. If it is 'unknown', the value can also be a scalar. */
  nil?: Presence;
  kinds?: string;
  /** The local that says whether there is an object, for one that `?.` led to. Without it, the input `name` says it. */
  state?: string;
  /** A key of an index signature. See `Shape`. */
  indexed?: true;
  /** For a field behind `?.`, the object that can be missing. */
  optional?: RecordPath;
  /** For the result of a function without arrays in its model: whether a claim about one would let callers read them. */
  claimable?: () => boolean;
}

export { marker } from './contract-expression.js';

/** The values of a Map have no name of their own if they are objects. */
const objectValues = 'Write for (const [key, value] of map) to visit the values of a Map that are objects';
export const pairsOfSet = 'The entries() of a Set give each value twice. Write for (const x of set) or set.values()';

/** The receiver and the method of `x.keys()`, `x.values()` and `x.entries()`, or the expression itself. */
export function visitedPart(node: ts.Expression): { of: ts.Expression; part?: 'keys' | 'values' | 'entries' } {
  if (ts.isParenthesizedExpression(node)) return visitedPart(node.expression);
  if (!ts.isCallExpression(node) || node.arguments.length || ts.isOptionalChain(node)) return { of: node };
  const { expression: callee } = node;
  if (!ts.isPropertyAccessExpression(callee) || !['keys', 'values', 'entries'].includes(callee.name.text))
    return { of: node };
  return { of: callee.expression, part: callee.name.text as 'keys' };
}

/** The keys and the values of a local Map or Set that `x`, `x.keys()`, `x.values()` or `x.entries()` visits. */
export function localLists(lowering: Lowering, node: ts.Expression, scope: Scope) {
  const { of, part } = visitedPart(node);
  const name = ts.isIdentifier(of) ? lowering.irName(of) : '';
  const sort = scope.get(name);
  if (!isCollection(sort) || !lowering.collections.has(name)) return;
  const { key, value } = collectionParts(sort);
  if (!value && part === 'entries') fail(node, pairsOfSet);
  const list = (field: 'key' | 'value', own: Sort) => {
    const expr: Expr = { kind: 'array', name, of: field, loc: location(node) };
    return { name: field, sort: own, expr };
  };
  const lists = [list('key', key), ...(value ? [list('value', value)] : [])];
  return {
    name,
    map: !!value,
    lists: !value || part === 'keys' ? lists.slice(0, 1) : part === 'values' ? lists.slice(1) : lists,
  };
}

/** A Map in an object that can be missing. */
const behindMissing = (node: ts.Node) =>
  `${node.getText()} is in an object that can be missing, which is unsupported here. Give it to the function as a parameter of its own`;

/** What an array needs before code can read it, and what to report if it is not proved. */
interface Needed {
  when: When;
  message: string;
}

/** The declarations that every function of a module group is lowered with. */
export interface Environment {
  signatures: Map<string, Signature>;
  checker: ts.TypeChecker;
  libs: Libraries;
  constants: Constants;
  functions: Map<ts.Declaration, string>;
  predicates: Map<ts.Declaration, string>;
  projected: boolean;
  /** Lower another function now, because a call needs its inputs. Returns the reason if that is not possible. */
  lower?: (signature: Signature) => string | undefined;
}

/**
 * A local that starts at an integer, or as an array of integers. For a field of the objects in an array, it is the value
 * of the field in the first object.
 */
export type Counted = ts.VariableDeclaration | ts.Expression;

/**
 * The locals of type `number` that start at an integer, and the arrays that start with integers. The checker keeps one as
 * an integer where it can, because that makes proofs about counters possible. See `inferNumbers`.
 */
export interface Numbers {
  /** Those that hold any number. */
  floats: Set<Counted>;
  /** Those that code needs as an integer, with the place that does. */
  whole: Map<Counted, { loc: Location; loop?: boolean }>;
  /** All that are declared so far, with their IR names. */
  names: Map<Counted, string>;
  /** The integers that get a value of another numeric type. */
  widened: Set<Counted>;
  /** Whether the accumulator of a `reduce` that starts at an integer holds any number. */
  folds: boolean;
}

/** An expression without the parentheses and the `!` around it, which do not change its value. */
export function plainName(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? plainName(node.expression) : node;
}

/**
 * The state of lowering one function. The `lower-*` modules each handle one feature and receive it
 * as their first argument. They lower a nested expression or statement through it.
 */
export class Lowering {
  readonly jsxFactory?: string;
  readonly browserResult?: Signature['browserResult'];
  readonly elementsMade = new Set<ts.Symbol>();
  readonly scalarOrArray?: Signature['scalarOrArray'];
  readonly indexedRead?: ts.ElementAccessExpression;
  readonly setterWrite?: ts.ExpressionStatement;
  readonly signatures: Environment['signatures'];
  readonly checker: ts.TypeChecker;
  readonly libs: Libraries;
  readonly constants: Constants;
  readonly functions: Environment['functions'];
  readonly predicates: Environment['predicates'];
  readonly projected: boolean;
  readonly declaration: Signature['declaration'];
  readonly methods?: ObjectForms;
  readonly fn: Fn;
  readonly objects: Libraries;
  readonly lower: Environment['lower'];
  readonly returnsVoid: boolean;
  readonly policy: Policy;
  readonly mixed: boolean;
  readonly float64: boolean;
  /** Whether values can be null or undefined. Methods have rules of their own for them. */
  readonly nullable: boolean;
  /** For a function inside another one that is lowered as a function of its own: the lowering of the outermost one. */
  outer?: Lowering;
  /** How many loops enclose the statement. */
  loops = 0;
  /** How many `switch` statements enclose the statement. */
  switches = 0;
  /** The first statement in a block that the solver has to prove unreachable. The rest of the block needs no meaning. */
  readonly unreachable = new Map<ts.Node, ts.Statement>();
  /** The value of each `++` or `--` in a loop test, whose update is lowered as a statement before the test. */
  readonly updates = new Map<ts.Expression, Typed>();
  numbers: Numbers = { floats: new Set(), whole: new Map(), names: new Map(), widened: new Set(), folds: false };
  /** The locals that start as undefined because their declaration gives them no value. */
  readonly unset = new Set<string>();
  /** The arrays without a name that a statement reads, which its first statements make. See `unnamed`. */
  readonly parts = new Map<ts.Expression, { name: string; records?: RecordPath }>();
  /** The arm of an object argument such as `c ? a : b` that the call now being lowered passes. */
  readonly arms = new Map<ts.Expression, ts.Expression>();
  /** Constants whose initializer divides two safe integers. */
  readonly quotients = new Set<ts.Symbol>();
  readonly ghosts = new Set<ts.Symbol>();
  /**
   * Locals written by `x.push(...)` or `x[i] = e`. Such a local must be a
   * fresh literal that never escapes, so its state can live in the environment.
   */
  readonly mutated = new Set<ts.Symbol>();
  /** Locals written by `x.shift()`. Only the array of a split can be one. See `splitLocal`. */
  readonly shifted = new Set<ts.Symbol>();
  /** The variables whose array `sort` changes. */
  readonly sorted = new Set<ts.Symbol>();
  /** The IR names of the mutated locals in scope. */
  readonly mutable = new Set<string>();
  /** Local arrays that start empty and get their elements only from writes such as `r[k] = e`. */
  readonly indexed = new Set<string>();
  /** While filling an allocation, only the initialized prefix is represented by the IR array. */
  readonly allocated = new Set<string>();
  readonly filling = new Map<ts.ForStatement, { name: string; capacity: string }>();
  /** The IR names of the constants that hold an array which the function made. */
  readonly newArrays = new Set<string>();
  /** The call that each `await` of a local promise waits for. The promise has no value of its own in the IR. */
  readonly localAwaits = new Map<ts.Expression, ts.CallExpression>();
  /** The calls and promises that a `Promise.all` or a `for await` waits for, with what it does with each value. */
  readonly started = new Map<ts.Node, Use>();
  /** The IR names of the local Maps and Sets in scope. */
  bucket?: ts.Identifier;
  readonly collections = new Set<string>();
  /** Set the presence bit at the only allocation of an optional collection. */
  readonly deferredCollections = new Map<ts.Expression, Stmt>();
  /** Local maps used only for membership and literal object stores. */
  readonly membershipStores = new Set<ts.Symbol>();
  /** Numeric requirements on each local Map or Set slot, from both declaration and constructor. */
  readonly collectionRanges = new Map<string, (string | undefined)[][]>();
  readonly setResults = new Set<ts.Symbol>();
  /** The local Dates in scope, whose sort is that of their time value, and whether each is no Date of a subclass. */
  readonly dates = new Map<string, boolean>();
  /** A local iterator keeps the remaining text of matchAll or the count left in an array. */
  readonly iterators = new Map<ts.Symbol, { name: string; regex?: string }>();
  /** The calls of `next` and the constants with their results, by the local that has the text of the match. */
  readonly matches = new Map<ts.Node | ts.Symbol, string>();
  /** The constants with one of some regular expressions, by the local that has its position in the list. */
  readonly passes = new Map<ts.Symbol, ts.ArrowFunction>();
  readonly patterns = new Map<ts.Symbol, { name: string; literals: ts.RegularExpressionLiteral[] }>();
  /**
   * The constants with the result of `s.match(pattern)`, by the local that has the whole input, with the places of the
   * match and its groups that are known, and what the pattern says of its groups.
   */
  readonly firstMatches = new Map<ts.Symbol, { name: string; places: (Place | undefined)[]; groups?: Groups }>();
  /** The constants with all matches of `[...s.matchAll(/a/g)]`, by the local that has their texts, with the pattern. */
  readonly matchLists = new Map<ts.Symbol, { name: string; regex: string }>();
  /** A let can receive another array, so its presence must be checked on every read. */
  readonly reboundArrays = new Set<string>();
  /** The arrays that can be null or undefined, with the sort of the input that says so. See `presenceOf`. */
  readonly optionalArrays = new Map<string, Presence>();
  /** Those that are there wherever the code being lowered runs. */
  private there: ReadonlySet<string> = new Set();
  /** The arrays in the data of a parse result, with the tag that says whether there is data. */
  private readonly parsedArrays = new Map<string, When>();
  /** The tags that a statement around the code being lowered has proved. */
  private provedTags: ReadonlySet<string> = new Set();
  /** What has to be there for the arrays that the code being lowered reads without a proof so far, by its input. */
  private unproved = new Map<string, Needed>();
  /** The `?.` whose array is there wherever the code being lowered runs. */
  private readonly decided = new Set<ts.Node>();
  /** The library fields that the function or a method contract mentions. */
  readonly fieldsRead = new Set<string>();
  /** The writes that can change every field of the page. See `forgetPage`. */
  readonly pageWrites = new Set<ExternalMethod>();
  /** The constants that name an object in a field of a library object, with its path. */
  readonly pageNames = new Map<ts.Identifier, string>();
  /**
   * Record values cannot escape. Only a direct field read on a known binding
   * can use one, including in the result parameter of a postcondition.
   */
  readonly records = new Map<ts.Symbol, NonNullable<Fn['fields']>>();
  /**
   * Record parameters, arrays of records and names of the objects in one are never values. A field path names one scalar
   * input, or one array and an index.
   */
  readonly recordParams = new Map<ts.Symbol, RecordPath>();
  /** Projected keys of local maps observed only through has(). */
  readonly recordIndexes = new Map<ts.Symbol, { name: string; sort: ArraySort }>();
  /** The value of each record that a call gives to a type parameter, by the name of the record. See `givenRecord`. */
  readonly codes = new Map<string, Expr>();
  /** The flags that must hold before a field of an object can be read. */
  readonly guards = new Map<string, string[]>();
  /** The paths of the results of `getBoundingClientRect`, whose fields are constants. */
  readonly measured = new Set<string>();
  /** How many calls the source has where no call is written, or where no statement is lowered. */
  hiddenCalls = 0;
  private readonly identifiers = new Set<string>();
  private callbackBinding = 0;
  // Scopes are keyed by IR name. `introduce` is the only way a source binding gets
  // one, and `irName` the only way to look one up, so a name always means the
  // binding TypeScript resolved. Globals, module bindings and locals that are
  // not declared yet have no IR name and are never found in a scope.
  // A binding that shadows an outer one gets a fresh name. The entry `#name` of a
  // scope says that `name` is taken there.
  // A const that names a library object has the path of the object as its IR name.
  private readonly names = new Map<ts.Symbol, string>();
  private renamed = 0;

  constructor(
    signature: Signature,
    environment: Environment,
    // The dispatchers in frontend.ts, which import every feature.
    private readonly lowerExpression: (
      lowering: Lowering,
      node: ts.Expression,
      scope: Scope,
      mode: Mode,
      use: Use,
    ) => Typed,
    private readonly lowerStatement: (lowering: Lowering, node: ts.Statement, scope: Scope) => Stmt[],
    private readonly lowerFunction: (signature: Signature, environment: Environment, numbers: Numbers) => void,
  ) {
    ({
      signatures: this.signatures,
      checker: this.checker,
      libs: this.libs,
      constants: this.constants,
      functions: this.functions,
      predicates: this.predicates,
      projected: this.projected,
      lower: this.lower,
    } = environment);
    ({
      jsxFactory: this.jsxFactory,
      browserResult: this.browserResult,
      scalarOrArray: this.scalarOrArray,
      indexedRead: this.indexedRead,
      setterWrite: this.setterWrite,
      declaration: this.declaration,
      methods: this.methods,
      fn: this.fn,
      returnsVoid: this.returnsVoid,
      policy: this.policy,
    } = signature);
    // The body adds the objects in fields, and each attempt to lower it starts without them.
    this.objects = new Map([...signature.objects].filter(([path]) => !path.includes('.')));
    this.mixed = this.policy.mixed;
    this.float64 = this.policy.floating;
    this.nullable = this.methods?.nullable ?? true;
    this.scan(this.declaration);
    for (const entry of this.fn.records ?? []) {
      const { name } = this.declaration.parameters.find((p) => parameterKey(p) === entry.name)!;
      // A pattern binds names of its own, and those of its scalar fields are ordinary parameters.
      if (ts.isArrayBindingPattern(name)) continue; // A tuple pattern binds only scalars.
      const bound = ts.isObjectBindingPattern(name) ? bindings(name, entry.sort as Shape) : [[name, entry] as const];
      for (const [id, { sort, nil, array }] of bound)
        if (typeof sort !== 'string')
          this.recordParams.set(this.checker.getSymbolAtLocation(id)!, {
            name: id.getText(),
            sort,
            ...(array && { array }),
            ...(nil && !array && { nil }),
            ...(entry.kinds && { kinds: entry.kinds }),
          });
    }
    for (const { name, when } of this.fn.params) {
      const array = arrayName(name);
      if (when?.tag === presenceOf(array)) this.optionalArrays.set(array, when.sort as Presence);
    }
  }

  /** Collect the identifiers and the mutated locals of the function. */
  private scan(node: ts.Node) {
    if (ts.isIdentifier(node)) this.identifiers.add(node.text);
    const method =
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
    const shifts = method?.name.text === 'shift';
    const left = ts.isBinaryExpression(node) && plainName(node.left);
    const target =
      method && (shifts || method.name.text === 'push' || method.name.text === 'pop' || method.name.text === 'splice')
        ? method.expression
        : ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            left &&
            (ts.isElementAccessExpression(left) ||
              (ts.isPropertyAccessExpression(left) &&
                left.name.text === 'length' &&
                this.checker.isArrayType(this.checker.getTypeAtLocation(left.expression))))
          ? left.expression
          : undefined;
    const binding = target && ts.isIdentifier(target) && this.checker.getSymbolAtLocation(target);
    const inPlace = method?.name.text === 'sort' && ts.isIdentifier(method.expression) && method.expression;
    const sorted = inPlace && this.checker.getSymbolAtLocation(inPlace);
    if (sorted) this.sorted.add(sorted);
    if (ts.isBinaryExpression(node) && ts.isArrayLiteralExpression(node.left))
      for (const pair of this.literalStores(node) ?? []) {
        if (!ts.isElementAccessExpression(pair.target) || !ts.isIdentifier(pair.target.expression)) continue;
        const array = this.checker.getSymbolAtLocation(pair.target.expression);
        if (array) this.mutated.add(array);
      }
    if (binding) (shifts ? this.shifted : this.mutated).add(binding);
    ts.forEachChild(node, (child) => this.scan(child));
  }

  /** Match a plain literal to a pattern without invoking getters or evaluating computed keys. */
  literalStores(update: ts.BinaryExpression) {
    if (update.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    const { left, right } = update;
    const pairs: { target: ts.Identifier | ts.ElementAccessExpression; value: ts.Expression }[] = [];
    if (
      ts.isArrayLiteralExpression(left) &&
      ts.isArrayLiteralExpression(right) &&
      left.elements.length === right.elements.length
    ) {
      for (const [i, target] of left.elements.entries()) {
        const value = right.elements[i]!;
        if (
          !ts.isIdentifier(target) &&
          !(
            ts.isElementAccessExpression(target) &&
            ts.isIdentifier(target.expression) &&
            ts.isNumericLiteral(target.argumentExpression)
          )
        )
          return;
        if (ts.isSpreadElement(value) || ts.isOmittedExpression(value)) return;
        pairs.push({ target, value });
      }
    } else if (
      ts.isObjectLiteralExpression(left) &&
      ts.isObjectLiteralExpression(right) &&
      left.properties.length === right.properties.length
    ) {
      const seen = new Set<string>();
      for (const [i, part] of left.properties.entries()) {
        const field = right.properties[i]!;
        if (
          !ts.isPropertyAssignment(field) ||
          !ts.isIdentifier(field.name) ||
          field.name.text === '__proto__' ||
          seen.has(field.name.text) ||
          !part.name ||
          !ts.isIdentifier(part.name) ||
          field.name.text !== part.name.text
        )
          return;
        seen.add(field.name.text);
        const target = ts.isPropertyAssignment(part)
          ? part.initializer
          : ts.isShorthandPropertyAssignment(part) && !part.objectAssignmentInitializer
            ? part.name
            : undefined;
        if (!target || !ts.isIdentifier(target)) return;
        pairs.push({ target, value: field.initializer });
      }
    }
    return pairs.length ? pairs : undefined;
  }

  /** The values that the function assigns to a local with `=`. */
  assigned(local: ts.Symbol): ts.Expression[] {
    const values: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        [
          ts.SyntaxKind.EqualsToken,
          ts.SyntaxKind.QuestionQuestionEqualsToken,
          ts.SyntaxKind.BarBarEqualsToken,
          ts.SyntaxKind.AmpersandAmpersandEqualsToken,
        ].includes(node.operatorToken.kind) &&
        ts.isIdentifier(node.left) &&
        this.checker.getSymbolAtLocation(node.left) === local
      )
        values.push(node.right);
      else if (ts.isBinaryExpression(node))
        for (const { target, value } of this.literalStores(node) ?? [])
          if (ts.isIdentifier(target) && valueSymbol(target, this.checker) === local) values.push(value);
      ts.forEachChild(node, visit);
    };
    visit(this.declaration);
    return values;
  }

  noteQuotient(name: ts.Identifier, { expr }: Typed) {
    // Division converts each safe-integer operand to binary64.
    if (expr.kind !== 'binary' || expr.op !== '/') return;
    const { left, right } = expr;
    const symbol = this.checker.getSymbolAtLocation(name);
    if (symbol && left.kind === 'convert' && right.kind === 'convert') this.quotients.add(symbol);
  }

  freshCallbackBinding() {
    let name: string;
    do name = '__rts_callback_' + ++this.callbackBinding;
    while (this.identifiers.has(name));
    this.identifiers.add(name);
    return name;
  }

  // Assume the numeric type of each input.
  refine(inputs: Param[], add = (expr: Expr, _type: string): unknown => this.fn.requires.push(expr)) {
    for (const input of inputs) {
      if (input.range) continue;
      const { refinement, name, sort, when: own } = input;
      for (const { refinement: type, when } of input.cases ?? (refinement ? [{ refinement, when: own }] : [])) {
        const requirement = isArray(sort)
          ? numericRefinement(type.slice(0, -2), name, this.fn.loc, true, elementSort(sort))
          : numericRefinement(type, name, this.fn.loc, false, sort as Sort);
        if (requirement) add(wherePresent(when, requirement, inputs), type);
      }
    }
  }

  /** What the types of these inputs say about their values. */
  requirements(inputs: Param[]): Expr[] {
    const found: Expr[] = [];
    this.refine(inputs, (expr) => found.push(expr));
    return found;
  }

  proofContext(mode: Mode) {
    return !mode.loopTest && (mode.inContract || mode.inAssertion || this.fn.spec || this.fn.lemma);
  }

  introduce(id: ts.Identifier, scope: Scope, allowed = false, path?: string) {
    let name = id.text;
    // Projections move code between scopes by text, so a shadowed name there could mean another binding.
    if (this.projected && !allowed && scope.has('#' + name)) fail(id, 'Shadowing is unsupported in isolated mode');
    while (scope.has('#' + name)) name = id.text + '#' + ++this.renamed;
    scope.set('#' + name, 'boolean');
    // These describe a binding of the same name in a scope that has ended.
    this.mutable.delete(name);
    this.allocated.delete(name);
    this.newArrays.delete(name);
    this.collections.delete(name);
    this.collectionRanges.delete(name);
    this.dates.delete(name);
    for (const array of this.optionalArrays.keys())
      if ((array === name || array.startsWith(name + '.')) && !scope.has(presenceOf(array)))
        this.optionalArrays.delete(array);
    for (const array of this.parsedArrays.keys())
      if (array === name || array.startsWith(name + '.')) this.parsedArrays.delete(array);
    this.names.set(this.checker.getSymbolAtLocation(id)!, path ?? name);
    return name;
  }

  /** The array that a field of an object holds, as in `order.items`. */
  fieldArray(node: ts.Expression): RecordPath | undefined {
    const path = this.fieldPath(node);
    if (path) this.guard(path);
    return path;
  }

  /**
   * Let each read of an array in the data of a parse result, or in an object that can be missing, prove that the data or
   * the object is there. This does not read it.
   */
  guard({ name, array, when }: RecordPath) {
    if (array && when) this.parsedArrays.set(name, when);
  }

  /** The same as `fieldArray` for a look at what the field is. */
  fieldPath(given: ts.Expression): RecordPath | undefined {
    const node = plainName(given);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const pathOf = (at: ts.Expression): RecordPath | undefined => {
      if (ts.isParenthesizedExpression(at) || ts.isNonNullExpression(at)) return pathOf(at.expression);
      const part = this.parts.get(at);
      if (part) return part.records;
      if (ts.isIdentifier(at)) return this.recordParams.get(this.checker.getSymbolAtLocation(at)!);
      if ((!ts.isPropertyAccessExpression(at) && !ts.isElementAccessExpression(at)) || at.questionDotToken) return;
      const key = ts.isPropertyAccessExpression(at)
        ? at.name.text
        : ts.isNumericLiteral(at.argumentExpression)
          ? at.argumentExpression.text
          : undefined;
      if (key === undefined) return;
      const object = pathOf(at.expression);
      if (!object || typeof object.sort === 'string' || object.array) return;
      const field = object.sort.find(({ name }) => name === key);
      const { state = object.name, nil } = object;
      const own = field?.when && { ...field.when, tag: object.name + '.' + field.when.tag };
      const when = own ?? (nil ? whenObject(state, nil, object.kinds) : object.when);
      return (
        field && {
          name: object.name + '.' + field.name,
          sort: field.sort,
          ...(field.collection === 'Map' && { map: true as const }),
          // `missing` says whether an array is there.
          ...(field.array ? { array: field.array } : field.nil && { nil: field.nil }),
          ...(when && { when }),
        }
      );
    };
    const path = pathOf(node);
    return path?.array && path;
  }

  /** Whether an expression has an IR name: an identifier, an array in a field, or an array that got a name. */
  isName(node: ts.Expression) {
    return (
      ts.isIdentifier(plainName(node)) || this.parts.has(node) || !!this.spreadSet(node) || !!this.fieldArray(node)
    );
  }

  /** Whether an expression is the name of a parameter that is a Set. */
  isSet(node: ts.Expression) {
    const id = plainName(node);
    if (ts.isIdentifier(id) && this.setResults.has(this.checker.getSymbolAtLocation(id)!)) return true;
    const name = ts.isIdentifier(id) ? this.nameOf(id) : this.fieldPath(id)?.name;
    return !!name && this.fn.params.some((p) => p.set && p.name === name);
  }

  /** The entries of a parameter that is a Map, for code that reads them. */
  mapOf(node: ts.Expression) {
    const path = this.mapNamed(node);
    if (path) this.reads(path.name);
    return path;
  }

  /** The same for a look at what the name stands for, which reads nothing. */
  mapNamed(node: ts.Expression) {
    const name = plainName(node);
    const path = ts.isIdentifier(name)
      ? this.recordParams.get(this.checker.getSymbolAtLocation(name)!)
      : this.fieldPath(name);
    if (!path?.array || !this.isMap(path)) return;
    if (path.when) fail(node, behindMissing(node));
    return path;
  }

  /** Whether a path leads to the entries of a Map, or into one of them. */
  isMap({ name, map }: RecordPath) {
    return !!map || !!this.fn.records?.some((r) => r.map && (name === r.name || name === r.name + '[]'));
  }

  /** The entries that `map`, `map.entries()` or `[...map]` gives. */
  entriesOf(node: ts.Expression) {
    const { of, part } = visitedPart(this.spreadSet(node) ?? node);
    return part === 'entries' || !part ? this.mapOf(of) : undefined;
  }

  /** The array of a Set or Map parameter that `set.values()`, `map.keys()` or `map.values()` visits. */
  listName(node: ts.Expression): string | undefined {
    const { of, part } = visitedPart(node);
    if (!part) return;
    if (this.isSet(of)) return part === 'entries' ? fail(node, pairsOfSet) : this.irName(of);
    const map = this.mapOf(of);
    if (part === 'values' && map && typeof (map.sort as Shape)[1]!.sort !== 'string') fail(node, objectValues);
    return map && part !== 'entries' ? `${map.name}[].${part === 'keys' ? 'key' : 'value'}` : undefined;
  }

  /**
   * The Set or Map parameter whose content `[...set]` has. Nothing changes it, so this copy is the array that stands for
   * it.
   */
  private spreadSet(node: ts.Expression) {
    const [part, ...more] = ts.isArrayLiteralExpression(node) ? node.elements : [];
    return part &&
      !more.length &&
      ts.isSpreadElement(part) &&
      (this.isSet(visitedPart(part.expression).of) || this.mapNamed(visitedPart(part.expression).of))
      ? part.expression
      : undefined;
  }

  /** The IR name of a name that the code reads. */
  irName(id: ts.Expression) {
    return this.reads(this.unionArray(id) ?? this.nameOf(id));
  }

  /**
   * The array that a parameter such as `x: string | readonly string[]` stands for where TypeScript has excluded the other
   * values. The type only selects this reading. `reads` obliges the value to be the array.
   */
  unionArray(node: ts.Expression): string | undefined {
    const id = plainName(node);
    const symbol = this.optionalArrays.size && ts.isIdentifier(id) && valueSymbol(id, this.checker);
    const name = symbol && this.names.get(symbol);
    if (!name || !this.optionalArrays.has(arrayIn(name))) return;
    return this.checker.isArrayType(this.checker.getTypeAtLocation(id)) ? arrayIn(name) : undefined;
  }

  /** The same for a look at what the name stands for, which reads nothing. */
  nameOf(node: ts.Expression): string {
    const part = this.parts.get(node) ?? this.fieldArray(node);
    if (part) return part.name;
    const set = this.spreadSet(node);
    if (set) return this.listName(set) ?? this.nameOf(set);
    const id = plainName(node);
    const binding = valueSymbol(id, this.checker);
    return (binding && this.names.get(binding)) ?? '#unbound:' + id.getText();
  }

  /** The name of an array in a parameter that can be null or undefined, if an expression names one. This does not read it. */
  missing(node: ts.Expression): string | undefined {
    if (!this.optionalArrays.size) return;
    const id = plainName(node);
    const symbol = ts.isIdentifier(id) && valueSymbol(id, this.checker);
    const part = this.parts.get(node);
    const path = part ? part.records : symbol ? this.recordParams.get(symbol) : this.fieldPath(id);
    const name = path?.array ? path.name : (part?.name ?? (symbol && this.names.get(symbol)));
    if (path) this.guard(path);
    return name && this.optionalArrays.has(name) ? name : undefined;
  }

  /** Let a name stand for an array that can be null or undefined. */
  admit(name: string, nil: Nullable, scope: Scope) {
    this.optionalArrays.set(name, nil);
    scope.set(presenceOf(name), nil);
  }

  /** The value that says whether there is such an array. */
  presence(name: string, loc: Location): Typed {
    this.needsData(name);
    return { sort: this.optionalArrays.get(name)!, expr: { kind: 'var', name: presenceOf(name), loc } };
  }

  /** Lower code that runs only where such an array is there. */
  where<T>(name: string, lower: () => T): T {
    const before = this.there;
    this.there = new Set([...before, name]);
    try {
      return lower();
    } finally {
      this.there = before;
    }
  }

  /** Whether `?.` can skip the rest of a chain here. */
  skips(node: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression): boolean {
    return !!node.questionDotToken && !this.decided.has(node);
  }

  // Built-in array methods give another array if they run, so a later ?.
  // here can skip only where the first optional access already skipped.
  private afterArray(node: ts.AccessExpression) {
    const call = node.expression;
    return (
      ts.isCallExpression(call) &&
      ts.isOptionalChain(call) &&
      !call.questionDotToken &&
      ts.isPropertyAccessExpression(call.expression) &&
      ['filter', 'slice', 'map', 'flatMap', 'toSorted'].includes(call.expression.name.text) &&
      this.checker.isArrayType(
        this.checker.getNonNullableType(this.checker.getTypeAtLocation(call.expression.expression)),
      )
    );
  }

  /** Whether `?.` can skip an expression. */
  chains(node: ts.Expression): boolean {
    let link = node;
    while (ts.isOptionalChain(link)) {
      if (this.skips(link as ts.CallExpression)) return true;
      link = link.expression;
    }
    return false;
  }

  /** The link of a chain that skips the rest of it where an array is missing, as `xs?.map` in `xs?.map(f).length`. */
  skipping(node: ts.Expression): { name: string; link: ts.AccessExpression } | undefined {
    if (!ts.isOptionalChain(node)) return;
    let link: ts.Expression = node;
    while (ts.isCallExpression(link) || (isAccess(link) && (!link.questionDotToken || this.afterArray(link))))
      link = link.expression;
    const name = isAccess(link) && this.skips(link) && this.missing(link.expression);
    return name ? { name, link: link as ts.AccessExpression } : undefined;
  }

  /** Whether there is an array that can be null or undefined. */
  isThere(name: string, loc: Location): Expr {
    const { sort, expr } = this.presence(name, loc);
    return present(whenThere(name, sort as Presence), expr);
  }

  /** Lower the rest of a chain behind `xs?.`, which runs only where the array is there. */
  chain<T>(name: string, link: ts.Node, lower: () => T): T {
    const decided = [link];
    for (
      let current = link;
      ts.isOptionalChain(current.parent) && current.parent.expression === current;
      current = current.parent
    ) {
      const next = current.parent;
      if (ts.isCallExpression(next) && next.questionDotToken) break;
      if (isAccess(next) && this.skips(next)) {
        if (!this.afterArray(next)) break;
        decided.push(next);
      }
    }
    for (const node of decided) this.decided.add(node);
    try {
      return this.where(name, lower);
    } finally {
      for (const node of decided) this.decided.delete(node);
    }
  }

  /** Note that the code being lowered reads an array. The expression or statement around it proves that it is there. */
  reads(name: string): string {
    this.needsData(name);
    if (this.optionalArrays.has(name) && !this.there.has(name)) this.unproved.set(presenceOf(name), this.array(name));
    return name;
  }

  private needsData(name: string) {
    const when = this.parsedArrays.get(name);
    if (when && !this.provedTags.has(when.tag)) this.unproved.set(when.tag, { when, message: onlyIf(name, when) });
  }

  /** What a read of an array that can be null or undefined needs. */
  private array(name: string): Needed {
    const nil = this.optionalArrays.get(name)!;
    return { when: whenThere(presenceOf(name), nil), message: canBe(name, nil) };
  }

  /** What has to be there for the arrays that `lower` reads without a proof. */
  private collect<T>(lower: () => T): [T, Needed[]] {
    const before = this.unproved;
    this.unproved = new Map();
    try {
      return [lower(), [...this.unproved.values()]];
    } finally {
      this.unproved = before;
    }
  }

  /** An expression with a value that exists only where the arrays are there. */
  private proving(needed: Needed[], value: Expr): Expr {
    const { loc } = value;
    // The first one is proved first: whether there is data, and then whether it has the array.
    return needed.reduceRight((body, { when, message }) => {
      const test = present(when, { kind: 'var', name: when.tag, loc });
      return checked(this.freshCallbackBinding(), body, test, message, loc);
    }, value);
  }

  private proofs(needed: Needed[], node: ts.Node): Stmt[] {
    const loc = location(node);
    return needed.map((one) => {
      const expr = this.proving([one], { kind: 'literal', value: true, loc });
      return { kind: 'const', name: '#checked', expr, loc };
    });
  }

  /** Lower code to statements, which start with a proof that the arrays that it reads are there. */
  proved(node: ts.Node, lower: () => Stmt[]): Stmt[] {
    const [made, needed] = this.collect(lower);
    return [...this.proofs(needed, node), ...made];
  }

  /**
   * What the arrays of parse results need that the start of a loop always reads. One proof before the loop keeps the
   * reads in it plain, so that its invariant can be found. Nothing changes the tag of a parse result.
   */
  private loopStart(node: ts.Statement): Needed[] {
    const found = new Map<string, Needed>();
    const visit = (at: ts.Node | undefined): void => {
      if (!at || ts.isFunctionLike(at) || ts.isOptionalChain(at)) return;
      if (ts.isConditionalExpression(at)) return visit(at.condition);
      if (ts.isBinaryExpression(at) && /^(?:&&|\|\||\?\?)=?$/.test(at.operatorToken.getText())) return visit(at.left);
      const path = ts.isPropertyAccessExpression(at) && this.fieldPath(at);
      if (path && path.when && !isNullable(path.when.sort))
        found.set(path.when.tag, { when: path.when, message: onlyIf(path.name, path.when) });
      ts.forEachChild(at, visit);
    };
    if (ts.isForStatement(node)) [node.initializer, node.condition].forEach(visit);
    if (ts.isWhileStatement(node)) visit(node.expression);
    return [...found.values()];
  }

  /** Whether TypeScript has ruled out null and undefined wherever a statement names an array. */
  private narrowed(node: ts.Node, name: string): boolean {
    let found = false;
    const missable = (type: ts.Type) => Object.values(nilOf(type)).some(Boolean);
    const visit = (at: ts.Node): boolean => {
      const id = ts.isPropertyAccessExpression(at) ? at.name : at;
      if (ts.isIdentifier(id) && ts.isExpression(at) && this.missing(at) === name) {
        found = true;
        // TypeScript does not say that a key of an index signature can be absent, so it does not narrow the type either.
        const symbol = ts.isPropertyAccessExpression(at)
          ? this.checker.getTypeAtLocation(at.expression).getProperty(id.text)
          : valueSymbol(id, this.checker);
        const known = symbol && missable(this.checker.getTypeOfSymbol(symbol));
        if (!known || missable(this.checker.getTypeAtLocation(at)) || ts.isNonNullExpression(at.parent)) return false;
      }
      return !ts.forEachChild(at, (child) => !visit(child));
    };
    return visit(node) && found;
  }

  // A declaration can be known even if checking its signature failed.
  functionName(node: ts.Node | undefined) {
    return (
      node &&
      (ts.isIdentifier(node)
        ? declaredFunction(resolveSymbol(node, this.checker), this.functions)
        : this.functions.get(node as ts.PropertyAccessExpression))
    );
  }

  signatureOf(node: ts.Node | undefined) {
    const name = this.functionName(node);
    const signature = name ? this.signatures.get(name) : undefined;
    if (signature?.readsFunctionFields && node)
      fail(node, 'A checked call cannot rely on properties of the function itself. Pass the properties as arguments');
    if (signature && node && providerCall(signature.declaration, this.checker))
      fail(node, 'A replaceable module function can change shared state. Check its wrapper separately');
    if (signature && node) refuseCastResult(node, signature.declaration, this.checker);
    if (signature?.setterWrite && node)
      fail(node, 'An interface setter can change shared state. Check its wrapper separately');
    if (signature?.indexedRead && node)
      fail(node, 'A generic key can select a getter with unknown effects. Pass the lookup result as a parameter');
    if (signature?.fn.rowInputs && node) fail(node, 'Calls taking nested arrays are unsupported');
    if (signature?.fn.rows && node) fail(node, 'Calls returning nested arrays are unsupported');
    if (signature?.opaqueAsync && node) fail(node, 'Checked code cannot call an async function with an opaque input');
    // A JSX presence flag cannot be exposed as a scalar to another function.
    if (signature?.browserResult && node) fail(node, 'Calls returning a browser object are unsupported');
    if (signature?.jsxFactory && node) fail(node, 'Calls to JSX components are unsupported');
    if (signature?.fn.generator && node && (!signature.fn.promise || signature.fn.fields))
      fail(node, 'A checked consumer needs an async generator of scalar values');
    if (signature?.fn.generator && node && !(ts.isCallExpression(node.parent) && this.started.has(node.parent)))
      fail(
        node,
        `${node.getText()} is an async generator. Read its values with for await (const item of ${node.getText()}(...))`,
      );
    if (signature?.fn.buckets && node) fail(node, 'Calls returning maps of arrays are unsupported');
    if (signature?.notification && node)
      fail(node, 'A warning or error factory can run arbitrary code. Checked code cannot call this function');
    if (signature?.constructorStore && node)
      fail(node, 'Checked code cannot call a function that changes a module constructor');
    if (signature?.dynamicConstruction && node)
      fail(
        node,
        'A dynamic constructor or object spread can run arbitrary code. Checked code cannot call this function',
      );
    if (signature?.fn.page && node)
      fail(
        node,
        `${declaredName(signature.fn.name)} uses properties of ${signature.fn.page}, so checked code cannot call it. Pass its result as a parameter`,
      );
    return signature;
  }

  /** The values that a type, or the type of the elements, lists, or the kinds of a union of scalars. A specification is defined for each value of the sort. */
  listed(type: ts.TypeNode | undefined, array: boolean) {
    if (!type || this.fn.spec) return;
    const given = this.checker.getTypeFromTypeNode(type);
    const value = array ? this.checker.getIndexTypeOfType(given, ts.IndexKind.Number) : given;
    // A type parameter such as T extends 0 | 1 has at most the values of its constraint.
    const known = value && (hasDate(value) ? value : (this.checker.getBaseConstraintOfType(value) ?? value));
    if (!known) return;
    // The annotation of an optional parameter leaves undefined out.
    const parameter = this.declaration.parameters.find((p) => parameterType(p, this.checker) === type);
    const omitted = !!parameter && !parameter.initializer && nilOf(this.checker.getTypeAtLocation(parameter)).undefined;
    const nil = nilOf(known);
    // TypeScript also accepts a plain object as an Error, so a parameter says nothing about the kind.
    if (parameter && hasError(known)) return;
    const kinds = scalarUnion(known, { ...nil, undefined: nil.undefined || omitted }, true);
    // In a choice like string | T, parameterizedSort keeps T opaque even when its
    // constraint is Uint8Array. Only the concrete union carries the view invariant.
    if (kinds === 'string|Uint8Array' && value?.isUnion() && generic(value)) return;
    return kinds ?? literalValues(this.checker.getNonNullableType(known));
  }

  /** Whether a value is an argument or the result of a checked function whose type lists the values it can have. */
  provesValue(at: ts.Node) {
    const { parent } = at;
    const call = ts.isCallExpression(parent) && this.signatureOf(parent.expression);
    if (call) {
      const parameter =
        call.declaration.parameters[(parent as ts.CallExpression).arguments.indexOf(at as ts.Expression)];
      const type = parameter && parameterType(parameter, this.checker);
      const input = call.fn.params.find(({ name }) => name === parameter?.name.getText());
      return !call.fn.spec && !!input && this.restricts(type, input.sort);
    }
    const { declaration } = this;
    const returned = ts.isReturnStatement(parent) ? ts.findAncestor(at, ts.isFunctionLike) : parent;
    return returned === declaration && this.restricts(resultAnnotation(declaration, this.checker), this.fn.sort);
  }

  restricts(type: ts.TypeNode | undefined, sort: Param['sort']) {
    // TypeScript can find a narrower type for a type parameter than the constraint, which is all that the solver proves.
    if (!type || generic(this.checker.getTypeFromTypeNode(type)) || isArray(sort)) return false;
    const values = this.listed(type, false);
    return !!values && !!numericRefinement(values, '', this.fn.loc, false, sort as Sort);
  }

  // A scalar refinement is a named predicate. Translate it into ordinary
  // obligations so calls, local writes and returns all use the same solver.
  obligation(
    written: ts.TypeNode | undefined,
    name: string,
    at: ts.Node,
    sort: Param['sort'] | undefined,
  ): { expr: Expr; refinement: string } | undefined {
    // The heap has the types of the elements of an array that the program can change.
    if (sort === 'object') return;
    const type = isArray(sort) ? presentType(written, this.checker) : written;
    if (isNullable(sort)) {
      const inner = this.freshCallbackBinding();
      const { base } = sortParts(sort);
      const check = this.obligation(scalarAnnotation(type), inner, at, base);
      if (!check) return;
      const loc = location(at);
      const operand: Expr = { kind: 'var', name, loc };
      const missing: Expr = { kind: 'literal', value: null, loc };
      const value: Expr = { kind: 'convert', target: base as Scalar, operand, loc };
      const expr: Expr = {
        kind: 'conditional',
        test: { kind: 'binary', op: '==', left: operand, right: missing, loc },
        yes: { kind: 'literal', value: true, loc },
        else: { kind: 'binding', name: inner, value, body: check.expr, loc },
        loc,
      };
      return { ...check, expr };
    }
    const kinds = isArray(sort) ? arrayKinds(written, this.checker) : undefined;
    if (kinds) {
      const nil = this.optionalArrays.get(name);
      const there = nil && whenThere(presenceOf(name), nil);
      return {
        expr: wherePresent(there, allOfOneKind(kinds, name, location(at))),
        refinement: kinds.join('[] | ') + '[]',
      };
    }
    const array = arrayType(type, this.checker);
    const numericType =
      (name === '#return' ? this.scalarOrArray?.kinds : undefined) ??
      numericAnnotationName(array ? scalarAnnotation(array.element) : type, this.checker) ??
      (this.fn.heap && !this.fn.page
        ? ((sort === 'unknown' && type && isDate(this.checker.getTypeFromTypeNode(type)) ? 'Date' : undefined) ??
          listedValues(type) ??
          booleanOrLiterals(type) ??
          (sort === 'unknown' && ts.isParameter(at) ? numberOrString(type) : undefined) ??
          (sort === 'string[]' &&
          array?.readonly &&
          ts.isTypeOperatorNode(array.element) &&
          array.element.operator === ts.SyntaxKind.KeyOfKeyword
            ? this.listed(type, true)
            : undefined))
        : this.listed(type, isArray(sort)));
    if (numericType) {
      const expr = numericRefinement(
        numericType,
        name,
        location(at),
        isArray(sort) || !!array,
        isArray(sort) ? elementSort(sort) : (sort as Sort | undefined),
      );
      const nil = this.optionalArrays.get(name);
      const there = nil && whenThere(presenceOf(name), nil);
      if (expr)
        return {
          expr: wherePresent(there, expr),
          refinement: isArray(sort) || array ? numericType + '[]' : numericType,
        };
    }
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
    // A constant or function can share the name of the alias.
    const alias = resolveSymbol(type.typeName, this.checker)?.declarations?.find(ts.isTypeAliasDeclaration);
    if (!alias || !refinement(alias.getSourceFile(), alias.name.text)) return;
    if (this.fn.spec) fail(type, 'Specifications must use unrefined primitive types');
    const loc = location(at);
    const predicate = this.predicates.get(alias);
    const target = predicate && this.signatures.get(predicate)?.fn.params[0]?.sort;
    if (!target || isArray(target) || isCollection(target)) fail(type, 'Invalid refinement parameter');
    const actual = declared(primitive(this.checker.getTypeAtLocation(type), type), type, this.checker, this.policy);
    const input = convert({ sort: actual, expr: { kind: 'var', name, loc } }, target, type);
    const expr: Expr = { kind: 'call', name: predicate, args: [input], loc };
    return { expr, refinement: type.typeName.text };
  }

  write(stmt: Stmt, type: ts.TypeNode | undefined, name: string, at: ts.Node, sort: Sort): Stmt[] {
    const check = this.obligation(type, name, at, sort);
    return check ? [stmt, { kind: 'assert', loc: location(at), ...check }] : [stmt];
  }

  /** Lower the body of a function inside this one as a function of its own, with the same declarations and numbers. */
  inner(signature: Signature) {
    this.lowerFunction(signature, this, this.numbers);
  }

  expression(node: ts.Expression, scope: Scope, mode: Mode, use: Use = {}): Typed {
    const [value, needed] = this.collect(() => this.lowerExpression(this, node, scope, mode, use));
    // A call that gives an array or a record has to stay a call. The statement around it has the proof.
    if (use.array || use.bind || use.statement) for (const one of needed) this.unproved.set(one.when.tag, one);
    else value.expr = this.proving(needed, value.expr);
    if (value.sort === 'unknown') value.kinds = kindsOf(node, this.checker);
    if (!this.nullable || use.statement || use.array || this.proofContext(mode)) return value;
    // The checker does not know the default of a parameter in another file, or a getter there.
    if (node.getSourceFile() !== this.declaration.getSourceFile()) return value;
    const proved = (at: ts.Node) => this.provesValue(at);
    const type = this.checker.getTypeAtLocation(node);
    const { flags } = type;
    // A wrong type predicate can lead here. TypeScript accepts such a value for every type and leaves it out of a union.
    // A value of a type parameter stays opaque.
    // String(x) converts the lowered value even if a bad predicate makes TypeScript consider x unreachable.
    const converted = (at: ts.Node) => {
      const call = at.parent;
      return (
        value.sort === 'string' &&
        ts.isCallExpression(call) &&
        call.arguments[0] === at &&
        ts.isIdentifier(call.expression) &&
        call.expression.text === 'String' &&
        builtIn(this.checker.getSymbolAtLocation(call.expression)?.valueDeclaration)
      );
    };
    if (
      flags & ts.TypeFlags.Never &&
      !isGeneric(sortParts(value.sort).base) &&
      reliedOn(node, this.checker, (at) => proved(at) || converted(at))
    )
      fail(
        node,
        'TypeScript finds that no value can get here, which the checker does not prove. If that is right, write a throw here',
      );
    const integer = sortParts(value.sort).base === 'number';
    refuseFalsy(node, this.checker, integer, proved, (left) => neverMissing(this, left, scope, true));
    // The storage sort, independent of TypeScript's any[], checks both the
    // initialized prefix and every value written back into it.
    if (
      isAny(type) &&
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      this.allocated.has(this.nameOf(node.expression)) &&
      ts.isBinaryExpression(node.parent) &&
      node.parent.right === node &&
      node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isElementAccessExpression(node.parent.left) &&
      ts.isIdentifier(node.parent.left.expression) &&
      this.allocated.has(this.nameOf(node.parent.left.expression))
    )
      return value;
    // TypeScript accepts it for a type such as 0 | 1, but no sort does.
    if (isAny(type) && !this.methods?.untyped && value.sort !== 'unknown' && reliedOn(node, this.checker, proved))
      return { sort: 'unknown', expr: convert(value, 'unknown', node) };
    return value;
  }

  statement(node: ts.Statement, scope: Scope): Stmt[] {
    const before = this.provedTags;
    const start = this.loopStart(node).filter(({ when }) => !before.has(when.tag));
    if (!start.length) return this.provedStatement(node, scope);
    this.provedTags = new Set([...before, ...start.map(({ when }) => when.tag)]);
    try {
      return [...this.proofs(start, node), ...this.provedStatement(node, scope)];
    } finally {
      this.provedTags = before;
    }
  }

  private provedStatement(node: ts.Statement, scope: Scope): Stmt[] {
    const lower = () => this.withCalls(node, () => this.lowerStatement(this, node, scope));
    if (!this.optionalArrays.size) return this.proved(node, lower);
    const before = this.there;
    // Other code can change a field of a parameter while an async function waits, so there each read has its own proof.
    const changes = (name: string) =>
      this.reboundArrays.has(name) ||
      (name.includes('.') && isAsync(this.declaration) && this.fn.params.some((p) => p.name === presenceOf(name)));
    const arrays = [...this.optionalArrays.keys()].filter((name) => !changes(name));
    // A name in the scope says that an earlier statement of the block or of one around it has the proof.
    const known = (name: string) => '#there:' + name;
    const there = new Set(arrays.filter((name) => scope.has(known(name))));
    this.there = there;
    // One proof before the statement keeps its reads plain, so that the invariant of a loop can be found.
    const first = arrays.filter((name) => !there.has(name) && this.narrowed(node, name));
    for (const name of first) {
      there.add(name);
      // The clauses of a switch share a scope, but one can run without the others.
      if (!ts.isCaseOrDefaultClause(node.parent)) scope.set(known(name), 'boolean');
    }
    try {
      const proofs = this.proofs(
        first.map((name) => this.array(name)),
        node,
      );
      return [...proofs, ...this.proved(node, lower)];
    } finally {
      this.there = before;
    }
  }

  /** Reject a read of an array that no expression or statement around it has proved to be there. */
  checkReads() {
    for (const { message } of this.unproved.values()) fail(this.declaration, `${message} here`);
  }

  /** Lower statements, and mark them if the source has a call outside the statements in it. */
  withCalls(node: ts.Node, lower: () => Stmt[]): Stmt[] {
    const { hiddenCalls } = this;
    const made = lower();
    if (hasCall(node, this.checker) || this.hiddenCalls > hiddenCalls) for (const stmt of made) stmt.calls ??= true;
    return made;
  }

  /** A test that asks only whether a value is true. The operands of its `&&` and `||` can have different sorts. */
  condition(node: ts.Expression, scope: Scope, mode: Mode): Expr {
    // What a statement before this one keeps has no operands left to read.
    if (this.updates.has(node)) return truth(this.expression(node, scope, mode), node, fail);
    if (ts.isParenthesizedExpression(node)) return this.condition(node.expression, scope, mode);
    const op = ts.isBinaryExpression(node) ? node.operatorToken.getText() : '';
    if (!ts.isBinaryExpression(node) || !/^(?:&&|\|\|)$/.test(op))
      return truth(this.expression(node, scope, mode, { condition: true }), node, fail);
    const [left, right] = [node.left, node.right].map((side) => this.condition(side, scope, mode));
    return { kind: 'binary', op, left: left!, right: right!, loc: location(node) };
  }

  expected(node: ts.Expression, scope: Scope, mode: Mode, sort: Sort): Expr {
    return convert(this.expression(node, scope, mode), sort, node);
  }
}
