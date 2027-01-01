import ts from 'typescript';
import { stringDefault } from './var-scope.js';
import { contextField, contextValue } from './callback-context.js';
import {
  arrayType,
  hasIdentityMap,
  declared,
  holdsAny,
  knownSort,
  primitive,
  scalarAnnotation,
} from './declared-sorts.js';
import {
  type ArraySort,
  type Expr,
  type Fn,
  type Nullable,
  type Param,
  type Scalar,
  type Shape,
  type Sort,
  errorChecks,
  fieldArrays,
  holdsArray,
  inputsOf,
  instantiateSort,
  NullableElements,
  recordFields,
  type TypeArguments,
  arrayOf,
  byPlace,
  children,
  collectionParts,
  declaredName,
  elementSort,
  excluded,
  isArray,
  isCollection,
  isGeneric,
  isNullable,
  nullable,
  arrayName,
  presenceOf,
  arrayIn,
  sortParts,
} from '@verifyscript/ir';
import { canRunFirst } from './evaluation-order.js';
import { parameterCall } from './function-parameters.js';
import { builtIn } from './extensions.js';
import { harmless } from './harmless.js';
import { isFunctionValue, strip } from './inner-functions.js';
import { changesArgument, functionArgument, isScalar, returnsClosure } from './local-functions.js';
import { collectionFields, objectLiteralDefault, parameterKey } from './records.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { entryOnly, entryScalars, isEntryCall } from './entry-value.js';
import type { Scope } from './loop-inference.js';
import { splitArray } from './lower-strings.js';
import { joined, literalArgument, widened } from './lower-arrays.js';
import { typedParameter } from './typed-callbacks.js';
import { aliasCall } from './lower-math.js';
import { bufferIdentity, guardOf, matchInput, nestedPath, objectPath } from './lower-objects.js';
import {
  armOf,
  checkFields,
  dataFields,
  elementsArgument,
  hasObject,
  mapArgument,
  mapSorts,
  missableArray,
  noArray,
  nullableArgument,
  objectValue,
  recordArgument,
  unbound,
} from './lower-records.js';
import { overloadResult } from './overloads.js';
import { parameterType } from './signature-types.js';
import { literalRows } from './record-storage.js';
import { handedOver, isCallable, pickedLocals, unreadParameter } from './read-keys.js';
import { valueSymbol, type CheckedFunction } from './module-scope.js';
import {
  convert,
  hasCall,
  isUndefined,
  marker,
  narrowTo,
  nothing,
  once,
  parameterName,
  type Lowering,
  type Mode,
  type Signature,
  type Use,
} from './lowering.js';
import { checkFieldConstraints, givenRecord, givenRecords } from './generic-fields.js';
import { common, numeric, parameterName as typeParameterName, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { fromParse, givesPromise, immutable, isAsync, reachesTrusted, refuseUnawaited } from './lower-await.js';

// Admit a small syntactic subset whose runtime behaviour cannot depend on
// captures, exceptions, calls or writes. The solver still has to prove growth.
function checkCallback(
  arg: ts.Expression,
  candidate: Signature | undefined,
  checker: ts.TypeChecker,
  generic: boolean,
  contract?: Fn['callbackContract'],
) {
  if (!candidate || candidate.declaration.getSourceFile() !== arg.getSourceFile())
    fail(arg, 'Expected a named callback declared in this module');
  const { declaration, fn } = candidate;
  const [input, context] = declaration.parameters;
  const field = contextField(context?.type);
  if (
    fn.spec ||
    fn.lemma ||
    fn.trusted ||
    fn.promise ||
    declaration.parameters.length !== (generic ? 2 : 1) ||
    (generic && context?.type?.kind !== ts.SyntaxKind.BigIntKeyword && !field) ||
    input.type?.kind !== ts.SyntaxKind.BigIntKeyword ||
    fn.sort !== 'bigint' ||
    candidate.objects.size
  )
    fail(
      arg,
      generic ? 'Expected a bigint step with a bigint or readonly record context' : 'Expected a unary bigint callback',
    );
  const body = declaration.body!;
  const statements = ts.isBlock(body) ? body.statements : [];
  for (const stmt of statements.slice(0, -1)) {
    if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
      const kind = marker(checker, stmt.expression);
      if (kind === 'requires' && contract) continue;
      if (kind === 'requires') fail(arg, 'Callback obligation failed: preconditions are unsupported');
      if (kind === 'ensures') continue;
    }
    fail(arg, 'Unsupported callback body: expected a single pure arithmetic return');
  }
  function arithmetic(node: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(node)) return arithmetic(node.expression);
    if (ts.isIdentifier(node)) {
      const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
      return binding === input || (!!context && !field && binding === context);
    }
    if (
      field &&
      ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      checker.getSymbolAtLocation(node.expression)?.valueDeclaration === context
    )
      return node.name.text === field;
    if (ts.isBigIntLiteral(node)) return true;
    if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.MinusToken && arithmetic(node.operand);
    return (
      ts.isBinaryExpression(node) &&
      ['+', '-', '*'].includes(node.operatorToken.getText()) &&
      arithmetic(node.left) &&
      arithmetic(node.right)
    );
  }
  const last = statements.at(-1);
  const result = ts.isBlock(body) ? last && ts.isReturnStatement(last) && last.expression : body;
  if (!result || !arithmetic(result)) fail(arg, 'Unsupported callback body: expected a single pure arithmetic return');
  const loc = location(arg);
  if (contract) (fn.callbackObligations ??= []).push({ contract, loc });
  else fn.growthObligation ??= loc;
  return { name: fn.name, loc, field };
}

// A check of a rounding error, such as `withinUlps(actual, expected, 4)`.
function errorBudget(lowering: Lowering, node: ts.CallExpression, op: string, scope: Scope, mode: Mode): Typed {
  const { float64 } = lowering;
  const loc = location(node);
  if (!float64 || !lowering.proofContext(mode)) fail(node, 'Expected a binary64 proof context');
  const budget = node.arguments.at(-1);
  if (
    node.arguments.length !== (op === 'withinMidpoint' ? 4 : 3) ||
    !budget ||
    !ts.isNumericLiteral(budget) ||
    !Number.isFinite(Number(budget.text)) ||
    (op === 'withinUlps' && !Number.isSafeInteger(Number(budget.text)))
  )
    fail(node, 'Expected explicit nonnegative finite literal tolerance (safe integer for ULP)');
  const args = node.arguments.map((arg) => lowering.expected(arg, scope, mode, 'float64'));
  return { sort: 'boolean', expr: { kind: 'math', loc, method: op, args } };
}

// `forall(lo, hi, (i) => e)` or `exists(lo, hi, (i) => e)`.
function quantifier(
  lowering: Lowering,
  node: ts.CallExpression,
  op: 'forall' | 'exists',
  scope: Scope,
  mode: Mode,
): Typed {
  const { checker, mixed, float64 } = lowering;
  const loc = location(node);
  if (float64 && !mixed) fail(node, 'Quantifiers need integer bounds and are unsupported in float64 mode');
  if (!lowering.proofContext(mode)) fail(node, 'Quantifiers are proof-only');
  const [lo, hi, predicate] = node.arguments;
  if (
    node.arguments.length !== 3 ||
    !ts.isArrowFunction(predicate) ||
    predicate.parameters.length !== 1 ||
    predicate.modifiers?.length ||
    predicate.typeParameters ||
    ts.isBlock(predicate.body)
  )
    return fail(node, 'Expected a bounded quantifier with a one-parameter expression predicate');
  const param = parameterName(predicate.parameters[0]);
  if (primitive(checker.getTypeAtLocation(param), param) !== 'number')
    fail(param, 'Expected a numeric quantifier index');
  const range = new Map(scope);
  const index = lowering.introduce(param, range);
  const every: Mode = { ...mode, quantified: true };
  const start = lowering.expected(lo, scope, every, 'number');
  const upper = lowering.expected(hi, scope, every, 'number');
  const typed = typedParameter(lowering, predicate.parameters[0], index, 'number');
  const holds = lowering.expected(predicate.body, range.set(index, typed.sort), every, 'boolean');
  const body = typed.check?.({ sort: 'boolean', expr: holds }).expr ?? holds;
  return { sort: 'boolean', expr: { kind: 'quantifier', loc, op, name: index, lower: start, upper, body } };
}

const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });

/** The value is an integer from 0 to `limit`. */
function inRange({ sort, expr: value }: Typed, limit: number): Expr {
  const { loc } = value;
  const floating = sort !== 'number';
  const bound = (n: number): Expr => ({ kind: 'literal', value: n, floating, loc });
  const inside = binary('&&', binary('<=', bound(0), value), binary('<=', value, bound(limit)));
  const whole: Expr = { kind: 'math', method: 'isSafeInteger', args: [value], loc };
  return floating ? binary('&&', whole, inside) : inside;
}

// `uintRange(e, n)`: an integer from 0 to n.
function uintRange(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed {
  if (!lowering.proofContext(mode)) fail(node, 'uintRange is proof-only');
  const [arg, limit] = node.arguments;
  if (node.arguments.length !== 2 || !ts.isNumericLiteral(limit!) || !Number.isSafeInteger(Number(limit.text)))
    return fail(node, 'Expected uintRange(value, limit) with a safe integer literal as the limit');
  return { sort: 'boolean', expr: inRange(lowering.expression(arg!, scope, mode), Number(limit.text)) };
}

// `validCapacity(e)`. The capacity of a sequence is an integer, so the comparison is one of integers too.
function validCapacity(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed {
  if (node.arguments.length !== 1) fail(node, 'Expected validCapacity(value)');
  const value = lowering.expected(node.arguments[0]!, scope, mode, 'float64');
  const { loc } = value;
  const whole: Expr = { kind: 'math', method: 'isSafeInteger', args: [value], loc };
  const integer: Expr = { kind: 'convert', target: 'number', operand: value, loc };
  return { sort: 'boolean', expr: binary('&&', whole, inRange({ sort: 'number', expr: integer }, 0xffffffff)) };
}

// The contract functions over the elements of an array of floats.
const arrayFacts = ['noNaN', 'someAtLeast', 'firstMinimum', 'firstMaximum'];
function arrayFact(lowering: Lowering, node: ts.CallExpression, op: string, scope: Scope, mode: Mode): Typed {
  const loc = location(node);
  if (!lowering.proofContext(mode)) fail(node, op + ' is proof-only');
  const [array, bound] = node.arguments;
  const name = array && ts.isIdentifier(array) ? lowering.irName(array) : '';
  const sort = scope.get(name);
  if (sort !== 'float64[]' && sort !== 'float32[]') return fail(array ?? node, 'Expected an array of float64 values');
  const variable = (id: string): Expr => ({ kind: 'var', name: id, loc });
  const upper: Expr = { kind: 'length', name, loc };
  if (op === 'firstMinimum' || op === 'firstMaximum') {
    const [less, empty] = op === 'firstMinimum' ? ['<', Infinity] : ['>', -Infinity];
    const [x, best] = [variable('#element'), variable('#best')];
    const body: Expr = { kind: 'conditional', test: binary(less, x, best), yes: x, else: best, loc };
    const init: Expr = { kind: 'literal', value: empty, floating: true, loc };
    const fold = { name, acc: '#best', element: '#element', init, body, invariants: [], upper };
    return { sort: 'float64', expr: { kind: 'reduce', loc, ...fold } };
  }
  const index = '#index';
  const element: Expr = { kind: 'index', name, index: variable(index), loc };
  const some = op === 'someAtLeast';
  const body = some
    ? binary('>=', element, lowering.expected(bound!, scope, { ...mode, quantified: true }, 'float64'))
    : binary('===', element, element);
  const lower: Expr = { kind: 'literal', value: 0, loc };
  return {
    sort: 'boolean',
    expr: { kind: 'quantifier', loc, op: some ? 'exists' : 'forall', name: index, lower, upper, body },
  };
}

/** Recognize uintRange and its explicit equivalent in a conjunction of entry requirements. */
export function rangedParameters(node: CheckedFunction, checker: ts.TypeChecker) {
  const found = new Set<ts.Node>();
  const safe = new Set<ts.Node>();
  const lower = new Set<ts.Node>();
  const upper = new Set<ts.Node>();
  const record = (set: Set<ts.Node>, arg: ts.Expression | undefined) => {
    const binding = arg && ts.isIdentifier(arg) && checker.getSymbolAtLocation(arg)?.valueDeclaration;
    if (binding) set.add(binding);
  };
  const read = (clause: ts.Expression): void => {
    if (ts.isParenthesizedExpression(clause)) return read(clause.expression);
    if (ts.isBinaryExpression(clause)) {
      const { left, right, operatorToken } = clause;
      if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        read(left);
        read(right);
      }
      if (!ts.isNumericLiteral(right) || !Number.isSafeInteger(Number(right.text))) return;
      if (operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken && Number(right.text) === 0) record(lower, left);
      if (operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken) record(upper, left);
    }
    if (!ts.isCallExpression(clause)) return;
    const [arg] = clause.arguments;
    if (marker(checker, clause) === 'uintRange') record(found, arg);
    const access = clause.expression;
    if (
      ts.isPropertyAccessExpression(access) &&
      access.name.text === 'isSafeInteger' &&
      ts.isIdentifier(access.expression) &&
      access.expression.text === 'Number' &&
      builtIn(checker.getSymbolAtLocation(access.expression)?.valueDeclaration)
    )
      record(safe, arg);
  };
  for (const stmt of ts.isBlock(node.body!) ? node.body.statements : []) {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) break;
    const [clause] = stmt.expression.arguments;
    if (marker(checker, stmt.expression) === 'requires' && clause) read(clause);
  }
  return node.parameters.filter((p) => found.has(p) || (safe.has(p) && lower.has(p) && upper.has(p)));
}

// A call of the callback parameter.
function increase(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed {
  const { checker, declaration, fn } = lowering;
  const loc = location(node);
  if (fn.callbackContext) {
    const context = node.arguments[1];
    if (
      !context ||
      !ts.isIdentifier(context) ||
      checker.getSymbolAtLocation(context)?.valueDeclaration !== declaration.parameters[2]
    )
      fail(node, 'Forward the unchanged callback context');
  }
  if (lowering.proofContext(mode) || mode.loopTest || node.arguments.length !== (fn.callbackContext ? 2 : 1))
    fail(node, 'Expected one bigint callback argument in executable code');
  return {
    sort: 'bigint',
    expr: {
      kind: 'increase',
      loc,
      ...(fn.callbackContract && { contract: fn.callbackContract }),
      operand: lowering.expected(node.arguments[0], scope, mode, 'bigint'),
    },
  };
}

/** The array that a function gets for an argument. It gets the values of a local Set, as of a Set parameter. */
export function arrayArgument(lowering: Lowering, arg: ts.Expression, scope: Scope): Param['sort'] | undefined {
  const sort = lowering.isName(arg) ? scope.get(lowering.nameOf(arg)) : undefined;
  if (!isCollection(sort)) return sort;
  const { key, value } = collectionParts(sort);
  return value ? undefined : arrayOf(key as Scalar);
}

/**
 * What each type parameter of a called function stands for: the sort that holds every argument given for it. A contract
 * holds for each type, so the choice only decides how a value is represented.
 */
export function instantiation(
  lowering: Lowering,
  node: ts.CallExpression,
  fn: Fn,
  inputs: string[],
  rest: number,
  offset: number,
  scope: Scope,
  mode: Mode,
) {
  const { checker, policy } = lowering;
  const types: TypeArguments = {};
  // An argument is lowered only once.
  const lowered = new Map<ts.Expression, Typed>();
  const parameter = (sort: Param['sort']) =>
    isCollection(sort) ? undefined : isArray(sort) ? elementSort(sort) : sort;
  for (const type of node.typeArguments ?? [])
    if (holdsAny(checker.getTypeFromTypeNode(type), checker))
      fail(type, 'The type any cannot be a type argument, because TypeScript accepts every value for it');
    else if (numericAnnotationName(scalarAnnotation(type), checker))
      fail(type, 'A numeric type cannot be a type argument. Annotate the result of the call instead');
    else declared('number', type, checker, policy);
  const learn = (own: Sort, arg: ts.Expression, given: Sort) => {
    const { base, ...nil } = sortParts(own);
    if (!isGeneric(base)) return;
    if (given === 'object') fail(arg, 'An object cannot be an argument for a type parameter here');
    // What the parameter admits beside T is not part of T.
    const parts = sortParts(given);
    const value = nullable(parts.base, {
      null: parts.null && !nil.null,
      undefined: parts.undefined && !nil.undefined,
    });
    const before = types[base] && sortParts(types[base]).base;
    if (before && parts.base && before !== parts.base && (recordFields(before) || recordFields(parts.base)))
      fail(
        arg,
        `The arguments give the type parameter ${typeParameterName(base)} of ${declaredName(fn.name)} objects of different types. Declare them with one type, or with the same fields of the same types`,
      );
    if (value) types[base] = types[base] ? common(types[base], value, arg, fail) : value;
  };
  for (const [i, input] of inputs.entries()) {
    const arg = node.arguments[offset + i];
    if (!arg) continue;
    const map = fn.records?.find((r) => r.name === input && r.map)?.sort as Shape | undefined;
    if (map) {
      const generic = (sort: Sort | Shape): sort is Sort => typeof sort === 'string' && isGeneric(sortParts(sort).base);
      if (!map.some(({ sort }) => generic(sort))) continue;
      const given = mapSorts(lowering, arg, scope);
      map.forEach(({ sort }, at) => generic(sort) && learn(sort, arg, given[at]!));
      continue;
    }
    const sort = fn.params.find((p) => p.name === input)?.sort;
    const own = sort && parameter(sort);
    const base = own && sortParts(own).base;
    if (!own || !isGeneric(base)) continue;
    if (i === rest) {
      // Infer from the elements at this call, including every named spread.
      // Cache ordinary arguments so the array construction uses the same reads.
      for (const item of node.arguments.slice(offset + i)) {
        if (ts.isSpreadElement(item)) {
          const sort = arrayArgument(lowering, item.expression, scope);
          if (!isArray(sort)) return fail(item, 'Spread a named array of scalars for a generic rest parameter');
          learn(own, item, elementSort(sort));
        } else {
          const value = lowering.expression(item, scope, mode);
          lowered.set(item, value);
          learn(own, item, value.sort);
        }
      }
    } else if (isArray(sort)) {
      const records = givenRecords(lowering, arg, typeParameterName(base), declaredName(fn.name));
      if (records) lowered.set(arg, records);
      const array = records ? undefined : arrayArgument(lowering, arg, scope);
      if (!records && !isArray(array)) return fail(arg, 'Expected the name of an array of scalars');
      learn(own, arg, records?.sort ?? elementSort(array as ArraySort));
    } else {
      const value =
        givenRecord(lowering, arg, typeParameterName(base), declaredName(fn.name)) ??
        lowering.expression(arg, scope, mode);
      lowered.set(arg, value);
      learn(own, arg, value.sort);
    }
  }
  for (const sort of [...fn.params.map((p) => p.sort), fn.arrayResult ?? fn.sort]) {
    const own = parameter(sort);
    const base = own && sortParts(own).base;
    if (!isGeneric(base)) continue;
    const parts = types[base] && sortParts(types[base]);
    if (!parts?.base)
      return fail(
        node,
        `The arguments do not say what the type parameter ${typeParameterName(base)} of ${declaredName(fn.name)} is. Pass a value that is not just null or undefined`,
      );
    // An unknown value can be anything, as a value of a type parameter without a constraint.
    const has = parts.base === 'unknown' ? [] : isGeneric(parts.base) ? excluded(parts.base) : undefined;
    const number = has ? !has.includes('number') : numeric(parts.base);
    const admits = {
      null: parts.null || (has && !has.includes('null')),
      undefined: parts.undefined || (has && !has.includes('undefined')),
      number,
    };
    for (const kind of excluded(base))
      if (admits[kind as keyof typeof admits])
        fail(
          node,
          `The type parameter ${typeParameterName(base)} of ${declaredName(fn.name)} has no value that is ${kind === 'number' ? 'a number' : kind}, but this argument can be one`,
        );
  }
  const sortOf = <S extends Param['sort']>(sort: S): S => {
    try {
      return instantiateSort(sort, types);
    } catch (error) {
      if (error instanceof NullableElements) fail(node, error.message);
      throw error;
    }
  };
  if (fn.arrayResult) sortOf(fn.arrayResult);
  return { types: Object.keys(types).length ? types : undefined, lowered, sortOf };
}

/** The index with a call, if any, in the path to an object. */
function indexCall(lowering: Lowering, node: ts.Expression | undefined): ts.Expression | undefined {
  if (!node) return;
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isPropertyAccessExpression(node))
    return indexCall(lowering, node.expression);
  if (!ts.isElementAccessExpression(node) || lowering.updates.has(node.argumentExpression)) return;
  return hasCall(node.argumentExpression, lowering.checker) ? node.argumentExpression : undefined;
}

/** `c ? a : b` or `a ?? b` as the argument for an object, without its parentheses. */
function choice(node: ts.Expression | undefined): ts.ConditionalExpression | ts.BinaryExpression | undefined {
  if (!node) return;
  if (ts.isParenthesizedExpression(node)) return choice(node.expression);
  const nullish = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;
  return nullish || ts.isConditionalExpression(node) ? node : undefined;
}

/** The expressions that give an object to an argument: the argument itself, or the ones in an object literal. */
function objectsIn(lowering: Lowering, given: ts.Expression | undefined, shape: Shape): ts.Expression[] {
  if (!given) return [];
  let node = armOf(lowering, given);
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isObjectLiteralExpression(node)) return [given];
  return dataFields(node).flatMap(([name, value]) => {
    const field = shape.find((f) => f.name === name);
    return field && typeof field.sort !== 'string' ? objectsIn(lowering, value, field.sort) : [];
  });
}

const givenFunction = (input: string, name: string) =>
  `${input} of ${name} can be a function, and this one could change something. Leave it out, or pass undefined or a function that is a parameter, as in options?.in`;

// A later default substitutes this argument. Never duplicate a user call, a read through a
// reference, or a computation that can run user code. Local scalar bindings cannot be
// assigned by another argument of a supported call.
function repeatableArgument(expr: Expr): boolean {
  switch (expr.kind) {
    case 'literal':
      return true;
    case 'var':
      return !expr.guard;
    case 'convert':
    case 'unary':
      return repeatableArgument(expr.operand);
    case 'binary':
      return repeatableArgument(expr.left) && repeatableArgument(expr.right);
    case 'math':
      // No user code, approximation, iteration or fresh result on the repeated evaluation.
      return (
        !expr.spread &&
        !expr.quotient &&
        [
          'abs',
          'min',
          'max',
          'floor',
          'ceil',
          'round',
          'trunc',
          'isNaN',
          'isFinite',
          'isInteger',
          'isSafeInteger',
        ].includes(expr.method) &&
        expr.args.every(repeatableArgument)
      );
    default:
      return false;
  }
}

/** Whether a declaration is the constant of a `@snapshot` tag. */
export const isSnapshot = (d: ts.Node, checker: ts.TypeChecker): d is ts.VariableDeclaration =>
  ts.isVariableDeclaration(d) &&
  !!d.initializer &&
  ts.isCallExpression(d.initializer) &&
  marker(checker, d.initializer) === 'snapshot';

/**
 * The first name in `old(e)` or a snapshot that is no scalar parameter of the function and no snapshot. A postcondition
 * reads such a parameter as it is at entry, also if the body assigns it. An object or a collection is read as it is at
 * the return.
 */
export function unlikeEntry(lowering: Lowering, node: ts.Node, scope: Scope): ts.Node | undefined {
  const { checker, declaration } = lowering;
  if (ts.isIdentifier(node)) {
    const own = valueSymbol(node, checker)?.valueDeclaration;
    if (!own || !ts.findAncestor(own, (at) => at === declaration)) return;
    const entry = isSnapshot(own, checker) || (ts.isParameter(own) && own.parent === declaration);
    return entry && isScalar(scope.get(lowering.irName(node))) ? undefined : node;
  }
  return ts.forEachChild(node, (child) => unlikeEntry(lowering, child, scope));
}

/** Whether a call can pass library objects to a function. Its inputs are known once it is lowered. */
function checkObjectCall(lowering: Lowering, node: ts.CallExpression, target: Signature) {
  const { lower, methods, signatures } = lowering;
  // The bytes of a DataView or a Buffer are no input of their own.
  const reads = [...target.objects.values()].some((library) => !!library.elements || library.methods.size > 0);
  if (reads || methods || !lower || signatures.get(target.fn.name) !== target)
    fail(node, 'Calls to functions with library object parameters are unsupported');
  if (target.fn.callback || target.fn.callbackContext || node.arguments.some(ts.isSpreadElement))
    fail(node, 'Pass each library object as an argument of its own');
  const problem = lower(target);
  if (problem) fail(node, problem);
}

/** The path of a library object that a call passes for `input`. */
function libraryArgument(
  lowering: Lowering,
  node: ts.CallExpression,
  arg: ts.Expression | undefined,
  target: Signature,
  input: string,
) {
  const path = arg && objectPath(lowering, arg);
  if (!path) return fail(arg ?? node, `Expected a library object, such as a parameter, for ${input}`);
  const { params } = target.fn;
  const takesNull = params.some(({ name }) => name === input + ' !== null');
  const own = path + ' !== null';
  const guard = guardOf(lowering, path).filter((flag) => !takesNull || flag !== own);
  if (guard.length && !params.some(({ name }) => ofObject(name, input)))
    fail(arg, `${path} can be null, so it cannot be passed. Use a parameter for the object`);
  // The methods of an object without a contract can change what is known of another library object.
  if (target.objects.get(input)!.unknown !== lowering.objects.get(path)!.unknown)
    fail(arg, `${arg.getText()} has another type than ${input}, and no contract says what its methods change`);
  return { arg, input, path, guard };
}

/** Whether an input of a function belongs to the library object of a parameter. */
const ofObject = (name: string, input: string) => name.startsWith(input + '.') || name === input + ' !== null';

/** The input `name` of the called function as that of the library object that the caller passes. */
function libraryField(
  lowering: Lowering,
  { arg, input, path, guard }: ReturnType<typeof libraryArgument>,
  { name, sort }: Param,
  callee: string,
): Expr {
  const loc = location(arg);
  // One of the inputs asks for the object.
  const checked = guard.length ? { guard: guard.splice(0) } : {};
  if (name === input + ' !== null') {
    const own = lowering.guards.get(path)?.includes(name.replace(input, path));
    return own ? { kind: 'var', name: path + ' !== null', loc, ...checked } : { kind: 'literal', value: true, loc };
  }
  const selector = /^(?:(.*?)\.)??(matches|has)\((".*")\)$/s.exec(name.slice(input.length + 1));
  if (selector) {
    let owner = path;
    for (const key of selector[1]?.split('.') ?? []) owner = nestedPath(lowering, owner, key, arg);
    const match = matchInput(lowering, owner, JSON.parse(selector[3]!) as string, selector[2]);
    lowering.fieldsRead.add(match);
    return { kind: 'var', name: match, loc, ...checked };
  }
  const flag = name.endsWith(' !== null') ? ' !== null' : '';
  const keys = name.slice(input.length + 1, flag ? -flag.length : undefined).split('.');
  let owner = path;
  for (const key of keys)
    if (lowering.objects.get(owner)?.objects.has(key)) owner = nestedPath(lowering, owner, key, arg);
    else if (key === '#buffer') owner = bufferIdentity(lowering, owner) ?? fail(arg, 'Expected an ArrayBuffer');
    else owner += '.' + key;
  const own = lowering.fn.params.find((p) => p.name === owner + flag);
  if (own?.sort !== sort)
    return fail(arg, `${callee} reads ${keys.join('.')}, which the contract of ${arg.getText()} does not have`);
  lowering.fieldsRead.add(owner + flag);
  return { kind: 'var', name: owner + flag, loc, ...checked };
}

/**
 * Refuse to pass the result of a parse, or a part of it, to a function that runs a trusted one with a change of its
 * argument. The caller keeps what it knows of the result while it waits.
 */
function refuseKept(lowering: Lowering, node: ts.CallExpression, target: Signature) {
  const { checker } = lowering;
  const kept = (at: ts.Node): ts.Node | undefined =>
    ts.isExpression(at) && !immutable(checker.getTypeAtLocation(at)) && fromParse(at, checker)
      ? at
      : ts.forEachChild(at, kept);
  const given = node.arguments.map(kept).find((at) => at);
  const changes = (each: Signature) => changesArgument(each.declaration as CheckedFunction, checker);
  const name = given && reachesTrusted(lowering, target, changes);
  if (name)
    fail(
      given,
      `${name} is trusted and changes an argument, and ${given.getText()} is expected to stay as it is parsed`,
    );
}

/** The escapes whose value TypeScript gives. The tag gets undefined as the text for an escape that JavaScript has not. */
const escapes = /\\(?:[bfnrtv\\'"`$\n]|0(?!\d)|x[\da-f]{2}|u[\da-f]{4})/gi;

/** The texts between the values of a tagged template, as the array that the tag gets. */
function templateTexts({ template }: ts.TaggedTemplateExpression): Expr {
  const parts = ts.isTemplateExpression(template)
    ? [template.head, ...template.templateSpans.map((span) => span.literal)]
    : [template];
  const values = parts.map((part): Expr => {
    if (part.getText().replace(escapes, '').includes('\\'))
      fail(part, 'This escape in a tagged template is unsupported');
    return { kind: 'literal', value: part.text, loc: location(part) };
  });
  return { kind: 'elements', sort: 'string[]', values, loc: location(template) };
}

/** A template with a function of the project as its tag, which is a call with the texts and then the values. */
export function taggedCall(
  lowering: Lowering,
  node: ts.TaggedTemplateExpression,
  scope: Scope,
  mode: Mode,
  use: Use,
): Typed {
  const target = ts.isIdentifier(node.tag) ? lowering.signatureOf(node.tag) : undefined;
  if (!target) return fail(node.tag, 'The tag of a template has to be the name of a function that is checked');
  const { fn, declaration, objects } = target;
  const [texts] = declaration.parameters;
  const type = texts && !texts.dotDotDotToken && !texts.initializer && parameterType(texts, lowering.checker);
  const input = texts && fn.params.find((p) => p.name === parameterKey(texts));
  // JavaScript freezes the array.
  if (!type || input?.sort !== 'string[]' || !arrayType(type, lowering.checker)?.readonly)
    return fail(node.tag, 'The first parameter of the tag of a template has to be a TemplateStringsArray');
  const last = declaration.parameters.at(-1)!;
  const scalars = ({ name, sort }: Param) =>
    name === input.name ||
    (last.dotDotDotToken && name === parameterKey(last)) ||
    !(isArray(sort) || isCollection(sort));
  if (objects.size || fn.records || fn.functions || fn.callback || !fn.params.every(scalars))
    return fail(node.tag, 'The tag of a template can take only its texts and scalars');
  const values = ts.isTemplateExpression(node.template)
    ? node.template.templateSpans.map(({ expression }) => expression)
    : [];
  // The checker of TypeScript still finds the template in it.
  const call = Object.assign(Object.create(node), { expression: node.tag, arguments: [node.template, ...values] });
  return functionCall(lowering, call as ts.CallExpression, scope, mode, use);
}

// A call by name: a proof operation, the callback parameter or a verified function.
export function functionCall(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  around: Use,
): Typed {
  const { checker, declaration, fn, mutable } = lowering;
  const loc = location(node);
  const started = lowering.started.get(node);
  const use = { ...around, ...started };
  const op = marker(checker, node);
  if (op && errorChecks.includes(op)) return errorBudget(lowering, node, op, scope, mode);
  if (op === 'forall' || op === 'exists') return quantifier(lowering, node, op, scope, mode);
  if (op === 'uintRange') return uintRange(lowering, node, scope, mode);
  if (op === 'validCapacity' && lowering.proofContext(mode)) return validCapacity(lowering, node, scope, mode);
  if (op && arrayFacts.includes(op)) return arrayFact(lowering, node, op, scope, mode);
  if (fn.callback && checker.getSymbolAtLocation(node.expression)?.valueDeclaration === declaration.parameters[0])
    return increase(lowering, node, scope, mode);
  const applied = parameterCall(lowering, node, scope, mode, use.statement);
  if (applied) return applied;
  const target = lowering.signatureOf(node.expression);
  // A postcondition reads the parameters as they are at entry, so the value is that of the argument.
  if (isEntryCall(node, checker)) {
    if (!mode.inContract) fail(node, entryOnly);
    const value = node.arguments[0]!;
    const other = givesPromise(declaration) ? undefined : unlikeEntry(lowering, value, scope);
    return other ? fail(other, entryScalars) : lowering.expression(value, scope, mode, use);
  }
  if (!target) {
    const alias = aliasCall(lowering, node, scope, mode);
    if (alias) return alias;
    const callee = lowering.functionName(node.expression);
    if (callee)
      fail(node, `Cannot check ${declaredName(fn.name)} because ${declaredName(callee)} has no checked signature`);
    return fail(node, 'Only direct calls to verified functions are supported');
  }
  if (returnsClosure(target.declaration, lowering.checker))
    fail(node, 'A returned closure has no checked call contract or stable identity');
  if (givesPromise(target.declaration)) {
    refuseUnawaited(lowering, node);
    refuseKept(lowering, node, target);
  }
  if (target.fn.params.some((p) => p.name.includes('.#symbol:')))
    fail(node, 'A checked call cannot supply symbol-keyed fields');
  if (target.uncallable)
    fail(
      node,
      `Write the call of ${target.fn.name} as a statement of its own, after return or as a branch of a conditional, so that it can be proved unreachable`,
    );
  if (target.fn.lemma) {
    if (!use.lemma) fail(node, 'Call a lemma only as a standalone proof statement');
  } else if (target.returnsVoid && !use.statement) fail(node, 'Void functions cannot be used as values');
  else if (target.fn.spec) {
    if (!lowering.proofContext(mode)) fail(node, 'Specification functions are proof-only');
    if (
      fn.spec &&
      target.declaration.getSourceFile() === declaration.getSourceFile() &&
      target.declaration.getStart() >= declaration.getStart()
    )
      fail(node, 'Specifications can only reference earlier specifications');
  } else if (started && !mode.inContract) {
    // The statement of the `await` checks what the call needs, for each element of an array.
  } else if (mode.inCallback) {
    const helper = target.fn;
    const [input] = helper.params;
    const [arg] = node.arguments;
    const source = target.declaration;
    // A closed primitive transformation can be opaque to the caller.
    // Check the helper independently and keep the dependency in the call graph.
    if (
      !mode.inContract &&
      !mode.inAssertion &&
      ts.isArrowFunction(source) &&
      ts.isIdentifier(node.expression) &&
      helper.body.length &&
      !helper.requires.length &&
      !helper.trusted &&
      !helper.promise &&
      !helper.generator &&
      helper.sort === 'string' &&
      helper.params.length === 1 &&
      input?.sort === 'string' &&
      !input.refinement &&
      !input.range &&
      source.parameters.length === 1 &&
      !source.parameters[0]!.dotDotDotToken &&
      ts.isIdentifier(source.parameters[0]!.name) &&
      node.arguments.length === 1 &&
      arg &&
      !ts.isSpreadElement(arg)
    ) {
      const unsafe = (n: ts.Node): boolean => {
        if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
          const binding = checker.getSymbolAtLocation(n)?.valueDeclaration;
          if (
            !binding ||
            binding.getSourceFile() !== source.getSourceFile() ||
            binding.pos < source.pos ||
            binding.end > source.end
          )
            return true;
        }
        return (
          n.kind === ts.SyntaxKind.ThisKeyword ||
          ts.isThrowStatement(n) ||
          ts.isNewExpression(n) ||
          ts.isAwaitExpression(n) ||
          (ts.isCallExpression(n) &&
            (!ts.isPropertyAccessExpression(n.expression) ||
              !['charCodeAt', 'toString'].includes(n.expression.name.text))) ||
          !!ts.forEachChild(n, unsafe)
        );
      };
      if (!unsafe(source.body)) {
        const value = lowering.expression(arg, scope, mode);
        if (value.sort === 'string') {
          const site = location(node);
          ((lowering.outer ?? lowering).fn.passes ??= []).push({ name: helper.name, loc: site, called: true });
          return {
            sort: 'string',
            expr: { kind: 'apply', name: '#mappedText', fresh: true, args: [value.expr], sort: 'string', loc: site },
          };
        }
      }
    }
    fail(node, 'Array callbacks can only call specification functions in contracts');
  } else if ((mode.inContract && !mode.loopTest) || mode.quantified || fn.spec || fn.lemma)
    fail(node, 'Calls inside contracts are unsupported');
  if (target.changedMap) fail(node, 'Calls to functions that change a Map parameter are unsupported');
  if (hasIdentityMap(target.fn)) fail(node, 'Calls to functions with object map parameters are unsupported');
  // A collection result may be the argument itself. Do not allow a caller to treat it as a fresh mutable array.
  if (target.fn.collectionResult)
    fail(node, 'Calls returning a Map or Set are unsupported because the result can share storage with an argument');
  if (target.fn.arrayResult && !use.array) fail(node, 'Bind an array result directly to a const or return it');
  const functionTypes = target.fn.functions ?? {};
  if (isAsync(target.declaration) && target.fn.functions)
    fail(node, 'Calls to functions with a promise parameter are unsupported');
  if (target.objects.size) checkObjectCall(lowering, node, target);
  const generic = !!target.fn.callbackContext;
  const offset = target.fn.callback ? 1 : 0;
  // Record parameters are flattened into one input per field.
  const parameters = target.declaration.parameters.slice(offset, generic ? -1 : undefined);
  const inputs = parameters.map(parameterKey);
  // Ordinary record projection can forward the ordered values of a Set
  // only when the caller already knows the same Set invariants.
  for (const record of target.fn.records ?? []) {
    if (!collectionFields([record])) continue;
    const position = inputs.indexOf(record.name);
    const arg = position < 0 ? undefined : node.arguments[position + offset];
    const symbol = arg && ts.isIdentifier(arg) && checker.getSymbolAtLocation(arg);
    const source = symbol && lowering.recordParams.get(symbol);
    const fields =
      source &&
      !source.array &&
      !source.nil &&
      !source.index &&
      typeof source.sort !== 'string' &&
      symbol.valueDeclaration &&
      ts.isParameter(symbol.valueDeclaration) &&
      source.sort;
    if (
      !fields ||
      record.array ||
      record.nil ||
      typeof record.sort === 'string' ||
      !record.sort.every((field) => {
        if (!collectionFields([field])) return true;
        const own = fields.find((f) => f.name === field.name);
        return (
          field.collection === 'Set' &&
          !field.nil &&
          !field.when &&
          own?.collection === 'Set' &&
          !own.nil &&
          !own.when &&
          own.sort === field.sort
        );
      })
    )
      fail(
        node,
        'Pass the Map or Set as a separate parameter or forward a record parameter with matching required Set fields',
      );
  }
  // Omitted trailing arguments take their constant defaults or are undefined.
  const defaults = parameters.map((p) => objectLiteralDefault(p, checker, lowering.constants) ?? p.initializer);
  const unreadInputs = parameters.map((p) => unreadParameter(p, checker));
  // The arguments from a rest parameter on are the elements of its array, which can be empty.
  const rest = parameters.at(-1)?.dotDotDotToken ? inputs.length - 1 : -1;
  const optional = inputs.map((input, i) => {
    if (unreadInputs[i] || i === rest) return true;
    const sort = target.fn.params.find((p) => p.name === presenceOf(input) || p.name === input)?.sort;
    return sort === 'unknown' || (isNullable(sort) && sortParts(sort).undefined);
  });
  if (rest >= 0 && node.arguments.slice(0, rest + offset).some(ts.isSpreadElement))
    fail(node, 'A spread cannot supply a fixed parameter. Pass each argument before the rest parameter separately');
  const given =
    node.arguments.length > rest && rest >= 0 ? inputs.length : node.arguments.length - offset - Number(generic);
  if (
    given > inputs.length ||
    (given < inputs.length && (offset || generic || defaults.slice(given).some((d, i) => !d && !optional[given + i])))
  )
    fail(
      node,
      target.trusted?.package
        ? `The declaration of ${target.fn.name} does not show the defaults of its parameters. Pass every argument`
        : given > inputs.length
          ? `The implementation of ${target.fn.name} takes fewer arguments, although ${ts.isArrowFunction(target.declaration) ? 'its type' : 'an overload'} takes more`
          : 'Wrong argument count',
    );
  const passedTo = (i: number) => {
    const arg = node.arguments[offset + i];
    return arg && armOf(lowering, arg);
  };
  // The call has to stay the outer expression for a result that is an object or an array.
  const objects =
    lowering.nullable && !target.fn.fields && !target.fn.recordResult && !target.fn.arrayResult
      ? inputs.flatMap((input, i) => {
          const shape = target.fn.records?.find((r) => r.name === input && !r.array);
          return shape ? objectsIn(lowering, node.arguments[offset + i], shape.sort as Shape) : [];
        })
      : [];
  // Each field of an object is an input, and all of them read the same element. A method could change what is read
  // before the index. An object literal keeps the index in its place.
  const index = objects
    .filter((given) => node.arguments.includes(given))
    .map((given) => {
      const arg = armOf(lowering, given);
      const chosen = choice(arg);
      return indexCall(lowering, chosen && ts.isBinaryExpression(chosen) ? chosen.left : arg);
    })
    .find(Boolean);
  // Each arm of a choice gets the call, so what is in it counts by its own place.
  const parts = (e: Expr): Expr[] =>
    e.kind === 'binding' || byPlace(e.loc, loc) === 0 ? children(e).flatMap(parts) : [e];
  const runFirst = (part: ts.Expression, value: Expr, name: string, result: Expr[]) => {
    if (canRunFirst(part, node, { values: [value], name, result: result.flatMap(parts) })) return;
    const text = part.getText();
    fail(
      part,
      `JavaScript evaluates what is to the left of ${text} in this call first. Store ${text} in a const before the call`,
    );
  };
  if (index) {
    const value: Typed = { sort: 'number', expr: lowering.expected(index, scope, mode, 'number') };
    return once(lowering, value, (at) => {
      lowering.updates.set(index, at);
      const result = functionCall(lowering, node, scope, mode, use);
      lowering.updates.delete(index);
      runFirst(index, value.expr, at.expr.kind === 'var' ? at.expr.name : '', [result.expr]);
      return result;
    });
  }
  // An object has no value of its own, so each arm gets a call.
  for (const given of objects) {
    const chosen = choice(armOf(lowering, given));
    if (!chosen) continue;
    const conditional = ts.isConditionalExpression(chosen);
    const test = conditional
      ? lowering.condition(chosen.condition, scope, mode)
      : hasObject(lowering, chosen.left, scope, mode);
    const outer = lowering.arms.get(given);
    const call = (arm: ts.Expression) => {
      lowering.arms.set(given, arm);
      return functionCall(lowering, node, scope, mode, use);
    };
    const yes = call(conditional ? chosen.whenTrue : chosen.left);
    const no = call(conditional ? chosen.whenFalse : chosen.right);
    if (outer) lowering.arms.set(given, outer);
    else lowering.arms.delete(given);
    runFirst(conditional ? chosen.condition : chosen.left, test, '', [yes.expr, no.expr]);
    return { sort: yes.sort, expr: { kind: 'conditional', test, yes: yes.expr, else: no.expr, loc } };
  }
  const callback = target.fn.callback
    ? checkCallback(
        node.arguments[0],
        lowering.signatureOf(node.arguments[0]),
        checker,
        generic,
        target.fn.callbackContract,
      )
    : undefined;
  if (generic) {
    const context = node.arguments[2];
    const value = callback?.field ? contextValue(context, callback.field) : context;
    if (!value) fail(context, 'Expected a fresh record literal for the callback context');
    // The step was proved for every context. Erasure is safe only for
    // arguments with no calls, checks, side effects or partial arithmetic.
    if (!ts.isBigIntLiteral(value) && !(ts.isIdentifier(value) && scope.get(lowering.irName(value)) === 'bigint'))
      fail(value, 'Expected a bigint literal or binding for the callback context');
    lowering.expected(value, scope, mode, 'bigint');
  }
  const { types, lowered, sortOf } = instantiation(lowering, node, target.fn, inputs, rest, offset, scope, mode);
  const elements = target.fn.arrayResult && sortParts(elementSort(sortOf(target.fn.arrayResult))).base;
  if (recordFields(elements))
    fail(
      node,
      `${declaredName(target.fn.name)} returns an array of a type parameter that this call gives an object. Only a result that is one object, or no object, is supported there`,
    );
  if (types) checkFieldConstraints(node, types, { ...target, name: declaredName(target.fn.name) }, lowering, checker);
  const unread: Expr[] = [];
  const functions = Object.entries(functionTypes).map(([name, type]) => {
    const at = inputs.indexOf(name);
    if (at < 0 || unreadInputs[at] || node.arguments.some(ts.isSpreadElement))
      return fail(node, `Cannot tell which function this call passes for ${name}`);
    const given = { ...type, params: type.params.map((sort) => sortOf(sort)), sort: sortOf(type.sort) };
    return [
      name,
      functionArgument(lowering, node.arguments[offset + at], given, parameters[at]!, scope, target),
    ] as const;
  });
  /** The result can be an array of objects that the call passes, itself or in an object, so it must not change later. */
  const refuseShared = (arg: ts.Expression, values: Expr[]) => {
    const changes = (e: Expr): boolean =>
      e.kind === 'var' ? e.name.includes('[]') && mutable.has(arrayName(e.name)) : children(e).some(changes);
    if ((target.fn.recordResult?.array ?? holdsArray(target.fn)) && values.some(changes))
      fail(
        arg,
        'A mutable local array cannot be passed to a function that returns an array. Pass a copy made with slice',
      );
  };
  const records = (arg: ts.Expression, shape: Shape, i: number) => {
    const given = strip(arg);
    const values = ts.isArrayLiteralExpression(given)
      ? literalRows(lowering, given, shape, scope, mode, unread)
      : elementsArgument(lowering, arg, shape, scope, mode);
    refuseShared(arg, values);
    checkFields(checker, arg, checker.getTypeAtLocation(parameters[i]!), true);
    return values;
  };
  const arrayValues = (arg: ts.Expression, sort: ArraySort, input: string): Expr => {
    // An array of records for a type parameter. See `givenRecords`.
    const given = lowered.get(arg);
    if (given && `${given.sort}[]` === sort) return given.expr;
    if (ts.isTaggedTemplateExpression(arg.parent) && arg.parent.template === arg) return templateTexts(arg.parent);
    if (!target.fn.params.some((p) => p.name === input && p.set)) {
      const literal = literalArgument(lowering, arg, scope, mode, sort);
      if (literal) return literal;
      const split = sort === 'string[]' && splitArray(lowering, arg, scope, mode);
      if (split) return split.expr;
    }
    const own = arrayArgument(lowering, arg, scope);
    const wide = own !== sort && isArray(own) && widened(lowering, arg, lowering.nameOf(arg), own, sort);
    if (own !== sort && !wide)
      return fail(
        arg,
        target.fn.params.some((p) => p.name === input && p.set)
          ? 'Expected the name of a Set parameter or a local Set'
          : `Expected the name of a ${sort} array`,
      );
    // The callee reads the current state. Only an array result could keep a reference to it.
    if (mutable.has(lowering.irName(arg)) && (target.fn.arrayResult ?? holdsArray(target.fn)))
      fail(
        arg,
        'A mutable local array cannot be passed to a function that returns an array. Pass a copy made with map',
      );
    return wide || { loc: location(arg), kind: 'var', name: lowering.irName(arg) };
  };
  const names = (e: Expr): string[] => [
    ...('name' in e && e.kind !== 'call' ? [e.name] : []),
    ...children(e).flatMap(names),
  ];
  // A supplied argument can still be undefined. A later default reads the same
  // substituted value as the callee, and a null argument never takes the default.
  const supplied = (i: number, arg: ts.Expression, given: Typed, sort: Sort): Expr => {
    const { base, null: nil } = sortParts(sort);
    if (!defaults[i] || (given.sort !== 'unknown' && !sortParts(given.sort).undefined))
      return convert(given, sort, arg);
    const maybe = nullable(base, { null: nil, undefined: true });
    const value = { sort: maybe, expr: convert(given, maybe, arg) };
    return once(lowering, value, (read) => ({
      sort,
      expr: {
        kind: 'conditional',
        loc,
        test: { kind: 'binary', op: '===', left: read.expr, right: { kind: 'literal', value: undefined, loc }, loc },
        yes: defaultOf(i),
        else: narrowTo(read, sort).expr,
      },
    })).expr;
  };
  // The default of a parameter that the call leaves out. It can read the parameters before it. Each of them gets a
  // repeatable expression in the caller, or its own default.
  const defaultOf = (i: number): Expr => {
    const sort = sortOf(target.fn.params.find((p) => p.name === inputs[i])!.sort) as Sort;
    const init = defaults[i]!;
    if (stringDefault(init, checker)) {
      if (lowering.proofContext(mode) || mode.quantified) fail(init, 'Pass an explicit string in a proof');
      return {
        kind: 'external',
        receiver: '',
        args: [],
        loc,
        spec: {
          name: '',
          params: [],
          float64: lowering.float64,
          fields: new Set(),
          sort: 'string',
          requires: [],
          ensures: [{ kind: 'literal', value: true, loc }],
        },
      };
    }
    // A checked numeric assertion leaves the literal unchanged.
    if (ts.isAsExpression(init) && ts.isNumericLiteral(init.expression) && (sort === 'number' || sort === 'float64'))
      return lowering.expected(init.expression, new Map(), mode, sort);
    // xs?.length ?? literal. The length is meaningful only on the
    // present branch, with the same presence flag as the actual argument.
    if (
      ts.isBinaryExpression(init) &&
      init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ts.isPropertyAccessExpression(init.left) &&
      init.left.questionDotToken &&
      init.left.name.text === 'length' &&
      ts.isIdentifier(init.left.expression) &&
      ts.isNumericLiteral(init.right)
    ) {
      const declared = checker.getSymbolAtLocation(init.left.expression)?.valueDeclaration;
      const j = parameters.indexOf(declared as ts.ParameterDeclaration);
      const arg = passedTo(j);
      const fallback = lowering.expected(init.right, new Map(), mode, sort);
      if (j < 0 || defaults[j]) fail(init, 'Pass an explicit value for ' + inputs[i]);
      if (!arg || arg.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, arg, scope)) return fallback;
      const name = ts.isIdentifier(arg) ? lowering.nameOf(arg) : '';
      if (!isArray(scope.get(name))) fail(arg, 'Pass a named array or an explicit value for ' + inputs[i]);
      const yes = convert({ sort: 'number', expr: { kind: 'length', name, loc } }, sort, init.left);
      const missing = lowering.missing(arg);
      return missing ? { kind: 'conditional', test: lowering.isThere(missing, loc), yes, else: fallback, loc } : yes;
    }
    const reads: [ts.Expression, Typed][] = [];
    const valueOf = (j: number, at: ts.Expression): Typed => {
      const input = inputs[j]!;
      const param = target.fn.params.find((p) => p.name === input);
      const passed = passedTo(j);
      const arg = passed && !(defaults[j] && isUndefined(lowering, passed, scope)) ? passed : undefined;
      const refuse = () =>
        fail(
          arg ?? node,
          `The default of ${inputs[i]} reads ${input}. Pass ${inputs[i]}, or pass a name or a literal for ${input}`,
        );
      const record = target.fn.records?.find((r) => r.name === input);
      if (
        record &&
        !record.array &&
        !record.nil &&
        typeof record.sort !== 'string' &&
        ts.isPropertyAccessExpression(at)
      ) {
        const source = arg ?? defaults[j];
        const fields = record.sort;
        const index = fields.findIndex((field) => field.name === at.name.text);
        const field = fields.at(index);
        if (
          !source ||
          !(ts.isIdentifier(source) || ts.isObjectLiteralExpression(source)) ||
          index < 0 ||
          !field ||
          typeof field.sort !== 'string' ||
          !fields.every((f) => typeof f.sort === 'string' && !f.array && !f.when)
        )
          return refuse();
        const expr = recordArgument(lowering, source, fields, arg ? scope : new Map(), mode)[index]!;
        if (!repeatableArgument(expr)) return refuse();
        return { sort: field.sort, expr };
      }
      if (!param || isCollection(param.sort) || record) return refuse();
      if (isArray(param.sort)) {
        const name = arg && ts.isIdentifier(arg) ? lowering.irName(arg) : '';
        if (!isArray(scope.get(name))) return refuse();
        if (ts.isElementAccessExpression(at)) {
          if (scope.get(name) !== param.sort) return refuse();
          const index = lowering.expected(at.argumentExpression, new Map(), mode, 'number');
          return { sort: elementSort(param.sort), expr: { kind: 'index', name, index, loc: location(at) } };
        }
        if (!ts.isPropertyAccessExpression(at) || at.name.text !== 'length') return refuse();
        return { sort: 'number', expr: { kind: 'length', name, loc: location(at) } };
      }
      const own = sortOf(param.sort);
      if (!arg && defaults[j]) return { sort: own, expr: defaultOf(j) };
      if (!arg)
        return {
          sort: own,
          expr: convert({ sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } }, own, node),
        };
      const given = lowered.get(arg) ?? lowering.expression(arg, scope, mode);
      if (!repeatableArgument(given.expr)) return refuse();
      return { sort: own, expr: supplied(j, arg, given, own) };
    };
    const visit = (part: ts.Node): void => {
      const id = ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part) ? part.expression : part;
      const declared = ts.isIdentifier(id) && checker.getSymbolAtLocation(id)?.valueDeclaration;
      const j = declared ? parameters.indexOf(declared as ts.ParameterDeclaration) : -1;
      if (j < 0) ts.forEachChild(part, visit);
      else {
        // An index may itself read a previous parameter or the length of an array.
        if (ts.isElementAccessExpression(part)) visit(part.argumentExpression);
        const value = valueOf(j, part as ts.Expression);
        reads.push([part as ts.Expression, value]);
        lowering.updates.set(part as ts.Expression, value);
      }
    };
    try {
      visit(defaults[i]!);
      if (!reads.length) return lowering.expected(defaults[i]!, new Map(), mode, sort);
      const value = lowering.expected(defaults[i]!, new Map(), mode, sort);
      const bound = (e: Expr): string[] => [...(e.kind === 'binding' ? [e.name] : []), ...children(e).flatMap(bound)];
      const known = new Set([...reads.flatMap(([, read]) => names(read.expr)), ...bound(value)]);
      // A read that was lowered in another way would mean a name of the caller.
      if (names(value).some((name) => !known.has(name)))
        fail(node, `Pass ${inputs[i]}, whose default cannot be evaluated here`);
      return value;
    } finally {
      for (const [part] of reads) lowering.updates.delete(part);
    }
  };
  // The call must stay outermost for an array or object result. A previous field of a literal can
  // also have a check of its own. Evaluate these indices with the arguments, in source order.
  const indices = new Map<ts.Expression, { name: string; value: Expr }>();
  const args = inputs.flatMap((input, i): Expr[] => {
    const passed = passedTo(i);
    if (functionTypes[input] || target.objects.has(input)) return [];
    if (unreadInputs[i]) {
      if (!passed || isUndefined(lowering, passed, scope)) return [];
      const held = handedOver(passed);
      const other = held?.some(isFunctionValue) && held.find((part) => !pickedLocals(part, checker));
      if (other)
        fail(
          other,
          `${other.getText()} is unsupported in an argument that has a function in it. ${ts.isShorthandPropertyAssignment(other.parent) ? `Write ${other.getText()}: ${other.getText()}` : 'Store it in a const before the call'}`,
        );
      const locals =
        pickedLocals(passed, checker) ?? (isCallable(checker.getTypeAtLocation(passed)) ? undefined : [passed]);
      // Nothing reads the values, but evaluating them can need a proof.
      for (const local of locals ?? fail(passed, givenFunction(input, target.fn.name))) {
        const read = (part: ts.Expression) => {
          const value = lowering.expression(part, scope, mode);
          unread.push(value.expr);
          return value;
        };
        if (!isFunctionValue(local) && !lowering.signatureOf(local)) {
          read(local);
          continue;
        }
        // A function inside the checked one has no check of its own.
        ((lowering.outer ?? lowering).fn.passes ??= []).push(...harmless(lowering, local, target.fn.name, read));
      }
      return [];
    }
    if (i === rest) {
      const rows = target.fn.records?.find((r) => r.name === input && r.array);
      if (rows) {
        const shape = rows.sort as Shape;
        const suppliedRows = node.arguments.slice(rest + offset);
        const cols = fieldArrays(input, shape);
        const [spread] = suppliedRows;
        if (suppliedRows.length === 1 && spread && ts.isSpreadElement(spread) && ts.isIdentifier(spread.expression)) {
          const arrays = records(spread.expression, shape, i);
          return arrays.map((array, j): Expr => ({
            kind: 'join',
            sort: cols[j]!.sort,
            arrays: [array.kind === 'var' ? { ...array, kind: 'array' } : array],
            loc: location(spread),
            ...(j === 0 && { spreadArgs: true }),
          }));
        }
        if (suppliedRows.length && shape.some((field) => field.row))
          fail(node, 'Spread one named array of arrays into this rest parameter');
        // Transpose only effect-free literals. A computed field could otherwise
        // run out of order when fields become separate argument arrays.
        const values = suppliedRows.map((arg) => {
          if (
            !ts.isObjectLiteralExpression(arg) ||
            arg.properties.length !== shape.length ||
            !arg.properties.every(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ts.isIdentifier(p.name) &&
                (ts.isNumericLiteral(p.initializer) ||
                  ts.isBigIntLiteral(p.initializer) ||
                  ts.isStringLiteral(p.initializer) ||
                  p.initializer.kind === ts.SyntaxKind.TrueKeyword ||
                  p.initializer.kind === ts.SyntaxKind.FalseKeyword),
            )
          )
            return fail(
              arg,
              'Pass fresh record literals with scalar literal fields or spread one named array of records',
            );
          const fields = recordArgument(lowering, arg, shape, scope, mode);
          if (fields.length !== cols.length - 1) return fail(arg, 'Expected one scalar per record field');
          const identity: Expr = {
            kind: 'apply',
            name: '#object',
            sort: 'bigint',
            args: [],
            fresh: true,
            loc: location(arg),
          };
          return [...fields, identity];
        });
        return cols.map(({ sort }, j): Expr => ({ kind: 'elements', sort, values: values.map((row) => row[j]!), loc }));
      }
      const sort = sortOf(target.fn.params.find((p) => p.name === input)!.sort) as ArraySort;
      const start = rest + offset;
      const remaining = node.arguments.slice(start);
      if (remaining.some(ts.isSpreadElement)) return [joined(lowering, node, scope, mode, sort, start, lowered).expr];
      const values = remaining.map((arg) => {
        const value = lowered.get(arg);
        return value ? convert(value, elementSort(sort), arg) : lowering.expected(arg, scope, mode, elementSort(sort));
      });
      return [{ kind: 'elements', loc: location(node.arguments[start] ?? node), sort, values }];
    }
    // A default also replaces undefined.
    const arg = passed && defaults[i] && isUndefined(lowering, passed, scope) ? undefined : passed;
    const shape = target.fn.records?.find((r) => r.name === input);
    const union = target.fn.params.find((p) => p.name === arrayIn(input));
    if (union) {
      const none: Expr = { kind: 'elements', values: [], sort: union.sort as ArraySort, loc };
      if (!arg) return [convert(nothing(undefined, loc), 'unknown', node), none];
      const own = ts.isIdentifier(arg) ? lowering.nameOf(arg) : '';
      if (scope.get(arrayIn(own)) === union.sort)
        return [own, arrayIn(own)].map((name) => ({ kind: 'var', name, loc: location(arg) }));
      const value = knownSort(checker.getTypeAtLocation(arg)) && lowering.expression(arg, scope, mode);
      // Of any other value, the elements would be unknown here.
      if (!value || value.sort === 'unknown')
        return fail(
          arg,
          `${input} of ${declaredName(target.fn.name)} can be a scalar or an array. A checked function can pass only a value of one scalar type, or a parameter of its own with the same array type`,
        );
      return [convert(value, 'unknown', arg), none];
    }
    const missing = target.fn.params.find((p) => p.name === presenceOf(input));
    if (missing) {
      const own = target.fn.params.filter((p) => arrayName(p.name) === input);
      const nil = missing.sort as Nullable;
      const sorts = own.map((p) => sortOf(p.sort) as ArraySort);
      // For xs ?? null only the presence flag changes. Never read
      // elements on the branch that substitutes null for undefined.
      if (
        arg &&
        ts.isBinaryExpression(arg) &&
        arg.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        ts.isIdentifier(arg.left) &&
        arg.right.kind === ts.SyntaxKind.NullKeyword &&
        sortParts(nil).null &&
        !shape &&
        own.length === 1
      ) {
        const from = lowering.missing(arg.left);
        if (from) {
          const array = lowering.where(from, () => arrayValues(arg.left, sorts[0]!, input));
          const flag: Expr = {
            kind: 'conditional',
            loc,
            test: lowering.isThere(from, loc),
            yes: convert({ sort: 'boolean', expr: { kind: 'literal', loc, value: true } }, nil, arg),
            else: convert({ sort: 'null', expr: { kind: 'literal', loc, value: null } }, nil, arg),
          };
          return [flag, array];
        }
      }
      const none = noArray(lowering, arg ?? defaults[i], nil, sorts, scope, node);
      if (none) return none;
      const values = () =>
        shape?.map
          ? mapArgument(lowering, arg!, shape.sort as Shape, sortOf, scope)
          : shape
            ? records(arg!, shape.sort as Shape, i)
            : [arrayValues(arg!, sortOf(own[0]!.sort) as ArraySort, input)];
      return missableArray(lowering, lowering.missing(arg!), nil, values, arg!);
    }
    if (shape?.map && !arg && defaults[i] && ts.isNewExpression(defaults[i]!))
      return fieldArrays(input, shape.sort as Shape).map(({ sort }): Expr => ({
        kind: 'elements',
        sort,
        values: [],
        loc,
      }));
    if (shape?.map) return mapArgument(lowering, arg!, shape.sort as Shape, sortOf, scope);
    if (shape?.array) return records(arg!, shape.sort as Shape, i);
    if (lowering.nullable && arg && shape) {
      for (const part of objectsIn(lowering, arg, shape.sort as Shape)) {
        const object = armOf(lowering, part);
        if (!ts.isElementAccessExpression(object) || object.questionDotToken || !ts.isIdentifier(object.expression))
          continue;
        const index = indexCall(lowering, object);
        if (!index || !checker.isArrayType(checker.getTypeAtLocation(object.expression))) continue;
        const name = lowering.freshCallbackBinding();
        indices.set(index, { name, value: lowering.expected(index, scope, mode, 'number') });
        lowering.updates.set(index, { sort: 'number', expr: { kind: 'var', name, loc: location(index) } });
      }
    }
    if (shape?.nil) {
      const given = arg ?? defaults[i];
      if (given) checkFields(checker, given, checker.getTypeAtLocation(parameters[i]!));
      return nullableArgument(lowering, given, shape as typeof shape & { sort: Shape }, scope, mode, unread, loc);
    }
    if (shape) {
      const { name } = parameters[i]!;
      const given = arg ?? defaults[i]!;
      const check = () => checkFields(checker, given, checker.getTypeAtLocation(parameters[i]!));
      // An argument without a field for an array can have a getter there, which says more than the missing field.
      if (inputsOf('', shape.sort as Shape).some(({ sort }) => isArray(sort))) check();
      const values = recordArgument(lowering, given, shape.sort as Shape, arg ? scope : new Map(), mode, name, unread);
      refuseShared(given, values);
      check();
      return values;
    }
    const sort = sortOf(target.fn.params.find((p) => p.name === input)!.sort);
    if (target.trusted?.package && optional[i]) {
      // The contract of a package reads a parameter after its default, and a declaration does not show the default.
      const { base, null: nil } = sortParts(sort as Sort);
      if (!arg || !base)
        fail(
          arg ?? node,
          `The declaration of ${target.fn.name} does not show whether ${input} has a default. Pass a value that is not undefined`,
        );
      const present = nullable(base, { null: nil, undefined: false });
      return [convert({ sort: present, expr: lowering.expected(arg, scope, mode, present) }, sort as Sort, arg)];
    }
    if (!arg && !defaults[i])
      return [convert({ sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } }, sort as Sort, node)];
    const initial = defaults[i];
    if (!arg && isArray(sort) && initial && ts.isArrayLiteralExpression(initial) && !initial.elements.length)
      return [{ kind: 'elements', sort, values: [], loc }];
    if (!arg) return [defaultOf(i)];
    if (isCollection(sort)) {
      if (!ts.isIdentifier(arg) || scope.get(lowering.irName(arg)) !== sort) fail(arg, `Expected a ${sort} binding`);
      return [{ loc: location(arg), kind: 'var', name: lowering.irName(arg) }];
    }
    if (isArray(sort)) return [arrayValues(arg, sort, input)];
    const value =
      lowered.get(arg) ??
      (sort === 'unknown' ? objectValue(lowering, arg, scope, mode) : undefined) ??
      lowering.expression(arg, scope, mode);
    return [supplied(i, arg, value, sort)];
  });
  // The fields of a library object can stand anywhere between the other inputs, so each one is found by its name.
  if (target.objects.size) {
    const given = inputs.flatMap((input, i) =>
      target.objects.has(input) ? [libraryArgument(lowering, node, node.arguments[i + offset], target, input)] : [],
    );
    const others = args.splice(0);
    for (const param of target.fn.params) {
      const object = given.find(({ input }) => ofObject(param.name, input));
      const value = object ? libraryField(lowering, object, param, declaredName(target.fn.name)) : others.shift();
      args.push(value ?? fail(node, 'Unsupported parameters'));
    }
    if (others.length) fail(node, 'Unsupported parameters');
  }
  // What no input takes comes last.
  const passed = [...args, ...unread];
  const bindings = [...indices].map(([index, { name, value }]) => {
    lowering.updates.delete(index);
    const at = passed.reduce(
      (first, arg, i) =>
        names(arg).includes(name) && (first < 0 || byPlace(arg.loc, passed[first]!.loc) < 0) ? i : first,
      -1,
    );
    if (at < 0) fail(index, 'Store this index in a const before the call');
    return { name, value, at };
  });
  if (target.fn.fields && !use.bind) fail(node, 'Bind a record call directly to a const');
  if (target.fn.recordResult && !use.bind) fail(node, unbound);
  const result: Typed = {
    sort: sortOf(target.fn.sort),
    expr: {
      loc,
      kind: 'call',
      name: target.fn.name,
      ...(types && { types }),
      args: passed,
      ...(bindings.length && { indices: bindings }),
      ...((target.fn.fields ?? target.fn.recordResult) && { bind: use.bind }),
      ...(callback && { callback }),
      ...(functions.length && { functions: Object.fromEntries(functions) }),
    },
  };
  return overloadResult(lowering, node, target, result, use);
}
